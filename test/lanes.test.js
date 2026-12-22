process.removeAllListeners('warning');
// Who has what: every driver's rides in order, and the rides nobody has yet.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { seedTestSite } = require('./helpers');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');

const sent = [];
const fakeSms = { configured: true, from: '+13035550100', send: async (to, body) => { sent.push({ to, body }); return { ok: true }; }, checkSignature: () => true };
let server; let base; let db; let app;
before(async () => {
  db = seedTestSite(openDb(':memory:'), { public_requests: '1', features_on: '' });
  ensureAdmin(db, { email: 'boss@lanes.test', password: 'adminpass1', name: 'Boss' });
  app = createApp(db, { publicUrl: 'https://shuttle.test', noTimers: true, sms: fakeSms });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
function client() {
  let c = '';
  return async (p, body, method) => {
    const r = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'), headers: { 'Content-Type': 'application/json', ...(c ? { Cookie: c } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const s = r.headers.get('set-cookie'); if (s) c = s.split(';')[0];
    const type = r.headers.get('content-type') || '';
    return { status: r.status, type, data: type.includes('json') ? await r.json() : null, text: type.includes('json') ? null : await r.text() };
  };
}
const boss = async () => { const a = client(); await a('/api/login', { email: 'boss@lanes.test', password: 'adminpass1' }); return a; };
let made = 0;
async function person(role) {
  const a = await boss(); made++;
  const email = `${role}${made}@lanes.test`;
  const u = (await a('/api/users', { name: `${role === 'driver' ? 'Dee' : 'Ada'} ${role} ${made}`, email, role, password: 'personpw1' })).data.user;
  const c = client(); await c('/api/login', { email, password: 'personpw1' }); return { c, u };
}
const soon = (m = 60) => new Date(Date.now() + m * 60000).toISOString();
const mkRide = async (a, extra = {}) => (await a('/api/rides', { type: 'pickup', customer_name: 'Riley Rider', customer_phone: '303-555-0111', address: '1 Main St', lat: 40.05, lng: -105.25, scheduled_at: soon(), ...extra })).data.ride;
const tick = () => new Promise((r) => setTimeout(r, 30));

test('who has what: each driver with their rides, the waiting rides, and the team line for drivers', async () => {
  const a = await boss();
  const v1 = (await a('/api/vehicles', { name: 'Van L1', seats: 7 })).data.vehicle;
  const v2 = (await a('/api/vehicles', { name: 'Van L2', seats: 7 })).data.vehicle;
  const { c: d1c, u: d1 } = await person('driver'); const { c: d2c, u: d2 } = await person('driver');
  assert.equal((await d1c('/api/driver/shift', { on_duty: true, vehicle_id: v1.id })).status, 200);
  assert.equal((await d2c('/api/driver/shift', { on_duty: true, vehicle_id: v2.id })).status, 200);
  const r1 = await mkRide(a, { customer_name: 'Pat Pickup' });
  const r2 = await mkRide(a, { customer_name: 'Dana Dropoff', type: 'dropoff', scheduled_at: soon(30) });
  const r3 = await mkRide(a, { customer_name: 'Wynn Waiting', scheduled_at: soon(90) });
  await a(`/api/rides/${r1.id}`, { driver_id: d1.id }, 'PATCH');
  await a(`/api/rides/${r2.id}`, { driver_id: d1.id }, 'PATCH');
  const l = (await a('/api/desk/lanes')).data;
  const lane1 = l.drivers.find((d) => d.id === d1.id); const lane2 = l.drivers.find((d) => d.id === d2.id);
  assert.deepEqual(lane1.rides.map((r) => r.id).sort(), [r1.id, r2.id].sort());
  assert.equal(lane1.van, 'Van L1'); assert.equal(lane2.rides.length, 0);
  assert.ok(lane1.rides.every((r) => r.booked_by), 'shows who booked it');
  assert.ok(l.waiting.some((r) => r.id === r3.id) && !l.waiting.some((r) => r.id === r1.id));
  // Drivers can't see the desk board, but get the one-line team summary.
  assert.equal((await d2c('/api/desk/lanes')).status, 403);
  const t = (await d2c('/api/driver/team-line')).data;
  assert.equal(t.team.length, 1, 'everyone else on shift, not yourself');
  assert.equal(t.team[0].rides, 2); assert.equal(t.team[0].van, 'Van L1'); assert.ok(t.waiting >= 1);
  // A driver who ends the shift still holding a ride stays on the board, marked off shift.
  await d2c('/api/driver/shift', { on_duty: false });
  await a(`/api/rides/${r3.id}`, { driver_id: d1.id }, 'PATCH');
  const l2 = (await a('/api/desk/lanes')).data;
  assert.ok(!l2.drivers.some((d) => d.id === d2.id), 'off shift with nothing: gone');
  assert.equal(l2.drivers.find((d) => d.id === d1.id).rides.length, 3);
});
