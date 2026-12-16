process.removeAllListeners('warning');
// Parts runs: the counter writes tickets and loads them on a run; the run's driver delivers with
// photo proof; a small part can go with a shuttle driver who's passing (the bundle); each shop
// follows its parts on its own link. Only for businesses that have parts runs.
const { seedTestSite } = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');
const { cleanPlan } = require('../src/businesses');

let server; let base; let plan; let db;
before(async () => {
  db = seedTestSite(openDb(':memory:'));
  ensureAdmin(db, { email: 'admin@test.local', password: 'adminpass1', name: 'Admin' });
  plan = cleanPlan({ tier: 'dealer', parts: 'bundle' });
  const app = createApp(db, { plan: () => plan, business: 'harbor', noTimers: true,
    geocoder: async (text) => [{ label: text, lat: text.includes('Far') ? 40.6 : 40.03, lng: -105.25 }] });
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
    return { status: res.status, data: res.headers.get('content-type')?.includes('json') ? await res.json() : null, type: res.headers.get('content-type') };
  };
}
// A real phone photo is a few hundred KB (bigger than the site's usual 100 KB limit).
const PHOTO = `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]), Buffer.alloc(300000, 7), Buffer.from([0xff, 0xd9])]).toString('base64')}`;

let admin; let counter; let dana; let sam; let shop; let farShop; let run;
test('a parts counter person gets parts, and nothing of the front desk', async () => {
  admin = client();
  assert.equal((await admin('/api/login', { body: { email: 'admin@test.local', password: 'adminpass1' } })).status, 200);
  const made = await admin('/api/users', { body: { first_name: 'Pat', last_name: 'Counter', email: 'pat.parts@test.local', roles: ['parts'], password: 'partspass11' } });
  assert.equal(made.status, 201, JSON.stringify(made.data));
  counter = client(); await counter('/api/login', { body: { email: 'pat.parts@test.local', password: 'partspass11' } });
  const me = (await counter('/api/me')).data.user;
  assert.deepEqual([me.home, me.can], ['/parts', ['parts']]);
  assert.equal((await counter('/api/rides', { body: { type: 'pickup', customer_name: 'X' } })).status, 403, 'can’t book shuttle rides');
  assert.equal((await counter('/api/parts/board')).status, 200);
  // Drivers for the runs and for "Ask a shuttle driver".
  for (const [f, e] of [['Dana', 'dana.p@test.local'], ['Sam', 'sam.p@test.local']]) {
    await admin('/api/users', { body: { first_name: f, last_name: 'Driver', email: e, roles: ['driver'], password: 'drivepass11', phone: '303-555-0150' } });
  }
  dana = client(); await dana('/api/login', { body: { email: 'dana.p@test.local', password: 'drivepass11' } });
  sam = client(); await sam('/api/login', { body: { email: 'sam.p@test.local', password: 'drivepass11' } });
});

test('shops, a run, a ticket loaded on it, and the run goes out', async () => {
  const s = await counter('/api/parts/shops', { body: { name: 'Ridgeline Collision', address: '4180 Arapahoe Ave, Boulder', hours: '7:30–4:30', notes: 'back door' } });
  assert.equal(s.status, 201); shop = s.data.shop;
  assert.equal(shop.lat, 40.03, 'looked up once when saved');
  farShop = (await counter('/api/parts/shops', { body: { name: 'Far Away Auto', address: 'Far Rd, Longmont' } })).data.shop;
  assert.equal((await counter('/api/parts/runs', { body: { name: 'North run', leave_at: '23:59' } })).status, 403, 'runs are set up by managers');
  const r = await admin('/api/parts/runs', { body: { name: 'North run', leave_at: '23:59', cutoff_min: 0, days: [0, 1, 2, 3, 4, 5, 6] } });
  assert.equal(r.status, 201); run = r.data.run;
  assert.equal((await counter('/api/parts/tickets', { body: { shop_id: shop.id, boxes: 2 } })).status, 400, 'the invoice number is asked for (Type it)');
  const t = await counter('/api/parts/tickets', { body: { shop_id: shop.id, invoice: '48213', boxes: 2, cores: 2 } });
  assert.equal(t.status, 201);
  assert.equal(t.data.suggested_run.id, run.id, 'the next run that hasn’t hit its cut-off');
  const id = t.data.ticket.id;
  await counter(`/api/parts/tickets/${id}`, { method: 'PATCH', body: { status: 'packed' } });
  assert.equal((await counter(`/api/parts/tickets/${id}`, { method: 'PATCH', body: { run_id: run.id } })).data.ticket.status, 'loaded');
  assert.equal((await counter(`/api/parts/runs/${run.id}/start`, { body: {} })).status, 400, 'needs a driver');
  const users = (await admin('/api/users')).data.users;
  const danaId = users.find((u) => u.email === 'dana.p@test.local').id;
  assert.equal((await counter(`/api/parts/runs/${run.id}/driver`, { body: { driver_id: danaId } })).status, 200);
  const before = (await dana('/api/parts/driver')).data;
  assert.equal(before.runs[0].loaded, 1);
  assert.equal((await dana(`/api/parts/driver/runs/${run.id}/start`, { body: {} })).status, 200);
  const d = (await dana('/api/parts/driver')).data;
  assert.equal(d.stops.length, 1);
  assert.deepEqual([d.stops[0].shop.name, d.stops[0].tickets[0].invoice, d.stops[0].cores], ['Ridgeline Collision', '48213', 2]);
  assert.equal((await dana('/api/parts/driver/summary')).data.stops, 1);
});

