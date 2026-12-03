process.removeAllListeners('warning');
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { openDb } = require('../src/db');
const tk = require('../src/takeover');

// Takeover: the backup server keeps a copy of the data, takes the address when the PC goes
// quiet, and hands it back when the PC returns. Cloudflare is faked; the two machines are real
// web servers on this computer.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'takeover-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const HOME_T = '11111111-1111-4111-8111-111111111111';
const CLOUD_T = '22222222-2222-4222-8222-222222222222';
const KEY = 'made-up-shared-key-0123456789abcdef';

// A pretend Cloudflare zone: CNAME records pointing at tunnels.
function fakeCloudflare({ down = () => false } = {}) {
  const recs = [
    { id: 'r1', name: 'shuttle.test', content: `${HOME_T}.cfargotunnel.com` },
    { id: 'r2', name: '*.shuttle.test', content: `${HOME_T}.cfargotunnel.com` },
    { id: 'r3', name: 'pc.shuttle.test', content: `${HOME_T}.cfargotunnel.com` },
    { id: 'r4', name: 'backup.shuttle.test', content: `${CLOUD_T}.cfargotunnel.com` },
    { id: 'r5', name: 'mail.shuttle.test', content: 'mail.example.com' },
  ];
  const calls = [];
  const fetchImpl = async (url, o = {}) => {
    if (down()) throw new Error('offline');
    const u = new URL(url); calls.push(`${o.method || 'GET'} ${u.pathname}`);
    const ok = (result) => ({ ok: true, status: 200, json: async () => ({ success: true, result }) });
    if (/^\/client\/v4\/zones\/z1$/.test(u.pathname)) return ok({ id: 'z1' });
    if (/\/dns_records$/.test(u.pathname)) {
      const name = u.searchParams.get('name'); const content = u.searchParams.get('content');
      return ok(recs.filter((r) => (!name || r.name === name) && (!content || r.content === content)).map((r) => ({ ...r })));
    }
    const m = /\/dns_records\/(\w+)$/.exec(u.pathname);
    if (m && o.method === 'PATCH') { const r = recs.find((x) => x.id === m[1]); r.content = JSON.parse(o.body).content; return ok(r); }
    return { ok: false, status: 404, json: async () => ({ success: false, errors: [{ message: 'not found' }] }) };
  };
  return { recs, calls, fetchImpl, at: (name) => recs.find((r) => r.name === name).content.split('.')[0] };
}

