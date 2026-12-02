process.removeAllListeners('warning');
// The front desk, more: returning customers (lookup and "same as last time"), "Car ready" (the pick
// up back from where we dropped them, with a text), quick texts, and the texts on a ride.
const { seedTestSite } = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');

const texts = [];
const sms = { configured: true, from: '+13035550100', canCall: false, send: async (to, text) => { texts.push({ to, text }); return { ok: true }; } };
let server; let base; let db;
before(async () => {
  db = seedTestSite(openDb(':memory:'));
  ensureAdmin(db, { email: 'admin@test.local', password: 'adminpass1', name: 'Admin Person' });
  const app = createApp(db, { noTimers: true, sms, geocoder: async () => [{ label: '1500 Pearl St, Boulder', lat: 40.019, lng: -105.274 }] });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

function client() {
  let cookie = '';
  return async (path, { method, body } = {}) => {
    const res = await fetch(base + path, { method: method || (body ? 'POST' : 'GET'), redirect: 'manual',
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), Cookie: cookie }, body: body ? JSON.stringify(body) : undefined });
    const sc = res.headers.getSetCookie().find((c) => c.startsWith('sid=')); if (sc) cookie = sc.split(';')[0];
    return { status: res.status, data: (res.headers.get('content-type') || '').includes('json') ? await res.json() : null };
  };
}
const wait = () => new Promise((r) => setTimeout(r, 40));
const soon = (m) => new Date(Date.now() + m * 60000).toISOString();

let desk; let dropId;
test('returning customers: found by phone or name, with their usual places and last ride', async () => {
  desk = client(); await desk('/api/login', { body: { email: 'admin@test.local', password: 'adminpass1' } });
  for (const [addr, type] of [['1500 Pearl St, Boulder', 'dropoff'], ['1500 Pearl St, Boulder', 'pickup'], ['88 Canyon Blvd, Boulder', 'dropoff']]) {
    const r = await desk('/api/rides', { body: { type, customer_name: 'Riley Rider', customer_phone: '(303) 555-0142', address: addr, lat: 40.019, lng: -105.274, passengers: 2, scheduled_at: soon(30) } });
    assert.equal(r.status, 201, JSON.stringify(r.data));
  }
  await desk('/api/rides', { body: { type: 'pickup', customer_name: 'Sam Other', customer_phone: '303-555-0999', address: '9 Elm St', scheduled_at: soon(40) } });
  let c = (await desk('/api/customers/lookup?q=555-0142')).data.customers;
  assert.equal(c.length, 1);
  assert.deepEqual([c[0].name, c[0].rides, c[0].passengers], ['Riley Rider', 3, 2]);
  assert.equal(c[0].places[0].address, '1500 Pearl St, Boulder', 'most used place first');
  assert.equal(c[0].last.address, '88 Canyon Blvd, Boulder', 'the newest ride');
  c = (await desk('/api/customers/lookup?q=riley')).data.customers;
  assert.equal(c[0].phone, '(303) 555-0142');
  assert.equal((await desk('/api/customers/lookup?q=x')).data.customers.length, 0, 'too short');
  assert.equal((await client()('/api/customers/lookup?q=riley')).status, 401);
});

