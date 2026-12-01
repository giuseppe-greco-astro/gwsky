/* GRAWITA: the galaxies of a field of view within an apparent B magnitude (FOV-BMAG-01).
 *
 * The user writes a limit in apparent B magnitude; for the selected FoV the panel says how many galaxies of the catalogue
 * are inside it, how many have a B magnitude, how many do not, and how many are within the limit; those are drawn on the
 * sky with their own colour. The same count is given for all the accepted FoVs together, each galaxy once.
 *
 * The rule is the one of GWsky (src/science/coverage/catalogBMagnitudeLimit.js), brought here as it is:
 *   - the magnitude is the apparent B magnitude of the catalogue (Bmag), used without any conversion;
 *   - a galaxy passes when its Bmag is a number and Bmag <= limit (equality passes; zero and negative values are valid);
 *   - a galaxy without a Bmag is "magnitude unavailable": counted apart, never taken as zero, never passed;
 *   - the limit applies only after the geometric membership in the FoV.
 * It is a selection of the catalogue, not a model of what a telescope detects.
 *
 * Which galaxies: those of the catalogue left by the distance interval and by the selection on the completeness curve
 * (GrawitaGalaxyCatalog.selection()); the text search and "Selected FoV only" do not change the count.
 * Membership in a FoV is CoverageMath.inside, the function the rest of the application uses (unchanged).
 * Nothing is computed about the sky map and nothing is sent. */