test('delivered with a photo and a name; the shop sees it on its link', async () => {
  const d = (await dana('/api/parts/driver')).data;
  const ids = d.stops[0].tickets.map((t) => t.id);
  assert.equal((await dana('/api/parts/driver/deliver', { body: { ticket_ids: ids, received_by: 'Marco' } })).status, 400, 'a photo first');
  assert.equal((await sam('/api/parts/driver/deliver', { body: { ticket_ids: ids, received_by: 'Marco', photo: PHOTO } })).status, 400, 'not out with Sam');
  const ok = await dana('/api/parts/driver/deliver', { body: { ticket_ids: ids, received_by: 'Marco', photo: PHOTO, cores_back: 1 } });
  assert.equal(ok.status, 200); assert.equal(ok.data.cores_short, 1);
  // A second tap (or the offline copy arriving late) is fine: it's already done.
  const again = await dana('/api/parts/driver/deliver', { body: { ticket_ids: ids, received_by: 'Marco', photo: PHOTO } });
  assert.equal(again.status, 200); assert.equal(again.data.already, true);
  const board = (await counter('/api/parts/board')).data;
  const t = board.tickets.find((x) => x.id === ids[0]);
  assert.deepEqual([t.status, t.received_by, t.cores_back], ['delivered', 'Marco', 1]);
  // A delivered ticket stays delivered; its note can still be fixed. One bad field saves nothing.
  assert.equal((await counter(`/api/parts/tickets/${t.id}`, { method: 'PATCH', body: { status: 'pulling' } })).status, 409);
  assert.equal((await counter(`/api/parts/tickets/${t.id}`, { method: 'PATCH', body: { run_id: run.id } })).status, 409);
  assert.equal((await counter(`/api/parts/tickets/${t.id}`, { method: 'PATCH', body: { note: 'Left with Marco at the back door' } })).status, 200);
  assert.equal((await counter(`/api/parts/tickets/${t.id}`, { method: 'PATCH', body: { note: 'Should not save', run_id: 999999 } })).status, 400);
  assert.equal((await counter('/api/parts/board')).data.tickets.find((x) => x.id === t.id).note, 'Left with Marco at the back door');
  assert.equal((await counter(`/api/parts/photos/${t.photo_id}`)).status, 200);
  assert.equal((await sam(`/api/parts/photos/${t.photo_id}`)).status, 404, 'not for other drivers');
  const link = (await counter(`/api/parts/shops/${shop.id}/link`)).data.url;
  const token = link.split('/p/')[1];
  const pub = client();
  const view = (await pub(`/api/parts/shop/${token}`)).data;
  assert.equal(view.shop.name, 'Ridgeline Collision');
  assert.equal(view.history[0].received_by, 'Marco');
  assert.equal((await pub(view.history[0].photo.replace(/^/, ''))).status, 200, 'the shop sees its own photos');
  const farToken = (await counter(`/api/parts/shops/${farShop.id}/link`)).data.url.split('/p/')[1];
  assert.equal((await pub(`/api/parts/shop/${farToken}/photo/${t.photo_id}`)).status, 404, 'but not another shop’s');
  assert.equal((await pub(`/api/parts/shop/${token}/request`, { body: { note: 'Bumper cover' } })).status, 403, 'shop requests are off until switched on');
  await admin('/api/parts/settings', { method: 'PUT', body: { shop_requests: true } });
  assert.equal((await pub(`/api/parts/shop/${token}/request`, { body: { note: 'Bumper cover, PO 7781' } })).status, 201);
  assert.ok((await counter('/api/parts/board')).data.tickets.some((x) => x.status === 'requested' && x.from_shop));
});

