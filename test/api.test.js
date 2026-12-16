process.removeAllListeners('warning');
const { seedTestSite } = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');
const { rankRides } = require('../src/priority');

let server; let base; let theApp;
before(async () => {
  const db = seedTestSite(openDb(':memory:'));
  ensureAdmin(db, { email: 'admin@test.local', password: 'adminpass1', name: 'Admin' });
  const app = createApp(db, { geocoder: async () => [{ label: 'Somewhere', lat: 40, lng: -105 }] });
  theApp = app;
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

function client() {
  let cookie = '';
  return async (path, { method, body } = {}) => {
    const res = await fetch(base + path, {
      method: method || (body ? 'POST' : 'GET'),
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'manual',
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const type = res.headers.get('content-type') || '';
    return { status: res.status, data: type.includes('json') ? await res.json() : null, type };
  };
}

test('full shuttle flow', async () => {
  const admin = client();
  assert.equal((await admin('/api/rides')).status, 401);
  assert.equal((await admin('/api/login', { body: { email: 'admin@test.local', password: 'wrong' } })).status, 401);
  assert.equal((await admin('/api/login', { body: { email: 'ADMIN@test.local', password: 'adminpass1' } })).status, 200);

  // Admin creates staff + vehicle.
  let r = await admin('/api/users', { body: { name: 'Ava Advisor', email: 'ava@test.local', role: 'advisor', password: 'shortpw' } });
  assert.equal(r.status, 400, 'short passwords are rejected');
  r = await admin('/api/users', { body: { name: 'Ava Advisor', email: 'ava@test.local', role: 'advisor', password: 'advisorpw1' } });
  assert.equal(r.status, 201);
  r = await admin('/api/users', { body: { name: 'Dan Driver', email: 'dan@test.local', role: 'driver', password: 'driverpw1' } });
  const driverId = r.data.user.id;
  r = await admin('/api/vehicles', { body: { name: 'Shuttle 1', make_model: 'Toyota Sienna', color: 'White', plate: 'ABC123', seats: 7 } });
  assert.equal(r.status, 201);
  const vehicleId = r.data.vehicle.id;

  // Advisor books rides.
  const advisor = client();
  await advisor('/api/login', { body: { email: 'ava@test.local', password: 'advisorpw1' } });
  assert.equal((await advisor('/api/users', { body: { name: 'x', email: 'x@x.co', role: 'admin', password: 'xxxxxxxx' } })).status, 403);
  const soon = new Date(Date.now() + 10 * 60000).toISOString();
  const later = new Date(Date.now() + 90 * 60000).toISOString();
  r = await advisor('/api/rides', { body: { type: 'pickup', customer_name: 'Later Larry', address: '1 Main', scheduled_at: later, lat: 40.01, lng: -105.27 } });
  assert.equal(r.status, 201);
  r = await advisor('/api/rides', { body: { type: 'dropoff', customer_name: 'Soon Sue', customer_phone: '303-555-1234', address: '2 Pearl', scheduled_at: soon, lat: 40.02, lng: -105.25 } });
  const sue = r.data.ride;
  assert.match(sue.track_url, /\/t\/[\w-]+$/);

  r = await advisor('/api/rides');
  assert.equal(r.data.rides.find((x) => x.id === r.data.queue[0]).customer_name, 'Soon Sue', 'soonest ride is first');

  // Customer tracking page works without login and hides private details.
  const anon = client();
  const token = sue.track_url.split('/t/')[1];
  r = await anon(`/api/public/track/${token}`);
  assert.equal(r.status, 200);
  assert.equal(r.data.ride.customer_first_name, 'Soon');
  assert.equal(r.data.ride.customer_phone, undefined);
  assert.equal(r.data.queue_position, 1);

  // Driver starts shift, claims, and completes the ride.
  const driver = client();
  await driver('/api/login', { body: { email: 'dan@test.local', password: 'driverpw1' } });
  assert.equal((await driver(`/api/rides/${sue.id}`, { method: 'PATCH', body: { status: 'en_route' } })).status, 403, 'must claim first');
  assert.equal((await driver('/api/driver/shift', { body: { on_duty: true, vehicle_id: vehicleId } })).status, 200);
  r = await driver(`/api/rides/${sue.id}`, { method: 'PATCH', body: { driver_id: driverId } });
  assert.equal(r.data.ride.status, 'assigned');
  assert.equal(r.data.ride.vehicle_name, 'Shuttle 1');
  await driver('/api/driver/location', { body: { lat: 40.015, lng: -105.26 } });
  await driver(`/api/rides/${sue.id}`, { method: 'PATCH', body: { status: 'en_route' } });
  r = await anon(`/api/public/track/${token}`);
  assert.equal(r.data.ride.status, 'en_route');
  assert.deepEqual([r.data.driver_location.lat, r.data.driver_location.lng], [40.015, -105.26]);
  assert.equal(r.data.ride.vehicle.plate, 'ABC123');
  r = await driver(`/api/rides/${sue.id}`, { method: 'PATCH', body: { status: 'completed' } });
  assert.ok(r.data.ride.completed_at);
  assert.equal((await driver(`/api/rides/${sue.id}`, { method: 'PATCH', body: { status: 'cancelled', cancel_reason: 'Customer no-show' } })).status, 409, 'completed rides cannot be cancelled');

  // Cancelling: drivers can cancel their own rides, and everyone must give a reason.
  const larry = (await advisor('/api/rides')).data.rides.find((x) => x.customer_name === 'Later Larry');
  assert.equal((await driver(`/api/rides/${larry.id}`, { method: 'PATCH', body: { status: 'cancelled', cancel_reason: 'No-show' } })).status, 403, "can't cancel a ride that isn't yours");
  await driver(`/api/rides/${larry.id}`, { method: 'PATCH', body: { driver_id: driverId } });
  r = await driver(`/api/rides/${larry.id}`, { method: 'PATCH', body: { status: 'cancelled' } });
  assert.equal(r.status, 400, 'reason is required');
  assert.match(r.data.error, /reason/);
  r = await driver(`/api/rides/${larry.id}`, { method: 'PATCH', body: { status: 'cancelled', cancel_reason: 'Customer no-show: waited 10 min' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.ride.status, 'cancelled');
  assert.equal(r.data.ride.cancel_reason, 'Customer no-show: waited 10 min');
  assert.equal(r.data.ride.cancelled_by_name, 'Dan Driver');
  assert.ok(r.data.ride.cancelled_at);
  r = await anon(`/api/public/track/${larry.track_url.split('/t/')[1]}`);
  assert.equal(r.data.ride.status, 'cancelled');
  assert.equal(r.data.ride.cancel_reason, undefined, 'customers do not see the internal reason');
  r = await advisor('/api/rides', { body: { type: 'pickup', customer_name: 'Dup Dave', address: '9 Oak', scheduled_at: later } });
  assert.equal((await advisor(`/api/rides/${r.data.ride.id}`, { method: 'PATCH', body: { status: 'cancelled' } })).status, 400);
  r = await advisor(`/api/rides/${r.data.ride.id}`, { method: 'PATCH', body: { status: 'cancelled', cancel_reason: 'Duplicate ride' } });
  assert.equal(r.data.ride.cancelled_by_name, 'Ava Advisor');

  // QR codes: only for this site.
  r = await advisor(`/api/qr?text=${encodeURIComponent(sue.track_url)}`);
  assert.equal(r.status, 200); assert.equal(r.type, 'image/png');
  assert.equal((await advisor(`/api/qr?text=${encodeURIComponent('https://evil.example/')}`)).status, 400);
  assert.equal((await anon('/api/public/request-qr')).type, 'image/png');

  // Public request form, then admin turns it off.
  r = await anon('/api/public/rides', { body: { type: 'pickup', customer_name: 'Web Walt', customer_phone: '303-555-0177', address: '3 Elm', scheduled_at: later } });
  assert.equal(r.status, 400, 'customers must pin their address so the distance can be checked');
  assert.match(r.data.error, /15\.5-mile/);
  r = await anon('/api/public/rides', { body: { type: 'pickup', customer_name: 'Web Walt', customer_phone: '303-555-0177', address: '3 Elm', scheduled_at: later, lat: 40.03, lng: -105.25 } });
  assert.equal(r.status, 201);
  await admin('/api/settings', { method: 'PATCH', body: { public_requests: '0' } });
  r = await anon('/api/public/rides', { body: { type: 'pickup', customer_name: 'Web Walt', customer_phone: '303-555-0177', address: '3 Elm', scheduled_at: later } });
  assert.equal(r.status, 403);

  // Disabling a user logs them out.
  await admin(`/api/users/${driverId}`, { method: 'PATCH', body: { active: false } });
  assert.equal((await driver('/api/rides')).status, 401);
});

test('pages are served', async () => {
  const anon = client();
  for (const p of ['/login', '/request', '/t/abc', '/advisor', '/driver', '/admin']) {
    const r = await anon(p);
    assert.equal(r.status, 200, p);
  }
  assert.equal((await anon('/')).status, 302);
});

test('priority puts on-board, overdue and urgent rides first', () => {
  const now = new Date('2026-01-01T12:00:00Z');
  const at = (m) => new Date(now.getTime() + m * 60000).toISOString();
  const rides = [
    { id: 1, status: 'requested', scheduled_at: at(20), priority: 'normal' },
    { id: 2, status: 'requested', scheduled_at: at(40), priority: 'urgent' },
    { id: 3, status: 'requested', scheduled_at: at(-5), priority: 'normal' },
    { id: 4, status: 'onboard', scheduled_at: at(60), priority: 'normal' },
    { id: 5, status: 'completed', scheduled_at: at(-60), priority: 'normal' },
  ];
  assert.deepEqual(rankRides(rides, null, now).map((r) => r.id), [4, 3, 2, 1]);
});

test('pages are never cached and link version-stamped scripts', async () => {
  const anon = client();
  const res = await fetch(base + '/advisor');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const html = await res.text();
  assert.match(html, /src="\/js\/common\.js\?v=[a-z0-9]+"/);
  assert.match(html, /href="\/css\/app\.css\?v=[a-z0-9]+"/);
  assert.match(html, /\/vendor\/leaflet\/leaflet\.js\?v=/);
  const js = await fetch(base + '/js/common.js?v=x');
  assert.equal(js.status, 200);
  assert.match(js.headers.get('cache-control'), /max-age=2592000/);
  assert.equal((await anon('/login')).status, 200);
});

test('15.5-mile service area (admins can bypass), and settings never leak private keys', async () => {
  const admin = client();
  await admin('/api/login', { body: { email: 'admin@test.local', password: 'adminpass1' } });
  await admin('/api/users', { body: { name: 'Rae Advisor', email: 'rae@test.local', role: 'advisor', password: 'advisorpw1' } });
  const adv = client();
  await adv('/api/login', { body: { email: 'rae@test.local', password: 'advisorpw1' } });
  const at = new Date(Date.now() + 3600000).toISOString();
  const denver = { lat: 39.7392, lng: -104.9903 }; // about 23 miles from the dealership
  const lafayette = { lat: 39.9936, lng: -105.0897 }; // about 8 miles

  let r = await adv('/api/rides', { body: { type: 'pickup', customer_name: 'Far Away', address: 'Denver', scheduled_at: at, ...denver } });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /^That address is 2\d\.\d miles from the dealership\. The shuttle only goes up to 15\.5 miles\./);
  r = await adv('/api/rides', { body: { type: 'pickup', customer_name: 'Near By', address: 'Lafayette', scheduled_at: at, ...lafayette } });
  assert.equal(r.status, 201);
  const near = r.data.ride;
  assert.equal((await adv(`/api/rides/${near.id}`, { method: 'PATCH', body: { ...denver } })).status, 400, 'advisors cannot move a ride too far');
  assert.equal((await adv(`/api/rides/${near.id}`, { method: 'PATCH', body: { notes: 'side door' } })).status, 200);

  await admin('/api/settings', { method: 'PATCH', body: { public_requests: '1' } });
  r = await (await fetch(base + '/api/public/rides', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'pickup', customer_name: 'Web Far', customer_phone: '3035550000', address: 'Denver', scheduled_at: at, ...denver }) })).json();
  assert.match(r.error, /Please call the service department/, 'customers are told to call, not about admins');
  assert.doesNotMatch(r.error, /admin/i);

  // Admins can bypass the limit, when booking or editing.
  r = await admin('/api/rides', { body: { type: 'pickup', customer_name: 'Admin Special', address: 'Denver', scheduled_at: at, ...denver } });
  assert.equal(r.status, 201, 'admin can book outside the area');
  assert.equal((await admin(`/api/rides/${near.id}`, { method: 'PATCH', body: { ...denver } })).status, 200, 'admin can move a ride outside the area');
  // ...and the ride stays editable by advisors as long as its location doesn't change.
  assert.equal((await adv(`/api/rides/${r.data.ride.id}`, { method: 'PATCH', body: { notes: 'call first', ...denver } })).status, 200);

  // Admin can change the limit (0 = no limit) and it's validated.
  assert.equal((await admin('/api/settings', { method: 'PATCH', body: { service_radius_mi: 'far' } })).status, 400);
  await admin('/api/settings', { method: 'PATCH', body: { service_radius_mi: '30' } });
  assert.equal((await adv('/api/rides', { body: { type: 'pickup', customer_name: 'Far OK', address: 'Denver', scheduled_at: at, ...denver } })).status, 201);
  const info = await (await fetch(base + '/api/public/info')).json();
  assert.equal(info.service_radius_mi, 30);
  await admin('/api/settings', { method: 'PATCH', body: { service_radius_mi: '15.5' } });

  // Settings sent to browsers never include the notification keys.
  const me = await (await fetch(base + '/api/me')).json();
  assert.equal(me.settings.vapid_private, undefined);
  assert.equal(me.settings.vapid_public, undefined);
  assert.equal(me.settings.service_radius_mi, '15.5');
  const saved = (await admin('/api/settings', { method: 'PATCH', body: { dealer_phone: '303-555-0000' } })).data.settings;
  assert.equal(saved.vapid_private, undefined);
});

test('everyone is signed out automatically at midnight (dealership time)', async () => {
  const admin = client();
  await admin('/api/login', { body: { email: 'admin@test.local', password: 'adminpass1' } });
  await admin('/api/settings', { method: 'PATCH', body: { auto_sign_out: '00:00' } });
  const signOut = theApp.locals.autoSignOut;
  // Denver is UTC-7 in November. First check at 10 PM: midnight already passed today, so it waits.
  assert.equal(signOut(new Date('2026-11-14T05:00:00Z')), 0, 'installing never signs everyone out on the spot');
  assert.equal((await admin('/api/rides')).status, 200);
  assert.equal(signOut(new Date('2026-11-14T06:30:00Z')), 0, '11:30 PM: not yet');
  assert.ok(signOut(new Date('2026-11-14T07:01:00Z')) >= 1, '12:01 AM: everyone signed out');
  assert.equal((await admin('/api/rides')).status, 401, 'must sign in again');
  await admin('/api/login', { body: { email: 'admin@test.local', password: 'adminpass1' } });
  assert.equal(signOut(new Date('2026-11-14T15:00:00Z')), 0, 'only once a day');
  assert.equal((await admin('/api/rides')).status, 200);
  // Admin can change or turn it off.
  assert.equal((await admin('/api/settings', { method: 'PATCH', body: { auto_sign_out: 'midnight' } })).status, 400);
  await admin('/api/settings', { method: 'PATCH', body: { auto_sign_out: '' } });
  assert.equal(signOut(new Date('2026-11-15T07:05:00Z')), 0, 'turned off');
  assert.equal((await admin('/api/rides')).status, 200);
  const s = (await admin('/api/settings', { method: 'PATCH', body: { auto_sign_out: '00:00' } })).data.settings;
  assert.equal(s.auto_sign_out, '00:00');
  assert.equal(s.auto_signout_last, undefined, 'internal bookkeeping is not sent to browsers');
});

test('a sign-out time set for later today still runs tonight', async () => {
  const admin = client();
  await admin('/api/login', { body: { email: 'admin@test.local', password: 'adminpass1' } });
  const signOut = theApp.locals.autoSignOut;
  const reset = theApp.locals.resetSignOutSchedule;
  // 10:00 PM Denver: an admin changes the time to 11:00 PM.
  await admin('/api/settings', { method: 'PATCH', body: { auto_sign_out: '23:00' } });
  reset('23:00', new Date('2026-11-20T05:00:00Z'));
  assert.equal(signOut(new Date('2026-11-20T05:30:00Z')), 0, '10:30 PM: not yet');
  assert.equal((await admin('/api/rides')).status, 200);
  assert.ok(signOut(new Date('2026-11-20T06:01:00Z')) >= 1, '11:01 PM the same night: everyone signed out');
  assert.equal((await admin('/api/rides')).status, 401);
  await admin('/api/login', { body: { email: 'admin@test.local', password: 'adminpass1' } });
  assert.equal(signOut(new Date('2026-11-20T06:30:00Z')), 0, 'once per night');
  // Changing the time to one that already passed today waits until tomorrow.
  reset('21:00', new Date('2026-11-20T05:00:00Z'));
  assert.equal(signOut(new Date('2026-11-20T05:05:00Z')), 0, 'already past today: wait for tomorrow');
  assert.equal((await admin('/api/rides')).status, 200);
  await admin('/api/settings', { method: 'PATCH', body: { auto_sign_out: '00:00' } });
});

test('hardening: lockouts, crash guard, damaged cookies', async () => {
  const post = (path, body, headers = {}) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  await post('/api/users', {}); // warm up
  // Per-address lockout uses the real address Cloudflare reports, not a faked X-Forwarded-For.
  let locked = 0;
  for (let i = 0; i < 12; i++) {
    const r = await post('/api/login', { email: 'nobody@test.local', password: 'guess' + i }, { 'CF-Connecting-IP': '198.51.100.7', 'X-Forwarded-For': `10.0.0.${i}, 198.51.100.7` });
    if (r.status === 429) locked++;
  }
  assert.equal(locked, 2, 'locked after 10 wrong guesses from one real address');
  // Account-wide lockout across many addresses.
  let accountLocked = 0;
  for (let i = 0; i < 32; i++) {
    const r = await post('/api/login', { email: 'target@test.local', password: 'g' + i }, { 'CF-Connecting-IP': `203.0.113.${i}` });
    if (r.status === 429) accountLocked++;
  }
  assert.equal(accountLocked, 2, 'locked after 30 wrong guesses for one account from anywhere');

  // A bad request in an async handler is answered, not allowed to stop the server.
  const admin = client();
  await admin('/api/login', { body: { email: 'admin@test.local', password: 'adminpass1' } });
  const longQr = await admin(`/api/qr?text=${encodeURIComponent(base + '/' + 'x'.repeat(5000))}`);
  assert.equal(longQr.status, 400);
  assert.equal((await fetch(base + '/healthz')).status, 200, 'still running');

  // A damaged cookie doesn't break pages.
  assert.equal((await fetch(base + '/api/me', { headers: { Cookie: 'sid=%E0%A4%A' } })).status, 200);

  // Changing your password is limited too.
  let pwLocked = 0;
  for (let i = 0; i < 11; i++) if ((await admin('/api/me/password', { body: { current: 'wrong' + i, next: 'newpassword1' } })).status === 429) pwLocked++;
  assert.equal(pwLocked, 1);
});

test('odd input gets a clear answer, never a server error', async () => {
  const admin = client();
  await admin('/api/login', { body: { email: 'admin@test.local', password: 'adminpass1' } });
  const ride = (await admin('/api/rides', { body: { type: 'pickup', customer_name: 'Odd', customer_phone: '3035550101', address: '1 Main St', lat: 40.01, lng: -105.27, scheduled_at: new Date(Date.now() + 3600e3).toISOString(), passengers: 1 } })).data.ride;
  for (const body of [{ driver_id: 0 }, { driver_id: false }, { driver_id: ' ' }]) {
    const r = await admin(`/api/rides/${ride.id}`, { method: 'PATCH', body });
    assert.ok(r.status < 500, `${JSON.stringify(body)} -> ${r.status}`);
  }
  for (const vehicle_id of [-1, 999999, 1e308]) {
    const r = await admin(`/api/rides/${ride.id}`, { method: 'PATCH', body: { vehicle_id } });
    assert.equal(r.status, 400, `vehicle ${vehicle_id}`);
    assert.equal(r.data.error, 'Vehicle not found.');
  }
  for (const raw of ['null', '"x"', '123', '{bad json']) {
    const r = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: raw });
    assert.equal(r.status, 400, raw);
  }
});

