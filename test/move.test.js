process.removeAllListeners('warning');
const { seedTestSite } = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');

// "Change time" on the tracking page: customers move their own ride inside the shuttle hours.
let server; let base; let db;
before(async () => {
  db = seedTestSite(openDb(':memory:'));
  // Shuttle hours all day, every day, so the test works at any hour.
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('kiosk_config', JSON.stringify({ pick_open: '00:00', pick_close: '23:30', pick_days: [0, 1, 2, 3, 4, 5, 6], pick_step: 30, pick_lead: 30 }));
  ensureAdmin(db, { email: 'boss@move.test', password: 'adminpass1', name: 'Ken' });
  const app = createApp(db, { publicUrl: 'https://shuttle.test', noTimers: true, restart: () => {} });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
function client() {
  let cookie = '';
  return async (p, { method, body } = {}) => {
    const res = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'), headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    return { status: res.status, data: await res.json().catch(() => null) };
  };
}

test('change time: slots inside shuttle hours, the move, the driver let go on a big move, limits, switch', async () => {
  const a = client(); await a('/api/login', { body: { email: 'boss@move.test', password: 'adminpass1' } });
  const sam = (await a('/api/users', { body: { name: 'Sam Driver', email: 'sam@move.test', roles: ['driver'], password: 'password123' } })).data.user;
  const ride = (await a('/api/rides', { body: { type: 'pickup', customer_name: 'Pat Rider', customer_phone: '(303) 555-0142', address: '1 Main St', lat: 40.01, lng: -105.27, scheduled_at: new Date(Date.now() + 2 * 3600000).toISOString(), passengers: 1 } })).data.ride;
  await a(`/api/rides/${ride.id}`, { method: 'PATCH', body: { driver_id: sam.id } });
  const pub = client(); const T = `/api/public/track/${ride.track_token}`;

  assert.equal((await pub(T)).data.can_move, true);
  const s = (await pub(`${T}/move`)).data;
  assert.ok(s.days.length >= 2 && s.days[0].slots.length > 0, 'open times listed');
  const all = s.days.flatMap((d) => d.slots);
  assert.ok(all.every((t) => new Date(t) > new Date(Date.now() + 29 * 60000)), 'not too soon');

  // Only listed times.
  assert.equal((await pub(`${T}/move`, { body: { scheduled_at: new Date(Date.now() + 3 * 86400000 + 7 * 60000).toISOString() } })).status, 400);
  assert.equal((await pub(`${T}/move`, { body: { scheduled_at: 'nope' } })).status, 400);

  // A big move: the time changes, the driver is let go so it's offered again, the desk sees a note.
  // Any listed time well over half an hour from the ride (the first slot of a day can be close to it late at night).
  const later = all.find((t) => Math.abs(new Date(t) - new Date(ride.scheduled_at)) > 3 * 3600000);
  const m = await pub(`${T}/move`, { body: { scheduled_at: later } });
  assert.equal(m.status, 200, JSON.stringify(m.data));
  assert.match(m.data.message, /^Done\. Your ride is now/);
  const after1 = (await a('/api/rides')).data.rides.find((r) => r.id === ride.id);
  assert.equal(new Date(after1.scheduled_at).toISOString(), later);
  assert.equal(after1.driver_id, null); assert.equal(after1.status, 'requested');
  assert.match(after1.notes, /Customer moved the ride from/);

  // A small move keeps the driver.
  await a(`/api/rides/${ride.id}`, { method: 'PATCH', body: { driver_id: sam.id } });
  const next = all.find((t) => new Date(t) > new Date(later) && new Date(t) - new Date(later) <= 30 * 60000);
  assert.equal((await pub(`${T}/move`, { body: { scheduled_at: next } })).status, 200);
  const after2 = (await a('/api/rides')).data.rides.find((r) => r.id === ride.id);
  assert.equal(after2.driver_id, sam.id, 'half an hour or less keeps the driver');
  assert.equal((await pub(`${T}/move`, { body: { scheduled_at: next } })).status, 400, 'same time');

  // Three moves a day, then call us.
  assert.equal((await pub(`${T}/move`, { body: { scheduled_at: all[all.indexOf(later) + 3] } })).status, 200);
  assert.equal((await pub(`${T}/move`, { body: { scheduled_at: all[all.indexOf(later) + 5] } })).status, 429);

  // Not once the driver has set off.
  const r2 = (await a('/api/rides', { body: { type: 'pickup', customer_name: 'Lee Long', customer_phone: '(303) 555-0143', address: '2 Main St', lat: 40.01, lng: -105.27, scheduled_at: new Date(Date.now() + 3600000).toISOString(), passengers: 1 } })).data.ride;
  await a(`/api/rides/${r2.id}`, { method: 'PATCH', body: { driver_id: sam.id, status: 'en_route' } });
  assert.equal((await pub(`/api/public/track/${r2.track_token}`)).data.can_move, false);
  assert.equal((await pub(`/api/public/track/${r2.track_token}/move`)).status, 409);

  // Its own switch.
  const r3 = (await a('/api/rides', { body: { type: 'pickup', customer_name: 'Kim Short', customer_phone: '(303) 555-0144', address: '3 Main St', lat: 40.01, lng: -105.27, scheduled_at: new Date(Date.now() + 3600000).toISOString(), passengers: 1 } })).data.ride;
  assert.equal((await a('/api/settings', { method: 'PATCH', body: { features_off: 'move' } })).status, 200);
  assert.equal((await pub(`/api/public/track/${r3.track_token}`)).data.can_move, false);
  assert.equal((await pub(`/api/public/track/${r3.track_token}/move`)).status, 403);
  assert.equal((await pub(`/api/public/track/${r3.track_token}`)).data.can_change, true, 'running late and cancel still work');
});
