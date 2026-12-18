process.removeAllListeners('warning');
// Manager tools: quick texts in the customer's language, closing rides left open, and today by the hour.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { seedTestSite } = require('./helpers');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');

let server; let base; let db; let app;
before(async () => {
  db = seedTestSite(openDb(':memory:'));
  ensureAdmin(db, { email: 'boss@tools.test', password: 'adminpass1', name: 'Boss' });
  app = createApp(db, { publicUrl: 'https://shuttle.test', noTimers: true });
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
const advisorClient = async () => {
  const a = await boss();
  await a('/api/users', { name: 'Ada Advisor', email: 'ada@tools.test', role: 'advisor', password: 'advisorpw1' }); // once; a repeat is refused, which is fine
  const c = client(); await c('/api/login', { email: 'ada@tools.test', password: 'advisorpw1' }); return c;
};
const boss = async () => { const a = client(); await a('/api/login', { email: 'boss@tools.test', password: 'adminpass1' }); return a; };

test('quick texts come in English and Spanish, and the Spanish ones can be changed', async () => {
  const a = await boss();
  let r = await a('/api/quick-texts');
  assert.ok(r.data.texts.length && r.data.texts_es.length);
  assert.match(r.data.texts_es.join(' '), /Voy en camino/);
  r = await a('/api/quick-texts', { texts: ['On my way, {first}.'], texts_es: ['Voy en camino, {first}.', '  '] }, 'PUT');
  assert.deepEqual(r.data.texts, ['On my way, {first}.']);
  assert.deepEqual(r.data.texts_es, ['Voy en camino, {first}.']);
  r = await a('/api/quick-texts', { texts: ['Hi'] }, 'PUT'); // leaving the Spanish ones out keeps them
  assert.deepEqual(r.data.texts_es, ['Voy en camino, {first}.']);
  r = await a('/api/quick-texts', { texts: ['Hi'], texts_es: [] }, 'PUT'); // emptied: back to the defaults
  assert.ok(r.data.texts_es.length > 1);
});

test('rides left open more than a day are closed in one go: started ones done, the rest cancelled', async () => {
  const a = await boss();
  const mk = async (name, at) => (await a('/api/rides', { type: 'pickup', customer_name: name, address: '1 Main St', scheduled_at: at, lat: 40.01, lng: -105.27 })).data.ride.id;
  const old = new Date(Date.now() - 3 * 86400000).toISOString();
  const never = await mk('Old Never', old); const going = await mk('Old Going', old); const fresh = await mk('Fresh Fran', new Date(Date.now() + 3600000).toISOString());
  db.prepare("UPDATE rides SET status = 'onboard', onboard_at = ? WHERE id = ?").run(old, going);
  const advisor = await advisorClient();
  assert.equal((await advisor('/api/rides/close-stale', { ids: [never] })).status, 403, 'managers only');
  assert.equal((await a('/api/rides/close-stale', { ids: [] })).status, 400);
  const r = await a('/api/rides/close-stale', { ids: [never, going, fresh, 999999] });
  assert.deepEqual([r.data.closed, r.data.done, r.data.cancelled], [2, 1, 1], 'the fresh ride and the unknown id are left alone');
  const row = (id) => db.prepare('SELECT status, cancel_reason, completed_at FROM rides WHERE id = ?').get(id);
  assert.equal(row(never).status, 'cancelled'); assert.match(row(never).cancel_reason, /Left open/);
  assert.equal(row(going).status, 'completed'); assert.equal(row(going).completed_at, null, 'no finish time, so ride times stay true');
  assert.equal(row(fresh).status, 'requested');
  assert.equal((await a('/api/rides/close-stale', { ids: [never] })).data.closed, 0, 'already closed');
});

test('today by the hour: rides booked each hour, for managers', async () => {
  const a = await boss();
  const r = await a('/api/today-plan');
  assert.equal(r.status, 200);
  assert.equal(r.data.hours.length, 24);
  assert.ok(r.data.hours.every((h) => typeof h.booked === 'number' && h.booked >= 0));
  assert.ok(r.data.rides_per_hour > 0);
  const advisor = await advisorClient();
  assert.equal((await advisor('/api/today-plan')).status, 403);
});

test('the nightly clean-up closes rides left open, only when turned on, once a night', async () => {
  const a = await boss();
  const old = new Date(Date.now() - 2 * 86400000).toISOString();
  const id = (await a('/api/rides', { type: 'pickup', customer_name: 'Night Nell', address: '2 Pearl St', scheduled_at: old, lat: 40.02, lng: -105.25 })).data.ride.id;
  const status = () => db.prepare('SELECT status, cancel_reason FROM rides WHERE id = ?').get(id);
  // 1am and 10am in Boulder (Mountain time, UTC-7 in winter), on a winter day.
  const oneAm = new Date('2027-01-15T08:00:00Z'); const tenAm = new Date('2027-01-15T17:00:00Z');
  assert.equal(app.locals.closeStaleNightly(oneAm), null, 'off until a manager turns it on');
  assert.equal(status().status, 'requested');
  await a('/api/settings', { auto_close_stale: '1' }, 'PATCH');
  assert.equal(app.locals.closeStaleNightly(tenAm), null, 'not during the day');
  const r = app.locals.closeStaleNightly(oneAm);
  assert.ok(r.closed >= 1);
  assert.equal(status().status, 'cancelled'); assert.match(status().cancel_reason, /automatically/);
  assert.equal(app.locals.closeStaleNightly(new Date('2027-01-15T09:00:00Z')), null, 'once a night');
  assert.ok(app.locals.closeStaleNightly(new Date('2027-01-16T08:00:00Z')), 'and again the next night');
});

test('a returning customer\'s language comes back with the lookup', async () => {
  const a = await boss();
  const at = new Date(Date.now() + 2 * 3600000).toISOString();
  await a('/api/rides', { type: 'pickup', customer_name: 'Lupe Lookup', customer_phone: '303-555-0177', lang: 'es', address: '3 Elm St', scheduled_at: at, lat: 40.01, lng: -105.27 });
  const c = (await a('/api/customers/lookup?q=3035550177')).data.customers[0];
  assert.equal(c.name, 'Lupe Lookup'); assert.equal(c.lang, 'es');
});

test('ending a shift can hand back the rides still on it', async () => {
  const a = await boss();
  const v = (await a('/api/vehicles', { name: 'Van H', make_model: 'Ford Transit', mileage: 100 })).data.vehicle;
  await a('/api/users', { name: 'Hana Hands', email: 'hana@tools.test', role: 'driver', password: 'driverpw1' });
  const d = client(); const me = (await d('/api/login', { email: 'hana@tools.test', password: 'driverpw1' })).data.user;
  assert.equal((await d('/api/driver/shift', { on_duty: true, vehicle_id: v.id })).status, 200);
  const at = new Date(Date.now() + 3600000).toISOString();
  const mk = async (n) => (await a('/api/rides', { type: 'pickup', customer_name: n, address: '4 Oak St', scheduled_at: at, lat: 40.01, lng: -105.27, driver_id: me.id })).data.ride.id;
  const waiting = await mk('Wanda Waits'); const riding = await mk('Otto Onboard');
  db.prepare("UPDATE rides SET driver_id = ?, status = 'onboard' WHERE id = ?").run(me.id, riding);
  db.prepare("UPDATE rides SET driver_id = ?, status = 'assigned' WHERE id = ?").run(me.id, waiting);
  const r = await d('/api/driver/shift', { on_duty: false, hand_back: true });
  assert.deepEqual(r.data.handed, { done: 1, back: 1 });
  const row = (id) => db.prepare('SELECT status, driver_id FROM rides WHERE id = ?').get(id);
  assert.equal(row(riding).status, 'completed');
  assert.equal(row(waiting).status, 'requested'); assert.equal(row(waiting).driver_id, null);
  // Without hand_back, nothing changes on the rides (as before).
  await d('/api/driver/shift', { on_duty: true, vehicle_id: v.id });
  db.prepare("UPDATE rides SET driver_id = ?, status = 'assigned' WHERE id = ?").run(me.id, waiting);
  assert.equal((await d('/api/driver/shift', { on_duty: false })).data.handed, undefined);
  assert.equal(row(waiting).status, 'assigned');
});

test('the daily summary comes in the language each manager picked', async () => {
  const a = await boss();
  let p = (await a('/api/summary')).data.preview;
  assert.match(p.text, /RIDES:/); assert.equal(p.lang, 'en');
  await a('/api/me/lang', { lang: 'es' });
  p = (await a('/api/summary')).data.preview;
  assert.equal(p.lang, 'es'); assert.match(p.text, /VIAJES:/); assert.match(p.text, /CONDUCTORES/); assert.doesNotMatch(p.text, /RIDES:|DRIVERS/);
  assert.match(p.subject, /transporte/);
  await a('/api/me/lang', { lang: 'en' });
});

test('break-test: odd input to the new pieces', async () => {
  const a = await boss();
  await a('/api/quick-texts', { texts: ['On my way.'], texts_es: ['Voy en camino.'] }, 'PUT');
  let r = await a('/api/quick-texts', { texts_es: ['Ya llegué.', 1, true, {}] }, 'PUT');
  assert.deepEqual(r.data.texts, ['On my way.'], 'sending only the Spanish list keeps the English one');
  assert.deepEqual(r.data.texts_es, ['Ya llegué.'], 'only words are kept');
  r = await a('/api/rides/close-stale', { ids: 'all' }); assert.equal(r.status, 400);
  r = await a('/api/rides/close-stale', { ids: Array(5000).fill(1) }); assert.equal(r.status, 200);
  // Two managers closing the same rides at once: each ride is closed once.
  const old = new Date(Date.now() - 3 * 86400000).toISOString(); const ids = [];
  for (let i = 0; i < 4; i++) ids.push((await a('/api/rides', { type: 'pickup', customer_name: `Race ${i}`, address: '1 Main St', scheduled_at: old, lat: 40.01, lng: -105.27 })).data.ride.id);
  const b = await boss();
  const [x, y] = await Promise.all([a('/api/rides/close-stale', { ids }), b('/api/rides/close-stale', { ids })]);
  assert.equal(x.data.closed + y.data.closed, 4);
});
