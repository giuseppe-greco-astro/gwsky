/* GRAWITA galaxies from VizieR (DYNAMIC-GW-SKYMAP): the GLADE+ galaxies that may lie inside a credible volume.
 *
 * Asked only when the user presses "Query GLADE+ at VizieR". What is sent: rectangles in right ascension and declination
 * that cover the sky footprint of the volume, the largest distance of the volume and, if given, a limit in absolute B
 * magnitude. Never the sky map, a probability, a region name or anything typed elsewhere in the page. Requests are GET,
 * without credentials and without Referer; nothing is stored.
 *
 * Service: the classic VizieR interface (ASU request, VOTable answer: viz-bin/votable, the one the bright-star query of
 * the Transient inspector already uses), table VII/291/gladep (GLADE+, Dalya et al. 2022), galaxies only (Type = G)
 * with a luminosity distance dL. Hosts, in this order, all already allowed by the page policy
 * (connect-src): the Harvard CfA mirror, then the two CDS names. A host that does not answer, or answers something
 * that is not the table, is left for the next one. (The CDS TAP service is not used: it is not in the page policy and
 * was unreachable when this was written, as were the two CDS names; the CfA mirror answered.)
 *
 * The rectangles are a superset of the footprint (declination strips, merged right-ascension intervals, a margin of
 * 1.5 cell sides): membership is decided afterwards, exactly, by scripts/gw-volume.js. The candidates of each answer
 * are handed over as they arrive (option onRows), so the page keeps only the galaxies inside the volume and never the
 * whole list. MAX_ROWS bounds what is asked to the service in one query (about 250 MB of answers): beyond it the query
 * stops and asks for a magnitude limit. Measured on the bundled map: 70 rectangles, 116,230 candidates, exactly the
 * 23,935 galaxies of the bundled catalogue after the exact selection. */
(function (global) {
'use strict';
const HOSTS = ['vizier.cfa.harvard.edu', 'vizier.cds.unistra.fr', 'vizier.unistra.fr'];
const TABLE = 'VII/291/gladep', COLUMNS = ['recno', 'GLADE+', 'RAJ2000', 'DEJ2000', 'dL', 'zhelio', 'Bmag', 'BMAG'];
const MAX_ROWS = 2000000, STRIP_DEG = 4, MARGIN_SIDES = 1.5, CONCURRENCY = 2, TIMEOUT_MS = 90000, MAX_RECTANGLES = 400;
const D = Math.PI / 180;

// Rectangles {dec0, dec1, ra0, ra1} (degrees, ra0 < ra1 within 0..360) covering cells given as arrays order[], pixel[].
function rectangles(order, pixel, pixelCenter, strip) {
  const step = strip || STRIP_DEG, strips = new Map();
  for (let k = 0; k < order.length; k++) {
    const c = pixelCenter(order[k], pixel[k]), rho = MARGIN_SIDES * Math.sqrt(Math.PI / (3 * Math.pow(4, order[k]))) / D;
    const first = Math.max(0, Math.floor((c.dec - rho + 90) / step)), last = Math.min(Math.ceil(180 / step) - 1, Math.floor((c.dec + rho + 90) / step));
    for (let s = first; s <= last; s++) {
      const lo = -90 + s * step, hi = Math.min(90, lo + step), far = Math.max(Math.abs(lo), Math.abs(hi));
      let list = strips.get(s);
      if (!list) strips.set(s, list = []);
      if (far > 85) { list.push([0, 360]); continue; }
      const half = rho / Math.cos(far * D), a = c.ra - half, b = c.ra + half;
      if (b - a >= 360) list.push([0, 360]);
      else if (a < 0) { list.push([a + 360, 360]); list.push([0, b]); }
      else if (b > 360) { list.push([a, 360]); list.push([0, b - 360]); }
      else list.push([a, b]);
    }
  }
  const out = [];
  for (const s of Array.from(strips.keys()).sort((x, y) => x - y)) {
    const list = strips.get(s).sort((x, y) => x[0] - y[0]), dec0 = -90 + s * step, dec1 = Math.min(90, dec0 + step);
    let current = null;
    for (const interval of list) {
      if (current && interval[0] <= current[1] + 0.25) current[1] = Math.max(current[1], interval[1]);
      else { if (current) out.push({ dec0, dec1, ra0: current[0], ra1: current[1] }); current = interval.slice(); }
    }
    if (current) out.push({ dec0, dec1, ra0: current[0], ra1: current[1] });
  }
  return out;
}
const rectangleArea = list => list.reduce((sum, r) => sum + (r.ra1 - r.ra0) * (Math.sin(r.dec1 * D) - Math.sin(r.dec0 * D)) / D, 0);

function candidateUrl(host, rect, { dMax, absB }) {
  if (HOSTS.indexOf(host) < 0) throw Error('Host not allowed: ' + String(host));
  if (!(dMax > 0) || !Number.isFinite(dMax)) throw Error('Invalid distance limit');
  const q = ['-source=' + TABLE, '-out=' + COLUMNS.map(encodeURIComponent).join(','), '-out.max=unlimited', 'Type=G', 'dL=' + encodeURIComponent('<=' + dMax.toFixed(3)),
    'RAJ2000=' + rect.ra0.toFixed(4) + '..' + rect.ra1.toFixed(4), 'DEJ2000=' + rect.dec0.toFixed(4) + '..' + rect.dec1.toFixed(4)];
  if (absB !== null && absB !== undefined) { if (!Number.isFinite(absB)) throw Error('Invalid magnitude limit'); q.push('BMAG=' + encodeURIComponent('<=' + absB.toFixed(2))); }
  return 'https://' + host + '/viz-bin/votable?' + q.join('&');
}
function recordUrl(host, recno) {
  if (HOSTS.indexOf(host) < 0) throw Error('Host not allowed: ' + String(host));
  if (!Number.isSafeInteger(recno) || recno < 1) throw Error('Invalid record number');
  return 'https://' + host + '/viz-bin/votable?-source=' + TABLE + '&-out.all&recno=' + recno;
}
// The VOTable answer of VizieR (TABLEDATA), read as text: the first TABLE, the names and units of its FIELDs, its rows.
// No XML parser is involved and nothing is expanded except the five predefined entities and numeric references; a
// DOCTYPE or an ENTITY declaration is refused, as for the VOTables imported in scripts/glade-v90.js. An answer without
// rows has the FIELDs and no DATA part.
const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const decode = s => s.indexOf('&') < 0 ? s : s.replace(/&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|lt|gt|amp|quot|apos);/g, (all, e) =>
  e[0] !== '#' ? ENTITIES[e] : String.fromCodePoint(Math.min(0x10FFFF, e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10))));
