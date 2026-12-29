// Booked twice, where to wait, the driver's day, text or call, and ride milestones for customers.
process.removeAllListeners('warning');
const { seedTestSite } = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');

let server; let base; let db;
before(async () => {
  db = seedTestSite(openDb(':memory:'));
  ensureAdmin(db, { email: 'admin@bx.test', password: 'adminpass1', name: 'Mia Boss' });
  const app = createApp(db, { noTimers: true, pushSender: async () => {} });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
function client() {
  let cookie = '';
  return async (p, { method, body } = {}) => {
    const res = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'), headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    const type = res.headers.get('content-type') || '';
    return { status: res.status, data: type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()), type };
  };
}
const admin = async () => { const a = client(); await a('/api/login', { body: { email: 'admin@bx.test', password: 'adminpass1' } }); return a; };
const inMin = (m) => new Date(Date.now() + m * 60000).toISOString();

test('booked twice: same phone, same kind, within 2 hours', async () => {
  const a = await admin();
  const first = (await a('/api/rides', { body: { type: 'pickup', customer_name: 'Ana Ruiz', customer_phone: '(303) 555-0101', address: '12 Oak St', scheduled_at: inMin(60) } })).data.ride;
  const clash = (q) => a(`/api/customers/clash?${new URLSearchParams(q)}`).then((r) => r.data.rides);
  let r = await clash({ phone: '303.555.0101', at: inMin(120), type: 'pickup' });
  assert.deepEqual(r.map((x) => x.id), [first.id]);
  assert.equal((await clash({ phone: '303-555-0101', at: inMin(240), type: 'pickup' })).length, 0, 'more than 2 hours apart');
  assert.equal((await clash({ phone: '303-555-0101', at: inMin(90), type: 'dropoff' })).length, 0, 'a ride the other way is fine');
  assert.equal((await clash({ phone: '303-555-0199', at: inMin(60), type: 'pickup' })).length, 0, 'someone else');
  assert.equal((await clash({ phone: '303-555-0101', at: inMin(60), type: 'pickup', id: first.id })).length, 0, 'not itself');
  assert.equal((await clash({ phone: '12', at: inMin(60) })).length, 0, 'too short to tell');
  await a(`/api/rides/${first.id}`, { method: 'PATCH', body: { status: 'cancelled', cancel_reason: 'Test' } });
  assert.equal((await clash({ phone: '303-555-0101', at: inMin(60), type: 'pickup' })).length, 0, 'cancelled ones don’t count');
  assert.equal((await client()(`/api/customers/clash?phone=3035550101&at=${inMin(60)}`)).status, 401);
});

test('text or call: kept on the ride, from the desk and the booking page, and remembered', async () => {
  const a = await admin();
  const r = (await a('/api/rides', { body: { type: 'pickup', customer_name: 'Cal Caller', customer_phone: '303-555-0122', address: '9 Elm St', scheduled_at: inMin(30), reach_by: 'call' } })).data.ride;
  assert.equal(r.reach_by, 'call');
  const odd = (await a('/api/rides', { body: { type: 'pickup', customer_name: 'Odd One', customer_phone: '303-555-0133', address: '9 Elm St', scheduled_at: inMin(30), reach_by: 'pigeon' } })).data.ride;
  assert.equal(odd.reach_by, null);
  assert.equal((await a(`/api/rides/${r.id}`, { method: 'PATCH', body: { reach_by: 'text' } })).data.ride.reach_by, 'text');
  assert.equal((await a('/api/customers/lookup?q=5550122')).data.customers[0].reach_by, 'text');
  await a('/api/settings', { method: 'PATCH', body: { public_requests: '1' } });
  const pub = await client()('/api/public/rides', { body: { type: 'pickup', customer_name: 'Tex Texter', customer_phone: '303-555-0144', address: '4 Pine St', lat: 40.02, lng: -105.27, scheduled_at: inMin(90), reach_by: 'text' } });
  assert.equal(pub.status, 201, JSON.stringify(pub.data));
  assert.equal(db.prepare("SELECT reach_by FROM rides WHERE customer_name = 'Tex Texter'").get().reach_by, 'text');
});

test('ride milestones: off to start; on, the desk hears about the 10th ride', async () => {
  const a = await admin();
  const ins = db.prepare("INSERT INTO rides (type, customer_name, customer_phone, address, scheduled_at, status, completed_at, track_token) VALUES ('pickup', 'Reg Ular', '303-555-0155', '1 Main', ?, 'completed', ?, ?)");
  for (let i = 0; i < 9; i++) { const at = new Date(Date.now() - (i + 1) * 86400000).toISOString(); ins.run(at, at, `MS${i}ABCDEFGH`); }
  assert.equal((await a('/api/customers/lookup?q=5550155')).data.customers[0].milestone, null, 'off');
  await a('/api/settings', { method: 'PATCH', body: { customer_milestones: '1' } });
  assert.equal((await a('/api/customers/lookup?q=5550155')).data.customers[0].milestone, 10);
  const at = new Date(Date.now() - 3600000).toISOString(); ins.run(at, at, 'MS9ABCDEFGH');
  assert.equal((await a('/api/customers/lookup?q=5550155')).data.customers[0].milestone, null, 'the 11th is just a ride');
});

test('where to wait: a note (and Spanish) and a photo on drop offs only', async () => {
  const a = await admin();
  const drop = (await a('/api/rides', { body: { type: 'dropoff', customer_name: 'Wes Waiter', customer_phone: '303-555-0166', address: '7 Ash St', scheduled_at: inMin(20) } })).data.ride;
  const dropEs = (await a('/api/rides', { body: { type: 'dropoff', customer_name: 'Eva Espera', customer_phone: '303-555-0167', address: '7 Ash St', scheduled_at: inMin(25), lang: 'es' } })).data.ride;
  const pick = (await a('/api/rides', { body: { type: 'pickup', customer_name: 'Pia Pickup', customer_phone: '303-555-0168', address: '7 Ash St', scheduled_at: inMin(25) } })).data.ride;
  const track = (r) => client()(`/api/public/track/${r.track_token}`).then((x) => x.data);
  assert.equal((await track(drop)).wait_here, null, 'nothing set');
  await a('/api/settings', { method: 'PATCH', body: { wait_note: 'Wait by the blue awning.', wait_note_es: 'Espere junto al toldo azul.' } });
  assert.deepEqual((await track(drop)).wait_here, { note: 'Wait by the blue awning.', photo: null });
  assert.equal((await track(dropEs)).wait_here.note, 'Espere junto al toldo azul.');
  assert.equal((await track(pick)).wait_here, null, 'a pick up starts at their address');
  // A photo: JPEG only, served on its own, never in the settings.
  assert.equal((await a('/api/brand/wait-photo', { body: { data: 'data:image/png;base64,AAAA' } })).status, 400);
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]);
  const up = await a('/api/brand/wait-photo', { body: { data: `data:image/jpeg;base64,${jpg.toString('base64')}` } });
  assert.equal(up.status, 200); assert.ok(up.data.settings.wait_photo_v); assert.equal(up.data.settings.wait_photo, undefined);
  const w = (await track(drop)).wait_here; assert.match(w.photo, /^\/brand\/wait\.jpg\?v=/);
  const img = await client()(w.photo); assert.equal(img.type, 'image/jpeg'); assert.deepEqual([...img.data], [...jpg]);
  const d = client(); await a('/api/users', { body: { name: 'Dee Driver', email: 'dee@bx.test', role: 'driver', password: 'driverpass1' } });
  await d('/api/login', { body: { email: 'dee@bx.test', password: 'driverpass1' } });
  assert.equal((await d('/api/brand/wait-photo', { body: { data: `data:image/jpeg;base64,${jpg.toString('base64')}` } })).status, 403);
  await a('/api/brand/wait-photo', { method: 'DELETE' });
  assert.equal((await track(drop)).wait_here.photo, null);
  assert.equal((await client()('/brand/wait.jpg')).status, 404);
});

