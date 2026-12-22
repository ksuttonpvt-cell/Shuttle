process.removeAllListeners('warning');
// From the market research: rideshare comparison and "rideshare instead", text-in replies,
// accident details and register, photos on a ride, and RO numbers for warranty claims.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { seedTestSite } = require('./helpers');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');

const sent = [];
const fakeSms = { configured: true, from: '+13035550100', send: async (to, body) => { sent.push({ to, body }); return { ok: true }; }, checkSignature: () => true };
let server; let base; let db; let app;
before(async () => {
  db = seedTestSite(openDb(':memory:'), { public_requests: '1' });
  ensureAdmin(db, { email: 'boss@rs.test', password: 'adminpass1', name: 'Boss' });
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
const boss = async () => { const a = client(); await a('/api/login', { email: 'boss@rs.test', password: 'adminpass1' }); return a; };
let made = 0;
async function person(role) {
  const a = await boss(); made++;
  const email = `${role}${made}@rs.test`;
  const u = (await a('/api/users', { name: `${role === 'driver' ? 'Dee' : 'Ada'} ${role} ${made}`, email, role, password: 'personpw1' })).data.user;
  const c = client(); await c('/api/login', { email, password: 'personpw1' }); return { c, u };
}
const soon = (m = 60) => new Date(Date.now() + m * 60000).toISOString();
// A time later today in the business's time zone (Denver), so day-based reports count it even
// when the tests run near midnight; just before midnight it's a little earlier today instead.
const localDay = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/Denver' });
const sameDay = (m = 60) => { const t = Date.now() + m * 60000; return new Date(localDay(t) === localDay(Date.now()) ? t : Date.now() - 30 * 60000).toISOString(); };
const mkRide = async (a, extra = {}) => (await a('/api/rides', { type: 'pickup', customer_name: 'Riley Rider', customer_phone: '303-555-0111', address: '1 Main St', lat: 40.05, lng: -105.25, scheduled_at: sameDay(), ...extra })).data.ride;
const tick = () => new Promise((r) => setTimeout(r, 30));
const textIn = (from, body) => fetch(`${base}/api/phone/incoming/sms`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ From: from, Body: body }) });

test('rideshare instead: the desk marks it, the driver is let go, and Reports count the fare', async () => {
  const a = await boss(); const { c: desk } = await person('advisor'); const { c: drv, u: d } = await person('driver');
  const r = await mkRide(a);
  await a(`/api/rides/${r.id}`, { driver_id: d.id }, 'PATCH');
  assert.equal((await drv(`/api/rides/${r.id}/rideshare`, { service: 'uber' })).status, 403, 'drivers can\'t');
  assert.equal((await desk(`/api/rides/${r.id}/rideshare`, { service: 'bus' })).status, 400);
  assert.equal((await desk(`/api/rides/${r.id}/rideshare`, { service: 'uber', cost: '-3' })).status, 400);
  assert.equal((await desk(`/api/rides/${r.id}/rideshare`, { service: 'toString' })).status, 400, 'no inherited names');
  let res = await desk(`/api/rides/${r.id}/rideshare`, { service: 'uber', cost: '18.456', note: 'Van full' });
  assert.equal(res.status, 200);
  assert.equal(res.data.ride.status, 'completed'); assert.equal(res.data.ride.driver_id, null);
  assert.equal(res.data.ride.rideshare, 'uber'); assert.equal(res.data.ride.rideshare_cost, 18.46);
  assert.match(res.data.ride.notes, /Sent by Uber \(\$18\.46\): Van full/);
  assert.equal((await desk(`/api/rides/${r.id}/rideshare`, { service: 'lyft' })).status, 409, 'already done');
  res = await desk(`/api/rides/${r.id}/rideshare`, { cost: 21 }, 'PATCH');
  assert.equal(res.data.ride.rideshare_cost, 21);
  // A ride with the customer on board can't be sent.
  const r2 = await mkRide(a, { customer_phone: '303-555-0112' });
  db.prepare("UPDATE rides SET status = 'onboard', driver_id = ? WHERE id = ?").run(d.id, r2.id);
  assert.equal((await desk(`/api/rides/${r2.id}/rideshare`, { service: 'uber' })).status, 409);
  const cost = (await a('/api/reports/costs')).data;
  assert.equal(cost.sent_rideshare.rides, 1); assert.equal(cost.sent_rideshare.spent, 21);
});

