/* GRAWITA: send a MOC made in this page to a desktop tool through SAMP (SAMP-MOC-01).
 *
 * SAMP is the Virtual Observatory protocol by which astronomy programs on the same computer exchange data. A web page
 * joins through the "Web Profile": a hub listens on this computer at http://localhost:21012/ (Aladin Desktop and TOPCAT
 * include one), and asks the user, in its own window, whether the page may register. The protocol is spoken by
 * sampjs 1.0.3 (third_party/sampjs-1.0.3/samp.js, unmodified), loaded only when a SAMP button is pressed first.
 *
 * What is sent, and to whom. A MOC made in this page exists only in the memory of the browser: it has no address that a
 * desktop program could read, so the messages that carry a URL (coverage.load.moc.fits, table.load.fits: the only ones
 * TOPCAT accepts) cannot be used. The MOC travels inside the message instead, as an Aladin script:
 *     <plane>=cmoc <the MOC in the IVOA ASCII form, "order/cells ...">
 * with the message type script.aladin.send, to every connected tool that declares it (Aladin Desktop). This is what the
 * GWsky application does. The answer of each tool is awaited and reported; a tool that does not take the message is
 * named, with what to do instead (save the FITS file and open it there).
 *
 * Nothing leaves this computer: the only address contacted is the hub on localhost. Nothing is stored; the page
 * unregisters from the hub when it is closed. Texts sent are reduced to 7-bit ASCII, as SAMP requires. */
(function (global) {
'use strict';
const LIBRARY = 'third_party/sampjs-1.0.3/samp.js', APP_NAME = 'GRAWITA Dry Run', MTYPE = 'script.aladin.send';
const WAIT_SECONDS = 120, MAX_SCRIPT_CHARS = 8 * 1024 * 1024, MAX_ORDER = 24;   // order 24: the deepest whose cell numbers are exact in JavaScript
// How long an answer of the hub is awaited (milliseconds). Registration includes the time the user takes to accept the
// page in the window of the hub. sampjs never reports an answer that is not HTTP 200, so every call has its own limit.
const TIMEOUTS = { register: 180000, quick: 20000, send: (WAIT_SECONDS + 15) * 1000 };
const state = { library: null, connection: null, connecting: null };
const message = error => String(error && error.message || error);

/* ---- texts ------------------------------------------------------------------------------------------------------ */
// SAMP strings are 7-bit ASCII without control characters: letters lose their accents, anything else becomes "?".
function ascii(text) {
  return String(text == null ? '' : text).normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[–—−]/g, '-').replace(/·/g, '-')
    .replace(/[^\x20-\x7e]/g, '?');
}
// An Aladin plane name is one word of a script: letters, digits, dots and underscores.
function planeName(name) {
  const word = ascii(name).replace(/[^A-Za-z0-9.]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60);
  return word || 'GRAWITA_MOC';
}
// {order: [cells]} -> "order/a b-c d order/..." (IVOA MOC 2.0, ASCII form): cells in increasing order, runs as ranges.
function mocAscii(json) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw Error('This is not a MOC.');
  const tokens = [];
  for (const order of Object.keys(json).map(Number).sort((a, b) => a - b)) {
    if (!Number.isInteger(order) || order < 0 || order > MAX_ORDER) throw Error('MOC order ' + order + ' cannot be sent.');
    const cells = Array.from(json[order] || []), limit = 12 * Math.pow(4, order), parts = [];
    for (const cell of cells) if (!Number.isSafeInteger(cell) || cell < 0 || cell >= limit) throw Error('The MOC has a cell that is not valid at order ' + order + '.');
    cells.sort((a, b) => a - b);
    for (let i = 0; i < cells.length;) {
      let j = i;
      while (j + 1 < cells.length && cells[j + 1] <= cells[j] + 1) j++;
      parts.push(cells[j] > cells[i] ? cells[i] + '-' + cells[j] : String(cells[i]));
      i = j + 1;
    }
    if (parts.length) { tokens.push(order + '/' + parts[0]); for (let k = 1; k < parts.length; k++) tokens.push(parts[k]); }
  }
  if (!tokens.length) throw Error('The MOC is empty: there is nothing to send.');
  return tokens.join(' ');
}
function mocScript(name, json) {
  const script = planeName(name) + '=cmoc ' + mocAscii(json);
  if (script.length > MAX_SCRIPT_CHARS) throw Error('This MOC has too many cells to be sent in one SAMP message: save it with “FITS” and open the file in the other tool.');
  return script;
}
// The answer of a tool to a message: {ok, warning, text}.
function outcome(response) {
  const status = String(response && response['samp.status'] || ''), error = response && response['samp.error'] || null;
  const text = ascii(error && (error['samp.errortxt'] || error['samp.usertxt'] || error['samp.debugtxt']) || '').slice(0, 240);
  if (status === 'samp.ok') return { ok: true, warning: false, text: '' };
  if (status === 'samp.warning') return { ok: true, warning: true, text: text || 'it answered with a warning' };
  if (status === 'samp.error') return { ok: false, warning: false, text: text || 'it reported an error' };
  return { ok: false, warning: false, text: 'it gave no valid answer' };
}

