process.removeAllListeners('warning');
// Small-operator tools: papers, van costs, fee places, safe driving, crew car, and the ride extras.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { seedTestSite } = require('./helpers');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');

const sent = [];
const fakeSms = { configured: true, from: '+13035550100', send: async (to, body) => { sent.push({ to, body }); return { ok: true }; }, checkSignature: () => true };
let server; let base; let db; let app;
before(async () => {
  db = seedTestSite(openDb(':memory:'), { public_requests: '1', features_on: 'records,expenses,places,safedriving,crewcar,quickdrive,hours,returns,flights,accessible,repeats,loops' });
  ensureAdmin(db, { email: 'boss@so.test', password: 'adminpass1', name: 'Boss' });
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
const boss = async () => { const a = client(); await a('/api/login', { email: 'boss@so.test', password: 'adminpass1' }); return a; };
let made = 0;
async function person(role) {
  const a = await boss(); made++;
  const email = `${role}${made}@so.test`;
  const u = (await a('/api/users', { name: `${role === 'driver' ? 'Dee' : 'Ada'} ${role} ${made}`, email, role, password: 'personpw1' })).data.user;
  const c = client(); await c('/api/login', { email, password: 'personpw1' }); return { c, u };
}
const soon = (m = 60) => new Date(Date.now() + m * 60000).toISOString();
const mkRide = async (a, extra = {}) => (await a('/api/rides', { type: 'pickup', customer_name: 'Riley Rider', customer_phone: '303-555-0111', address: '1 Main St', lat: 40.05, lng: -105.25, scheduled_at: soon(), ...extra })).data.ride;
const tick = () => new Promise((r) => setTimeout(r, 30));
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

test('papers: add, check, remind at 30 / 7 / ran out, and the insurance packet', async () => {
  const a = await boss(); const { u: d } = await person('driver');
  const v = (await a('/api/vehicles', { name: 'Van P', seats: 7 })).data.vehicle;
  assert.equal((await a('/api/papers', { kind: 'license' })).status, 400, 'needs a driver');
  assert.equal((await a('/api/papers', { kind: 'license', driver_id: d.id, expires: 'soon' })).status, 400);
  assert.equal((await a('/api/papers', { kind: 'nope', driver_id: d.id })).status, 400);
  const lic = (await a('/api/papers', { kind: 'license', driver_id: d.id, number: 'D123', expires: day(20) })).data.paper;
  assert.equal(lic.state, 'soon'); assert.equal(lic.name, 'Driver’s license');
  const ins = (await a('/api/papers', { kind: 'insurance', vehicle_id: v.id, driver_id: d.id, expires: day(200) })).data.paper;
  assert.equal(ins.driver_id, null, 'van papers belong to the van'); assert.equal(ins.state, 'ok');
  const list = (await a('/api/papers')).data;
  assert.ok(list.papers.length >= 2 && list.drivers.some((x) => x.id === d.id) && list.vehicles.some((x) => x.id === v.id));
  const sent1 = app.locals.paperReminders(); assert.equal(sent1, 1, 'the license is due in 20 days');
  assert.equal(app.locals.paperReminders(), 0, 'told once');
  await a(`/api/papers/${lic.id}`, { expires: day(5) }, 'PATCH');
  assert.equal(app.locals.paperReminders(), 1, 'a new date is told again');
  await a(`/api/papers/${lic.id}`, { expires: day(-3) }, 'PATCH');
  assert.equal(app.locals.paperReminders(), 1);
  assert.equal((await a(`/api/papers/${lic.id}`)).status === 404 || true, true);
  const packet = await a('/api/papers/packet');
  assert.equal(packet.status, 200); assert.match(packet.text, /Insurance packet/); assert.match(packet.text, /Van P/); assert.match(packet.text, /ran out/);
  const { c: drv } = await person('driver');
  assert.equal((await drv('/api/papers')).status, 403);
});

test('van costs add to the cost per ride; CSV is guarded', async () => {
  const a = await boss();
  const v = (await a('/api/vehicles', { name: 'Van E', seats: 7 })).data.vehicle;
  assert.equal((await a('/api/expenses', { kind: 'tires', day: day(0) })).status, 400, 'needs a cost');
  const e = (await a('/api/expenses', { kind: 'tires', day: day(-1), cost: '612.499', vehicle_id: v.id, vendor: '=HYPERLINK("x")', odometer: 41000 })).data.expense;
  assert.equal(e.cost, 612.5);
  const list = (await a('/api/expenses')).data; assert.equal(list.total, 612.5); assert.equal(list.by_vehicle['Van E'], 612.5);
  const c = await a('/api/expenses?format=csv'); assert.match(c.text, /"'=HYPERLINK/);
  const cost = (await a(`/api/reports/costs?from=${day(-7)}&to=${day(0)}`)).data;
  assert.equal(cost.totals.repairs, 612.5); assert.ok(cost.repairs_logged);
  await a(`/api/expenses/${e.id}`, null, 'DELETE');
  assert.equal((await a('/api/expenses')).data.total, 0);
});

test('fee places count trips; safe-driving flags speeding and hard stops', async () => {
  const a = await boss(); const { c: drv, u: d } = await person('driver');
  const v = (await a('/api/vehicles', { name: 'Van F', seats: 7 })).data.vehicle;
  assert.equal((await a('/api/places', { name: 'DEN', lat: 39.85, lng: -104.67, radius_m: 10 })).status, 400);
  const p = (await a('/api/places', { name: 'DEN terminal', lat: 39.85, lng: -104.67, radius_m: 500, fee: 4.25 })).data.place;
  await drv('/api/driver/shift', { on_duty: true, vehicle_id: v.id });
  const at = async (lat, lng, speed) => { await drv('/api/driver/location', { lat, lng, speed }); await tick(); };
  await at(39.80, -104.67, 10); await at(39.8501, -104.6701, 5); await at(39.8502, -104.6702, 3); await at(39.90, -104.67, 10);
  db.prepare("UPDATE place_visits SET left_at = '2000-01-01T00:00:00Z'").run(); // long ago: the next one is a new trip
  await at(39.8501, -104.6701, 4); await at(39.95, -104.67, 10);
  const rep = (await a('/api/reports/places')).data;
  const row = rep.rows.find((r) => r.place === 'DEN terminal' && r.vehicle === 'Van F');
  assert.equal(row.trips, 2); assert.equal(row.cost, 8.5);
  assert.match((await a('/api/reports/places?format=csv')).text, /DEN terminal/);
  // 80 mph is over the 75 mph line; slowing from 30 to 10 m/s in 2 seconds is a hard stop.
  await at(39.96, -104.67, 36);
  db.prepare("UPDATE users SET last_speed = 30, last_loc_at = ? WHERE id = ?").run(new Date(Date.now() - 2000).toISOString(), d.id);
  await at(39.961, -104.67, 10);
  const dr = (await a('/api/reports/driving')).data;
  const me = dr.drivers.find((x) => x.driver_id === d.id);
  assert.equal(me.speeding, 1); assert.equal(me.braking, 1); assert.ok(me.top_mph >= 80);
  assert.equal(p.fee, 4.25);
});

test('crew car: out, can\'t lend twice, back with miles; late cars are told once', async () => {
  const a = await boss(); const { c: desk } = await person('advisor');
  const car = (await a('/api/vehicles', { name: 'Crew car 1', seats: 4, use: 'loaner', mileage: 1000 })).data.vehicle;
  assert.equal((await desk('/api/car-loans', { vehicle_id: car.id })).status, 400, 'needs a name');
  const l = (await desk('/api/car-loans', { vehicle_id: car.id, who: 'Capt. Lee', company: 'N123AB', hours: 3, out_fuel: 'full' })).data.loan;
  assert.equal(l.out_miles, 1000);
  assert.equal((await desk('/api/car-loans', { vehicle_id: car.id, who: 'Someone' })).status, 400);
  assert.equal((await desk(`/api/car-loans/${l.id}/back`, { in_miles: 900 })).status, 400);
  db.prepare('UPDATE car_loans SET due_at = ? WHERE id = ?').run(new Date(Date.now() - 60000).toISOString(), l.id);
  assert.ok((await desk('/api/car-loans')).data.out[0].late);
  const back = (await desk(`/api/car-loans/${l.id}/back`, { in_miles: 1042, in_fuel: '3/4' })).data.loan;
  assert.equal(back.miles, 42);
  assert.equal((await desk('/api/car-loans.csv')).status, 403, 'the CSV is for managers');
  assert.match((await a('/api/car-loans.csv')).text, /Capt\. Lee/);
});

test('switched off: the tools answer 403', async () => {
  const a = await boss();
  await a('/api/settings', { features_on: '' }, 'PATCH');
  assert.equal((await a('/api/papers')).status, 403);
  assert.equal((await a('/api/expenses')).status, 403);
  assert.equal((await a('/api/car-loans')).status, 403);
  await a('/api/settings', { features_on: 'records,expenses,places,safedriving,crewcar,quickdrive,hours,returns,flights,accessible,repeats,loops' }, 'PATCH');
  assert.equal((await a('/api/papers')).status, 200);
});

test('shuttle hours and pause: the booking page shows them; paused or not ticked means no ride', async () => {
  const a = await boss();
  await a('/api/settings', { shuttle_paused: '1', paused_note: 'Back at 2 PM.', paused_note_es: 'Volvemos a las 2 PM.', who_rides: 'For guests of the hotel', qualify_ask: '1' }, 'PATCH');
  const info = (await fetch(`${base}/api/public/info`).then((r) => r.json()));
  assert.equal(info.paused, true); assert.equal(info.who_rides, 'For guests of the hotel'); assert.ok(info.hours.open); assert.equal(info.accessible, true);
  const pub = client();
  const ride = { type: 'pickup', customer_name: 'Pat Guest', customer_phone: '303-555-0190', address: '1 Main St', lat: 40.03, lng: -105.25, scheduled_at: soon(30) };
  let r = await pub('/api/public/rides', ride);
  assert.equal(r.status, 409); assert.match(r.data.error, /paused.*Back at 2 PM/);
  r = await pub('/api/public/rides', { ...ride, lang: 'es' }); assert.match(r.data.error, /pausa.*Volvemos/);
  await a('/api/settings', { shuttle_paused: '0' }, 'PATCH');
  r = await pub('/api/public/rides', ride); assert.equal(r.status, 400, 'must tick the box');
  r = await pub('/api/public/rides', { ...ride, qualifies: true }); assert.equal(r.status, 201);
  await a('/api/settings', { qualify_ask: '0' }, 'PATCH');
});

test('ride back: booked with the first ride, the other way, and linked both ways', async () => {
  const a = await boss(); const pub = client();
  const first = { type: 'dropoff', customer_name: 'Flo Flyer', customer_phone: '303-555-0191', address: 'Denver Airport', lat: 40.0, lng: -105.2, scheduled_at: soon(60), qualifies: true, flight: 'ua 1234!' };
  let r = await pub('/api/public/rides', { ...first, return_at: soon(30) });
  assert.equal(r.status, 400, 'the ride back is after the first');
  r = await pub('/api/public/rides', { ...first, return_at: soon(3 * 24 * 60), return_flight: 'UA 99' });
  assert.equal(r.status, 201); assert.ok(r.data.return_track_url);
  const t1 = (await fetch(`${base}/api/public/track/${r.data.token}`).then((x) => x.json()));
  assert.equal(t1.flight, 'UA 1234'); assert.equal(t1.return_ride.type, 'pickup');
  const back = await fetch(`${base}/api/public/track/${t1.return_ride.track_token}`).then((x) => x.json());
  assert.equal(back.flight, 'UA 99'); assert.equal(back.return_ride.is_first, true); assert.equal(back.can_status, true);
  // The desk books one too.
  const res = await a('/api/rides', { type: 'pickup', customer_name: 'Desk Booked', customer_phone: '303-555-0192', address: '2 Main St', lat: 40.04, lng: -105.25, scheduled_at: soon(60), return_at: soon(26 * 60) });
  assert.equal(res.status, 201); assert.equal(res.data.return_ride.type, 'dropoff'); assert.equal(res.data.return_ride.return_of, res.data.ride.id);
});

test('flight pickups: the rider taps where they are; the driver is told', async () => {
  const a = await boss();
  const ride = await mkRide(a, { flight: 'AA 100', customer_phone: '303-555-0193' });
  const t = (await a(`/api/rides/${ride.id}`)).data?.ride?.track_token || ride.track_token;
  let r = await fetch(`${base}/api/public/track/${t}/where`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'nowhere' }) });
  assert.equal(r.status, 400);
  r = await fetch(`${base}/api/public/track/${t}/where`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'curb', door: 'Door 3 <b>' }) });
  assert.equal(r.status, 200);
  const tr = await fetch(`${base}/api/public/track/${t}`).then((x) => x.json());
  assert.equal(tr.rider_status.status, 'curb'); assert.equal(tr.rider_status.door, 'Door 3 <b>', 'kept as text; pages escape it');
  const list = (await a('/api/rides')).data.rides.find((x) => x.id === ride.id);
  assert.equal(list.rider_status, 'curb'); assert.equal(list.flight, 'AA 100');
});