(function (global) {
'use strict';
/* ------------------------------------------------------------------------------- the rule (tested in Node) ------- */
// Number.isFinite never coerces: null, '', a text or an object are not magnitudes (Number(null) would be 0).
const isValidApparentBMag = value => Number.isFinite(value);
// 'unavailable', 'passes' or 'does-not-pass'; null for a valid magnitude while no finite limit is set.
function bMagLimitStatus(bmag, limit) {
  if (!isValidApparentBMag(bmag)) return 'unavailable';
  if (!Number.isFinite(limit)) return null;
  return bmag <= limit ? 'passes' : 'does-not-pass';
}
// The galaxies given (already inside a FoV), by their B magnitude: every list is an ordered subset of the same objects;
// the two lists of the limit are null while no finite limit is set. The galaxies are never changed.
function classifyByBMagLimit(galaxies, limit) {
  const list = Array.isArray(galaxies) ? galaxies : [], limited = Number.isFinite(limit);
  const withStatus = status => list.filter(g => bMagLimitStatus(g ? g.bmag : undefined, limit) === status);
  return { withValidBMag: list.filter(g => isValidApparentBMag(g ? g.bmag : undefined)), magnitudeUnavailable: withStatus('unavailable'),
    passesBMagLimit: limited ? withStatus('passes') : null, doesNotPassBMagLimit: limited ? withStatus('does-not-pass') : null };
}
// The limit as it is written in its field: empty -> not set; a finite number -> the limit; anything else -> invalid.
function readLimit(text, badInput) {
  const typed = String(text == null ? '' : text).trim();
  if (badInput) return { value: null, invalid: true };
  if (typed === '') return { value: null, invalid: false };
  const value = Number(typed);
  return Number.isFinite(value) ? { value, invalid: false } : { value: null, invalid: true };
}
// The galaxies inside one FoV, and inside at least one of several (each galaxy once, in the order of the catalogue).
function insideFov(galaxies, fov, inside) { return fov && Array.isArray(galaxies) ? galaxies.filter(g => inside(g, fov)) : []; }
function insideAny(galaxies, fovs, inside) { return Array.isArray(galaxies) && Array.isArray(fovs) && fovs.length ? galaxies.filter(g => fovs.some(fov => inside(g, fov))) : []; }
const count = n => n.toLocaleString('en-US');
const limitText = limit => String(limit);
// The line of one FoV (or of all the accepted ones): the same numbers GWsky gives.
function countsText(inside, classes, limit, invalid) {
  return count(inside.length) + (inside.length === 1 ? ' galaxy' : ' galaxies') + ' inside · with Bmag: ' + count(classes.withValidBMag.length) + ' · magnitude unavailable: ' + count(classes.magnitudeUnavailable.length) + ' · ' +
    (classes.passesBMagLimit ? 'Bmag ≤ ' + limitText(limit) + ': ' + count(classes.passesBMagLimit.length) : 'B magnitude limit: ' + (invalid ? 'invalid' : 'not set'));
}
const api = { isValidApparentBMag, bMagLimitStatus, classifyByBMagLimit, readLimit, insideFov, insideAny, countsText, MAX_WORK: 30000000, LAYER: 'GLADE+ · Bmag ≤ limit · selected FoV', COLOR: '#f59e0b' };
global.GrawitaGalaxyFovMagnitude = Object.freeze(api);

/* ------------------------------------------------------------------------------------------------- page --------- */
const doc = global.document, input = doc && doc.getElementById('glade-bmag-limit');
if (!input) return;
const $ = id => doc.getElementById(id);
const state = { A: null, aladin: null, selected: null, pointings: [], layer: null, timer: null, last: null };
const catalog = () => global.GrawitaGalaxyCatalog, M = () => global.CoverageMath;
function removeLayer() {
  const old = state.layer; state.layer = null;
  if (old && state.aladin) { try { state.aladin.removeOverlay(old); } catch (error) { try { state.aladin.removeCatalog(old); } catch (ignored) { /* already gone */ } } }
}
// The galaxies of the selected FoV within the limit, drawn above the markers of the catalogue with their own colour.
// A press on one of them does what a press on its marker does.
function draw(passing) {
  removeLayer();
  const c = catalog();
  if (!passing || !passing.length || !state.A || !state.aladin || (c && typeof c.visible === 'function' && !c.visible())) return;
  const layer = state.A.catalog({ name: api.LAYER, color: api.COLOR, sourceSize: 12, shape: 'circle',
    onClick: source => { const row = Number(source && source.data && source.data.__grawitaRow); if (c && typeof c.select === 'function' && Number.isFinite(row)) c.select(row); } });
  state.aladin.addCatalog(layer); state.layer = layer;
  layer.addSources(passing.map(g => state.A.source(g.ra, g.dec, { Name: g.name, B_mag: g.bmag, __grawitaRow: g.row })));
}
function update() {
  state.timer = null;
  const c = catalog(), math = M(), limit = readLimit(input.value, !!(input.validity && input.validity.badInput));
  const galaxies = c && typeof c.selection === 'function' ? c.selection() : [], inside = math && typeof math.inside === 'function' ? math.inside : null;
  const error = $('glade-bmag-error'), one = $('glade-bmag-fov'), plan = $('glade-bmag-plan');
  error.hidden = !limit.invalid; input.setAttribute('aria-invalid', String(limit.invalid));
  let passing = null;
  if (!galaxies.length || !inside) { one.textContent = galaxies.length ? '' : 'No galaxy catalogue: nothing to count.'; plan.textContent = ''; plan.hidden = true; }
  else {
    if (!state.selected) one.textContent = 'Select a FoV to count the galaxies inside it.';
    else {
      const here = insideFov(galaxies, state.selected, inside), classes = classifyByBMagLimit(here, limit.value);
      passing = classes.passesBMagLimit;
      one.textContent = 'Selected FoV: ' + countsText(here, classes, limit.value, limit.invalid) + (passing && passing.length ? ' (drawn in orange on the sky).' : '.');
    }
    const fovs = state.pointings;
    if (fovs.length > 1 || (fovs.length === 1 && fovs[0] !== state.selected)) {
      plan.hidden = false;
      if (galaxies.length * fovs.length > api.MAX_WORK) plan.textContent = 'All ' + count(fovs.length) + ' accepted FoVs: too many galaxies and FoVs to count here.';
      else { const all = insideAny(galaxies, fovs, inside); plan.textContent = 'All ' + count(fovs.length) + ' accepted FoVs, each galaxy once: ' + countsText(all, classifyByBMagLimit(all, limit.value), limit.value, limit.invalid) + '.'; }
    } else { plan.textContent = ''; plan.hidden = true; }
  }
  state.last = { limit: limit.value, invalid: limit.invalid, galaxies: galaxies.length, selected: !!state.selected, pointings: state.pointings.length, passing: passing ? passing.length : null };
  draw(passing);
}
// Several events may arrive together (a FoV accepted, the list redrawn): one count for all of them.
function schedule() { if (state.timer === null) state.timer = setTimeout(update, 60); }
for (const type of ['input', 'change']) input.addEventListener(type, schedule);
global.addEventListener('vst-aladin-ready', event => { state.A = event.detail.A; state.aladin = event.detail.aladin; schedule(); });
global.addEventListener('vst-fov-selected', event => { state.selected = (event.detail && event.detail.fov) || null; schedule(); });
global.addEventListener('vst-coverage-sequence-updated', event => {
  const detail = event.detail || {};
  state.pointings = Array.isArray(detail.pointings) ? detail.pointings.slice() : [];
  state.selected = state.pointings.find(p => p.id === detail.selectedFoV) || null;
  schedule();
});
for (const type of ['vst-galaxy-list-changed', 'vst-galaxy-catalog-changed']) global.addEventListener(type, schedule);
if (global.GRAWITALiveViewer && global.GRAWITALiveViewer.A && global.GRAWITALiveViewer.aladin) { state.A = global.GRAWITALiveViewer.A; state.aladin = global.GRAWITALiveViewer.aladin; }
global.GrawitaGalaxyFovMagnitude = Object.freeze({ ...api, state: () => ({ ...state.last, layer: !!state.layer }), update });
schedule();
})(typeof window !== 'undefined' ? window : globalThis);
