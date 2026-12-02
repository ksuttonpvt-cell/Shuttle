process.removeAllListeners('warning');
// Parts, the extras: shops told by text/email when their parts leave and arrive; the counter
// follows a run live (stops in order with arrival times); reports by day, shop, driver and run;
// cores still owed (and "Got cores"); CSV downloads.
const { seedTestSite } = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');
const { cleanPlan } = require('../src/businesses');

// A pretend phone line and email account: they remember what was sent.
const texts = []; const emails = [];
const sms = { configured: true, from: '+13035550100', canCall: false, send: async (to, text) => { texts.push({ to, text }); return { ok: true }; } };
const mailer = { configured: true, send: async (m) => { emails.push(m); return { ok: true }; } };

let server; let base; let db;
before(async () => {
  db = seedTestSite(openDb(':memory:'));
  ensureAdmin(db, { email: 'admin@test.local', password: 'adminpass1', name: 'Admin' });
  const plan = cleanPlan({ tier: 'dealer', parts: 'bundle' });
  const app = createApp(db, { plan: () => plan, business: 'harbor', noTimers: true, sms, mailer,
    geocoder: async (text) => [{ label: text, lat: text.includes('Far') ? 40.1 : 40.03, lng: -105.25 }] });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

function client() {
  let cookie = '';
  return async (path, { method, body } = {}) => {
    const res = await fetch(base + path, { method: method || (body ? 'POST' : 'GET'), redirect: 'manual',
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), Cookie: cookie }, body: body ? JSON.stringify(body) : undefined });
    const sc = res.headers.getSetCookie().find((c) => c.startsWith('sid=')); if (sc) cookie = sc.split(';')[0];
    const type = res.headers.get('content-type') || '';
    return { status: res.status, data: type.includes('json') ? await res.json() : await res.text(), type, disp: res.headers.get('content-disposition') };
  };
}
const PHOTO = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]).toString('base64')}`;
const wait = () => new Promise((r) => setTimeout(r, 30));

let admin; let dana; let near; let far; let quiet; let run; let danaId;
test('shops choose how they hear from you', async () => {
  admin = client(); await admin('/api/login', { body: { email: 'admin@test.local', password: 'adminpass1' } });
  await admin('/api/users', { body: { first_name: 'Dana', last_name: 'Driver', email: 'dana.x@test.local', roles: ['driver'], password: 'drivepass11' } });
  dana = client(); await dana('/api/login', { body: { email: 'dana.x@test.local', password: 'drivepass11' } });
  danaId = (await dana('/api/me')).data.user.id;
  // Texts need a mobile number; emails need an address.
  assert.equal((await admin('/api/parts/shops', { body: { name: 'No Number', notify: 'text' } })).status, 400);
  assert.equal((await admin('/api/parts/shops', { body: { name: 'Bad Email', email: 'nope', notify: 'email' } })).status, 400);
  near = (await admin('/api/parts/shops', { body: { name: 'Ridgeline Collision', address: '4180 Arapahoe Ave', phone: '303-555-0177', email: 'parts@ridgeline.example', notify: 'both' } })).data.shop;
  far = (await admin('/api/parts/shops', { body: { name: 'Far Away Auto', address: 'Far Rd', email: 'far@example.com', notify: 'email' } })).data.shop;
  quiet = (await admin('/api/parts/shops', { body: { name: 'Quiet Body Shop', address: '1 Main St' } })).data.shop;
  assert.deepEqual([near.notify, near.email, far.notify, quiet.notify], ['both', 'parts@ridgeline.example', 'email', '']);
  const board = (await admin('/api/parts/board')).data;
  assert.deepEqual([board.can_text, board.can_email], [true, true]);
});

test('when a run leaves, each shop is told when to expect its parts; the counter follows it live', async () => {
  run = (await admin('/api/parts/runs', { body: { name: 'North run', leave_at: '23:59', days: [0, 1, 2, 3, 4, 5, 6] } })).data.run;
  const mk = async (shop, invoice, extra = {}) => (await admin('/api/parts/tickets', { body: { shop_id: shop.id, invoice, status: 'packed', ...extra } })).data.ticket;
  const t1 = await mk(near, '48213', { cores: 2 }); const t2 = await mk(near, '48227'); const t3 = await mk(far, '48300'); const t4 = await mk(quiet, '48301');
  for (const t of [t1, t2, t3, t4]) await admin(`/api/parts/tickets/${t.id}`, { method: 'PATCH', body: { run_id: run.id } });
  await admin(`/api/parts/runs/${run.id}/driver`, { body: { driver_id: danaId } });
  db.prepare('UPDATE users SET last_lat = 40.0, last_lng = -105.25, last_loc_at = ? WHERE id = ?').run(new Date().toISOString(), danaId);
  texts.length = 0; emails.length = 0;
  assert.equal((await admin(`/api/parts/runs/${run.id}/start`, { body: {} })).status, 200);
  await wait();
  assert.equal(texts.length, 1, 'one text: Ridgeline (text and email)');
  assert.equal(texts[0].to, '+13035550177');
  assert.match(texts[0].text, /2 tickets \(invoices 48213, 48227\) are on the way on the 11:59 PM North run, arriving around \d+:\d\d [AP]M\. Follow them: http.*\/p\//);
  assert.deepEqual(emails.map((e) => e.to).sort(), ['far@example.com', 'parts@ridgeline.example'], 'and emails; nothing to the quiet shop');

  // The counter's map: van, stops in order (nearest first) with rising arrival times.
  const live = (await admin(`/api/parts/live/${danaId}`)).data;
  assert.equal(live.driver.lat, 40.0);
  assert.deepEqual(live.stops.map((s) => s.shop.name).slice(0, 1), ['Ridgeline Collision']);
  assert.equal(live.stops.length, 3);
  assert.ok(Date.parse(live.stops[0].eta) < Date.parse(live.stops[2].eta), 'later stops arrive later');
  assert.deepEqual([live.stops[0].tickets, live.stops[0].cores], [2, 2]);
  assert.equal((await dana(`/api/parts/live/${danaId}`)).status, 403, 'counter and managers only');
  // The shop's own page shows the arrival time too.
  const token = (await admin(`/api/parts/shops/${near.id}/link`)).data.url.split('/p/')[1];
  const view = (await client()(`/api/parts/shop/${token}`)).data;
  assert.ok(view.now[0].eta);
});

test('delivered: the shop gets who took it, cores and the link to the photo', async () => {
  const stop = (await dana('/api/parts/driver')).data.stops.find((s) => s.shop.id === near.id);
  texts.length = 0; emails.length = 0;
  const r = await dana('/api/parts/driver/deliver', { body: { ticket_ids: stop.tickets.map((t) => t.id), received_by: 'Marco', photo: PHOTO, cores_back: 1 } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  await wait();
  assert.equal(texts.length, 1);
  assert.match(texts[0].text, /delivered \d+:\d\d [AP]M, 2 tickets \(invoices 48213, 48227\), received by Marco\. 1 of 2 cores picked up\. Details and photo: http.*\/p\//);
  assert.equal(emails.length, 1); assert.match(emails[0].subject, /Delivered/);
  const live = (await admin(`/api/parts/live/${danaId}`)).data;
  assert.equal(live.done[0].shop.name, 'Ridgeline Collision');
  assert.equal(live.stops.length, 2);
});

test('reports: totals, by day, shop, driver and run; cores still owed; Got cores; CSV', async () => {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Denver' });
  const r = (await admin('/api/parts/reports')).data;
  assert.equal(r.to.length, 10); assert.equal(r.days.length, 30);
  assert.deepEqual([r.totals.tickets, r.totals.delivered, r.totals.open], [4, 2, 2]);
  assert.equal(r.totals.cores_due, 2); assert.equal(r.totals.cores_back, 1);
  assert.ok(r.totals.avg_door_min != null && r.totals.avg_road_min != null);
  const ridge = r.shops.find((s) => s.name === 'Ridgeline Collision');
  assert.deepEqual([ridge.tickets, ridge.delivered, ridge.cores_due, ridge.cores_back], [2, 2, 2, 1]);
  assert.deepEqual([r.drivers[0].name, r.drivers[0].stops, r.drivers[0].tickets], ['Dana Driver', 1, 2]);
  assert.equal(r.runs[0].name, 'North run'); assert.equal(r.runs[0].times, 1);
  assert.deepEqual(r.cores.map((c) => [c.name, c.owed]), [['Ridgeline Collision', 1]]);
  assert.ok(r.days.some((d) => d.tickets === 4 && d.day <= today));
  // A shop drops its last core off at the counter.
  assert.equal((await admin(`/api/parts/shops/${near.id}/cores`, { body: { count: 0 } })).status, 400);
  const got = await admin(`/api/parts/shops/${near.id}/cores`, { body: { count: 1, note: 'Dropped off' } });
  assert.equal(got.status, 200); assert.equal(got.data.cores.owed, 0);
  // CSV downloads, safe to open in a spreadsheet.
  const csv = await admin('/api/parts/reports?csv=tickets');
  assert.match(csv.type, /text\/csv/); assert.match(csv.disp, /parts-tickets-.*\.csv/);
  assert.match(csv.data, /"Shop","Invoice"/); assert.match(csv.data, /"Ridgeline Collision","48213"/);
  for (const k of ['shops', 'drivers', 'cores']) assert.equal((await admin(`/api/parts/reports?csv=${k}`)).status, 200, k);
  assert.equal((await admin('/api/parts/reports?csv=nope')).status, 400);
  assert.equal((await dana('/api/parts/reports')).status, 403, 'not for drivers');
  // The page itself.
  const page = await admin('/parts/reports');
  assert.equal(page.status, 200); assert.match(page.data, /Parts reports/);
});

test('the driver app’s end-of-shift summary: the shift, what got done, and what’s still out', async () => {
  // Dana starts and ends a shift; the parts delivered earlier today count if inside it.
  const vehicle = (await admin('/api/vehicles', { body: { name: 'Van 9', seats: 7 } })).data.vehicle;
  assert.equal((await dana('/api/driver/shift', { body: { on_duty: true, vehicle_id: vehicle.id } })).status, 200);
  let s = (await dana('/api/driver/shift-summary')).data;
  assert.equal(s.shift.vehicle, 'Van 9'); assert.equal(s.shift.ended_at, null);
  assert.deepEqual(Object.keys(s.rides).sort(), ['done', 'dropoffs', 'no_shows', 'people', 'pickups']);
  assert.equal(s.parts.out, 2, 'two parts stops still out with Dana (Far Away Auto and Quiet Body Shop)');
  await dana('/api/driver/shift', { body: { on_duty: false } });
  s = (await dana('/api/driver/shift-summary')).data;
  assert.ok(s.shift.ended_at); assert.ok(s.shift.minutes >= 0);
  assert.equal((await admin('/api/driver/shift-summary')).status, 200, 'managers can drive too');
});
