/* GRAWITA galaxies in the credible volume of the loaded sky map (DYNAMIC-GW-SKYMAP).
 *
 * For the example map the bundled GLADE+ V90 catalogue is shown (scripts/glade-v90.js). For any map with distance
 * columns the user can compute the galaxies inside its 3D credible volume, at the level chosen (90 % by default):
 *   1. the volume      scripts/gw-volume.js, in its own Web Worker: the density threshold of the level, the sky
 *                      footprint of the volume and its largest distance;
 *   2. the candidates  either a catalogue file chosen by the user (VOTable or FITS table with RA, Dec and a distance;
 *                      read in this page only: at once up to 60 MiB, piece by piece above, whatever its size, by
 *                      scripts/galaxy-file-stream.js), or GLADE+ asked to VizieR for the footprint
 *                      (scripts/galaxy-remote.js; only when its button is pressed, see there what is sent);
 *   3. the selection   the same engine gives each candidate its 2D level, says whether it is inside the volume, and
 *                      gives the members their 3D level (the `searched_prob_2d` and `searched_prob_vol` of
 *                      ligo.skymap `crossmatch`). The candidates are handled group by group as they arrive and
 *                      only the members are kept (at most 500,000), so their number does not limit the query;
 *   4. the catalogue   the members, brightest absolute B magnitude first, are handed to the galaxy panel
 *                      (GrawitaGalaxyCatalog.install): table, markers, filters and measurements work as for the
 *                      bundled catalogue. With VizieR the complete record of a galaxy is asked when it is selected.
 * A level is a cumulative credible level, never the probability that a galaxy is the host. The distance of a galaxy is
 * the catalogue value as it is. Nothing is stored; a new sky map discards the catalogue. */
