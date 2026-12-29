process.removeAllListeners('warning');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { seedTestSite } = require('./helpers');
const { openDb } = require('../src/db');
const { ensureAdmin, createApp } = require('../src/app');
const { createSite } = require('../src/frontdoor');
const { createBus } = require('../src/cluster');
const { cleanUrl } = require('../src/routes/analytics');

const KEY = 'a-made-up-report-key-123';
const asked = []; let down = false;
const reply = (status, data) => ({ status, ok: status < 400, json: async () => data });
const fakeFetch = async (url, o) => {
  asked.push({ url, key: o.headers['X-Report-Token'], redirect: o.redirect });
  if (down) throw new Error('offline');
  if (o.headers['X-Report-Token'] !== KEY) return reply(401, {});
  const n = Number(new URL(url).searchParams.get('days'));
  const day = (i) => new Date(Date.now() - i * 86400000).toLocaleDateString('en-CA', { timeZone: 'America/Denver' });
  return reply(200, {
    funnel: { steps: { landed: 10, prices: 5, priced: 3, form: 2, sent: 1, contact: 1 } }, arrivals: { list: [{ source: 'Google search', visits: 7 }] },
    views: { total: n * 2, devices: { phone: 4, computer: 9 }, byDay: Array.from({ length: n }, (_, i) => ({ date: day(n - 1 - i), views: 2 })), pages: [{ page: 'Website page: Hotel guests', views: 3 }] },
    taps: { list: [{ page: 'Website page: Hotel guests', button: 'start', taps: 2 }] }, requests: { total: 4, vehiclesAskedFor: { RAV4: 2 } },
  });
};
let server; let port; let db; let dir;
before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'analytics-'));
  db = seedTestSite(openDb(':memory:'));
  ensureAdmin(db, { email: 'owner@an.test', password: 'adminpass1', name: 'Owner' });
  const site = createSite({ db, dataDir: dir, domain: 'turaslubtha.com', bus: createBus(), openDb, createApp, homeOpts: { noTimers: true, fetch: fakeFetch } });
  server = http.createServer(site.handler); await new Promise((r) => { server.listen(0, r); }); port = server.address().port;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
function ask(host) {
  let cookie = '';
  return (p, { method = 'GET', body, ua = 'Mozilla/5.0 (iPhone) Mobile', ref = '' } = {}) => new Promise((resolve, reject) => {
    const r = http.request({ port, path: p, method, headers: { Host: host, 'User-Agent': ua, Referer: ref, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) } }, (res) => {
      let t = ''; res.on('data', (d) => { t += d; }); res.on('end', () => { const c = res.headers['set-cookie']; if (c) cookie = c[0].split(';')[0]; let data = null; try { data = JSON.parse(t); } catch { /* a page */ } resolve({ status: res.statusCode, data, text: t }); });
    });
    r.on('error', reject); r.end(body ? JSON.stringify(body) : undefined);
  });
}

