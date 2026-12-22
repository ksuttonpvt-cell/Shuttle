// Lost and found, and "Book this again": both start off; once on, they work as below.
process.removeAllListeners('warning');
const { seedTestSite } = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');

let server; let base; let db; let app; const texts = [];
before(async () => {
  db = seedTestSite(openDb(':memory:'), { public_requests: '1', dealer_name: 'Maple Motors', dealer_phone: '(303) 555-0100' });
  ensureAdmin(db, { email: 'admin@lf.test', password: 'adminpass1', name: 'Morgan Lee' });
  app = createApp(db, { noTimers: true, sms: { configured: true, from: '+13035550100', send: async (to, body) => { texts.push({ to, body }); return 'SM1'; }, checkSignature: () => true } });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
function client() {
  let cookie = '';
  return async (p, { method, body } = {}) => {
    const res = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'), headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    return { status: res.status, data: (res.headers.get('content-type') || '').includes('json') ? await res.json() : null };
  };
}
const settle = () => new Promise((r) => setTimeout(r, 30));
let tok = 0;
const done = (o) => { const t = `LF${tok++}XYZ`; const id = Number(db.prepare("INSERT INTO rides (type, customer_name, customer_phone, address, lat, lng, scheduled_at, status, completed_at, lang, track_token, driver_id) VALUES (?, ?, ?, '1500 Pearl St', 40.019, -105.274, ?, 'completed', ?, ?, ?, ?)")
  .run(o.type || 'pickup', o.name, o.phone || null, new Date(Date.now() - 3600000).toISOString(), new Date(Date.now() - 1800000).toISOString(), o.lang || null, t, o.driver || null).lastInsertRowid); return { id, t }; };
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('lost and found: off until switched on, then drivers add, customers are texted, the desk marks picked up', async () => {
  const admin = client(); await admin('/api/login', { body: { email: 'admin@lf.test', password: 'adminpass1' } });
  assert.equal((await admin('/api/lost')).status, 403, 'off to start');
  assert.equal((await admin('/api/settings', { method: 'PATCH', body: { features_on: 'lostfound,again' } })).status, 200);
  await admin('/api/users', { body: { name: 'Dee Driver', email: 'dee@lf.test', role: 'driver', password: 'driverpass1' } });
  await admin('/api/users', { body: { name: 'Al Other', email: 'al@lf.test', role: 'driver', password: 'driverpass1' } });
  const d = client(); const dee = (await d('/api/login', { body: { email: 'dee@lf.test', password: 'driverpass1' } })).data.user;
  const al = client(); await al('/api/login', { body: { email: 'al@lf.test', password: 'driverpass1' } });
  const es = done({ name: 'Rosa Vega', phone: '3035550111', lang: 'es', driver: dee.id });
  const en = done({ name: 'Lou Park', phone: '3035550122', driver: dee.id });
  // A driver sees only their own rides, by first name.
  const rides = (await d('/api/lost/rides')).data.rides;
  assert.deepEqual(rides.map((r) => r.customer).sort(), ['Lou', 'Rosa']);
  assert.equal((await al('/api/lost/rides')).data.rides.length, 0);
  for (const bad of [{ what: '' }, { what: 'x' }, { what: 'Phone', photo: 'data:text/html;base64,PGI+' }]) assert.equal((await d('/api/lost', { body: bad })).status, 400, JSON.stringify(bad));
  assert.equal((await al('/api/lost', { body: { what: 'Phone', ride_id: es.id } })).status, 403, 'not their ride');
  assert.equal((await d('/api/lost', { body: { what: 'Phone', ride_id: 99999 } })).status, 404);
  texts.length = 0;
  const a = await d('/api/lost', { body: { what: '  A black   umbrella ', ride_id: es.id, photo: PNG, text_customer: true } });
  assert.equal(a.status, 201); assert.equal(a.data.texted, true); assert.equal(a.data.item.what, 'A black umbrella');
  await settle();
  assert.equal(texts[0].to, '+13035550111');
  assert.equal(texts[0].body, 'Maple Motors: encontramos algo que se quedó en el shuttle después de su viaje: A black umbrella. Se lo guardamos. Responda a este mensaje o llame al (303) 555-0100 para recuperarlo.');
  await d('/api/lost', { body: { what: 'Sunglasses', ride_id: en.id, text_customer: false } });
  await d('/api/lost', { body: { what: 'Water bottle' } });
  await settle(); assert.equal(texts.length, 1, 'only when asked');
  // The desk sees full names and phones; a driver sees their own, by first name.
  const list = (await admin('/api/lost')).data.items;
  assert.equal(list.length, 3); const um = list.find((x) => x.what === 'A black umbrella');
  assert.equal(um.ride.customer, 'Rosa Vega'); assert.equal(um.ride.phone, '3035550111'); assert.equal(um.found_by, 'Dee Driver'); assert.equal(um.has_photo, true);
  const mine = (await d('/api/lost')).data.items; assert.equal(mine.find((x) => x.what === 'A black umbrella').ride.customer, 'Rosa'); assert.equal(mine[0].ride ? mine.find((x) => x.ride).ride.phone : '', '');
  assert.equal((await al('/api/lost')).data.items.length, 0);
  // Photo: staff and the finder only.
  const ph = await fetch(`${base}/api/lost/${um.id}/photo`); assert.equal(ph.status, 401);
  // Only the desk marks it picked up.
  assert.equal((await d(`/api/lost/${um.id}`, { method: 'PATCH', body: { status: 'returned' } })).status, 403);
  assert.equal((await admin(`/api/lost/${um.id}`, { method: 'PATCH', body: { status: 'gone' } })).status, 400);
  const back = await admin(`/api/lost/${um.id}`, { method: 'PATCH', body: { status: 'returned' } });
  assert.equal(back.data.item.status, 'returned'); assert.equal(back.data.item.returned_by, 'Morgan Lee');
  assert.equal((await admin('/api/lost')).data.items.length, 2);
  assert.equal((await admin('/api/lost?show=all')).data.items.length, 3);
});

test('book this again: the tracking page offers it after a finished ride, and the booking page fills in', async () => {
  const r = done({ name: 'Sam Ito', phone: '3035550144', lang: 'es', type: 'dropoff' });
  const t = (await client()(`/api/public/track/${r.t}`)).data;
  assert.equal(t.book_again, true);
  const again = await client()(`/api/public/track/${r.t}/again`);
  assert.equal(again.status, 200);
  assert.deepEqual(again.data, { type: 'dropoff', customer_name: 'Sam Ito', address: '1500 Pearl St', lat: 40.019, lng: -105.274, lang: 'es', phone_end: '44' });
  // Booking with the same number: leave the phone empty and send the code.
  const cust = client();
  const book = await cust('/api/public/rides', { body: { type: 'dropoff', customer_name: 'Sam Ito', customer_phone: '', again: r.t, address: '1500 Pearl St', lat: 40.019, lng: -105.274, scheduled_at: new Date(Date.now() + 2 * 86400000).toISOString(), lang: 'es' } });
  assert.equal(book.status, 201, JSON.stringify(book.data));
  const row = db.prepare('SELECT customer_phone FROM rides WHERE track_token = ?').get(book.data.token);
  assert.equal(row.customer_phone, '3035550144');
  // A wrong code doesn't fill a phone in.
  const bad = await cust('/api/public/rides', { body: { type: 'dropoff', customer_name: 'Sam Ito', customer_phone: '', again: 'NOPE1234', address: '1500 Pearl St', lat: 40.019, lng: -105.274, scheduled_at: new Date(Date.now() + 2 * 86400000).toISOString() } });
  assert.equal(bad.status, 400);
  // A ride that isn't finished, or whose details were cleared: no offer.
  const open = db.prepare("SELECT track_token FROM rides WHERE status = 'requested' LIMIT 1").get();
  assert.equal((await client()(`/api/public/track/${open.track_token}`)).data.book_again, false);
  assert.equal((await client()(`/api/public/track/${open.track_token}/again`)).status, 404);
  db.prepare("UPDATE rides SET cleared_at = ?, customer_name = 'Customer' WHERE id = ?").run(new Date().toISOString(), r.id);
  assert.equal((await client()(`/api/public/track/${r.t}/again`)).status, 404);
  // Switched off: no offer.
  const admin = client(); await admin('/api/login', { body: { email: 'admin@lf.test', password: 'adminpass1' } });
  await admin('/api/settings', { method: 'PATCH', body: { features_on: '' } });
  const r2 = done({ name: 'Kim Bo', phone: '3035550155' });
  assert.equal((await client()(`/api/public/track/${r2.t}`)).data.book_again, false);
  assert.equal((await client()(`/api/public/track/${r2.t}/again`)).status, 403);
});

test('still waiting after 14 days: the desk is reminded once, and can let it go', async () => {
  const admin = client(); await admin('/api/login', { body: { email: 'admin@lf.test', password: 'adminpass1' } });
  await admin('/api/settings', { method: 'PATCH', body: { features_on: 'lostfound,again' } });
  const id = (await admin('/api/lost', { body: { what: 'A blue scarf', text_customer: false } })).data.item.id;
  db.prepare('UPDATE lost_items SET found_at = ? WHERE id = ?').run(new Date(Date.now() - 15 * 86400000).toISOString(), id);
  const it = (await admin('/api/lost')).data.items.find((x) => x.id === id); assert.equal(it.days, 15);
  assert.ok(app.locals.lostNudge() >= 1, 'reminded');
  assert.equal(app.locals.lostNudge(), 0, 'only once');
  assert.equal((await admin(`/api/lost/${id}`, { method: 'PATCH', body: { status: 'thrown' } })).status, 400);
  assert.equal((await admin(`/api/lost/${id}`, { method: 'PATCH', body: { status: 'let_go' } })).data.item.status, 'let_go');
  assert.ok(!(await admin('/api/lost')).data.items.some((x) => x.id === id), 'off the list');
});