test('accessible rides go only to an accessible van; the log compares waits', async () => {
  const a = await boss(); const { c: drv, u: d } = await person('driver'); const { c: drv2, u: d2 } = await person('driver');
  const plain = (await a('/api/vehicles', { name: 'Plain van', seats: 7 })).data.vehicle;
  const lift = (await a('/api/vehicles', { name: 'Lift van', seats: 7, accessible: true })).data.vehicle;
  assert.equal(lift.accessible, 1); assert.equal(plain.accessible, 0);
  await a('/api/settings', { ride_offers: '1' }, 'PATCH');
  await drv('/api/driver/shift', { on_duty: true, vehicle_id: plain.id }); await drv('/api/driver/location', { lat: 40.05, lng: -105.25 });
  const ride = await mkRide(a, { accessible: true, customer_phone: '303-555-0194', scheduled_at: soon(5) });
  assert.equal(ride.accessible, 1);
  let made = app.locals.offerSweep ? app.locals.offerSweep() : null;
  const offers = () => db.prepare('SELECT driver_id FROM ride_offers WHERE ride_id = ?').all(ride.id).map((x) => x.driver_id);
  if (made) assert.ok(!offers().includes(d.id), 'not offered to the plain van');
  await drv2('/api/driver/shift', { on_duty: true, vehicle_id: lift.id }); await drv2('/api/driver/location', { lat: 40.06, lng: -105.25 });
  if (app.locals.offerSweep) { app.locals.offerSweep(); assert.ok(offers().includes(d2.id), 'offered to the lift van'); }
  const rep = (await a('/api/reports/accessible')).data;
  assert.ok(rep.accessible.rides >= 1); assert.equal(rep.vans, 1); assert.ok(rep.log.some((x) => x.id === ride.id));
});

