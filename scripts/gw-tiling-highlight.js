/* GRAWITA GW Tiling: what the ticked boxes select, lit up on the sky (GW-TILING-HIGHLIGHT-01).
 *
 * In GW Tiling the user ticks zones of the GW credible region and, if wanted, MOCs to intersect them with. From the
 * moment the pointer or the keyboard focus comes into the GW Tiling panel, and while it is there or over the sky map (or
 * always, with "Keep it on the sky"), this module draws on the sky map:
 *   - in white, the outline of the area GW Tiling will cover: the ticked zones, cut by the ticked MOCs. It follows every
 *     change of the boxes and of the level;
 *   - in cyan, the outline of the one zone or MOC the pointer (or the focus) is on, so that a row of the list can be
 *     recognised on the sky before it is ticked.
 * The lines go away when the pointer or the focus goes to another part of the page, unless they are kept.
 *
 * Where the shapes come from. The zones and their intersections are computed here with the same functions the GW Tiling
 * Worker uses (GrawitaRegionPlanner.zones and .targets, unchanged, loaded in the page when first needed, with the MOCWasm
 * geometry service), from the same
 * choices read in the panel: the outline is the union of the targets the plan will be made on ("objectiveJson"). The
 * Worker itself, its client and the panel are not changed and nothing is asked to them.
 * How they are drawn. As lines (scripts/moc-outline.js) in an Aladin Lite drawing overlay: no MOC layer is added, so the
 * list of MOC layers and their order stay as they are.
 * Display only: nothing here changes a selection, a plan, an area or a probability. */
(function () {
'use strict';
const $ = id => document.getElementById(id), card = $('gw-tiling'), note = $('gw-highlight-note'), keep = $('gw-highlight-keep');
if (!card || !note || !keep) return;
const O = window.GrawitaMocOutline, lab = () => window.CoverageLab, viewer = () => window.GRAWITALiveViewer || null;
// The region planner runs in the GW Tiling Worker and is not one of the scripts of index.html. Here it is needed in the page
// too, to compute the shapes to draw: its file (unchanged) is loaded the first time the highlight is asked for.
const PLANNER = 'scripts/region-coverage-planner.js';
let planner = null;
function loadPlanner() {
  const ready = () => window.GrawitaRegionPlanner && typeof window.GrawitaRegionPlanner.zones === 'function' ? window.GrawitaRegionPlanner : null;
  if (ready()) return Promise.resolve(ready());
  if (!planner) {
    planner = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = PLANNER; script.async = true;
      script.addEventListener('load', () => { if (ready()) resolve(ready()); else reject(Error('the region planner was loaded but is not usable')); });
      script.addEventListener('error', () => reject(Error('the region planner (' + PLANNER + ') could not be loaded')));
      document.head.appendChild(script);
    });
    planner.catch(() => { planner = null; });
  }
  return planner;
}
const STYLE = {
  objective: { name: 'GW Tiling · area to cover', line: '#ffffff', width: 3, halo: 'rgba(255,255,255,0.38)', haloWidth: 9 },
  pointed: { name: 'GW Tiling · pointed at', line: '#00e5ff', width: 4, halo: 'rgba(0,229,255,0.4)', haloWidth: 10 }
};
const LINGER_MS = 1500, SETTLE_MS = 140, IDLE = 'Point at this panel to see on the sky, outlined in white, the area GW Tiling will cover.';
const state = { inside: false, focus: false, seq: 0, service: null, zones: null, objective: null, drawn: { objective: null, pointed: null }, pointed: null, timer: null, leave: null, point: null };
const message = error => String(error && error.message || error);
const area = a => a.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' deg²';
const hasCells = json => !!json && Object.values(json).some(p => p && p.length);
const say = text => { if (note.textContent !== text) note.textContent = text; };
const wanted = () => keep.checked || state.inside || state.focus;
function unavailable() {
  if (!O) return 'the outline module is not loaded';
  if (!window.GrawitaGeometryService) return 'the geometry service is not loaded';
  return null;
}
function service() {
  if (!state.service) state.service = window.GrawitaGeometryService.create().catch(error => { state.service = null; throw error; });
  return state.service;
}