test('the cost report puts an Uber estimate next to the shuttle, with people per trip and waiting time', async () => {
  const a = await boss(); const { u: d } = await person('driver');
  // Two rides done together, one alone, on a 4-hour shift with 20 GPS miles.
  const at = (m) => new Date(Date.now() - m * 60000).toISOString();
  const put = db.prepare("INSERT INTO rides (type, customer_name, address, scheduled_at, status, driver_id, passengers, est_miles, en_route_at, onboard_at, completed_at, track_token) VALUES ('pickup', 'X', 'Y', ?, 'completed', ?, ?, ?, ?, ?, ?, ?)");
  put.run(at(200), d.id, 2, 10, at(200), at(190), at(170), 'tok1'); put.run(at(195), d.id, 1, 6, at(195), at(185), at(165), 'tok2'); put.run(at(100), d.id, 1, 8, at(100), at(90), at(80), 'tok3');
  db.prepare('INSERT INTO shifts (driver_id, started_at, ended_at, miles) VALUES (?, ?, ?, ?)').run(d.id, at(240), at(0), 20);
  assert.equal((await a('/api/reports/costs/rates', { per_mile: 0.5, hourly: 18, rideshare: { per_mile: 99 } }, 'PUT')).status, 400);
  await a('/api/reports/costs/rates', { per_mile: 0.5, hourly: 18, rideshare: { base: 5, per_mile: 2, per_min: 0, min: 8 } }, 'PUT');
  const c = (await a('/api/reports/costs')).data;
  assert.equal(c.rideshare_rates.base, 5);
  assert.ok(c.totals.rides >= 3);
  // 10 mi round trip -> 5 one way -> 5 + 10 = $15; 6 -> 3 -> $11; 8 -> 4 -> $13.
  assert.ok(c.totals.rideshare >= 39, JSON.stringify(c.totals));
  assert.ok(c.usage.trips >= 2 && c.usage.shared_trips >= 1, JSON.stringify(c.usage));
  assert.ok(c.usage.riders_per_trip >= 1.5);
  assert.ok(c.usage.idle_pct >= 0 && c.usage.idle_pct <= 100);
  await a('/api/reports/costs/rates', { rideshare: { base: '', per_mile: '', per_min: '', min: '' } }, 'PUT');
  assert.deepEqual((await a('/api/reports/costs')).data.rideshare_rates, { base: 6, per_mile: 2, per_min: 0.35, min: 10 }, 'back to the defaults');
});

test('texts in are answered: tracking link for a ride, booking link without one, in Spanish when asked', async () => {
  const a = await boss();
  const r = await mkRide(a, { customer_phone: '303-555-0131' });
  sent.length = 0;
  assert.equal((await textIn('+13035550131', "Where's my shuttle?")).status, 200); await tick();
  assert.equal(sent.length, 1); assert.equal(sent[0].to, '+13035550131');
  assert.match(sent[0].body, new RegExp(`https://shuttle\\.test/t/${r.track_token}`)); assert.match(sent[0].body, /Your ride is set for/);
  sent.length = 0;
  await mkRide(a, { customer_phone: '303-555-0132' }); await tick(); sent.length = 0;
  await textIn('+13035550132', '¿Dónde está?'); await tick();
  assert.match(sent[0].body, /Sígalo aquí/);
  sent.length = 0;
  await textIn('+13035550199', 'pick up please'); await tick();
  assert.match(sent[0].body, /book your shuttle pick up here: https:\/\/shuttle\.test\/request\?type=pickup&phone=%2B13035550199/);
  sent.length = 0;
  await textIn('+13035550198', 'Ya aterricé'); await tick();
  assert.match(sent[0].body, /para pedir el shuttle/); assert.match(sent[0].body, /lang=es/);
  sent.length = 0;
  await textIn('+13035550197', 'thanks!'); await tick();
  assert.equal(sent.length, 0, 'other texts get no automatic answer');
  await a('/api/settings', { sms_auto_reply: '0' }, 'PATCH');
  await mkRide(a, { customer_phone: '303-555-0133' }); await tick(); sent.length = 0;
  await textIn('+13035550133', 'where'); await tick();
  assert.equal(sent.length, 0, 'off');
  await a('/api/settings', { sms_auto_reply: '1' }, 'PATCH');
  await textIn('+13035550199', 'pick up'); await tick();
  assert.equal(sent.length, 0, 'one answer a minute per number');
  const logged = db.prepare("SELECT COUNT(*) AS n FROM sms_log WHERE event = 'auto-reply'").get().n;
  assert.equal(logged, 4);
});

