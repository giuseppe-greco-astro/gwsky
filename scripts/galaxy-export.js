/* GRAWITA: the galaxies listed in the galaxy panel, saved as a FITS table on this computer (GALAXY-EXPORT-01).
 *
 * One button, "Download FITS", writes what the list is showing: every galaxy of the catalogue, or only those left by the
 * selection on the completeness curve, the distance interval, the search and the FoV filter.
 * The file is a standard FITS binary table (one extension, GALAXIES): astropy and STILTS, the library of TOPCAT, read
 * it, and so does "Galaxy catalogue from file…" here. Columns: Name (text), then eight double-precision numbers: RAJ2000 and DEJ2000 (degrees,
 * ICRS), dL (Mpc, the catalogue distance as it is), zhelio, Bmag (apparent B), BMAG (absolute B), searched_prob_vol and
 * searched_prob_2d (the cumulative credible levels of the galaxy in 3D and on the sky: not the probability that it is
 * the host). A number the catalogue does not have is written as NaN, the FITS convention for a missing value.
 * The header says, in COMMENT lines, the sky map, the level of the credible volume, where the galaxies came from and the
 * selection applied. A FITS header holds printable ASCII only: any other character of a name or of a note is written "?".
 * The file is made in the page and saved by the browser: nothing is sent. */
