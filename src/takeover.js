// Takeover: a second copy of the shuttle (a free cloud server) that keeps a fresh copy of every
// database and takes over the web address when the shuttle PC stops answering, then hands it
// back when the PC returns.
//
// Two machines, each with its own private address and its own Cloudflare tunnel:
//   home   the shuttle PC            e.g. pc.turaslubtha.com      (prefers to be in charge)
//   cloud  the backup server         e.g. backup.turaslubtha.com
// The public addresses (turaslubtha.com, *.turaslubtha.com, ...) are DNS records that point at
// one tunnel or the other. Whichever tunnel they point at is in charge: the DNS record is the one
// place that decides, so the two machines never both think they're in charge for long.
//
//   In charge (active):  runs the site as usual. Hands out copies of its databases to the other
//                        machine (/_takeover/snapshot). Checks once a minute that the address
//                        still points at it; if the other machine took over, it restarts and
//                        stands by.
//   Standing by:         doesn't run the site. Once a minute it copies the databases that
//                        changed from the machine in charge. If that machine stops answering for
//                        a few minutes (and this one's own internet works), it moves the address
//                        to itself and starts the site from the copy it has.
//   Handing back:        the PC, standing by after an outage, waits until it has been answering
//                        and up to date for a while, then: the backup pauses changes for a moment,
//                        the PC takes the last copy, moves the address back and starts the site.
//
// Settings live in data/takeover.json on each machine (never copied between them):
//   { on, me: 'home'|'cloud', key, cf_token, zone, zone_id, public_name,
//     home: { url, tunnel }, cloud: { url, tunnel }, auto_handback, down_after_min, back_after_min }
// At most about a minute of changes can be lost when the PC goes down without warning.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const CONFIG = 'takeover.json';
const STATE = 'takeover-state.json';
const FREEZE = 'takeover-freeze';
const CF_API = process.env.TAKEOVER_CF_API || 'https://api.cloudflare.com/client/v4'; // (a stand-in Cloudflare for testing)
const ROLES = ['home', 'cloud'];
const other = (me) => (me === 'home' ? 'cloud' : 'home');

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
function writeJson(f, data) { const tmp = `${f}.tmp`; fs.writeFileSync(tmp, JSON.stringify(data, null, 2)); fs.renameSync(tmp, f); }

// ---------- settings ----------
function loadConfig(dataDir) {
  const c = readJson(path.join(dataDir, CONFIG));
  if (!c || !ROLES.includes(c.me)) return null;
  return {
    on: c.on !== false, me: c.me, key: String(c.key || ''), cf_token: String(c.cf_token || ''),
    zone: String(c.zone || ''), zone_id: String(c.zone_id || ''), public_name: String(c.public_name || c.zone || ''),
    home: machineOf(c.home), cloud: machineOf(c.cloud),
    auto_handback: c.auto_handback !== false,
    down_after_min: Math.max(1, Number(c.down_after_min) || 3),
    back_after_min: Math.max(1, Number(c.back_after_min) || 10),
  };
}
// A machine: its private address (url), the name of that address in Cloudflare (stays put when
// the public address moves) and its tunnel.
function machineOf(m = {}) {
  const url = String(m.url || '').replace(/\/+$/, '');
  return { url, name: String(m.name || hostOf(url)).toLowerCase(), tunnel: String(m.tunnel || '').toLowerCase() };
}
const saveConfig = (dataDir, c) => writeJson(path.join(dataDir, CONFIG), c);
// Ready to run: both machines known, a key, and a way to move the address.
const ready = (c) => !!(c && c.on && c.key.length >= 24 && c.cf_token && c.zone_id && c.public_name && c.home.url && c.home.tunnel && c.cloud.url && c.cloud.tunnel);

// The shared key, compared without giving away how much of it matched.
function keyOk(c, given) {
  const a = crypto.createHash('sha256').update(String(c.key)).digest();
  const b = crypto.createHash('sha256').update(String(given || '')).digest();
  return c.key.length >= 24 && crypto.timingSafeEqual(a, b);
}

