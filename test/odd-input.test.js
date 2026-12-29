// Trying to break the desks with odd bookings: what the shuttle refuses, and what it keeps
// as plain text (shown safely and wrapped on the pages).
process.removeAllListeners('warning');
const { seedTestSite } = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');

let server; let base;
before(async () => {
  const db = seedTestSite(openDb(':memory:'));
  ensureAdmin(db, { email: 'admin@test.local', password: 'adminpass1', name: 'Admin' });
  const app = createApp(db, { noTimers: true });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.closeAllConnections?.(); server.close(); });
function client() {
  let cookie = '';
  const call = async (p, { method, body } = {}) => {
    const res = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'), headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  call.cookie = () => cookie;
  return call;
}

test('odd bookings: impossible places and dates are refused, odd text is kept as text', async () => {
  const admin = client();
  await admin('/api/login', { body: { email: 'admin@test.local', password: 'adminpass1' } });
  await admin('/api/users', { body: { name: 'Ava', email: 'ava@t.l', role: 'advisor', password: 'advisorpw1' } });
  const desk = client();
  await desk('/api/login', { body: { email: 'ava@t.l', password: 'advisorpw1' } });
  const soon = new Date(Date.now() + 30 * 60000).toISOString();
  const ride = (x) => ({ type: 'pickup', customer_name: 'Riley', address: '1 Main St, Boulder', lat: 40.03, lng: -105.25, scheduled_at: soon, ...x });
  const day = 24 * 3600e3;

  // Places that aren't on the map: refused even for a manager (they'd hide every van).
  for (const [lat, lng] of [[999, -999], ['Infinity', '-Infinity'], [91, 0], [0, 181]]) {
    const r = await admin('/api/rides', { body: ride({ lat, lng }) });
    assert.equal(r.status, 400, `${lat},${lng}`);
    assert.match(r.data.error, /real place on the map/);
  }
  // Only one of the two numbers: kept as an address with no map pin.
  const half = (await desk('/api/rides', { body: ride({ customer_name: 'Half', lng: null }) })).data.ride;
  assert.equal(half.lat, null); assert.equal(half.lng, null);

  // Dates: the desk can't book long ago (a typo like 1970) or years ahead; a manager can log
  // a ride from last month, but not from 1970.
  assert.match((await desk('/api/rides', { body: ride({ scheduled_at: '1970-01-01T00:00:00Z' }) })).data.error, /more than a day ago/);
  assert.match((await desk('/api/rides', { body: ride({ scheduled_at: '9999-12-31T23:59:00Z' }) })).data.error, /more than a year away/);
  assert.equal((await desk('/api/rides', { body: ride({ scheduled_at: new Date(Date.now() - 3 * 3600e3).toISOString() }) })).status, 201, 'a few hours ago is fine');
  assert.equal((await admin('/api/rides', { body: ride({ scheduled_at: new Date(Date.now() - 30 * day).toISOString() }) })).status, 201, 'a manager logs last month');
  assert.match((await admin('/api/rides', { body: ride({ scheduled_at: '1970-01-01T00:00:00Z' }) })).data.error, /more than a year ago/);

  // Odd text is stored as written (the pages escape it), and long text is cut to size.
  const odd = (await desk('/api/rides', { body: ride({ customer_name: '<img src=x onerror=alert(1)> 🚐 José', customer_phone: '5'.repeat(80), passengers: 999 }) })).data.ride;
  assert.equal(odd.customer_name, '<img src=x onerror=alert(1)> 🚐 José');
  assert.equal(odd.customer_phone.length, 40);
  assert.equal(odd.passengers, 15);

  // Editing the notes on an older ride doesn't trip the date check.
  const old = (await admin('/api/rides', { body: ride({ scheduled_at: new Date(Date.now() - 3 * day).toISOString() }) })).data.ride;
  assert.equal((await admin(`/api/rides/${old.id}`, { method: 'PATCH', body: { notes: 'Gate code 4471' } })).status, 200);
});

test('odd bookings from customers: a phone the driver can call, a real email, a time from now on', async () => {
  const admin = client();
  await admin('/api/login', { body: { email: 'admin@test.local', password: 'adminpass1' } });
  await admin('/api/settings', { method: 'PATCH', body: { public_requests: '1' } });
  const anon = client();
  const soon = new Date(Date.now() + 90 * 60000).toISOString();
  const ride = (x) => ({ type: 'pickup', customer_name: 'Pat Rider', customer_phone: '(303) 555-0142', address: '1 Main St, Boulder', lat: 40.03, lng: -105.25, scheduled_at: soon, ...x });
  const err = async (x) => (await anon('/api/public/rides', { body: ride(x) })).data.error;

  for (const phone of ['5', '555-1234', 'call me maybe']) assert.match(await err({ customer_phone: phone }), /full mobile number/, phone);
  assert.match(await err({ customer_phone: '555', lang: 'es' }), /número de celular completo/);
  assert.match(await err({ customer_email: 'pat@' }), /email doesn’t look right/);
  assert.match(await err({ scheduled_at: new Date(Date.now() - 2 * 3600e3).toISOString() }), /already passed/);
  // A list or object where text goes is nothing, not "[object Object]".
  assert.match(await err({ address: { a: 1 }, customer_name: 'Obj' }), /address/i);

  // These go through: a + country code, a real email, a few minutes back ("as soon as possible").
  // (10 tries in all: the booking page allows 10 an hour from one place.)
  for (const x of [{ customer_phone: '+52 55 1234 5678' }, { customer_email: 'pat@example.com' },
    { scheduled_at: new Date(Date.now() - 5 * 60000).toISOString() }]) {
    const r = await anon('/api/public/rides', { body: ride(x) });
    assert.equal(r.status, 201, JSON.stringify(x) + ' ' + JSON.stringify(r.data));
  }
});

test('odd settings: one bad field saves nothing, and the shop stays on the map', async () => {
  const admin = client();
  await admin('/api/login', { body: { email: 'admin@test.local', password: 'adminpass1' } });
  const settings = async () => (await admin('/api/me')).data.settings;
  const before = await settings();
  const save = (body) => admin('/api/settings', { method: 'PATCH', body });

  // Half a save: the address was saved even though the color was refused.
  assert.equal((await save({ dealer_address: 'Should not save', brand_color: 'red' })).status, 400);
  assert.equal((await settings()).dealer_address, before.dealer_address);

  for (const lat of ['', 999, 'Infinity', '1e400']) assert.match((await save({ dealer_lat: lat })).data.error, /real place on the map/, String(lat));
  assert.match((await save({ dealer_name: '   ' })).data.error, /Give your business a name/);
  assert.match((await save({ busy_at_min: 100, very_busy_at_min: 10, busy_full_min: 5 })).data.error, /go up in order/);
  // A short link can't hide one of the site's own pages.
  for (const p of ['track', 'team-map', 'kiosk', 'admin']) assert.equal((await save({ request_path: p })).status, 400, p);
  assert.equal((await save([1, 2])).status, 400);
  assert.deepEqual(await settings(), before, 'nothing above changed anything');

  const ok = await save({ dealer_name: '  Pine   Valley  ', dealer_lat: '40.0236', request_path: 'ride' });
  assert.equal(ok.status, 200);
  assert.equal((await settings()).dealer_name, 'Pine Valley');
});

test('odd report dates: no crash, no freeze, a year at a time', async () => {
  const admin = client();
  await admin('/api/login', { body: { email: 'admin@test.local', password: 'adminpass1' } });
  // A year like 9999 once made the BDC numbers count millions of days and froze the server.
  const t0 = Date.now();
  for (const p of ['/api/bdc/stats', '/api/reports', '/api/reports/rides', '/api/reports/rides?csv=1', '/api/schedule/timesheet', '/api/reports/costs', '/api/reports/month']) {
    for (const qs of ['to=9999-12-31', 'from=0001-01-01', 'to=2026-13-45', 'from=2026-02-31', 'week=9999-12-31', 'month=9999-12']) {
      const r = await admin(`${p}${p.includes('?') ? '&' : '?'}${qs}`);
      assert.ok(r.status < 500, `${p} ${qs} -> ${r.status}`);
    }
  }
  assert.ok(Date.now() - t0 < 10000, 'answers quickly');
  const day = (n) => new Date(Date.now() + n * 86400e3).toISOString().slice(0, 10);
  assert.match((await admin(`/api/reports?from=${day(-400)}&to=${day(0)}`)).data.error, /up to a year/);
  assert.match((await admin(`/api/bdc/stats?from=${day(-400)}&to=${day(0)}`)).data.error, /up to a year/);
  assert.equal((await admin(`/api/reports?from=${day(-300)}&to=${day(0)}`)).status, 200);

  // A name typed as a spreadsheet formula stays text in the ride log download.
  await admin('/api/rides', { body: { type: 'pickup', customer_name: '=HYPERLINK("http://bad.example","Click")', address: '1 Main St', lat: 40.03, lng: -105.25, scheduled_at: new Date(Date.now() + 3600e3).toISOString() } });
  const res = await fetch(`${base}/api/reports/rides?format=csv&from=${day(-1)}&to=${day(1)}`, { headers: { Cookie: admin.cookie() } });
  const csv = await res.text();
  assert.match(csv, /"'=HYPERLINK/);
  assert.doesNotMatch(csv, /(^|,)"=HYPERLINK/m);
});

test('drivers move a ride forward only, and never leave a customer on board with nobody', async () => {
  const admin = client();
  await admin('/api/login', { body: { email: 'admin@test.local', password: 'adminpass1' } });
  await admin('/api/users', { body: { name: 'Drew Driver', email: 'drew@t.l', role: 'driver', password: 'driverpw12' } });
  const drew = client();
  await drew('/api/login', { body: { email: 'drew@t.l', password: 'driverpw12' } });
  const me = (await drew('/api/me')).data.user.id;
  const book = async () => (await admin('/api/rides', { body: { type: 'pickup', customer_name: 'Rae Rider', address: '1 Main St', lat: 40.03, lng: -105.25, scheduled_at: new Date(Date.now() + 1800e3).toISOString() } })).data.ride.id;
  const patch = (id, body) => drew(`/api/rides/${id}`, { method: 'PATCH', body });

  const id = await book();
  assert.equal((await patch(id, { driver_id: me })).status, 200);
  assert.equal((await patch(id, { status: 'requested' })).status, 400, 'release it instead');
  assert.equal((await patch(id, { status: 'onboard' })).status, 200);
  assert.match((await patch(id, { driver_id: null })).data.error, /customer is on board/);
  assert.equal((await patch(id, { status: 'onboard' })).status, 200, 'a double tap is fine');
  const done = await patch(id, { status: 'completed' });
  const doneAt = done.data.ride.completed_at;
  // A tap saved offline and sent late can't reopen a finished ride, or move its time.
  assert.equal((await patch(id, { status: 'onboard' })).status, 409);
  assert.equal((await patch(id, { status: 'en_route' })).status, 409);
  assert.equal((await patch(id, { status: 'completed' })).data.ride.completed_at, doneAt);
  // The desk can still fix it.
  assert.equal((await admin(`/api/rides/${id}`, { method: 'PATCH', body: { status: 'onboard' } })).status, 200);
});

test('odd sign-ins and staff edits: no crash, no half-save, no password too long to use', async () => {
  const admin = client();
  await admin('/api/login', { body: { email: 'admin@test.local', password: 'adminpass1' } });
  const anon = client();
  for (const password of [{ a: 1 }, ['adminpass1'], 12345678, null]) {
    const r = await anon('/api/login', { body: { email: 'admin@test.local', password } });
    assert.ok([400, 401].includes(r.status), `${JSON.stringify(password)} -> ${r.status}`);
  }
  const made = await admin('/api/users', { body: { first_name: 'Tess', last_name: 'Temp', email: 'tess@t.l', role: 'advisor', password: 'tesspass12' } });
  const id = made.data.user.id;
  // A short new password used to fail only after the name change was saved.
  assert.match((await admin(`/api/users/${id}`, { method: 'PATCH', body: { first_name: 'Half', last_name: 'Saved', password: '1' } })).data.error, /at least 8/);
  assert.equal((await admin('/api/users')).data.users.find((u) => u.id === id).name, 'Tess Temp');
  // Sign-in reads 200 characters, so a longer password can't be set (it could never be used).
  assert.match((await admin(`/api/users/${id}`, { method: 'PATCH', body: { password: 'p'.repeat(201) } })).data.error, /200 characters/);
  const ok = 'p'.repeat(200);
  assert.equal((await admin(`/api/users/${id}`, { method: 'PATCH', body: { password: ok } })).status, 200);
  assert.equal((await anon('/api/login', { body: { email: 'TESS@t.l', password: ok } })).status, 200, 'the longest password works, and the email ignores case');
});

test('the booking page in Spanish gets its refusals in Spanish (the desks stay English)', async () => {
  const admin = client();
  await admin('/api/login', { body: { email: 'admin@test.local', password: 'adminpass1' } });
  await admin('/api/settings', { method: 'PATCH', body: { public_requests: '1' } });
  const soon = new Date(Date.now() + 90 * 60000).toISOString();
  const ride = (x) => ({ type: 'pickup', customer_name: 'Lucía Pérez', customer_phone: '(303) 555-0161', address: '1 Main St, Boulder', lat: 40.03, lng: -105.25, scheduled_at: soon, lang: 'es', ...x });
  // Its own address (through the tunnel), so the hourly limit of the other tests doesn't apply.
  const send = async (x) => (await (await fetch(base + '/api/public/rides', { method: 'POST', headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.77' }, body: JSON.stringify(ride(x)) })).json()).error;
  assert.match(await send({ customer_phone: '' }), /número de teléfono/);
  assert.match(await send({ customer_name: '' }), /Escriba su nombre/);
  assert.match(await send({ address: '' }), /Escriba su dirección/);
  assert.match(await send({ type: 'taxi' }), /recogemos o lo llevamos/);
  assert.match(await send({ scheduled_at: 'mañana' }), /fecha y hora válidas/);
  assert.match(await send({ lat: 41.5, lng: -105.25 }), /millas del concesionario.*departamento de servicio/);
  assert.match(await send({ lat: null, lng: null }), /Elija su dirección de la lista/);
  assert.match(await send({ customer_name: '', lang: 'en' }), /Customer name is required/);
  // The desk booking the same bad ride hears it in English.
  const r = await admin('/api/rides', { body: { ...ride({ customer_name: '' }) } });
  assert.match(r.data.error, /Customer name is required/);
});

test('the business website for the QR sign is saved short, and nonsense is refused', async () => {
  const admin = client();
  await admin('/api/login', { body: { email: 'admin@test.local', password: 'adminpass1' } });
  const save = (v) => admin('/api/settings', { method: 'PATCH', body: { dealer_website: v } });
  assert.equal((await save('https://www.RentalsAroundTown.com/')).data.settings.dealer_website, 'RentalsAroundTown.com');
  assert.equal((await save('example.com/shuttle')).data.settings.dealer_website, 'example.com/shuttle');
  for (const bad of ['not a site', 'javascript:alert(1)', 'nodot', '<b>x</b>.com']) assert.equal((await save(bad)).status, 400, bad);
  assert.equal((await save('')).data.settings.dealer_website, '');
});

test('own link for the QR code: saved tidy, shown with the request link, and the only outside link the QR maker draws', async () => {
  const admin = client();
  await admin('/api/login', { body: { email: 'admin@test.local', password: 'adminpass1' } });
  const save = (v) => admin('/api/settings', { method: 'PATCH', body: { qr_link: v } });
  assert.equal((await save('RentalsAroundTown.com/ride/')).data.settings.qr_link, 'https://rentalsaroundtown.com/ride');
  for (const bad of ['http://rentalsaroundtown.com/ride', 'not a link', 'javascript:alert(1)', 'https://user:pw@x.com/ride']) assert.equal((await save(bad)).status, 400, bad);
  const req = (await admin('/api/links')).data.links.find((l) => l.key === 'request');
  assert.equal(req.own, 'https://rentalsaroundtown.com/ride');
  assert.equal((await admin(`/api/qr?text=${encodeURIComponent('https://rentalsaroundtown.com/ride')}`)).status, 200);
  assert.equal((await admin(`/api/qr?text=${encodeURIComponent('https://rentalsaroundtown.com/other')}`)).status, 400);
  assert.equal((await save('')).data.settings.qr_link, '');
  assert.equal((await admin(`/api/qr?text=${encodeURIComponent('https://rentalsaroundtown.com/ride')}`)).status, 400);
});

test('the request page questions (airport, wheelchair van, ride back) can each be turned off', async () => {
  const admin = client();
  await admin('/api/login', { body: { email: 'admin@test.local', password: 'adminpass1' } });
  await admin('/api/settings', { method: 'PATCH', body: { public_requests: '1', features_on: 'flights,accessible,returns' } });
  const page = async () => (await admin('/api/public/info')).data;
  const before = await page();
  assert.deepEqual([before.flights, before.accessible, before.returns], [true, true, true]);
  await admin('/api/settings', { method: 'PATCH', body: { ask_airport: '0', ask_return: '0' } });
  const after = await page();
  assert.deepEqual([after.flights, after.accessible, after.returns], [false, true, false]);
  await admin('/api/settings', { method: 'PATCH', body: { ask_airport: '1', ask_return: '1' } });
});
