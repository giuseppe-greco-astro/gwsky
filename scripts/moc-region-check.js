/* GRAWITA region check (GUI-MOC-REGIONS-01): is the MOC that MOCWasm returned for a drawn shape the MOC of that shape?
 *
 * MOCWasm 0.11.0 builds the MOC of a circle, a ring or a box with approximations that are accurate almost always, but
 * not always: on 20,000 random shapes about one in a thousand came back with cells missing along its border (where the
 * border crosses |Dec| near 30, 36 or 66 deg), with a whole HEALPix base cell added (wide circles centred on the centre
 * of a base cell), or with most of the shape missing (long boxes, thin ones or centred on RA 0). This file is the
 * safeguard: every MOC is compared with the analytic definition of its shape before the "Draw MOC regions" box lists
 * it, and a MOC that does not pass is refused, never corrected.
 *
 *   GrawitaRegionCheck.verify(shape, depth, json) -> {ok: true, areaDeg2, exactDeg2, borderPoints, cells}
 *                                                 -> {ok: false, reason}
 *
 * A MOC passes when
 *  1. its area is at least the exact area of the shape, and at most that area plus a band OUTSIDE_CELLS + 1 cells wide
 *     along the border;
 *  2. the points taken every half cell along the border, INSIDE_CELLS cells inside it, are all in the MOC;
 *  3. every cell is within OUTSIDE_CELLS cells of the shape: a cell of `depth` by its centre; a larger cell is followed
 *     down to `depth` wherever it may reach beyond that band, and its cells of `depth` there must have their centres in
 *     it (DRYRUN2 MOC-RING-02: until then cells up to one order above `depth` were judged by their centre and larger
 *     ones by the centres of their descendants three orders down, which let a large cell reach out between them);
 *  4. no cell of `depth` whose centre is inside the shape, INSIDE_CELLS cells from its border or more, is missing (the
 *     HEALPix tree is walked from the twelve base cells; a cell wholly in the MOC or too far from the shape is left).
 * A cell size is the square root of the area of a cell of `depth`. What is NOT guaranteed: a sliver of the shape thinner
 * than INSIDE_CELLS cells along the border can be missing (seen a dozen times on 24 million points, mostly within 5 deg
 * of the celestial poles).
 *
 * Shapes and conventions are those of scripts/geometry-service.js: ICRS degrees; a box is the rectangle with great-circle
 * sides, its width along East at position angle 0; a ring can reach 180 deg (its border points beyond 90 deg, where
 * CoverageMath.offset stops, are computed here). Pure geometry with CoverageMath: no MOCWasm, no network, no state.
 * tests/verify_moc_regions_node.js checks this file against its own, separately written, definitions. */