// ---------- the databases ----------
// Every database this machine serves: the home shuttle, the businesses directory and each business.
function dbFiles(dataDir, homeName = 'shuttle.db') {
  const out = [];
  if (fs.existsSync(path.join(dataDir, homeName))) out.push(homeName);
  if (fs.existsSync(path.join(dataDir, 'directory.db'))) out.push('directory.db');
  const biz = path.join(dataDir, 'businesses');
  let slugs = []; try { slugs = fs.readdirSync(biz); } catch { /* none */ }
  for (const s of slugs.sort()) if (SLUG_RE.test(s) && fs.existsSync(path.join(biz, s, 'shuttle.db'))) out.push(`businesses/${s}/shuttle.db`);
  return out;
}
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
// Only these names are ever written (nothing outside the data folder, whatever the other side sends).
const safeName = (n) => /^[a-z0-9_-]{1,64}\.db$/i.test(n) || (/^businesses\/([^/]+)\/shuttle\.db$/.test(n) && SLUG_RE.test(n.split('/')[1]));

// Changes whenever the database does (the main file or its write-ahead log).
function fingerprint(file) {
  const st = (f) => { try { const s = fs.statSync(f); return `${Math.round(s.mtimeMs)}.${s.size}`; } catch { return '-'; } };
  return `${st(file)}/${st(`${file}-wal`)}`;
}

// A copy of the databases that changed since `have` ({ name: fingerprint }), packed and gzipped:
// one line of JSON ({ files: [{ name, size, fp }], all: [names], at }) then the files' bytes.
function makeSnapshot(dataDir, { have = {}, homeName = 'shuttle.db', clock = Date.now } = {}) {
  const names = dbFiles(dataDir, homeName);
  const files = []; const parts = [];
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'takeover-'));
  try {
    for (const name of names) {
      const file = path.join(dataDir, name);
      const fp = fingerprint(file);
      if (have[name] === fp) continue;
      const copy = path.join(tmpDir, `${files.length}.db`);
      const db = new DatabaseSync(file);
      try { db.exec('PRAGMA busy_timeout = 5000'); db.prepare('VACUUM INTO ?').run(copy); } finally { db.close(); }
      const buf = fs.readFileSync(copy);
      files.push({ name, size: buf.length, fp }); parts.push(buf);
    }
  } finally { fs.rmSync(tmpDir, { recursive: true, force: true }); }
  const head = Buffer.from(`${JSON.stringify({ files, all: names, at: new Date(clock()).toISOString() })}\n`);
  return { body: zlib.gzipSync(Buffer.concat([head, ...parts]), { level: 6 }), files: files.map((f) => f.name), all: names };
}