function machine(name, me, urls) {
  const dir = path.join(tmp, name); fs.mkdirSync(dir, { recursive: true });
  const config = { on: true, me, key: KEY, cf_token: 'made-up-token', zone: 'shuttle.test', zone_id: 'z1', public_name: 'shuttle.test',
    home: { url: urls.home, name: 'pc.shuttle.test', tunnel: HOME_T }, cloud: { url: urls.cloud, name: 'backup.shuttle.test', tunnel: CLOUD_T }, down_after_min: 3, back_after_min: 10 };
  tk.saveConfig(dir, config);
  return { dir, config: tk.loadConfig(dir) };
}
// Runs a machine "in charge": its site (a stand-in) wrapped by takeover.
async function runActive(m, cf, clock) {
  let restarted = 0;
  const active = tk.createActive({ dataDir: m.dir, config: m.config, restart: () => { restarted++; }, cf, clock });
  const srv = http.createServer(active.wrap((req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"site":true}'); }));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { active, srv, url: `http://127.0.0.1:${srv.address().port}`, restarts: () => restarted, close: () => new Promise((r) => { srv.close(r); srv.closeAllConnections(); }) };
}
const rows = (file, sql) => { const d = openDb(file); try { return d.prepare(sql).all(); } finally { d.close(); } };

test('snapshots: only changed databases travel, and nothing lands outside the data folder', () => {
  const src = path.join(tmp, 'snap-src'); const dst = path.join(tmp, 'snap-dst');
  fs.mkdirSync(path.join(src, 'businesses', 'harbor'), { recursive: true }); fs.mkdirSync(dst);
  const home = openDb(path.join(src, 'shuttle.db'));
  const biz = openDb(path.join(src, 'businesses', 'harbor', 'shuttle.db'));
  home.prepare("INSERT INTO settings (key, value) VALUES ('dealer_name', 'Pine Valley Motors')").run();
  biz.prepare("INSERT INTO settings (key, value) VALUES ('dealer_name', 'Harbor Hotel')").run();
  fs.mkdirSync(path.join(src, 'businesses', '..hidden'), { recursive: true });

  let s = tk.makeSnapshot(src);
  assert.deepEqual(s.files, ['shuttle.db', 'businesses/harbor/shuttle.db']);
  let got = tk.applySnapshot(dst, s.body);
  assert.deepEqual(got.files, s.files);
  assert.equal(rows(path.join(dst, 'businesses', 'harbor', 'shuttle.db'), "SELECT value FROM settings WHERE key = 'dealer_name'")[0].value, 'Harbor Hotel');
  // Nothing changed: nothing travels.
  s = tk.makeSnapshot(src, { have: got.have });
  assert.deepEqual(s.files, []);
  // One change: just that database.
  biz.prepare("UPDATE settings SET value = 'Harbor Hotel & Spa' WHERE key = 'dealer_name'").run();
  s = tk.makeSnapshot(src, { have: got.have });
  assert.deepEqual(s.files, ['businesses/harbor/shuttle.db']);
  got = tk.applySnapshot(dst, s.body, got.have);
  assert.equal(rows(path.join(dst, 'businesses', 'harbor', 'shuttle.db'), "SELECT value FROM settings WHERE key = 'dealer_name'")[0].value, 'Harbor Hotel & Spa');
  home.close(); biz.close();

  for (const bad of ['../evil.db', 'businesses/../../x/shuttle.db', '/etc/passwd', 'businesses/a/b/shuttle.db', 'notes.txt']) assert.equal(tk.safeName(bad), false, bad);
  const zlib = require('node:zlib');
  const evil = zlib.gzipSync(Buffer.concat([Buffer.from(`${JSON.stringify({ files: [{ name: '../evil.db', size: 4 }], all: [] })}\n`), Buffer.from('abcd')]));
  assert.throws(() => tk.applySnapshot(dst, evil), /Unexpected file/);
  assert.equal(fs.existsSync(path.join(tmp, 'evil.db')), false);
});

test('the PC goes quiet: the backup takes the address and starts; the PC stands by when it wakes', async () => {
  let T = Date.parse('2026-12-03T15:00:00Z'); const clock = () => T;
  const cf = fakeCloudflare();
  const urls = { home: '', cloud: 'http://127.0.0.1:9' };
  const home = machine('pc1', 'home', urls);
  const db = openDb(path.join(home.dir, 'shuttle.db'));
  db.prepare("INSERT INTO settings (key, value) VALUES ('dealer_name', 'Pine Valley Motors')").run();
  const pc = await runActive(home, tk.createCloudflare({ token: 'x', zoneId: 'z1', fetchImpl: cf.fetchImpl }), clock);
  home.config.home.url = pc.url;
  const cloud = machine('cloud1', 'cloud', { home: pc.url, cloud: 'http://127.0.0.1:9' });
  const ccf = tk.createCloudflare({ token: 'x', zoneId: 'z1', fetchImpl: cf.fetchImpl });

  // At start, each machine knows its place from where the address points.
  assert.equal(await tk.startRole(home.config, { cf: ccf }), 'active');
  assert.equal(await tk.startRole(cloud.config, { cf: ccf }), 'standby');
  // The site still works, and the copy requests need the key.
  assert.deepEqual(await (await fetch(`${pc.url}/rides`)).json(), { site: true });
  assert.equal((await fetch(`${pc.url}/_takeover/snapshot`, { method: 'POST', headers: { 'x-takeover-key': 'wrong' }, body: '{}' })).status, 403);

  const logs = [];
  const sb = tk.createStandby({ dataDir: cloud.dir, config: cloud.config, cf: ccf, clock, log: (m) => logs.push(m) });
  assert.equal(await sb.tick(), 'synced');
  assert.equal(rows(path.join(cloud.dir, 'shuttle.db'), "SELECT value FROM settings WHERE key = 'dealer_name'")[0].value, 'Pine Valley Motors');
  assert.ok(sb.status.synced_at);
  db.prepare("INSERT INTO settings (key, value) VALUES ('brand_color', '#123456')").run();
  T += 60000; assert.equal(await sb.tick(), 'synced');
  assert.equal(rows(path.join(cloud.dir, 'shuttle.db'), "SELECT value FROM settings WHERE key = 'brand_color'")[0].value, '#123456');

  // The PC stops answering. A blip isn't an outage: it waits 3 minutes.
  await pc.close();
  T += 60000; assert.equal(await sb.tick(), 'waiting');
  T += 60000; assert.equal(await sb.tick(), 'waiting');
  // The backup's own internet is down too: it doesn't take over.
  let offline = true; const offCf = fakeCloudflare({ down: () => offline });
  offCf.recs.splice(0, offCf.recs.length, ...cf.recs);
  const sb2 = tk.createStandby({ dataDir: cloud.dir, config: cloud.config, cf: tk.createCloudflare({ token: 'x', zoneId: 'z1', fetchImpl: offCf.fetchImpl }), clock });
  sb2.status.peer_down_since = T - 5 * 60000;
  assert.equal(await sb2.tick(), 'waiting', "can't even see who's in charge");
  offline = false;

  T += 2 * 60000;
  assert.equal(await sb.tick(), 'active');
  assert.equal(await sb.finished, 'active');
  assert.equal(cf.at('shuttle.test'), CLOUD_T); assert.equal(cf.at('*.shuttle.test'), CLOUD_T);
  assert.equal(cf.at('pc.shuttle.test'), HOME_T, "the PC's own address stays on the PC");
  assert.equal(cf.recs.find((r) => r.name === 'mail.shuttle.test').content, 'mail.example.com');
  assert.match(logs.at(-1), /hasn't answered for 3 minutes\. Moved the address here \(shuttle\.test, \*\.shuttle\.test\)/);
  assert.equal(await tk.startRole(cloud.config, { cf: ccf }), 'active', 'after its restart the backup runs the site');

  // The PC wakes up still running the site: its once-a-minute check sees the address moved, and it restarts to stand by.
  const pc2 = await runActive(home, ccf, clock);
  assert.equal(await pc2.active.check(), 'cloud');
  assert.equal(pc2.restarts(), 1);
  assert.equal(await tk.startRole(home.config, { cf: ccf }), 'standby');
  await pc2.close(); db.close();
});

test('hand-back: the PC catches up, the backup pauses, the address moves back, the backup stands by', async () => {
  let T = Date.parse('2026-12-03T18:00:00Z'); const clock = () => T;
  const cf = fakeCloudflare();
  for (const r of cf.recs) if (r.name === 'shuttle.test' || r.name === '*.shuttle.test') r.content = `${CLOUD_T}.cfargotunnel.com`;
  const ccf = tk.createCloudflare({ token: 'x', zoneId: 'z1', fetchImpl: cf.fetchImpl });
  // The backup has been running the shuttle; a ride was booked there during the outage.
  const cloud = machine('cloud2', 'cloud', { home: 'http://127.0.0.1:9', cloud: '' });
  const cdb = openDb(path.join(cloud.dir, 'shuttle.db'));
  cdb.prepare("INSERT INTO settings (key, value) VALUES ('booked_during_outage', 'yes')").run();
  const backup = await runActive(cloud, ccf, clock);
  cloud.config.cloud.url = backup.url;
  const home = machine('pc2', 'home', { home: 'http://127.0.0.1:9', cloud: backup.url });
  fs.writeFileSync(path.join(home.dir, 'shuttle.db'), 'old data from before the outage');
  assert.equal(await tk.startRole(home.config, { cf: ccf }), 'standby');

  const logs = [];
  const sb = tk.createStandby({ dataDir: home.dir, config: home.config, cf: ccf, clock, log: (m) => logs.push(m) });
  assert.equal(await sb.tick(), 'synced');
  assert.equal(rows(path.join(home.dir, 'shuttle.db'), "SELECT value FROM settings WHERE key = 'booked_during_outage'")[0].value, 'yes');
  // Waits until the PC has been fine for 10 minutes.
  T += 5 * 60000; assert.equal(await sb.tick(), 'synced');
  assert.equal(cf.at('shuttle.test'), CLOUD_T);
  cdb.prepare("INSERT INTO settings (key, value) VALUES ('last_minute', 'kept')").run();
  T += 5 * 60000;
  assert.equal(await sb.tick(), 'active');
  assert.equal(cf.at('shuttle.test'), HOME_T); assert.equal(cf.at('*.shuttle.test'), HOME_T);
  assert.equal(cf.at('backup.shuttle.test'), CLOUD_T, "the backup's own address stays");
  assert.equal(rows(path.join(home.dir, 'shuttle.db'), "SELECT value FROM settings WHERE key = 'last_minute'")[0].value, 'kept', 'the last change came along');
  // The backup paused changes, then was told to stand by (and agreed, because Cloudflare says so).
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(backup.restarts(), 1);
  const paused = await fetch(`${backup.url}/rides`);
  assert.equal(paused.status, 503); assert.match(await paused.text(), /switching servers/);
  assert.equal((await fetch(`${backup.url}/api/rides`)).status, 503);
  assert.ok(logs.some((m) => /taking it back now/.test(m)));
  await backup.close(); cdb.close();
});

test('the machine in charge refuses to stand down while the address still points at it', async () => {
  const cf = fakeCloudflare();
  const ccf = tk.createCloudflare({ token: 'x', zoneId: 'z1', fetchImpl: cf.fetchImpl });
  const home = machine('pc3', 'home', { home: 'http://127.0.0.1:9', cloud: 'http://127.0.0.1:9' });
  const pc = await runActive(home, ccf, Date.now);
  const r = await fetch(`${pc.url}/_takeover/stand-down`, { method: 'POST', headers: { 'x-takeover-key': KEY }, body: '{}' });
  assert.equal(r.status, 409);
  assert.equal(pc.restarts(), 0);
  // Not set up (no key, no Cloudflare): it just runs as it always has.
  assert.equal(tk.ready({ ...home.config, key: 'short' }), false);
  assert.equal(await tk.startRole({ ...home.config, cf_token: '' }), 'active');
  await pc.close();
});

// A fuller pretend Cloudflare account for setting up: zones, tunnels and their settings.
function fakeAccount() {
  const cf = fakeCloudflare();
  cf.recs.splice(cf.recs.findIndex((r) => r.name === 'pc.shuttle.test'), 1);
  cf.recs.splice(cf.recs.findIndex((r) => r.name === 'backup.shuttle.test'), 1);
  const tunnels = []; const configs = { [HOME_T]: { ingress: [{ hostname: 'shuttle.test', service: 'http://localhost:3000' }, { hostname: '*.shuttle.test', service: 'http://localhost:3000' }, { service: 'http_status:404' }] } };
  const base = cf.fetchImpl;
  cf.fetchImpl = async (url, o = {}) => {
    const u = new URL(url); const method = o.method || 'GET';
    const ok = (result) => ({ ok: true, status: 200, json: async () => ({ success: true, result }) });
    if (u.pathname === '/client/v4/zones') return ok(u.searchParams.get('name') === 'shuttle.test' ? [{ id: 'z1', name: 'shuttle.test', account: { id: 'acc1' } }] : []);
    let m = /\/accounts\/acc1\/cfd_tunnel$/.exec(u.pathname);
    if (m && method === 'GET') return ok(tunnels.filter((t) => t.name === u.searchParams.get('name')));
    if (m && method === 'POST') { const t = { id: CLOUD_T, name: JSON.parse(o.body).name }; tunnels.push(t); return ok(t); }
    if (/\/cfd_tunnel\/[\w-]+\/token$/.test(u.pathname)) return ok('eyJhIjoiYWNjMSIsInQiOiIyMjIyIiwicyI6Im1hZGUtdXAifQ==');
    m = /\/cfd_tunnel\/([\w-]+)\/configurations$/.exec(u.pathname);
    if (m && method === 'GET') return configs[m[1]] ? ok({ config: configs[m[1]] }) : { ok: false, status: 404, json: async () => ({ success: false, errors: [{ message: 'no config' }] }) };
    if (m && method === 'PUT') { configs[m[1]] = JSON.parse(o.body).config; return ok({}); }
    if (/\/dns_records$/.test(u.pathname) && method === 'POST') { const b = JSON.parse(o.body); cf.recs.push({ id: `n${cf.recs.length}`, name: b.name, content: b.content }); return ok(b); }
    return base(url, o);
  };
  return { ...cf, tunnels, configs };
}

test('setting up: Cloudflare gets the backup tunnel and each machine its own name; the backup joins once with its code', async () => {
  const acct = fakeAccount();
  await assert.rejects(tk.setupCloudflare({ token: 't', domain: 'other.test', fetchImpl: acct.fetchImpl }), /can't see other\.test/);
  const made = await tk.setupCloudflare({ token: 't', domain: 'shuttle.test', fetchImpl: acct.fetchImpl });
  assert.equal(made.home.tunnel, HOME_T); assert.equal(made.cloud.tunnel, CLOUD_T);
  assert.equal(made.home.url, 'https://pc.shuttle.test'); assert.equal(made.cloud.url, 'https://backup.shuttle.test');
  assert.equal(acct.at('pc.shuttle.test'), HOME_T); assert.equal(acct.at('backup.shuttle.test'), CLOUD_T);
  assert.deepEqual(acct.configs[CLOUD_T].ingress, [{ service: 'http://localhost:3000' }], 'the backup sends everything to its site');
  assert.deepEqual(acct.configs[HOME_T].ingress.map((r) => r.hostname || r.service), ['shuttle.test', '*.shuttle.test', 'pc.shuttle.test', 'http_status:404'], "the PC's tunnel answers its own name");
  assert.deepEqual(made.warnings, []);
  // Again: nothing doubles up.
  const again = await tk.setupCloudflare({ token: 't', domain: 'shuttle.test', fetchImpl: acct.fetchImpl });
  assert.equal(acct.tunnels.length, 1); assert.equal(acct.recs.filter((r) => r.name === 'pc.shuttle.test').length, 1);
  assert.equal(again.cloud.tunnel, CLOUD_T);

  // The PC keeps the settings and a one-time code; the backup's installer picks them up once.
  const dir = path.join(tmp, 'pc-setup'); fs.mkdirSync(dir);
  const crypto = require('node:crypto');
  const code = 'made-up-code-123';
  tk.saveConfig(dir, { on: true, me: 'home', key: KEY, cf_token: 't', ...made, join: { hash: crypto.createHash('sha256').update(code).digest('hex'), expires: new Date(Date.now() + 3600000).toISOString() } });
  const pc = await runActive({ dir, config: tk.loadConfig(dir) }, tk.createCloudflare({ token: 't', zoneId: 'z1', fetchImpl: acct.fetchImpl }), Date.now);
  const join = (c) => fetch(`${pc.url}/_takeover/join`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: c }) });
  assert.equal((await join('wrong-code-123')).status, 403);
  const r = await join(code); assert.equal(r.status, 200);
  const got = await r.json();
  assert.equal(got.config.me, 'cloud'); assert.equal(got.config.key, KEY); assert.match(got.tunnel_token, /^eyJ/);
  assert.equal(got.config.cloud_tunnel_token, undefined); assert.equal(got.config.join, undefined);
  assert.equal((await join(code)).status, 403, 'only once');
  // What the backup's installer writes is a working setup for it.
  const cdir = path.join(tmp, 'cloud-setup'); fs.mkdirSync(cdir);
  tk.saveConfig(cdir, got.config);
  const c = tk.loadConfig(cdir);
  assert.equal(tk.ready(c), true); assert.equal(c.me, 'cloud'); assert.equal(c.home.name, 'pc.shuttle.test');
  assert.equal(await tk.startRole(c, { cf: tk.createCloudflare({ token: 't', zoneId: 'z1', fetchImpl: acct.fetchImpl }) }), 'standby');
  await pc.close();
});

test('Server page: connect Cloudflare, make the install command, switches', async () => {
  const { createApp, ensureAdmin } = require('../src/app');
  const { createBusinesses } = require('../src/businesses');
  const { seedTestSite } = require('./helpers');
  const acct = fakeAccount();
  const tdir = path.join(tmp, 'app-pc'); fs.mkdirSync(tdir);
  const dir = createBusinesses({ dataDir: path.join(tmp, 'app-data'), openDb, makeApp: () => () => {} });
  const db = seedTestSite(openDb(':memory:'));
  ensureAdmin(db, { email: 'owner@tk.test', password: 'adminpass1', name: 'Kay Owner' });
  const app = createApp(db, { publicUrl: 'https://shuttle.test', noTimers: true, restart: () => {}, businesses: dir, businessDomain: 'shuttle.test', superEmail: 'owner@tk.test',
    releases: { isGit: () => true, latest: () => null, publicKey: () => '' }, takeoverDir: tdir,
    takeoverFetch: async (url, o) => (String(url).startsWith('https://api.cloudflare.com') ? acct.fetchImpl(url, o) : { ok: false, status: 530, json: async () => ({}) }) });
  const server = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (p, { method, body } = {}) => {
    const res = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'), headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  try {
    await call('/api/login', { body: { email: 'owner@tk.test', password: 'adminpass1' } });
    let s = (await call('/api/server/takeover')).data;
    assert.equal(s.available, true); assert.equal(s.set_up, false);
    assert.equal((await call('/api/server/takeover/install', { body: {} })).status, 400, 'Cloudflare first');
    assert.equal((await call('/api/server/takeover/setup', { body: { token: 'no' } })).status, 400);
    const r = await call('/api/server/takeover/setup', { body: { token: 'made-up-cloudflare-token-0123456789' } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.set_up, true); assert.equal(r.data.home, 'pc.shuttle.test'); assert.equal(r.data.cloud, 'backup.shuttle.test');
    assert.match(r.data.backup.error, /530 \(not installed or not running yet\)/);
    const saved = tk.loadConfig(tdir);
    assert.equal(saved.me, 'home'); assert.equal(saved.key.length, 48); assert.equal(tk.ready(saved), true);
    const inst = (await call('/api/server/takeover/install', { body: {} })).data;
    assert.match(inst.command, /install\.sh \| sudo bash -s -- --license tll_\S+ --from https:\/\/shuttle\.test --takeover [A-Za-z0-9_-]{12}$/);
    assert.ok(dir.licenses.list().some((l) => l.name === 'Backup server (takeover)'));
    // A second command replaces the first license.
    await call('/api/server/takeover/install', { body: {} });
    assert.equal(dir.licenses.list().filter((l) => /Backup server/.test(l.name)).length, 1);
    s = (await call('/api/server/takeover', { method: 'PUT', body: { auto_handback: false } })).data;
    assert.equal(s.auto_handback, false);
    s = (await call('/api/server/takeover', { method: 'PUT', body: { on: false } })).data;
    assert.equal(s.on, false); assert.equal(tk.ready(tk.loadConfig(tdir)), false);
    // The secret parts never come back to the page.
    assert.doesNotMatch(JSON.stringify(s), /made-up-cloudflare-token|eyJ/);
  } finally { server.close(); }
});
