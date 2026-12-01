/* GRAWITA "Draw MOC regions" box (GUI-MOC-REGIONS-01 and its addendum).
 *
 * The user types a shape (circle, box, ring; ICRS degrees) and a HEALPix order; the MOCWasm geometry service
 * (scripts/geometry-service.js, its own Web Worker) returns the MOC of the cells touched by the shape. Every value is
 * validated by the service itself; each MOC is compared with its shape (scripts/moc-region-check.js) before it is
 * accepted, and one that does not pass is refused with a message, never corrected.
 *
 * This file is only the view of the dynamic MOC registry (scripts/moc-registry.js), the one list of the regions: it reads
 * the form, asks the service, adds or changes entries and draws them. It keeps no list of its own. For every entry the
 * SAME JSON object is drawn in Aladin Lite (A.MOCFromJSON, aladin.addMOC), read by the Coverage panel and written by
 * the FITS export (scripts/moc-fits-export.js).
 *
 * Three independent states per row: ticked (for the buttons under the list), shown in Aladin Lite, in Coverage (takes
 * part in the calculations). "Send to Coverage" puts the ticked regions in Coverage one by one; "Send union" and
 * "Send intersection" create ONE new region from the ticked ones (computed by the same service) and put it in Coverage.
 * A union or an intersection remembers the regions it was made from: editing one of them recomputes it, removing one
 * of them removes it. An edit is applied completely or not at all.
 *
 * Nothing is stored (no localStorage, no cookie) and nothing is sent: the regions live in this page only. Names and
 * every other text reach the page with textContent. No probability, FoV or tiling is computed here. */