// Puts a snapshot's databases in place (only while the site isn't running here).
// Returns { files: [names written], have: { name: fp } for every database the other side has }.
function applySnapshot(dataDir, body, have = {}) {
  const raw = zlib.gunzipSync(body, { maxOutputLength: 4 * 1024 * 1024 * 1024 });
  const nl = raw.indexOf(10);
  if (nl < 0) throw new Error('The copy was empty.');
  const head = JSON.parse(raw.subarray(0, nl).toString('utf8'));
  let at = nl + 1; const written = [];
  const next = { ...have };
  for (const f of head.files || []) {
    if (!safeName(f.name)) throw new Error(`Unexpected file in the copy: ${f.name}`);
    const bytes = raw.subarray(at, at + f.size); at += f.size;
    if (bytes.length !== f.size || bytes.subarray(0, 16).toString('latin1') !== 'SQLite format 3\u0000') throw new Error(`${f.name} arrived damaged.`);
    const target = path.join(dataDir, f.name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(`${target}.incoming`, bytes);
    for (const x of ['-wal', '-shm']) fs.rmSync(`${target}${x}`, { force: true });
    fs.renameSync(`${target}.incoming`, target);
    next[f.name] = f.fp; written.push(f.name);
  }
  for (const n of Object.keys(next)) if (!(head.all || []).includes(n)) delete next[n];
  return { files: written, have: next, at: head.at };
}

// ---------- Cloudflare: who has the address, and moving it ----------
function createCloudflare({ token, zoneId, fetchImpl = fetch }) {
  async function call(method, p, body) {
    const res = await fetchImpl(`${CF_API}${p}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.success === false) throw new Error(`Cloudflare: ${(data.errors && data.errors[0] && data.errors[0].message) || `HTTP ${res.status}`}`);
    return data.result;
  }
  const target = (tunnel) => `${tunnel}.cfargotunnel.com`;
  return {
    call,
    // The tunnel the public name points at (or null if it isn't a tunnel).
    async holder(name) {
      const recs = await call('GET', `/zones/${zoneId}/dns_records?type=CNAME&name=${encodeURIComponent(name)}`);
      const r = recs && recs[0];
      const m = r && /^([0-9a-f-]{36})\.cfargotunnel\.com$/i.exec(r.content);
      return m ? m[1].toLowerCase() : null;
    },
    // Every record pointing at one tunnel now points at the other (except the machines' own names).
    async move(from, to, keep = []) {
      const recs = await call('GET', `/zones/${zoneId}/dns_records?type=CNAME&per_page=500&content=${encodeURIComponent(target(from))}`);
      const moved = [];
      for (const r of recs || []) {
        if (r.content !== target(from) || keep.includes(r.name)) continue;
        await call('PATCH', `/zones/${zoneId}/dns_records/${r.id}`, { content: target(to) });
        moved.push(r.name);
      }
      return moved;
    },
  };
}
const hostOf = (url) => { try { return new URL(url).hostname.toLowerCase(); } catch { return ''; } };

// Which machine is in charge: the one the public name points at. null when Cloudflare can't be asked.
async function whoIsInCharge(c, cf) {
  const t = await cf.holder(c.public_name);
  if (t && t === c.home.tunnel) return 'home';
  if (t && t === c.cloud.tunnel) return 'cloud';
  return null;
}

// At start: run the site, or stand by? The PC runs the site unless the address is on the backup;
// the backup stands by unless the address is on it.
async function startRole(c, { cf, log = () => {} } = {}) {
  if (!ready(c)) return 'active';
  try {
    const who = await whoIsInCharge(c, cf);
    if (who) return who === c.me ? 'active' : 'standby';
  } catch (e) { log(`Couldn't ask Cloudflare who's in charge (${e.message}).`); }
  return c.me === 'home' ? 'active' : 'standby';
}

// ---------- in charge: the requests the other machine makes ----------
// Wraps the site's request handler. Also pauses changes ("freeze") while handing back.
function createActive({ dataDir, config, homeName = 'shuttle.db', restart = () => {}, cf = null, log = () => {}, clock = Date.now, fetchImpl = fetch }) {
  const c = config;
  const freezeFile = path.join(dataDir, FREEZE);
  let freezeSeen = { at: 0, until: 0 };
  const frozenUntil = () => {
    const t = clock();
    if (t - freezeSeen.at > 500) { freezeSeen = { at: t, until: Number(readJson(freezeFile)) || 0 }; }
    return freezeSeen.until > t ? freezeSeen.until : 0;
  };
  const setFreeze = (until) => { if (until) writeJson(freezeFile, until); else fs.rmSync(freezeFile, { force: true }); freezeSeen = { at: 0, until: 0 }; };
  setFreeze(0); // a pause never outlives a restart
  const send = (res, code, data) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); };

  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = []; let n = 0;
      req.on('data', (d) => { n += d.length; if (n > 1e6) { reject(new Error('too big')); req.destroy(); } else chunks.push(d); });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8'))); req.on('error', reject);
    });
  }

  async function takeoverRequest(req, res) {
    const p = req.url.split('?')[0];
    if (p === '/_takeover/status') return send(res, 200, { role: 'active', me: c.me, frozen: !!frozenUntil() });
    // The backup server's installer, once, with the code shown on the Server page (valid an hour).
    if (p === '/_takeover/join' && req.method === 'POST') {
      let b = {}; try { b = JSON.parse((await readBody(req)) || '{}'); } catch { return send(res, 400, { error: 'Bad request.' }); }
      const raw = readJson(path.join(dataDir, CONFIG)) || {};
      const j = raw.join || {};
      const hash = crypto.createHash('sha256').update(String(b.code || '')).digest('hex');
      if (!j.hash || j.used || clock() > Date.parse(j.expires) || hash.length !== j.hash.length || !crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(j.hash))) {
        log('Someone tried to join as the backup server with a wrong or old code.');
        return send(res, 403, { error: 'That code is wrong, already used or more than an hour old. Make a new one on the Server page.' });
      }
      raw.join = { ...j, used: new Date(clock()).toISOString() }; saveConfig(dataDir, raw);
      log('The backup server picked up its settings.');
      return send(res, 200, forCloud(raw));
    }
    if (!keyOk(c, req.headers['x-takeover-key'])) return send(res, 403, { error: 'Wrong key.' });
    if (req.method !== 'POST') return send(res, 405, { error: 'POST only.' });
    let body = {}; try { body = JSON.parse((await readBody(req)) || '{}'); } catch { return send(res, 400, { error: 'Bad request.' }); }
    if (p === '/_takeover/snapshot') {
      try {
        const snap = makeSnapshot(dataDir, { have: body.have || {}, homeName, clock });
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Takeover-Files': String(snap.files.length) });
        return res.end(snap.body);
      } catch (e) { log(`Copy for the other server failed: ${e.message}`); return send(res, 500, { error: e.message }); }
    }
    // Handing back: pause changes here for up to 2 minutes while the other machine takes the last copy.
    if (p === '/_takeover/freeze') { setFreeze(clock() + 120000); log('Pausing changes while the shuttle PC takes over again.'); return send(res, 200, { ok: true }); }
    if (p === '/_takeover/unfreeze') { setFreeze(0); log('Hand-back didn’t finish; carrying on here.'); return send(res, 200, { ok: true }); }
    // The other machine has the address now: stand by (only if Cloudflare agrees).
    if (p === '/_takeover/stand-down') {
      let who = null; try { who = cf ? await whoIsInCharge(c, cf) : null; } catch { /* can't tell */ }
      if (who !== other(c.me)) return send(res, 409, { error: 'The address still points here.' });
      send(res, 200, { ok: true }); log('The shuttle PC is in charge again. Standing by.');
      setTimeout(restart, 200);
      return undefined;
    }
    return send(res, 404, { error: 'Not found.' });
  }

  // While paused, people see a short "one moment" page instead of making changes that would be lost.
  const pausedPage = '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="15"><title>One moment</title><body style="font:17px system-ui;padding:2rem;max-width:30rem;margin:auto;text-align:center"><h1>One moment…</h1><p>The shuttle is switching servers. This page will reload by itself in a few seconds.</p>';
  function wrap(handler) {
    return (req, res) => {
      if (req.url.startsWith('/_takeover/')) { takeoverRequest(req, res).catch((e) => send(res, 500, { error: e.message })); return; }
      if (frozenUntil()) {
        res.setHeader('Retry-After', '15');
        if (req.url.startsWith('/api/')) return send(res, 503, { error: 'The shuttle is switching servers. Try again in a few seconds.' });
        res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(pausedPage); return undefined;
      }
      return handler(req, res);
    };
  }

  // Once a minute: does the address still point here? If the other machine took it, stand by.
  let timer = null;
  async function check() {
    if (!cf || !ready(c)) return null;
    let who; try { who = await whoIsInCharge(c, cf); } catch (e) { return null; }
    if (who && who !== c.me) { log(`The ${who === 'cloud' ? 'backup server' : 'shuttle PC'} is in charge of the address now. Restarting to stand by.`); restart(); }
    return who;
  }
  return {
    wrap, check, frozen: () => !!frozenUntil(),
    start(everyMs = 60000) { if (!timer && ready(c)) { timer = setInterval(() => { check().catch(() => {}); }, everyMs); timer.unref(); } },
    stop() { clearInterval(timer); timer = null; },
    fetchImpl,
  };
}

// ---------- standing by ----------
// Copies the databases from the machine in charge, watches it, takes over or hands back.
// Resolves when this machine should run the site (the caller restarts into it).
function createStandby({ dataDir, config, cf, port = 0, log = () => {}, clock = Date.now, fetchImpl = fetch, everyMs = 60000 }) {
  const c = config;
  const peer = c[other(c.me)];
  const stateFile = path.join(dataDir, STATE);
  let state = readJson(stateFile) || {};
  if (state.from !== other(c.me)) state = { from: other(c.me), have: {} }; // copies came from the other way round: start fresh
  const saveState = () => writeJson(stateFile, state);
  const status = { role: 'standby', me: c.me, synced_at: state.synced_at || null, last_error: null, peer_down_since: null, peer_up_since: null, files: 0 };
  let server = null; let timer = null; let busy = false; let done; const finished = new Promise((r) => { done = r; });

  const headers = { 'x-takeover-key': c.key, 'Content-Type': 'application/json' };
  async function post(p, body = {}, ms = 120000) {
    const res = await fetchImpl(`${peer.url}${p}`, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(ms) });
    if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(d.error || `HTTP ${res.status}`); }
    return res;
  }
  async function peerStatus() {
    const res = await fetchImpl(`${peer.url}/_takeover/status`, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }
  async function sync() {
    const res = await post('/_takeover/snapshot', { have: state.have || {} });
    const got = applySnapshot(dataDir, Buffer.from(await res.arrayBuffer()), state.have || {});
    state.have = got.have; state.synced_at = new Date(clock()).toISOString(); saveState();
    status.synced_at = state.synced_at; status.files = Object.keys(state.have).length;
    if (got.files.length) log(`Copied ${got.files.length} database${got.files.length === 1 ? '' : 's'} from the ${c.me === 'home' ? 'backup server' : 'shuttle PC'}.`);
    return got;
  }
  // This machine's own internet works (so "the other one doesn't answer" means it's really down).
  async function online() { try { await cf.call('GET', `/zones/${c.zone_id}`); return true; } catch { return false; } }
  const keep = () => [c.home.name, c.cloud.name];

  async function takeOver(why) {
    const moved = await cf.move(peer.tunnel, c[c.me].tunnel, keep());
    log(`${why} Moved the address here (${moved.join(', ') || 'nothing to move'}); starting the site.`);
    status.role = 'starting';
    return finish('active');
  }
  function finish(role) {
    clearInterval(timer); timer = null;
    if (server) { server.close(() => done(role)); server.closeAllConnections?.(); } else done(role);
    return role;
  }

  async function tick() {
    if (busy || status.role !== 'standby') return null;
    busy = true;
    try {
      const t = clock();
      // Someone (the other machine, or a person in Cloudflare) already put the address here.
      let who = null; try { who = await whoIsInCharge(c, cf); } catch { /* ask again next time */ }
      if (who === c.me) { log('The address points here: starting the site.'); return finish('active'); }
      let peerUp = false; let peerActive = false;
      try { const s = await peerStatus(); peerUp = true; peerActive = s.role === 'active'; } catch (e) { status.last_error = `The other server didn't answer: ${e.message}`; }
      if (peerUp && peerActive) {
        status.peer_down_since = null; status.peer_up_since = status.peer_up_since || t;
        try { await sync(); status.last_error = null; } catch (e) { status.last_error = `Copy failed: ${e.message}`; }
        // The PC hands itself the address back once it has been fine for a while.
        if (c.me === 'home' && c.auto_handback && who === 'cloud' && !status.last_error && t - status.peer_up_since >= c.back_after_min * 60000) return await handBack();
        return 'synced';
      }
      status.peer_up_since = null;
      status.peer_down_since = status.peer_down_since || t;
      if (t - status.peer_down_since < c.down_after_min * 60000) return 'waiting';
      if (who !== other(c.me)) return 'waiting'; // only take over from the machine that has it
      if (!(await online())) { status.last_error = 'This server can’t reach the internet either, so it isn’t taking over.'; return 'offline'; }
      return await takeOver(`The ${c.me === 'home' ? 'backup server' : 'shuttle PC'} hasn't answered for ${Math.round((t - status.peer_down_since) / 60000)} minute${Math.round((t - status.peer_down_since) / 60000) === 1 ? '' : 's'}.`);
    } finally { busy = false; }
  }

  // The PC takes the address back: pause the backup, take the last copy, move the address, start.
  async function handBack() {
    log('The backup server has been running the shuttle; taking it back now.');
    try {
      await post('/_takeover/freeze');
      await sync();
      await cf.move(peer.tunnel, c[c.me].tunnel, keep());
    } catch (e) {
      status.last_error = `Hand-back didn't finish: ${e.message}`; log(status.last_error);
      try { await post('/_takeover/unfreeze'); } catch { /* it unpauses by itself after 2 minutes */ }
      status.peer_up_since = clock(); // try again after another wait
      return 'handback-failed';
    }
    try { await post('/_takeover/stand-down', {}, 15000); } catch (e) { log(`The backup server will notice by itself (${e.message}).`); }
    return finish('active');
  }

  // A tiny page while standing by: the other machine and the Server page can see how it's doing.
  function handler(req, res) {
    const p = req.url.split('?')[0];
    if (p === '/_takeover/status' || p === '/healthz') { res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify({ ...status, ok: true })); return; }
    res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Retry-After': '30' });
    res.end(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Standing by</title><body style="font:17px system-ui;padding:2rem;max-width:30rem;margin:auto"><h1>Standing by</h1><p>This is the ${c.me === 'home' ? 'shuttle PC' : 'backup server'}. The other one is running the shuttle right now; this one keeps a fresh copy and takes over if it's needed.</p><p class="small">Last copy: ${esc(status.synced_at || 'not yet')}</p>`);
  }
  const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

  return {
    status, tick, sync, handler, finished,
    start() {
      if (port) server = http.createServer(handler).listen(port);
      log(`Standing by as the ${c.me === 'home' ? 'shuttle PC' : 'backup server'}; copying from ${peer.url} every ${Math.round(everyMs / 1000)} seconds.`);
      const run = () => tick().catch((e) => { status.last_error = e.message; log(`Standby check failed: ${e.message}`); });
      run(); timer = setInterval(run, everyMs);
      return finished;
    },
  };
}

// ---------- setting it up (from the PC's Server page) ----------
// With a Cloudflare API token (Zone: DNS edit, Zone: read, Account: Cloudflare Tunnel edit):
// finds the zone and the PC's tunnel (the one the public name points at now), makes the backup's
// tunnel ("turas-backup", sends everything to the site on port 3000), gives each machine its own
// name (pc.<domain>, backup.<domain>) and makes sure the PC's tunnel answers its name.
async function setupCloudflare({ token, domain, port = 3000, fetchImpl = fetch, names = { home: 'pc', cloud: 'backup' } }) {
  const api = createCloudflare({ token, zoneId: '', fetchImpl });
  const warnings = [];
  const zones = await api.call('GET', `/zones?name=${encodeURIComponent(domain)}`).catch((e) => { throw new Error(`That Cloudflare key didn't work (${e.message.replace(/^Cloudflare: /, '')}).`); });
  const zone = zones && zones[0];
  if (!zone) throw new Error(`That Cloudflare key can't see ${domain}. Give it access to that domain (Zone Resources).`);
  const acc = zone.account && zone.account.id;
  const cf = createCloudflare({ token, zoneId: zone.id, fetchImpl });
  const homeTunnel = await cf.holder(domain);
  if (!homeTunnel) throw new Error(`${domain} doesn't point at a Cloudflare tunnel, so there's nothing to move. Set up the PC's tunnel first.`);
  // The backup's tunnel (made once; set up again reuses it).
  let tunnels = [];
  try { tunnels = await cf.call('GET', `/accounts/${acc}/cfd_tunnel?name=turas-backup&is_deleted=false`); }
  catch (e) { throw new Error(`The key can't manage tunnels (${e.message.replace(/^Cloudflare: /, '')}). Add the permission Account → Cloudflare Tunnel → Edit.`); }
  let cloud = (tunnels || [])[0];
  if (!cloud) cloud = await cf.call('POST', `/accounts/${acc}/cfd_tunnel`, { name: 'turas-backup', config_src: 'cloudflare' });
  const cloudTunnel = String(cloud.id).toLowerCase();
  if (cloudTunnel === homeTunnel) throw new Error('The PC already uses the tunnel named turas-backup. Rename it in Cloudflare and try again.');
  const tunnelToken = await cf.call('GET', `/accounts/${acc}/cfd_tunnel/${cloudTunnel}/token`);
  await cf.call('PUT', `/accounts/${acc}/cfd_tunnel/${cloudTunnel}/configurations`, { config: { ingress: [{ service: `http://localhost:${port}` }] } });
  const home = { name: `${names.home}.${domain}`, tunnel: homeTunnel };
  const back = { name: `${names.cloud}.${domain}`, tunnel: cloudTunnel };
  // The PC's tunnel has to answer pc.<domain> as well (only when Cloudflare manages its settings).
  try {
    const conf = await cf.call('GET', `/accounts/${acc}/cfd_tunnel/${homeTunnel}/configurations`);
    const ingress = (conf && conf.config && conf.config.ingress) || [];
    const answers = ingress.some((r) => r.hostname === home.name || (!r.hostname && !/^http_status:/.test(r.service)));
    if (!answers && ingress.length) {
      const main = ingress.find((r) => r.hostname === domain) || ingress.find((r) => r.hostname && !/^http_status:/.test(r.service));
      if (!main) warnings.push(`Couldn't tell where the PC's tunnel sends ${domain}; add ${home.name} to it in Cloudflare (Networks → Tunnels → Public hostnames).`);
      else {
        ingress.splice(ingress.length - 1, 0, { hostname: home.name, service: main.service, ...(main.originRequest ? { originRequest: main.originRequest } : {}) });
        await cf.call('PUT', `/accounts/${acc}/cfd_tunnel/${homeTunnel}/configurations`, { config: { ...conf.config, ingress } });
      }
    }
  } catch (e) { warnings.push(`Couldn't check the PC's tunnel settings (${e.message.replace(/^Cloudflare: /, '')}). If ${home.name} doesn't open, add it to the PC's tunnel in Cloudflare (Public hostnames).`); }
  // Each machine's own name.
  for (const m of [home, back]) {
    const want = `${m.tunnel}.cfargotunnel.com`;
    const have = (await cf.call('GET', `/zones/${zone.id}/dns_records?name=${encodeURIComponent(m.name)}`)) || [];
    if (have[0] && have[0].content === want) continue;
    if (have[0]) await cf.call('PATCH', `/zones/${zone.id}/dns_records/${have[0].id}`, { type: 'CNAME', content: want, proxied: true });
    else await cf.call('POST', `/zones/${zone.id}/dns_records`, { type: 'CNAME', name: m.name, content: want, proxied: true, comment: 'Turas Lúbtha takeover (this machine’s own address)' });
  }
  return {
    zone: domain, zone_id: zone.id, public_name: domain, cloud_tunnel_token: tunnelToken, warnings,
    home: { url: `https://${home.name}`, name: home.name, tunnel: home.tunnel },
    cloud: { url: `https://${back.name}`, name: back.name, tunnel: back.tunnel },
  };
}

// The PC's settings as the backup server gets them (its own role, and its tunnel token).
function forCloud(raw) {
  const { join, cloud_tunnel_token: tunnelToken, ...rest } = raw;
  return { config: { ...rest, me: 'cloud' }, tunnel_token: tunnelToken || '' };
}

module.exports = { setupCloudflare, forCloud,  loadConfig, saveConfig, ready, keyOk, dbFiles, fingerprint, makeSnapshot, applySnapshot, createCloudflare, whoIsInCharge, startRole, createActive, createStandby, safeName, CONFIG };
