// The new address on old pages, notes from before at an address, texting back after a low rating,
// preferred drivers, and the no-show warning at booking.
process.removeAllListeners('warning');
const { seedTestSite } = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');

let server; let base; let db; let app;
before(async () => {
  db = seedTestSite(openDb(':memory:'));
  ensureAdmin(db, { email: 'admin@reg.test', password: 'adminpass1', name: 'Mia Boss' });
  app = createApp(db, { noTimers: true, siteUrl: () => 'https://turaslubtha.com/pv', pushSender: async () => {} });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
function client() {
  let cookie = '';
  return async (p, { method, body } = {}) => {
    const res = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'), headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    return { status: res.status, data: await res.json().catch(() => null) };
  };
}
let n = 0;
const past = (fields) => {
  const f = { type: 'pickup', customer_name: 'Ana Ruiz', customer_phone: '(303) 555-0101', address: '12 Oak St', status: 'completed', notes: null, cancel_reason: null, ...fields };
  const at = new Date(Date.now() - (2 + n) * 86400000).toISOString();
  return Number(db.prepare(`INSERT INTO rides (type, customer_name, customer_phone, address, scheduled_at, status, notes, cancel_reason, completed_at, cancelled_at, track_token)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(f.type, f.customer_name, f.customer_phone, f.address, at, f.status, f.notes, f.cancel_reason,
    f.status === 'completed' ? at : null, f.status === 'cancelled' ? at : null, `RG${n++}XYZABCD`).lastInsertRowid);
};

test('pages learn the current address, so an old one can say it moved', async () => {
  const a = client(); await a('/api/login', { body: { email: 'admin@reg.test', password: 'adminpass1' } });
  assert.equal((await a('/api/me')).data.home_url, 'https://turaslubtha.com/pv');
});

test('drivers see notes from before at the same address', async () => {
  const a = client(); await a('/api/login', { body: { email: 'admin@reg.test', password: 'adminpass1' } });
  past({ notes: 'Gate code 4411' }); past({ notes: 'Use the back door' }); past({ notes: '[Repeat] weekly' }); past({ address: '99 Elm St', notes: 'Not this one' });
  const at = new Date(Date.now() + 3600000).toISOString();
  const r = (await a('/api/rides', { body: { type: 'pickup', customer_name: 'Ana Ruiz', address: '12  oak st', scheduled_at: at, notes: 'Use the back door' } })).data.ride;
  const open = (await a('/api/rides')).data.rides.find((x) => x.id === r.id);
  assert.deepEqual(open.place_notes, ['Gate code 4411'], 'same address (any case and spacing), not its own note, not system notes');
  const other = (await a('/api/rides', { body: { type: 'pickup', customer_name: 'Bo', address: '5 New Rd', scheduled_at: at } })).data.ride;
  assert.equal((await a('/api/rides')).data.rides.find((x) => x.id === other.id).place_notes, undefined);
});

test('the desk is warned about no-shows lately', async () => {
  const a = client(); await a('/api/login', { body: { email: 'admin@reg.test', password: 'adminpass1' } });
  past({ customer_name: 'Ned Noshow', customer_phone: '303-555-0199', status: 'cancelled', cancel_reason: 'No-show' });
  let c = (await a('/api/customers/lookup?q=Ned')).data.customers[0];
  assert.equal(c.no_shows, 1);
  past({ customer_name: 'Ned Noshow', customer_phone: '303-555-0199', status: 'cancelled', cancel_reason: 'Customer no-show' });
  past({ customer_name: 'Ned Noshow', customer_phone: '303-555-0199', status: 'cancelled', cancel_reason: 'Changed plans' });
  c = (await a('/api/customers/lookup?q=Ned')).data.customers[0];
  assert.equal(c.no_shows, 2);
});

test('preferred driver: off to start; when on, a free preferred driver gets the offer first', async () => {
  const a = client(); await a('/api/login', { body: { email: 'admin@reg.test', password: 'adminpass1' } });
  const drivers = {};
  for (const [key, name, lat, lng] of [['near', 'Nora Near', 40.015, -105.27], ['fav', 'Fay Fave', 40.10, -105.10]]) {
    await a('/api/users', { body: { name, email: `${key}@reg.test`, role: 'driver', password: 'driverpass1' } });
    const v = (await a('/api/vehicles', { body: { name: `Van ${key}` } })).data.vehicle;
    const c = client(); const me = (await c('/api/login', { body: { email: `${key}@reg.test`, password: 'driverpass1' } })).data.user;
    await c('/api/driver/shift', { body: { on_duty: true, vehicle_id: v.id } });
    await c('/api/driver/location', { body: { lat, lng } });
    drivers[key] = me.id;
  }
  assert.equal((await a('/api/customers/preferred', { method: 'PUT', body: { phone: '303-555-0101', driver_id: drivers.fav } })).status, 400, 'off');
  assert.equal((await a('/api/customers/lookup?q=5550101')).data.customers[0].prefers, null);
  await a('/api/settings', { method: 'PATCH', body: { preferred_drivers: '1', ride_offers: '1' } });
  assert.equal((await a('/api/customers/preferred', { method: 'PUT', body: { phone: '', driver_id: drivers.fav } })).status, 400, 'needs a phone');
  const set = await a('/api/customers/preferred', { method: 'PUT', body: { phone: '(303) 555-0101', driver_id: drivers.fav } });
  assert.deepEqual(set.data.prefers, { id: drivers.fav, name: 'Fay Fave' });
  assert.deepEqual((await a('/api/customers/lookup?q=5550101')).data.customers[0].prefers, { id: drivers.fav, name: 'Fay Fave' });
  // Ana's ride goes to Fay even though Nora is closer; someone else's goes to Nora.
  db.prepare("UPDATE rides SET status = 'cancelled' WHERE status IN ('requested','assigned')").run();
  const at = new Date(Date.now() + 20 * 60000).toISOString();
  const ana = (await a('/api/rides', { body: { type: 'pickup', customer_name: 'Ana Ruiz', customer_phone: '303.555.0101', address: '1300 Pearl St', lat: 40.018, lng: -105.275, scheduled_at: at } })).data.ride;
  let made = app.locals.offerSweep();
  assert.equal(made.find((m) => m.ride_id === ana.id).driver_id, drivers.fav);
  db.prepare("UPDATE ride_offers SET status = 'expired'").run(); db.prepare('UPDATE rides SET status = ? WHERE id = ?').run('cancelled', ana.id);
  const bo = (await a('/api/rides', { body: { type: 'pickup', customer_name: 'Bo Other', customer_phone: '303-555-0177', address: '1300 Pearl St', lat: 40.018, lng: -105.275, scheduled_at: at } })).data.ride;
  made = app.locals.offerSweep();
  assert.equal(made.find((m) => m.ride_id === bo.id).driver_id, drivers.near);
  // Clearing it.
  assert.equal((await a('/api/customers/preferred', { method: 'PUT', body: { phone: '3035550101', driver_id: null } })).data.prefers, null);
});

test('a low rating can be texted back; kind ones carry no phone', async () => {
  const a = client(); await a('/api/login', { body: { email: 'admin@reg.test', password: 'adminpass1' } });
  const pub = client();
  const tok = (id) => db.prepare('SELECT track_token FROM rides WHERE id = ?').get(id).track_token;
  const low = past({ customer_name: 'Lou Low', customer_phone: '303-555-0142' }); db.prepare('UPDATE rides SET completed_at = ? WHERE id = ?').run(new Date().toISOString(), low);
  const kind = past({ customer_name: 'Kay Kind', customer_phone: '303-555-0143' }); db.prepare('UPDATE rides SET completed_at = ? WHERE id = ?').run(new Date().toISOString(), kind);
  assert.equal((await pub(`/api/public/track/${tok(low)}/rate`, { body: { stars: 2, comment: 'Late.' } })).status, 201);
  assert.equal((await pub(`/api/public/track/${tok(kind)}/rate`, { body: { stars: 5 } })).status, 201);
  const fb = (await a('/api/reports/feedback')).data.recent;
  const l = fb.find((r) => r.ride_id === low); const k = fb.find((r) => r.ride_id === kind);
  assert.equal(l.phone, '303-555-0142'); assert.equal(l.first, 'Lou');
  assert.equal(k.phone, null);
});
