process.removeAllListeners('warning');
// The lobby kiosk: a tablet set up once with a manager's link books rides as that kiosk, shows the
// business's own settings, and can be switched off. It never sees anything else.
const { seedTestSite } = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');

let server; let base;
before(async () => {
  const db = seedTestSite(openDb(':memory:'));
  ensureAdmin(db, { email: 'admin@test.local', password: 'adminpass1', name: 'Admin' });
  const app = createApp(db, { geocoder: async () => [{ label: '1500 Pearl St, Boulder', lat: 40.019, lng: -105.274 }] });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

function client() {
  let cookies = {};
  const call = async (path, { method, body } = {}) => {
    const res = await fetch(base + path, {
      method: method || (body ? 'POST' : 'GET'),
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), Cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ') },
      body: body ? JSON.stringify(body) : undefined, redirect: 'manual',
    });
    for (const c of res.headers.getSetCookie ? res.headers.getSetCookie() : []) { const [kv] = c.split(';'); const i = kv.indexOf('='); cookies[kv.slice(0, i)] = kv.slice(i + 1); }
    const type = res.headers.get('content-type') || '';
    return { status: res.status, data: type.includes('json') ? await res.json() : null, location: res.headers.get('location'), type };
  };
  call.cookies = () => cookies;
  return call;
}

let admin; let tablet; let kioskId;
test('a manager sets the kiosk up and a tablet joins with the one-time link', async () => {
  admin = client();
  assert.equal((await admin('/api/login', { body: { email: 'admin@test.local', password: 'adminpass1' } })).status, 200);
  const saved = await admin('/api/kiosk/admin/config', { method: 'PUT', body: {
    greeting: 'Hello!\nNeed a lift?', theme: 'neon', places: [{ name: 'Downtown', address: '1500 Pearl St', lat: 40.019, lng: -105.274 }, { name: '', address: 'no name' }],
    slides: [{ text: 'Tire special', from: '2000-01-01', until: '2099-12-31' }, { text: 'Gone', until: '2001-01-01' }, { text: '' }],
    banner: { text: 'Closed Thursday', from: '2000-01-01' }, thank_you: { kind: 'coupon', code: 'SHUTTLE10' }, slide_seconds: 7, reset_after: 60,
  } });
  assert.equal(saved.status, 200);
  const c = saved.data.config;
  assert.equal(c.theme, 'light', 'unknown values fall back');
  assert.equal(c.places.length, 1, 'places need a name and an address');
  assert.equal(c.slides.length, 2, 'empty slides are dropped');
  assert.equal(c.slide_seconds, 5, 'only the offered timings');
  const made = await admin('/api/kiosk/admin/kiosks', { body: { name: 'Service lobby' } });
  assert.equal(made.status, 201); kioskId = made.data.kiosk.id;
  const t = new URL(made.data.setup_url).searchParams.get('t');

  tablet = client();
  assert.equal((await tablet('/api/kiosk/state')).status, 401, 'not a kiosk yet');
  assert.equal((await tablet('/kiosk/setup?t=wrong-token-that-is-long-enough')).status, 404);
  const setup = await tablet(`/kiosk/setup?t=${encodeURIComponent(t)}`);
  assert.equal(setup.status, 302);
  assert.ok(tablet.cookies().kiosk, 'the tablet keeps a kiosk cookie');
  assert.ok(!tablet.cookies().sid, 'but no staff sign-in');
  const page = await fetch(`${base}/kiosk`, { headers: { Cookie: `kiosk=${tablet.cookies().kiosk}` } });
  assert.equal(page.headers.get('referrer-policy'), 'strict-origin', 'map tiles need to know which site is asking');
  const st = (await tablet('/api/kiosk/state')).data;
  assert.equal(st.kiosk.name, 'Service lobby');
  assert.equal(st.config.greeting, 'Hello!\nNeed a lift?');
  assert.deepEqual(st.config.slides.map((x) => x.text), ['Tire special'], 'only slides showing today');
  assert.equal(st.config.banner.text, 'Closed Thursday');
  assert.equal(st.business.name, 'Corwin Toyota of Boulder');
  // Kept on the tablet for when the shuttle can't be reached: book on your phone instead.
  assert.match(st.fallback.url, /\/request$/);
  assert.match(st.fallback.qr, /^data:image\/png;base64,/);
  // A kiosk can't do anything staff do.
  assert.equal((await tablet('/api/rides?scope=open')).status, 401);
  assert.equal((await tablet('/api/kiosk/admin')).status, 401);
  assert.equal((await tablet('/api/drivers/live')).status, 401);
});

test('customers book on the kiosk: the ride carries the kiosk name; stars are saved once', async () => {
  assert.equal((await tablet('/api/kiosk/ride', { body: { type: 'dropoff', customer_name: 'Taylor' } })).status, 400, 'a mobile number is asked for');
  const r = await tablet('/api/kiosk/ride', { body: { type: 'dropoff', address: '1500 Pearl St, Boulder', lat: 40.019, lng: -105.274, customer_name: 'Taylor Brooks', customer_phone: '(303) 555-0177', passengers: 2 } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.ok(r.data.track_url.includes('/t/'));
  const ride = (await admin('/api/rides?scope=open')).data.rides.find((x) => x.id === r.data.ride_id);
  assert.deepEqual([ride.source, ride.kiosk_name, ride.customer_name, ride.passengers], ['kiosk', 'Service lobby', 'Taylor Brooks', 2]);
  assert.equal((await tablet('/api/kiosk/rate', { body: { stars: 9 } })).status, 400);
  assert.equal((await tablet('/api/kiosk/rate', { body: { stars: 5, ride_id: r.data.ride_id } })).status, 201);
  await tablet('/api/kiosk/rate', { body: { stars: 1, ride_id: r.data.ride_id } });
  const k = (await admin('/api/kiosk/admin')).data.kiosks.find((x) => x.id === kioskId);
  assert.deepEqual([k.rides_today, k.ratings, k.stars], [1, 1, 5]);
});

test('breakfast and lunch spots: shown in their hours, and the kiosk books the ride back', async () => {
  const saved = await admin('/api/kiosk/admin/config', { method: 'PUT', body: {
    breakfast_from: '00:00', breakfast_until: '23:59', lunch_from: '25:00', lunch_until: 'x',
    places: [{ name: 'Sunrise Pancakes', address: '410 Main St, Boulder', lat: 40.02, lng: -105.27, kind: 'breakfast', stay: 60 },
      { name: 'Deli', address: '55 Market St, Boulder', lat: 40.01, lng: -105.28, kind: 'lunch', stay: 7 },
      { name: 'Library', address: '300 Oak St, Boulder', lat: 40.03, lng: -105.26, kind: 'nope' }] } });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  const c = saved.data.config;
  assert.deepEqual(c.places.map((p) => [p.kind, p.stay]), [['breakfast', 60], ['lunch', 45], ['any', 45]], 'odd kinds and stays fall back');
  assert.deepEqual([c.lunch_from, c.lunch_until], ['11:00', '14:00'], 'bad lunch hours fall back');
  assert.equal((await tablet('/api/kiosk/state')).data.meal, 'breakfast');

  // Breakfast, back in an hour: a pick up from the same spot, linked to the drop off.
  const r = await tablet('/api/kiosk/ride', { body: { type: 'dropoff', address: '410 Main St, Boulder', lat: 40.02, lng: -105.27, customer_name: 'Bea Early', customer_phone: '(303) 555-0190', back_in: 60 } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.ok(r.data.back && r.data.back.ride_id && r.data.back.at, JSON.stringify(r.data.back));
  const mins = (Date.parse(r.data.back.at) - Date.now()) / 60000;
  assert.ok(mins > 60 && mins < 140, `back in ${mins} min`);
  const open = (await admin('/api/rides?scope=open')).data.rides;
  const back = open.find((x) => x.id === r.data.back.ride_id); const drop = open.find((x) => x.id === r.data.ride_id);
  assert.deepEqual([back.type, back.address, back.return_of, back.kiosk_name, back.customer_phone], ['pickup', '410 Main St, Boulder', drop.id, 'Service lobby', drop.customer_phone]);
  assert.match(back.notes, /Back from breakfast at Sunrise Pancakes: about 60 min after the drop off/);
  assert.match(drop.notes, /Back from breakfast: pick up booked for about/);

  // When the car is ready: about two hours ahead, and the desk texts them first.
  const w = await tablet('/api/kiosk/ride', { body: { type: 'dropoff', address: '410 Main St, Boulder', lat: 40.02, lng: -105.27, customer_name: 'Wes Ready', customer_phone: '(303) 555-0191', back: 'ready' } });
  assert.equal(w.status, 201); assert.equal(w.data.back.ready, true);
  assert.match((await admin('/api/rides?scope=open')).data.rides.find((x) => x.id === w.data.back.ride_id).notes, /when their car is ready\. Text them first/);

  // Not a meal spot, or no answer: just the drop off.
  const n = await tablet('/api/kiosk/ride', { body: { type: 'dropoff', address: '300 Oak St, Boulder', lat: 40.03, lng: -105.26, customer_name: 'Lib Rary', customer_phone: '(303) 555-0192', back_in: 60 } });
  assert.equal(n.status, 201); assert.equal(n.data.back, null);

  // Outside breakfast and lunch hours there's no meal, and nothing is marked: no meal either.
  await admin('/api/kiosk/admin/config', { method: 'PUT', body: { breakfast_from: '00:00', breakfast_until: '00:01', lunch_from: '00:01', lunch_until: '00:02' } });
  const at = new Date().toLocaleTimeString('en-GB', { timeZone: 'America/Denver', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  if (at >= '00:03') assert.equal((await tablet('/api/kiosk/state')).data.meal, null);
  await admin('/api/kiosk/admin/config', { method: 'PUT', body: { places: [] } });
  for (const id of [r.data.ride_id, r.data.back.ride_id, w.data.ride_id, w.data.back.ride_id, n.data.ride_id]) await admin(`/api/rides/${id}`, { method: 'PATCH', body: { status: 'cancelled' } });
});

test('managers preview it; photos only for the kiosk and managers; switched off means nothing', async () => {
  const pv = await admin('/api/kiosk/state');
  assert.equal(pv.status, 200); assert.equal(pv.data.preview, true);
  // Typing an address in the preview looks it up too (it used to bounce the preview to sign-in and back).
  const geo = await admin('/api/kiosk/geocode?q=1500%20Pearl');
  assert.equal(geo.status, 200); assert.match(JSON.stringify(geo.data), /1500 Pearl St/);
  assert.equal((await client()('/api/kiosk/geocode?q=1500%20Pearl')).status, 401, 'not for anyone else');
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]), Buffer.alloc(200000, 7), Buffer.from([0xff, 0xd9])]).toString('base64'); // a real photo: bigger than 100 KB
  const ph = await admin('/api/kiosk/admin/photos', { body: { data: `data:image/jpeg;base64,${jpeg}` } });
  assert.equal(ph.status, 201);
  assert.equal((await tablet(`/kiosk/photo/${ph.data.id}`)).status, 200);
  assert.equal((await client()(`/kiosk/photo/${ph.data.id}`)).status, 404, 'not for anyone else');
  await admin(`/api/kiosk/admin/kiosks/${kioskId}`, { method: 'PATCH', body: { active: false } });
  assert.equal((await tablet('/api/kiosk/state')).status, 401);
  assert.equal((await tablet('/api/kiosk/ride', { body: { type: 'dropoff', customer_name: 'X', customer_phone: '3035550100' } })).status, 401);
  // A driver isn't a manager.
  await admin('/api/users', { body: { first_name: 'Dee', last_name: 'Drive', email: 'dee.k@test.local', roles: ['driver'], password: 'drivepass11' } });
  const dee = client(); await dee('/api/login', { body: { email: 'dee.k@test.local', password: 'drivepass11' } });
  assert.equal((await dee('/api/kiosk/admin')).status, 403);
});