/* ---- drawing ---- */
function hide(kind) {
  const layer = state.drawn[kind];
  state.drawn[kind] = null;
  if (!layer) return;
  const v = viewer();
  if (v) { try { v.aladin.removeOverlay(layer); } catch (error) { console.warn('GW Tiling highlight: removeOverlay', error); } }
}
// The outline of a MOC as two strokes, a wide soft one under a thin bright one. Returns the number of closed lines.
function show(kind, json) {
  hide(kind);
  const v = viewer();
  if (!v || !hasCells(json)) return 0;
  const out = O.outline(json);
  if (!out.paths.length) return 0;
  const st = STYLE[kind], layer = v.A.graphicOverlay({ name: st.name, color: st.line, lineWidth: st.width }), shapes = [];
  v.aladin.addOverlay(layer);   // attached first: Aladin Lite draws a shape when it is added
  for (const p of out.paths) shapes.push(v.A.polyline(p, { color: st.halo, lineWidth: st.haloWidth }));
  for (const p of out.paths) shapes.push(v.A.polyline(p, { color: st.line, lineWidth: st.width }));
  if (typeof layer.addFootprints === 'function') layer.addFootprints(shapes); else for (const s of shapes) layer.add(s);
  state.drawn[kind] = layer;
  return out.paths.length;
}

/* ---- what the panel selects ---- */
const MOC_LABEL = key => { const input = card.querySelector('#gw-mocs input[data-moc="' + key + '"]'), text = input && input.parentElement ? input.parentElement.textContent.trim() : ''; return text || key; };
function selection() {
  return { level: $('gw-level').value,
    zoneIds: Array.from(card.querySelectorAll('#gw-zones input[data-zone]:checked'), el => el.dataset.zone),
    mocs: Array.from(card.querySelectorAll('#gw-mocs input[data-moc]:checked'), el => el.dataset.moc) };
}
async function zonesOf(posterior, level) {
  if (state.zones && state.zones.posterior === posterior && state.zones.level === level) return state.zones.value;
  const value = await (await loadPlanner()).zones({ posterior, level: Number(level), geometry: await service() });
  state.zones = { posterior, level, value };
  return value;
}
async function update() {
  const seq = ++state.seq, why = unavailable();
  if (!wanted()) { hide('objective'); hide('pointed'); state.objective = null; say(IDLE); return; }
  if (why) { hide('objective'); say('The highlight on the sky is not available: ' + why + '.'); return; }
  const posterior = lab() && lab().state.posterior, sel = selection();
  if (!posterior) { hide('objective'); hide('pointed'); state.objective = null; say('No GW sky map: nothing to light up.'); return; }
  try {
    const z = await zonesOf(posterior, sel.level);
    if (seq !== state.seq) return;
    const byId = new Map(z.zones.map(x => [x.id, x])), zones = sel.zoneIds.map(id => byId.get(id)).filter(Boolean);
    if (!zones.length) { hide('objective'); state.objective = null; say('No zone is ticked: nothing will be covered.'); return; }
    if (sel.mocs.length > 3) { hide('objective'); state.objective = null; say('More than three MOCs are ticked: GW Tiling takes at most three.'); return; }
    const mocs = sel.mocs.map(key => ({ key, json: lab().state.mocs[key] }));
    if (mocs.some(m => !hasCells(m.json))) { hide('objective'); state.objective = null; say('A ticked MOC is not loaded: nothing to light up.'); return; }
    const t = await (await loadPlanner()).targets({ posterior, zones, mocs, geometry: await service() });
    if (seq !== state.seq) return;
    if (!wanted()) { hide('objective'); return; }
    const what = zones.length + ' zone' + (zones.length > 1 ? 's' : '') + (mocs.length ? ' ∩ ' + mocs.map(m => MOC_LABEL(m.key)).join(' ∩ ') : '');
    if (!t.targets.length) { hide('objective'); state.objective = null; say('Nothing to cover: ' + what + ' do not meet.'); return; }
    state.objective = t.objectiveJson;
    const lines = show('objective', t.objectiveJson);
    say(lines ? 'On the sky, outlined in white: what GW Tiling will cover — ' + what + ' · ' + area(t.objectiveAreaDeg2) + '. Point at a zone or a MOC to see it alone, in cyan.'
      : 'The area to cover (' + what + ' · ' + area(t.objectiveAreaDeg2) + ') has no outline to draw.');
  } catch (error) {
    if (seq !== state.seq) return;
    hide('objective'); state.objective = null;
    say('The highlight could not be drawn: ' + message(error));
  }
}
function schedule() { clearTimeout(state.timer); state.timer = setTimeout(update, SETTLE_MS); }

