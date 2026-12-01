/* GRAWITA GW credible volume (DYNAMIC-GW-SKYMAP, galaxies): which galaxies lie inside the 3D credible volume of the
 * loaded sky map, and at which credible level each one is found.
 *
 * It is the published recipe of ligo.skymap `crossmatch` (Singer et al. 2016, ApJL 829, L15), written again here in
 * plain JavaScript and checked against it: from the bundled sky map alone it recomputes the two columns of the bundled
 * GLADE+ V90 catalogue for its 23,935 galaxies, `searched_prob_2d` bit for bit and `searched_prob_vol` within 1e-12
 * (tests/verify_gw_volume_node.js).
 *
 *  2D   The rows of the map are ranked by decreasing PROBDENSITY (ties: decreasing UNIQ); the level of a position is the
 *       cumulative probability down to the row that contains it (probability of a row = PROBDENSITY x its area).
 *  3D   A grid of 1,000 steps in distance up to max_r = 6 x the mean distance of the map. The mean is recomputed from
 *       DISTMU and DISTSIGMA of every row (the header keyword DISTMEAN differs in the 7th digit and would move
 *       galaxies across the steps). A voxel is one row x one shell around r = k * d_r (k = 1..999):
 *           volume       dV = (r^2 + d_r^2 / 12) * d_r * area
 *           probability  dP = exp(-(r - DISTMU)^2 / (2 DISTSIGMA^2)) * PROBDENSITY * DISTNORM / (DISTSIGMA sqrt(2 pi)) * dV
 *       Voxels are ranked by decreasing dP / dV. The credible volume of a level is the set of voxels ranked before the
 *       cumulative probability reaches it; the level of a galaxy is the cumulative probability down to its own voxel:
 *       the row that contains it and the last grid radius not above its distance (below the first radius the recipe
 *       takes the last shell, as numpy does with index -1: kept, it concerns distances below max_r / 1000).
 *       The grid is never stretched to the farthest galaxy given (ligo.skymap does that when a galaxy is beyond max_r):
 *       a galaxy beyond max_r is outside every volume and gets level 1.
 *
 * No array of voxels is kept (19 million for a BAYESTAR map): the density at which a level is reached comes from a
 * histogram of the IEEE-754 bit patterns of dP / dV (65,536 classes) and an exact sort of the one class in which the
 * level falls; the levels of the galaxies come from one sweep over the voxels denser than the least dense galaxy, with
 * a binary search among the galaxies' own densities. Against a full sort of every voxel: the same threshold bit for
 * bit and the same members; the levels differ only by the order of the sums (below 1e-10).
 *
 * The map is read from its FITS bytes, the columns as they are: the Coverage engine keeps probabilities normalised to
 * 1, from which PROBDENSITY cannot be recovered to the last bit. The rows must be those of the validated posterior
 * (checked by the caller with `rows` and `sameCells`). Runs in its own Web Worker started from a Blob (CSP worker-src
 * blob:); if a Worker cannot start, the same code runs on the main thread. Nothing is fetched, stored or sent. */