/* ---- the hub ---------------------------------------------------------------------------------------------------- */
// samp.js is also an npm package: its last line is `module.exports = { samp }`. In a page there is no `module`, so one
// is lent for the time the file runs and taken away afterwards; the library itself is the global `samp` it declares.
function loadLibrary() {
  if (state.library) return state.library;
  state.library = new Promise((resolve, reject) => {
    const usable = lib => lib && typeof lib.register === 'function' && typeof lib.Message === 'function';
    if (usable(global.samp)) { resolve(global.samp); return; }
    const doc = global.document;
    if (!doc || typeof doc.createElement !== 'function') { reject(Error('SAMP needs a web page.')); return; }
    const owned = Object.prototype.hasOwnProperty.call(global, 'module'), previous = global.module, lent = { exports: {} };
    const giveBack = () => { if (global.module !== lent) return; if (owned) global.module = previous; else delete global.module; };
    const script = doc.createElement('script');
    script.src = LIBRARY; script.async = true;
    script.addEventListener('load', () => { giveBack(); const lib = usable(global.samp) ? global.samp : lent.exports.samp; if (usable(lib)) resolve(lib); else reject(Error('The SAMP library was loaded but is not usable.')); });
    script.addEventListener('error', () => { giveBack(); reject(Error('The SAMP library (' + LIBRARY + ') could not be loaded.')); });
    global.module = lent;
    doc.head.appendChild(script);
  });
  state.library.catch(() => { state.library = null; });
  return state.library;
}
const isFault = error => !!error && typeof error === 'object' && 'faultString' in error;
function noHub() {
  const https = global.location && global.location.protocol === 'https:';
  return Object.assign(Error('No SAMP hub answered on this computer. Start Aladin Desktop (it includes a hub, as TOPCAT does) and press SAMP again.' +
    (https ? ' If a hub is running, the browser is keeping this page from it: allow the page to reach programs on this computer when the browser asks, or open the application from a local copy.' : '')), { code: 'no-hub' });
}
// sampjs reports a hub that cannot be reached with an event or a string, and its own mistakes with an Error.
const notReached = error => error instanceof Error ? error : noHub();
// One method of the hub as a promise. Every call has its own error handler (without one sampjs closes the connection) and
// its own time limit.
function call(connection, method, args, limit) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => fail(Object.assign(Error('The SAMP hub did not answer in ' + Math.round((limit || TIMEOUTS.quick) / 1000) + ' seconds.'), { code: 'timeout' })), limit || TIMEOUTS.quick);
    function fail(error) { if (settled) return; settled = true; clearTimeout(timer); reject(isFault(error) ? Object.assign(Error(ascii(error.faultString).slice(0, 240) || 'the hub refused the request'), { code: 'fault' }) : notReached(error)); }
    try { connection[method](args, result => { if (!settled) { settled = true; clearTimeout(timer); resolve(result); } }, fail); } catch (error) { fail(error); }
  });
}
function forget(connection) {
  if (state.connection === connection) state.connection = null;
  try { connection.close(); } catch (error) { /* already closed */ }
}
function connect() {
  if (state.connection && !state.connection.closed) return Promise.resolve(state.connection);
  if (state.connecting) return state.connecting;
  state.connecting = loadLibrary().then(lib => new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => fail(Object.assign(Error('The SAMP hub did not answer in ' + Math.round(TIMEOUTS.register / 1000) + ' seconds: if it showed a request for “' + APP_NAME + '”, accept it and press SAMP again.'), { code: 'timeout' })), TIMEOUTS.register);
    function fail(error) { if (settled) return; settled = true; clearTimeout(timer);
      reject(isFault(error) ? Object.assign(Error('The SAMP hub did not register this page (' + (ascii(error.faultString).slice(0, 160) || 'request refused') + '). Press SAMP again and accept the request in the window of the hub.'), { code: 'refused' }) : notReached(error)); }
    try {
      lib.register(APP_NAME, connection => {
        if (settled) { try { connection.close(); } catch (error) { /* nothing to close */ } return; }
        settled = true; clearTimeout(timer); state.connection = connection;
        const done = () => resolve(connection);
        try { connection.declareMetadata([{ 'samp.name': APP_NAME, 'samp.description.text': 'GRAWITA Dry Run: GW sky maps, survey footprints and MOC regions in the browser' }], done, done); } catch (error) { done(); }
      }, fail);
    } catch (error) { fail(error); }
  })).finally(() => { state.connecting = null; });
  return state.connecting;
}
function disconnect() {
  const connection = state.connection;
  state.connection = null;
  if (connection) { try { connection.close(); } catch (error) { /* the hub is gone */ } }
}
async function clientName(connection, id) {
  try { const meta = await call(connection, 'getMetadata', [id]); return ascii(meta && meta['samp.name'] || id).slice(0, 60) || id; } catch (error) { return ascii(id).slice(0, 60); }
}