test('Car ready: the pick up back from where we dropped them, and a text that their car is ready', async () => {
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('phone_texts', 'dealership')").run();
  const r = await desk('/api/rides', { body: { type: 'dropoff', customer_name: 'Jo Martin', customer_phone: '(303) 555-0177', address: '31 Aspen Way, Boulder', lat: 40.05, lng: -105.28, scheduled_at: soon(1), priority: 'urgent', urgent_reason: 'test' } });
  dropId = r.data.ride.id;
  db.prepare("UPDATE rides SET status = 'completed', completed_at = ? WHERE id = ?").run(new Date().toISOString(), dropId);
  // A drop off can't be the ride back from a drop off.
  assert.equal((await desk('/api/rides', { body: { type: 'dropoff', customer_name: 'Jo Martin', address: '31 Aspen Way', scheduled_at: soon(20), return_of: dropId } })).status, 400);
  texts.length = 0;
  const back = await desk('/api/rides', { body: { type: 'pickup', customer_name: 'Jo Martin', customer_phone: '(303) 555-0177', address: '31 Aspen Way, Boulder', lat: 40.05, lng: -105.28,
    scheduled_at: soon(20), return_of: dropId, car_ready_text: true } });
  assert.equal(back.status, 201, JSON.stringify(back.data));
  assert.equal(back.data.car_ready_text, 'sent');
  await wait();
  assert.equal(texts.length, 1, 'one text: car ready (not the usual booking text too)');
  assert.match(texts[0].text, /^Hi Jo, your car is ready at .+! The shuttle will pick you up at 31 Aspen Way around .+\. Track your driver: http.*\/t\//);
  const today = (await desk('/api/rides?scope=today')).data.rides;
  assert.equal(today.find((x) => x.id === dropId).return_ride_id, back.data.ride.id, 'no longer waiting for a ride back');
  assert.equal((await desk('/api/rides', { body: { type: 'pickup', customer_name: 'Jo Martin', address: '31 Aspen Way', scheduled_at: soon(25), return_of: dropId } })).status, 400, 'only once');
  // Texting from staff phones (no business texting): the desk is told to send it themselves.
  db.prepare("UPDATE settings SET value = 'personal' WHERE key = 'phone_texts'").run();
  db.prepare("UPDATE rides SET status = 'cancelled' WHERE id = ?").run(back.data.ride.id);
  const again = await desk('/api/rides', { body: { type: 'pickup', customer_name: 'Jo Martin', customer_phone: '(303) 555-0177', address: '31 Aspen Way', scheduled_at: soon(30), return_of: dropId, car_ready_text: true } });
  assert.equal(again.data.car_ready_text, 'no_texting');
  db.prepare("UPDATE settings SET value = 'dealership' WHERE key = 'phone_texts'").run();
});

test('quick texts: managers set them; staff send them; every text on a ride shows, both ways', async () => {
  const q = (await desk('/api/quick-texts')).data.texts;
  assert.ok(q.length >= 4);
  const saved = await desk('/api/quick-texts', { method: 'PUT', body: { texts: ['Hi {first}, your car is ready!', '', 'Running 10 min late, sorry!'] } });
  assert.deepEqual(saved.data.texts, ['Hi {first}, your car is ready!', 'Running 10 min late, sorry!']);
  // Staff text, and the customer replies (to the business number).
  const rideId = (await desk('/api/rides?scope=open')).data.rides.find((x) => x.customer_name === 'Riley Rider').id;
  assert.equal((await desk(`/api/rides/${rideId}/text`, { body: { body: 'Hi Riley, your car is ready!' } })).status, 200);
  db.prepare("INSERT INTO sms_log (ride_id, event, to_number, body, status) VALUES (?, 'incoming-text', '+13035550142', 'Great, coming now', 'sent')").run(rideId);
  const t = (await desk(`/api/rides/${rideId}/texts`)).data;
  assert.deepEqual(t.texts.slice(-2).map((x) => [x.from, x.kind]), [['us', 'From staff'], ['customer', 'Customer']], 'after any automatic texts, in order');
  assert.match(t.texts[0].at, /Z$/, 'times are UTC, so every screen shows the right local time');
  assert.equal(t.can_send, true);
  const ride = (await desk('/api/rides?scope=open')).data.rides.find((x) => x.id === rideId);
  assert.equal(ride.texts, t.texts.length, 'the ride card can show how many texts');
  // Drivers see texts only on their own rides.
  await desk('/api/users', { body: { first_name: 'Dee', last_name: 'Drive', email: 'dee.d@test.local', roles: ['driver'], password: 'drivepass11' } });
  const dee = client(); await dee('/api/login', { body: { email: 'dee.d@test.local', password: 'drivepass11' } });
  assert.equal((await dee(`/api/rides/${rideId}/texts`)).status, 403);
  assert.equal((await dee('/api/quick-texts', { method: 'PUT', body: { texts: ['x'] } })).status, 403);
});