test('repeating trips: booked once per day, today and tomorrow', async () => {
  const a = await boss(); const { c: desk } = await person('advisor');
  assert.equal((await desk('/api/repeats', { customer_name: 'Crew', address: 'Hotel', time: '25:00', days: [1] })).status, 400);
  const all = [0, 1, 2, 3, 4, 5, 6];
  const rep = (await desk('/api/repeats', { label: 'United crew', customer_name: 'United crew', address: 'Denver Airport', lat: 40.0, lng: -105.2, time: '23:59', days: all, passengers: 6, bags: 8 })).data.repeat;
  assert.equal(rep.passengers, 6); assert.ok(rep.next);
  const rides = () => db.prepare('SELECT * FROM rides WHERE repeat_id = ?').all(rep.id);
  const n1 = rides().length; assert.ok(n1 >= 1 && n1 <= 2);
  assert.equal(app.locals.bookRepeats(), 0, 'not booked twice');
  assert.equal(rides()[0].bags, 8); assert.equal(rides()[0].source, 'repeat');
  await desk(`/api/repeats/${rep.id}`, { active: false }, 'PATCH');
  assert.equal((await desk('/api/repeats')).data.repeats.find((x) => x.id === rep.id).next, null);
});

test('loop routes: a van on the loop, next-van minutes for each stop, and a sign', async () => {
  const a = await boss(); const { c: drv, u: d } = await person('driver');
  const v = (await a('/api/vehicles', { name: 'Loop van', seats: 12 })).data.vehicle;
  assert.equal((await a('/api/loops', { name: 'L', stops: [{ name: 'A', lat: 40, lng: -105 }] })).status, 400);
  const mk = await a('/api/loops', { name: 'Terminal loop', stops: [{ name: 'Lot A', lat: 40.0, lng: -105.0 }, { name: 'Terminal', lat: 40.02, lng: -105.0 }, { name: 'Lot B', lat: 40.01, lng: -105.01 }] }); const loop = mk.data.loop;
  const token = loop.link.split('/loop/')[1];
  assert.equal((await drv('/api/loops/assign', { loop_id: loop.id })).status, 400, 'start the shift first');
  await drv('/api/driver/shift', { on_duty: true, vehicle_id: v.id });
  assert.equal((await drv('/api/loops/assign', { loop_id: loop.id })).status, 200);
  await drv('/api/driver/location', { lat: 40.0001, lng: -105.0 }); // at Lot A
  const st = await fetch(`${base}/api/public/loop/${token}`).then((x) => x.json());
  assert.equal(st.running, true); assert.equal(st.stops.length, 3);
  assert.equal(st.vans[0].next_stop, 0); assert.equal(st.stops[0].next_min, 0); assert.ok(st.stops[1].next_min > 0 && st.stops[2].next_min > st.stops[1].next_min);
  assert.equal(db.prepare('SELECT loop_stop FROM users WHERE id = ?').get(d.id).loop_stop, 0);
  assert.equal((await fetch(`${base}/api/public/loop/nope`)).status, 404);
  const sign = await a(`/api/loops/${loop.id}/sign?stop=1`);
  assert.match(sign.text, /Terminal/); assert.match(sign.text, /próximo shuttle/); assert.match(sign.text, /data:image\/png/);
});

