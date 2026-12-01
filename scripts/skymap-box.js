/* GRAWITA "GW sky map" box (DYNAMIC-GW-SKYMAP).
 *
 * The page opens without a GW sky map. Here the user chooses a multi-order sky map on the computer (or drops it), or
 * asks one to GraceDB by its superevent or its link, and creates credible regions at the levels he or she wants.
 *
 * A chosen file goes through these steps, and is installed only if every one succeeds:
 *   1. read       GrawitaSafeFile.read (size limits, gzip by signature): the file never leaves the page;
 *   2. look       scanHeader(): the FITS headers only. A flat HEALPix map, a MOC, a map written with an unsigned UNIQ
 *                 column (TZERO, ligo.skymap of 2018) or one with too many cells is refused with its own message;
 *   3. decode     CoverageMath.decodePosterior, unchanged;
 *   4. validate   validateCells(): the cells must cover the whole sky exactly once (no hole, no overlap, no cell twice)
 *                 and the probabilities read from the file must sum to 1. The decoder alone would accept such maps and
 *                 normalise them;
 *   5. regions    the GW 90/50/10 % credible regions, built by MOCWasm from the validated cells (geometry service,
 *                 operation `credible`, definition 'strict-split': from the example map it gives exactly the three
 *                 MOCs shipped with the application);
 *   6. install    CoverageLab.installSkymap(): the Coverage panel replaces the map, recalculates the accepted FoVs
 *                 and announces it to every module.
 * The BAYESTAR map of the simulated event MS261006h (data/bayestar.multiorder.fits,1, the link in the navigation bar) is
 * recognised by its cells: it gets the three regions shipped with the application and the bundled galaxy catalogue.
 *
 * A map of GraceDB (GRACEDB-LINK-01) is a public file of a superevent, https://gracedb.ligo.org/api/superevents/<id>/
 * files/<name>.fits[.gz][,version]. GraceDB does not let a web page of another site read its files, so the request goes
 * through the proxy of this application (a Cloudflare Worker, cloudflare/lowlatency-proxy/, which relays only such
 * addresses and answers only the sites listed in it). It is made only when the button is pressed: the proxy receives the
 * address asked and, as every web server, the address of this page; no credentials, no Referer, nothing else. The bytes
 * received then go through the same six steps as a file.
 * A superevent often has several maps (BAYESTAR, Bilby, their versions): when only the superevent is written
 * (GRACEDB-MAPS-01), the page first asks the proxy for the list of its files (…/files/, a small JSON of which only the
 * names are read, each checked against the grammar above). The list has no dates, so the page then asks the first byte
 * of the newest version of each map: the Last-Modified header of that answer is when the file arrived at GraceDB. The
 * multi-order maps are listed in a menu, the last arrived first, and that one is loaded, pinned to its version (when a
 * date cannot be read: bayestar.multiorder.fits, or the first of the list). Another map is chosen in the menu and loaded
 * with the same button. A file written after the superevent, or a pasted link, is loaded as it is.
 * The public alert (ALERT-SUMMARY-01). GraceDB keeps the public alerts of a superevent as JSON files
 * (<superevent>-update.json, -initial, -preliminary, -earlywarning, -retraction, each with versions): the message the
 * LVK sent, with the source classification, the source properties and the sky map it distributed. After a map of GraceDB
 * is loaded, the page asks those alerts through the proxy, the newest first, until it finds the one whose sky map has the
 * SHA-256 of the loaded map (six alerts at most), and hands the result to scripts/superevent-summary.js, which shows
 * the classification and the properties of that alert. Every value is checked there before it is shown.
 * Where the proxy does not serve the page (a page opened as a local file, a site not in its list) the message carries a
 * link to the map on GraceDB, and one to the page of the files of the superevent: the browser downloads the map when the
 * user presses the link, and the file is then chosen as any other. python3 tools/serve_local.py opens the application at
 * http://localhost:4173, an address the proxy serves.
 *
 * "Create region" builds the credible region of a whole level (1 to 99 %) of the loaded map, with the same definition,
 * and adds it to the dynamic MOC registry (scripts/moc-registry.js) as an entry of kind 'external' named
 * <name>_<level>. It is listed by this box under the GW 90/50/10 % layers, with the same controls (show, colour, opacity,
 * SAMP) and, as every region of the registry, "In Coverage", the tick that chooses it for a union or an intersection
 * ("Combine"), its FITS file and its removal; the layer itself is drawn by scripts/moc-regions.js, which does not list it. Its level is also added to "GW credible region" of GW Tiling and to "Credible region" of the classic
 * strategy (the three fixed levels 10/50/90 % are always there). The regions of a map are removed when another map is
 * loaded. GW Tiling computes its own region for a level (CredibleRegionTiling.credibleRegion, unchanged: the cell that
 * crosses the level is kept whole), so its zones can differ from the listed MOC by the cells along that boundary.
 * The level is chosen with a slider, one step per percent. Each of the three GW regions has a SAMP button
 * (scripts/samp-send.js) that sends it to Aladin Desktop.
 *
 * Nothing is stored. Nothing is sent, except the address of a map asked to GraceDB. Every text taken from a file
 * reaches the page with textContent. */
(function () {
'use strict';
const MAX_CELLS = 1000000, MAX_ORDER = 17, SUM_TOLERANCE = 1e-3, MAX_HDUS = 16, MAX_HEADER_BLOCKS = 400;
const LEVELS_FIXED = { 10: 'gw10', 50: 'gw50', 90: 'gw90' };
const COLORS = ['#f2c200', '#35b779', '#ff7f0e', '#17becf', '#e377c2', '#8c564b', '#bcbd22', '#9467bd'];   // the palette of "Draw MOC regions"
const NAME = /^[\p{L}\p{N}][\p{L}\p{N} _.()-]{0,39}$/u;
const message = error => String(error && error.message || error);

/* ---- 2. the FITS headers, nothing else ------------------------------------------------------------------------ */
// Printable ASCII only, bounded: header strings are shown in the page.
const clean = (text, max) => String(text == null ? '' : text).replace(/[^\x20-\x7e]/g, '').trim().slice(0, max || 60);
function scanHeader(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer), hdus = [];
  let pos = 0;
  const card = at => { let s = ''; for (let i = 0; i < 80; i++) s += String.fromCharCode(bytes[at + i]); return s; };
  if (bytes.length < 2880 || card(0).slice(0, 9) !== 'SIMPLE  =') throw Error('This file is not a FITS file.');
  while (pos + 2880 <= bytes.length && hdus.length < MAX_HDUS) {
    const keys = {};
    let end = false, blocks = 0;
    while (!end) {
      if (pos + 2880 > bytes.length || ++blocks > MAX_HEADER_BLOCKS) throw Error('This file is not a readable FITS file (header without END).');
      for (let c = 0; c < 36 && !end; c++) {
        const line = card(pos + c * 80), key = line.slice(0, 8).trim();
        if (key === 'END') { end = true; break; }
        if (line[8] !== '=' || !/^[A-Z0-9_-]{1,8}$/.test(key) || key in keys) continue;
        const raw = line.slice(10), quoted = /^\s*'((?:[^']|'')*)'/.exec(raw);
        keys[key] = quoted ? quoted[1].replace(/''/g, "'").trim() : raw.split('/')[0].trim();
      }
      pos += 2880;
    }
    if (!hdus.length && !/^T/.test(keys.SIMPLE || '')) throw Error('This file is not a FITS file.');
    const naxis1 = Number(keys.NAXIS1) || 0, naxis2 = Number(keys.NAXIS2) || 0, pcount = Number(keys.PCOUNT) || 0;
    let size = 0;
    if (hdus.length) size = naxis1 * naxis2 + pcount;
    else { const n = Number(keys.NAXIS) || 0; if (n > 0) { size = Math.abs(Number(keys.BITPIX) || 0) / 8; for (let i = 1; i <= n; i++) size *= Number(keys['NAXIS' + i]) || 0; } }
    if (!Number.isFinite(size) || size < 0) throw Error('This file is not a readable FITS file (invalid sizes).');
    const columns = [];
    for (let i = 1; i <= Math.min(Number(keys.TFIELDS) || 0, 999); i++) columns.push({ name: clean(keys['TTYPE' + i], 32).toUpperCase(), form: clean(keys['TFORM' + i], 16), zero: keys['TZERO' + i] });
    hdus.push({ keys, columns, rows: naxis2, binary: clean(keys.XTENSION, 16) === 'BINTABLE' });
    pos += Math.ceil(size / 2880) * 2880;
  }
  const column = (h, names) => h.columns.find(c => names.includes(c.name));
  const tables = hdus.filter(h => h.binary), uniqTable = tables.find(h => column(h, ['UNIQ', 'NUNIQ']));
  const info = { kind: 'unknown', rows: 0, object: '', creator: '', origin: '', instruments: '', dateObs: '', distmean: null, diststd: null, unsignedUniq: false };
  const source = uniqTable || tables[0] || hdus[0] || { keys: {}, columns: [], rows: 0 };
  const number = key => { const v = Number(source.keys[key]); return source.keys[key] !== undefined && Number.isFinite(v) ? v : null; };
  Object.assign(info, { rows: source.rows, object: clean(source.keys.OBJECT, 40), creator: clean(source.keys.CREATOR, 40), origin: clean(source.keys.ORIGIN, 40),
    instruments: clean(source.keys.INSTRUME, 40), dateObs: clean(source.keys['DATE-OBS'], 32), distmean: number('DISTMEAN'), diststd: number('DISTSTD') });
  if (uniqTable) {
    const uniq = column(uniqTable, ['UNIQ', 'NUNIQ']);
    info.unsignedUniq = uniq.zero !== undefined && Number(uniq.zero) !== 0;
    info.kind = column(uniqTable, ['PROBDENSITY', 'PROB']) ? 'multi-order' : 'moc';
  } else if (tables.some(h => column(h, ['PROB', 'PROBABILITY', 'PROBDENSITY']) || /HEALPIX/i.test(h.keys.PIXTYPE || ''))) info.kind = 'flat';
  return info;
}
function refuseByHeader(info) {
  if (info.kind === 'flat') return 'This is a flat HEALPix sky map (one value for each pixel of one order). Load the multi-order file of the same event (for example bayestar.multiorder.fits).';
  if (info.kind === 'moc') return 'This file is a MOC (a region), not a sky map: it has no probability values. Regions are imported with “+ Import footprint FITS”.';
  if (info.kind !== 'multi-order') return 'No multi-order sky map in this file: a table with the columns UNIQ and PROBDENSITY is needed.';
  if (info.unsignedUniq) return 'This sky map stores UNIQ as an unsigned 64-bit column (keyword TZERO, written by ligo.skymap in 2018): that form is not read here. Write the map again with a current ligo.skymap, or use the multi-order file of the alert.';
  if (info.rows > MAX_CELLS) return 'The sky map has ' + info.rows.toLocaleString('en-US') + ' cells: at most ' + MAX_CELLS.toLocaleString('en-US') + ' are read in the browser.';
  return null;
}

