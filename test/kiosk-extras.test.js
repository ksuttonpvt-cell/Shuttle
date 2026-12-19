process.removeAllListeners('warning');
// The lobby kiosk, more: the shuttle board on its welcome screen (first name and initial only),
// "I already booked" check-in with the mobile number (the driver is told), and each tablet's health
// (online, battery, screen) with a heads-up to managers when one goes quiet or runs low.
const { seedTestSite } = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');

const pushes = [];
let server; let base; let db; let app;
before(async () => {
  db = seedTestSite(openDb(':memory:'));
  ensureAdmin(db, { email: 'admin@test.local', password: 'adminpass1', name: 'Admin' });
  app = createApp(db, { noTimers: true, pushSender: async (sub, payload) => { pushes.push(JSON.parse(payload)); return { statusCode: 201 }; },
    geocoder: async () => [{ label: '1500 Pearl St, Boulder', lat: 40.019, lng: -105.274 }] });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

function client() {
  const cookies = {};
  return async (path, { method, body } = {}) => {
    const res = await fetch(base + path, {
      method: method || (body ? 'POST' : 'GET'), redirect: 'manual',
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), Cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ') },
      body: body ? JSON.stringify(body) : undefined,
    });
    for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); cookies[kv.slice(0, i)] = kv.slice(i + 1); }
    return { status: res.status, data: (res.headers.get('content-type') || '').includes('json') ? await res.json() : null };
  };
}

let admin; let tablet; let kioskId; let rideId;
test('the welcome screen’s shuttle board: lobby riders by first name and initial, with how their ride is doing', async () => {
  admin = client(); await admin('/api/login', { body: { email: 'admin@test.local', password: 'adminpass1' } });
  const made = await admin('/api/kiosk/admin/kiosks', { body: { name: 'Service lobby' } });
  kioskId = made.data.kiosk.id;
  tablet = client(); await tablet(`/kiosk/setup?t=${encodeURIComponent(new URL(made.data.setup_url).searchParams.get('t'))}`);
  // The front desk books Riley a drop off (from the dealership) in a few minutes, and a pick up.
  const soon = new Date(Date.now() + 10 * 60000).toISOString();
  const r = await admin('/api/rides', { body: { type: 'dropoff', customer_name: 'Riley Rider Jones', customer_phone: '(303) 555-0142', address: '1500 Pearl St, Boulder', lat: 40.019, lng: -105.274, scheduled_at: soon } });
  assert.equal(r.status, 201, JSON.stringify(r.data)); rideId = r.data.ride.id;
  await admin('/api/rides', { body: { type: 'pickup', customer_name: 'Pat Pickup', customer_phone: '(303) 555-0199', address: '9 Elm St, Boulder', lat: 40.02, lng: -105.27, scheduled_at: soon } });
  const st = (await tablet('/api/kiosk/state')).data;
  assert.deepEqual(st.board.map((x) => [x.name, x.state]), [['Riley J.', 'waiting']], 'drop offs from here only; never a full name');
  assert.ok(!JSON.stringify(st.board).includes('555'), 'no phone numbers');
  assert.ok(!JSON.stringify(st.board).includes('Pearl'), 'no addresses');
  // Switched off: no board.
  await admin('/api/kiosk/admin/config', { method: 'PUT', body: { board: false } });
  assert.equal((await tablet('/api/kiosk/state')).data.board, null);
  await admin('/api/kiosk/admin/config', { method: 'PUT', body: { board: true } });
});