test('Ask a shuttle driver: offered to drivers nearby, never with a customer on board', async () => {
  const users = (await admin('/api/users')).data.users;
  const vans = [];
  for (const n of ['Van A', 'Van B']) vans.push((await admin('/api/vehicles', { body: { name: n } })).data.vehicle);
  await dana('/api/driver/shift', { body: { on_duty: true, vehicle_id: vans[0].id } });
  await sam('/api/driver/shift', { body: { on_duty: true, vehicle_id: vans[1].id } });
  await dana('/api/driver/location', { body: { lat: 40.031, lng: -105.251 } }); // right by the shop
  await sam('/api/driver/location', { body: { lat: 40.9, lng: -104.5 } }); // far away
  const t = (await counter('/api/parts/tickets', { body: { shop_id: shop.id, invoice: '48240', boxes: 1 } })).data.ticket;
  assert.equal((await counter(`/api/parts/tickets/${t.id}/ask`, { body: {} })).status, 400, 'only parts marked “fits in a shuttle”');
  await counter(`/api/parts/tickets/${t.id}`, { method: 'PATCH', body: { small: true } });
  const ask = await counter(`/api/parts/tickets/${t.id}/ask`, { body: {} });
  assert.equal(ask.status, 200); assert.equal(ask.data.drivers, 1, 'only Dana is near');
  assert.equal((await dana('/api/parts/driver')).data.asks.length, 1);
  assert.equal((await sam('/api/parts/driver')).data.asks.length, 0);
  assert.equal((await sam(`/api/parts/help/${t.id}/take`, { body: {} })).status, 409, 'not on Sam’s way');
  assert.equal((await dana(`/api/parts/help/${t.id}/take`, { body: {} })).status, 200);
  const d = (await dana('/api/parts/driver')).data;
  assert.ok(d.stops.some((s) => s.help && s.tickets.some((x) => x.id === t.id)), 'a stop in Dana’s run');
  assert.equal((await sam(`/api/parts/help/${t.id}/take`, { body: {} })).status, 409);

  // With a customer on board, nothing is offered.
  const danaId = users.find((u) => u.email === 'dana.p@test.local').id;
  const made = await admin('/api/rides', { body: { type: 'dropoff', customer_name: 'Riley', customer_phone: '303-555-0199', address: '1 Main', lat: 40.02, lng: -105.25, scheduled_at: new Date(Date.now() + 3600000).toISOString() } });
  assert.equal(made.status, 201, JSON.stringify(made.data));
  const ride = made.data.ride;
  await admin(`/api/rides/${ride.id}`, { method: 'PATCH', body: { driver_id: danaId } });
  await dana(`/api/rides/${ride.id}`, { method: 'PATCH', body: { status: 'en_route' } });
  await dana(`/api/rides/${ride.id}`, { method: 'PATCH', body: { status: 'onboard' } });
  const t2 = (await counter('/api/parts/tickets', { body: { shop_id: shop.id, invoice: '48241', small: true } })).data.ticket;
  assert.equal((await counter(`/api/parts/tickets/${t2.id}/ask`, { body: {} })).data.drivers, 0, 'customers first');
  // Couldn't deliver: back to the counter.
  assert.equal((await dana('/api/parts/driver/fail', { body: { ticket_ids: [t.id], reason: 'Closed' } })).status, 200);
  const back = (await counter('/api/parts/board')).data.tickets.find((x) => x.id === t.id);
  assert.deepEqual([back.status, back.fail_reason, back.driver_id], ['packed', 'Closed', null]);
});

test('only with the bundle; nothing at all without parts', async () => {
  plan = cleanPlan({ tier: 'dealer', parts: 'addon' });
  const t = (await counter('/api/parts/tickets', { body: { shop_id: shop.id, invoice: '1', small: true } })).data.ticket;
  const r = await counter(`/api/parts/tickets/${t.id}/ask`, { body: {} });
  assert.equal(r.status, 400); assert.match(r.data.error, /bundle/);
  plan = cleanPlan({ tier: 'dealer', parts: 'off' });
  assert.equal((await counter('/api/parts/board')).status, 403);
  assert.equal((await admin('/parts')).status, 404);
  assert.equal((await admin('/api/users', { body: { first_name: 'No', last_name: 'Parts', email: 'np@test.local', roles: ['parts'], password: 'partspass11' } })).status, 400);
});