test('the driver’s day counts thank-yous when those are on', async () => {
  const a = await admin();
  await a('/api/users', { body: { name: 'Tia Thanks', email: 'tia@bx.test', role: 'driver', password: 'driverpass1' } });
  const d = client(); const me = (await d('/api/login', { body: { email: 'tia@bx.test', password: 'driverpass1' } })).data.user;
  const v = (await a('/api/vehicles', { body: { name: 'Van T' } })).data.vehicle;
  await d('/api/driver/shift', { body: { on_duty: true, vehicle_id: v.id } });
  const fin = db.prepare("INSERT INTO rides (type, customer_name, address, scheduled_at, status, completed_at, driver_id, track_token) VALUES ('pickup', ?, '1 Main', ?, 'completed', ?, ?, ?)");
  const at = new Date().toISOString();
  const t1 = 'TYA1BCDEFGH'; fin.run('Lou Kind', at, at, me.id, t1); const t2 = 'TYA2BCDEFGH'; fin.run('Max Meh', at, at, me.id, t2); const t3 = 'TYA3BCDEFGH'; fin.run('Ann Quiet', at, at, me.id, t3);
  const pub = client();
  await pub(`/api/public/track/${t1}/rate`, { body: { stars: 5, comment: 'So kind!' } });
  await pub(`/api/public/track/${t2}/rate`, { body: { stars: 2, comment: 'Late.' } });
  await pub(`/api/public/track/${t3}/rate`, { body: { stars: 5 } });
  assert.equal((await d('/api/driver/shift-summary')).data.thanks, null, 'thank-yous are off');
  await a('/api/reports/feedback/settings', { method: 'PUT', body: { thanks: true } });
  const s = (await d('/api/driver/shift-summary')).data;
  assert.equal(s.thanks, 1, 'kind words only'); assert.equal(s.rides.done, 3);
});

test('tracking page buttons: each can be switched off, and the server refuses what is off', async () => {
  const a = await admin();
  const r = (await a('/api/rides', { body: { type: 'pickup', customer_name: 'Bea Buttons', customer_phone: '303-555-0177', address: '7 Ash St', scheduled_at: inMin(60) } })).data.ride;
  const pub = client(); const track = () => pub(`/api/public/track/${r.track_token}`).then((x) => x.data);
  let t = await track();
  assert.deepEqual([t.can_late, t.can_cancel, t.can_share, t.can_calendar, t.can_change], [true, true, true, true, true]);
  await a('/api/settings', { method: 'PATCH', body: { track_late: '0', track_cancel: '0', track_share: '0', track_calendar: '0', track_move: '0' } });
  t = await track();
  assert.deepEqual([t.can_late, t.can_cancel, t.can_share, t.can_calendar, t.can_move, t.can_change], [false, false, false, false, false, false]);
  assert.equal((await pub(`/api/public/track/${r.track_token}/late`, { body: { minutes: 10 } })).status, 403);
  assert.equal((await pub(`/api/public/track/${r.track_token}/cancel`, { body: { reason: 'other' } })).status, 403);
  assert.equal((await fetch(`${base}/api/public/track/${r.track_token}/calendar`)).status, 404);
  await a('/api/settings', { method: 'PATCH', body: { track_cancel: '1' } });
  t = await track(); assert.deepEqual([t.can_cancel, t.can_change], [true, true], 'cancel alone still shows the change area');
  await a('/api/settings', { method: 'PATCH', body: { track_late: '1', track_share: '1', track_calendar: '1', track_move: '1' } });
});
