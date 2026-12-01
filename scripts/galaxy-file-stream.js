/* GRAWITA galaxy catalogue files read piece by piece (DYNAMIC-GW-SKYMAP: "Galaxy catalogue from file…").
 *
 * A catalogue file of any size: scripts/safe-file-reader.js reads a file whole and stops at 60 MiB, which a large
 * galaxy catalogue exceeds. Here the file is never held whole and its rows are never kept: they are handed over in
 * batches, and the caller (scripts/galaxy-volume-panel.js) keeps only the galaxies it wants, those inside the credible
 * volume of the loaded sky map.
 *
 * Two kinds of file:
 *   - a FITS table, uncompressed: the headers are read one block (2880 bytes) at a time, the data of the parts that are
 *     skipped are never read, and the rows of the first table with RA and Dec columns are read in chunks of whole rows. Any one
 *     row can be read again later (readRecord), so nothing has to be remembered about the rows that were discarded;
 *   - a VOTable with its rows as text (TABLEDATA), plain or gzip: read as a stream of text, without an XML parser.
 *     Nothing is expanded except the five predefined entities and numeric references; a DOCTYPE or an ENTITY
 *     declaration is refused wherever it appears, as in scripts/glade-v90.js.
 * A galaxy is built from a row exactly as scripts/glade-v90.js does for a file read whole (parseFits, readVotRows): the
 * same column names, the same units, the same rules for missing values. tests/verify_galaxy_file_stream_node.js
 * compares the lists of column names of the two files, so that they cannot drift apart silently.
 *
 * Nothing leaves the page and nothing is stored: the file is read here only. */
