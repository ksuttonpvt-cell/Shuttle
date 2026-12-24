// Closed days: customers can't book on them (online or at a kiosk); the staff are warned but can still book.
process.removeAllListeners('warning');
const { seedTestSite } = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');

let server; let base; let db;
before(async () => {
  db = seedTestSite(openDb(':memory:'));
  ensureAdmin(db, { email: 'admin@closed.test', password: 'adminpass1', name: 'Admin' });
  db.prepare("INSERT INTO settings (key, value) VALUES ('public_requests', '1') ON CONFLICT(key) DO UPDATE SET value = '1'").run();
  const app = createApp(db, { noTimers: true });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
function client() {
  const cookies = {};
  const call = async (p, { method, body } = {}) => {
    const res = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'), redirect: 'manual',
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), Cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ') }, body: body ? JSON.stringify(body) : undefined });
    for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); cookies[kv.slice(0, i)] = kv.slice(i + 1); }
    return { status: res.status, data: (res.headers.get('content-type') || '').includes('json') ? await res.json() : null, location: res.headers.get('location') };
  };
  call.cookies = cookies; return call;
}
const dayIn = (n) => new Date(Date.now() + n * 86400000).toLocaleDateString('en-CA', { timeZone: 'America/Denver' });
const noonOn = (day) => new Date(`${day}T19:00:00Z`).toISOString(); // noon in Denver

