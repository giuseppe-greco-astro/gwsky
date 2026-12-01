/* GRAWITA: completeness of the galaxy catalogue inside the credible volume, and selection of galaxies on its curve
 * (COMPLETENESS-CURVE-01). It brings to this application the "Catalog completeness" function of GWsky.
 *
 * What is shown, for the galaxies listed in the galaxy panel (those inside the credible volume of the loaded sky map at
 * the level they were computed for):
 *   - the histogram of their absolute B magnitudes (points with their sqrt(N) bars), in bins chosen with Knuth's rule;
 *   - the number of galaxies a Schechter luminosity function expects in each bin for a volume as large as the credible
 *     volume: the GLADEnet B-band fit and, for comparison, Gehrels et al. (2016);
 *   - the completeness: the B luminosity of the catalogue divided by the B luminosity expected in that volume.
 * The calculation is scripts/galaxy-completeness.js (the port of GWsky src/science/completeness/gladenetCompleteness.js);
 * the volume in Mpc^3 comes from scripts/gw-volume.js through the galaxy panel. Where the points fall below the curves
 * the catalogue is missing galaxies: usually the faint side, to the right.
 *
 * Selecting on the curve. Dragging across neighbouring bins, or clicking one (Shift-click extends; with the keyboard
 * Enter or Space on a bin, Shift to extend), selects the galaxies whose absolute B magnitude is in those bins: the list,
 * its pages and the markers on the sky then show only those, brightest first (GrawitaGalaxyCatalog.setMagnitudeRange).
 * "Clear selection" brings all of them back. The selection changes what is shown, never the catalogue or the levels.
 *
 * What it is not: the expected numbers are those of a uniform universe in a volume of that size; the volume uses the
 * distances of the sky map as they are (no cosmology); a completeness above 100 % means more catalogued light than that
 * average, as in a nearby overdensity. Nothing here is the probability that a galaxy is the host.
 * The chart is an SVG built with the DOM; nothing is stored and nothing is sent. */
