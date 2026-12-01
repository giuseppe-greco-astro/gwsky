/* GRAWITA: the outline of a MOC, as lines on the sky (GW-TILING-HIGHLIGHT-01).
 *
 * A MOC is a set of HEALPix cells. Its outline is made of the cell sides that have the region on one side only: a side
 * shared by two cells of the region is inside it and is left out. The result is a list of closed lines (one around each
 * separate piece, one around each hole), ready to be drawn over the sky map without adding a MOC layer.
 *
 * How:
 *   - every cell is described on its base cell (one of the 12 faces of HEALPix) by whole coordinates of a grid of
 *     2^N steps, N being the working order: the deepest order of the MOC, at least 6 (so that the sides of large cells,
 *     which are curved, are followed step by step) and at most `maxOrder` (9 by default: a step of 0.11 degrees). Cells
 *     deeper than N are replaced by the cell of order N that contains them: the outline then runs at most one such cell
 *     outside the region;
 *   - each side of a cell is cut into the steps of that grid, so that the side of a large cell and the sides of the small
 *     cells beside it are the same steps;
 *   - a grid point is turned into a direction on the sky with the HEALPix projection (the "xyf2loc" of the HEALPix
 *     library: the same formulas as CoverageMath.pixelCenter, for any point of a base cell and not only its centre).
 *     Two base cells meet along their borders: there the same point is reached from two base cells, and is recognised by
 *     its direction, not by its grid coordinates;
 *   - a step met once is on the outline; the steps are then joined end to end into lines.
 * Display only: no area, probability or membership is computed from an outline. */
