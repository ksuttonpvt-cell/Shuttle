// Vans in the shop on set days: out on those days, back by itself after.
process.removeAllListeners('warning');
const { seedTestSite } = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');

let server; let base; let db; let app;
before(async () => {
  db = seedTestSite(openDb(':memory:'));
  ensureAdmin(db, { email: 'admin@van.test', password: 'adminpass1', name: 'Admin' });
  app = createApp(db, { noTimers: true });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
let cookie = '';
const call = async (p, { method, body } = {}) => { const r = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'), headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; return { status: r.status, data: await r.json().catch(() => null) }; };
const day = (n) => { const d = new Date(Date.now() + n * 86400000); return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Denver' }).format(d); };

test('in the shop: dates checked, out today, back after, hand changes win', async () => {
  await call('/api/login', { body: { email: 'admin@van.test', password: 'adminpass1' } });
  const v = (await call('/api/vehicles', { body: { name: 'Van 9', seats: 7 } })).data.vehicle;
  const status = () => db.prepare('SELECT status, out_from, out_auto FROM vehicles WHERE id = ?').get(v.id);
  assert.equal((await call(`/api/vehicles/${v.id}/out`, { method: 'PUT', body: { from: day(2), until: day(1) } })).status, 400);
  assert.equal((await call(`/api/vehicles/${v.id}/out`, { method: 'PUT', body: { from: day(-5), until: day(-2) } })).status, 400);
  // Later: still available today.
  await call(`/api/vehicles/${v.id}/out`, { method: 'PUT', body: { from: day(3), until: day(5), note: 'Brakes' } });
  assert.equal(status().status, 'available');
  // Starting today: out now.
  const r = await call(`/api/vehicles/${v.id}/out`, { method: 'PUT', body: { from: day(0), until: day(2) } });
  assert.equal(r.data.vehicle.status, 'maintenance'); assert.equal(r.data.vehicle.out_auto, 1);
  // The days pass: back by itself.
  db.prepare('UPDATE vehicles SET out_from = ?, out_until = ? WHERE id = ?').run(day(-4), day(-1), v.id);
  assert.equal(app.locals.vanOutTick(), 1);
  assert.deepEqual({ ...status() }, { status: 'available', out_from: null, out_auto: 0 });
  // "It's back now" early.
  await call(`/api/vehicles/${v.id}/out`, { method: 'PUT', body: { from: day(0), until: day(4) } });
  assert.equal(status().status, 'maintenance');
  await call(`/api/vehicles/${v.id}/out`, { method: 'DELETE' });
  assert.equal(status().status, 'available');
  // A van put in maintenance by hand isn't brought back by the dates ending.
  await call(`/api/vehicles/${v.id}`, { method: 'PATCH', body: { status: 'maintenance' } });
  await call(`/api/vehicles/${v.id}/out`, { method: 'PUT', body: { from: day(0), until: day(1) } });
  db.prepare('UPDATE vehicles SET out_until = ? WHERE id = ?').run(day(-1), v.id);
  app.locals.vanOutTick();
  assert.equal(status().status, 'maintenance', 'still in the shop: a manager put it there');
  // Drivers can't change it.
  cookie = '';
  assert.equal((await call(`/api/vehicles/${v.id}/out`, { method: 'DELETE' })).status, 401);
});