test('analytics: presses, steps, sources and the rentals site, for the owner only', async () => {
  const visitor = ask('turaslubtha.com'); const owner = ask('localhost');
  await visitor('/', { ref: 'https://www.google.com/' }); await visitor('/hotel-shuttle.html'); await visitor('/es/hotel-shuttle');
  const count = (body, ua) => visitor('/api/frontdoor/count', { method: 'POST', body, ...(ua ? { ua } : {}) });
  assert.equal((await count({ step: 'visit' })).status, 204);
  await count({ step: 'live' }); await count({ tap: 'demo', page: '/' });
  await count({ tap: 'made-up', page: '/' }); await count({ tap: 'demo', page: '/no-such-page' }); await count({ tap: 'demo', page: { x: 1 } }); // not counted
  await count({ tap: 'demo', page: '/' }, 'Googlebot/2.1');

  assert.equal((await owner('/api/server/analytics')).status, 401);
  assert.equal((await visitor('/analytics')).status, 404, 'not on the public website');
  await owner('/api/login', { method: 'POST', body: { email: 'owner@an.test', password: 'adminpass1' } });
  assert.match((await owner('/analytics')).text, /<h1>Analytics<\/h1>/);
  let d = (await owner('/api/server/analytics?days=7')).data;
  const s = d.sites.shuttle;
  assert.equal(d.list.length, 7); assert.equal(s.views, 3); assert.equal(s.before, null, 'nothing to compare with yet');
  assert.deepEqual(s.sources, [{ name: 'Google', n: 1 }]);
  assert.deepEqual(s.taps, [{ name: 'Book a demo', on: 'Home page', n: 1 }]);
  assert.deepEqual(s.steps.map((x) => x.n), [1, 1, 0, 0, 0, 0]);
  assert.deepEqual(s.interest.list, [{ name: 'Hotels', n: 2 }]);
  assert.deepEqual(s.devices, [{ name: 'phone', n: 3 }]);
  await visitor('/api/frontdoor/demo', { method: 'POST', body: { name: 'Pat', business: 'Test Motors', email: 'pat@an.test' } });
  const withDemo = await owner('/api/server/analytics?days=7');
  assert.equal(withDemo.data.sites.shuttle.leads, 1); assert.equal(withDemo.data.crm.total, 1);
  assert.equal(withDemo.data.crm.stages[0].n, 1); assert.deepEqual(withDemo.data.crm.sources, [{ name: 'Demo request', n: 1 }]);
  assert.ok(!/Test Motors|pat@/.test(withDemo.text), 'counts only, no names');
  assert.equal(d.sites.rentals.needs_key, true); assert.equal(asked.length, 0, 'nothing is asked without a key');

  const put = (body) => owner('/api/server/analytics/rentals', { method: 'PUT', body });
  assert.equal((await put({ key: 'wrong-key-wrong-key' })).status, 400);
  assert.equal((await put({ key: KEY, url: 'http://example.com' })).status, 400);
  assert.equal((await put({ key: KEY })).status, 200);
  let all = await owner('/api/server/analytics?days=7'); d = all.data;
  const r = d.sites.rentals;
  assert.equal(r.views, 14); assert.equal(r.before, 14); assert.equal(r.leads, 4);
  assert.deepEqual(r.taps, [{ name: 'Start your rental', on: 'Hotel guests', n: 2 }]);
  assert.deepEqual(r.interest.list, [{ name: 'RAV4', n: 2 }]);
  assert.ok(!all.text.includes(KEY), 'the key never goes to the page');
  assert.ok(asked.every((a) => a.redirect === 'error'), 'the key is never passed on to another address');
  const n = asked.length; await owner('/api/server/analytics?days=7'); assert.equal(asked.length, n, 'kept for a while');

  // The rentals site is down: the last numbers stay up, with a note.
  db.prepare("UPDATE analytics_store SET at = at - 3600000 WHERE key GLOB 'rentals_[0-9]*'").run(); down = true;
  d = (await owner('/api/server/analytics?days=7')).data;
  assert.equal(d.sites.rentals.views, 14); assert.match(d.sites.rentals.error, /couldn’t be reached/); assert.equal(d.sites.shuttle.views, 3);
});

test('a manager who isn’t the owner can’t see it, and the key only goes to safe addresses', async () => {
  const app = createApp(seedTestSite(openDb(':memory:')), { noTimers: true, business: 'pinevalley' });
  const s = app.listen(0); await new Promise((r) => { s.once('listening', r); });
  assert.equal((await fetch(`http://127.0.0.1:${s.address().port}/analytics`)).status, 404); s.close();
  assert.equal(cleanUrl('https://rentalsaroundtown.com/staff'), 'https://rentalsaroundtown.com');
  assert.equal(cleanUrl('http://localhost:3002'), 'http://localhost:3002');
  for (const bad of ['http://rentalsaroundtown.com', 'ftp://x.com', 'https://a@b.com', 'nope', '']) assert.equal(cleanUrl(bad), null, bad);
});
