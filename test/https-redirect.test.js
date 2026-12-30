process.removeAllListeners('warning');
// Visits through Cloudflare on plain http move to https (so a password is never typed into an
// unencrypted page); other websites can't frame staff pages; the server doesn't name its software.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { seedTestSite } = require('./helpers');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');
const { createBus } = require('../src/cluster');
const { createSite } = require('../src/frontdoor');

let server; let port; let dataDir;
before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'https-'));
  const homeDb = seedTestSite(openDb(path.join(dataDir, 'shuttle.db')));
  ensureAdmin(homeDb, { email: 'boss@home.test', password: 'home-pass-1', name: 'Boss' });
  const site = createSite({ db: homeDb, dataDir, domain: 'turaslubtha.com', bus: createBus(), openDb, createApp,
    homeOpts: { noTimers: true, superEmail: 'boss@home.test', publicUrl: 'https://shuttle.test' }, businessOpts: () => ({ noTimers: true }), homeUrl: () => 'https://shuttle.test' });
  await new Promise((r) => { server = http.createServer(site.handler).listen(0, r); });
  port = server.address().port;
});
after(() => { server.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

const get = (p, host, headers = {}, method = 'GET') => new Promise((resolve, reject) => {
  const req = http.request({ port, path: p, method, headers: { host, ...headers } }, (res) => { res.resume(); res.on('end', () => resolve(res)); });
  req.on('error', reject); req.end();
});
const HTTP = { 'cf-visitor': '{"scheme":"http"}' };
const HTTPS = { 'cf-visitor': '{"scheme":"https"}' };

test('a page visit on http through Cloudflare moves to the same address on https', async () => {
  const r = await get('/shuttle/login?x=1', 'turaslubtha.com', HTTP);
  assert.equal(r.statusCode, 301);
  assert.equal(r.headers.location, 'https://turaslubtha.com/shuttle/login?x=1');
  const s = await get('/login', 'shuttle.test', HTTP);
  assert.equal(s.headers.location, 'https://shuttle.test/login');
});

test('https visits, and visits on the PC itself, are not moved', async () => {
  const s = await get('/login', 'shuttle.test', HTTPS);
  assert.notEqual(s.statusCode, 301);
  assert.match(s.headers['strict-transport-security'] || '', /max-age=\d+/);
  const local = await get('/login', 'localhost');
  assert.notEqual(local.statusCode, 301);
  assert.equal(local.headers['strict-transport-security'], undefined);
});

test('a form sent on http is not redirected (it would lose what was sent)', async () => {
  const r = await get('/api/logout', 'shuttle.test', HTTP, 'POST');
  assert.notEqual(r.statusCode, 301);
});

test('staff pages refuse other sites\' frames; customer pages can still be framed', async () => {
  for (const p of ['/login', '/desk', '/admin']) assert.equal((await get(p, 'shuttle.test', HTTPS)).headers['x-frame-options'], 'SAMEORIGIN', p);
  for (const p of ['/request', '/t/ABCD2345']) assert.equal((await get(p, 'shuttle.test', HTTPS)).headers['x-frame-options'], undefined, p);
  assert.equal((await get('/login', 'shuttle.test', HTTPS)).headers['x-powered-by'], undefined);
});
