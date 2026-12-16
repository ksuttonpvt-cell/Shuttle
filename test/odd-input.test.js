// Trying to break the desks with odd bookings: what the shuttle refuses, and what it keeps
// as plain text (shown safely and wrapped on the pages).
process.removeAllListeners('warning');
const { seedTestSite } = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');

let server; let base;
before(async () => {
  const db = seedTestSite(openDb(':memory:'));
  ensureAdmin(db, { email: 'admin@test.local', password: 'adminpass1', name: 'Admin' });
  const app = createApp(db, { noTimers: true });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.closeAllConnections?.(); server.close(); });
function client() {
  let cookie = '';
  return async (p, { method, body } = {}) => {
    const res = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'), headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    return { status: res.status, data: await res.json().catch(() => null) };
  };
}

test('odd bookings: impossible places and dates are refused, odd text is kept as text', async () => {
  const admin = client();
  await admin('/api/login', { body: { email: 'admin@test.local', password: 'adminpass1' } });
  await admin('/api/users', { body: { name: 'Ava', email: 'ava@t.l', role: 'advisor', password: 'advisorpw1' } });
  const desk = client();
  await desk('/api/login', { body: { email: 'ava@t.l', password: 'advisorpw1' } });
  const soon = new Date(Date.now() + 30 * 60000).toISOString();
  const ride = (x) => ({ type: 'pickup', customer_name: 'Riley', address: '1 Main St, Boulder', lat: 40.03, lng: -105.25, scheduled_at: soon, ...x });
  const day = 24 * 3600e3;

  // Places that aren't on the map: refused even for a manager (they'd hide every van).
  for (const [lat, lng] of [[999, -999], ['Infinity', '-Infinity'], [91, 0], [0, 181]]) {
    const r = await admin('/api/rides', { body: ride({ lat, lng }) });
    assert.equal(r.status, 400, `${lat},${lng}`);
    assert.match(r.data.error, /real place on the map/);
  }
  // Only one of the two numbers: kept as an address with no map pin.
  const half = (await desk('/api/rides', { body: ride({ customer_name: 'Half', lng: null }) })).data.ride;
  assert.equal(half.lat, null); assert.equal(half.lng, null);

  // Dates: the desk can't book long ago (a typo like 1970) or years ahead; a manager can log
  // a ride from last month, but not from 1970.
  assert.match((await desk('/api/rides', { body: ride({ scheduled_at: '1970-01-01T00:00:00Z' }) })).data.error, /more than a day ago/);
  assert.match((await desk('/api/rides', { body: ride({ scheduled_at: '9999-12-31T23:59:00Z' }) })).data.error, /more than a year away/);
  assert.equal((await desk('/api/rides', { body: ride({ scheduled_at: new Date(Date.now() - 3 * 3600e3).toISOString() }) })).status, 201, 'a few hours ago is fine');
  assert.equal((await admin('/api/rides', { body: ride({ scheduled_at: new Date(Date.now() - 30 * day).toISOString() }) })).status, 201, 'a manager logs last month');
  assert.match((await admin('/api/rides', { body: ride({ scheduled_at: '1970-01-01T00:00:00Z' }) })).data.error, /more than a year ago/);

  // Odd text is stored as written (the pages escape it), and long text is cut to size.
  const odd = (await desk('/api/rides', { body: ride({ customer_name: '<img src=x onerror=alert(1)> 🚐 José', customer_phone: '5'.repeat(80), passengers: 999 }) })).data.ride;
  assert.equal(odd.customer_name, '<img src=x onerror=alert(1)> 🚐 José');
  assert.equal(odd.customer_phone.length, 40);
  assert.equal(odd.passengers, 15);

  // Editing the notes on an older ride doesn't trip the date check.
  const old = (await admin('/api/rides', { body: ride({ scheduled_at: new Date(Date.now() - 3 * day).toISOString() }) })).data.ride;
  assert.equal((await admin(`/api/rides/${old.id}`, { method: 'PATCH', body: { notes: 'Gate code 4471' } })).status, 200);
});
