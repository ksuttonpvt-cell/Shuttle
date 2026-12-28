// Express 5 and Node 24: the pieces that behave differently from before keep working the same.
const { seedTestSite } = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');
const { nodeSupport } = require('../src/nodesupport');

let server; let base; let cookie = '';
before(async () => {
  const db = seedTestSite(openDb(':memory:'));
  ensureAdmin(db, { email: 'admin@test.local', password: 'adminpass1', name: 'Admin' });
  const app = createApp(db, { publicUrl: 'https://shuttle.test', noTimers: true });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
  const r = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'admin@test.local', password: 'adminpass1' }) });
  cookie = (r.headers.get('set-cookie') || '').split(';')[0];
});
after(() => server.close());

test('a request with no body gets a plain answer, never a server error', async () => {
  for (const [method, path] of [['POST', '/api/login'], ['POST', '/api/rides'], ['PATCH', '/api/settings']]) {
    const r = await fetch(base + path, { method, headers: { Cookie: cookie } }); // no body, no Content-Type
    assert.ok(r.status < 500, `${method} ${path}: ${r.status}`);
  }
  const r = await fetch(`${base}/api/login`, { method: 'POST', body: 'not json at all', headers: { 'Content-Type': 'text/plain' } });
  assert.ok(r.status >= 400 && r.status < 500, String(r.status));
});

test('logo routes take only logo and logo-light; other words fall through to their own routes or Not found', async () => {
  const del = (slot) => fetch(`${base}/api/brand/${slot}`, { method: 'DELETE', headers: { Cookie: cookie } });
  assert.equal((await del('logo')).status, 200);
  assert.equal((await del('logo-light')).status, 200);
  assert.equal((await del('nonsense')).status, 404);
  const parts = await fetch(`${base}/api/parts/help/1/maybe`, { method: 'POST', headers: { Cookie: cookie } });
  assert.ok([403, 404].includes(parts.status), String(parts.status)); // Parts is off on the test business, or Not found
});

test('the Server page says how long this PC\'s Node.js gets security updates', () => {
  assert.equal(nodeSupport('24.1.0', new Date('2026-12-28')).ok, true);
  const soon = nodeSupport('22.13.0', new Date('2026-12-28'));
  assert.equal(soon.ok, null);
  assert.match(soon.note, /until April 30, 2027 \(123 days\)\. Install Node 24 LTS/);
  assert.equal(nodeSupport('22.13.0', new Date('2027-05-01')).ok, false);
  assert.match(nodeSupport('24.1.0', new Date('2028-05-01')).note, /Install Node 26 LTS/);
  assert.equal(nodeSupport('25.0.0').ok, null);
});