test('an accident report keeps the other driver, police and injuries, and the register lists it', async () => {
  const a = await boss(); const { c: drv } = await person('driver');
  const v = (await a('/api/vehicles', { name: 'Van 9', seats: 7 })).data.vehicle;
  let r = await drv('/api/driver/incidents', { kind: 'accident', vehicle_id: v.id, note: 'Rear-ended at a light', details: { injuries: true, injuries_note: 'Sore neck', police_called: true, police_report: 'BPD-2291', other_name: 'Pat Doe', other_insurance: 'Sample Mutual', other_plate: '=HYPERLINK("x")', witnesses: 'Lee 555-0100', bogus: 'x' } });
  assert.equal(r.status, 201);
  assert.equal(r.data.incident.details.police_report, 'BPD-2291'); assert.equal(r.data.incident.details.injuries, true);
  assert.equal(r.data.incident.details.bogus, undefined);
  r = await drv('/api/driver/incidents', { kind: 'damage', vehicle_id: v.id, note: 'Scratch', details: { other_name: 'x' } });
  assert.equal(r.data.incident.details, null, 'details only for accidents');
  assert.equal((await drv('/api/incidents/register.csv')).status, 403);
  const csv = await a('/api/incidents/register.csv');
  assert.equal(csv.status, 200); assert.match(csv.type, /text\/csv/);
  assert.match(csv.text, /Rear-ended at a light/); assert.match(csv.text, /BPD-2291/); assert.match(csv.text, /Sore neck/);
  assert.match(csv.text, /"'=HYPERLINK/, 'formulas are made harmless');
});

test('the ride\'s driver can add photos; the desk sees them; they go with the customer\'s details', async () => {
  const a = await boss(); const { c: drv, u: d } = await person('driver'); const { c: other } = await person('driver'); const { c: desk } = await person('advisor');
  const r = await mkRide(a, { customer_phone: '303-555-0141' });
  await a(`/api/rides/${r.id}`, { driver_id: d.id }, 'PATCH');
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  assert.equal((await other(`/api/driver/rides/${r.id}/photos`, { photo: png })).status, 403);
  assert.equal((await drv(`/api/driver/rides/${r.id}/photos`, { photo: 'data:text/html;base64,PGI+' })).status, 400);
  let res = await drv(`/api/driver/rides/${r.id}/photos`, { photo: png });
  assert.equal(res.status, 201); assert.equal(res.data.photos.length, 1);
  for (let i = 0; i < 5; i++) await drv(`/api/driver/rides/${r.id}/photos`, { photo: png });
  assert.equal((await drv(`/api/driver/rides/${r.id}/photos`, { photo: png })).status, 400, 'six at most');
  const list = (await desk(`/api/rides/${r.id}/photos`)).data.photos;
  assert.equal(list.length, 6);
  const img = await fetch(`${base}/api/ride-photos/${list[0].id}`); assert.equal(img.status, 401, 'signed in only');
  assert.equal((await other(`/api/rides/${r.id}/photos`)).status, 403);
  const ride = (await desk('/api/rides')).data.rides.find((x) => x.id === r.id);
  assert.equal(ride.photos, 6);
  db.prepare("UPDATE rides SET status = 'completed', completed_at = ? WHERE id = ?").run(new Date(Date.now() - 90 * 86400000).toISOString(), r.id);
  app.locals.clearCustomerInfo(new Date()); app.locals.clearCustomerInfo(new Date(Date.now() + 86400000)); // the first run only sets the schedule
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ride_photos WHERE ride_id = ?').get(r.id).n, 0);
});

test('RO numbers only when turned on, and the warranty claims list', async () => {
  const a = await boss();
  let r = await mkRide(a, { ro_number: 'RO-1', customer_phone: '303-555-0151' });
  assert.equal(r.ro_number, null, 'off: not kept');
  await a('/api/settings', { ro_numbers: '1' }, 'PATCH');
  r = await mkRide(a, { ro_number: ' RO-77421 ', customer_phone: '303-555-0152' });
  assert.equal(r.ro_number, 'RO-77421');
  db.prepare("UPDATE rides SET status = 'completed', completed_at = ? WHERE id = ?").run(new Date().toISOString(), r.id);
  const csv = await a('/api/reports/warranty.csv');
  assert.equal(csv.status, 200); assert.match(csv.text, /RO-77421/); assert.match(csv.text, /To the dealership/);
  assert.doesNotMatch(csv.text, /RO-1"/);
  const pub = await client()('/api/public/rides', { type: 'pickup', customer_name: 'Cee', customer_phone: '303-555-0153', address: '1 Main St', lat: 40.05, lng: -105.25, scheduled_at: sameDay(5), ro_number: 'RO-X' });
  const pid = pub.data && (pub.data.ride ? pub.data.ride.id : pub.data.id);
  if (pid) assert.equal(db.prepare('SELECT ro_number FROM rides WHERE id = ?').get(pid).ro_number, null, 'customers can\'t set one');
  await a('/api/settings', { ro_numbers: '0' }, 'PATCH');
});
