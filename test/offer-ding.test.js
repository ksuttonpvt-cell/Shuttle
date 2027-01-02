// The ride-offer ding: real road numbers, "adds about X min before you're back", pick ups with
// no map pin, drivers who are moving, and a different alert kind for each driver notification.
process.removeAllListeners('warning');
const { seedTestSite } = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');
const { estimateMatrix } = require('../src/routing');

const DEALER = { lat: 40.0236, lng: -105.2405 };
const pushes = [];
let roadsWork = true; let roadCalls = 0;
// A pretend road service: twice the straight-line time, a bit more distance than the guess.
const router = {
  async matrix(points) {
    roadCalls++;
    if (!roadsWork) throw new Error('down');
    const m = estimateMatrix(points);
    return { seconds: m.seconds.map((row) => row.map((v) => v * 2)), meters: m.meters.map((row) => row.map((v) => v * 1.1)) };
  },
};
const found = new Map(); // address -> pin the pretend address search finds
let server; let base; let theApp; let db; let admin;
before(async () => {
  db = seedTestSite(openDb(':memory:'));
  ensureAdmin(db, { email: 'admin@test.local', password: 'adminpass1', name: 'Admin' });
  const pushSender = async (sub, payload) => { pushes.push({ endpoint: sub.endpoint, ...JSON.parse(payload) }); };
  theApp = createApp(db, { publicUrl: 'https://shuttle.test', pushSender, noTimers: true, router, geocoder: async (text) => (found.has(text) ? [found.get(text)] : []) });
  await new Promise((r) => { server = theApp.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
  admin = client(); await admin('/api/login', { body: { email: 'admin@test.local', password: 'adminpass1' } });
});
after(() => server.close());
function client() {
  let cookie = '';
  return async (path, { method, body } = {}) => {
    const res = await fetch(base + path, {
      method: method || (body ? 'POST' : 'GET'),
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, data: await res.json().catch(() => null) };
  };
}
const settle = () => new Promise((r) => setTimeout(r, 60));
const sweep = async () => { const made = theApp.locals.offerSweep(); await theApp.locals.offersSent(); await settle(); return made; };
const soon = () => new Date(Date.now() + 10 * 60000).toISOString();
const drivers = {};
async function driver(key) {
  if (drivers[key]) return drivers[key];
  await admin('/api/users', { body: { name: `${key} Driver`, email: `${key}@t.l`, role: 'driver', password: 'driverpw1' } });
  const v = (await admin('/api/vehicles', { body: { name: `Van ${key}` } })).data.vehicle;
  const c = client();
  const me = (await c('/api/login', { body: { email: `${key}@t.l`, password: 'driverpw1' } })).data.user;
  await c('/api/driver/shift', { body: { on_duty: true, vehicle_id: v.id } });
  await c('/api/push/subscribe', { body: { subscription: { endpoint: `https://push.test/${key}`, keys: { p256dh: 'x', auth: 'y' } } } });
  drivers[key] = { c, id: me.id, off: () => c('/api/driver/shift', { body: { on_duty: false } }) };
  return drivers[key];
}
const clearRides = () => { db.prepare("UPDATE rides SET status = 'cancelled' WHERE status NOT IN ('completed','cancelled')").run(); db.prepare("UPDATE ride_offers SET status = 'expired' WHERE status = 'pending'").run(); };


test('a driver finishing a drop-off hears how much longer the trip back takes, by road', async () => {
  const dana = await driver('dana');
  const DROP = { lat: 40.0150, lng: -105.2600 }; const SAM = { lat: 40.0180, lng: -105.2560 };
  // Dana is on the way to drop someone off, a little past where Sam is waiting.
  const drop = (await admin('/api/rides', { body: { type: 'dropoff', customer_name: 'Dee Drop', address: '4th St', ...DROP, scheduled_at: soon() } })).data.ride;
  await admin(`/api/rides/${drop.id}`, { method: 'PATCH', body: { driver_id: dana.id } });
  await admin(`/api/rides/${drop.id}`, { method: 'PATCH', body: { status: 'onboard' } });
  assert.equal(db.prepare('SELECT driver_id FROM rides WHERE id = ?').get(drop.id).driver_id, dana.id);
  await dana.c('/api/driver/location', { body: { lat: 40.0230, lng: -105.2500 } }); // still on the way there
  const sam = (await admin('/api/rides', { body: { type: 'pickup', customer_name: 'Sam Near', address: '3rd St', ...SAM, scheduled_at: soon() } })).data.ride;
  pushes.length = 0; roadCalls = 0;
  const made = await sweep();
  const o = made.find((x) => x.ride_id === sam.id);
  assert.ok(o && o.driver_id === dana.id, 'offered to Dana');
  assert.ok(roadCalls >= 1, 'checked on real roads');
  // Extra minutes, by road: from the drop-off to Sam, a stop, Sam to the dealership, minus going straight back.
  const m = await router.matrix([DROP, SAM, DEALER]); const min = (i, j) => m.seconds[i][j] / 60;
  const extra = Math.max(1, Math.round(min(0, 1) + 3 + min(1, 2) - min(0, 2)));
  const row = db.prepare('SELECT * FROM ride_offers WHERE id = ?').get(o.id);
  assert.equal(row.extra_minutes, extra);
  assert.equal(row.busy, 1, 'finishing a ride');
  assert.equal(row.moving, 0);
  const mine = (await dana.c('/api/offers/mine')).data.offer;
  assert.equal(mine.extra_minutes, extra);
  const note = pushes.find((p) => p.endpoint === 'https://push.test/dana');
  assert.equal(note.kind, 'offer');
  assert.match(note.body, new RegExp(`adds about ${extra} min before you're back`));
  assert.match(note.title, /when you finish/);
  clearRides(); await dana.off();
});

test('if the road service is down, the straight-line guess is used and the ding still goes out', async () => {
  const eve = await driver('eve');
  await eve.c('/api/driver/shift', { body: { on_duty: true } });
  await eve.c('/api/driver/location', { body: { lat: 40.02, lng: -105.25 } });
  const r = (await admin('/api/rides', { body: { type: 'pickup', customer_name: 'Gus Guess', address: 'Pine St', lat: 40.021, lng: -105.252, scheduled_at: soon() } })).data.ride;
  roadsWork = false; pushes.length = 0;
  try {
    const made = await sweep();
    const o = made.find((x) => x.ride_id === r.id);
    assert.ok(o, 'still offered');
    const row = db.prepare('SELECT * FROM ride_offers WHERE id = ?').get(o.id);
    assert.equal(row.ready, 1, 'shown to the driver');
    assert.ok(row.extra_minutes >= 1);
    assert.ok(pushes.find((p) => p.kind === 'offer' && /Gus Guess/.test(p.body)));
  } finally { roadsWork = true; clearRides(); await eve.off(); }
});

test('a driver who is moving gets longer to answer, and the ding says so', async () => {
  const mo = await driver('mo');
  await mo.c('/api/driver/shift', { body: { on_duty: true } });
  await mo.c('/api/driver/location', { body: { lat: 40.02, lng: -105.25, speed: 12 } });
  const r = (await admin('/api/rides', { body: { type: 'pickup', customer_name: 'Val Moving', address: 'Elm', lat: 40.021, lng: -105.252, scheduled_at: soon() } })).data.ride;
  const o = (await sweep()).find((x) => x.ride_id === r.id);
  const mine = (await mo.c('/api/offers/mine')).data.offer;
  assert.equal(mine.id, o.id);
  assert.equal(mine.moving, 1);
  assert.ok(mine.seconds_left > 150, `three minutes to answer, got ${mine.seconds_left}`);
  // Standing still: the usual 90 seconds.
  clearRides();
  await mo.c('/api/driver/location', { body: { lat: 40.02, lng: -105.25, speed: 0 } });
  const r2 = (await admin('/api/rides', { body: { type: 'pickup', customer_name: 'Val Still', address: 'Elm', lat: 40.021, lng: -105.252, scheduled_at: soon() } })).data.ride;
  await sweep();
  const still = (await mo.c('/api/offers/mine')).data.offer;
  assert.equal(still.ride_id, r2.id);
  assert.equal(still.moving, 0);
  assert.ok(still.seconds_left <= 90);
  clearRides(); await mo.off();
});

test('a pick up with no map pin is looked up again before it is offered', async () => {
  const pia = await driver('pia');
  await pia.c('/api/driver/shift', { body: { on_duty: true } });
  await pia.c('/api/driver/location', { body: { lat: 40.02, lng: -105.25 } });
  found.set('1200 Found Ave', { lat: 40.019, lng: -105.249 });
  const r = (await admin('/api/rides', { body: { type: 'pickup', customer_name: 'Fay Found', address: '1200 Found Ave', scheduled_at: soon() } })).data.ride;
  db.prepare('UPDATE rides SET lat = NULL, lng = NULL WHERE id = ?').run(r.id); // its pin wasn't found at booking
  assert.deepEqual(theApp.locals.offerSweep(), [], 'waits for the lookup');
  await settle();
  const pin = db.prepare('SELECT lat, lng FROM rides WHERE id = ?').get(r.id);
  assert.equal(pin.lat, 40.019, 'the pin is saved on the ride');
  const o = (await sweep()).find((x) => x.ride_id === r.id);
  assert.ok(o && o.miles != null, 'offered with a real distance');
  clearRides();

  // Still not found: offered anyway, and the ding says the address isn't on the map.
  const lost = (await admin('/api/rides', { body: { type: 'pickup', customer_name: 'Lou Lost', address: 'Nowhere Rd', scheduled_at: soon() } })).data.ride;
  db.prepare('UPDATE rides SET lat = NULL, lng = NULL WHERE id = ?').run(lost.id);
  theApp.locals.offerSweep(); await settle();
  pushes.length = 0;
  const o2 = (await sweep()).find((x) => x.ride_id === lost.id);
  assert.ok(o2, 'still offered');
  assert.equal(o2.miles, null);
  const mine = (await pia.c('/api/offers/mine')).data.offer;
  assert.equal(mine.miles, null);
  assert.equal(mine.extra_minutes, null);
  assert.match(pushes.find((p) => p.kind === 'offer').body, /Nowhere Rd isn't on the map/);
  clearRides(); await pia.off();
});

test('each driver notification says what kind it is, so the phone can buzz it differently', async () => {
  const kay = await driver('kay');
  await kay.c('/api/driver/shift', { body: { on_duty: true } });
  await admin('/api/settings', { method: 'PATCH', body: { ride_offers: '0' } });
  try {
    pushes.length = 0;
    const r = (await admin('/api/rides', { body: { type: 'pickup', customer_name: 'Ned New', address: 'Oak', lat: 40.02, lng: -105.25, scheduled_at: soon() } })).data.ride;
    await settle();
    assert.ok(pushes.find((p) => p.endpoint === 'https://push.test/kay' && p.kind === 'waiting'), 'new ride waiting');
    pushes.length = 0;
    await admin(`/api/rides/${r.id}`, { method: 'PATCH', body: { driver_id: kay.id } });
    await settle();
    assert.ok(pushes.find((p) => p.endpoint === 'https://push.test/kay' && p.kind === 'assigned'), 'given to you');
    pushes.length = 0;
    await admin(`/api/rides/${r.id}`, { method: 'PATCH', body: { status: 'cancelled', cancel_reason: 'Customer got a ride' } });
    await settle();
    assert.ok(pushes.find((p) => p.endpoint === 'https://push.test/kay' && p.kind === 'cancelled'), 'cancelled');
  } finally { await admin('/api/settings', { method: 'PATCH', body: { ride_offers: '1' } }); clearRides(); await kay.off(); }
});