(function (global) {
'use strict';
const MiB = 1024 * 1024, BLOCK = 2880;
const LIMITS = Object.freeze({ fields: 512, headerBytes: 4 * MiB, headChars: 4 * MiB, rowChars: MiB, rowBytes: 16 * MiB, extensions: 1000, chunkBytes: 64 * MiB });
const DEFAULTS = Object.freeze({ batchRows: 20000, chunkBytes: 8 * MiB });
// The column names recognised, as written in scripts/glade-v90.js (parseFits and readVotRows).
const ALIASES = Object.freeze({
  fitsRa: Object.freeze(['RA', 'RAJ2000', 'RA_ICRS', 'RAdeg', 'ra_deg', 'RAJ', '_RAJ']),
  fitsDec: Object.freeze(['Dec', 'DEJ2000', 'DE_ICRS', 'DECdeg', 'dec_deg', 'DEJ', '_DEJ']),
  votRa: Object.freeze(['ra', 'raj2000', 'raicrs', 'radeg', 'radeg', 'raj', '_raj']),
  votDec: Object.freeze(['dec', 'dej2000', 'deicrs', 'decdeg', 'dej', '_dej']),
  name: Object.freeze(['GLADEID', 'GLADE_ID', 'Name', 'Object', 'ID', 'PGC', 'PGC1', 'GWGC', 'HyperLEDA', '2MASS', 'AllWISE', 'SDSS']),
  distance: Object.freeze(['Dist', 'DistMpc', 'DistanceMpc', 'LuminosityDistance', 'dist_mpc', 'distance', 'dL', 'DL_Mpc', 'D_Mpc']),
  redshift: Object.freeze(['z', 'zhelio', 'redshift', 'z_cmb', 'zobs']),
  bmag: Object.freeze(['Bmag', 'Bmag_app', 'Bmagcorrected', 'B']),
  absB: Object.freeze(['BMAG', 'M_B', 'MB_abs'])      // the absolute B magnitude of GLADE+: exact names, case matters
});
const BIG_FILES = 'A big galaxy catalogue must be an uncompressed FITS table or a VOTable with its rows as text (TABLEDATA).';
const norm = s => String(s ?? '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
const ASCII = new TextDecoder('ascii');
const ascii = (bytes, start, length) => ASCII.decode(bytes.subarray(start, start + length));
function checkAbort(signal) { if (signal && signal.aborted) throw Object.assign(Error('Cancelled'), { name: 'AbortError' }); }

/* ---------- FITS table ---------- */

// The cards of one header block (2880 bytes) added to h: true when the block holds the END card.
function readCards(bytes, h) {
  for (let i = 0; i < 36; i++) {
    const c = ascii(bytes, 80 * i, 80), name = c.slice(0, 8).trim();
    if (name === 'END') return true;
    if (c[8] !== '=') continue;
    const raw = c.slice(10).trim();
    if (raw.startsWith("'")) {
      const match = raw.match(/^'((?:[^']|'')*)'/);
      h[name] = match ? match[1].replace(/''/g, "'").trim() : '';
    } else {
      const q = raw.split('/')[0].trim(), numeric = Number(q.replace(/[dD]/g, 'E'));
      h[name] = q === 'T' ? true : q === 'F' ? false : q && Number.isFinite(numeric) ? numeric : q;
    }
  }
  return false;
}
// The header that starts at `off`, read one block at a time up to its END card: nothing beyond the header is read.
async function readHeader(file, off) {
  const size = file.size, h = Object.create(null);
  for (let at = off; ; at += BLOCK) {
    if (at + BLOCK > size) throw Error('This FITS file is cut short: a header is incomplete.');
    if (at - off >= LIMITS.headerBytes) throw Error('A header of this FITS file is longer than 4 MiB: the file was not read.');
    const bytes = new Uint8Array(await file.slice(at, at + BLOCK).arrayBuffer());
    if (bytes.length !== BLOCK) throw Error('This FITS file is cut short: a header is incomplete.');
    if (readCards(bytes, h)) return { h, start: at + BLOCK };
  }
}
function fitsColumns(h) {
  const cols = []; let pos = 0;
  if (!Number.isInteger(Number(h.TFIELDS || 0)) || Number(h.TFIELDS || 0) > LIMITS.fields) throw Error('Too many FITS columns (limit 512)');
  for (let i = 1; i <= Number(h.TFIELDS || 0); i++) {
    const form = String(h['TFORM' + i] || '').trim().toUpperCase();
    const m = form.match(/^\s*(\d*)([LABIJKEDCMXPQ])\s*\(?\d*\)?\s*$/);
    if (!m) throw Error('Unsupported FITS TFORM: ' + form);
    const count = Number(m[1] || 1), type = m[2];
    const bytes = type === 'X' ? Math.ceil(count / 8) : count * ({ L: 1, A: 1, B: 1, I: 2, J: 4, K: 8, E: 4, D: 8, C: 8, M: 16, P: 8, Q: 16 }[type]);
    cols.push({ name: String(h['TTYPE' + i] || '').trim(), key: norm(h['TTYPE' + i]), type, count, offset: pos,
      unit: String(h['TUNIT' + i] || ''), scale: Number(h['TSCAL' + i] ?? 1), zero: Number(h['TZERO' + i] ?? 0), nullValue: h['TNULL' + i] });
    pos += bytes;
  }
  if (pos > Number(h.NAXIS1 || 0)) throw Error('FITS column sizes exceed row length');
  return cols;
}
const fitsPick = (cols, keys) => { for (const key of keys) { const c = cols.find(x => x.key === norm(key)); if (c) return c; } return null; };
// The columns a galaxy is built from, or null when the table has no RA and Dec.
function fitsPicks(cols) {
  const ra = fitsPick(cols, ALIASES.fitsRa), dec = fitsPick(cols, ALIASES.fitsDec);
  if (!ra || !dec) return null;
  const dist = fitsPick(cols, ALIASES.distance);
  return { ra, dec, raHours: /^(hour|h|hr|hours)$/i.test(ra.unit.trim()), name: fitsPick(cols, ALIASES.name), dist, distKpc: !!dist && /kpc/i.test(dist.unit), distGpc: !!dist && /gpc/i.test(dist.unit),
    z: fitsPick(cols, ALIASES.redshift), b: fitsPick(cols, ALIASES.bmag), absB: cols.find(c => ALIASES.absB.includes(c.name)) || null };
}
// One value of row r of a chunk t = { bytes, view, rowBytes } (rows counted from the first row of the chunk).
function fitsValue(t, col, r) {
  if (!col) return null;
  const off = r * t.rowBytes + col.offset, v = t.view;
  if (col.type === 'A') return ascii(t.bytes, off, col.count).replace(/\0/g, '').trim();
  if (col.count !== 1) return null;
  let n;
  switch (col.type) {
    case 'L': return t.bytes[off] === 84;
    case 'B': n = v.getUint8(off); break;
    case 'I': n = v.getInt16(off, false); break;
    case 'J': n = v.getInt32(off, false); break;
    case 'K': { const big = v.getBigInt64(off, false); if (big > BigInt(Number.MAX_SAFE_INTEGER) || big < BigInt(Number.MIN_SAFE_INTEGER)) return big.toString(); n = Number(big); break; }
    case 'E': n = v.getFloat32(off, false); break;
    case 'D': n = v.getFloat64(off, false); break;
    default: return null;
  }
  if (!Number.isFinite(n) || col.nullValue !== undefined && n === Number(col.nullValue)) return null;
  return n * col.scale + col.zero;
}
// The galaxy of row r of a chunk, or null when its coordinates are not valid. Same rules as parseFits in glade-v90.js,
// with one difference: a row whose RA or Dec is missing (a NaN, or the TNULL of the column) is left out here, while
// parseFits reads the missing value as 0 and keeps the row at RA 0 or Dec 0. In a search by position that would put the
// galaxy where it is not.
function fitsItem(t, p, r, rowNumber) {
  const raRaw = fitsValue(t, p.ra, r), decRaw = fitsValue(t, p.dec, r);
  if (raRaw === null || decRaw === null) return null;
  let ra = Number(raRaw);
  const dec = Number(decRaw);
  if (p.raHours) ra *= 15;
  if (!Number.isFinite(ra) || !Number.isFinite(dec) || ra < 0 || ra >= 360 || dec < -90 || dec > 90) return null;
  const rawName = fitsValue(t, p.name, r), distRaw = fitsValue(t, p.dist, r), zRaw = fitsValue(t, p.z, r), bRaw = fitsValue(t, p.b, r), absRaw = fitsValue(t, p.absB, r);
  const redshift = zRaw === null ? null : Number(zRaw), bmag = bRaw === null ? null : Number(bRaw), absB = absRaw === null ? null : Number(absRaw);
  let distance = distRaw !== null ? Number(distRaw) : null;
  if (Number.isFinite(distance) && p.distKpc) distance /= 1000;
  if (Number.isFinite(distance) && p.distGpc) distance *= 1000;
  if (!Number.isFinite(distance) || distance <= 0) distance = null;
  return { name: rawName !== null && String(rawName).trim() ? String(rawName).trim() : 'GLADE row ' + rowNumber, ra, dec, distance,
    redshift: Number.isFinite(redshift) && redshift >= 0 ? redshift : null, bmag: Number.isFinite(bmag) ? bmag : null, absB: Number.isFinite(absB) ? absB : null, row: rowNumber };
}
async function streamFits(file, onBatch, { signal, batchRows, chunkBytes }) {
  const size = file.size;
  let off = 0, tables = 0;
  for (let part = 0; off < size; part++) {
    if (part >= LIMITS.extensions) throw Error('This FITS file has more than ' + LIMITS.extensions + ' parts: the file was not read.');
    checkAbort(signal);
    const { h, start } = await readHeader(file, off), axes = Number(h.NAXIS || 0), isTable = h.XTENSION === 'BINTABLE';
    let data = 0;
    if (isTable) data = Number(h.NAXIS1 || 0) * Number(h.NAXIS2 || 0) + Number(h.PCOUNT || 0);
    else if (axes > 0) { data = Math.abs(Number(h.BITPIX || 8)) / 8; for (let i = 1; i <= axes; i++) data *= Number(h['NAXIS' + i] || 0); data += Number(h.PCOUNT || 0); }
    if (!Number.isSafeInteger(data) || data < 0 || start + data > size) throw Error('This FITS file is cut short or damaged: its data do not fit in the file.');
    if (isTable) {
      tables++;
      const cols = fitsColumns(h), picks = fitsPicks(cols);
      if (picks) return fitsRows(file, { h, start, cols, picks }, onBatch, { signal, batchRows, chunkBytes });
    }
    const next = start + Math.ceil(data / BLOCK) * BLOCK;
    if (next <= off) break;
    off = next;
  }
  throw Error(tables ? 'The FITS table has no recognized ICRS RA/Dec columns (RA, Dec or RAJ2000/DEJ2000).' : 'No table found in this FITS file: choose a galaxy table, not a sky map, a MOC or an image.');
}
async function fitsRows(file, { h, start, cols, picks }, onBatch, { signal, batchRows, chunkBytes }) {
  const rowBytes = Number(h.NAXIS1 || 0), n = Number(h.NAXIS2 || 0), size = file.size;
  if (!Number.isSafeInteger(n) || n < 0) throw Error('Invalid FITS row count');
  if (n > 0 && (!Number.isSafeInteger(rowBytes) || rowBytes < 1)) throw Error('Invalid FITS row length');
  if (rowBytes > LIMITS.rowBytes) throw Error('The rows of this FITS table are longer than 16 MiB: the table was not read.');
  const perRead = Math.max(1, Math.min(batchRows, Math.floor(chunkBytes / Math.max(1, rowBytes))));
  let rejected = 0;
  for (let r = 0; r < n; r += perRead) {
    checkAbort(signal);
    const count = Math.min(perRead, n - r), from = start + r * rowBytes, buffer = await file.slice(from, from + count * rowBytes).arrayBuffer();
    if (buffer.byteLength !== count * rowBytes) throw Error('This FITS file could not be read to the end of its table.');
    const t = { bytes: new Uint8Array(buffer), view: new DataView(buffer), rowBytes }, items = [];
    for (let i = 0; i < count; i++) { const item = fitsItem(t, picks, i, r + i + 1); if (item) items.push(item); else rejected++; }
    if (items.length) await onBatch(items, { rows: r + count, totalRows: n, bytesRead: from + count * rowBytes, bytesTotal: size });
  }
  checkAbort(signal);
  // every column of one row, read again from the file: the values as glade-v90.js shows them for a FITS table
  const readRecord = async row => {
    if (!Number.isSafeInteger(row) || row < 1 || row > n) throw Error('No such row in the table: ' + String(row));
    const from = start + (row - 1) * rowBytes, buffer = await file.slice(from, from + rowBytes).arrayBuffer();
    if (buffer.byteLength !== rowBytes) throw Error('The file can no longer be read: choose it again.');
    const t = { bytes: new Uint8Array(buffer), view: new DataView(buffer), rowBytes };
    return cols.map(c => fitsValue(t, c, 0));
  };
  return { format: 'fits', fields: cols.map(c => ({ name: c.name, unit: c.unit || '' })), totalRows: n, rejected, readRecord };
}

/* ---------- VOTable, rows as text ---------- */

const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const decodeEntities = s => s.indexOf('&') < 0 ? s : s.replace(/&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|lt|gt|amp|quot|apos);/g, (all, e) =>
  e[0] !== '#' ? ENTITIES[e] : String.fromCodePoint(Math.min(0x10FFFF, e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10))));