/* ---- the one zone or MOC pointed at ---- */
function rowKey(target) {
  const row = target && target.closest ? target.closest('#gw-zones .gw-row, #gw-mocs .gw-row') : null, input = row && row.querySelector('input[data-zone], input[data-moc]');
  if (!input) return null;
  return input.dataset.zone ? 'zone:' + input.dataset.zone : 'moc:' + input.dataset.moc;
}
function pointAt(key) {
  if (key === state.pointed) return;
  state.pointed = key;
  clearTimeout(state.point);
  state.point = setTimeout(() => {
    if (!key || !wanted() || unavailable()) { hide('pointed'); return; }
    try {
      let json = null;
      if (key.startsWith('zone:')) { const z = state.zones && state.zones.value.zones.find(x => x.id === key.slice(5)); json = z ? z.json : null; }
      else json = lab() && lab().state.mocs[key.slice(4)];
      show('pointed', json);
    } catch (error) { hide('pointed'); }
  }, SETTLE_MS);
}

/* ---- when ----
 * The lines are wanted from the moment the pointer (or the keyboard focus) comes into the GW Tiling panel, and stay while
 * it is there or over the sky map: the user ticks a box and then looks at the sky, pans it, zooms it. They go away, after
 * a short wait, when the pointer or the focus goes to any other part of the page. */
const sky = $('sky-pane');
function near(on) {
  if (on === state.inside) return;
  state.inside = on;
  clearTimeout(state.leave);
  if (on) schedule(); else state.leave = setTimeout(() => { if (!wanted()) update(); }, LINGER_MS);
}
document.addEventListener('pointerover', event => {
  const target = event.target;
  if (card.contains(target)) { near(true); pointAt(rowKey(target)); }
  else if (sky && sky.contains(target)) pointAt(null);                       // over the sky map: the lines stay as they are
  else {                                                                     // on another part of the page: the pointer decides, whatever box still has the focus
    pointAt(null);
    if (state.focus) { state.focus = false; if (!state.inside) { clearTimeout(state.leave); state.leave = setTimeout(() => { if (!wanted()) update(); }, LINGER_MS); } }
    near(false);
  }
});
document.addEventListener('focusin', event => {
  const target = event.target;
  if (card.contains(target)) { state.focus = true; clearTimeout(state.leave); schedule(); const key = rowKey(target); if (key) pointAt(key); }
  else if (!(sky && sky.contains(target))) { state.focus = false; if (!wanted()) { clearTimeout(state.leave); state.leave = setTimeout(() => { if (!wanted()) update(); }, LINGER_MS); } }
});
card.addEventListener('change', event => { if (event.target === keep && !keep.checked) pointAt(null); schedule(); });
// the lists are drawn again by the panel when the level, the sky map or the MOCs in Coverage change
if (typeof MutationObserver === 'function') {
  const watch = new MutationObserver(() => { if (wanted()) schedule(); });
  for (const id of ['gw-zones', 'gw-mocs']) { const list = $(id); if (list) watch.observe(list, { childList: true }); }
}
for (const type of ['vst-skymap-changed', 'vst-posterior-loaded', 'vst-region-mocs-changed', 'vst-moc-imported']) window.addEventListener(type, () => { state.zones = null; if (wanted()) schedule(); else { hide('objective'); hide('pointed'); } });
say(unavailable() ? 'The highlight on the sky is not available: ' + unavailable() + '.' : IDLE);
window.GrawitaGwTilingHighlight = Object.freeze({
  // for tests and diagnostics
  state: () => ({ wanted: wanted(), objective: !!state.drawn.objective, pointed: !!state.drawn.pointed, pointedKey: state.pointed, note: note.textContent,
    lines: { objective: state.drawn.objective && state.drawn.objective.overlayItems ? state.drawn.objective.overlayItems.length : state.drawn.objective && state.drawn.objective.footprints ? state.drawn.objective.footprints.length : 0,
      pointed: state.drawn.pointed && state.drawn.pointed.overlayItems ? state.drawn.pointed.overlayItems.length : state.drawn.pointed && state.drawn.pointed.footprints ? state.drawn.pointed.footprints.length : 0 } }),
  objectiveJson: () => state.objective,
  refresh: () => update()
});
})();