const attribute = (attrs, key) => { const m = new RegExp('(?:^|\\s)' + key + '\\s*=\\s*"([^"]*)"').exec(attrs); return m ? decode(m[1]) : null; };
function parseTable(text) {
  if (typeof text !== 'string') throw Error('No answer');
  if (/<!DOCTYPE|<!ENTITY/i.test(text) || !/<VOTABLE[\s>]/.test(text)) throw Error('The answer is not a VizieR table');
  const start = text.search(/<TABLE[\s>]/);
  if (start < 0) throw Error('The answer is not a VizieR table');
  const end = text.indexOf('</TABLE>', start), table = end < 0 ? text.slice(start) : text.slice(start, end), names = [], units = [];
  for (const m of table.matchAll(/<FIELD\s([^>]*)>/g)) {
    const name = attribute(m[1], 'name');
    if (name === null) throw Error('The answer is not a VizieR table');
    names.push(name); units.push(attribute(m[1], 'unit') || '');
  }
  if (!names.length) throw Error('The answer is not a VizieR table');
  if (/<(BINARY2?|FITS)[\s>]/.test(table)) throw Error('The answer is a VOTable in a serialization that is not read here');
  const rows = [], data = table.indexOf('<TABLEDATA');
  if (data >= 0) {
    for (const tr of table.slice(data).matchAll(/<TR>([\s\S]*?)<\/TR>/g)) {
      const cells = [];
      for (const td of tr[1].matchAll(/<TD(?:\s[^>]*)?(?:\/>|>([\s\S]*?)<\/TD>)/g)) cells.push(decode(td[1] === undefined ? '' : td[1]).trim());
      if (cells.length === names.length) rows.push(cells);
    }
  }
  return { names, units, rows };
}
const numberOrNull = text => { if (text === '' || text === undefined) return null; const v = Number(text); return Number.isFinite(v) ? v : null; };
// Candidate galaxies of one answer: only rows with a record number, coordinates and a positive distance.
function candidates(table) {
  if (!table.names.length) return { rows: [], rejected: 0 };
  const at = name => { const i = table.names.indexOf(name); if (i < 0) throw Error('The answer lacks the column ' + name); return i; };
  const iRec = at('recno'), iId = at('GLADE+'), iRa = at('RAJ2000'), iDec = at('DEJ2000'), iD = at('dL'), iZ = at('zhelio'), iB = at('Bmag'), iAbs = at('BMAG'), rows = [];
  let rejected = 0;
  for (const c of table.rows) {
    const recno = Number(c[iRec]), ra = numberOrNull(c[iRa]), dec = numberOrNull(c[iDec]), dL = numberOrNull(c[iD]);
    if (!Number.isSafeInteger(recno) || recno < 1 || ra === null || dec === null || !(ra >= 0 && ra < 360) || !(dec >= -90 && dec <= 90) || !(dL > 0)) { rejected++; continue; }
    const id = Number(c[iId]);
    rows.push({ recno, glade: Number.isSafeInteger(id) && id > 0 ? id : null, ra, dec, dL, z: numberOrNull(c[iZ]), bmag: numberOrNull(c[iB]), absB: numberOrNull(c[iAbs]) });
  }
  return { rows, rejected };
}
function tooMany(n, limit) { const e = Error('More than ' + limit.toLocaleString('en-US') + ' candidate galaxies (' + n.toLocaleString('en-US') + ' received so far): the query was stopped.'); e.code = 'too-many-candidates'; return e; }

