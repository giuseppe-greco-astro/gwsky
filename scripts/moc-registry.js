/* GRAWITA dynamic MOC registry (GUI-MOC-REGIONS-01 and its addendum): the one list of the MOCs created while the page
 * is open - regions drawn by the user and their unions and intersections.
 *
 * One entry, one MOC, one object: the IVOA JSON of an entry ({order: [pixels]}) is kept by reference, and that same
 * object is what Aladin Lite draws, what the Coverage panel intersects and integrates, and what the FITS export writes.
 * Nothing is copied or recomputed for a consumer.
 *
 * An entry has an identifier that never changes and is never shown as a name (default 'region1', 'region2', ...; a name
 * can be changed freely) and three independent states:
 *   selected   the row is ticked for the next action of the "Draw MOC regions" box (union, intersection, send)
 *   visible    its layer is shown in Aladin Lite
 *   coverage   it takes part in the calculations of the Coverage panel
 * Changing one of them never changes another: hiding a region does not withdraw it from Coverage.
 *
 *   GrawitaMocRegistry.add({name, json, kind, shape, depth, sources, color, visible, selected, coverage, id}) -> entry
 *   GrawitaMocRegistry.update(id, {name, json, shape, depth, color, visible, selected, coverage})            -> entry
 *   GrawitaMocRegistry.remove(id)        refused while another entry is made from it (see dependents)
 *   GrawitaMocRegistry.get(id) / list() / dependents(id) / addGuard(fn)
 * Every change is announced with the window event 'vst-moc-registry-changed' {type: 'added' | 'updated' | 'removed',
 * id, changed: [fields], entry}. A guard is a function ({action, entry, changes}) -> message or null: a message
 * refuses the change (the Coverage panel uses one while a calculation is running).
 *
 * kind: 'shape' (drawn, with its shape and HEALPix depth), 'union' or 'intersection' (made from `sources`, the
 * identifiers of other entries) or 'external' (a MOC supplied as it is). The registry stores and announces; it computes
 * no geometry, draws nothing, saves nothing and sends nothing anywhere: the entries are lost when the page is reloaded. */