(function (global) {
'use strict';

/* Engine core. Its source text is also the body of the Worker, so it is self-contained. */
function volumeCore() {
  'use strict';
  const NR = 1000, S2PI = Math.sqrt(2 * Math.PI), MAX_ROWS = 1000000, DEG2 = (180 / Math.PI) * (180 / Math.PI);
  let map = null;

  // ---- the columns of the multi-order table, as stored
  function readColumns(buffer) {
    const bytes = new Uint8Array(buffer), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let pos = 0, hdu = 0;
    const text = (at, n) => { let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode(bytes[at + i]); return s; };
    while (pos + 2880 <= bytes.length && hdu < 16) {
      const h = {};
      let end = false, blocks = 0;
      while (!end) {
        if (pos + 2880 > bytes.length || ++blocks > 400) throw Error('Not a readable FITS file');
        for (let c = 0; c < 36 && !end; c++) {
          const line = text(pos + c * 80, 80), key = line.slice(0, 8).trim();
          if (key === 'END') { end = true; break; }
          if (line[8] !== '=' || key in h) continue;
          const raw = line.slice(10), quoted = /^\s*'((?:[^']|'')*)'/.exec(raw);
          h[key] = quoted ? quoted[1].trim() : raw.split('/')[0].trim();
        }
        pos += 2880;
      }
      const naxis1 = Number(h.NAXIS1) || 0, naxis2 = Number(h.NAXIS2) || 0, table = hdu > 0 && h.XTENSION === 'BINTABLE';
      let size = 0;
      if (hdu > 0) size = naxis1 * naxis2 + (Number(h.PCOUNT) || 0);
      else { const n = Number(h.NAXIS) || 0; if (n > 0) { size = Math.abs(Number(h.BITPIX) || 0) / 8; for (let i = 1; i <= n; i++) size *= Number(h['NAXIS' + i]) || 0; } }
      if (table) {
        const cols = {};
        let off = 0;
        for (let i = 1; i <= (Number(h.TFIELDS) || 0); i++) {
          const f = /^(\d*)([A-Z])/.exec(h['TFORM' + i] || ''), width = f && { K: 8, D: 8, E: 4, J: 4, I: 2, B: 1, A: 1, L: 1 }[f[2]];
          if (!width) throw Error('Unsupported column format in the sky map: ' + String(h['TFORM' + i]));
          const name = String(h['TTYPE' + i] || '').toUpperCase();
          if (!(name in cols)) cols[name] = { off, type: f[2], zero: h['TZERO' + i] };
          off += (f[1] === '' ? 1 : Number(f[1])) * width;
        }
        const uc = cols.UNIQ || cols.NUNIQ, dc = cols.PROBDENSITY, pc = cols.PROB;
        if (uc && (dc || pc)) {
          if (uc.zero !== undefined && Number(uc.zero) !== 0) throw Error('Unsigned UNIQ column (TZERO) is not read');
          if (naxis2 > MAX_ROWS) throw Error('Too many cells in the sky map');
          if (off > naxis1 || pos + naxis1 * naxis2 > bytes.length) throw Error('Truncated sky map table');
          const n = naxis2, num = (col, at) => col.type === 'D' ? view.getFloat64(at + col.off, false) : col.type === 'E' ? view.getFloat32(at + col.off, false) : NaN;
          const out = { n, order: new Uint8Array(n), pixel: new Float64Array(n), uniq: new Float64Array(n), dens: new Float64Array(n), mu: new Float64Array(n), sigma: new Float64Array(n), norm: new Float64Array(n),
            distance: !!(cols.DISTMU && cols.DISTSIGMA && cols.DISTNORM) };
          for (let i = 0; i < n; i++) {
            const at = pos + i * naxis1;
            let u;
            if (uc.type === 'K') { const b = view.getBigInt64(at + uc.off, false); if (b < 4n || b > 9007199254740991n) throw Error('Invalid UNIQ at row ' + i); u = Number(b); }
            else if (uc.type === 'J') u = view.getInt32(at + uc.off, false);
            else throw Error('Unsupported UNIQ column');
            if (!(u >= 4)) throw Error('Invalid UNIQ at row ' + i);
            const o = Math.floor(Math.log2(u / 4) / 2), area = Math.PI / (3 * Math.pow(4, o));
            out.uniq[i] = u; out.order[i] = o; out.pixel[i] = u - 4 * Math.pow(4, o);
            const d = dc ? num(dc, at) : num(pc, at) / area;
            if (!Number.isFinite(d) || d < 0) throw Error('Invalid probability at row ' + i);
            out.dens[i] = d;
            out.mu[i] = out.distance ? num(cols.DISTMU, at) : NaN; out.sigma[i] = out.distance ? num(cols.DISTSIGMA, at) : NaN; out.norm[i] = out.distance ? num(cols.DISTNORM, at) : NaN;
          }
          return out;
        }
      }
      pos += Math.ceil(size / 2880) * 2880; hdu++;
    }
    throw Error('No multi-order sky map table (UNIQ with PROBDENSITY) in this file');
  }

  // ---- complementary error function, relative accuracy about 1e-16 (W. J. Cody, Math. Comp. 23, 1969)
  function erfc(x) {
    const ax = Math.abs(x);
    let r;
    if (ax < 0.46875) {
      const a = [3.16112374387056560e00, 1.13864154151050156e02, 3.77485237685302021e02, 3.20937758913846947e03, 1.85777706184603153e-1], b = [2.36012909523441209e01, 2.44024637934444173e02, 1.28261652607737228e03, 2.84423683343917062e03];
      const y = ax > 1.11e-16 ? x * x : 0;
      let xn = a[4] * y, xd = y;
      for (let i = 0; i < 3; i++) { xn = (xn + a[i]) * y; xd = (xd + b[i]) * y; }
      return 1 - x * (xn + a[3]) / (xd + b[3]);
    }
    if (ax <= 4) {
      const c = [5.64188496988670089e-1, 8.88314979438837594e00, 6.61191906371416295e01, 2.98635138197400131e02, 8.81952221241769090e02, 1.71204761263407058e03, 2.05107837782607147e03, 1.23033935479799725e03, 2.15311535474403846e-8],
        d = [1.57449261107098347e01, 1.17693950891312499e02, 5.37181101862009858e02, 1.62138957456669019e03, 3.29079923573345963e03, 4.36261909014324716e03, 3.43936767414372164e03, 1.23033935480374942e03];
      let xn = c[8] * ax, xd = ax;
      for (let i = 0; i < 7; i++) { xn = (xn + c[i]) * ax; xd = (xd + d[i]) * ax; }
      r = (xn + c[7]) / (xd + d[7]);
    } else {
      const p = [3.05326634961232344e-1, 3.60344899949804439e-1, 1.25781726111229246e-1, 1.60837851487422766e-2, 6.58749161529837803e-4, 1.63153871373020978e-2], q = [2.56852019228982242e00, 1.87295284992346725e00, 5.27905102951428412e-1, 6.05183413124413191e-2, 2.33520497626869185e-3];
      const y = 1 / (ax * ax);
      let xn = p[5] * y, xd = y;
      for (let i = 0; i < 4; i++) { xn = (xn + p[i]) * y; xd = (xd + q[i]) * y; }
      r = y * (xn + p[4]) / (xd + q[4]); r = (5.6418958354775628695e-1 - r) / ax;
    }
    const ysq = Math.trunc(ax * 16) / 16, del = (ax - ysq) * (ax + ysq);
    r = Math.exp(-ysq * ysq) * Math.exp(-del) * r;
    return x < 0 ? 2 - r : r;
  }
  // Mean of p(r) proportional to r^2 N(r; mu, sigma) on r >= 0: I_k = integral of r^k N(r) dr, I_k = mu I_(k-1) + (k-1) sigma^2 I_(k-2).
  function conditionalMean(mu, sigma) {
    const x = mu / sigma, I0 = 0.5 * erfc(-x / Math.SQRT2), I1 = mu * I0 + sigma * Math.exp(-0.5 * x * x) / S2PI, I2 = mu * I1 + sigma * sigma * I0, I3 = mu * I2 + 2 * sigma * sigma * I1;
    return I3 / I2;
  }
  // HEALPix NESTED pixel of a position (degrees) at `order` (<= 17 here: exact in doubles)
  function ang2pixNest(order, raDeg, decDeg) {
    const nside = Math.pow(2, order), z = Math.sin(decDeg * Math.PI / 180), za = Math.abs(z);
    let tt = (raDeg / 90) % 4;
    if (tt < 0) tt += 4;
    let face, ix, iy;
    if (za <= 2 / 3) {
      const t1 = nside * (0.5 + tt), t2 = nside * (z * 0.75), jp = Math.floor(t1 - t2), jm = Math.floor(t1 + t2), ifp = Math.floor(jp / nside), ifm = Math.floor(jm / nside);
      face = ifp === ifm ? ((ifp & 3) | 4) : (ifp < ifm ? (ifp & 3) : ((ifm & 3) + 8));
      ix = jm & (nside - 1); iy = nside - (jp & (nside - 1)) - 1;
    } else {
      let ntt = Math.floor(tt);
      if (ntt >= 4) ntt = 3;
      const tp = tt - ntt, tmp = nside * Math.sqrt(3 * (1 - za));
      let jp = Math.floor(tp * tmp), jm = Math.floor((1 - tp) * tmp);
      if (jp >= nside) jp = nside - 1;
      if (jm >= nside) jm = nside - 1;
      if (z >= 0) { face = ntt; ix = nside - jm - 1; iy = nside - jp - 1; } else { face = ntt + 8; ix = jp; iy = jm; }
    }
    let ipf = 0;
    for (let b = 0; b < order; b++) ipf += (((ix >> b) & 1) + 2 * ((iy >> b) & 1)) * Math.pow(4, b);
    return face * nside * nside + ipf;
  }

  // ---- one map: grid, 2D ranking, pixel lookup
  function load(buffer) {
    const sm = readColumns(buffer), n = sm.n, dA = new Float64Array(n), amp = new Float64Array(n), prob2d = new Float64Array(n);
    let maxOrder = 0, rbar = 0, noDistance = 0, probNoDistance = 0;
    for (let i = 0; i < n; i++) {
      dA[i] = Math.PI / (3 * Math.pow(4, sm.order[i]));
      if (sm.order[i] > maxOrder) maxOrder = sm.order[i];
      const p = sm.dens[i] * dA[i];
      if (Number.isFinite(sm.mu[i]) && Number.isFinite(sm.sigma[i])) rbar += p * conditionalMean(sm.mu[i], sm.sigma[i]);
      const a = sm.dens[i] * sm.norm[i] / (sm.sigma[i] * S2PI);
      if (a > 0 && Number.isFinite(a) && Number.isFinite(sm.mu[i]) && sm.sigma[i] > 0) amp[i] = a; else { amp[i] = 0; noDistance++; probNoDistance += p; }
    }
    if (maxOrder > 17) throw Error('Sky map cells deeper than order 17 are not read');
    // 2D: decreasing PROBDENSITY, ties by decreasing UNIQ; cumulative probability of each row
    const rank = new Uint32Array(n);
    for (let i = 0; i < n; i++) rank[i] = i;
    rank.sort((a, b) => (sm.dens[b] - sm.dens[a]) || (sm.uniq[b] - sm.uniq[a]));
    let acc = 0;
    for (let k = 0; k < n; k++) { const i = rank[k]; acc += sm.dens[i] * dA[i]; prob2d[i] = acc; }
    const byOrder = new Map();
    for (let i = 0; i < n; i++) { let m = byOrder.get(sm.order[i]); if (!m) byOrder.set(sm.order[i], m = new Map()); m.set(sm.pixel[i], i); }
    const orders = Array.from(byOrder.keys()).sort((a, b) => b - a);
    const usable = sm.distance && Number.isFinite(rbar) && rbar > 0 && noDistance < n, maxR = usable ? 6 * rbar : NaN, dR = maxR / NR, nb = NR - 1;
    const r = new Float64Array(nb), shell = new Float64Array(nb);
    if (usable) for (let j = 0; j < nb; j++) { r[j] = dR * (j + 1); shell[j] = (r[j] * r[j] + dR * dR / 12) * dR; }
    map = { sm, n, nb, dA, amp, prob2d, byOrder, orders, maxOrder, usable, distMean: rbar, maxR, dR, r, shell, sum2d: acc };
    return { rows: n, maxOrder, hasDistance: usable, distMean: usable ? rbar : null, maxR: usable ? maxR : null, dR: usable ? dR : null, sum2d: acc, rowsWithoutDistance: noDistance, probWithoutDistance: probNoDistance };
  }
  function need(distance) { if (!map) throw Error('No sky map in the volume engine'); if (distance && !map.usable) throw Error('This sky map has no usable distance columns: no 3D volume.'); return map; }
  function rowAt(g, ra, dec) {
    if (!(ra >= 0 && ra < 360) || !(dec >= -90 && dec <= 90)) return -1;
    const deep = ang2pixNest(g.maxOrder, ra, dec);
    for (const o of g.orders) { const row = g.byOrder.get(o).get(Math.floor(deep / Math.pow(4, g.maxOrder - o))); if (row !== undefined) return row; }
    return -1;
  }
  // rows with the same cells, in the same order, as the posterior of the Coverage panel
  function sameCells(order, pixel) {
    const g = need(false);
    if (order.length !== g.n || pixel.length !== g.n) return false;
    for (let i = 0; i < g.n; i++) if (order[i] !== g.sm.order[i] || pixel[i] !== g.sm.pixel[i]) return false;
    return true;
  }

  // ---- 3D: the density at which the cumulative probability reaches `level`, and the sky footprint of that volume
  function volume(level, progress) {
    const g = need(true), { sm, n, nb, dA, amp, r, shell } = g;
    if (!(level > 0 && level < 1)) throw Error('A volume level must be strictly between 0 and 1');
    const f = new Float64Array(1), u = new Uint32Array(f.buffer), hist = new Float64Array(65536), histV = new Float64Array(65536), cnt = new Uint32Array(65536);
    let total = 0;
    for (let i = 0; i < n; i++) {
      const a = amp[i];
      if (a > 0) { const mu = sm.mu[i], sg = sm.sigma[i], da = dA[i];
        for (let j = 0; j < nb; j++) { const z = (r[j] - mu) / sg, dv = shell[j] * da; let p = Math.exp(-0.5 * z * z) * a * dv; if (p !== p) p = 0; f[0] = p / dv; const b = u[1] >>> 16; hist[b] += p; histV[b] += dv; cnt[b]++; total += p; } }
      if (progress && (i & 1023) === 0) progress(0.45 * i / n, 'Ranking the voxels');
    }
    if (!(total >= level)) return { reachable: false, level, totalOnGrid: total };
    let above = 0, aboveV = 0, b = 65535;
    for (; b >= 0; b--) { if (above + hist[b] >= level) break; above += hist[b]; aboveV += histV[b]; }
    const m = cnt[b], ks = new Float64Array(m), ps = new Float64Array(m), vs = new Float64Array(m), dvs = new Float64Array(m);
    let w = 0, inside = 0;
    for (let i = 0; i < n; i++) {
      const a = amp[i];
      if (a > 0) { const mu = sm.mu[i], sg = sm.sigma[i], da = dA[i];
        for (let j = 0; j < nb; j++) { const z = (r[j] - mu) / sg, dv = shell[j] * da; let p = Math.exp(-0.5 * z * z) * a * dv; if (p !== p) p = 0; f[0] = p / dv; const bb = u[1] >>> 16;
          if (bb > b) inside++; else if (bb === b) { ks[w] = f[0]; ps[w] = p; vs[w] = i * nb + j; dvs[w] = dv; w++; } } }
      if (progress && (i & 1023) === 0) progress(0.45 + 0.45 * i / n, 'Finding the level');
    }
    const idx = new Uint32Array(m);
    for (let k = 0; k < m; k++) idx[k] = k;
    idx.sort((x, y) => (ks[y] - ks[x]) || (vs[y] - vs[x]));
    // The volume enclosed (Mpc^3, luminosity distances as they are, no cosmology): the volumes of the voxels denser than the
    // threshold, plus the share of the voxel that crosses the level, as ligo.skymap does for its contour volumes
    // (np.interp(level, cumulative probability, cumulative volume) over the voxels in decreasing density).
    let c = above, cv = aboveV, tau = null, volumeMpc3 = null;
    for (let k = 0; k < m; k++) { const before = c, p = ps[idx[k]]; c += p; if (c >= level) { tau = ks[idx[k]]; volumeMpc3 = cv + (p > 0 ? (level - before) / p : 0) * dvs[idx[k]]; break; } cv += dvs[idx[k]]; inside++; }
    // footprint: rows with at least one voxel denser than tau; its distance span
    const rows = [];
    let area = 0, p2 = 0, jmin = nb, jmax = -1;
    for (let i = 0; i < n; i++) {
      const a = amp[i];
      if (!(a > tau)) continue;
      const mu = sm.mu[i], sg = sm.sigma[i], half = sg * Math.sqrt(2 * Math.log(a / tau)), j0 = Math.max(0, Math.floor((mu - half) / g.dR) - 2), j1 = Math.min(nb - 1, Math.ceil((mu + half) / g.dR) + 1);
      let any = false;
      for (let j = j0; j <= j1; j++) { const z = (r[j] - mu) / sg, dv = shell[j] * dA[i]; let p = Math.exp(-0.5 * z * z) * a * dv; if (p !== p) p = 0; if (p / dv > tau) { any = true; if (j < jmin) jmin = j; if (j > jmax) jmax = j; } }
      if (any) { rows.push(i); area += dA[i]; p2 += sm.dens[i] * dA[i]; }
    }
    const fo = new Uint8Array(rows.length), fp = new Float64Array(rows.length);
    for (let k = 0; k < rows.length; k++) { fo[k] = sm.order[rows[k]]; fp[k] = sm.pixel[rows[k]]; }
    if (progress) progress(1, 'Volume ready');
    return { reachable: true, level, tau, volumeMpc3, totalOnGrid: total, voxelsInside: inside, crossingClassVoxels: m,
      footprint: { cells: rows.length, deg2: area * DEG2, prob2d: p2, rMin: jmax < 0 ? null : Math.max(0, r[jmin] - g.dR), rMax: jmax < 0 ? null : r[jmax] + g.dR, order: fo, pixel: fp } };
  }

  // ---- galaxies: 2D level of each one; member of the volume (density above tau); 3D level of the members
  function crossmatch(ra, dec, dist, tau, progress) {
    const g = need(false), { sm, n, nb, dA, amp, r, shell } = g, G = ra.length;
    if (dec.length !== G || dist.length !== G) throw Error('Galaxy arrays of different lengths');
    const level2d = new Float64Array(G), levelVol = new Float64Array(G).fill(NaN), inside = new Uint8Array(G), row = new Int32Array(G), key = new Float64Array(G);
    const volumeWanted = g.usable && tau > 0 && Number.isFinite(tau), members = [];
    for (let q = 0; q < G; q++) {
      const i = rowAt(g, ra[q], dec[q]);
      row[q] = i; level2d[q] = i < 0 ? NaN : g.prob2d[i];
      if (!volumeWanted || i < 0) continue;
      const d = dist[q];
      if (!(d >= 0) || !Number.isFinite(d)) continue;                    // no distance: no 3D level
      if (d > g.maxR) { levelVol[q] = 1; continue; }                      // beyond the grid: outside every volume
      let j = Math.min(nb, Math.floor(d / g.dR)) - 1;
      if (j < 0) j = nb - 1;                                              // as numpy index -1 in the published recipe
      if (!(amp[i] > 0)) continue;
      const z = (r[j] - sm.mu[i]) / sm.sigma[i], dv = shell[j] * dA[i];
      let p = Math.exp(-0.5 * z * z) * amp[i] * dv;
      if (p !== p) p = 0;
      key[q] = p / dv;
      if (key[q] > tau) { inside[q] = 1; members.push(q); }
    }
    if (members.length) {
      members.sort((a, b) => key[b] - key[a]);
      const K = members.length, th = new Float64Array(K), diff = new Float64Array(K + 1);
      for (let k = 0; k < K; k++) th[k] = key[members[k]];
      const tmin = th[K - 1];
      for (let i = 0; i < n; i++) {
        const a = amp[i];
        if (a >= tmin) {
          const mu = sm.mu[i], sg = sm.sigma[i], da = dA[i], half = sg * Math.sqrt(2 * Math.log(a / tmin)), j0 = Math.max(0, Math.floor((mu - half) / g.dR) - 2), j1 = Math.min(nb - 1, Math.ceil((mu + half) / g.dR) + 1);
          for (let j = j0; j <= j1; j++) {
            const z = (r[j] - mu) / sg, dv = shell[j] * da;
            let p = Math.exp(-0.5 * z * z) * a * dv;
            if (p !== p) p = 0;
            const k = p / dv;
            if (!(k >= tmin)) continue;
            let lo = 0, hi = K;
            while (lo < hi) { const mid = (lo + hi) >> 1; if (th[mid] <= k) hi = mid; else lo = mid + 1; }
            diff[lo] += p;                                                // the first galaxy not denser than this voxel, and every later one, include it
          }
        }
        if (progress && (i & 1023) === 0) progress(i / n, 'Levels of the galaxies');
      }
      let c = 0;
      for (let k = 0; k < K; k++) { c += diff[k]; levelVol[members[k]] = c; }
    }
    if (progress) progress(1, 'Galaxies ready');
    return { level2d, levelVol, inside, row, members: members.length };
  }
  // Reference only (tests): every voxel in memory, radix sort, cumulative sum. About 40 bytes per voxel.
  function fullSort(level, voxels) {
    const g = need(true), { sm, n, nb, dA, amp, r, shell } = g, nv = n * nb, key = new Float64Array(nv), dP = new Float64Array(nv);
    for (let i = 0; i < n; i++) for (let j = 0; j < nb; j++) { const z = (r[j] - sm.mu[i]) / sm.sigma[i], dv = shell[j] * dA[i]; let p = amp[i] > 0 ? Math.exp(-0.5 * z * z) * amp[i] * dv : 0; if (p !== p) p = 0; dP[i * nb + j] = p; key[i * nb + j] = p / dv; }
    const bits = new Uint32Array(key.buffer), a1 = new Uint32Array(nv), a2 = new Uint32Array(nv), cnt = new Uint32Array(65536);
    for (let i = 0; i < nv; i++) a1[i] = i;
    let src = a1, dst = a2;
    for (let pass = 0; pass < 4; pass++) {
      const word = pass < 2 ? 0 : 1, shift = (pass & 1) * 16;
      cnt.fill(0);
      for (let i = 0; i < nv; i++) cnt[(bits[2 * src[i] + word] >>> shift) & 65535]++;
      let s = 0;
      for (let b = 0; b < 65536; b++) { const c = cnt[b]; cnt[b] = s; s += c; }
      for (let i = 0; i < nv; i++) { const v = src[i]; dst[cnt[(bits[2 * v + word] >>> shift) & 65535]++] = v; }
      const t = src; src = dst; dst = t;
    }
    const P = new Float64Array(nv);
    let c = 0, tau = null;
    for (let k = nv - 1; k >= 0; k--) { const v = src[k]; c += dP[v]; P[v] = c; if (tau === null && c >= level) tau = key[v]; }
    return { tau, total: c, levels: voxels ? Float64Array.from(voxels, v => P[v]) : null };
  }
  function voxelOf(rowIndex, d) { const g = need(true); let j = Math.min(g.nb, Math.floor(d / g.dR)) - 1; if (j < 0) j = g.nb - 1; return rowIndex * g.nb + j; }
  return { load, sameCells, volume, crossmatch, fullSort, voxelOf, rowOf: (ra, dec) => rowAt(need(false), ra, dec), erfc, conditionalMean, ang2pixNest, readColumns };
}