/* ---- sending ---------------------------------------------------------------------------------------------------- */
// Sends {name, json} to every connected tool that takes an Aladin script. Resolves {plane, chars, recipients: [{client,
// ok, warning, text}]}; rejects with a message for the user when there is no hub, no permission or no such tool.
async function sendMoc({ name, json }) {
  const script = mocScript(name, json), plane = script.slice(0, script.indexOf('='));
  let connection = await connect(), subscribed;
  try { subscribed = await call(connection, 'getSubscribedClients', [MTYPE]); }
  catch (error) {                                   // the hub was restarted since the page registered: register again, once
    forget(connection);
    connection = await connect();
    subscribed = await call(connection, 'getSubscribedClients', [MTYPE]);
  }
  const ids = Object.keys(subscribed || {});
  if (!ids.length) {
    let others = [];
    try { const all = await call(connection, 'getRegisteredClients', []); for (const id of (Array.isArray(all) ? all : []).slice(0, 12)) { const n = await clientName(connection, id); if (!/^hub$/i.test(n)) others.push(n); } } catch (error) { others = []; }
    throw Object.assign(Error('A SAMP hub is running, but no connected tool takes a MOC sent from a web page: start Aladin Desktop and press SAMP again.' +
      (others.length ? ' Connected now: ' + others.join(', ') + '. Such tools read a MOC only from a file: save it with the FITS button and open it there.' : '')), { code: 'no-recipient' });
  }
  const lib = await loadLibrary(), recipients = [];
  for (const id of ids) {
    const client = await clientName(connection, id);
    try { recipients.push({ client, ...outcome(await call(connection, 'callAndWait', [id, new lib.Message(MTYPE, { script }), String(WAIT_SECONDS)], TIMEOUTS.send)) }); }
    catch (error) { recipients.push({ client, ok: false, warning: false, text: message(error) }); }
  }
  return { plane, chars: script.length, recipients };
}
// One sentence for the result of sendMoc().
function describe(name, result) {
  const good = result.recipients.filter(r => r.ok), bad = result.recipients.filter(r => !r.ok), parts = [];
  if (good.length) parts.push(name + ' sent to ' + good.map(r => r.client).join(', ') + ' as the plane ' + result.plane + (good.some(r => r.warning) ? ' (' + good.filter(r => r.warning).map(r => r.client + ': ' + r.text).join('; ') + ')' : '') + '.');
  for (const r of bad) parts.push(r.client + ' did not take ' + name + ': ' + r.text + '.');
  return { ok: good.length > 0 && !bad.length, partial: good.length > 0 && bad.length > 0, text: parts.join(' ') };
}
// The action of a SAMP button: say(text, type) receives what happens; resolves true when every tool took the MOC.
async function sendFromButton(button, moc, say) {
  if (button && button.getAttribute('aria-busy') === 'true') return false;
  const name = String(moc && moc.name || 'MOC');
  if (button) button.setAttribute('aria-busy', 'true');
  say('Sending ' + name + ' through SAMP… If the hub asks, accept “' + APP_NAME + '” in its window.');
  try {
    const told = describe(name, await sendMoc(moc));
    say(told.text, told.ok ? undefined : 'error');
    return told.ok;
  } catch (error) { say('SAMP: ' + message(error), 'error'); return false; }
  finally { if (button) button.removeAttribute('aria-busy'); }
}
if (typeof global.addEventListener === 'function') global.addEventListener('pagehide', disconnect);
global.GrawitaSamp = Object.freeze({ APP_NAME, MTYPE, LIBRARY, TIMEOUTS, ascii, planeName, mocAscii, mocScript, outcome, describe, sendMoc, sendFromButton, disconnect,
  connected: () => !!(state.connection && !state.connection.closed) });
})(typeof window !== 'undefined' ? window : globalThis);