(function (global) {
'use strict';
const ID = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/, NAME = /^[\p{L}\p{N}][\p{L}\p{N} _.()-]{0,39}$/u, COLOR = /^#[0-9a-fA-F]{6}$/;
// Identifiers of the MOCs that are part of the application itself, and of the selectors that list them.
const RESERVED = new Set(['gw90', 'gw50', 'gw10', 'kidsN', 'kidsS', 'kidsW2', 'atlasN', 'atlasS', 'extra', 'coverage', 'all', 'north', 'south']);
const KINDS = new Set(['shape', 'union', 'intersection', 'external']);
const MAX_ENTRIES = 20, MAX_COVERAGE = 5;
const NAME_RULE = 'Name: letters, digits, spaces and _ . - ( ) only, starting with a letter or a digit, at most 40 characters.';
const entries = [], guards = [];
let counter = 0;

const view = e => ({ id: e.id, name: e.name, kind: e.kind, json: e.json, cells: e.cells, shape: e.shape ? { ...e.shape } : null, depth: e.depth, sources: e.sources.slice(),
  color: e.color, visible: e.visible, selected: e.selected, coverage: e.coverage });
const find = id => entries.find(e => e.id === id) || null;
function announce(type, entry, changed) {
  if (typeof global.dispatchEvent !== 'function') return;
  const Event = global.CustomEvent || CustomEvent;
  global.dispatchEvent(new Event('vst-moc-registry-changed', { detail: { type, id: entry.id, changed, entry: view(entry) } }));
}
function allowed(action, entry, changes) {
  for (const guard of guards) { const message = guard({ action, entry: entry ? view(entry) : null, changes: changes || {} }); if (message) throw Error(String(message)); }
}
function cellCount(json) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw Error('A MOC must be a JSON object {order: [pixels]}.');
  let n = 0;
  for (const key of Object.keys(json)) { if (!/^(0|[1-9]\d*)$/.test(key) || Number(key) > 29 || !Array.isArray(json[key])) throw Error('Invalid MOC order: ' + key); n += json[key].length; }
  if (!n) throw Error('An empty MOC cannot be registered.');
  return n;
}
function checkName(name, except) {
  if (typeof name !== 'string' || !NAME.test(name)) throw Error(NAME_RULE);
  if (entries.some(e => e !== except && e.name === name)) throw Error('A region named “' + name + '” already exists.');
  return name;
}
function checkSources(sources, self) {
  if (!Array.isArray(sources)) throw Error('sources must be a list of identifiers.');
  for (const id of sources) { if (!find(id) || (self && id === self.id)) throw Error('Unknown source MOC: ' + String(id)); }
  if (new Set(sources).size !== sources.length) throw Error('A MOC cannot be combined with itself.');
  return sources.slice();
}
const inCoverage = except => entries.filter(e => e.coverage && e !== except).length;

function add(spec) {
  if (!spec || typeof spec !== 'object') throw Error('A MOC entry is required.');
  if (entries.length >= MAX_ENTRIES) throw Error('At most ' + MAX_ENTRIES + ' regions: remove one first.');
  const kind = spec.kind === undefined ? 'external' : spec.kind;
  if (!KINDS.has(kind)) throw Error('Unknown kind of MOC: ' + String(kind));
  // the next generated identifier is taken only if the entry is accepted: a refused request uses none, and none is given twice
  let id = spec.id, next = counter;
  if (id === undefined) { do { id = 'region' + (++next); } while (find(id)); }
  if (typeof id !== 'string' || !ID.test(id) || RESERVED.has(id)) throw Error('Invalid MOC identifier.');
  if (find(id)) throw Error('The MOC identifier ' + id + ' is already in use.');
  const sources = checkSources(spec.sources || [], null);
  if ((kind === 'union' || kind === 'intersection') && sources.length < 2) throw Error('A ' + kind + ' needs at least two regions.');
  if (kind === 'shape' && (!spec.shape || typeof spec.shape !== 'object' || !Number.isInteger(spec.depth))) throw Error('A drawn region needs its shape and its HEALPix order.');
  if (spec.color !== undefined && spec.color !== null && !COLOR.test(spec.color)) throw Error('Invalid colour.');
  const entry = { id, name: checkName(spec.name === undefined ? id : spec.name, null), kind, json: spec.json, cells: cellCount(spec.json), shape: kind === 'shape' ? { ...spec.shape } : null,
    depth: Number.isInteger(spec.depth) ? spec.depth : null, sources, color: spec.color || null, visible: spec.visible !== false, selected: !!spec.selected, coverage: !!spec.coverage };
  if (entry.coverage && inCoverage(null) >= MAX_COVERAGE) throw Error('At most ' + MAX_COVERAGE + ' regions in Coverage: remove one first.');
  allowed('add', entry, {});
  counter = next;
  entries.push(entry);
  announce('added', entry, Object.keys(view(entry)));
  return view(entry);
}
function update(id, changes) {
  const entry = find(id);
  if (!entry) throw Error('Unknown MOC: ' + String(id));
  if (!changes || typeof changes !== 'object') throw Error('Nothing to change.');
  const next = {};
  for (const key of Object.keys(changes)) {
    const value = changes[key];
    switch (key) {
      case 'name': if (value !== entry.name) next.name = checkName(value, entry); break;
      case 'json': if (value !== entry.json) { cellCount(value); next.json = value; } break;
      case 'shape': if (entry.kind !== 'shape' || !value || typeof value !== 'object') throw Error('Only a drawn region has a shape.'); next.shape = { ...value }; break;
      case 'depth': if (!Number.isInteger(value)) throw Error('Invalid HEALPix order.'); if (value !== entry.depth) next.depth = value; break;
      case 'color': if (!COLOR.test(String(value))) throw Error('Invalid colour.'); if (value !== entry.color) next.color = value; break;
      case 'visible': case 'selected': case 'coverage': if (typeof value !== 'boolean') throw Error(key + ' must be true or false.'); if (value !== entry[key]) next[key] = value; break;
      default: throw Error('This field cannot be changed: ' + key);
    }
  }
  const changed = Object.keys(next);
  if (!changed.length) return view(entry);
  if (next.coverage === true && inCoverage(entry) >= MAX_COVERAGE) throw Error('At most ' + MAX_COVERAGE + ' regions in Coverage: remove one first.');
  allowed('update', entry, next);
  Object.assign(entry, next);
  if ('json' in next) entry.cells = cellCount(entry.json);
  announce('updated', entry, changed);
  return view(entry);
}
// The entries made from this one, directly or not, in the order in which they were created.
function dependents(id) {
  const reached = new Set([id]), out = [];
  for (const e of entries) if (e.sources.some(s => reached.has(s))) { reached.add(e.id); out.push(view(e)); }
  return out;
}
function remove(id) {
  const entry = find(id);
  if (!entry) return false;
  const users = entries.filter(e => e.sources.includes(id));
  if (users.length) throw Error(entry.name + ' is used by ' + users.map(e => e.name).join(', ') + ': remove ' + (users.length > 1 ? 'them' : 'it') + ' first.');
  allowed('remove', entry, {});
  entries.splice(entries.indexOf(entry), 1);
  announce('removed', entry, []);
  return true;
}
global.GrawitaMocRegistry = Object.freeze({
  add, update, remove, dependents,
  get: id => { const e = find(id); return e ? view(e) : null; },
  list: () => entries.map(view),
  addGuard: fn => { if (typeof fn !== 'function') throw Error('A guard is a function.'); guards.push(fn); },
  MAX_ENTRIES, MAX_COVERAGE, NAME_RULE, RESERVED: Array.from(RESERVED)
});
})(typeof window !== 'undefined' ? window : globalThis);