let preferred = 0;   // index of the host that answered last
async function get(buildUrl, { signal, fetchImpl }) {
  const doFetch = fetchImpl || global.fetch;
  if (typeof doFetch !== 'function') throw Error('This browser cannot make the request (fetch is not available).');
  const failures = [];
  for (let n = 0; n < HOSTS.length; n++) {
    const index = (preferred + n) % HOSTS.length, host = HOSTS[index], controller = typeof AbortController === 'function' ? new AbortController() : null;
    const onAbort = () => controller && controller.abort();
    if (signal) { if (signal.aborted) throw Object.assign(Error('Cancelled'), { name: 'AbortError' }); signal.addEventListener('abort', onAbort, { once: true }); }
    const timer = setTimeout(() => controller && controller.abort(), TIMEOUT_MS);
    try {
      const response = await doFetch(buildUrl(host), { method: 'GET', mode: 'cors', credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', signal: controller ? controller.signal : undefined });
      if (!response.ok) throw Error('HTTP ' + response.status);
      const text = await response.text(), table = parseTable(text);
      preferred = index;
      return { host, table, bytes: text.length };
    } catch (error) {
      if (signal && signal.aborted) throw Object.assign(Error('Cancelled'), { name: 'AbortError' });
      failures.push(host + ': ' + String(error && error.message || error).slice(0, 80));
    } finally { clearTimeout(timer); if (signal) signal.removeEventListener('abort', onAbort); }
  }
  throw Object.assign(Error('VizieR did not answer (' + failures.join('; ') + ').'), { code: 'vizier-unavailable' });
}
// The candidates of a footprint. cells: {order[], pixel[]}; dMax in Mpc; absB: optional limit; progress(done, total, rows).
// With onRows(rows) (awaited, one answer at a time) the candidates are handed over as they arrive and are not kept here;
// without it they are returned in `rows`. Two neighbouring declination strips both contain their common border, so a
// galaxy lying exactly on it is answered twice: it is delivered once.
async function fetchCandidates({ cells, dMax, absB = null, pixelCenter, signal, progress, fetchImpl, onRows, maxRows = MAX_ROWS }) {
  const list = rectangles(cells.order, cells.pixel, pixelCenter);
  if (!list.length) return { rows: [], received: 0, rejected: 0, requests: 0, rectangles: 0, areaDeg2: 0, hosts: [], bytes: 0 };
  if (list.length > MAX_RECTANGLES) throw Error('The footprint of the volume needs ' + list.length + ' sky rectangles: too many for one query.');
  const onBorder = new Set(), hosts = new Set(), collected = onRows ? null : [];
  const border = dec => { const x = (dec + 90) / STRIP_DEG; return Math.abs(x - Math.round(x)) < 1e-9; };   // the strips start at the south pole
  let next = 0, done = 0, received = 0, rejected = 0, bytes = 0, failure = null, delivery = Promise.resolve();
  async function worker() {
    while (!failure && next < list.length) {
      const rect = list[next++];
      try {
        const answer = await get(host => candidateUrl(host, rect, { dMax, absB }), { signal, fetchImpl }), got = candidates(answer.table), fresh = [];
        hosts.add(answer.host); bytes += answer.bytes; rejected += got.rejected;
        for (const row of got.rows) {
          if (border(row.dec)) { if (onBorder.has(row.recno)) continue; onBorder.add(row.recno); }
          fresh.push(row);
        }
        received += fresh.length;
        if (received > maxRows) throw tooMany(received, maxRows);
        if (onRows) { delivery = delivery.then(() => failure ? undefined : onRows(fresh)); await delivery; }
        else for (const row of fresh) collected.push(row);
        done++;
        if (progress) progress(done, list.length, received);
      } catch (error) { failure = failure || error; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, list.length) }, worker));
  if (failure) throw failure;
  return { rows: collected || [], received, rejected, requests: done, rectangles: list.length, areaDeg2: rectangleArea(list), hosts: Array.from(hosts), bytes };
}
// Every column of one galaxy, as VizieR gives them: {fields: [{name, unit}], record: [text]}.
async function fetchRecord(recno, { signal, fetchImpl } = {}) {
  const answer = await get(host => recordUrl(host, recno), { signal, fetchImpl }), t = answer.table;
  if (t.rows.length !== 1) throw Error('VizieR returned ' + t.rows.length + ' rows for record ' + recno);
  return { fields: t.names.map((name, i) => ({ name, unit: t.units[i] || '' })), record: t.rows[0], host: answer.host };
}
global.GrawitaGalaxyRemote = Object.freeze({ HOSTS: HOSTS.slice(), TABLE, COLUMNS: COLUMNS.slice(), MAX_ROWS, rectangles, rectangleArea, candidateUrl, recordUrl, parseTable, candidates, fetchCandidates, fetchRecord });
})(typeof window !== 'undefined' ? window : globalThis);