(function (global) {
'use strict';
const COLUMNS = Object.freeze([
  { key: 'name', name: 'Name', text: true, ucd: 'meta.id;meta.main', description: 'Name in the catalogue it was read from' },
  { key: 'ra', name: 'RAJ2000', unit: 'deg', ucd: 'pos.eq.ra;meta.main', description: 'Right ascension, ICRS' },
  { key: 'dec', name: 'DEJ2000', unit: 'deg', ucd: 'pos.eq.dec;meta.main', description: 'Declination, ICRS' },
  { key: 'distance', name: 'dL', unit: 'Mpc', ucd: 'pos.distance', description: 'Luminosity distance of the catalogue' },
  { key: 'redshift', name: 'zhelio', ucd: 'src.redshift', description: 'Redshift of the catalogue' },
  { key: 'bmag', name: 'Bmag', unit: 'mag', ucd: 'phot.mag;em.opt.B', description: 'Apparent B magnitude' },
  { key: 'absB', name: 'BMAG', unit: 'mag', ucd: 'phys.magAbs;em.opt.B', description: 'Absolute B magnitude' },
  { key: 'searchedProbVol', name: 'searched_prob_vol', ucd: 'stat.probability', description: '3D credible level, not a host probability' },
  { key: 'searchedProb2d', name: 'searched_prob_2d', ucd: 'stat.probability', description: '2D credible level, not a host probability' }
].map(Object.freeze));
const MAX_ROWS = 500000, MAX_NAME = 64, BLOCK = 2880;
// printable ASCII only, as a FITS header and a FITS text column require
const ascii = text => String(text == null ? '' : text).replace(/[^\x20-\x7e]/gu, '?');
function check(items) {
  if (!Array.isArray(items) || !items.length) throw Error('There is no galaxy to save.');
  if (items.length > MAX_ROWS) throw Error('More than ' + MAX_ROWS.toLocaleString('en-US') + ' galaxies: narrow the list before saving it.');
}
// One 80-character header card: "KEYWORD = value / comment". A text value is quoted (quotes doubled) and cut to what fits.
function card(key, value, comment) {
  let right;
  if (typeof value === 'string') {
    let body = ascii(value).replace(/'/g, "''");
    if (body.length > 66) { body = body.slice(0, 66); if ((body.match(/'+$/) || [''])[0].length % 2) body = body.slice(0, -1); }   // never half of a doubled quote
    right = "'" + body.padEnd(8, ' ') + "'";
  } else right = (typeof value === 'boolean' ? (value ? 'T' : 'F') : String(value)).padStart(20, ' ');
  const text = key.padEnd(8, ' ') + '= ' + right + (comment ? ' / ' + ascii(comment) : '');
  return text.padEnd(80, ' ').slice(0, 80);
}
// A note of any length as COMMENT cards of at most 72 characters each, broken at a space when there is one.
function comments(text) {
  const out = []; let s = ascii(text).trimEnd();
  do {
    let cut = s.length <= 72 ? s.length : s.lastIndexOf(' ', 72);
    if (s.length > 72 && cut < 36) cut = 72;      // no space to break at
    out.push(('COMMENT ' + s.slice(0, cut)).padEnd(80, ' '));
    s = s.slice(cut).replace(/^ +/, '');
  } while (s.length);
  return out;
}
function block(cards) {
  const text = cards.join('') + 'END'.padEnd(80, ' '), size = Math.ceil(text.length / BLOCK) * BLOCK, bytes = new Uint8Array(size).fill(32);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return bytes;
}
// info: { skyMap, level, source, selection } (all optional), written in the header. Returns the bytes of the file.
function toFits(items, info = {}) {
  check(items);
  const names = items.map(item => ascii(item && item.name).trim().slice(0, MAX_NAME));
  let width = 1;
  for (const name of names) if (name.length > width) width = name.length;      // a loop: the list may hold 500,000 names
  const rowBytes = width + 8 * (COLUMNS.length - 1);
  const cards = [card('XTENSION', 'BINTABLE', 'binary table'), card('BITPIX', 8), card('NAXIS', 2), card('NAXIS1', rowBytes, 'bytes in a row'), card('NAXIS2', items.length, 'galaxies'),
    card('PCOUNT', 0), card('GCOUNT', 1), card('TFIELDS', COLUMNS.length), card('EXTNAME', 'GALAXIES')];
  COLUMNS.forEach((c, i) => {
    cards.push(card('TTYPE' + (i + 1), c.name), card('TFORM' + (i + 1), c.text ? width + 'A' : 'D'));
    if (c.unit) cards.push(card('TUNIT' + (i + 1), c.unit));
    cards.push(card('TUCD' + (i + 1), c.ucd), card('TCOMM' + (i + 1), c.description));      // TUCDn and TCOMMn: read by TOPCAT
  });
  cards.push(card('RADESYS', 'ICRS', 'frame of RAJ2000 and DEJ2000'));
  if (Number.isFinite(Number(info.level)) && info.level !== '' && info.level !== null && info.level !== undefined) cards.push(card('CREDLVL', Number(info.level), 'credible volume level, percent'));
  for (const line of ['GRAWITA Dry Run: galaxies listed in the galaxy panel.', 'searched_prob_vol: cumulative credible level in the 3D volume.', 'searched_prob_2d: cumulative credible level on the sky.',
    'The two levels are not host probabilities.', 'Distances are the catalogue values as they are.', 'NaN = value not in the catalogue.']) cards.push(...comments(line));
  for (const [label, value] of [['Sky map', info.skyMap], ['Galaxies from', info.source], ['Selection', info.selection]]) if (value !== undefined && value !== null && String(value) !== '') cards.push(...comments(label + ': ' + value));
  const primary = block([card('SIMPLE', true, 'file conforms to the FITS standard'), card('BITPIX', 8), card('NAXIS', 0), card('EXTEND', true)]), header = block(cards);
  const dataBytes = rowBytes * items.length, out = new Uint8Array(primary.length + header.length + Math.ceil(dataBytes / BLOCK) * BLOCK), view = new DataView(out.buffer);
  out.set(primary, 0); out.set(header, primary.length);
  let at = primary.length + header.length;
  items.forEach((item, r) => {
    const name = names[r];
    for (let k = 0; k < width; k++) out[at + k] = k < name.length ? name.charCodeAt(k) : 32;
    at += width;
    for (let c = 1; c < COLUMNS.length; c++) { const v = item ? item[COLUMNS[c].key] : null; view.setFloat64(at, typeof v === 'number' && Number.isFinite(v) ? v : NaN, false); at += 8; }
  });
  return out;
}
// A file name of plain characters from the parts given.
function fileName(parts, extension) {
  const base = parts.filter(p => p !== undefined && p !== null && String(p) !== '').map(p => String(p).normalize('NFKD').replace(/\p{M}+/gu, '').replace(/[^A-Za-z0-9.-]+/g, '_').replace(/^_+|_+$/g, '')).filter(Boolean).join('_');
  return (base || 'galaxies').slice(0, 120) + '.' + extension;
}
global.GrawitaGalaxyExport = Object.freeze({ COLUMNS, MAX_ROWS, MAX_NAME, toFits, fileName });

/* ------------------------------------------------------------------------------------------------- page --------- */
const doc = global.document, button = doc && doc.getElementById('glade-download-fits'), note = doc && doc.getElementById('glade-export-note');
if (!button || !note) return;
const catalog = () => global.GrawitaGalaxyCatalog, count = n => n.toLocaleString('en-US');
function listed() { const c = catalog(); return c && typeof c.listed === 'function' ? c.listed() : []; }
function describe() {
  const c = catalog(), vol = global.GrawitaGalaxyVolume, lab = global.CoverageLab, map = lab && lab.state && lab.state.skymap, made = vol && typeof vol.listed === 'function' ? vol.listed() : null;
  return { skyMap: map ? map.fileName : '', base: map ? (map.example ? 'MS261006h' : map.base || map.fileName) : '', level: made ? made.level : '', source: made ? made.source : (c ? c.name() : ''), selection: c && typeof c.selectionText === 'function' ? c.selectionText() : '' };
}
function controls() {
  const n = listed().length, all = catalog() ? catalog().items().length : 0;
  button.disabled = !n || n > MAX_ROWS;
  note.textContent = !all ? '' : !n ? 'No galaxy matches the filters: nothing to save.' : n > MAX_ROWS ? 'More than ' + count(MAX_ROWS) + ' galaxies: narrow the list to save it.' :
    'Saves the ' + count(n) + ' galaxies of the list' + (n < all ? ' (of ' + count(all) + ': the selection and the filters above)' : '') + ', with their two levels.';
}
function save() {
  try {
    const items = listed(), d = describe(), bytes = toFits(items, d), name = fileName([d.base, d.level !== '' ? d.level + 'pct' : '', 'galaxies', d.selection ? 'selection' : ''], 'fits');
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/fits' })), a = doc.createElement('a');
    a.href = url; a.download = name; doc.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1500);
    note.textContent = count(items.length) + ' galaxies saved as ' + name + ' (FITS table, ' + count(bytes.length) + ' bytes).';
    delete note.dataset.type;
  } catch (error) { note.textContent = String(error && error.message || error); note.dataset.type = 'error'; }
}
button.addEventListener('click', save);
for (const type of ['vst-galaxy-list-changed', 'vst-galaxy-catalog-changed']) global.addEventListener(type, () => { delete note.dataset.type; controls(); });
controls();
})(typeof window !== 'undefined' ? window : globalThis);