(function () {
'use strict';
const $ = id => document.getElementById(id);
const rootEl = $('moc-regions');
if (!rootEl) return;
const M = window.CoverageMath, R = window.GrawitaMocRegistry;
const OPACITY = 0.45;
// The opacity of a layer when it is not the common one: set from outside for the regions another box lists with its own
// controls (the credible regions under the GW MOCs, scripts/skymap-box.js). It is a way of drawing, not part of the registry.
const opacities = new Map();
const opacityOf = id => (opacities.has(id) ? opacities.get(id) : OPACITY);
// A credible region made by the "GW sky map" box is listed by that box, under the GW 90/50/10 % layers, not here.
const listedElsewhere = entry => !!(window.GrawitaSkymapBox && typeof window.GrawitaSkymapBox.summary === 'function' && window.GrawitaSkymapBox.summary(entry.id));
const COLORS = ['#f2c200', '#35b779', '#ff7f0e', '#17becf', '#e377c2', '#8c564b', '#bcbd22', '#9467bd'];
const SHAPES = {
  circle:  { label: 'Circle',  fields: ['ra', 'dec', 'radius'] },
  box:     { label: 'Box',     fields: ['ra', 'dec', 'width', 'height', 'pa'] },
  ring:    { label: 'Ring',    fields: ['ra', 'dec', 'inner', 'outer'] }
};
const INPUT = { ra: 'mr-ra', dec: 'mr-dec', radius: 'mr-radius', inner: 'mr-inner', outer: 'mr-outer', width: 'mr-width', height: 'mr-height', pa: 'mr-pa' };
const KIND = { union: 'Union', intersection: 'Intersection' };
const state = { working: false, busy: false, service: null, unavailable: null, editing: null, created: 0 };
const layers = new Map(), areas = new WeakMap();   // Aladin layer of each entry ({layer, ready, dropped}); area of each MOC object
const lab = () => window.CoverageLab;
const viewer = () => window.GRAWITALiveViewer || null;

function feedback(text, type) { const el = $('mr-feedback'); el.textContent = text; if (type) el.dataset.type = type; else delete el.dataset.type; }
const message = error => String(error && error.message || error);
// A plain decimal number, or NaN: the geometry service then names the field that is wrong.
const number = text => { const t = String(text).trim(); return /^[+-]?(\d+\.?\d*|\.\d+)$/.test(t) ? Number(t) : NaN; };
const cells = json => Object.values(json).reduce((n, a) => n + a.length, 0);
const deg = v => String(+v.toFixed(4)) + '°';
const areaOf = json => { if (!areas.has(json)) areas.set(json, M.areaDeg2(json)); return areas.get(json); };
const area = v => v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' deg²';
function describe(shape) {
  const centre = 'RA ' + deg(shape.ra) + ' Dec ' + deg(shape.dec);
  if (shape.type === 'circle') return 'Circle · ' + centre + ' · radius ' + deg(shape.radius);
  if (shape.type === 'ring') return 'Ring · ' + centre + ' · ' + deg(shape.inner) + ' to ' + deg(shape.outer);
  return 'Box · ' + centre + ' · ' + deg(shape.width) + ' × ' + deg(shape.height) + ' · PA ' + deg(shape.pa);
}
// What a region is, with the present names of the regions it was made from.
function summary(entry) {
  const names = entry.sources.map(id => { const e = R.get(id); return e ? e.name : id; }).join(', ');
  // DYNAMIC-GW-SKYMAP: a credible region made by the "GW sky map" box says its level (scripts/skymap-box.js).
  const made = window.GrawitaSkymapBox && typeof window.GrawitaSkymapBox.summary === 'function' ? window.GrawitaSkymapBox.summary(entry.id) : null;
  const what = entry.kind === 'shape' ? describe(entry.shape) + ' · order ' + entry.depth : KIND[entry.kind] ? KIND[entry.kind] + ' of ' + names : made || 'MOC';
  return what + ' · ' + area(areaOf(entry.json)) + ' · ' + entry.cells.toLocaleString('en-US') + ' cells';
}
// The geometry service is started at the first use and kept; a failure is reported and tried again at the next use.
function service() {
  const G = window.GrawitaGeometryService;
  if (!G) return Promise.reject(Error('MOC regions unavailable: scripts/geometry-service.js is not loaded.'));
  if (!state.service) state.service = G.create().catch(error => { state.service = null; throw error; });
  return state.service;
}
// The MOC of a shape, accepted by the check of scripts/moc-region-check.js or refused.
async function shapeMoc(shape, depth) {
  const geo = await service(), result = await geo.shape(shape, { depth });
  if (!cells(result.json)) throw Error('The region contains no HEALPix cell.');
  const checked = window.GrawitaRegionCheck.verify(shape, depth, result.json);
  if (!checked.ok) throw Error('The MOC built is not the MOC of this shape (' + checked.reason + '): nothing was changed. Change its centre, its size or the order slightly.');
  return { json: result.json, engine: geo.info.engine + ' ' + geo.info.version };
}
// The union or the intersection of MOCs, with the plain consistency of its area; null for an empty intersection.
async function combine(kind, jsons) {
  const geo = await service(), json = (await (kind === 'union' ? geo.union(jsons) : geo.intersection(jsons))).json;
  if (!cells(json)) return null;
  const total = M.areaDeg2(json), parts = jsons.map(areaOf), eps = 1e-9;
  const consistent = kind === 'union' ? total >= Math.max(...parts) * (1 - eps) && total <= parts.reduce((a, b) => a + b, 0) * (1 + eps) : total <= Math.min(...parts) * (1 + eps);
  if (!consistent) throw Error('The ' + kind + ' of the regions is not consistent with their areas: nothing was changed.');
  return json;
}

/* ---- Aladin layers: one per entry, always made from the JSON object of the registry ----
 * Aladin Lite loads a MOC after addMOC() has returned, and until then the layer must not be touched: a colour, an
 * opacity or a hide() given before makes the load fail ("null pointer passed to rust", Aladin Lite 3.9.3) and leaves
 * the viewer unusable; a removeOverlay() given before is ignored, and the layer would appear afterwards. So a layer is
 * created with its colour, and everything else waits for Aladin's own "loaded" callback (DRYRUN2-MOC-REGIONS-02). */
function style(entry) {
  const rec = layers.get(entry.id);
  if (!rec || !rec.ready) return;   // applied by the callback of addLayer when Aladin has loaded the MOC
  try {
    const layer = rec.layer;
    if (layer.color !== entry.color) layer.color = entry.color;
    if (layer.fillColor !== entry.color) layer.fillColor = entry.color;
    if (layer.opacity !== opacityOf(entry.id)) layer.opacity = opacityOf(entry.id);
    if (entry.visible) layer.show(); else layer.hide();
  } catch (error) { feedback('Aladin layer of ' + entry.name + ': ' + message(error), 'error'); }
}
function drop(rec) {
  const v = viewer();
  if (v) { try { v.aladin.removeOverlay(rec.layer); } catch (error) { console.warn('MOC regions: removeOverlay', error); } }
}
function removeLayer(id) {
  const rec = layers.get(id);
  layers.delete(id);
  if (!R.get(id)) opacities.delete(id);   // the region is gone (not just redrawn): so is its own opacity
  if (!rec) return;
  if (rec.ready) drop(rec); else rec.dropped = true;   // not loaded yet: taken away by its callback
}
function addLayer(entry) {
  const v = viewer();
  if (!v || layers.has(entry.id)) return;
  const rec = { layer: null, ready: false, dropped: false };
  try {
    rec.layer = v.A.MOCFromJSON(entry.json, { name: entry.name, color: entry.color, fillColor: entry.color, fill: true, perimeter: true, edge: false, opacity: opacityOf(entry.id), lineWidth: 2 },
      () => {
        rec.ready = true;
        if (rec.dropped) { setTimeout(() => drop(rec), 0); return; }   // Aladin adds the layer to its list right after this callback
        const now = R.get(entry.id);
        if (now && layers.get(entry.id) === rec) style(now);
      },
      () => { if (layers.get(entry.id) === rec) layers.delete(entry.id); feedback('Aladin Lite could not draw ' + entry.name + '.', 'error'); });
    layers.set(entry.id, rec);
    v.aladin.addMOC(rec.layer);
  } catch (error) { if (layers.get(entry.id) === rec) layers.delete(entry.id); feedback('Aladin Lite could not draw ' + entry.name + ': ' + message(error), 'error'); }
}

/* ---- the list ---- */
function controls() {
  const list = R.list(), ticked = list.filter(e => e.selected), locked = state.working || !!state.unavailable;
  $('mr-draw').disabled = locked || (!state.editing && list.length >= R.MAX_ENTRIES);
  $('mr-draw').textContent = state.editing ? 'Update region' : 'Draw region';
  $('mr-cancel-edit').hidden = !state.editing;
  $('mr-send').disabled = locked || state.busy || !ticked.some(e => !e.coverage);
  $('mr-union').disabled = $('mr-intersection').disabled = locked || state.busy || ticked.length < 2 || list.length >= R.MAX_ENTRIES;
  for (const row of rootEl.querySelectorAll('#mr-list .mr-row')) {
    const entry = R.get(row.dataset.mrRegion);
    if (!entry) continue;
    const tied = entry.coverage || R.dependents(entry.id).some(d => d.coverage);   // a change would reach Coverage
    row.querySelector('[data-mr-coverage]').disabled = state.working || state.busy;
    row.querySelector('[data-mr-remove]').disabled = state.working || (state.busy && tied);
    const edit = row.querySelector('[data-mr-edit]'); if (edit) edit.disabled = state.working || (state.busy && tied);
    row.classList.toggle('mr-editing', state.editing === entry.id);
  }
  const n = list.filter(e => e.coverage).length;
  $('mr-count').textContent = n ? n + ' of ' + list.length + ' region' + (list.length > 1 ? 's' : '') + ' in Coverage (at most ' + R.MAX_COVERAGE + ').' : 'No region in Coverage.';
}
function change(id, changes) { try { R.update(id, changes); return true; } catch (error) { feedback(message(error), 'error'); render(); return false; } }
function render() {
  const rows = [];
  for (const entry of R.list()) {
    if (listedElsewhere(entry)) continue;
    const row = document.createElement('div'), head = document.createElement('div'), ops = document.createElement('div'), pick = document.createElement('input'), color = document.createElement('input'),
      copy = document.createElement('span'), name = document.createElement('b'), info = document.createElement('small');
    const box = (text, key, checked, title) => { const label = document.createElement('label'), input = document.createElement('input'); input.type = 'checkbox'; input.checked = checked; input.autocomplete = 'off';
      input.setAttribute('data-mr-' + key, ''); input.setAttribute('aria-label', title); label.className = 'mr-box'; label.append(input, document.createTextNode(text)); ops.append(label); return input; };
    const button = (text, key, title, action) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = text; b.setAttribute('data-mr-' + key, ''); b.setAttribute('aria-label', title); b.addEventListener('click', action); ops.append(b); return b; };
    row.className = 'mr-row'; row.dataset.mrRegion = entry.id; row.dataset.mrKind = entry.kind; head.className = 'mr-head'; ops.className = 'mr-ops';
    pick.type = 'checkbox'; pick.checked = entry.selected; pick.autocomplete = 'off'; pick.setAttribute('data-mr-select', ''); pick.setAttribute('aria-label', 'Tick ' + entry.name + ' for the buttons under the list');
    pick.addEventListener('change', () => change(entry.id, { selected: pick.checked }));
    color.type = 'color'; color.value = entry.color; color.setAttribute('aria-label', 'Colour of ' + entry.name);
    color.addEventListener('input', () => change(entry.id, { color: color.value }));
    name.textContent = entry.name; info.textContent = summary(entry);
    copy.className = 'mr-copy'; copy.append(name, info);
    head.append(pick, color, copy);
    const show = box('Show', 'show', entry.visible, 'Show ' + entry.name + ' in Aladin'), part = box('In Coverage', 'coverage', entry.coverage, 'Use ' + entry.name + ' in the Coverage calculations');
    show.addEventListener('change', () => change(entry.id, { visible: show.checked }));
    part.addEventListener('change', () => { const on = part.checked; if (change(entry.id, { coverage: on })) feedback(entry.name + (on ? ' is in Coverage: see “Survey overlap and GW probability”, the MOC intersection of GW Tiling and “Test against MOC”.' : ' removed from Coverage.')); });
    if (entry.kind === 'shape') button('Edit', 'edit', 'Edit ' + entry.name, () => startEdit(entry.id));
    button('FITS', 'fits', 'Save the MOC of ' + entry.name + ' as a FITS file', () => exportFits(entry.id));
    if (window.GrawitaSamp) { const samp = button('SAMP', 'samp', 'Send the MOC of ' + entry.name + ' to Aladin Desktop through SAMP', () => sendSamp(entry.id, samp)); samp.classList.add('samp-button'); }
    button('Remove', 'remove', 'Remove ' + entry.name, () => removeRegion(entry.id));
    row.append(head, ops);
    rows.push(row);
  }
  $('mr-list').replaceChildren(...rows);
  if (!state.editing) $('mr-name').placeholder = 'Region ' + (state.created + 1);
  controls();
}
function syncRow(entry) {
  const row = rootEl.querySelector('#mr-list .mr-row[data-mr-region="' + entry.id + '"]');
  if (!row) { render(); return; }
  row.querySelector('[data-mr-select]').checked = entry.selected; row.querySelector('[data-mr-show]').checked = entry.visible;
  row.querySelector('[data-mr-coverage]').checked = entry.coverage; row.querySelector('input[type=color]').value = entry.color;
}
function setWorking(on) { state.working = on; if (on) $('mr-draw').setAttribute('aria-busy', 'true'); else $('mr-draw').removeAttribute('aria-busy'); controls(); }

/* ---- actions ---- */
function readForm() {
  const type = $('mr-shape').value, shape = { type }, depth = Number($('mr-order').value);
  if (!SHAPES[type]) throw Error('Unknown shape.');
  for (const field of SHAPES[type].fields) shape[field] = number($(INPUT[field]).value);
  return { shape, depth, name: $('mr-name').value.trim().replace(/\s+/g, ' ') };
}
function nextName(prefix) { const used = new Set(R.list().map(e => e.name)); let n = 1; while (used.has(prefix + ' ' + n)) n++; return prefix + ' ' + n; }
const lockedByCoverage = entries => state.busy && entries.some(e => e.coverage) ? 'Coverage is working: wait for it to finish.' : null;
async function draw() {
  if (state.working) return;
  if (state.editing) return applyEdit();
  if (R.list().length >= R.MAX_ENTRIES) { feedback('At most ' + R.MAX_ENTRIES + ' regions: remove one first.', 'error'); return; }
  setWorking(true);
  try {
    const form = readForm(), name = form.name || nextName('Region');
    if (form.name && !/^[\p{L}\p{N}][\p{L}\p{N} _.()-]{0,39}$/u.test(name)) throw Error(R.NAME_RULE);
    if (R.list().some(e => e.name === name)) throw Error('A region named “' + name + '” already exists.');
    const made = await shapeMoc(form.shape, form.depth);
    const entry = R.add({ name, json: made.json, kind: 'shape', shape: form.shape, depth: form.depth, color: COLORS[state.created % COLORS.length] });
    state.created++;
    $('mr-name').value = '';
    feedback(entry.name + ' drawn: ' + describe(form.shape) + ' · order ' + form.depth + ' · MOC ' + area(areaOf(entry.json)) + ' (' + entry.cells.toLocaleString('en-US') + ' cells).');
  } catch (error) { feedback(message(error), 'error'); }
  finally { setWorking(false); render(); }
}
function startEdit(id) {
  const entry = R.get(id);
  if (!entry || entry.kind !== 'shape' || state.working) return;
  state.editing = id;
  $('mr-shape').value = entry.shape.type; $('mr-order').value = String(entry.depth); $('mr-name').value = entry.name;
  for (const field of SHAPES[entry.shape.type].fields) $(INPUT[field]).value = String(entry.shape[field]);
  showFields();
  feedback('Editing ' + entry.name + ': change the values and press “Update region”.');
  render();
}
function stopEdit() { state.editing = null; $('mr-name').value = ''; render(); }
// The edited region and everything made from it are computed first; then all of it is written, or nothing.
async function applyEdit() {
  const id = state.editing, before = R.get(id);
  if (!before) { stopEdit(); return; }
  setWorking(true);
  try {
    const form = readForm(), name = form.name || before.name, affected = R.dependents(id);
    if (!/^[\p{L}\p{N}][\p{L}\p{N} _.()-]{0,39}$/u.test(name)) throw Error(R.NAME_RULE);
    if (R.list().some(e => e.id !== id && e.name === name)) throw Error('A region named “' + name + '” already exists.');
    const refused = lockedByCoverage([before, ...affected]);
    if (refused) throw Error(refused);
    const made = await shapeMoc(form.shape, form.depth), next = new Map([[id, made.json]]);
    for (const d of affected) {
      const json = await combine(d.kind, d.sources.map(s => next.get(s) || R.get(s).json));
      if (!json) throw Error('With these values the intersection “' + d.name + '” would be empty: nothing was changed.');
      next.set(d.id, json);
    }
    const late = lockedByCoverage([R.get(id), ...R.dependents(id)]);   // Coverage may have started meanwhile
    if (late) throw Error(late);
    R.update(id, { name, json: made.json, shape: form.shape, depth: form.depth });
    for (const d of affected) R.update(d.id, { json: next.get(d.id) });
    state.editing = null; $('mr-name').value = '';
    feedback(name + ' updated: ' + describe(form.shape) + ' · order ' + form.depth + ' · MOC ' + area(areaOf(made.json)) + (affected.length ? '. Recomputed: ' + affected.map(d => d.name).join(', ') + '.' : '.'));
  } catch (error) { feedback(message(error), 'error'); }
  finally { setWorking(false); render(); }
}
// say(text, type): where the outcome is written; the line of this box unless another box asked (its own line then).
function removeRegion(id, say = feedback) {
  const entry = R.get(id);
  if (!entry || state.working) return false;
  const made = R.dependents(id), refused = lockedByCoverage([entry, ...made]);
  if (refused) { say(refused, 'error'); return false; }
  try { for (const d of made.slice().reverse()) R.remove(d.id); R.remove(id); }   // what was made from it goes first
  catch (error) { say(message(error), 'error'); render(); return false; }
  if (state.editing === id) { state.editing = null; $('mr-name').value = ''; }
  say(entry.name + ' removed' + (made.length ? ', with what was made from it: ' + made.map(d => d.name).join(', ') : '') + '.');
  render();
  return true;
}
function untick(entries) { for (const e of entries) if (R.get(e.id)) R.update(e.id, { selected: false }); }
function send() {
  if (state.working) return;
  const ticked = R.list().filter(e => e.selected);
  if (!ticked.length) { feedback('Tick at least one region in the list.', 'error'); return; }
  const sent = [];
  try { for (const e of ticked) if (!e.coverage) { R.update(e.id, { coverage: true }); sent.push(e.name); } }
  catch (error) { feedback((sent.length ? sent.join(', ') + ' sent to Coverage. ' : '') + message(error), 'error'); render(); return; }
  untick(ticked);
  feedback(sent.length ? sent.join(', ') + ' sent to Coverage: see “Survey overlap and GW probability”, the MOC intersection of GW Tiling and “Test against MOC”.' : ticked.map(e => e.name).join(', ') + ': already in Coverage.');
  render();
}
async function sendCombination(kind) {
  if (state.working) return;
  const ticked = R.list().filter(e => e.selected), ids = ticked.map(e => e.id);
  if (ticked.length < 2) { feedback('Tick at least two regions in the list.', 'error'); return; }
  const same = R.list().find(e => e.kind === kind && e.sources.length === ids.length && ids.every(i => e.sources.includes(i)));
  if (same) {
    if (same.coverage) { feedback(same.name + ' (' + kind + ' of ' + ticked.map(e => e.name).join(', ') + ') is already in Coverage.'); return; }
    if (change(same.id, { coverage: true })) { untick(ticked); feedback(same.name + ' sent to Coverage.'); render(); }
    return;
  }
  setWorking(true);
  try {
    const json = await combine(kind, ticked.map(e => e.json));
    if (!json) throw Error('The ticked regions have no cell in common: no intersection was created.');
    const entry = R.add({ name: nextName(KIND[kind]), json, kind, sources: ids, depth: Math.max(...ticked.map(e => e.depth || 0)) || null, color: COLORS[state.created % COLORS.length], coverage: true });
    state.created++;
    untick(ticked);
    feedback(entry.name + ' (' + kind + ' of ' + ticked.map(e => e.name).join(', ') + ', ' + area(areaOf(json)) + ') sent to Coverage.');
  } catch (error) { feedback(message(error), 'error'); }
  finally { setWorking(false); render(); }
}
// The FITS file is written from the JSON object of the registry by the exporter the Coverage panel already uses.
function exportFits(id, say = feedback) {
  const entry = R.get(id);
  if (!entry) return;
  try {
    const bytes = window.CoverageMocFits.toFits(entry.json), file = entry.name.replace(/[^\p{L}\p{N}_.-]+/gu, '_') + '.fits';
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/fits' })), a = document.createElement('a');
    a.href = url; a.download = file; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1500);
    say(entry.name + ' saved as ' + file + ' (FITS NUNIQ, ' + entry.cells.toLocaleString('en-US') + ' cells, ' + bytes.length.toLocaleString('en-US') + ' bytes).');
  } catch (error) { say('FITS export of ' + entry.name + ': ' + message(error), 'error'); }
}
// SAMP (scripts/samp-send.js): the MOC of the registry, as it is, to Aladin Desktop.
function sendSamp(id, button) {
  const entry = R.get(id);
  if (!entry || !window.GrawitaSamp) return;
  return window.GrawitaSamp.sendFromButton(button, { name: entry.name, json: entry.json }, (text, type) => feedback(text, type));
}
function useMapCentre() {
  const v = viewer();
  let c = null;
  try { c = v && typeof v.aladin.getRaDec === 'function' ? v.aladin.getRaDec() : null; } catch (error) { c = null; }
  if (!c || !Number.isFinite(c[0]) || !Number.isFinite(c[1])) { feedback('Aladin Lite is not ready: the map centre is not available.', 'error'); return false; }
  $('mr-ra').value = String(+(((c[0] % 360) + 360) % 360).toFixed(4));
  $('mr-dec').value = String(+Math.max(-90, Math.min(90, c[1])).toFixed(4));
  return true;
}
function showFields() {
  const type = $('mr-shape').value;
  for (const el of rootEl.querySelectorAll('[data-mr-for]')) el.hidden = !el.dataset.mrFor.split(' ').includes(type);
  controls();
}