test('drivers see their team: where everyone is, roughly what they are doing, and a number to call', async () => {
  const admin = client();
  await admin('/api/login', { body: { email: 'admin@test.local', password: 'adminpass1' } });
  await admin('/api/settings', { method: 'PATCH', body: { dealer_phone: '(303) 555-0100' } });
  const mk = async (first, email, phone) => (await admin('/api/users', { body: { first_name: first, last_name: 'Team', email, roles: ['driver'], password: 'teampass11', phone } })).data.user;
  const ann = await mk('Ann', 'ann.team@test.local', '(303) 555-0141');
  const bo = await mk('Bo', 'bo.team@test.local', '(303) 555-0142');
  const a = client(); await a('/api/login', { body: { email: 'ann.team@test.local', password: 'teampass11' } });
  const b = client(); await b('/api/login', { body: { email: 'bo.team@test.local', password: 'teampass11' } });
  const v1 = (await admin('/api/vehicles', { body: { name: 'Team Van 1', seats: 7 } })).data.vehicle;
  const v2 = (await admin('/api/vehicles', { body: { name: 'Team Van 2', seats: 7 } })).data.vehicle;
  assert.equal((await a('/api/driver/shift', { body: { on_duty: true, vehicle_id: v1.id } })).status, 200);
  assert.equal((await b('/api/driver/shift', { body: { on_duty: true, vehicle_id: v2.id } })).status, 200);
  await b('/api/driver/location', { body: { lat: 40.03, lng: -105.25 } });
  const team = await a('/api/driver/team');
  assert.equal(team.status, 200);
  const boRow = team.data.drivers.find((d) => d.id === bo.id);
  assert.ok(boRow, 'Bo is listed');
  assert.deepEqual([boRow.first, boRow.phone, boRow.doing, boRow.me, boRow.lat, boRow.vehicle_name], ['Bo', '(303) 555-0142', 'free', false, 40.03, 'Team Van 2']);
  assert.equal(team.data.drivers.find((d) => d.id === ann.id).me, true);
  assert.equal(team.data.base.phone, '(303) 555-0100');
  assert.ok(!JSON.stringify(team.data).includes('customer'), 'no customer details');
  // Not for people who don't drive.
  await admin('/api/users', { body: { first_name: 'Fay', last_name: 'Desk', email: 'fay.desk@test.local', roles: ['advisor'], password: 'deskpass11' } });
  const f = client(); await f('/api/login', { body: { email: 'fay.desk@test.local', password: 'deskpass11' } });
  assert.equal((await f('/api/driver/team')).status, 403);
  // The app's Team tab shows the team map page: just the map, no menus.
  const mapPage = await fetch(`${base}/driver/map`);
  assert.equal(mapPage.status, 200);
  const html = await mapPage.text();
  assert.ok(html.includes('id="map"') && html.includes("requireUser('driver')"), 'the map, for drivers');
  assert.ok(!html.includes('id="topbar"'), 'no menus');
  await a('/api/driver/shift', { body: { on_duty: false } });
  await b('/api/driver/shift', { body: { on_duty: false } });
});