(function () {
'use strict';
const $ = id => document.getElementById(id);
const panel = $('gv-panel');
if (!panel) return;
const M = window.CoverageMath, V = window.GrawitaGwVolume, Remote = window.GrawitaGalaxyRemote, catalog = () => window.GrawitaGalaxyCatalog;
// listed: the level (and, once known, the volume in Mpc^3) the galaxies now in the galaxy panel were selected for; null
// when they were not selected for a volume of the loaded map. Read by scripts/galaxy-completeness-panel.js.
const state = { map: null, service: null, loaded: null, job: null, seq: 0, listed: null };
const message = error => String(error && error.message || error);
const count = n => n.toLocaleString('en-US');
const MAX_MEMBERS = 500000, PIECE = 50000;   // galaxies the panel lists at most (the limit of scripts/glade-v90.js); candidates per call of the engine

function feedback(text, type) { const el = $('gv-feedback'); el.textContent = text; if (type) el.dataset.type = type; else delete el.dataset.type; }
function work(on, text, value) {
  $('gv-work').hidden = !on; $('gv-work').setAttribute('aria-busy', String(!!on));
  if (text) $('gv-work-text').textContent = text;
  if (value !== undefined) $('gv-work-progress').value = Math.round(Math.max(0, Math.min(1, value)) * 100);
}
function controls() {
  const usable = !!state.map && state.map.hasDistance && !!V && !!catalog(), running = !!state.job;
  $('gv-file-choose').disabled = !usable || running;
  $('gv-remote').disabled = !usable || running || !Remote;
  $('gv-level').disabled = !usable || running; $('gv-absb').disabled = !usable || running;
  $('gv-cancel').disabled = !running;
}
function service() { if (!state.service) { state.service = V.create(); state.loaded = null; } return state.service; }
function dropService() { if (state.service) { try { state.service.close(); } catch (error) { /* already closed */ } } state.service = null; state.loaded = null; }
function showLevel() { const out = $('gv-level-value'); if (out) out.textContent = $('gv-level').value + '%'; }
function readLevel() { const v = Number($('gv-level').value); if (!Number.isInteger(v) || v < 1 || v > 99) throw Error('Volume level: a whole number from 1 to 99.'); return v; }
function readAbsB() { const t = $('gv-absb').value.trim(); if (!t) return null; if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(t) || !(Number(t) >= -30 && Number(t) <= 0)) throw Error('Absolute B magnitude limit: a number from -30 to 0 (for example -19), or empty.'); return Number(t); }

// 1. the volume of the loaded map at a level
async function volumeOf(level, job) {
  const svc = service(), map = state.map;
  if (state.loaded !== map) {
    if (!map.bytes) throw Error('The bytes of this sky map are not available here: load it again from the “GW sky map” box.');
    work(true, 'Reading the sky map', 0);
    const info = await svc.load(map.bytes.slice(0));
    if (job.cancelled) throw cancelled();
    if (!(await svc.sameCells(Uint8Array.from(map.posterior.cells, c => c.order), Float64Array.from(map.posterior.cells, c => c.pixel)))) throw Error('The sky map read for the volume is not the one of the Coverage panel: nothing was computed.');
    if (!info.hasDistance) throw Error('This sky map has no usable distance columns: its 3D volume cannot be computed.');
    state.loaded = map; map.grid = info;
  }
  const vol = await svc.volume(level / 100, (value, phase) => { if (!job.cancelled) work(true, phase, value * 0.5); });
  if (job.cancelled) throw cancelled();
  if (!vol.reachable) throw Error('Only ' + (vol.totalOnGrid * 100).toFixed(2) + ' % of the probability lies within 6 × the mean distance of this map: the ' + level + ' % volume is not defined.');
  if (!vol.footprint.cells) throw Error('The ' + level + ' % volume of this map is empty.');
  return vol;
}
const cancelled = () => Object.assign(Error('Cancelled.'), { cancelled: true });

// 3. the selection, piece by piece: each group of candidates gets its levels from the engine and only the galaxies
// inside the volume are kept, so the whole list of candidates is never held (a query to VizieR or a large file can have
// millions). identity(row) names a galaxy that may arrive twice, or is absent.
function collector(vol, job, identity) {
  const members = [], seen = identity ? new Set() : null, stats = { candidates: 0, noDistance: 0 };
  async function add(rows) {
    for (let from = 0; from < rows.length; from += PIECE) {
      const part = rows.slice(from, from + PIECE), n = part.length, ra = new Float64Array(n), dec = new Float64Array(n), dist = new Float64Array(n);
      for (let i = 0; i < n; i++) { ra[i] = part[i].ra; dec[i] = part[i].dec; dist[i] = part[i].distance === null || part[i].distance === undefined ? NaN : part[i].distance; }
      if (job.cancelled) throw cancelled();           // "Cancel" stopped the engine: no new one is started for this job
      const res = await service().crossmatch({ ra, dec, dist }, vol.tau);
      if (job.cancelled) throw cancelled();
      for (let i = 0; i < n; i++) {
        if (!Number.isFinite(dist[i])) stats.noDistance++;
        if (!res.inside[i]) continue;
        if (seen) { const id = identity(part[i]); if (seen.has(id)) continue; seen.add(id); }
        members.push({ ref: part[i], distance: dist[i], levelVol: res.levelVol[i], level2d: res.level2d[i] });
      }
      stats.candidates += n;
      if (members.length > MAX_MEMBERS) throw Object.assign(Error('More than ' + count(MAX_MEMBERS) + ' galaxies are inside this volume: too many to list.'), { code: 'too-many-members' });
    }
  }
  return { add, members, stats };
}
// 4. the members, brightest absolute B magnitude first, missing values last; equal magnitudes by increasing 3D level
// and then by their place in the source: the order of the bundled catalogue, and the same whatever the order in which
// the candidates arrived. They are handed to the galaxy panel.
function install(found, level, source) {
  const members = found.members;
  members.sort((a, b) => { const x = a.ref.absB, y = b.ref.absB; return (x == null) - (y == null) || (x == null ? 0 : x - y) || a.levelVol - b.levelVol || source.place(a.ref) - source.place(b.ref); });
  const items = members.map((m, k) => ({ name: m.ref.name, ra: m.ref.ra, dec: m.ref.dec, distance: m.distance, redshift: m.ref.redshift ?? null, bmag: m.ref.bmag ?? null, absB: m.ref.absB ?? null,
    searchedProbVol: m.levelVol, searchedProb2d: m.level2d, row: k + 1, source: k }));
  const extra = [{ name: 'searched_prob_vol', unit: '' }, { name: 'searched_prob_2d', unit: '' }], full = new Map();
  const levels = g => [String(g.searchedProbVol), String(g.searchedProb2d)];
  const result = { items, totalRows: found.stats.candidates, rejected: 0 };
  if (source.record) {            // a file read at once, or a VOTable read in pieces: its own columns, then the two levels
    result.fields = source.fields.concat(extra);
    result.getRecord = g => { const rec = source.record(members[g.source].ref); return Array.isArray(rec) ? rec.concat(levels(g)) : null; };
  } else {                        // VizieR, or a FITS table read in pieces: the complete record is asked when a galaxy is selected
    let fullFields = null;
    result.fields = [];
    result.getRecord = g => full.get(g.row) || null;
    result.fetchRecord = async g => {
      if (!full.has(g.row)) { const got = await source.fetch(members[g.source].ref); full.set(g.row, got.record.concat(levels(g))); fullFields = got.fields.concat(extra); }
      return { fields: fullFields, record: full.get(g.row) };
    };
  }
  const name = (state.map.base || 'sky map') + ' · ' + level + '% volume · ' + source.label;
  catalog().install(result, name, { sortedByAbsoluteB: true,
    membershipNote: level + '% volume membership: computed in this page from the loaded sky map (recipe of ligo.skymap crossmatch); a cumulative level, not a host probability.' });
  catalog().describe((state.map.example ? 'MS261006h' : state.map.base || 'loaded map') + ' · ' + level + '% volume, computed');
  return { members: items.length, candidates: found.stats.candidates, noDistance: found.stats.noDistance };
}
// The limit in absolute B magnitude applied to the rows of a file (VizieR applies it itself): a row without the
// magnitude is left out, as VizieR does.
const brightEnough = (rows, absB) => absB === null ? rows : rows.filter(r => r.absB !== null && r.absB !== undefined && r.absB <= absB);
async function run(kind, file) {
  if (state.job || !state.map) return;
  let level, absB;
  try { level = readLevel(); absB = readAbsB(); } catch (error) { feedback(message(error), 'error'); return; }
  const job = { cancelled: false, abort: typeof AbortController === 'function' ? new AbortController() : null, seq: ++state.seq };
  state.job = job; controls(); feedback(''); work(true, 'Preparing', 0);
  try {
    const vol = await volumeOf(level, job), fp = vol.footprint, signal = job.abort ? job.abort.signal : undefined;
    let found, source, extraText = '';
    if (kind === 'remote') {
      work(true, 'Asking VizieR for GLADE+', 0.5);
      found = collector(vol, job, row => row.recno);
      const got = await Remote.fetchCandidates({ cells: { order: fp.order, pixel: fp.pixel }, dMax: fp.rMax, absB, pixelCenter: M.pixelCenter, signal,
        onRows: rows => found.add(rows.map(r => ({ name: 'GLADE+ ' + (r.glade || r.recno), ra: r.ra, dec: r.dec, distance: r.dL, redshift: r.z, bmag: r.bmag, absB: r.absB, recno: r.recno }))),
        progress: (done, total, rows) => { if (!job.cancelled) work(true, 'VizieR: ' + done + ' of ' + total + ' sky rectangles · ' + count(rows) + ' candidates · ' + count(found.members.length) + ' inside', 0.5 + 0.5 * done / total); } });
      if (job.cancelled) throw cancelled();
      source = { label: 'GLADE+ (VizieR)', place: ref => ref.recno, fetch: ref => Remote.fetchRecord(ref.recno) };
      extraText = ' · ' + got.requests + ' requests to ' + got.hosts.join(', ') + (absB !== null ? ' · absolute B ≤ ' + absB : '');
    } else {
      const label = String(file.name).slice(0, 40), whole = file.size <= window.GrawitaSafeFile.LIMITS.galaxy, Stream = window.GrawitaGalaxyFileStream;
      work(true, 'Reading ' + String(file.name).slice(0, 60), 0.5);
      found = collector(vol, job, null);
      let rejected = 0, hasAbsB = false;
      if (whole || !Stream) {       // up to 60 MiB: read at once, as before (also the VOTables that only Aladin Lite can read)
        const res = await catalog().readFile(file);
        if (job.cancelled) throw cancelled();
        if (!res || !Array.isArray(res.items) || !res.items.length) throw Error('No galaxy with valid coordinates in this file.');
        hasAbsB = res.items.some(g => g.absB !== null && g.absB !== undefined);
        if (absB !== null && !hasAbsB) throw noMagnitude();
        work(true, 'Levels of the galaxies', 0.75);
        await found.add(brightEnough(res.items, absB));
        rejected = res.rejected || 0;
        source = { label, place: ref => ref.row, fields: res.fields || [], record: ref => typeof res.getRecord === 'function' ? res.getRecord(ref) : null };
      } else {                      // larger: read piece by piece, whatever its size (scripts/galaxy-file-stream.js)
        let rowsRead = 0;
        const info = await Stream.stream(file, async (items, at) => {
          if (job.cancelled) throw cancelled();
          rowsRead += items.length;
          if (!hasAbsB) hasAbsB = items.some(g => g.absB !== null && g.absB !== undefined);
          await found.add(brightEnough(items, absB));
          const share = at && at.bytesTotal ? at.bytesRead / at.bytesTotal : 0;
          work(true, 'Reading ' + label + ': ' + count(at && at.rows || rowsRead) + ' rows · ' + count(found.members.length) + ' inside', 0.5 + 0.5 * Math.min(1, share));
        }, { signal });
        if (job.cancelled) throw cancelled();
        if (!rowsRead) throw Error('No galaxy with valid coordinates in this file.');
        if (absB !== null && !hasAbsB) throw noMagnitude();
        rejected = info.rejected || 0;
        source = info.readRecord ? { label, place: ref => ref.row, fetch: async ref => ({ fields: info.fields, record: (await info.readRecord(ref.row)).map(v => v === null || v === undefined ? '' : String(v)) }) }
          : { label, place: ref => ref.row, fields: info.fields || [], record: ref => ref.record || null };
      }
      extraText = (rejected ? ' · ' + count(rejected) + ' rows without valid coordinates left out' : '') + (absB !== null ? ' · absolute B ≤ ' + absB : '');
    }
    const before = state.listed;
    state.listed = { level, volumeMpc3: Number.isFinite(vol.volumeMpc3) ? vol.volumeMpc3 : null, source: source.label };   // before the catalogue is announced
    let out;
    try { out = install(found, level, source); } catch (error) { state.listed = before; throw error; }
    feedback(count(out.members) + ' galaxies inside the ' + level + '% volume, of ' + count(out.candidates) + ' candidates · sky footprint ' + fp.deg2.toLocaleString('en-US', { maximumFractionDigits: 1 }) + ' deg² · up to ' + fp.rMax.toFixed(1) + ' Mpc' +
      (out.noDistance ? ' · ' + count(out.noDistance) + ' without distance (no 3D level)' : '') + extraText + '.');
  } catch (error) {
    const hint = ' Give a limit in absolute B magnitude (for example -20) and ask again: only the brighter galaxies are kept.';
    if (job.cancelled || (error && (error.cancelled || error.name === 'AbortError'))) feedback('Cancelled: the galaxy catalogue was not changed.');
    else if (error && (error.code === 'too-many-candidates' || error.code === 'too-many-members')) feedback(message(error) + hint, 'error');
    else feedback(message(error), 'error');
  } finally { if (state.job === job) { state.job = null; work(false); controls(); } $('gv-file').value = ''; }
}
const noMagnitude = () => Error('This catalogue has no column of absolute B magnitude (BMAG): clear the magnitude limit and choose the file again.');
// The level and the volume (Mpc^3) of the galaxies listed; the volume is computed here when it is not known yet.
async function listedVolume() {
  if (!state.listed || !state.map) throw Error('The galaxies listed were not selected for a credible volume of the loaded sky map.');
  if (state.listed.volumeMpc3 !== null) return { ...state.listed };
  if (state.job) throw Error('The galaxies are being computed: wait for the end.');
  const listed = state.listed, job = { cancelled: false, abort: null, seq: ++state.seq };
  state.job = job; controls(); work(true, 'Preparing', 0);
  try {
    const vol = await volumeOf(listed.level, job);
    if (!Number.isFinite(vol.volumeMpc3)) throw Error('The ' + listed.level + '% credible volume could not be measured.');
    listed.volumeMpc3 = vol.volumeMpc3;
    return { ...listed };
  } finally { if (state.job === job) { state.job = null; work(false); controls(); } }
}
function cancel() {
  const job = state.job;
  if (!job) return;
  job.cancelled = true;
  if (job.abort) job.abort.abort();
  dropService();                  // stops the Worker; the next computation starts a new one
  state.job = null; work(false); controls(); feedback('Cancelled: the galaxy catalogue was not changed.');
}
function onSkymap(detail) {
  if (state.job) cancel();
  dropService();
  if (!detail || !detail.posterior) { state.map = null; state.listed = null; panel.hidden = true; controls(); return; }
  const hasDistance = detail.posterior.cells.some(c => Number.isFinite(c.distmu) && Number.isFinite(c.distsigma) && c.distsigma > 0 && Number.isFinite(c.distnorm) && c.distnorm > 0);
  state.map = { posterior: detail.posterior, bytes: detail.bytes || null, example: detail.example === true, base: detail.base || null, fileName: detail.fileName, hasDistance };
  // the bundled catalogue of the example is the selection at 90 %; its volume is computed when it is first asked for
  state.listed = detail.example === true && hasDistance ? { level: 90, volumeMpc3: null, source: 'bundled catalogue' } : null;
  panel.hidden = false;
  $('gv-note').textContent = !hasDistance ? 'This sky map has no distance columns: the galaxies in its 3D credible volume cannot be computed.' :
    detail.example ? 'The catalogue shown is the bundled one: the galaxies inside the 90% credible volume of MS261006h. It can be computed again here, also for another level.' :
    'Galaxies inside the 3D credible volume of this sky map: choose the level and where the candidate galaxies come from.';
  feedback(''); controls();
}
$('gv-file-choose').addEventListener('click', () => { $('gv-file').value = ''; $('gv-file').click(); });
$('gv-file').addEventListener('change', event => { const file = event.target.files[0]; if (file) run('file', file); });
$('gv-remote').addEventListener('click', () => run('remote'));
$('gv-cancel').addEventListener('click', cancel);
for (const type of ['input', 'change']) $('gv-level').addEventListener(type, showLevel);
showLevel();
window.addEventListener('vst-skymap-changed', event => onSkymap(event.detail || null));
{ const lab = window.CoverageLab; if (lab && lab.state && lab.state.skymap && lab.state.posterior) onSkymap({ ...lab.state.skymap, posterior: lab.state.posterior, bytes: null }); else controls(); }
window.GrawitaGalaxyVolume = Object.freeze({
  // for tests and diagnostics
  state: () => ({ running: !!state.job, hasMap: !!state.map, hasDistance: !!(state.map && state.map.hasDistance), grid: state.map && state.map.grid || null, mode: state.service ? state.service.info().mode : null }),
  run: (kind, file) => run(kind, file),
  // COMPLETENESS-CURVE-01
  listed: () => (state.listed ? { ...state.listed } : null),
  listedVolume
});
})();