/* ---- 4. the cells must cover the whole sky exactly once --------------------------------------------------------- */
function validateCells(posterior) {
  const cells = posterior && posterior.cells;
  if (!Array.isArray(cells) || !cells.length) throw Error('The sky map has no cell.');
  if (cells.length > MAX_CELLS) throw Error('The sky map has ' + cells.length.toLocaleString('en-US') + ' cells: at most ' + MAX_CELLS.toLocaleString('en-US') + ' are read in the browser.');
  let maxOrder = 0, minOrder = 99, hasDistance = false;
  for (let i = 0; i < cells.length; i++) {
    const c = cells[i];
    if (!Number.isInteger(c.order) || c.order < 0 || c.order > MAX_ORDER) throw Error('Cell ' + (i + 1) + ' of the sky map has HEALPix order ' + String(c.order) + ': orders 0 to ' + MAX_ORDER + ' are read.');
    if (!Number.isSafeInteger(c.pixel) || c.pixel < 0 || c.pixel >= 12 * Math.pow(4, c.order)) throw Error('Cell ' + (i + 1) + ' of the sky map is not a pixel of its order.');
    if (c.order > maxOrder) maxOrder = c.order;
    if (c.order < minOrder) minOrder = c.order;
    if (!hasDistance && Number.isFinite(c.distmu) && Number.isFinite(c.distsigma) && c.distsigma > 0 && Number.isFinite(c.distnorm) && c.distnorm > 0) hasDistance = true;
  }
  // every cell as an interval of pixels of the deepest order (exact integers below 2^53 up to order 17)
  const n = cells.length, start = new Float64Array(n), index = new Uint32Array(n);
  for (let i = 0; i < n; i++) { start[i] = cells[i].pixel * Math.pow(4, maxOrder - cells[i].order); index[i] = i; }
  index.sort((a, b) => start[a] - start[b]);
  let expected = 0;
  for (let k = 0; k < n; k++) {
    const i = index[k];
    if (start[i] < expected) throw Error('The sky map is not valid: two of its cells overlap or are the same cell (rows ' + (index[k - 1] + 1) + ' and ' + (i + 1) + ').');
    if (start[i] > expected) throw Error('The sky map is not valid: its cells do not cover the whole sky (a hole before row ' + (i + 1) + ').');
    expected = start[i] + Math.pow(4, maxOrder - cells[i].order);
  }
  if (expected !== 12 * Math.pow(4, maxOrder)) throw Error('The sky map is not valid: its cells do not cover the whole sky.');
  if (!(Math.abs(posterior.originalSum - 1) <= SUM_TOLERANCE)) throw Error('The sky map is not valid: its probabilities sum to ' + String(+Number(posterior.originalSum).toPrecision(6)) + ' instead of 1.');
  return { maxOrder, minOrder, hasDistance };
}
// The name proposed for the regions of a file: its name without ",N", ".gz" and ".fits", in the characters of a region name.
function baseName(fileName) {
  let s = String(fileName || '').replace(/,\d+$/, '').replace(/\.gz$/i, '').replace(/\.(fits|fit|fts)$/i, '');
  s = s.replace(/[^\p{L}\p{N} _.()-]+/gu, '_').replace(/^[^\p{L}\p{N}]+/u, '').slice(0, 37).trim();
  return s || 'skymap';
}
const cellArrays = posterior => ({ uniq: Float64Array.from(posterior.cells, c => 4 * Math.pow(4, c.order) + c.pixel), values: Float64Array.from(posterior.cells, c => c.p) });
const hasCells = json => !!json && Object.values(json).some(p => p && p.length);
// Cells of a MOC at a HEALPix order, as CoverageMath.sampleMoc counts them, and its limit (scripts/coverage-math.js).
const SAMPLE_LIMIT = 275000;
function sampleCells(json, order) { let n = 0; for (const key of Object.keys(json)) n += json[key].length * Math.pow(4, order - Number(key)); return Math.ceil(n); }