(function (global) {
'use strict';
const JRLL = [2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4], JPLL = [1, 3, 5, 7, 0, 2, 4, 6, 1, 3, 5, 7];
const DEG = 180 / Math.PI, MIN_ORDER = 6, DEFAULT_MAX_ORDER = 9, HARD_MAX_ORDER = 11, MAX_STEPS = 600000;

// The direction (unit vector) of the point (x, y) of a base cell; x and y run from 0 to 1 along its two sides.
function faceToVector(x, y, face) {
  const jr = JRLL[face] - x - y;
  let nr, z;
  if (jr < 1) { nr = jr; z = 1 - nr * nr / 3; }
  else if (jr > 3) { nr = 4 - jr; z = nr * nr / 3 - 1; }
  else { nr = 1; z = (2 - jr) * 2 / 3; }
  let t = JPLL[face] * nr + x - y;
  if (t < 0) t += 8;
  if (t >= 8) t -= 8;
  const phi = nr < 1e-15 ? 0 : (Math.PI / 4) * t / nr, s = Math.sqrt(Math.max(0, 1 - z * z));
  return [s * Math.cos(phi), s * Math.sin(phi), z];
}
function vectorToSky(v) { return [((Math.atan2(v[1], v[0]) * DEG) % 360 + 360) % 360, Math.asin(Math.max(-1, Math.min(1, v[2]))) * DEG]; }
const faceToSky = (x, y, face) => { const p = vectorToSky(faceToVector(x, y, face)); return { ra: p[0], dec: p[1] }; };
// The base cell and the two whole coordinates of a NESTED cell at an order.
function cellOnFace(order, pixel) {
  const perFace = Math.pow(4, order), face = Math.floor(pixel / perFace);
  if (!Number.isInteger(order) || order < 0 || order > 29 || !Number.isSafeInteger(pixel) || face < 0 || face > 11) throw Error('Not a HEALPix cell: order ' + order + ', cell ' + pixel);
  let rest = pixel - face * perFace, ix = 0, iy = 0;
  for (let k = 0; k < order; k++) { ix += (rest % 2) * Math.pow(2, k); rest = Math.floor(rest / 2); iy += (rest % 2) * Math.pow(2, k); rest = Math.floor(rest / 2); }
  return { face, ix, iy };
}

// The outline of {order: [cells]}: { order, steps, paths: [[[ra, dec], ...], ...] } (every path is closed: its last
// point is its first). An empty MOC and the whole sky have no outline.
function outline(json, { maxOrder = DEFAULT_MAX_ORDER } = {}) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw Error('This is not a MOC.');
  const cap = Math.max(MIN_ORDER, Math.min(HARD_MAX_ORDER, Math.trunc(Number(maxOrder)) || DEFAULT_MAX_ORDER));
  let deepest = -1;
  for (const key of Object.keys(json)) { const o = Number(key); if (!Number.isInteger(o) || o < 0 || o > 29) throw Error('MOC order ' + key + ' is not valid.'); if (json[key] && json[key].length && o > deepest) deepest = o; }
  if (deepest < 0) return { order: null, steps: 0, paths: [] };
  const N = Math.max(MIN_ORDER, Math.min(cap, deepest)), L = Math.pow(2, N), W = L + 1;
  // the cells: as they are down to order N, by the cell of order N that holds them below it (each one once)
  const cells = [], coarse = new Set();
  let budget = 0;
  for (const key of Object.keys(json)) {
    const o = Number(key), list = json[key] || [];
    for (const pixel of list) {
      if (o <= N) { cells.push(o, pixel); budget += 4 * Math.pow(2, N - o); }
      else { const parent = Math.floor(pixel / Math.pow(4, o - N)); if (!coarse.has(parent)) { coarse.add(parent); cells.push(N, parent); budget += 4; } }
      if (budget > MAX_STEPS) throw Object.assign(Error('This region has too many cells for an outline.'), { code: 'too-many-steps' });
    }
  }
  // grid points -> one number for each direction on the sky
  const pointOnFace = new Map(), pointByDirection = new Map(), sky = [];
  function point(face, X, Y) {
    const local = (face * W + Y) * W + X;
    let id = pointOnFace.get(local);
    if (id !== undefined) return id;
    const v = faceToVector(X / L, Y / L, face), name = Math.round(v[0] * 1e7) + ',' + Math.round(v[1] * 1e7) + ',' + Math.round(v[2] * 1e7);
    id = pointByDirection.get(name);
    if (id === undefined) { id = sky.length; sky.push(vectorToSky(v)); pointByDirection.set(name, id); }
    pointOnFace.set(local, id);
    return id;
  }
  // steps met once
  const met = new Map();
  function step(a, b) {
    if (a === b) return;                                   // the two ends are the same direction: a side that shrinks to a pole
    const key = a < b ? a * 4294967296 + b : b * 4294967296 + a;
    if (met.has(key)) met.delete(key); else met.set(key, a < b ? [a, b] : [b, a]);
  }
  for (let c = 0; c < cells.length; c += 2) {
    const o = cells[c], at = cellOnFace(o, cells[c + 1]), n = Math.pow(2, N - o), x0 = at.ix * n, y0 = at.iy * n, x1 = x0 + n, y1 = y0 + n, f = at.face;
    for (let k = 0; k < n; k++) {
      step(point(f, x0 + k, y0), point(f, x0 + k + 1, y0));
      step(point(f, x0 + k, y1), point(f, x0 + k + 1, y1));
      step(point(f, x0, y0 + k), point(f, x0, y0 + k + 1));
      step(point(f, x1, y0 + k), point(f, x1, y0 + k + 1));
    }
  }
  // joined end to end
  const steps = Array.from(met.values()), at = new Map(), used = new Uint8Array(steps.length), paths = [];
  steps.forEach((s, i) => { for (const p of s) { let list = at.get(p); if (!list) at.set(p, list = []); list.push(i); } });
  for (let i = 0; i < steps.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const line = [steps[i][0], steps[i][1]];
    for (;;) {                                             // forward from the last point, as long as an unused step leaves it
      const end = line[line.length - 1], next = (at.get(end) || []).find(j => !used[j]);
      if (next === undefined) break;
      used[next] = 1;
      line.push(steps[next][0] === end ? steps[next][1] : steps[next][0]);
    }
    for (;;) {                                             // and backward from the first, for a line that was entered in its middle
      const start = line[0], next = (at.get(start) || []).find(j => !used[j]);
      if (next === undefined) break;
      used[next] = 1;
      line.unshift(steps[next][0] === start ? steps[next][1] : steps[next][0]);
    }
    paths.push(line.map(p => sky[p]));
  }
  return { order: N, steps: steps.length, paths };
}
global.GrawitaMocOutline = Object.freeze({ outline, faceToSky, faceToVector, cellOnFace, MIN_ORDER, DEFAULT_MAX_ORDER, MAX_STEPS });
})(typeof window !== 'undefined' ? window : globalThis);
