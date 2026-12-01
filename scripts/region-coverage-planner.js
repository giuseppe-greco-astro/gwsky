/* GRAWITA GW region planner (SCI-TILING-REDESIGN-01, stage I-3): contiguous FoV sequences over the connected zones of a
 * BAYESTAR credible region, optionally intersected with one to three MOCs.
 *
 * It does not replace any existing algorithm and needs neither the DOM nor Aladin Lite. Since stage I-4 the GW Tiling
 * panel runs it in a Web Worker (scripts/gw-tiling-client.js).
 *  - Geometry (connected components, intersections, unions, differences) comes from the MOCWasm geometry service
 *    (scripts/geometry-service.js, passed as `geometry`).
 *  - Probability comes from the unchanged JavaScript engine: CoverageMath.integratePosteriorFoV through
 *    CredibleRegionTiling.exactScorer, on the BAYESTAR cells restricted to the target region (uniform density inside
 *    each native cell, as in the engine; no renormalisation: every probability is a fraction of the whole sky map).
 *  - FoV geometry and contiguity come from ObservationalTiling.placeContiguous (contact by edge or vertex at 0 %,
 *    area overlap phi = Omega(anchor ∩ new) / Omega(anchor) within [phi, phi + 1 pp] otherwise).
 *
 * zones({posterior, level, geometry, connectivity})
 *   The credible region at `level` (CredibleRegionTiling.credibleRegion, unchanged) split by MOCWasm into connected
 *   components (cells sharing an edge or a vertex by default). Identifiers are geometric and stable: zones are sorted
 *   by their smallest NESTED index at order 29 and named GW<level>-A, -B, ... (never by probability). `hemisphere` is
 *   'north' or 'south' only when every cell lies entirely on that side of the celestial equator, otherwise null.
 * targets({posterior, zones, mocs, geometry})
 *   For each selected zone, its intersection with the MOCs (0 to 3, MOCWasm). An empty intersection is reported; when
 *   the intersection splits the zone, every piece is a separate target (named <zone>/1, /2, ... by geometric key).
 *   Targets are listed by decreasing GW probability of the target: the planning order.
 *   Stage I-8A (security audit I-8, V-1): at most MAX_TARGETS targets in all. The pieces of each intersection are
 *   counted by the geometry service before they are split; beyond the limit the request is refused with
 *   code 'too-fragmented' and nothing is materialised (a MOC of tens of thousands of separate pieces used to drive
 *   MOCWasm to 4 GiB). No result changes below the limit.
 * plan({posterior, targets, fov, overlap, maxNew, accepted, probOrder, continuationTolerance = 0, metrics = 'full',
 *       scoreReuse = true, onPlace})
 *   One contiguous sequence per target, in planning order. Start: a FoV centred on the BAYESTAR cell of highest
 *   density of the target that still has uncovered area. Then, at every step, the candidates are the FoVs contiguous
 *   (8 directions) to ANY FoV already placed in the same sequence; the one adding the most new GW probability inside
 *   the target is taken: ΔP = P((FoV ∩ target) ∖ union of all previous FoVs), exact engine re-scoring of the best
 *   `shortlist` order-9 estimates. The sequence of a target ends when no candidate is useful (estimate below the 1 %
 *   threshold of Probability first, or exact ΔP = 0); the plan moves to the next target with an explicit TRANSFER.
 *   It stops when `maxNew` FoVs have been placed or every target is finished. Moves: start, contiguous (anchored to
 *   the previous FoV), branch (anchored to an earlier FoV of the same sequence), transfer (start of the next target,
 *   never a contiguity). The operational order (`fovs`) and the contiguity graph (`contiguity`) are reported apart.
 *   Official P(FoV), P(new), P(cum) on the whole sky map are computed separately with the same engine.
 *   Stage I-4 options (the defaults keep the stage I-3 behaviour exactly):
 *    - continuationTolerance (R1): when the best FoV of a step is a branch, a FoV contiguous to the previous FoV is
 *      taken instead if its exact ΔP is at least (1 - tolerance) x the best ΔP; recorded per FoV (bestDeltaPTarget,
 *      continuationPreferred, continuationDeltaPTarget) and in `continuation` (count, ΔP given up).
 *    - metrics 'final-objective': only the objective P(cum) of the whole plan (the same call as for the last FoV of
 *      'full'); the official whole-sky values are left to the application, which computes them for every FoV.
 *   Stage I-5 options (no change of any result):
 *    - scoreReuse (default true): an exact ΔP computed at an earlier step is reused when every FoV placed since then is
 *      provably outside every node the engine would visit for that candidate (bit-identical; see exact() below).
 *    - onPlace(fov): called as soon as each FoV is placed (a placed FoV never changes), so that its official metrics
 *      can be computed while the planning goes on.
 * A greedy heuristic: no global optimality is claimed. */