test('a manager sets closed days; customers can’t book them; the staff can', async () => {
  const admin = client();
  await admin('/api/login', { body: { email: 'admin@closed.test', password: 'adminpass1' } });
  const shut = dayIn(3); const shut2 = dayIn(5);
  for (const bad of [{}, { days: 'x' }, { days: [{ date: '2026-13-01' }] }, { days: [{ date: '2026-02-31' }] }, { days: [null] }, { days: Array(61).fill({ date: shut }) }]) {
    assert.equal((await admin('/api/closed-days', { method: 'PUT', body: bad })).status, 400, JSON.stringify(bad).slice(0, 40));
  }
  const r = await admin('/api/closed-days', { method: 'PUT', body: { days: [
    { date: shut2, note: 'Inventory day.' }, { date: shut, note: '  Closed for the holiday.\n Back Friday. ', note_es: 'Cerrado por el feriado.' }, { date: shut, note: 'dupe' }, { date: '2001-01-01', note: 'past' }] } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.days.map((d) => d.date), [shut, shut2], 'sorted; duplicates and past days dropped');
  assert.equal(r.data.days[0].note, 'Closed for the holiday. Back Friday.');
  // The staff pages get them (to warn); the booking page too.
  assert.deepEqual((await admin('/api/me')).data.settings.closed_days.map((d) => d.date), [shut, shut2]);
  const info = (await client()('/api/public/info')).data; assert.deepEqual(info.closed_days.map((d) => d.date), [shut, shut2]);
  // A customer can't book that day, in their language.
  const cust = client(); const ride = { type: 'pickup', customer_name: 'Sam Rider', customer_phone: '3035550142', address: '1500 Pearl St', lat: 40.019, lng: -105.274 };
  let b = await cust('/api/public/rides', { body: { ...ride, scheduled_at: noonOn(shut) } });
  assert.equal(b.status, 409); assert.match(b.data.error, /isn't running on .*Closed for the holiday\. Back Friday\. Please pick another day/);
  b = await cust('/api/public/rides', { body: { ...ride, scheduled_at: noonOn(shut), lang: 'es' } });
  assert.match(b.data.error, /El shuttle no funciona el .*Cerrado por el feriado/);
  b = await cust('/api/public/rides', { body: { ...ride, scheduled_at: noonOn(shut2) } }); assert.match(b.data.error, /Inventory day\./);
  b = await cust('/api/public/rides', { body: { ...ride, scheduled_at: noonOn(dayIn(4)) } }); assert.equal(b.status, 201, 'the day between is fine');
  // The front desk can still book it.
  const staff = await admin('/api/rides', { body: { ...ride, scheduled_at: noonOn(shut) } }); assert.equal(staff.status, 201, JSON.stringify(staff.data));
  // Advisor can't change the list.
  db.prepare("INSERT INTO users (name, email, role, password_hash, active) VALUES ('Adv', 'adv@closed.test', 'advisor', (SELECT password_hash FROM users WHERE email = 'admin@closed.test'), 1)").run();
  const adv = client(); await adv('/api/login', { body: { email: 'adv@closed.test', password: 'adminpass1' } });
  assert.equal((await adv('/api/closed-days', { method: 'PUT', body: { days: [] } })).status, 403);
  assert.equal((await client()('/api/closed-days', { method: 'PUT', body: { days: [] } })).status, 401);
});

test('a kiosk: no pick-up times on a closed day, and today closed shows a banner and takes no rides', async () => {
  const admin = client(); await admin('/api/login', { body: { email: 'admin@closed.test', password: 'adminpass1' } });
  const made = await admin('/api/kiosk/admin/kiosks', { body: { name: 'Lobby' } });
  const tablet = client(); await tablet(`/kiosk/setup?t=${encodeURIComponent(new URL(made.data.setup_url).searchParams.get('t'))}`);
  assert.ok(tablet.cookies.kiosk);
  const ride = { type: 'dropoff', customer_name: 'Taylor Brooks', customer_phone: '3035550177', address: '1500 Pearl St, Boulder', lat: 40.019, lng: -105.274 };
  assert.equal((await tablet('/api/kiosk/ride', { body: ride })).status, 201, 'open today');
  const today = dayIn(0); const tomorrow = dayIn(1);
  // Both days carry the note: near midnight the kiosk's ride time can land on tomorrow.
  await admin('/api/closed-days', { method: 'PUT', body: { days: [{ date: today, note: 'Snowed in.' }, { date: tomorrow, note: 'Snowed in.' }] } });
  const st = (await tablet('/api/kiosk/state')).data;
  assert.match(st.config.banner.text, /isn't running on .*Snowed in\./);
  const b = await tablet('/api/kiosk/ride', { body: ride }); assert.equal(b.status, 409); assert.match(b.data.error, /Snowed in/);
  const slots = st.pick_slots || st.config.pick_slots || [];
  assert.ok(!slots.some((d) => d.day === today || d.day === tomorrow), 'no pick-up times on closed days');
  await admin('/api/closed-days', { method: 'PUT', body: { days: [] } });
  assert.equal((await tablet('/api/kiosk/ride', { body: ride })).status, 201, 'open again');
});

test('the usual holidays: the right dates, the next 12 months, and which are already added', async () => {
  const { upcoming, nth } = require('../src/holidays');
  assert.equal(nth(2027, 11, 4, 4), '2027-11-25'); assert.equal(nth(2027, 5, 1, -1), '2027-05-31'); assert.equal(nth(2028, 9, 1, 1), '2028-09-04');
  assert.equal(nth(2026, 1, 1, 3), '2026-01-19'); assert.equal(nth(2026, 5, 1, -1), '2026-05-25');
  const list = upcoming('2026-12-22');
  assert.equal(list[0].key, 'xmaseve'); assert.equal(list.find((h) => h.key === 'christmas').date, '2026-12-25');
  assert.ok(!list.some((h) => h.date >= '2027-12-22'), 'only a year ahead');
  assert.deepEqual(list.filter((h) => h.ticked).map((h) => h.key), ['christmas', 'newyear', 'memorial', 'july4', 'labor', 'thanksgiving']);
  assert.equal(list.find((h) => h.key === 'thanksgiving').note_es, 'Cerrado por Día de Acción de Gracias.');
  const admin = client(); await admin('/api/login', { body: { email: 'admin@closed.test', password: 'adminpass1' } });
  assert.equal((await client()('/api/closed-days/holidays')).status, 401);
  const h = (await admin('/api/closed-days/holidays')).data.holidays;
  assert.ok(h.length >= 12 && h.length <= 14);
  await admin('/api/closed-days', { method: 'PUT', body: { days: [{ date: h[1].date, note: 'x' }] } });
  const again = (await admin('/api/closed-days/holidays')).data.holidays;
  assert.equal(again[1].already, true); assert.equal(again[0].already, false);
  await admin('/api/closed-days', { method: 'PUT', body: { days: [] } });
});

test('short hours: customers can book inside them, not outside; staff are told', async () => {
  const { seedTestSite: seed } = require('./helpers');
  const d3 = seed(require('../src/db').openDb(':memory:'), { public_requests: '1', dealer_name: 'Short Co' });
  require('../src/app').ensureAdmin(d3, { email: 'boss@short.test', password: 'adminpass1', name: 'Boss' });
  const app3 = require('../src/app').createApp(d3, { noTimers: true }); let srv; await new Promise((r) => { srv = app3.listen(0, r); });
  const b3 = `http://127.0.0.1:${srv.address().port}`; let ck = '';
  const call = async (p, { method, body } = {}) => { const r = await fetch(b3 + p, { method: method || (body ? 'POST' : 'GET'), headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(ck ? { Cookie: ck } : {}) }, body: body ? JSON.stringify(body) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) ck = sc.split(';')[0]; return { status: r.status, data: await r.json().catch(() => null) }; };
  try {
    await call('/api/login', { body: { email: 'boss@short.test', password: 'adminpass1' } });
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Denver' }).format(new Date(Date.now() + 5 * 86400000));
    assert.equal((await call('/api/closed-days', { method: 'PUT', body: { days: [{ date: day, open: '14:00', close: '09:00' }] } })).status, 400);
    const r = await call('/api/closed-days', { method: 'PUT', body: { days: [{ date: day, note: 'Christmas Eve', open: '09:00', close: '14:00' }] } });
    assert.deepEqual(r.data.days, [{ date: day, note: 'Christmas Eve', note_es: '', open: '09:00', close: '14:00' }]);
    const at = (hm) => { const [y, mo, dd] = day.split('-').map(Number); const [h, mi] = hm.split(':').map(Number); return new Date(Date.UTC(y, mo - 1, dd, h + 7, mi)).toISOString(); }; // Denver winter: UTC-7
    assert.equal(app3.locals.closedOn(at('10:30')), null, 'inside the hours');
    assert.equal(app3.locals.closedOn(at('15:00')).note, 'Christmas Eve', 'after');
    assert.ok(app3.locals.closedOn(at('08:00')), 'before');
    ck = '';
    const book = (iso) => call('/api/public/rides', { body: { type: 'pickup', customer_name: 'Ida Short', customer_phone: '3035550177', address: '1 Pearl St', lat: 40.0, lng: -105.27, scheduled_at: iso } });
    const late = await book(at('16:00')); assert.equal(late.status, 409); assert.match(late.data.error, /only runs from 9 AM to 2 PM/);
    assert.equal((await book(at('11:00'))).status, 201);
  } finally { srv.close(); }
});