(function () {
'use strict';
const $ = id => document.getElementById(id), section = $('gc-section'), open = $('gc-open');
if (!section || !open) return;
const C = window.GrawitaGalaxyCompleteness, catalog = () => window.GrawitaGalaxyCatalog, volume = () => window.GrawitaGalaxyVolume;
const NS = 'http://www.w3.org/2000/svg', W = 720, H = 420, MARGIN = { left: 70, right: 24, top: 26, bottom: 58 };
const state = { analysis: null, listed: null, range: null, busy: false, version: 0, drag: null };
const message = error => String(error && error.message || error);
const count = n => n.toLocaleString('en-US');
const svg = (tag, attrs, text) => { const node = document.createElementNS(NS, tag); for (const key of Object.keys(attrs || {})) node.setAttribute(key, String(attrs[key])); if (text !== undefined) node.textContent = text; return node; };
function feedback(text, type) { const el = $('gc-feedback'); el.textContent = text; if (type) el.dataset.type = type; else delete el.dataset.type; }
function usable() {
  const cat = catalog(), vol = volume(), listed = vol && typeof vol.listed === 'function' ? vol.listed() : null;
  if (!C || !cat || !vol) return { ok: false, why: 'the completeness modules are not loaded' };
  if (!cat.items().length) return { ok: false, why: 'no galaxy catalogue is listed' };
  if (!listed) return { ok: false, why: 'the galaxies listed were not computed for a credible volume of the loaded sky map' };
  return { ok: true, listed };
}
function controls() {
  const u = usable();
  open.disabled = state.busy || !u.ok;
  open.title = u.ok ? 'Completeness of the listed galaxies in the ' + u.listed.level + '% credible volume' : 'Not available: ' + u.why + '.';
  $('gc-clear').disabled = !state.range;
}

/* ---- the chart ---- */
function scales(analysis) {
  const edges = analysis.binning.edges, values = [];
  for (const p of analysis.points) for (const v of [p.observedCount, p.gladenetExpectedCount, p.gehrelsExpectedCount]) if (Number.isFinite(v) && v > 0) values.push(v);
  const xMin = edges[0], xMax = edges[edges.length - 1], yMax = Math.max(10, ...values) * 1.2, logMax = Math.log10(yMax), pw = W - MARGIN.left - MARGIN.right, ph = H - MARGIN.top - MARGIN.bottom;
  return { edges, xMin, xMax, yMax, pw, ph,
    x: v => MARGIN.left + (v - xMin) / (xMax - xMin || 1) * pw,
    y: v => MARGIN.top + (1 - Math.log10(Math.max(v, 1)) / (logMax || 1)) * ph };
}
function curve(points, key, s) {
  let d = '';
  for (const p of points) { const v = p[key]; if (!(Number.isFinite(v) && v > 0)) continue; d += (d ? ' L ' : 'M ') + s.x(p.absoluteMagnitude).toFixed(2) + ' ' + s.y(v).toFixed(2); }
  return d;
}
function binAt(event, chart, s) {
  const rect = chart.getBoundingClientRect();
  if (!(rect.width > 0)) return -1;
  const x = (event.clientX - rect.left) / rect.width * W;
  if (x < MARGIN.left || x > MARGIN.left + s.pw) return -1;
  const magnitude = s.xMin + (x - MARGIN.left) / s.pw * (s.xMax - s.xMin), n = s.edges.length - 1;
  for (let i = 0; i < n; i++) if (magnitude >= s.edges[i] && magnitude < s.edges[i + 1]) return i;
  return n - 1;
}
function draw() {
  const box = $('gc-chart'), analysis = state.analysis;
  if (!analysis) { box.replaceChildren(); return; }
  const s = scales(analysis), points = analysis.points, edges = s.edges, range = state.range;
  const chart = svg('svg', { viewBox: '0 0 ' + W + ' ' + H, role: 'group', 'aria-label': 'Galaxies per bin of absolute B magnitude, observed and expected', class: 'gc-svg' });
  chart.append(svg('rect', { x: MARGIN.left, y: MARGIN.top, width: s.pw, height: s.ph, class: 'gc-plot' }));
  // the band of the selection is always there (of no width without a selection), so that a drag only has to move it
  chart.append(svg('rect', { x: range ? s.x(Math.max(s.xMin, range.min)) : MARGIN.left, y: MARGIN.top, width: range ? Math.max(0, s.x(Math.min(s.xMax, range.max)) - s.x(Math.max(s.xMin, range.min))) : 0, height: s.ph, class: 'gc-band' }));
  for (let power = 0; Math.pow(10, power) <= s.yMax; power++) {
    const v = Math.pow(10, power);
    chart.append(svg('line', { x1: MARGIN.left, x2: MARGIN.left + s.pw, y1: s.y(v), y2: s.y(v), class: 'gc-grid' }), svg('text', { x: MARGIN.left - 10, y: s.y(v) + 4, 'text-anchor': 'end', class: 'gc-tick' }, count(v)));
  }
  for (let k = 0; k <= 5; k++) {
    const v = s.xMin + (s.xMax - s.xMin) * k / 5;
    chart.append(svg('line', { x1: s.x(v), x2: s.x(v), y1: MARGIN.top, y2: MARGIN.top + s.ph, class: 'gc-grid gc-vertical' }), svg('text', { x: s.x(v), y: MARGIN.top + s.ph + 22, 'text-anchor': 'middle', class: 'gc-tick' }, v.toFixed(1)));
  }
  chart.append(svg('path', { d: curve(points, 'gladenetExpectedCount', s), class: 'gc-line gc-gladenet' }), svg('path', { d: curve(points, 'gehrelsExpectedCount', s), class: 'gc-line gc-gehrels' }));
  points.forEach((p, i) => {
    if (!(p.observedCount > 0)) return;
    const x = s.x(p.absoluteMagnitude);
    chart.append(svg('line', { x1: x, x2: x, y1: s.y(Math.max(1, p.observedCount - p.poissonError)), y2: s.y(p.observedCount + p.poissonError), class: 'gc-error' }), svg('circle', { cx: x, cy: s.y(p.observedCount), r: 4, class: 'gc-observed' }));
  });
  // one invisible, focusable area for each bin, above everything: the pointer and the keyboard select through these
  points.forEach((p, i) => {
    const selected = !!range && range.min <= edges[i] + 1e-9 && range.max >= edges[i + 1] - 1e-9;
    const hit = svg('rect', { x: s.x(edges[i]), y: MARGIN.top, width: Math.max(1, s.x(edges[i + 1]) - s.x(edges[i])), height: s.ph, class: 'gc-bin' + (selected ? ' gc-selected' : ''), role: 'button', tabindex: 0, 'data-gc-bin': i,
      'aria-pressed': selected ? 'true' : 'false', 'aria-label': 'Absolute B magnitude ' + edges[i].toFixed(2) + ' to ' + edges[i + 1].toFixed(2) + ': ' + count(p.observedCount) + ' galaxies' });
    hit.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      select(event.shiftKey && state.range ? anchorFor(i) : i, i, true);
    });
    chart.append(hit);
  });
  chart.append(svg('text', { x: MARGIN.left + s.pw / 2, y: H - 10, 'text-anchor': 'middle', class: 'gc-axis' }, 'Absolute B magnitude M_B'),
    svg('text', { x: MARGIN.left, y: H - 10, 'text-anchor': 'start', class: 'gc-direction' }, '← BRIGHTER'), svg('text', { x: MARGIN.left + s.pw, y: H - 10, 'text-anchor': 'end', class: 'gc-direction' }, 'FAINTER →'),
    svg('text', { x: 18, y: MARGIN.top + s.ph / 2, transform: 'rotate(-90 18 ' + (MARGIN.top + s.ph / 2) + ')', 'text-anchor': 'middle', class: 'gc-axis' }, 'Galaxies per magnitude bin'));
  // the pointer: press on a bin, drag across its neighbours, release
  chart.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    const i = binAt(event, chart, s);
    if (i < 0) return;
    event.preventDefault();
    const anchor = event.shiftKey && state.range ? anchorFor(i) : i;
    state.drag = { anchor, last: i };
    try { chart.setPointerCapture(event.pointerId); } catch (error) { /* not every pointer can be captured */ }
    select(anchor, i, false);
  });
  chart.addEventListener('pointermove', event => { if (!state.drag) return; const i = binAt(event, chart, s); if (i < 0 || i === state.drag.last) return; state.drag.last = i; select(state.drag.anchor, i, false); });
  const release = event => { if (!state.drag) return; const d = state.drag; state.drag = null; try { chart.releasePointerCapture(event.pointerId); } catch (error) { /* already released */ } select(d.anchor, d.last, true); };
  chart.addEventListener('pointerup', release); chart.addEventListener('pointercancel', release);
  const focused = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.gcBin : undefined;
  box.replaceChildren(chart);
  if (focused !== undefined) { const again = box.querySelector('[data-gc-bin="' + focused + '"]'); if (again) again.focus(); }
}
// Shift extends the selection from its far end.
function anchorFor(i) {
  const edges = state.analysis.binning.edges, r = state.range;
  let first = -1, last = -1;
  for (let k = 0; k < edges.length - 1; k++) if (edges[k] >= r.min - 1e-8 && edges[k + 1] <= r.max + 1e-8) { if (first < 0) first = k; last = k; }
  return first < 0 ? i : i < first ? last : first;
}