(function (global) {
'use strict';
const DEG = 180 / Math.PI;
const DEFAULT_SHORTLIST = 8;
// Stage I-8A: largest number of targets (pieces of the zone ∩ MOC intersections) accepted by targets(). Reasons:
//  - a plan of the GW Tiling panel places at most 20 FoVs, so it can start at most 20 targets (margin of 50);
//  - the MOCs shipped with GRAWITA give at most 2 pieces (every combination of 1-3 of them, 3 levels: 276 cases);
//  - measured cost (Node, stage I-8A): 1,000 pieces take about 3 s and 9 MiB of WebAssembly memory, while the
//    failure of audit I-8 V-1 needed about 82,000 pieces (their union alone: 458 s and 4 GiB, the wasm32 maximum).
const MAX_TARGETS = 1000;
const thousands = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const lib = () => {
  const M = global.CoverageMath, T = global.CredibleRegionTiling, O = global.ObservationalTiling;
  if (!M || !T || !O || !T.exactScorer || !O.placeContiguous) throw Error('CoverageMath, CredibleRegionTiling and ObservationalTiling must be loaded first');
  return { M, T, O };
};
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const yieldTurn = () => new Promise(resolve => setTimeout(resolve, 0));
const omega = order => 4 * Math.PI / (12 * Math.pow(4, order));          // sr
const RAD = Math.PI / 180, REUSE_MARGIN_DEG = 0.1;
const separationDeg = (a, b) => { const u = [Math.cos(a.dec * RAD) * Math.cos(a.ra * RAD), Math.cos(a.dec * RAD) * Math.sin(a.ra * RAD), Math.sin(a.dec * RAD)],
  v = [Math.cos(b.dec * RAD) * Math.cos(b.ra * RAD), Math.cos(b.dec * RAD) * Math.sin(b.ra * RAD), Math.sin(b.dec * RAD)];
  return 2 * Math.asin(Math.min(1, Math.hypot(u[0] - v[0], u[1] - v[1], u[2] - v[2]) / 2)) * DEG; };
// The conservative spherical cap of CoverageMath.integratePosteriorFoV (same formula): no point of the FoV lies farther.
const engineCap = c => c.shape === 'circle' ? Math.tan(c.radius * RAD) * DEG * 1.5 + 1 : Math.hypot(c.width / 2, c.height / 2) * 1.5 + 1;
const letters = k => { let s = ''; k++; while (k > 0) { k--; s = String.fromCharCode(65 + k % 26) + s; k = Math.floor(k / 26); } return s; };

/* ---------------------------------------------------------------- MOC helpers --------------------------------------- */
function cellsToJson(cells) {
  const by = {};
  for (const c of cells) (by[c.order] = by[c.order] || []).push(c.pixel);
  const out = {};
  for (const k of Object.keys(by).sort((a, b) => a - b)) out[k] = by[k].sort((a, b) => a - b);
  return out;
}
const isEmptyJson = json => !Object.values(json).some(p => p.length);
const maxOrderOf = json => Math.max(0, ...Object.keys(json).filter(k => json[k].length).map(Number));
// Smallest NESTED index of the region at order 29 (decimal string): a geometric, representation-independent key.
function geometricKey(json) {
  let best = null;
  for (const [k, pixels] of Object.entries(json)) {
    if (!pixels.length) continue;
    const v = BigInt(Math.min(...pixels)) << BigInt(2 * (29 - Number(k)));
    if (best === null || v < best) best = v;
  }
  return best === null ? null : best.toString();
}
const byKey = (a, b) => { const x = BigInt(a.key), y = BigInt(b.key); return x < y ? -1 : x > y ? 1 : 0; };
// BAYESTAR cells restricted to a MOC: each native cell is cut at the finer of the two orders into aligned cells and
// keeps p x (fraction inside), i.e. the uniform density of the engine. Nothing is renormalised.
function maskCells(M, cells, json) {
  if (isEmptyJson(json)) return [];
  const N = Math.max(maxOrderOf(json), ...cells.map(c => c.order));
  const ranges = M.jsonToRanges(json, N), out = [];
  for (const c of cells) {
    if (!(c.p > 0)) continue;
    const scale = Math.pow(4, N - c.order), start = c.pixel * scale, end = start + scale;
    let lo = 0, hi = ranges.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (ranges[mid][1] <= start) lo = mid + 1; else hi = mid; }
    for (let i = lo; i < ranges.length && ranges[i][0] < end; i++) {
      let s = Math.max(start, ranges[i][0]);
      const e = Math.min(end, ranges[i][1]);
      while (s < e) {                                    // maximal aligned cells, never coarser than the native cell
        let k = 0;
        while (k < N - c.order && s % Math.pow(4, k + 1) === 0 && s + Math.pow(4, k + 1) <= e) k++;
        const order = N - k, pixel = s / Math.pow(4, k), q = M.pixelCenter(order, pixel);
        out.push({ ra: q.ra, dec: q.dec, order, pixel, p: c.p * Math.pow(4, k) / scale });
        s += Math.pow(4, k);
      }
    }
  }
  return out;
}
function describeCells(M, cells) {
  let x = 0, y = 0, z = 0, area = 0, minDec = Infinity, maxDec = -Infinity, best = null, p = 0;
  for (const c of cells) {
    const w = omega(c.order), v = M.vec(c.ra, c.dec), r = 90 / Math.pow(2, c.order);   // CoverageMath cell-radius bound
    x += w * v[0]; y += w * v[1]; z += w * v[2]; area += w; p += c.p;
    minDec = Math.min(minDec, c.dec - r); maxDec = Math.max(maxDec, c.dec + r);
    const d = c.p / w, u = 4 * Math.pow(4, c.order) + c.pixel;
    if (!best || d > best.density || (d === best.density && u < best.uniq)) best = { density: d, uniq: u, ra: c.ra, dec: c.dec, order: c.order, pixel: c.pixel };
  }
  const n = Math.hypot(x, y, z) || 1;
  return { probability: p, areaDeg2: area * DEG * DEG, centroid: { ra: ((Math.atan2(y, x) * DEG) % 360 + 360) % 360, dec: Math.asin(z / n) * DEG },
    hemisphere: minDec > 0 ? 'north' : maxDec < 0 ? 'south' : null, maxDensity: best };
}

/* -------------------------------------------------------------------- zones ----------------------------------------- */
async function zones({ posterior, level, geometry, connectivity = 'vertex' }) {
  const { M, T } = lib();
  const region = T.credibleRegion(posterior, level), json = cellsToJson(region.cells);
  const res = await geometry.components(json, { connectivity });
  const N = Math.max(maxOrderOf(json), ...res.components.map(c => maxOrderOf(c.json)));
  const comps = res.components.map(c => ({ json: c.json, key: geometricKey(c.json), ranges: M.jsonToRanges(c.json, N), cells: [] }));
  for (const c of region.cells) {                         // a native cell lies inside exactly one component
    const s = c.pixel * Math.pow(4, N - c.order);
    const owner = comps.find(z => { let lo = 0, hi = z.ranges.length; while (lo < hi) { const m = (lo + hi) >> 1; if (z.ranges[m][1] <= s) lo = m + 1; else hi = m; } return lo < z.ranges.length && z.ranges[lo][0] <= s; });
    if (!owner) throw Error('Region cell outside every MOCWasm component (order ' + c.order + ', pixel ' + c.pixel + ')');
    owner.cells.push(c);
  }
  comps.sort(byKey);
  const prefix = 'GW' + Math.round(level * 100);
  const list = comps.map((z, k) => ({ id: prefix + '-' + letters(k), key: z.key, json: z.json, cells: z.cells, cellCount: z.cells.length,
    mocProbability: M.mocProbability(posterior, z.json), ...describeCells(M, z.cells) }));
  return { level, connectivity, regionProbability: region.probability, regionAreaDeg2: region.area, regionJson: json, zones: list };
}

/* ------------------------------------------------------------------- targets ---------------------------------------- */
async function targets({ posterior, zones: selected, mocs = [], geometry }) {
  const { M } = lib();
  if (!Array.isArray(selected) || !selected.length) throw Error('Select at least one zone');
  if (mocs.length > 3) throw Error('At most three MOCs can be intersected');
  const out = [], empty = [];
  for (const zone of selected) {
    let pieces;
    if (!mocs.length) pieces = [{ json: zone.json, key: zone.key }];
    else {
      const inter = await geometry.intersection([zone.json, ...mocs.map(m => m.json)]);
      const excluded = await geometry.difference(zone.json, inter.json);
      if (isEmptyJson(inter.json)) { empty.push({ zoneId: zone.id, mocs: mocs.map(m => m.key), excludedAreaDeg2: M.areaDeg2(excluded.json) }); continue; }
      let comps;
      try { comps = await geometry.components(inter.json, { connectivity: 'vertex', limit: Math.max(0, MAX_TARGETS - out.length) }); }
      catch (error) {
        if (!error || error.code !== 'too-many-components') throw error;
        const pieces = out.length + error.count, exact = zone === selected[selected.length - 1];   // later zones are not counted
        throw Object.assign(Error('The selected MOC' + (mocs.length > 1 ? 's split' : ' splits') + ' the GW zones into ' + (exact ? '' : 'at least ') + thousands(pieces) +
          ' separate pieces; GW Tiling accepts at most ' + thousands(MAX_TARGETS) + ' targets. Use a more compact MOC (for example at a lower HEALPix order).'),
          { code: 'too-fragmented', pieces, limit: MAX_TARGETS, zoneId: zone.id });
      }
      pieces = comps.components.map(c => ({ json: c.json, key: geometricKey(c.json) })).sort(byKey);
      pieces.excludedAreaDeg2 = M.areaDeg2(excluded.json);
    }
    pieces.forEach((piece, k) => {
      const cells = mocs.length ? maskCells(M, zone.cells, piece.json) : zone.cells.slice();
      const d = describeCells(M, cells);
      out.push({ id: mocs.length ? zone.id + '/' + (k + 1) : zone.id, zoneId: zone.id, key: piece.key, mocs: mocs.map(m => m.key), json: piece.json, cells,
        probability: d.probability, mocProbability: M.mocProbability(posterior, piece.json), areaDeg2: M.areaDeg2(piece.json), centroid: d.centroid,
        hemisphere: d.hemisphere, maxDensity: d.maxDensity, zoneExcludedAreaDeg2: pieces.excludedAreaDeg2 == null ? 0 : pieces.excludedAreaDeg2 });
    });
  }
  if (out.length > MAX_TARGETS)                                       // without MOCs every selected zone is a target
    throw Object.assign(Error(thousands(out.length) + ' zones are selected; GW Tiling accepts at most ' + thousands(MAX_TARGETS) + ' targets.'),
      { code: 'too-fragmented', pieces: out.length, limit: MAX_TARGETS });
  out.sort((a, b) => b.probability - a.probability || byKey(a, b));   // planning order: GW probability of the target
  const objective = out.length ? await geometry.union(out.map(t => t.json)) : { json: {} };
  return { targets: out, empty, objectiveJson: objective.json, objectiveAreaDeg2: M.areaDeg2(objective.json),
    objectiveProbability: out.reduce((s, t) => s + t.probability, 0) };
}

/* --------------------------------------------------------------------- plan ----------------------------------------- */
async function plan({ posterior, targets: list, fov, overlap = 0, maxNew, accepted = [], probOrder = 12, shortlist = DEFAULT_SHORTLIST,
  continuationTolerance = 0, metrics = 'full', scoreReuse = true, onPlace = null, shouldStop = () => false, progress = () => {} }) {
  const { M, T, O } = lib();
  M.configValid({ ...fov, ra: 0, dec: 0 });
  if (!Number.isInteger(maxNew) || maxNew < 1) throw Error('The maximum number of new FoVs must be a positive integer');
  if (!O.OVERLAP_CHOICES.includes(overlap)) throw Error('Area overlap must be 0–50 % in steps of 5 %');
  if (!Array.isArray(list) || !list.length) throw Error('No target region');
  if (!(typeof continuationTolerance === 'number' && continuationTolerance >= 0 && continuationTolerance < 1)) throw Error('The continuation tolerance must be a number in [0, 1)');
  if (metrics !== 'full' && metrics !== 'final-objective') throw Error("metrics must be 'full' or 'final-objective'");
  accepted.forEach(M.configValid);
  const t0 = now(); let slice = now();
  const pause = async () => { if (now() - slice < 20) return !shouldStop(); await yieldTurn(); slice = now(); return !shouldStop(); };
  const R = T.outerRadius(fov), fovs = [], contiguity = [], transfers = [], perTarget = [];
  const previous = () => accepted.concat(fovs.map(f => f.config));
  const isDuplicate = c => previous().some(p => { const u = M.vec(p.ra, p.dec), v = M.vec(c.ra, c.dec); return Math.hypot(u[0] - v[0], u[1] - v[1], u[2] - v[2]) < 1e-9 * Math.PI / 180; });
  let stop = 'complete', lastIndex = null, lastTarget = null, placements = 0, exactCalls = 0, reusedScores = 0;
  for (let ti = 0; ti < list.length; ti++) {
    const target = list[ti];
    if (fovs.length >= maxNew) { perTarget.push({ id: target.id, status: 'not-visited (budget)', fovs: 0 }); stop = 'budget'; continue; }
    const s = T.regionSamples(target.cells), forNear = T.pointIndex(s), N = s.n;
    const regionArea = s.a.reduce((a, b) => a + b, 0), regionProb = s.w.reduce((a, b) => a + b, 0);
    const negligible = T.NEGLIGIBLE_FRACTION * regionProb / regionArea * T.fovArea(fov);
    const covered = new Uint8Array(N);
    const cover = (c, r = R) => { const list = []; forNear(c.ra, c.dec, r, j => { if (M.inside(s.points[j], c)) list.push(j); }); return list; };
    // Each previous FoV with its own outer radius: accepted FoVs may be larger than the planned one (fix of stage I-4;
    // with the radius of the planned FoV, the points of a larger accepted FoV far from its centre were left uncovered).
    for (const c of previous()) for (const j of cover(c, T.outerRadius(c))) covered[j] = 1;
    const score = T.exactScorer({ cells: target.cells }, probOrder);
    // Exact ΔP reuse (stage I-5; scoreReuse: false disables it, for verification). The engine visits, for a FoV c,
    // only nodes whose centres lie within outerRadius(c) + 2 rMax (+0.01) of c: the target cells selected by the
    // exact scorer (centres within outerRadius(c) + cell radius + 0.01) and their descendants (within one cell radius).
    // CoverageMath classifies a node of radius r <= rMax as outside a FoV p, before any other test, when their
    // separation exceeds cap(p) + r. A FoV p farther than outerRadius(c) + 3 rMax + cap(p) (+ margin) from c is thus
    // "outside" for every node: it changes neither the refinement nor any classification, so the ΔP of c computed before
    // p was placed is the ΔP with p, bit for bit. The value is reused only if this holds for every FoV placed since.
    let rMax = 0; for (const c of target.cells) rMax = Math.max(rMax, 90 / Math.pow(2, c.order));
    const scores = new Map();
    const exact = c => {
      const prev = previous(), key = c.ra + ',' + c.dec, hit = scoreReuse ? scores.get(key) : undefined;
      if (hit) {
        const reach = T.outerRadius(c) + 3 * rMax + REUSE_MARGIN_DEG;
        let far = true;
        for (let k = hit.n; k < prev.length && far; k++) far = separationDeg(c, prev[k]) > reach + engineCap(prev[k]);
        if (far) { hit.n = prev.length; reusedScores++; return hit.gain; }
      }
      exactCalls++;
      const gain = score(c, prev);
      if (scoreReuse) scores.set(key, { gain, n: prev.length });
      return gain;
    };
    const record = { id: target.id, probability: target.probability, negligible, fovs: 0 };
    if (regionProb < negligible) { perTarget.push({ ...record, status: 'below threshold (tiny target)' }); continue; }
    // Start: the highest-density cell with uncovered sample points (sample points follow the order of the cells).
    let start = null;
    { let k = 0; for (const c of target.cells) { const m = c.order >= 9 ? 1 : Math.pow(4, 9 - c.order); let open = false; for (let j = k; j < k + m; j++) if (!covered[j]) { open = true; break; } k += m;
      if (!open) continue; const d = c.p / omega(c.order), u = 4 * Math.pow(4, c.order) + c.pixel;
      if (!start || d > start.density || (d === start.density && u < start.uniq)) start = { density: d, uniq: u, ra: c.ra, dec: c.dec, order: c.order, pixel: c.pixel }; } }
    if (!start) { perTarget.push({ ...record, status: 'already covered' }); continue; }
    const startConfig = { ...fov, ra: start.ra, dec: start.dec }, startGain = exact(startConfig);
    if (!(startGain > 0)) { perTarget.push({ ...record, status: 'already covered' }); continue; }
    const place = (config, kind, anchor, extra) => {
      const index = fovs.length, list = cover(config);
      let gainEstimate = 0; for (const j of list) if (!covered[j]) { gainEstimate += s.w[j]; covered[j] = 1; }
      fovs.push({ index, targetId: target.id, zoneId: target.zoneId, kind, anchor, config, ra: config.ra, dec: config.dec, deltaPTarget: extra.deltaP,
        estimate: gainEstimate, direction: extra.direction || null, overlap: extra.overlap || null, contact: extra.contact || null, startCell: extra.startCell || null,
        bestDeltaPTarget: extra.bestDeltaP == null ? null : extra.bestDeltaP, continuationPreferred: !!extra.continuationPreferred,
        // continuationTolerance > 0, branch steps only: best exact ΔP among the FoVs contiguous to the previous FoV that
        // were scored (null: none was useful); undefined when it was not evaluated.
        ...(extra.continuationGain !== undefined ? { continuationDeltaPTarget: extra.continuationGain } : {}) });
      lastIndex = index;
      // Stage I-5: each FoV is final once placed (no backtracking); the caller may start its official metrics now.
      if (onPlace) onPlace({ index, ra: config.ra, dec: config.dec, kind, anchor, targetId: target.id });
      return index;
    };
    if (lastTarget) {
      const from = fovs[lastIndex], u = M.vec(from.ra, from.dec), v = M.vec(startConfig.ra, startConfig.dec);
      transfers.push({ from: lastIndex, to: fovs.length, fromTarget: lastTarget.id, toTarget: target.id,
        distanceDeg: 2 * Math.asin(Math.min(1, Math.hypot(u[0] - v[0], u[1] - v[1], u[2] - v[2]) / 2)) * DEG });
    }
    const seq = [place(startConfig, lastTarget ? 'transfer' : 'start', null,
      { deltaP: startGain, startCell: { order: start.order, pixel: start.pixel, densityPerSr: start.density } })];
    const placementsOf = new Map();                       // anchor index -> its 8 contiguous placements (cached)
    let status = 'no useful candidate';
    while (fovs.length < maxNew) {
      progress(fovs.length / maxNew, 'Target ' + target.id + ': FoV ' + (fovs.length + 1));
      const candidates = [];
      for (const a of seq) {
        if (!placementsOf.has(a)) {
          const list = [];
          for (const dir of O.DIRECTIONS) {
            let r; try { r = O.placeContiguous(fovs[a].config, fov, dir, overlap); } catch (e) { r = { ok: false }; }
            placements++;
            if (r.ok) list.push({ anchor: a, dir, config: { ...fov, ra: r.config.ra, dec: r.config.dec }, overlap: r.overlap, contact: r.contact, points: cover(r.config) });
            if (!(await pause())) return null;
          }
          placementsOf.set(a, list);
        }
        for (const x of placementsOf.get(a)) {
          if (isDuplicate(x.config)) continue;
          let e = 0; for (const j of x.points) if (!covered[j]) e += s.w[j];
          if (e >= negligible) candidates.push({ ...x, estimate: e });
        }
      }
      if (!candidates.length) break;
      candidates.sort((a, b) => b.estimate - a.estimate || seq.indexOf(a.anchor) - seq.indexOf(b.anchor) || O.DIRECTIONS.indexOf(a.dir) - O.DIRECTIONS.indexOf(b.dir));
      let best = null;
      const scored = new Map();
      for (const x of candidates.slice(0, shortlist)) { const g = exact(x.config); scored.set(x, g); if (g > 0 && (!best || g > best.gain)) best = { ...x, gain: g }; if (!(await pause())) return null; }
      if (!best) break;
      // R1 (stage I-4), only when continuationTolerance > 0: when the best exact gain is anchored to an earlier FoV, a
      // candidate contiguous to the PREVIOUS FoV is taken instead if its exact gain is at least (1 - tolerance) x the
      // best one. Candidates: the continuations in the shortlist; if there is none, the continuation with the best
      // estimate, re-scored exactly (if it beats every scored branch it is simply the best FoV). The gain given up is
      // recorded (bestDeltaPTarget - deltaPTarget).
      let chosen = best, continuationGain;
      if (continuationTolerance > 0 && best.anchor !== lastIndex) {
        const continuations = candidates.filter(x => x.anchor === lastIndex);
        let pool = continuations.filter(x => scored.has(x));
        if (!pool.length && continuations.length) { scored.set(continuations[0], exact(continuations[0].config)); pool = [continuations[0]]; if (!(await pause())) return null; }
        continuationGain = pool.length ? Math.max(...pool.map(x => scored.get(x))) : null;   // null: no useful FoV contiguous to the previous one
        let top = null;
        for (const x of pool) { const g = scored.get(x); if (g > 0 && (!top || g > top.gain)) top = { ...x, gain: g }; }
        if (top && top.gain > best.gain) best = chosen = top;            // the re-scored continuation beats every scored branch
        else if (top && top.gain >= (1 - continuationTolerance) * best.gain) chosen = top;
      }
      const kind = chosen.anchor === lastIndex ? 'contiguous' : 'branch', index = place(chosen.config, kind, chosen.anchor,
        { deltaP: chosen.gain, direction: chosen.dir, overlap: chosen.overlap, contact: chosen.contact, bestDeltaP: best.gain, continuationPreferred: chosen !== best, continuationGain });
      contiguity.push({ from: chosen.anchor, to: index, direction: chosen.dir, relation: chosen.contact ? 'contact' : 'overlap',
        overlapPercent: chosen.overlap && !chosen.contact ? [100 * chosen.overlap.lo, 100 * chosen.overlap.hi] : null, contactGapDeg: chosen.contact ? chosen.contact.gap : null });
      seq.push(index);
      if (!(await pause())) return null;
    }
    if (fovs.length >= maxNew) { status = 'budget reached'; if (ti < list.length - 1) stop = 'budget'; }
    perTarget.push({ ...record, status, fovs: seq.length, deltaPTarget: seq.reduce((t, i) => t + fovs[i].deltaPTarget, 0) });
    lastTarget = target;
  }
  if (fovs.length >= maxNew && stop !== 'budget') stop = 'budget';
  // Objective (union of all targets) and official whole-sky probabilities, in the operational order.
  // metrics 'final-objective' (stage I-4): only the objective P(cum) of the whole plan, i.e. the same call as for the
  // last FoV of 'full'; the official whole-sky P(FoV), P(new), P(cum) are left to the application's own engine.
  const allCells = list.flatMap(t => t.cells), prevAcc = accepted.slice();
  let objectiveCovered = 0;
  if (metrics === 'full') {
    for (const f of fovs) {
      const o = M.integratePosteriorFoV({ cells: allCells }, f.config, prevAcc, probOrder), w = M.integratePosteriorFoV(posterior, f.config, prevAcc, probOrder);
      f.objective = { pFoV: o.pFoV, pNew: o.pNew, pCum: o.pCum };
      f.official = { pFoV: w.pFoV, pNew: w.pNew, pCum: w.pCum };
      prevAcc.push(f.config);
      if (!(await pause())) return null;
    }
    objectiveCovered = fovs.length ? fovs[fovs.length - 1].objective.pCum : 0;
  } else if (fovs.length) {
    const before = prevAcc.concat(fovs.slice(0, -1).map(f => f.config));
    objectiveCovered = M.integratePosteriorFoV({ cells: allCells }, fovs[fovs.length - 1].config, before, probOrder).pCum;
    if (!(await pause())) return null;
  }
  const preferred = fovs.filter(f => f.continuationPreferred);
  return { fovs: fovs.map(({ config, ...rest }) => ({ ...rest, shape: config.shape, width: config.width, height: config.height, radius: config.radius, pa: config.pa })),
    contiguity, transfers, perTarget, stop, overlap, probOrder, metrics,
    continuation: { tolerance: continuationTolerance, preferred: preferred.length, deltaPGivenUp: preferred.reduce((t, f) => t + (f.bestDeltaPTarget - f.deltaPTarget), 0) },
    objectiveProbability: list.reduce((t, x) => t + x.probability, 0), objectiveCovered,
    stats: { placements, exactCalls, reusedScores, ms: now() - t0 } };
}

global.GrawitaRegionPlanner = Object.freeze({ zones, targets, plan, maskCells: (cells, json) => maskCells(lib().M, cells, json), geometricKey, DEFAULT_SHORTLIST, MAX_TARGETS });
})(typeof window !== 'undefined' ? window : globalThis);