test('“I already booked”: check in with the mobile number; the driver hears; the desk sees it', async () => {
  assert.equal((await tablet('/api/kiosk/checkin/find', { body: { phone: '303 555 0000' } })).data.rides.length, 0);
  const found = await tablet('/api/kiosk/checkin/find', { body: { phone: '303-555-0142' } });
  assert.equal(found.status, 200);
  assert.deepEqual(found.data.rides.map((x) => [x.id, x.name, x.address]), [[rideId, 'Riley', '1500 Pearl St']]);
  assert.equal((await tablet('/api/kiosk/checkin', { body: { phone: '303 555 0199', ride_id: rideId } })).status, 404, 'only with the number it was booked with');
  // A driver has the ride: they get the heads-up.
  await admin('/api/users', { body: { first_name: 'Dana', last_name: 'Driver', email: 'dana.k@test.local', roles: ['driver'], password: 'drivepass11' } });
  const danaId = (await admin('/api/users')).data.users.find((u) => u.email === 'dana.k@test.local').id;
  db.prepare("INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES (?, 'https://push.example/dana', 'k', 'a')").run(danaId);
  await admin(`/api/rides/${rideId}`, { method: 'PATCH', body: { driver_id: danaId } });
  pushes.length = 0;
  const ok = await tablet('/api/kiosk/checkin', { body: { phone: '(303) 555-0142', ride_id: rideId } });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.deepEqual([ok.data.name, ok.data.driver], ['Riley', true]);
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(pushes.some((p) => /Riley is ready in the lobby/.test(p.title)), JSON.stringify(pushes));
  const ride = (await admin('/api/rides?scope=open')).data.rides.find((x) => x.id === rideId);
  assert.ok(ride.checked_in_at); assert.equal(ride.kiosk_checkin, 'Service lobby');
  assert.equal((await tablet('/api/kiosk/state')).data.board[0].checked_in, true, 'the board shows them in the lobby');
  assert.equal((await admin('/api/kiosk/admin')).data.kiosks[0].checkins_today, 1);
  // Not without the kiosk, and not when switched off.
  assert.equal((await client()('/api/kiosk/checkin/find', { body: { phone: '303-555-0142' } })).status, 401);
  await admin('/api/kiosk/admin/config', { method: 'PUT', body: { checkin: false } });
  assert.equal((await tablet('/api/kiosk/checkin/find', { body: { phone: '303-555-0142' } })).status, 403);
});

test('tablet health: online, battery, screen; managers hear when one goes quiet or runs low', async () => {
  assert.equal((await tablet('/api/kiosk/ping', { body: { battery: 64, charging: true, screen: 'on' } })).status, 200);
  let k = (await admin('/api/kiosk/admin')).data.kiosks.find((x) => x.id === kioskId);
  assert.deepEqual([k.online, k.battery, k.charging, k.screen], [true, 64, true, 'on']);
  // Low and unplugged: one heads-up.
  await tablet('/api/kiosk/ping', { body: { battery: 12, charging: false, screen: 'on' } });
  assert.deepEqual(app.locals.checkKiosks().map((x) => x.why), ['battery']);
  assert.deepEqual(app.locals.checkKiosks(), [], 'once only');
  // Quiet for 15 minutes: offline, and one heads-up.
  db.prepare('UPDATE kiosks SET last_seen = ? WHERE id = ?').run(new Date(Date.now() - 15 * 60000).toISOString(), kioskId);
  k = (await admin('/api/kiosk/admin')).data.kiosks.find((x) => x.id === kioskId);
  assert.equal(k.online, false);
  assert.deepEqual(app.locals.checkKiosks().map((x) => x.why), ['quiet']);
  assert.deepEqual(app.locals.checkKiosks(), []);
  // Back: online again, and a later silence warns again.
  await tablet('/api/kiosk/ping', { body: { battery: 80, charging: true } });
  assert.equal((await admin('/api/kiosk/admin')).data.kiosks[0].online, true);
  assert.equal(db.prepare('SELECT quiet_alert_at FROM kiosks WHERE id = ?').get(kioskId).quiet_alert_at, null);
  assert.equal((await client()('/api/kiosk/ping', { body: {} })).status, 401, 'only the kiosk itself');
});