/* ---- the selection ---- */
// The bins from `a` to `b`. While the pointer is dragging only the band moves; the list is narrowed when it is released.
function select(a, b, apply) {
  const analysis = state.analysis;
  if (!analysis) return;
  const range = C.rangeOfBins(analysis, a, b);
  state.range = range;
  const band = $('gc-chart').querySelector('.gc-band'), s = scales(analysis);
  if (state.drag && band) { band.setAttribute('x', s.x(range.min)); band.setAttribute('width', Math.max(0, s.x(range.max) - s.x(range.min))); } else draw();
  const inside = C.countInRange(catalog().items(), range);
  $('gc-selection').textContent = 'Selected: ' + count(inside) + ' galaxies with M_B from ' + range.min.toFixed(2) + ' to ' + range.max.toFixed(2) + ' (' + range.binCount + ' bin' + (range.binCount > 1 ? 's' : '') + ')' +
    (apply ? '. The list and the markers on the sky show only these, brightest first.' : ' — release to apply.');
  if (apply) { try { catalog().setMagnitudeRange({ min: range.min, max: range.max }); } catch (error) { feedback(message(error), 'error'); } }
  controls();
}
function clearSelection(quiet) {
  const had = !!state.range;
  state.range = null; state.drag = null;
  if (state.analysis) draw();
  $('gc-selection').textContent = state.analysis ? 'No selection: drag across the bins of the chart, or click one, to list only the galaxies of those magnitudes.' : '';
  if (had && !quiet && catalog()) { try { catalog().setMagnitudeRange(null); } catch (error) { feedback(message(error), 'error'); } }
  controls();
}