if (!window.GrawitaGeometryService || !window.GrawitaRegionCheck || !window.CoverageMocFits || !M || !R) {
  state.unavailable = 'the geometry service, its check, the registry or the FITS writer is not loaded';
  feedback('MOC regions unavailable: ' + state.unavailable + '.', 'error');
  for (const b of rootEl.querySelectorAll('button')) b.disabled = true;
  return;
}
$('mr-shape').addEventListener('change', showFields);
$('mr-draw').addEventListener('click', draw);
$('mr-cancel-edit').addEventListener('click', () => { const e = R.get(state.editing); stopEdit(); feedback(e ? 'Edit of ' + e.name + ' cancelled: nothing was changed.' : 'Edit cancelled.'); });
$('mr-send').addEventListener('click', send);
$('mr-union').addEventListener('click', () => sendCombination('union'));
$('mr-intersection').addEventListener('click', () => sendCombination('intersection'));
$('mr-centre').addEventListener('click', () => { if (useMapCentre()) feedback('Centre set to the centre of the map: RA ' + $('mr-ra').value + '°, Dec ' + $('mr-dec').value + '°.'); });
for (const id of Object.values(INPUT).concat('mr-name')) $(id).addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); draw(); } });
window.addEventListener('vst-coverage-busy', e => { state.busy = !!(e.detail && e.detail.busy); controls(); });
// The registry is the list: every change of it is drawn, whoever made it.
window.addEventListener('vst-moc-registry-changed', e => {
  const d = e.detail;
  if (d.type === 'removed') removeLayer(d.id);
  else if (d.type === 'added') { if (!d.entry.color) { R.update(d.id, { color: COLORS[state.created++ % COLORS.length] }); return; } addLayer(d.entry); }
  else if (d.changed.includes('json') || d.changed.includes('name')) { removeLayer(d.id); addLayer(d.entry); }   // a layer is made from one MOC and one name
  else if (d.changed.includes('color') && !layers.has(d.id)) addLayer(d.entry);
  else if (d.changed.includes('color') || d.changed.includes('visible')) style(d.entry);
  if (state.working) return;   // the action in progress draws the list when it ends
  // a tick, a colour, "Show" or "In Coverage": the row is updated in place, so that the keyboard focus stays where it is
  if (d.type === 'updated' && d.changed.every(k => k === 'selected' || k === 'visible' || k === 'color' || k === 'coverage')) { syncRow(d.entry); controls(); }
  else render();
});
// Aladin Lite may become ready after the first regions: their layers are added then; the centre is proposed once.
window.addEventListener('vst-aladin-ready', () => { for (const entry of R.list()) addLayer(entry); if (!$('mr-ra').value && !$('mr-dec').value) useMapCentre(); });
state.busy = !!(lab() && lab().state && lab().state.busy);
for (const entry of R.list()) if (!entry.color) R.update(entry.id, { color: COLORS[state.created++ % COLORS.length] });
if (viewer()) { for (const entry of R.list()) addLayer(entry); if (!$('mr-ra').value && !$('mr-dec').value) useMapCentre(); }
showFields();
render();
window.GrawitaMocRegions = Object.freeze({
  // for tests and diagnostics: the engine in use and its memory, the Aladin layer of an entry, the entry being edited
  engine: async () => { const geo = await service(); return { info: geo.info, stats: await geo.stats() }; },
  layer: id => { const rec = layers.get(id); return rec ? rec.layer : null; },
  layerLoaded: id => { const rec = layers.get(id); return !!rec && rec.ready; },
  editing: () => state.editing,
  // for the box that lists some regions itself (scripts/skymap-box.js): their opacity, their FITS file, their removal
  DEFAULT_OPACITY: OPACITY,
  opacity: id => opacityOf(id),
  setOpacity: (id, value) => { const v = Number(value); if (!R.get(id) || !(v >= 0 && v <= 1)) return false; opacities.set(id, v); const entry = R.get(id); if (entry) style(entry); return true; },
  exportFits: (id, say) => exportFits(id, typeof say === 'function' ? say : feedback),
  remove: (id, say) => removeRegion(id, typeof say === 'function' ? say : feedback),
  listedElsewhere: id => { const entry = R.get(id); return !!entry && listedElsewhere(entry); }
});
})();