// The text of a cell: entities decoded, CDATA sections taken as they are, comments and any other markup left out.
function cellText(raw) {
  if (raw === undefined || raw === '') return '';
  if (raw.indexOf('<') < 0) return decodeEntities(raw).trim();
  const re = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<[^>]*>/g;
  let out = '', last = 0, m;
  while ((m = re.exec(raw)) !== null) { out += decodeEntities(raw.slice(last, m.index)); if (m[1] !== undefined) out += m[1]; last = re.lastIndex; }
  return (out + decodeEntities(raw.slice(last))).trim();
}
const attribute = (attrs, key) => { const m = new RegExp('(?:^|\\s)' + key + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\')').exec(attrs); return m ? decodeEntities(m[1] !== undefined ? m[1] : m[2]) : null; };
function parseSexa(s, ra = false) {
  const str = String(s ?? '').trim(); if (!str) return NaN;
  const n = Number(str); if (Number.isFinite(n)) return ra ? n * 15 : n;
  const parts = str.replace(/[hHdDmMsS°']/g, ':').split(/[:\s]+/).filter(Boolean).map(Number);
  if (parts.length < 2 || parts.length > 3 || parts.some(x => !Number.isFinite(x))) return NaN;
  const sign = str.startsWith('-') ? -1 : 1;
  const val = (Math.abs(parts[0]) + Math.abs(parts[1]) / 60 + (Math.abs(parts[2]) || 0) / 3600) * sign;
  return ra ? val * 15 : val;
}
// The columns of a table from its FIELDs ({name, id, unit, ucd}) and the ones a galaxy is built from.
function votColumns(fields) {
  if (!fields.length) throw Error('VOTable has no FIELD definitions');
  if (fields.length > LIMITS.fields) throw Error('Too many VOTable fields (limit 512)');
  const cols = fields.map((f, i) => ({ name: f.name || f.id || 'field' + (i + 1), key: norm(f.name || f.id || ''), unit: f.unit || '', ucd: (f.ucd || '').toLowerCase(), id: f.id || '' }));
  let ra = cols.findIndex(c => c.ucd.includes('pos.eq.ra')), dec = cols.findIndex(c => c.ucd.includes('pos.eq.dec'));
  if (ra < 0) ra = cols.findIndex(c => ALIASES.votRa.includes(c.key));
  if (dec < 0) dec = cols.findIndex(c => ALIASES.votDec.includes(c.key));
  if (ra < 0 || dec < 0) throw Error('VOTable lacks equatorial RA/Dec FIELDs (UCD pos.eq.ra/dec or RAJ2000/DEJ2000).');
  const pick = keys => cols.findIndex(c => keys.some(k => c.key === norm(k))), dist = pick(ALIASES.distance);
  return { cols, picks: { ra, dec, raHours: /(?:h|hour)/i.test(cols[ra].unit), name: pick(ALIASES.name), dist, distKpc: dist >= 0 && /kpc/i.test(cols[dist].unit), distGpc: dist >= 0 && /gpc/i.test(cols[dist].unit),
    z: pick(ALIASES.redshift), b: pick(ALIASES.bmag), absB: cols.findIndex(c => ALIASES.absB.includes(c.name)) } };
}
// The galaxy of a row (its cells as text), or null when its coordinates are not valid. Same rules as readVotRows.
function votItem(p, row, rowNumber) {
  const raString = String(row[p.ra] ?? '').trim(), decString = String(row[p.dec] ?? '').trim();
  const ra = parseSexa(raString, p.raHours || raString.includes(':')), dec = parseSexa(decString, false);
  if (!Number.isFinite(ra) || !Number.isFinite(dec) || ra < 0 || ra >= 360 || Math.abs(dec) > 90) return null;
  const rawName = p.name < 0 ? null : row[p.name];
  let distance = p.dist < 0 ? null : Number(row[p.dist]);
  if (distance !== null && Number.isFinite(distance)) { if (p.distKpc) distance /= 1000; if (p.distGpc) distance *= 1000; }
  if (!(distance > 0)) distance = null;
  const z = p.z < 0 ? NaN : Number(row[p.z]),
    b = p.b < 0 || String(row[p.b] ?? '').trim() === '' ? NaN : Number(row[p.b]),
    absB = p.absB < 0 || String(row[p.absB] ?? '').trim() === '' ? NaN : Number(row[p.absB]);
  return { name: rawName != null && String(rawName).trim() ? String(rawName).trim() : 'GLADE row ' + rowNumber, ra, dec, distance,
    redshift: Number.isFinite(z) && z >= 0 ? z : null, bmag: Number.isFinite(b) ? b : null, absB: Number.isFinite(absB) ? absB : null, row: rowNumber, record: row };
}
// The text of a VOTable, given piece by piece. An element name may carry a namespace prefix (vot:TR).
function votReader(onBatch, batchRows, info, gzip) {
  const P = '(?:[A-Za-z_][\\w.-]*:)?';
  const dataRe = new RegExp('<' + P + 'TABLEDATA(?=[\\s/>])', 'g'), binaryRe = new RegExp('<' + P + '(?:BINARY2?|FITS)(?=[\\s/>])', 'g'),
    rootRe = new RegExp('<' + P + 'VOTABLE(?=[\\s>])'), tableRe = new RegExp('<' + P + 'TABLE(?=[\\s>])', 'g'),
    fieldRe = new RegExp('<' + P + 'FIELD(?=[\\s/>])((?:[^>"\']|"[^"]*"|\'[^\']*\')*)>', 'g'),
    endRe = new RegExp('</' + P + 'TABLEDATA\\s*>'), rowRe = new RegExp('<' + P + 'TR(?:\\s[^>]*)?>([\\s\\S]*?)</' + P + 'TR\\s*>', 'g'),
    cellOpenRe = new RegExp('<' + P + 'TD(?:\\s[^>]*)?/?>', 'g'), cellCloseRe = new RegExp('</' + P + 'TD\\s*>', 'g');
  let phase = 'head', carry = '', head = '', scanned = 0, sniffed = false, buffer = '', table = null, rows = 0, rejected = 0, items = [];
  const neither = () => Error('This file is neither a FITS table nor a VOTable. ' + BIG_FILES);
  const tooLong = () => Error('A row of this VOTable is longer than 1 MiB: the table was not read.');
  function sniff() {
    sniffed = true;
    if (gzip && head.startsWith('SIMPLE')) throw Error('This gzip file holds a FITS table: unpack it first. ' + BIG_FILES);
    const first = head.search(/\S/);
    if (first < 0 || head[first] !== '<') throw neither();
  }
  // the FIELDs of the table whose rows follow: the last TABLE opened before the rows
  function openTable(text) {
    if (!rootRe.test(text)) throw neither();
    let at = -1, m;
    tableRe.lastIndex = 0;
    while ((m = tableRe.exec(text)) !== null) at = m.index;
    if (at < 0) throw Error('This VOTable has no TABLE.');
    const fields = [];
    fieldRe.lastIndex = at;
    while ((m = fieldRe.exec(text)) !== null) {
      if (fields.length >= LIMITS.fields) throw Error('Too many VOTable fields (limit 512)');
      fields.push({ name: attribute(m[1], 'name'), id: attribute(m[1], 'ID'), unit: attribute(m[1], 'unit'), ucd: attribute(m[1], 'ucd') });
    }
    table = votColumns(fields);
  }
  // the cells of a row: <TD>text</TD>, or an empty <TD/>
  function cellsOf(inner) {
    const cells = []; let open;
    cellOpenRe.lastIndex = 0;
    while ((open = cellOpenRe.exec(inner)) !== null) {
      if (open[0].charCodeAt(open[0].length - 2) === 47) { cells.push(''); continue; }
      cellCloseRe.lastIndex = cellOpenRe.lastIndex;
      const close = cellCloseRe.exec(inner);
      if (!close) break;
      cells.push(cellText(inner.slice(cellOpenRe.lastIndex, close.index)));
      cellOpenRe.lastIndex = cellCloseRe.lastIndex;
    }
    return cells;
  }
  const flush = async () => { const batch = items; items = []; await onBatch(batch, info(rows)); };
  async function readRows(text) {
    buffer += text;
    const end = endRe.exec(buffer), limit = end ? end.index : buffer.length, width = table.cols.length;
    let used = 0, m;
    rowRe.lastIndex = 0;
    while ((m = rowRe.exec(buffer)) !== null && m.index + m[0].length <= limit) {
      if (m[0].length > LIMITS.rowChars) throw tooLong();
      used = rowRe.lastIndex; rows++;
      const cells = cellsOf(m[1]);
      const item = cells.length === width ? votItem(table.picks, cells, rows) : null;
      if (!item) { rejected++; continue; }
      items.push(item);
      if (items.length >= batchRows) { const keep = rowRe.lastIndex; await flush(); rowRe.lastIndex = keep; }
    }
    if (end) { phase = 'tail'; buffer = ''; return; }
    buffer = buffer.slice(used);
    if (buffer.length > LIMITS.rowChars) throw tooLong();
  }
  async function push(text) {
    if (!text) return;
    const probe = carry + text;
    if (/<!DOCTYPE|<!ENTITY/i.test(probe)) throw Error('VOTable DTD/entity declarations are not permitted');
    carry = probe.slice(-8);
    if (phase === 'tail') return;                 // after the rows only the two declarations above are looked for
    if (phase === 'rows') return readRows(text);
    head += text;
    if (!sniffed) { if (head.length < 64) return; sniff(); }
    const from = Math.max(0, scanned - 40);
    dataRe.lastIndex = from; binaryRe.lastIndex = from;
    const data = dataRe.exec(head), binary = binaryRe.exec(head);
    if (binary && (!data || binary.index < data.index)) throw Error('This VOTable keeps its rows in a binary form (BINARY, BINARY2 or FITS), which is not read here: save it again with the rows as text (TABLEDATA) or as a FITS table, for example with TOPCAT.');
    const close = data ? head.indexOf('>', data.index) : -1;
    if (close < 0) {
      if (head.length > LIMITS.headChars) { if (!rootRe.test(head)) throw neither(); throw Error('The part of this VOTable that comes before its rows is longer than 4 MiB: the table was not read.'); }
      if (!data) scanned = head.length;
      return;
    }
    if (data.index > LIMITS.headChars) throw Error('The part of this VOTable that comes before its rows is longer than 4 MiB: the table was not read.');
    openTable(head.slice(0, data.index));
    const rest = head.slice(close + 1), empty = head[close - 1] === '/';      // <TABLEDATA/>: a table without rows
    head = ''; phase = empty ? 'tail' : 'rows';
    if (!empty) return readRows(rest);
  }
  async function finish() {
    if (phase === 'head') {                       // no rows: an empty table is a valid answer, anything else is not a VOTable
      if (!sniffed) sniff();
      openTable(head);
    } else if (phase === 'rows') throw Error('This VOTable is cut short: the end of its table is missing.');
    if (items.length) await flush();
    return { format: 'votable', fields: table.cols.map(c => ({ name: c.name, unit: c.unit || '' })), totalRows: rows, rejected, readRecord: null };
  }
  return { push, finish };
}
async function streamText(file, onBatch, { signal, batchRows }, gzip) {
  let source = file.stream(), bytesRead = 0, finished = false;
  if (gzip) {
    if (typeof DecompressionStream !== 'function' || typeof TransformStream !== 'function') throw Error('This browser cannot unpack gzip files: unpack the file before choosing it.');
    const counter = new TransformStream({ transform(chunk, controller) { bytesRead += chunk.byteLength; controller.enqueue(chunk); } });
    source = source.pipeThrough(counter).pipeThrough(new DecompressionStream('gzip'));
  }
  const reader = source.getReader(), decoder = new TextDecoder('utf-8'), size = file.size;
  const parser = votReader(onBatch, batchRows, rows => ({ rows, totalRows: null, bytesRead: Math.min(bytesRead, size), bytesTotal: size }), gzip);
  try {
    for (;;) {
      checkAbort(signal);
      let next;
      try { next = await reader.read(); } catch (error) { if (gzip && !(signal && signal.aborted)) throw Error('This gzip file could not be unpacked: it is damaged or cut short.'); throw error; }
      if (next.done) break;
      if (!gzip) bytesRead += next.value.byteLength;
      await parser.push(decoder.decode(next.value, { stream: true }));
    }
    finished = true;
    await parser.push(decoder.decode());
    checkAbort(signal);
    return await parser.finish();
  } finally {
    if (!finished) { try { await reader.cancel(); } catch (error) { /* already closed */ } }
    try { reader.releaseLock(); } catch (error) { /* already released */ }
  }
}

/* ---------- entry point ---------- */

// Reads `file` piece by piece and gives its galaxies to `await onBatch(items, info)`.
//   items  { name, ra, dec, distance, redshift, bmag, absB, row } — row is the 1-based number of the row in the table;
//          a VOTable item also has `record`, the cells of its row as text. Rows without valid coordinates are counted
//          in `rejected` and not given. A batch has at most batchRows items and is never empty.
//   info   { rows, totalRows, bytesRead, bytesTotal }: rows read so far; totalRows is null for a VOTable.
// Resolves { format: 'fits' | 'votable', fields: [{name, unit}], totalRows, rejected, readRecord }:
//   readRecord(row) (FITS only, null for a VOTable) reads one row again and gives the values of all its columns.
async function stream(file, onBatch, { signal, batchRows = DEFAULTS.batchRows, chunkBytes = DEFAULTS.chunkBytes } = {}) {
  if (!file || typeof file.slice !== 'function' || typeof file.stream !== 'function' || !Number.isFinite(file.size)) throw Error('Invalid local file');
  if (typeof onBatch !== 'function') throw Error('Invalid receiver of the galaxies');
  if (!Number.isSafeInteger(batchRows) || batchRows < 1) throw Error('Invalid batch size');
  if (!Number.isFinite(chunkBytes) || chunkBytes < 1) throw Error('Invalid chunk size');
  const options = { signal, batchRows, chunkBytes: Math.min(LIMITS.chunkBytes, Math.floor(chunkBytes)) };
  checkAbort(signal);
  const magic = new Uint8Array(await file.slice(0, 6).arrayBuffer());
  if (magic.length === 6 && ascii(magic, 0, 6) === 'SIMPLE') return streamFits(file, onBatch, options);
  return streamText(file, onBatch, options, magic.length >= 2 && magic[0] === 0x1f && magic[1] === 0x8b);
}
global.GrawitaGalaxyFileStream = Object.freeze({ stream, ALIASES, LIMITS, DEFAULTS, parseSexa, decodeEntities, cellText, norm });
})(typeof window !== 'undefined' ? window : globalThis);