test('Pick me up later: the customer picks a time inside the pick-up hours', async () => {
  // Hours that always have times left (so the test runs at any hour), every day.
  await admin('/api/kiosk/admin/config', { method: 'PUT', body: { pick_time: true, pick_open: '00:00', pick_close: '23:45', pick_step: 15, pick_lead: 30, pick_days: [0, 1, 2, 3, 4, 5, 6], checkin: true } });
  const st = (await tablet('/api/kiosk/state')).data;
  assert.ok(st.pick_slots.length >= 1);
  const first = st.pick_slots[0].slots[0];
  assert.ok(Date.parse(first) >= Date.now() + 29 * 60000, 'at least 30 minutes away');
  const ride = { type: 'pickup', customer_name: 'Lee Later', customer_phone: '(303) 555-0161', address: '1500 Pearl St, Boulder', lat: 40.019, lng: -105.274 };
  assert.equal((await tablet('/api/kiosk/ride', { body: ride })).status, 400, 'a time is needed');
  assert.equal((await tablet('/api/kiosk/ride', { body: { ...ride, pickup_at: new Date(Date.now() + 3 * 60000).toISOString() } })).status, 400, 'not a time from the list');
  const ok = await tablet('/api/kiosk/ride', { body: { ...ride, pickup_at: first } });
  assert.equal(ok.status, 201, JSON.stringify(ok.data));
  assert.equal(ok.data.pickup_at, first);
  const saved = (await admin('/api/rides?scope=open')).data.rides.find((r) => r.id === ok.data.ride_id);
  assert.equal(saved.scheduled_at, first);
  assert.match(saved.notes, /Pick-up time chosen at the kiosk/);
  // Times only inside the hours: a 10:00–11:00 window on no day today… the list follows the settings.
  await admin('/api/kiosk/admin/config', { method: 'PUT', body: { pick_open: '10:00', pick_close: '11:00', pick_step: 30 } });
  const st2 = (await tablet('/api/kiosk/state')).data;
  for (const d of st2.pick_slots) for (const s of d.slots) {
    const hm = new Date(s).toLocaleTimeString('en-GB', { timeZone: 'America/Denver', hour: '2-digit', minute: '2-digit' });
    assert.ok(['10:00', '10:30', '11:00'].includes(hm), hm);
  }
  // Switched off: the old way (two hours ahead, the desk confirms).
  await admin('/api/kiosk/admin/config', { method: 'PUT', body: { pick_time: false } });
  assert.equal((await tablet('/api/kiosk/state')).data.pick_slots, null);
  assert.equal((await tablet('/api/kiosk/ride', { body: ride })).status, 201);
});

test('each day can have its own pick-up hours', async () => {
  await admin('/api/kiosk/admin/config', { method: 'PUT', body: { pick_time: true, pick_step: 60, pick_lead: 15, pick_days: [0, 1, 2, 3, 4, 5, 6],
    pick_hours: [{ open: '10:00', close: '12:00' }, { open: '07:00', close: '18:00' }, { open: '07:00', close: '18:00' }, { open: '07:00', close: '18:00' }, { open: '07:00', close: '18:00' }, { open: '07:00', close: '18:00' }, { open: '08:00', close: '07:00' }] } });
  const { config } = (await admin("/api/kiosk/admin")).data;
  assert.deepEqual(config.pick_hours[0], { open: '10:00', close: '12:00' });
  assert.deepEqual(config.pick_hours[1], { open: '07:00', close: '18:00' });
  // A last time before the first falls back to the everyday hours.
  assert.deepEqual(config.pick_hours[6], { open: config.pick_open, close: config.pick_close });
  // The old way (one set of hours) still works and clears the per-day ones.
  await admin('/api/kiosk/admin/config', { method: 'PUT', body: { pick_open: '09:00', pick_close: '10:00' } });
  const again = (await admin("/api/kiosk/admin")).data.config;
  assert.ok(again.pick_hours.every((h) => h.open === '09:00' && h.close === '10:00'));
});
