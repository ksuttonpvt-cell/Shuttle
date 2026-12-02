process.removeAllListeners('warning');
// BDC: a day's rides for the call list, marking confirm calls, "YES" by text confirming, the call
// helper (customer coming out / 5 more minutes), and the BDC numbers (with CSV).
const { seedTestSite } = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');

let server; let base; let db;
before(async () => {
  db = seedTestSite(openDb(':memory:'));
  ensureAdmin(db, { email: 'admin@test.local', password: 'adminpass1', name: 'Admin Person' });
  const app = createApp(db, { noTimers: true, sms: { configured: true, from: '+13035550100', send: async () => ({ ok: true }), checkSignature: () => true } });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

function client() {
  let cookie = '';
  return async (path, { method, body, form } = {}) => {
    const res = await fetch(base + path, { method: method || (body || form ? 'POST' : 'GET'), redirect: 'manual',
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}), Cookie: cookie },
      body: body ? JSON.stringify(body) : form ? new URLSearchParams(form).toString() : undefined });
    const sc = res.headers.getSetCookie().find((c) => c.startsWith('sid=')); if (sc) cookie = sc.split(';')[0];
    const type = res.headers.get('content-type') || '';
    return { status: res.status, data: type.includes('json') ? await res.json() : await res.text(), type };
  };
}
// Tomorrow, in the business's time zone (the test site is in Denver).
const tomorrowAt = (h) => {
  const day = new Date(Date.now() + 86400000).toLocaleDateString('en-CA', { timeZone: 'America/Denver' });
  return { day, iso: new Date(`${day}T${String(h).padStart(2, '0')}:00:00-07:00`).toISOString() };
};

let admin; let bdc; let advisorId; const ids = [];
test('the call list: tomorrow’s rides; confirm calls marked; a YES by text confirms', async () => {
  admin = client(); await admin('/api/login', { body: { email: 'admin@test.local', password: 'adminpass1' } });
  await admin('/api/users', { body: { first_name: 'Ava', last_name: 'Advisor', email: 'ava@test.local', roles: ['advisor'], password: 'advpass1234' } });
  await admin('/api/users', { body: { first_name: 'Bree', last_name: 'Calloway', email: 'bree@test.local', roles: ['bdc'], password: 'bdcpass1234' } });
  advisorId = (await admin('/api/users')).data.users.find((u) => u.email === 'ava@test.local').id;
  bdc = client(); await bdc('/api/login', { body: { email: 'bree@test.local', password: 'bdcpass1234' } });
  for (const [name, phone, h] of [['Riley Rider', '(303) 555-0142', 9], ['Jo Martin', '(303) 555-0177', 10], ['Sam Ortiz', '(303) 555-0199', 11]]) {
    const r = await bdc('/api/rides', { body: { type: 'pickup', customer_name: name, customer_phone: phone, address: '1500 Pearl St, Boulder', lat: 40.019, lng: -105.274, scheduled_at: tomorrowAt(h).iso, advisor_id: advisorId } });
    assert.equal(r.status, 201, JSON.stringify(r.data)); ids.push(r.data.ride.id);
  }
  const day = (await bdc(`/api/rides?scope=day&date=${tomorrowAt(9).day}`)).data.rides;
  assert.deepEqual(day.map((r) => r.customer_name), ['Riley Rider', 'Jo Martin', 'Sam Ortiz']);
  assert.equal((await bdc(`/api/rides/${ids[0]}/confirm`, { body: { state: 'maybe' } })).status, 400);
  const c = await bdc(`/api/rides/${ids[0]}/confirm`, { body: { state: 'confirmed' } });
  assert.equal(c.data.ride.confirm, 'confirmed');
  await bdc(`/api/rides/${ids[1]}/confirm`, { body: { state: 'left_message' } });
  // Jo texts back YES: confirmed by the customer.
  const inbound = await client()('/api/phone/incoming/sms', { form: { From: '+13035550177', Body: 'Yes see you then' } });
  assert.equal(inbound.status, 200);
  const jo = db.prepare('SELECT confirm, confirm_by FROM rides WHERE id = ?').get(ids[1]);
  assert.deepEqual([jo.confirm, jo.confirm_by], ['confirmed', null]);
  await bdc(`/api/rides/${ids[2]}/confirm`, { body: { state: 'no_answer' } });
  await bdc(`/api/rides/${ids[2]}/confirm`, { body: { state: 'clear' } });
  assert.equal(db.prepare('SELECT confirm FROM rides WHERE id = ?').get(ids[2]).confirm, null);
  assert.equal((await client()(`/api/rides/${ids[0]}/confirm`, { body: { state: 'confirmed' } })).status, 401);
});

test('on the call: the customer is coming out / needs 5 more minutes (only once the driver is there)', async () => {
  assert.equal((await bdc(`/api/rides/${ids[0]}/reply`, { body: { reply: 'coming' } })).status, 409, 'the driver isn’t there yet');
  db.prepare("UPDATE rides SET status = 'en_route', arrived_at = ? WHERE id = ?").run(new Date().toISOString(), ids[0]);
  assert.equal((await bdc(`/api/rides/${ids[0]}/reply`, { body: { reply: 'five_minutes' } })).status, 200);
  assert.equal(db.prepare('SELECT customer_reply FROM rides WHERE id = ?').get(ids[0]).customer_reply, 'five_minutes');
});

test('BDC numbers: booked, calls, confirmed, no-shows confirmed vs not; CSV', async () => {
  // Sam (not confirmed) is a no-show; Riley (confirmed) rides.
  db.prepare("UPDATE rides SET status = 'cancelled', cancel_reason = 'No-show: customer didn''t come out', scheduled_at = ? WHERE id = ?").run(new Date().toISOString(), ids[2]);
  db.prepare("UPDATE rides SET status = 'completed', completed_at = ?, scheduled_at = ? WHERE id = ?").run(new Date().toISOString(), new Date().toISOString(), ids[0]);
  const n = (await bdc('/api/bdc/stats')).data;
  const bree = n.people.find((p) => p.name === 'Bree Calloway');
  // Each ride counts its latest result: Jo's left message became her own YES; Sam's mark was cleared.
  assert.deepEqual([bree.booked, bree.calls, bree.confirmed, bree.left_message], [3, 1, 1, 0]);
  assert.equal(n.people.find((p) => p.name === 'Customer (texted YES)').confirmed, 1);
  assert.equal(n.totals.booked, 3);
  assert.deepEqual([n.totals.confirmed_rides, n.totals.confirmed_no_shows, n.totals.other_rides, n.totals.other_no_shows], [1, 0, 1, 1]);
  assert.equal(n.days.length, 14);
  const csv = await bdc('/api/bdc/stats?csv=people');
  assert.match(csv.type, /text\/csv/); assert.match(csv.data, /"Bree Calloway","3","1","1"/);
  assert.match((await bdc('/api/bdc/stats?csv=days')).data, /"Day","Rides booked"/);
});
