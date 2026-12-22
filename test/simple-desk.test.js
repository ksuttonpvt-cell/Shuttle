process.removeAllListeners('warning');
// The simple front desk: on every plan, and where desk staff land when the full front desk isn't in the plan.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { seedTestSite } = require('./helpers');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');

let server; let base; let db;
before(async () => {
  db = seedTestSite(openDb(':memory:'), {});
  ensureAdmin(db, { email: 'boss@sd.test', password: 'adminpass1', name: 'Boss' });
  const app = createApp(db, { publicUrl: 'https://shuttle.test', noTimers: true });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
function client() {
  let c = '';
  return async (p, body, method) => {
    const r = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'), redirect: 'manual', headers: { 'Content-Type': 'application/json', ...(c ? { Cookie: c } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const s = r.headers.get('set-cookie'); if (s) c = s.split(';')[0];
    const type = r.headers.get('content-type') || '';
    return { status: r.status, location: r.headers.get('location'), data: type.includes('json') ? await r.json() : null };
  };
}

test('the simple desk: always there; the full front desk switched off sends desk staff to it', async () => {
  const a = client(); await a('/api/login', { email: 'boss@sd.test', password: 'adminpass1' });
  const desk = (await a('/api/users', { name: 'Deb Desk', email: 'deb@sd.test', role: 'advisor', password: 'deskpass1' })).data.user;
  assert.equal(desk.home, '/advisor');
  const d = client(); await d('/api/login', { email: 'deb@sd.test', password: 'deskpass1' });
  assert.equal((await d('/desk')).status, 200);
  assert.equal((await d('/advisor')).status, 200);
  // Book and cancel the way the simple desk does.
  const ride = (await d('/api/rides', { type: 'dropoff', customer_name: 'Sam Simple', address: '1 Main St', lat: 40.02, lng: -105.25, scheduled_at: new Date().toISOString() })).data.ride;
  assert.ok(ride && ride.id);
  assert.ok((await d('/api/rides?scope=today')).data.rides.some((r) => r.id === ride.id));
  assert.equal((await d(`/api/rides/${ride.id}`, { status: 'cancelled', cancel_reason: 'Booked by mistake' }, 'PATCH')).status, 200);
  // Full front desk off: /advisor goes to /desk, and desk staff's home is the simple desk.
  await a('/api/settings', { features_off: 'advisor' }, 'PATCH');
  const r = await d('/advisor');
  assert.equal(r.status, 302); assert.match(r.location, /\/desk$/);
  assert.equal((await d('/desk')).status, 200);
  assert.equal((await d('/api/me')).data.user.home, '/desk');
  await a('/api/settings', { features_off: '' }, 'PATCH');
});