/* ---- the numbers ---- */
function numbers(analysis, listed) {
  const rows = [], add = (name, value) => rows.push([name, value]), all = catalog().items().length, c = analysis.completenessCoefficient;
  add('Credible volume', listed.level + '% · ' + count(Math.round(analysis.volumeMpc3)) + ' Mpc³');
  add('Galaxies', count(analysis.validGalaxyCount) + ' of ' + count(all) + ' with both B magnitudes');
  add('Completeness', (100 * c).toFixed(c < 0.1 ? 2 : 1) + ' % of the expected B luminosity');
  add('Catalogue B luminosity', analysis.catalogLuminosityErgPerSec.toExponential(3) + ' erg/s');
  add('Expected B luminosity', analysis.expectedLuminosityErgPerSec.toExponential(3) + ' erg/s (Schechter, GLADEnet fit)');
  add('Mean apparent B', Number.isFinite(analysis.apparentMagnitudeMean) ? analysis.apparentMagnitudeMean.toFixed(2) + ' mag' : '—');
  add('Bins', analysis.binning.binCount + ' of ' + analysis.binning.width.toFixed(3) + ' mag (Knuth)');
  const nodes = [];
  for (const [name, value] of rows) { const dt = document.createElement('dt'), dd = document.createElement('dd'); dt.textContent = name; dd.textContent = value; nodes.push(dt, dd); }
  $('gc-numbers').replaceChildren(...nodes);
}
function close(text) {
  state.analysis = null; state.listed = null;
  clearSelection(true);
  section.hidden = true;
  $('gc-chart').replaceChildren(); $('gc-numbers').replaceChildren();
  feedback(text || '');
  controls();
}
async function compute(scroll) {
  if (state.busy) return;
  const u = usable();
  if (!u.ok) { feedback('Completeness is not available: ' + u.why + '.', 'error'); controls(); return; }
  const version = ++state.version;
  state.busy = true; controls();
  feedback('Computing the ' + u.listed.level + '% credible volume and the completeness…');
  try {
    const listed = await volume().listedVolume();
    if (version !== state.version) return;
    if (!(listed.volumeMpc3 > 0)) throw Error('The ' + listed.level + '% credible volume of this sky map is not defined.');
    const analysis = C.analyse({ volumeMpc3: listed.volumeMpc3, galaxies: catalog().items() });
    state.analysis = analysis; state.listed = listed; state.range = null;
    section.hidden = false;
    $('gc-title-level').textContent = listed.level + '% credible volume · ' + (catalog().name() || 'listed galaxies');
    numbers(analysis, listed); draw(); clearSelection(true);
    feedback('');
    if (scroll && typeof section.scrollIntoView === 'function') section.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  } catch (error) {
    if (version === state.version) { close(); feedback('Completeness: ' + message(error), 'error'); }
  } finally { state.busy = false; controls(); }
}

open.addEventListener('click', () => compute(true));
$('gc-clear').addEventListener('click', () => clearSelection(false));
$('gc-close').addEventListener('click', () => { const had = !!state.range; close(); if (had && catalog()) catalog().setMagnitudeRange(null); });
// Another catalogue (or none): what was drawn belongs to the previous one. If the chart was open it is drawn again for
// the new galaxies, after every module has heard of the change.
window.addEventListener('vst-galaxy-catalog-changed', () => {
  const wasOpen = !section.hidden;
  state.version++;
  state.analysis = null; state.listed = null; state.range = null; state.drag = null;
  section.hidden = true; $('gc-chart').replaceChildren(); $('gc-numbers').replaceChildren(); $('gc-selection').textContent = ''; feedback('');
  setTimeout(() => { controls(); if (wasOpen && usable().ok) compute(false); }, 0);
});
window.addEventListener('vst-skymap-changed', () => setTimeout(controls, 0));
controls();
window.GrawitaGalaxyCompletenessPanel = Object.freeze({
  // for tests and diagnostics
  state: () => ({ open: !section.hidden, busy: state.busy, range: state.range ? { ...state.range } : null, listed: state.listed ? { ...state.listed } : null,
    analysis: state.analysis ? { volumeMpc3: state.analysis.volumeMpc3, validGalaxyCount: state.analysis.validGalaxyCount, completenessCoefficient: state.analysis.completenessCoefficient,
      binCount: state.analysis.binning.binCount, width: state.analysis.binning.width, edges: state.analysis.binning.edges.slice(), observed: state.analysis.points.map(p => p.observedCount) } : null }),
  compute: () => compute(false), select: (a, b) => select(a, b, true), clear: () => clearSelection(false)
});
})();