(function (global) {
'use strict';
const RAD = Math.PI / 180, DEG = 180 / Math.PI, SKY = 4 * Math.PI * DEG * DEG;
const INSIDE_CELLS = 0.25, OUTSIDE_CELLS = 1.5, MIN_BORDER_POINTS = 720, MAX_BORDER_POINTS = 60000;
const CELL_REACH = 1.5;   // no point of a HEALPix cell is farther than this many cell sizes (of its order) from its centre
const M = () => global.CoverageMath;
const cellSize = depth => Math.sqrt(SKY / (12 * Math.pow(4, depth)));
const cap = r => 2 * Math.PI * (1 - Math.cos(r * RAD)) * DEG * DEG;
function separation(a, b) {
  const u = M().vec(a.ra, a.dec), v = M().vec(b.ra, b.dec), c = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  return Math.atan2(Math.hypot(c[0], c[1], c[2]), u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) * DEG;
}
// The point r degrees (0 to 180) from c in the direction t (radians from East towards North). Up to 90 deg this is the
// call to CoverageMath.offset used before rings could pass 90 deg; offset refuses more than 90 deg (and its rounding can
// cross that limit at exactly 90), so from just below 90 deg the same formula is written here.
const OFFSET_UP_TO = 90 - 1e-9;
function around(c, r, t) {
  if (r <= OFFSET_UP_TO) return M().offset(c, r * Math.cos(t), r * Math.sin(t));
  const a = c.ra * RAD, d = c.dec * RAD, u = M().vec(c.ra, c.dec), e = [-Math.sin(a), Math.cos(a), 0], n = [-Math.sin(d) * Math.cos(a), -Math.sin(d) * Math.sin(a), Math.cos(d)];
  const x = Math.cos(t), y = Math.sin(t), p = u.map((v, i) => Math.cos(r * RAD) * v + Math.sin(r * RAD) * (x * e[i] + y * n[i]));
  return { ra: ((Math.atan2(p[1], p[0]) * DEG) % 360 + 360) % 360, dec: Math.asin(Math.max(-1, Math.min(1, p[2]))) * DEG };
}
// The analytic shape: inside(point, margin in degrees), border(t in [0, 2 pi), inset in degrees), area, perimeter, and
// the largest inset that still gives a point of the shape.
function model(shape) {
  const c = { ra: shape.ra, dec: shape.dec };
  if (shape.type === 'circle') return {
    inside: (p, m) => separation(p, c) <= shape.radius + m,
    border: (t, inset) => around(c, Math.max(0, shape.radius - inset), t),
    area: cap(shape.radius), perimeter: 360 * Math.sin(shape.radius * RAD), halfWidth: shape.radius
  };
  if (shape.type === 'ring') return {
    inside: (p, m) => { const d = separation(p, c); return d <= shape.outer + m && d >= shape.inner - m; },
    // the first half of the turn follows the inner circle, the second the outer one
    border: (t, inset) => around(c, t < Math.PI ? shape.inner + inset : shape.outer - inset, 2 * t),
    area: cap(shape.outer) - cap(shape.inner), perimeter: 360 * (Math.sin(shape.outer * RAD) + Math.sin(shape.inner * RAD)), halfWidth: (shape.outer - shape.inner) / 2
  };
  if (shape.type === 'box') {
    const a = c.ra * RAD, d = c.dec * RAD, u = M().vec(c.ra, c.dec), east = [-Math.sin(a), Math.cos(a), 0], north = [-Math.sin(d) * Math.cos(a), -Math.sin(d) * Math.sin(a), Math.cos(d)];
    const cos = Math.cos(shape.pa * RAD), sin = Math.sin(shape.pa * RAD);
    // (x, y): angles along the width and the height; gnomonic coordinates are their tangents
    const at = (x, y) => {
      const X = Math.tan(x * RAD), Y = Math.tan(y * RAD), e = X * cos - Y * sin, n = X * sin + Y * cos, v = u.map((w, i) => w + e * east[i] + n * north[i]), len = Math.hypot(v[0], v[1], v[2]);
      return { ra: ((Math.atan2(v[1], v[0]) * DEG) % 360 + 360) % 360, dec: Math.asin(Math.max(-1, Math.min(1, v[2] / len))) * DEG };
    };
    const corners = [[1, 1], [-1, 1], [-1, -1], [1, -1]].map(k => at(k[0] * shape.width / 2, k[1] * shape.height / 2));
    return {
      // angles from the two great circles through the centre, along the width and along the height (valid for any margin)
      inside: (p, m) => {
        const v = M().vec(p.ra, p.dec), f = v[0] * u[0] + v[1] * u[1] + v[2] * u[2];
        const e = v[0] * east[0] + v[1] * east[1], n = v[0] * north[0] + v[1] * north[1] + v[2] * north[2];
        return Math.atan2(Math.abs(e * cos + n * sin), f) * DEG <= shape.width / 2 + m && Math.atan2(Math.abs(-e * sin + n * cos), f) * DEG <= shape.height / 2 + m;
      },
      border: (t, inset) => { const x = Math.cos(t), y = Math.sin(t), q = Math.max(Math.abs(x), Math.abs(y)); return at(x / q * Math.max(0, shape.width / 2 - inset), y / q * Math.max(0, shape.height / 2 - inset)); },
      area: 4 * Math.asin(Math.sin(shape.width / 2 * RAD) * Math.sin(shape.height / 2 * RAD)) * DEG * DEG,
      perimeter: corners.reduce((sum, p, i) => sum + separation(p, corners[(i + 1) % 4]), 0), halfWidth: Math.min(shape.width, shape.height) / 2
    };
  }
  throw Error('Unknown region shape: ' + String(shape && shape.type));
}
function verify(shape, depth, json) {
  const C = M();
  if (!C) return { ok: false, reason: 'CoverageMath is not loaded' };
  let mdl, ranges;
  try { mdl = model(shape); ranges = C.jsonToRanges(json, depth); } catch (error) { return { ok: false, reason: String(error && error.message || error) }; }
  const size = cellSize(depth), cells = Object.values(json).reduce((n, a) => n + a.length, 0);
  if (!cells) return { ok: false, reason: 'the MOC is empty' };
  // 1. area
  const area = C.areaDeg2(json), exact = mdl.area;
  if (area < exact * (1 - 1e-9)) return { ok: false, reason: 'its area, ' + area.toFixed(4) + ' deg², is below the ' + exact.toFixed(4) + ' deg² of the shape' };
  const limit = exact + (OUTSIDE_CELLS + 1) * size * mdl.perimeter + 9 * size * size;
  if (area > limit) return { ok: false, reason: 'its area, ' + area.toFixed(2) + ' deg², is above the ' + exact.toFixed(2) + ' deg² of the shape plus its border cells' };
  // 2. the border, every half cell, INSIDE_CELLS cells inside (half the width of the shape when it is thinner than that)
  const has = p => { const pixel = C.ang2pixNest(depth, p.ra, p.dec); return C.rangeOverlap(ranges, pixel, pixel + 1) > 0; };
  const inset = Math.min(INSIDE_CELLS * size, mdl.halfWidth / 2), points = Math.max(MIN_BORDER_POINTS, Math.min(MAX_BORDER_POINTS, Math.ceil(mdl.perimeter / (0.5 * size))));
  for (let k = 0; k < points; k++) {
    const p = mdl.border(2 * Math.PI * (k + 0.5) / points, inset);
    if (!has(p)) return { ok: false, reason: 'a cell is missing on the border of the shape, at RA ' + p.ra.toFixed(4) + '° Dec ' + p.dec.toFixed(4) + '°' };
  }
  // 3. every cell close to the shape. A cell larger than `depth` is left as soon as all its points are in the band: its
  // points are within CELL_REACH cell sizes (of its order) of its centre, and the distance to a circle or a ring changes
  // no faster than the position. The limits of a box are angles about two axes, which change up to 1 / cos(45 deg + the
  // band), about 1.43 times as fast, where such a cell can be left (a box is at most 90 deg wide): twice the reach is
  // taken for a box. Elsewhere the cell is split, down to `depth`, where the centre of each cell must be in the band.
  const margin = OUTSIDE_CELLS * size, slope = shape.type === 'box' ? 2 : 1;
  const outside = (order, pixel) => {
    const stack = [order, pixel];
    while (stack.length) {
      const p = stack.pop(), o = stack.pop(), q = C.pixelCenter(o, p);
      if (o >= depth) { if (!mdl.inside(q, margin)) return q; continue; }
      if (mdl.inside(q, margin - slope * CELL_REACH * cellSize(o))) continue;
      for (let k = 3; k >= 0; k--) stack.push(o + 1, p * 4 + k);
    }
    return null;
  };
  for (const key of Object.keys(json)) {
    const order = Number(key);
    for (const pixel of json[key]) {
      const q = outside(order, pixel);
      if (q) return { ok: false, reason: 'the cell ' + order + '/' + pixel + ' lies outside the shape, around RA ' + q.ra.toFixed(4) + '° Dec ' + q.dec.toFixed(4) + '°' };
    }
  }
  // 4. no hole: walk the HEALPix tree; leave a cell that is wholly in the MOC or that cannot hold a point of the shape
  const stack = [], deep = Math.min(INSIDE_CELLS * size, mdl.halfWidth / 2);
  let visited = 0;
  for (let pixel = 11; pixel >= 0; pixel--) stack.push(0, pixel);
  while (stack.length) {
    const pixel = stack.pop(), order = stack.pop(), span = Math.pow(4, depth - order), first = pixel * span;
    visited++;
    if (C.rangeOverlap(ranges, first, first + span) === span) continue;
    const q = C.pixelCenter(order, pixel);
    if (order === depth) {
      if (mdl.inside(q, -deep)) return { ok: false, reason: 'a cell inside the shape is missing, at RA ' + q.ra.toFixed(4) + '° Dec ' + q.dec.toFixed(4) + '°' };
      continue;
    }
    if (!mdl.inside(q, CELL_REACH * cellSize(order))) continue;
    for (let k = 3; k >= 0; k--) stack.push(order + 1, pixel * 4 + k);
  }
  return { ok: true, areaDeg2: area, exactDeg2: exact, borderPoints: points, cells, visited };
}
global.GrawitaRegionCheck = Object.freeze({ verify, INSIDE_CELLS, OUTSIDE_CELLS });
})(typeof window !== 'undefined' ? window : globalThis);