/* ---- a sky map of GraceDB: what the user typed, the address asked, the answer -------------------------------- */
const PROXY = 'https://lowlatency-proxy.giuseppe-greco.workers.dev', GRACEDB_FILES = 'https://gracedb.ligo.org/api/superevents/', GRACEDB_PAGES = 'https://gracedb.ligo.org/superevents/';
const SUPEREVENT = /^[MT]?S\d{6}[a-z]{1,6}$/, GRACEDB_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,159}\.fits(?:\.gz)?(?:,\d{1,9})?$/;
const DEFAULT_FILE = 'bayestar.multiorder.fits', LINK_TIMEOUT_MS = 90000, LIST_MAX_BYTES = 1024 * 1024, LIST_MAX_FILES = 20000, MAX_LISTED = 200;
const DATE_TIMEOUT_MS = 20000, DATE_MAX_MAPS = 12, FIRST_DATE = Date.UTC(2015, 0, 1), DAY_MS = 86400000;
// The public alerts of a superevent: the kinds in the order the LVK issues them, the last first; the type each JSON declares.
const ALERT_KINDS = ['update', 'initial', 'preliminary', 'earlywarning'], ALERT_TYPE = { update: 'UPDATE', initial: 'INITIAL', preliminary: 'PRELIMINARY', earlywarning: 'EARLYWARNING', retraction: 'RETRACTION' };
const ALERT_FILE = /^([MT]?S\d{6}[a-z]{1,6})-(update|initial|preliminary|earlywarning|retraction)\.json(?:,(\d{1,9}))?$/, ALERT_MAX_BYTES = 64 * 1024 * 1024, ALERT_MAX_TRIED = 6;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/, BASE64 = /^[A-Za-z0-9+/]*={0,2}$/, HEX64 = /^[0-9a-f]{64}$/;
const MULTIORDER = /\.multiorder\.fits(\.gz)?$/;
// A superevent ("S230518h"), a superevent and a file name ("S230518h Bilby.multiorder.fits,0"), or a link of
// gracedb.ligo.org to a superevent or to one of its files -> {superevent, file, url, name, named}; `named` says whether
// a file was written (when it is not, `file` is the usual name). Anything else is refused: the proxy relays only these
// addresses, and the grammar here is the same as its own.
function graceDbTarget(text) {
  const typed = String(text == null ? '' : text).trim();
  if (!typed) throw Error('Write a superevent, for example S230518h, or paste the link of one of its sky maps.');
  if (typed.length > 300) throw Error('This is too long to be the link of a sky map.');
  let superevent, file = '';
  if (/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(typed) || /^gracedb\./i.test(typed)) {
    const link = /^(?:https?:\/\/)?gracedb\.ligo\.org\/(?:(?:api|apiweb)\/)?superevents\/([^/?#\s]+)(?:\/files\/([^/?#\s]*))?(?:\/[^?#\s]*)?(?:[?#]\S*)?$/i.exec(typed);
    if (!link) throw Error('Only the sky maps of a public superevent of gracedb.ligo.org are read: paste the link of the map, or write the superevent.');
    superevent = link[1]; file = link[2] || '';
    try { file = decodeURIComponent(file); } catch (error) { throw Error('The file name in this link cannot be read.'); }
  } else {
    const parts = typed.split(/[\s/]+/).filter(Boolean);
    if (parts.length > 2) throw Error('Write the superevent and, if it is not ' + DEFAULT_FILE + ', the name of the file: for example S230518h Bilby.multiorder.fits');
    superevent = parts[0]; file = parts[1] || '';
  }
  const id = /^([mt]?s)(\d{6})([a-z]{1,6})$/i.exec(superevent);
  if (!id) throw Error('“' + clean(superevent, 40) + '” is not a superevent: the form is S, six digits and letters, for example S230518h.');
  superevent = id[1].toUpperCase() + id[2] + id[3].toLowerCase();
  const named = !!file;
  if (!file) file = DEFAULT_FILE;
  if (!SUPEREVENT.test(superevent) || !GRACEDB_FILE.test(file)) throw Error('“' + clean(file, 60) + '” is not the name of a sky map file: it must end in .fits or .fits.gz, with an optional version such as ,1.');
  return { superevent, file, url: GRACEDB_FILES + superevent + '/files/' + file, name: superevent + '_' + file, named };
}
const proxyUrl = target => PROXY + '?url=' + encodeURIComponent(target.url);
// The list of the files of a superevent as the proxy relays it, and the page of GraceDB that shows it to a person.
function graceDbListUrl(superevent) { if (!SUPEREVENT.test(superevent)) throw Error('Not a superevent.'); return GRACEDB_FILES + superevent + '/files/'; }
function graceDbPage(superevent) { if (!SUPEREVENT.test(superevent)) throw Error('Not a superevent.'); return GRACEDB_PAGES + superevent + '/files/'; }
// The multi-order sky maps in the list of files of a superevent. GraceDB answers with an object whose property names are
// the file names (a name alone is the newest version, name,N is version N); the values are not read. Every name is
// checked against the grammar of a file; the others are left out. One entry for each version of each map, the maps in
// alphabetical order, the newest version first: {file, map, version, latest, label}.
function graceDbMaps(list) {
  if (!list || typeof list !== 'object' || Array.isArray(list)) throw Error('GraceDB did not answer with a list of files.');
  const names = Object.keys(list);
  if (names.length > LIST_MAX_FILES) throw Error('GraceDB answered with a list of more than ' + LIST_MAX_FILES.toLocaleString('en-US') + ' files: it is not read.');
  const maps = new Map();
  for (const name of names) {
    if (!GRACEDB_FILE.test(name)) continue;
    const cut = /^(.*?)(?:,(\d{1,9}))?$/.exec(name), map = cut[1];
    if (!MULTIORDER.test(map)) continue;
    if (!maps.has(map)) maps.set(map, new Set());
    if (cut[2] !== undefined) maps.get(map).add(Number(cut[2]));
  }
  const order = (a, b) => { const x = a.toLowerCase(), y = b.toLowerCase(); return x < y ? -1 : x > y ? 1 : a < b ? -1 : a > b ? 1 : 0; }, out = [];
  for (const map of [...maps.keys()].sort(order)) {
    const versions = [...maps.get(map)].sort((a, b) => b - a), title = mapTitle(map);
    if (!versions.length) out.push({ file: map, map, version: null, latest: true, label: title + ' · latest' });
    versions.forEach((version, i) => out.push({ file: map + ',' + version, map, version, latest: i === 0, label: title + ' · v' + version + (i === 0 ? ' (latest)' : '') }));
  }
  return out.slice(0, MAX_LISTED);
}
const mapTitle = map => map.replace(MULTIORDER, '') + (/\.gz$/.test(map) ? ' (gz)' : '');
const two = n => String(n).padStart(2, '0');
const dateText = time => { const d = new Date(time); return d.getUTCFullYear() + '-' + two(d.getUTCMonth() + 1) + '-' + two(d.getUTCDate()) + ' ' + two(d.getUTCHours()) + ':' + two(d.getUTCMinutes()); };   // UTC
// The entries of graceDbMaps() put in order of arrival at GraceDB. `dates` is a Map: name of a map -> the time (ms) its
// newest version arrived, or null. The maps with a date come first, the last arrived first; then the others, in the
// order they had. Each entry gains `time` (of the newest version of its map, else null) and `newest`; the label of a
// dated entry says its date (UTC), kept short: the closed menu shows about 35 characters. One map is marked `newest`, the last arrived, only when the date of every map is known:
// with a date missing nothing is said to be the newest.
function arrangeMaps(maps, dates) {
  const names = [...new Set(maps.map(m => m.map))], time = map => { const t = dates instanceof Map ? dates.get(map) : null; return Number.isFinite(t) ? t : null; };
  const dated = names.filter(n => time(n) !== null).sort((a, b) => time(b) - time(a)), complete = names.length > 0 && dated.length === names.length;
  const out = [];
  for (const name of [...dated, ...names.filter(n => time(n) === null)]) for (const m of maps.filter(x => x.map === name)) {
    const t = m.latest ? time(name) : null, newest = complete && m.latest && name === dated[0];
    const label = t === null ? m.label : mapTitle(name) + (m.version === null ? '' : ' · v' + m.version) + ' · ' + dateText(t) + (newest ? ' · newest' : '');
    out.push({ ...m, time: t, newest, label });
  }
  return out;
}
// The public alerts in the list of files of a superevent: <superevent>-<kind>.json,<version>. `alerts` holds every
// version of the four kinds that describe the event, the newest first (by kind, then by version); `retraction` is the
// newest file of a retraction, or null. A name of another superevent, of another kind or with anything else in it is
// left out. Each entry: {file, kind, version}.
function graceDbAlerts(list, superevent) {
  const out = { alerts: [], retraction: null };
  if (!list || typeof list !== 'object' || Array.isArray(list) || !SUPEREVENT.test(String(superevent))) return out;
  const found = new Map();
  for (const name of Object.keys(list)) {
    const m = ALERT_FILE.exec(name);
    if (!m || m[1] !== superevent) continue;
    if (!found.has(m[2])) found.set(m[2], new Set());
    found.get(m[2]).add(m[3] === undefined ? null : Number(m[3]));
  }
  const files = kind => {
    if (!found.has(kind)) return [];
    const versions = [...found.get(kind)].filter(v => v !== null).sort((a, b) => b - a);
    return versions.length ? versions.map(version => ({ file: superevent + '-' + kind + '.json,' + version, kind, version })) : [{ file: superevent + '-' + kind + '.json', kind, version: null }];
  };
  out.alerts = ALERT_KINDS.flatMap(files); out.retraction = files('retraction')[0] || null;
  return out;
}
// The address of an alert file, checked: only a public alert of that superevent.
function graceDbAlertTarget(superevent, file) {
  const m = ALERT_FILE.exec(String(file));
  if (!SUPEREVENT.test(String(superevent)) || !m || m[1] !== superevent) throw Error('Not a public alert of this superevent.');
  return { superevent, file, url: GRACEDB_FILES + superevent + '/files/' + file, name: file, named: true, alert: true };
}
// A public alert as GraceDB keeps it (the JSON message of the LVK), read for what is used here. Nothing is trusted: the
// superevent must be the one asked, the type one of the five, and the type the one the name of the file says; the sky
// map (base64 in the message) is kept only as text of that alphabet. -> {type, timeCreated, event, skymap} or null.
function readGraceDbAlert(json, superevent, kind) {
  if (!json || typeof json !== 'object' || Array.isArray(json) || json.superevent_id !== superevent) return null;
  const type = json.alert_type;
  if (typeof type !== 'string' || !Object.values(ALERT_TYPE).includes(type) || (kind !== undefined && ALERT_TYPE[kind] !== type)) return null;
  const event = json.event && typeof json.event === 'object' && !Array.isArray(json.event) ? json.event : null;
  const skymap = event && typeof event.skymap === 'string' && event.skymap.length >= 4 && event.skymap.length <= ALERT_MAX_BYTES * 1.4 && event.skymap.length % 4 === 0 && BASE64.test(event.skymap) ? event.skymap : null;
  return { type, timeCreated: typeof json.time_created === 'string' && ISO_UTC.test(json.time_created) ? json.time_created : null, event, skymap };
}
// What scripts/superevent-summary.js shows, in the form of the summary bundled with the example
// (data/MS261006h_alert_summary.json): only the known fields are copied, each as the kind of value it must be; that
// module checks every probability again. `sha256` is the fingerprint of the sky map inside the alert.
function alertSummary(alert, superevent, sha256, bytes) {
  if (!alert || !alert.event || !HEX64.test(String(sha256))) return null;
  const e = alert.event, text = v => (typeof v === 'string' && v.length <= 40 ? v : undefined), number = v => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  const numbers = (o, keys) => { const out = {}; if (o && typeof o === 'object' && !Array.isArray(o)) for (const k of keys) if (Object.prototype.hasOwnProperty.call(o, k) && number(o[k]) !== undefined) out[k] = o[k]; return out; };
  return { format: 'GRAWITA event alert summary', version: 1, superevent_id: superevent, alert_type: alert.type, time_created: alert.timeCreated || undefined,
    event: { time: typeof e.time === 'string' && ISO_UTC.test(e.time) ? e.time : undefined, far: number(e.far), significant: typeof e.significant === 'boolean' ? e.significant : undefined,
      instruments: Array.isArray(e.instruments) && e.instruments.length <= 8 && e.instruments.every(x => typeof x === 'string' && /^[A-Z]\d$/.test(x)) ? e.instruments.slice() : undefined,
      group: text(e.group), pipeline: text(e.pipeline), search: text(e.search) },
    classification: numbers(e.classification, ['BNS', 'NSBH', 'BBH', 'Terrestrial']), properties: numbers(e.properties, ['HasNS', 'HasRemnant', 'HasMassGap']),
    skymap: { sha256, bytes: Number.isFinite(bytes) ? bytes : undefined } };
}
// The entry loaded when only the superevent was written: the last map arrived at GraceDB; when that is not known, the
// newest version of the usual map, or the first of the list.
const usualMap = maps => maps.find(m => m.newest) || maps.find(m => m.map === DEFAULT_FILE && m.latest) || maps[0] || null;
function linkFailure(status, target) {
  if (status === 404) return 'GraceDB has no file ' + target.file + ' for ' + target.superevent + ', or the superevent is not public. Check the two names on the page of the superevent.';
  if (status === 401 || status === 403) return 'GraceDB or the proxy refused ' + target.file + ' of ' + target.superevent + ' (HTTP ' + status + '): only the maps of public superevents can be read.';
  if (status === 429) return 'Too many requests to the proxy: wait a minute and try again.';
  if (status === 413) return 'This sky map is too large for the proxy.';
  return 'GraceDB or the proxy is not answering now (HTTP ' + status + '): try again later, or download the map and use “Choose file…”.';
}
function listFailure(status, superevent) {
  if (status === 404) return 'GraceDB has no superevent ' + superevent + ', or it is not public.';
  if (status === 401 || status === 403) return 'GraceDB or the proxy refused the list of the files of ' + superevent + ' (HTTP ' + status + '): only public superevents can be read.';
  if (status === 429) return 'Too many requests to the proxy: wait a minute and try again.';
  return 'GraceDB or the proxy is not answering now (HTTP ' + status + '): try again later.';
}
// The multi-order sky maps of a superevent (graceDbMaps), from the list of its files asked through the proxy. A failure
// carries `status` when GraceDB or the proxy answered with an error, `code` 'proxy-unreachable' when nothing came back.
async function fetchGraceDbList(superevent, options) { return (await fetchGraceDbFiles(superevent, options)).maps; }
// The same list read for both things it holds: {maps, alerts, retraction} (graceDbMaps, graceDbAlerts).
async function fetchGraceDbFiles(superevent, { fetchImpl, origin = '', maxBytes = LIST_MAX_BYTES } = {}) {
  const bytes = await fetchGraceDb({ superevent, file: 'the list of the files', url: graceDbListUrl(superevent), list: true }, { fetchImpl, origin, maxBytes });
  let list;
  try { list = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch (error) { throw Object.assign(Error('GraceDB did not answer with a list of files for ' + superevent + '.'), { code: 'list-unreadable' }); }
  return { maps: graceDbMaps(list), ...graceDbAlerts(list, superevent) };
}
async function sha256Of(bytes) {
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  if (!subtle || typeof subtle.digest !== 'function') return null;
  try { return Array.from(new Uint8Array(await subtle.digest('SHA-256', bytes)), x => x.toString(16).padStart(2, '0')).join(''); } catch (error) { return null; }
}
// One public alert, asked through the proxy and read (readGraceDbAlert): {file, kind, type, timeCreated, sha256, bytes,
// summary}. `sha256` and `bytes` are of the sky map inside the alert (null when it has none or the fingerprint cannot
// be computed here); `summary` is null for a retraction and for an alert without a readable sky map.
async function fetchGraceDbAlert(superevent, entry, { fetchImpl, origin = '', maxBytes = ALERT_MAX_BYTES, digest = sha256Of } = {}) {
  const target = graceDbAlertTarget(superevent, entry.file);
  const body = await fetchGraceDb({ ...target, file: 'the alert ' + entry.file }, { fetchImpl, origin, maxBytes });
  let json;
  try { json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)); } catch (error) { throw Object.assign(Error('GraceDB did not answer with an alert for ' + entry.file + '.'), { code: 'alert-unreadable' }); }
  const alert = readGraceDbAlert(json, superevent, entry.kind);
  if (!alert) throw Object.assign(Error(entry.file + ' is not a public alert of ' + superevent + '.'), { code: 'alert-unreadable' });
  let sha256 = null, bytes = null;
  if (alert.skymap) {
    let map = null;
    try { const raw = globalThis.atob(alert.skymap); map = new Uint8Array(raw.length); for (let i = 0; i < raw.length; i++) map[i] = raw.charCodeAt(i); } catch (error) { map = null; }
    if (map) { bytes = map.length; sha256 = await digest(map); }
  }
  return { file: entry.file, kind: entry.kind, type: alert.type, timeCreated: alert.timeCreated, sha256, bytes, summary: alertSummary(alert, superevent, sha256, bytes) };
}
// The public alert that distributed a sky map: the alerts of the superevent are asked one at a time, the newest first,
// until the sky map inside one has the fingerprint `mapSha` (at most ALERT_MAX_TRIED alerts). -> {superevent, mapSha,
// retraction, matched, latest, tried, failed}: `matched` is that alert, `latest` the newest alert read (the one shown
// when none matches); with a retraction nothing else is asked. null when `cancelled()` says the map is no longer loaded.
async function findAlert(superevent, mapSha, files, { fetchImpl, origin = '', digest, cancelled } = {}) {
  const out = { superevent, mapSha: HEX64.test(String(mapSha)) ? mapSha : null, retraction: null, matched: null, latest: null, tried: 0, failed: 0 };
  const gone = () => typeof cancelled === 'function' && cancelled();
  if (files && files.retraction) {
    out.retraction = { file: files.retraction.file, timeCreated: null };      // the file is there: the superevent was retracted, whatever can be read of it
    try { const r = await fetchGraceDbAlert(superevent, files.retraction, { fetchImpl, origin, digest }); if (r.type === 'RETRACTION') out.retraction.timeCreated = r.timeCreated; } catch (error) { out.failed++; }
    return gone() ? null : out;
  }
  for (const entry of ((files && files.alerts) || []).slice(0, ALERT_MAX_TRIED)) {
    if (gone()) return null;
    let alert;
    try { alert = await fetchGraceDbAlert(superevent, entry, { fetchImpl, origin, digest }); }
    catch (error) { out.failed++; if (error && (error.code === 'proxy-unreachable' || error.status === 429)) break; continue; }
    out.tried++;
    if (!alert.summary) continue;
    if (!out.latest) out.latest = alert;
    if (out.mapSha && alert.sha256 === out.mapSha) { out.matched = alert; break; }
  }
  return gone() ? null : out;
}
// When a file arrived at GraceDB: the Last-Modified header of its answer, asked with the first byte of the file only
// (GraceDB does not answer HEAD). The time in ms, or null when the answer does not say it or does not come: a date that
// cannot be read is never an error, the map is listed without it.
async function fetchGraceDbDate(target, { fetchImpl, now = Date.now() } = {}) {
  const doFetch = fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!doFetch) return null;
  const controller = typeof AbortController === 'function' ? new AbortController() : null, timer = setTimeout(() => controller && controller.abort(), DATE_TIMEOUT_MS);
  try {
    const response = await doFetch(proxyUrl(target), { method: 'GET', mode: 'cors', credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', headers: { Range: 'bytes=0-0' }, signal: controller ? controller.signal : undefined });
    // a source that ignores the range would send the whole file: it is not read
    try { if (response.body && typeof response.body.cancel === 'function') await response.body.cancel(); } catch (ignored) { /* already closed */ }
    if (response.status !== 206 && response.status !== 200) return null;
    const time = Date.parse((response.headers && response.headers.get('Last-Modified')) || '');
    return Number.isFinite(time) && time >= FIRST_DATE && time <= now + DAY_MS ? time : null;
  } catch (error) { return null; }
  finally { clearTimeout(timer); }
}
// The maps of a superevent in order of arrival (arrangeMaps): the newest version of each map is asked its date, all at
// once; with one map only there is nothing to ask. At most DATE_MAX_MAPS maps are asked.
async function datedMaps(superevent, maps, { fetchImpl, now } = {}) {
  const heads = maps.filter(m => m.latest);
  if (heads.length < 2) return arrangeMaps(maps, new Map());
  const asked = heads.slice(0, DATE_MAX_MAPS), times = await Promise.all(asked.map(m => fetchGraceDbDate(graceDbTarget(superevent + ' ' + m.file), { fetchImpl, now })));
  return arrangeMaps(maps, new Map(asked.map((m, i) => [m.map, times[i]])));
}
// The bytes of a GraceDB sky map (or of the list of files of a superevent), through the proxy. Bounded in size and in
// time; no credentials, no Referer, no cache.
async function fetchGraceDb(target, { fetchImpl, maxBytes = 96 * 1024 * 1024, origin = '' } = {}) {
  const doFetch = fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!doFetch) throw Error('This browser cannot make the request (fetch is not available).');
  const controller = typeof AbortController === 'function' ? new AbortController() : null, timer = setTimeout(() => controller && controller.abort(), LINK_TIMEOUT_MS);
  try {
    let response;
    try { response = await doFetch(proxyUrl(target), { method: 'GET', mode: 'cors', credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', signal: controller ? controller.signal : undefined }); }
    catch (error) {
      if (controller && controller.signal.aborted) throw Error('GraceDB did not answer in ' + LINK_TIMEOUT_MS / 1000 + ' seconds: try again later.');
      throw Object.assign(Error('The proxy did not answer this page. Either there is no connection, or the proxy does not serve the address this page is opened from' + (origin ? ' (' + origin + ')' : '') +
        ': it answers only the sites its maintainer listed. Download the map from GraceDB and use “Choose file…”.'), { code: 'proxy-unreachable' });
    }
    if (!response.ok) throw Object.assign(Error(target.list ? listFailure(response.status, target.superevent) : linkFailure(response.status, target)), { status: response.status });
    const tooLarge = () => Error((target.list ? 'The list of files' : 'This sky map') + ' is larger than ' + Math.round(maxBytes / 1048576) + ' MiB: it is not read.');
    if (Number(response.headers && response.headers.get('Content-Length')) > maxBytes) throw tooLarge();
    if (!response.body || typeof response.body.getReader !== 'function') { const all = new Uint8Array(await response.arrayBuffer()); if (all.length > maxBytes) throw tooLarge(); return all; }
    const reader = response.body.getReader(), parts = [];
    let total = 0;
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        total += next.value.byteLength;
        if (total > maxBytes) throw tooLarge();
        parts.push(next.value);
      }
    } catch (error) {
      try { await reader.cancel(); } catch (ignored) { /* already closed */ }
      if (controller && controller.signal.aborted) throw Error('GraceDB did not finish answering in ' + LINK_TIMEOUT_MS / 1000 + ' seconds: try again later.');
      throw error;
    }
    const bytes = new Uint8Array(total);
    let at = 0;
    for (const part of parts) { bytes.set(part, at); at += part.byteLength; }
    if (!total) throw Error(target.list ? 'GraceDB answered with an empty list.' : 'GraceDB answered with an empty file.');
    return bytes;
  } finally { clearTimeout(timer); }
}

const api = { scanHeader, refuseByHeader, validateCells, baseName, sampleCells, SAMPLE_LIMIT, MAX_CELLS, MAX_ORDER, graceDbTarget, proxyUrl, fetchGraceDb, linkFailure, PROXY, DEFAULT_FILE,
  graceDbListUrl, graceDbPage, graceDbMaps, arrangeMaps, usualMap, fetchGraceDbList, fetchGraceDbDate, datedMaps, listFailure, LIST_MAX_BYTES, MAX_LISTED, DATE_MAX_MAPS,
  graceDbAlerts, graceDbAlertTarget, readGraceDbAlert, alertSummary, fetchGraceDbFiles, fetchGraceDbAlert, findAlert, ALERT_MAX_BYTES, ALERT_MAX_TRIED };
const global = typeof window !== 'undefined' ? window : globalThis;

/* ------------------------------------------------------------------------------------------------- page --------- */
const doc = global.document, rootEl = doc && doc.getElementById('skymap-box');
if (!rootEl) { global.GrawitaSkymapBox = Object.freeze(api); return; }
const $ = id => doc.getElementById(id);
const M = global.CoverageMath, R = global.GrawitaMocRegistry, lab = () => global.CoverageLab;
const state = { working: false, busy: false, service: null, map: null, pendingHeader: null, token: 0, linkMaps: null, linkFiles: null, alertSeq: 0 };   // linkMaps: {superevent, maps} of the menu; linkFiles: {superevent, alerts, retraction} of the last list read
const regions = new Map();   // identifier of a registry entry -> {level, token, zones}
const sampButtons = Array.from(doc.querySelectorAll('[data-samp-gw]'));   // beside the three GW layers, outside this box

function feedback(text, type) { const el = $('sm-feedback'); el.textContent = text; if (type) el.dataset.type = type; else delete el.dataset.type; }
// A link added after the message, for the one case in which the user can go on by hand: the address is the one
// graceDbTarget() built (https://gracedb.ligo.org/api/superevents/<id>/files/<name>), opened in a new tab without
// opener and without Referer, only when the user presses it. Built with the DOM: no markup is written.
function feedbackLink(text, href) {
  const a = doc.createElement('a');
  a.className = 'sm-download'; a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.referrerPolicy = 'no-referrer'; a.textContent = text;
  $('sm-feedback').append(' ', a);
}
const area = v => v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' deg²';
function service() {
  const G = global.GrawitaGeometryService;
  if (!G) return Promise.reject(Error('The geometry engine is not available: scripts/geometry-service.js is not loaded.'));
  if (!state.service) state.service = G.create().catch(error => { state.service = null; throw error; });
  return state.service;
}
async function sha256Hex(bytes) {
  const subtle = global.crypto && global.crypto.subtle;
  if (!subtle || typeof subtle.digest !== 'function') return null;   // not available in this context: no fingerprint is shown
  try { return Array.from(new Uint8Array(await subtle.digest('SHA-256', bytes)), x => x.toString(16).padStart(2, '0')).join(''); } catch (error) { return null; }
}
function controls() {
  const locked = state.working || state.busy, loaded = !!state.map;
  $('sm-choose').disabled = locked; $('sm-link').disabled = locked; $('sm-link-load').disabled = locked; $('sm-link-map').disabled = locked;
  $('sm-levels').hidden = !loaded;
  $('sm-create').disabled = locked || !loaded || !R || R.list().length >= R.MAX_ENTRIES;
  $('sm-level').disabled = locked;
  const mocs = lab() && lab().state && lab().state.mocs;
  for (const b of sampButtons) b.disabled = locked || !loaded || !global.GrawitaSamp || !mocs || !hasCells(mocs[b.dataset.sampGw]);
  customControls();
  if (state.working) $('sm-drop').setAttribute('aria-busy', 'true'); else $('sm-drop').removeAttribute('aria-busy');
}

/* ---- what is shown about the loaded map ---- */
function showInfo() {
  const box = $('sm-info'), map = state.map;
  if (!map) { box.hidden = true; box.replaceChildren(); return; }
  const rows = [], add = (name, value) => { if (value) rows.push([name, value]); }, h = map.header || {}, p = map.posterior;
  add('File', String(map.fileName).slice(0, 80));
  add('Source', map.source || '');
  add('Event', map.event ? map.event + (h.object && h.object !== map.event ? ' (' + h.object + ')' : '') : h.object || (map.example ? 'MS261006h (Mock Data Challenge: simulated)' : ''));
  add('Created by', [h.creator, h.origin].filter(Boolean).join(' · '));
  add('Detectors', h.instruments);
  add('Event time', h.dateObs ? h.dateObs + ' UTC' : '');
  add('Cells', p.tableRows.toLocaleString('en-US') + (map.orders ? ' · HEALPix orders ' + map.orders.minOrder + '–' + map.orders.maxOrder : ''));
  add('Distance', Number.isFinite(p.distmean) && Number.isFinite(p.diststd) ? p.distmean.toFixed(1) + ' ± ' + p.diststd.toFixed(1) + ' Mpc (whole sky)' : (map.orders && !map.orders.hasDistance ? 'no distance columns: sky position only' : ''));
  add('SHA-256', map.sha256 ? map.sha256.slice(0, 16) + '…' : '');
  add('GW regions', map.regions === 'unchanged' ? 'not rebuilt from this map' : '');
  const nodes = [];
  for (const [name, value] of rows) { const dt = doc.createElement('dt'), dd = doc.createElement('dd'); dt.textContent = name; dd.textContent = value; if (name === 'SHA-256') dd.title = map.sha256; nodes.push(dt, dd); }
  box.replaceChildren(...nodes); box.hidden = false;
}
function finalName() { return ($('sm-base').value.trim().replace(/\s+/g, ' ') || '') + '_' + String(Math.trunc(Number($('sm-level').value))); }
function showFinal() {
  const level = Number($('sm-level').value), ok = Number.isInteger(level) && level >= 1 && level <= 99;
  $('sm-level-value').textContent = ok ? level + '%' : '—';
  $('sm-final').textContent = ok ? 'Region name: ' + finalName() : 'Credible level: a whole number from 1 to 99.';
}

/* ---- the levels in the two selectors ---- */
const SELECTS = ['gw-level', 'cv-cr-level'];
function addLevelOption(id, level) {
  if (LEVELS_FIXED[level]) return;
  for (const sid of SELECTS) {
    const select = $(sid);
    if (!select || Array.from(select.options).some(o => o.dataset.customLevel === id)) continue;
    const option = doc.createElement('option'), value = String(level / 100);
    option.value = value; option.textContent = level + '%'; option.dataset.customLevel = id;
    const after = Array.from(select.options).find(o => Number(o.value) > level / 100);
    select.insertBefore(option, after || null);
  }
}
function removeLevelOption(id) {
  for (const sid of SELECTS) {
    const select = $(sid), option = select && Array.from(select.options).find(o => o.dataset.customLevel === id);
    if (!option) continue;
    const chosen = select.value === option.value;
    option.remove();
    if (chosen) { select.value = '0.9'; select.dispatchEvent(new Event('change', { bubbles: true })); }
  }
}

/* ---- the regions of the loaded map ---- */
function firstFreeColor() { const used = new Set(R.list().map(e => (e.color || '').toLowerCase())); return COLORS.find(c => !used.has(c)) || COLORS[R.list().length % COLORS.length]; }
// Removes the regions made from a previous map, with what was made from them. Returns the message of a refusal, or null.
function removeStaleRegions() {
  let refused = null;
  for (const [id, meta] of Array.from(regions)) {
    if (meta.token === state.token || !R.get(id)) { if (!R.get(id)) regions.delete(id); continue; }
    try { for (const d of R.dependents(id).slice().reverse()) R.remove(d.id); R.remove(id); }
    catch (error) { refused = message(error); }
  }
  return refused;
}
async function createRegion() {
  if (state.working || !state.map) return;
  if (!state.map.orders) { feedback('The loaded sky map does not cover the whole sky exactly once: regions are not built from it. Load it with “Choose file…” to see why.', 'error'); return; }
  const level = Number($('sm-level').value);
  if (!Number.isInteger(level) || level < 1 || level > 99) { feedback('Credible level: a whole number from 1 to 99.', 'error'); return; }
  const name = finalName(), id = 'cr' + level, existing = R.get(id);
  if (existing) { feedback('The ' + level + '% region of this map already exists: ' + existing.name + '.', 'error'); return; }
  if (!NAME.test(name)) { feedback(R.NAME_RULE, 'error'); return; }
  const same = R.list().find(e => e.name.toLowerCase().replace(/\s+/g, ' ') === name.toLowerCase());
  if (same) { feedback('A region named “' + same.name + '” already exists: change the name.', 'error'); return; }
  if (R.list().length >= R.MAX_ENTRIES) { feedback('At most ' + R.MAX_ENTRIES + ' regions: remove one first.', 'error'); return; }
  const map = state.map, token = state.token;
  state.working = true; controls(); feedback('Building the ' + level + '% credible region…');
  try {
    const geo = await service(), made = await geo.credible({ ...cellArrays(map.posterior), depth: map.orders.maxOrder }, { levels: [level / 100], definition: 'strict-split' });
    const json = made.regions[0].json;
    if (!hasCells(json)) throw Error('The ' + level + '% region of this map is empty: its most probable cell alone holds more than ' + level + '% and cannot be split further.');
    let zones = null;
    try { zones = (await geo.components(json, { connectivity: 'vertex', limit: 1000 })).count; } catch (error) { zones = null; }
    if (token !== state.token) throw Error('The sky map changed meanwhile: nothing was created.');
    regions.set(id, { level, token, zones });   // before add(): the list is drawn by the registry event
    let entry;
    try { entry = R.add({ id, name, kind: 'external', json, depth: map.orders.maxOrder, color: firstFreeColor() }); }
    catch (error) { regions.delete(id); throw error; }
    addLevelOption(id, level);
    feedback(entry.name + ' created: ' + area(M.areaDeg2(json)) + (zones ? ' · ' + zones + ' zone' + (zones > 1 ? 's' : '') : '') + ' · probability ' + (M.mocProbability(map.posterior, json) * 100).toFixed(3) +
      ' %. It is listed under the GW MOCs' + (LEVELS_FIXED[level] ? '.' : '; ' + level + '% is now a choice of “GW credible region”.'));
  } catch (error) { feedback(message(error), 'error'); }
  finally { state.working = false; controls(); }
}
// Used by the list of "Draw MOC regions" (scripts/moc-regions.js) to say what an entry made here is.
// Also tells scripts/moc-regions.js that the entry is listed here and not in its own list.
function summary(id) { const meta = regions.get(id); return meta ? 'Credible region ' + meta.level + '%' + (meta.zones ? ' · ' + meta.zones + ' zone' + (meta.zones > 1 ? 's' : '') : '') : null; }

/* ---- loading ---- */
async function loadFile(file, { source = '', event = '' } = {}) {
  if (state.working || !file) return;
  if (state.busy || (lab() && lab().state.busy)) { feedback('Coverage is working: wait for it to finish, then load the map.', 'error'); return; }
  if (!lab() || typeof lab().installSkymap !== 'function' || !M || !global.GrawitaSafeFile) { feedback('The Coverage panel is not available: the sky map cannot be loaded.', 'error'); return; }
  state.working = true; controls();
  const fileName = String(file.name || 'sky map').slice(0, 120);
  try {
    feedback('Reading ' + fileName + ' in this page…');
    const buffer = await global.GrawitaSafeFile.read(file, { maxInputBytes: global.GrawitaSafeFile.LIMITS.skymap, maxOutputBytes: global.GrawitaSafeFile.LIMITS.skymap });
    const bytes = new Uint8Array(buffer), header = scanHeader(bytes), refusal = refuseByHeader(header);
    if (refusal) throw Error(refusal);
    feedback('Decoding ' + header.rows.toLocaleString('en-US') + ' cells…'); await new Promise(resolve => setTimeout(resolve, 0));
    const posterior = M.decodePosterior(buffer), orders = validateCells(posterior), sha256 = await sha256Hex(bytes);
    let mocs;
    if (lab().sameAsExample && lab().sameAsExample(posterior) && global.TEST_MOC_DATA) mocs = { gw90: global.TEST_MOC_DATA.gw90, gw50: global.TEST_MOC_DATA.gw50, gw10: global.TEST_MOC_DATA.gw10 };
    else {
      feedback('Building the 90/50/10% credible regions…');
      const geo = await service(), made = await geo.credible({ ...cellArrays(posterior), depth: orders.maxOrder }, { levels: [0.9, 0.5, 0.1], definition: 'strict-split' });
      const moc = k => hasCells(made.regions[k].json) ? made.regions[k].json : { 0: [] };
      mocs = { gw90: moc(0), gw50: moc(1), gw10: moc(2) };
      if (!hasCells(mocs.gw90)) throw Error('The 90% credible region of this map is empty: the map cannot be used.');
    }
    // The Coverage engine samples the 90 % region at the "Area sample order" (at most SAMPLE_LIMIT cells: about
    // 3,600 deg² at order 9 and 14,400 deg² at order 8); a wider region cannot be used, and is refused before anything changes.
    const orderInput = $('cv-order'), areaOrder = Number(orderInput && orderInput.value) || 9, wide = sampleCells(mocs.gw90, areaOrder) > SAMPLE_LIMIT;
    if (wide) {
      const a90 = area(M.areaDeg2(mocs.gw90)), fits8 = areaOrder > 8 && sampleCells(mocs.gw90, 8) <= SAMPLE_LIMIT, locked = !!(orderInput && orderInput.disabled);
      throw Error('The 90% region of this map covers ' + a90 + ': too wide for Coverage at area sample order ' + areaOrder + ' (at most ' + area(SAMPLE_LIMIT * 41252.96124941927 / (12 * Math.pow(4, areaOrder))) + '). ' +
        (fits8 ? (locked ? 'Reload the page, set “Area sample order” to 8 before any calculation, and load the map again.' : 'Set “Area sample order” to 8 (Manual pointing) and load the map again.') : 'This map cannot be used here.'));
    }
    if (lab().state.busy) throw Error('Coverage is working: wait for it to finish, then load the map.');
    state.token++;                                   // the regions of the previous map are now stale
    const refused = removeStaleRegions();
    if (refused) throw Error('The regions of the previous map could not be removed (' + refused + '): nothing was loaded.');
    state.pendingHeader = { posterior, header, orders, source, event };
    // a map asked to GraceDB is known by its superevent; a file by the OBJECT of its header (often the event "G…" behind it)
    const done = await lab().installSkymap({ posterior, fileName, base: baseName(fileName), sha256, object: event || header.object || null, mocs, bytes: buffer });
    if (!done) throw Error('Coverage is working: the sky map was not loaded.');
    const empty = ['gw50', 'gw10'].filter(k => !hasCells(mocs[k])).map(k => k.slice(2) + '%');
    feedback(fileName + ' loaded: ' + posterior.tableRows.toLocaleString('en-US') + ' cells, 90% region ' + area(M.areaDeg2(mocs.gw90)) + '.' + (empty.length ? ' Empty at the resolution of this map: ' + empty.join(', ') + '.' : ''));
  } catch (error) { state.pendingHeader = null; feedback(message(error), 'error'); }
  finally { state.working = false; controls(); $('sm-file').value = ''; }
}
// The whole text of the entry chosen, as the tip of the menu: closed, the menu may cut it.
function mapsTip() { const select = $('sm-link-map'), option = select.selectedOptions && select.selectedOptions[0]; select.title = option ? option.textContent : ''; }
// The menu of the sky maps of a superevent: filled from the list GraceDB gave, emptied when the field names something else.
function showMaps(superevent, maps, chosen) {
  const box = $('sm-link-maps'), select = $('sm-link-map');
  select.replaceChildren();
  if (!superevent || !maps || maps.length < 2) { state.linkMaps = null; box.hidden = true; select.title = ''; return; }
  for (const m of maps) { const option = doc.createElement('option'); option.value = m.file; option.textContent = m.label; select.append(option); }
  select.value = chosen ? chosen.file : maps[0].file; mapsTip();
  $('sm-link-maps-title').textContent = maps.length + ' sky maps of ' + superevent + (maps.some(m => m.newest) ? ', the last arrived first (UTC)' : '') + ': choose one, then “Load from GraceDB”';
  state.linkMaps = { superevent, maps }; box.hidden = false;
}
// The field no longer names the superevent of the menu alone (another superevent, a file written, anything else): the menu goes.
function mapsFollowField() {
  if (!state.linkMaps) return;
  let target = null;
  try { target = graceDbTarget($('sm-link').value); } catch (error) { /* not a superevent yet */ }
  if (!target || target.named || target.superevent !== state.linkMaps.superevent) showMaps(null);
}
// A map of GraceDB: the address is checked here, the bytes come through the proxy, then loadFile() as for a file.
// Only the superevent written: its maps are asked first, with the date each arrived, and listed in the menu; the last
// arrived is loaded. With the menu already there for this superevent, the map chosen in it is loaded.
async function loadLink() {
  if (state.working) return;
  if (state.busy || (lab() && lab().state.busy)) { feedback('Coverage is working: wait for it to finish, then load the map.', 'error'); return; }
  let target;
  try { target = graceDbTarget($('sm-link').value); } catch (error) { feedback(message(error), 'error'); return; }
  const origin = global.location && /^https?:$/.test(global.location.protocol) ? global.location.origin : 'a file on this computer';
  const pinned = file => graceDbTarget(target.superevent + ' ' + file);
  state.working = true; controls();
  let file = null, listed = false;
  try {
    if (!target.named) {
      const menu = state.linkMaps && state.linkMaps.superevent === target.superevent ? state.linkMaps : null;
      if (menu) {
        const chosen = menu.maps.find(m => m.file === $('sm-link-map').value) || usualMap(menu.maps);
        target = pinned(chosen.file); listed = true;
      } else {
        showMaps(null);
        feedback('Asking GraceDB for the sky maps of ' + target.superevent + '…');
        let maps = null;
        try { const files = await fetchGraceDbFiles(target.superevent, { origin }); maps = files.maps; state.linkFiles = { superevent: target.superevent, alerts: files.alerts, retraction: files.retraction }; }
        // no connection, no such superevent, too many requests: said as they are. Any other failure of the list
        // (a proxy that does not relay it, an answer that is not a list): the usual name is asked, as without a list.
        catch (error) { if (error && (error.code === 'proxy-unreachable' || error.status === 404 || error.status === 429)) throw error; }
        if (maps) {
          if (!maps.length) throw Object.assign(Error(target.superevent + ' has no multi-order sky map on GraceDB.'), { code: 'no-maps' });
          if (maps.filter(m => m.latest).length > 1) { feedback('Asking GraceDB which sky map of ' + target.superevent + ' arrived last…'); maps = await datedMaps(target.superevent, maps); }
          const chosen = usualMap(maps);
          showMaps(target.superevent, maps, chosen);
          target = pinned(chosen.file); listed = true;
        }
      }
    }
    feedback('Asking GraceDB for ' + target.file + ' of ' + target.superevent + '…');
    const limit = global.GrawitaSafeFile ? global.GrawitaSafeFile.LIMITS.skymap : undefined;
    const bytes = await fetchGraceDb(target, { maxBytes: limit, origin });
    file = new File([bytes], target.name, { type: 'application/fits' });
  } catch (error) {
    feedback(message(error), 'error');
    // the page cannot read the map, but the browser can download it: one press, then “Choose file…” or a drop
    if (error && error.code === 'proxy-unreachable') feedbackLink('Download ' + target.file + ' of ' + target.superevent + ' from GraceDB ↗', target.url);
    // only the superevent was written: its other maps are on its page of GraceDB
    if (error && (error.code === 'no-maps' || (error.code === 'proxy-unreachable' && !target.named && !listed))) feedbackLink('All the files of ' + target.superevent + ' on GraceDB ↗', graceDbPage(target.superevent));
  }
  finally { state.working = false; controls(); }
  if (file) {
    await loadFile(file, { source: 'GraceDB · ' + target.superevent + ' · ' + target.file, event: target.superevent });
    lookForAlert(target, origin);
  }
}
// After a map of GraceDB is loaded: the public alert that distributed it is looked for and handed to the summary of the
// superevent (scripts/superevent-summary.js). Nothing is shown here; a failure leaves the summary without the alert.
async function lookForAlert(target, origin) {
  const summary = global.GrawitaSupereventSummary, map = state.map;
  if (!summary || typeof summary.setAlert !== 'function' || !map || map.fileName !== target.name || map.event !== target.superevent) return;   // the map was not installed
  const seq = ++state.alertSeq, mine = () => seq === state.alertSeq && state.map === map;
  summary.setAlert({ state: 'pending', superevent: target.superevent });
  let found = null;
  try {
    let files = state.linkFiles && state.linkFiles.superevent === target.superevent ? state.linkFiles : null;
    if (!files) { const read = await fetchGraceDbFiles(target.superevent, { origin }); files = state.linkFiles = { superevent: target.superevent, alerts: read.alerts, retraction: read.retraction }; }
    found = await findAlert(target.superevent, map.sha256, files, { origin, cancelled: () => !mine() });
  } catch (error) { found = null; if (!mine()) return; summary.setAlert({ state: 'failed', superevent: target.superevent }); return; }
  if (!found || !mine()) return;
  summary.setAlert({ state: 'done', ...found });
}
/* ---- SAMP: the three GW regions of the loaded map ---- */
function sampSay(text, type) { const el = $('gw-samp-feedback'); if (!el) return; el.textContent = text; el.hidden = !text; if (type) el.dataset.type = type; else delete el.dataset.type; }

/* ---- the credible regions made here, listed under the GW 90/50/10 % layers ---------------------------------------- */
// One block for each region, highest level first: the row of a GW layer (show, colour, name, area), its appearance
// (colour, opacity, SAMP) and what a region of the registry can do (In Coverage, FITS, Remove). Every value shown comes
// from the registry; a change is written there and comes back through its event.
const customBox = $('gw-custom'), Regions = () => global.GrawitaMocRegions;
const el = (tag, cls, text) => { const node = doc.createElement(tag); if (cls) node.className = cls; if (text !== undefined) node.textContent = text; return node; };
function customChange(id, changes) { try { R.update(id, changes); return true; } catch (error) { sampSay(message(error), 'error'); syncCustom(R.get(id)); return false; } }
function customInfo(entry, meta) { return area(M.areaDeg2(entry.json)) + (meta.zones ? ' · ' + meta.zones + ' zone' + (meta.zones > 1 ? 's' : '') : '') + (entry.coverage ? ' · in Coverage' : ''); }
function renderCustom() {
  if (!customBox) return;
  const blocks = [];
  for (const [id, meta] of Array.from(regions).sort((a, b) => b[1].level - a[1].level)) {
    const entry = R.get(id);
    if (!entry) continue;
    const title = 'GW · ' + meta.level + '%', block = el('div', 'gw-custom-row'), row = el('label', 'layer'), show = el('input'), swatch = el('span', 'swatch'), copy = el('span', 'layer-copy'),
      look = el('div', 'moc-appearance'), colorLabel = el('label', 'moc-appearance-color'), color = el('input'), opacityLabel = el('label', 'moc-appearance-opacity'), opacity = el('input'), shown = el('output'),
      samp = el('button', 'samp-button', 'SAMP'), ops = el('div', 'gw-custom-ops'), coverLabel = el('label', 'mr-box'), cover = el('input'), pickLabel = el('label', 'mr-box'), pick = el('input'),
      fits = el('button', '', 'FITS'), remove = el('button', '', 'Remove');
    block.dataset.gwRegion = id; block.setAttribute('role', 'group'); block.setAttribute('aria-label', title + ' credible region');
    show.type = 'checkbox'; show.autocomplete = 'off'; show.checked = entry.visible; show.dataset.gwShow = ''; show.setAttribute('aria-label', 'Show ' + title + ' in Aladin');
    show.addEventListener('change', () => customChange(id, { visible: show.checked }));
    swatch.style.backgroundColor = entry.color;
    copy.append(el('b', '', title), el('small', '', customInfo(entry, meta)));
    row.append(show, swatch, copy);
    look.setAttribute('role', 'group'); look.setAttribute('aria-label', title + ' appearance');
    color.type = 'color'; color.value = entry.color; color.setAttribute('aria-label', title + ' colour');
    color.addEventListener('input', () => customChange(id, { color: color.value }));
    colorLabel.append(el('span', '', 'Color'), color);
    const now = Regions() ? Regions().opacity(id) : 0.45;
    opacity.type = 'range'; opacity.min = '0'; opacity.max = '100'; opacity.step = '1'; opacity.autocomplete = 'off'; opacity.value = String(Math.round(now * 100)); opacity.setAttribute('aria-label', title + ' opacity');
    shown.textContent = opacity.value + '%';
    for (const type of ['input', 'change']) opacity.addEventListener(type, () => { shown.textContent = opacity.value + '%'; if (Regions()) Regions().setOpacity(id, Number(opacity.value) / 100); });
    opacityLabel.append(el('span', '', 'Opacity'), opacity, shown);
    samp.type = 'button'; samp.dataset.gwSamp = ''; samp.title = 'Send this region to Aladin Desktop through SAMP'; samp.setAttribute('aria-label', 'Send the ' + title + ' region through SAMP');
    samp.addEventListener('click', () => { const S = global.GrawitaSamp, e = R.get(id); if (S && e) S.sendFromButton(samp, { name: e.name, json: e.json }, sampSay); });
    look.append(colorLabel, opacityLabel, samp);
    cover.type = 'checkbox'; cover.autocomplete = 'off'; cover.checked = entry.coverage; cover.dataset.gwCoverage = ''; cover.setAttribute('aria-label', 'Use ' + title + ' in the Coverage calculations');
    cover.addEventListener('change', () => { const on = cover.checked; if (customChange(id, { coverage: on }))
      sampSay(title + (on ? ' is in Coverage: see “Survey overlap and GW probability”, the MOC intersection of GW Tiling and “Test against MOC”.' : ' removed from Coverage.')); });
    coverLabel.append(cover, doc.createTextNode('In Coverage'));
    // the tick every region has: it chooses the regions that “Send union” and “Send intersection” (under the list of
    // drawn regions) combine, so that a credible region can be united or intersected with a drawn one
    pick.type = 'checkbox'; pick.autocomplete = 'off'; pick.checked = entry.selected; pick.dataset.gwSelect = '';
    pick.setAttribute('aria-label', 'Tick ' + title + ' for “Send union” and “Send intersection”');
    pickLabel.title = 'Tick it, tick other regions too, then press “Send union” or “Send intersection” under the list of “Draw MOC regions”';
    pick.addEventListener('change', () => customChange(id, { selected: pick.checked }));
    pickLabel.append(pick, doc.createTextNode('Combine'));
    fits.type = 'button'; fits.dataset.gwFits = ''; fits.setAttribute('aria-label', 'Save the MOC of ' + title + ' as a FITS file');
    fits.addEventListener('click', () => { if (Regions()) Regions().exportFits(id, sampSay); });
    remove.type = 'button'; remove.dataset.gwRemove = ''; remove.setAttribute('aria-label', 'Remove ' + title);
    remove.addEventListener('click', () => { if (Regions()) Regions().remove(id, sampSay); });
    ops.append(coverLabel, pickLabel, fits, remove);
    block.append(row, look, ops);
    blocks.push(block);
  }
  customBox.replaceChildren(...blocks);
  customBox.hidden = !blocks.length;
  customControls();
}
// a colour, "Show" or "In Coverage" changed: the block is updated in place, so that the keyboard focus stays where it is
function syncCustom(entry) {
  const meta = entry && regions.get(entry.id), block = entry && customBox ? customBox.querySelector('[data-gw-region="' + entry.id + '"]') : null;
  if (!meta || !block) { renderCustom(); return; }
  block.querySelector('[data-gw-show]').checked = entry.visible; block.querySelector('[data-gw-coverage]').checked = entry.coverage; block.querySelector('[data-gw-select]').checked = entry.selected;
  block.querySelector('.swatch').style.backgroundColor = entry.color; block.querySelector('input[type=color]').value = entry.color;
  block.querySelector('.layer-copy small').textContent = customInfo(entry, meta);
}
function customControls() {
  if (!customBox) return;
  const locked = state.working || state.busy;
  for (const block of customBox.querySelectorAll('[data-gw-region]')) {
    const entry = R.get(block.dataset.gwRegion), tied = !!entry && (entry.coverage || R.dependents(entry.id).some(d => d.coverage));   // a change would reach Coverage
    block.querySelector('[data-gw-coverage]').disabled = locked; block.querySelector('[data-gw-select]').disabled = state.working;
    block.querySelector('[data-gw-remove]').disabled = state.working || (state.busy && tied);
    block.querySelector('[data-gw-samp]').disabled = state.working || !global.GrawitaSamp;
  }
}
function sendGw(button) {
  const S = global.GrawitaSamp, key = button.dataset.sampGw, mocs = lab() && lab().state && lab().state.mocs, json = mocs && mocs[key];
  if (!S || !state.map || !hasCells(json)) return;
  const base = $('sm-base').value.trim().replace(/\s+/g, ' ') || baseName(state.map.fileName);
  return S.sendFromButton(button, { name: base + '_' + key.slice(2), json }, sampSay);
}
// Whoever installed it (this box, the example, a test), the loaded map is described here.
function onSkymap(detail) {
  if (!detail || !detail.posterior) { state.map = null; showInfo(); sampSay(''); controls(); return; }
  const pending = state.pendingHeader && state.pendingHeader.posterior === detail.posterior ? state.pendingHeader : null;
  state.pendingHeader = null;
  if (!pending) state.token++;                       // installed elsewhere: the regions listed here belong to another map
  let header = pending && pending.header, orders = pending && pending.orders;
  if (!orders) { try { orders = validateCells(detail.posterior); } catch (error) { orders = null; } }
  if (!header && detail.example && global.GRAWITA_EVENT_BAYESTAR_B64) { try { header = scanHeader(Uint8Array.from(global.atob(global.GRAWITA_EVENT_BAYESTAR_B64), ch => ch.charCodeAt(0))); } catch (error) { header = null; } }
  state.map = { posterior: detail.posterior, fileName: detail.fileName, example: detail.example === true, sha256: detail.sha256 || null, regions: detail.regions, header, orders, source: pending && pending.source || '', event: pending && pending.event || '' };
  $('sm-base').value = detail.base || baseName(detail.fileName);
  removeStaleRegions();
  showInfo(); showFinal(); sampSay(''); controls();
  if (!pending && !state.working) feedback(detail.example ? 'BAYESTAR of the simulated event MS261006h loaded, with its GW 90/50/10% regions.' : String(detail.fileName).slice(0, 120) + ' loaded.');
}

$('sm-choose').addEventListener('click', () => { $('sm-file').value = ''; $('sm-file').click(); });
$('sm-file').addEventListener('change', event => loadFile(event.target.files[0]));
$('sm-link-load').addEventListener('click', loadLink);
$('sm-link').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); loadLink(); } });
$('sm-link').addEventListener('input', mapsFollowField);
$('sm-link-map').addEventListener('change', mapsTip);
for (const b of sampButtons) b.addEventListener('click', () => sendGw(b));
$('sm-create').addEventListener('click', createRegion);
// the slider: one step per percent (arrow keys too); 'input' while it moves, 'change' for the browsers that send only that
for (const type of ['input', 'change']) $('sm-level').addEventListener(type, showFinal);
$('sm-base').addEventListener('input', showFinal);
$('sm-level').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); createRegion(); } });
const drop = $('sm-drop');
for (const type of ['dragenter', 'dragover']) drop.addEventListener(type, event => { event.preventDefault(); drop.classList.add('sm-over'); });
for (const type of ['dragleave', 'drop']) drop.addEventListener(type, event => { event.preventDefault(); drop.classList.remove('sm-over'); });
drop.addEventListener('drop', event => { const files = event.dataTransfer && event.dataTransfer.files; if (files && files.length === 1) loadFile(files[0]); else feedback('Drop one sky map file.', 'error'); });
global.addEventListener('vst-skymap-changed', event => onSkymap(event.detail));
global.addEventListener('vst-coverage-busy', event => { state.busy = !!(event.detail && event.detail.busy); if (!state.busy) removeStaleRegions(); controls(); });
global.addEventListener('vst-moc-registry-changed', event => {
  const d = event.detail, meta = regions.get(d.id);
  if (meta && d.type === 'removed') { regions.delete(d.id); removeLevelOption(d.id); renderCustom(); }
  else if (meta && d.type === 'updated' && d.changed.every(k => k === 'visible' || k === 'color' || k === 'coverage' || k === 'selected')) syncCustom(d.entry);
  else if (meta) renderCustom();
  controls();
});
state.busy = !!(lab() && lab().state && lab().state.busy);
if (lab() && lab().state.skymap && lab().state.posterior) onSkymap({ ...lab().state.skymap, posterior: lab().state.posterior });
showFinal(); controls();
global.GrawitaSkymapBox = Object.freeze({ ...api, summary, loadFile, loadLink,
  // for tests and diagnostics
  current: () => state.map ? { fileName: state.map.fileName, example: state.map.example, sha256: state.map.sha256, orders: state.map.orders, header: state.map.header, source: state.map.source, event: state.map.event } : null,
  regionLevels: () => Array.from(regions, ([id, meta]) => ({ id, level: meta.level, zones: meta.zones })) });
})();
