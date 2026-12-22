process.removeAllListeners('warning');
// Getting started: the list on a new business's Overview ticks itself off from what's set up.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { seedTestSite } = require('./helpers');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');

let server; let base; let db;
before(async () => {
  db = seedTestSite(openDb(':memory:'), { dealer_address: '' });
  ensureAdmin(db, { email: 'boss@fs.test', password: 'adminpass1', name: 'Boss' });
  const app = createApp(db, { publicUrl: 'https://shuttle.test', noTimers: true });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
function client() {
  let c = '';
  return async (p, body, method) => {
    const r = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'), headers: { 'Content-Type': 'application/json', ...(c ? { Cookie: c } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const s = r.headers.get('set-cookie'); if (s) c = s.split(';')[0];
    return { status: r.status, data: await r.json().catch(() => null) };
  };
}
const step = (fs, k) => fs.steps.find((x) => x.key === k);

test('getting started: ticks itself off, can be marked or hidden, and is gone once set up', async () => {
  const a = client(); await a('/api/login', { email: 'boss@fs.test', password: 'adminpass1' });
  db.prepare('DELETE FROM vehicles').run();
  let fs = (await a('/api/admin/first-steps')).data;
  assert.equal(fs.show, true);
  assert.equal(step(fs, 'place').done, false, 'no address yet');
  assert.equal(step(fs, 'van').done, false);
  assert.equal(step(fs, 'ride').done, false);
  assert.ok(step(fs, 'desk').optional);
  // Set up: address, a van, a driver.
  await a('/api/settings', { dealer_address: '2465 48th Ct, Boulder, CO 80301' }, 'PATCH');
  await a('/api/vehicles', { name: 'Van 1', seats: 7 });
  await a('/api/users', { name: 'Dee Driver', email: 'dee@fs.test', role: 'driver', password: 'drivepass1' });
  fs = (await a('/api/admin/first-steps')).data;
  assert.ok(['place', 'van', 'driver'].every((k) => step(fs, k).done));
  assert.equal(fs.done, 3);
  // Only the QR sign and the desk can be ticked by hand.
  assert.equal((await a('/api/admin/first-steps', { done: 'van' })).status, 400);
  assert.equal((await a('/api/admin/first-steps', { done: '__proto__' })).status, 400);
  fs = (await a('/api/admin/first-steps', { done: 'qr' })).data; assert.equal(step(fs, 'qr').done, true);
  fs = (await a('/api/admin/first-steps', { done: 'desk' })).data; assert.equal(step(fs, 'desk').done, true);
  // Drivers and the desk can't see or change it.
  const d = client(); await d('/api/login', { email: 'dee@fs.test', password: 'drivepass1' });
  assert.equal((await d('/api/admin/first-steps')).status, 403);
  // Hide, and bring back.
  assert.equal((await a('/api/admin/first-steps', { hide: true })).data.show, false);
  assert.equal((await a('/api/admin/first-steps', { hide: false })).data.show, true);
  // A shift and a ride: all done, so it's gone.
  const van = db.prepare('SELECT id FROM vehicles LIMIT 1').get().id;
  await d('/api/driver/shift', { on_duty: true, vehicle_id: van });
  await a('/api/rides', { type: 'pickup', customer_name: 'Test Ride', address: '1 Main St', lat: 40.05, lng: -105.25, scheduled_at: new Date(Date.now() + 3600e3).toISOString() });
  fs = (await a('/api/admin/first-steps')).data;
  assert.equal(fs.done, fs.of); assert.equal(fs.show, false);
});

test('getting started: a busy business never sees it', async () => {
  const a = client(); await a('/api/login', { email: 'boss@fs.test', password: 'adminpass1' });
  db.prepare('DELETE FROM shifts').run();
  assert.equal((await a('/api/admin/first-steps')).data.show, true, 'a step is open again');
  const ins = db.prepare("INSERT INTO rides (type, customer_name, address, lat, lng, scheduled_at, status, created_at, updated_at, completed_at, track_token) VALUES ('pickup', 'Old', '1 Main', 40, -105, ?, 'completed', ?, ?, ?, ?)");
  const t = new Date().toISOString();
  for (let i = 0; i < 20; i++) ins.run(t, t, t, t, `old-${i}`);
  assert.equal((await a('/api/admin/first-steps')).data.show, false);
});