/* ---- the service: Worker when possible, the same code on the main thread otherwise ---- */
function workerSource() {
  return '"use strict";\nconst engine = (' + volumeCore.toString() + ')();\n' +
    'self.onmessage = function (event) {\n' +
    '  const m = event.data, progress = (value, phase) => self.postMessage({ id: m.id, progress: value, phase: phase });\n' +
    '  try {\n' +
    '    let result;\n' +
    '    if (m.op === "load") result = engine.load(m.args.bytes);\n' +
    '    else if (m.op === "sameCells") result = engine.sameCells(m.args.order, m.args.pixel);\n' +
    '    else if (m.op === "volume") result = engine.volume(m.args.level, progress);\n' +
    '    else if (m.op === "crossmatch") result = engine.crossmatch(m.args.ra, m.args.dec, m.args.dist, m.args.tau, progress);\n' +
    '    else throw Error("Unknown volume operation: " + m.op);\n' +
    '    self.postMessage({ id: m.id, ok: true, result: result });\n' +
    '  } catch (error) { self.postMessage({ id: m.id, ok: false, error: String(error && error.message || error) }); }\n' +
    '};\n';
}
function create({ preferWorker = true } = {}) {
  let worker = null, mode = 'main-thread', workerError = null, engine = null, nextId = 0, closed = false;
  const pending = new Map();
  function startWorker() {
    const url = URL.createObjectURL(new Blob([workerSource()], { type: 'text/javascript' }));
    try { worker = new Worker(url); } finally { setTimeout(() => URL.revokeObjectURL(url), 5000); }
    worker.onmessage = event => {
      const m = event.data, job = pending.get(m.id);
      if (!job) return;
      if ('progress' in m) { if (job.progress) job.progress(m.progress, m.phase); return; }
      pending.delete(m.id);
      if (m.ok) job.resolve(m.result); else job.reject(Error(m.error));
    };
    worker.onerror = event => { const error = Error('GW volume Worker failed: ' + String(event && event.message || 'unknown error')); for (const job of pending.values()) job.reject(error); pending.clear(); };
    mode = 'worker';
  }
  if (preferWorker && typeof Worker === 'function' && typeof Blob === 'function' && typeof URL !== 'undefined' && URL.createObjectURL) {
    try { startWorker(); } catch (error) { workerError = String(error && error.message || error); worker = null; mode = 'main-thread'; }
  }
  if (!worker) engine = volumeCore();
  function run(op, args, progress) {
    if (closed) return Promise.reject(Error('GW volume service closed'));
    if (worker) return new Promise((resolve, reject) => { const id = ++nextId; pending.set(id, { resolve, reject, progress }); worker.postMessage({ id, op, args }); });
    return new Promise((resolve, reject) => setTimeout(() => {
      try {
        resolve(op === 'load' ? engine.load(args.bytes) : op === 'sameCells' ? engine.sameCells(args.order, args.pixel) : op === 'volume' ? engine.volume(args.level, progress) :
          engine.crossmatch(args.ra, args.dec, args.dist, args.tau, progress));
      } catch (error) { reject(error); }
    }, 0));
  }
  return Object.freeze({
    info: () => ({ mode, workerError }),
    load: bytes => run('load', { bytes }),
    sameCells: (order, pixel) => run('sameCells', { order, pixel }),
    volume: (level, progress) => run('volume', { level }, progress),
    crossmatch: ({ ra, dec, dist }, tau, progress) => run('crossmatch', { ra, dec, dist, tau }, progress),
    // stops whatever is running; the next request needs load() again
    close: () => { if (closed) return; closed = true; if (worker) { worker.terminate(); worker = null; } for (const job of pending.values()) job.reject(Error('Cancelled')); pending.clear(); }
  });
}
global.GrawitaGwVolume = Object.freeze({ create, core: volumeCore });
})(typeof window !== 'undefined' ? window : globalThis);