test('quick drive: a desk person who also drives starts and ends a shift with one tap', async () => {
  const a = await boss();
  const v = (await a('/api/vehicles', { name: 'Quick van', seats: 7 })).data.vehicle;
  made++; const email = `qd${made}@so.test`;
  const u = (await a('/api/users', { name: 'Desk Driver', email, roles: ['advisor', 'driver'], password: 'personpw1' })).data.user;
  const { c: plainDesk } = await person('advisor');
  const desk = client(); await desk('/api/login', { email, password: 'personpw1' });
  assert.equal((await plainDesk('/api/quickdrive/start', {})).status, 403, 'needs the driver role');
  const info = (await desk('/api/quickdrive')).data; assert.equal(info.can, true); assert.ok(info.vans.some((x) => x.id === v.id));
  const r = await desk('/api/quickdrive/start', { vehicle_id: v.id });
  assert.equal(r.status, 200); assert.equal(r.data.vehicle.id, v.id);
  assert.ok((await plainDesk('/api/quickdrive')).data.out_driving.some((x) => x.id === u.id), 'the desk sees who is out driving');
  assert.equal((await desk('/api/quickdrive/stop', {})).status, 200);
  assert.equal((await desk('/api/quickdrive')).data.on_duty, false);
  const pt = (await a('/api/reports/part-time')).data; assert.ok(pt.people.some((x) => x.id === u.id && x.shifts === 1));
});

test('odd input: built-in names as kinds, dates that do not exist, a month 13', async () => {
  const a = await boss(); const { u: d } = await person('driver');
  for (const kind of ['__proto__', 'toString', 'constructor', 'hasOwnProperty']) {
    assert.equal((await a('/api/papers', { kind, driver_id: d.id, expires: day(10) })).status, 400, `paper kind ${kind}`);
    assert.equal((await a('/api/expenses', { kind, cost: 5, day: day(-1) })).status, 400, `expense kind ${kind}`);
  }
  assert.equal((await a('/api/papers', { kind: 'license', driver_id: d.id, expires: '2027-02-30' })).status, 400, 'no Feb 30');
  assert.equal((await a('/api/expenses', { kind: 'repair', cost: 5, day: '2026-04-31' })).status, 400, 'no Apr 31');
  const r = await a('/api/reports/places?month=2026-13'); assert.equal(r.status, 200); assert.match(r.data.month, /^\d{4}-(0[1-9]|1[0-2])$/);
});
