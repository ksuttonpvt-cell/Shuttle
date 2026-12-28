// The driver sees whether the customer knows the shuttle is coming: the last automatic text, and
// when the customer last had their tracking link open (staff looking at it don't count).
process.removeAllListeners('warning');
const { seedTestSite } = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');

let server; let base; let db;
before(async () => {
  db = seedTestSite(openDb(':memory:'));
  ensureAdmin(db, { email: 'admin@test.local', password: 'adminpass1', name: 'Admin' });
  const app = createApp(db, { noTimers: true });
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

test('ride shows no text and no look at the link, then the customer opening it', async () => {
  const admin = client();
  await admin('/api/login', { body: { email: 'admin@test.local', password: 'adminpass1' } });
  const made = await admin('/api/rides', { body: { type: 'pickup', customer_name: 'Pat Sample', customer_phone: '303-555-0101', address: '1 Main', lat: 40.02, lng: -105.25, scheduled_at: new Date(Date.now() + 3600000).toISOString() } });
  assert.equal(made.status, 201);
  const id = made.data.ride.id; const token = made.data.ride.track_token;
  let r = (await admin(`/api/rides/${id}`)).data.ride;
  assert.equal(r.reach.text, 'none');
  assert.equal(r.reach.link_seen_at, null);
  assert.equal(r.last_text_row, undefined);

  // Staff opening the link (signed in) doesn't count.
  await admin(`/api/public/track/${token}`);
  assert.equal((await admin(`/api/rides/${id}`)).data.ride.reach.link_seen_at, null);
  // The customer does.
  const customer = client();
  assert.equal((await customer(`/api/public/track/${token}`)).status, 200);
  r = (await admin(`/api/rides/${id}`)).data.ride;
  assert.ok(r.reach.link_seen_at);
  const list = (await admin('/api/rides?scope=open')).data.rides.find((x) => x.id === id);
  assert.ok(list.reach.link_seen_at, 'ride lists carry it too');

  // A text that went out shows as sent, with what it said.
  db.prepare("INSERT INTO sms_log (ride_id, event, to_number, body, status) VALUES (?, 'en_route', '+13035550101', 'On the way', 'sent')").run(id);
  r = (await admin(`/api/rides/${id}`)).data.ride;
  assert.equal(r.reach.text, 'sent'); assert.equal(r.reach.text_event, 'en_route'); assert.match(r.reach.text_at, /Z$/);
  db.prepare("INSERT INTO sms_log (ride_id, event, to_number, body, status, error) VALUES (?, 'arrived', '+13035550101', 'Here', 'failed', 'carrier')").run(id);
  assert.equal((await admin(`/api/rides/${id}`)).data.ride.reach.text, 'failed');
});

test('who has who: drivers see each teammate\'s customers by first name and last initial', async () => {
  const admin = client();
  await admin('/api/login', { body: { email: 'admin@test.local', password: 'adminpass1' } });
  const r = await admin('/api/driver/team-line');
  assert.equal(r.status, 200);
  for (const t of r.data.team) {
    assert.ok(Array.isArray(t.who));
    for (const c of t.who) assert.match(c.customer, /^\S+( \S\.)?$/, c.customer);
  }
});
