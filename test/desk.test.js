process.removeAllListeners('warning');
// The BDC / advisor desk board: drivers on shift and what they're doing, rides that need
// attention, and how far along each open ride is.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { seedTestSite } = require('./helpers');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');

let server; let base;
before(async () => {
  const db = seedTestSite(openDb(':memory:'));
  ensureAdmin(db, { email: 'boss@desk.test', password: 'adminpass1', name: 'Boss' });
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

test('desk board: who is doing what, what needs attention, and when the shuttle gets there', async () => {
  const a = client(); await a('/api/login', { email: 'boss@desk.test', password: 'adminpass1' });
  const van = (await a('/api/vehicles', { name: 'Van 1', color: 'White', make_model: 'Toyota Sienna', plate: 'ABC123' })).data.vehicle;
  await a('/api/users', { name: 'Dana Driver', email: 'dana@desk.test', roles: ['driver'], password: 'driverpw123', phone: '720-555-0110' });
  await a('/api/users', { name: 'Bea Desk', email: 'bea@desk.test', roles: ['bdc'], password: 'deskpw1234' });
  const d = client(); const dana = (await d('/api/login', { email: 'dana@desk.test', password: 'driverpw123' })).data.user;
  await d('/api/driver/shift', { on_duty: true, vehicle_id: van.id });
  await d('/api/driver/location', { lat: 40.03, lng: -105.25 });
  const at = (m) => new Date(Date.now() + m * 60000).toISOString();
  const mk = async (name, m) => (await a('/api/rides', { type: 'pickup', customer_name: name, customer_phone: '303-555-0199', address: '1500 Pearl St', lat: 40.018, lng: -105.27, scheduled_at: at(m), passengers: 1 })).data.ride;
  const late = await mk('Pat Late', -20);
  const soon = await mk('Wes Soon', 25);
  const going = await mk('Riley Rider', 10);
  await a(`/api/rides/${going.id}`, { driver_id: dana.id }, 'PATCH');
  await d(`/api/rides/${going.id}`, { status: 'en_route' }, 'PATCH');

  const bea = client(); await bea('/api/login', { email: 'bea@desk.test', password: 'deskpw1234' });
  const b = await bea('/api/desk/board');
  assert.equal(b.status, 200);
  const dd = b.data.drivers.find((x) => x.id === dana.id);
  assert.equal(dd.first, 'Dana');
  assert.equal(dd.vehicle.make_model, 'Toyota Sienna');
  assert.deepEqual([dd.doing.status, dd.doing.customer], ['en_route', 'Riley']);
  assert.equal(dd.rides, 1);
  assert.ok(b.data.attention.late.some((x) => x.ride_id === late.id && x.late_min >= 19), 'late ride');
  assert.ok(b.data.attention.waiting.some((x) => x.ride_id === soon.id), 'no driver yet, due soon');
  assert.ok(!b.data.attention.waiting.some((x) => x.ride_id === late.id), 'a late ride shows once');
  const p = b.data.progress[going.id];
  assert.ok(p.eta && new Date(p.eta) > Date.now(), 'an arrival time for the ride on its way');
  assert.equal(b.data.progress[soon.id].place_in_line != null, true);

  // A customer reply shows up.
  const tok = (await a('/api/rides?scope=open')).data.rides.find((r) => r.id === going.id).track_token;
  await d(`/api/rides/${going.id}/arrived`, {});
  await client()(`/api/public/track/${tok}/reply`, { answer: 'need5' });
  const b2 = (await bea('/api/desk/board')).data;
  assert.ok(b2.attention.said.some((x) => x.ride_id === going.id && /5 more minutes/.test(x.what)));
  assert.equal(b2.drivers[0].doing.arrived, true);

  // Drivers don't get the board.
  assert.equal((await d('/api/desk/board')).status, 403);
});

test('busy meter: each business sets what counts as busy; the bar fills with the wait', async () => {
  const a = client(); await a('/api/login', { email: 'boss@desk.test', password: 'adminpass1' });
  const w0 = (await a('/api/wait')).data;
  assert.deepEqual(w0.levels, { busy: 20, very_busy: 45, full: 60 }, 'defaults: very busy from 45, full at 60');
  assert.equal(w0.pct, Math.min(100, Math.round((w0.wait_min / 60) * 100)));
  assert.equal((await a('/api/settings', { busy_at_min: '2' }, 'PATCH')).status, 400, 'at least 5 minutes');
  // A busy city shuttle: everything counts as very busy and the meter is full.
  await a('/api/settings', { busy_at_min: '5', very_busy_at_min: '5', busy_full_min: '5' }, 'PATCH');
  const w1 = (await a('/api/wait')).data;
  assert.deepEqual([w1.level, w1.full, w1.pct], ['very_busy', true, 100]);
  // A rural shuttle where an hour is normal.
  await a('/api/settings', { busy_at_min: '60', very_busy_at_min: '90', busy_full_min: '120' }, 'PATCH');
  const w2 = (await a('/api/wait')).data;
  assert.equal(w2.level, w2.wait_min < 60 ? 'quiet' : w2.wait_min < 90 ? 'busy' : 'very_busy');
  assert.ok(w2.pct < 100 || w2.wait_min >= 120);
});

test('busy meter: a free van whose phone is hours away counts from the base, not from there', async () => {
  const a = client(); await a('/api/login', { email: 'boss@desk.test', password: 'adminpass1' });
  await a('/api/settings', { busy_at_min: '20', very_busy_at_min: '45', busy_full_min: '60' }, 'PATCH');
  // Clear the other rides so the van is free.
  for (const r of (await a('/api/rides?scope=open')).data.rides) await a(`/api/rides/${r.id}`, { status: 'cancelled', cancel_reason: 'test' }, 'PATCH');
  const d = client(); await d('/api/login', { email: 'dana@desk.test', password: 'driverpw123' });
  await d('/api/driver/location', { lat: 43.5, lng: -108.5 }); // about 250 miles away
  const w = (await a('/api/wait')).data;
  assert.ok(w.wait_min <= 15, `wait was ${w.wait_min} min`);
  assert.equal(w.level, 'quiet');
});
