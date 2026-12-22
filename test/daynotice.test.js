// Today's message to riders: texts every customer with a ride still to come today (once per number,
// in their language), shows on their tracking page, and "no shuttle today" stops new bookings.
process.removeAllListeners('warning');
const { seedTestSite } = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');

let server; let base; let db; const texts = [];
before(async () => {
  db = seedTestSite(openDb(':memory:'));
  ensureAdmin(db, { email: 'admin@dn.test', password: 'adminpass1', name: 'Morgan Lee' });
  const set = (k, v) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);
  set('public_requests', '1'); set('dealer_name', 'Maple Motors'); set('dealer_phone', '(303) 555-0100');
  const app = createApp(db, { noTimers: true, sms: { configured: true, from: '+13035550100', send: async (to, body) => { texts.push({ to, body }); return { ok: true }; }, checkSignature: () => true } });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
function client() {
  let cookie = '';
  return async (p, { method, body } = {}) => {
    const res = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'), headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    return { status: res.status, data: await res.json().catch(() => null) };
  };
}
const soon = (min) => new Date(Date.now() + min * 60000).toISOString();
let tok = 0;
// Rides a few minutes or an hour out must still be today in Denver.
const lateNight = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Denver', hour: 'numeric', hourCycle: 'h23' }).format(new Date())) >= 22;
const opts = { skip: lateNight && 'too close to midnight in Denver' };
const ride = (o) => { const t = `dn${tok++}x`; db.prepare("INSERT INTO rides (type, customer_name, customer_phone, address, scheduled_at, status, lang, track_token) VALUES ('pickup', ?, ?, '1 Main St', ?, ?, ?, ?)").run(o.name, o.phone || null, o.at, o.status || 'requested', o.lang || null, t); return t; };

test('running late: one text per number, in each rider’s language, and a note on the tracking page', opts, async () => {
  // Today's (the test runs in the morning or afternoon, Denver time: use a few minutes out).
  const a = ride({ name: 'Ana Ruiz', phone: '3035550111', at: soon(10), lang: 'es' });
  ride({ name: 'Ana Ruiz', phone: '(303) 555-0111', at: soon(20), lang: 'es' }); // same number: one text
  const b = ride({ name: 'Bo Chen', phone: '3035550122', at: soon(15), status: 'assigned' });
  ride({ name: 'No Phone', at: soon(12) });
  const done = ride({ name: 'Done Already', phone: '3035550133', at: soon(-30), status: 'completed' });
  const admin = client(); await admin('/api/login', { body: { email: 'admin@dn.test', password: 'adminpass1' } });
  assert.equal((await client()('/api/day-notice')).status, 401);
  const g = (await admin('/api/day-notice')).data; assert.equal(g.notice, null); assert.ok(g.rides >= 4); assert.equal(g.with_phone, 2); assert.equal(g.texting, true);
  for (const bad of [{}, { kind: 'snow' }, { kind: 'late' }, { kind: 'late', minutes: 2 }, { kind: 'late', minutes: 999 }, { kind: 'other', note: '  ' }]) {
    assert.equal((await admin('/api/day-notice', { body: bad })).status, 400, JSON.stringify(bad));
  }
  const r = await admin('/api/day-notice', { body: { kind: 'late', minutes: 30, note: 'The roads are icy.', note_es: 'Las calles tienen hielo.' } });
  assert.equal(r.status, 200); assert.equal(r.data.sent, 2); assert.equal(r.data.skipped, 1);
  await new Promise((res) => setTimeout(res, 20));
  const es = texts.find((x) => x.to === '+13035550111'); const en = texts.find((x) => x.to === '+13035550122');
  assert.match(es.body, /^Maple Motors: hoy el shuttle va unos 30 minutos tarde\. Las calles tienen hielo\. Disculpe la espera\. Siga su viaje: http.*\/t\/dn/);
  assert.match(en.body, /running about 30 minutes late today\. The roads are icy\. Sorry for the wait\. Track your ride: /);
  assert.equal(texts.filter((x) => x.to === '+13035550111').length, 1);
  assert.ok(!texts.some((x) => x.to === '+13035550133'), 'finished rides aren’t texted');
  const t = (await client()(`/api/public/track/${a}`)).data; assert.equal(t.day_notice.kind, 'late'); assert.match(t.day_notice.text, /30 minutos tarde/);
  assert.match((await client()(`/api/public/track/${b}`)).data.day_notice.text, /30 minutes late/);
  assert.equal((await client()(`/api/public/track/${done}`)).data.day_notice, null);
  assert.equal((await admin('/api/day-notice')).data.notice.by, 'Morgan Lee');
  // Bookings still work when it's only late.
  const cust = client(); const book = { type: 'pickup', customer_name: 'Cal', customer_phone: '3035550144', address: '1500 Pearl St', lat: 40.019, lng: -105.274, scheduled_at: soon(90) };
  assert.equal((await cust('/api/public/rides', { body: book })).status, 201);
  assert.equal((await admin('/api/day-notice', { method: 'DELETE' })).status, 200);
  assert.equal((await client()(`/api/public/track/${a}`)).data.day_notice, null, 'cleared');
});

test('no shuttle today: texts without a link, closes today for new bookings, and clearing opens it again', opts, async () => {
  texts.length = 0;
  const admin = client(); await admin('/api/login', { body: { email: 'admin@dn.test', password: 'adminpass1' } });
  const r = await admin('/api/day-notice', { body: { kind: 'closed', note: 'Our van broke down.', text: true } });
  assert.equal(r.status, 200);
  await new Promise((res) => setTimeout(res, 20));
  const en = texts.find((x) => x.to === '+13035550122');
  assert.equal(en.body, "Maple Motors: there's no shuttle today. Our van broke down. Please call us at (303) 555-0100 to sort out your ride.");
  const cust = client(); const book = { type: 'pickup', customer_name: 'Cal', customer_phone: '3035550144', address: '1500 Pearl St', lat: 40.019, lng: -105.274, scheduled_at: soon(60) };
  const b = await cust('/api/public/rides', { body: book }); assert.equal(b.status, 409); assert.match(b.data.error, /Our van broke down/);
  await admin('/api/day-notice', { method: 'DELETE' });
  assert.equal((await cust('/api/public/rides', { body: book })).status, 201, 'open again');
  // Without texting.
  texts.length = 0;
  assert.equal((await admin('/api/day-notice', { body: { kind: 'other', note: 'Use the side door today.', text: false } })).data.sent, 0);
  assert.equal(texts.length, 0);
});

test('late and closed days report: every message and closed day, with how many were texted', opts, async () => {
  const admin = client(); await admin('/api/login', { body: { email: 'admin@dn.test', password: 'adminpass1' } });
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Denver' });
  const later = new Date(Date.now() + 20 * 86400000).toLocaleDateString('en-CA', { timeZone: 'America/Denver' });
  await admin('/api/closed-days', { method: 'PUT', body: { days: [{ date: later, note: 'Holiday' }] } });
  db.prepare("INSERT INTO day_log (day, kind, note, by_name, at) VALUES ('2000-01-03', 'closed_day', 'old', 'x', ?)").run(new Date().toISOString());
  const r = await admin('/api/reports/days?days=90'); assert.equal(r.status, 200);
  assert.ok(r.data.rows.every((x) => x.day <= today && x.day >= '2000-02-01'), 'only the period, nothing ahead');
  assert.ok(r.data.summary.late >= 1); assert.ok(r.data.summary.no_shuttle >= 1);
  const late = r.data.rows.find((x) => x.kind === 'late'); assert.equal(late.minutes, 30); assert.equal(late.by_name, 'Morgan Lee'); assert.ok(late.cleared_at, 'cleared');
  // The future closed day is logged, and goes if it's taken off the list.
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM day_log WHERE kind = 'closed_day' AND day = ?").get(later).n, 1);
  await admin('/api/closed-days', { method: 'PUT', body: { days: [] } });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM day_log WHERE kind = 'closed_day' AND day = ?").get(later).n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM day_log WHERE day = '2000-01-03'").get().n, 1, 'past days stay');
  const adv = client(); assert.equal((await adv('/api/reports/days')).status, 401);
});

test('paper run sheet: desk and managers only; today and tomorrow, no cancelled rides; English or Spanish', async () => {
  const { createApp: mk, ensureAdmin: ea } = require('../src/app');
  const d2 = seedTestSite(openDb(':memory:'));
  ea(d2, { email: 'boss@sheet.test', password: 'adminpass1', name: 'Boss' });
  const app2 = mk(d2, { noTimers: true }); let srv; await new Promise((r) => { srv = app2.listen(0, r); });
  const b2 = `http://127.0.0.1:${srv.address().port}`;
  try {
    let cookie = '';
    const call = async (p, { method, body } = {}) => { const r = await fetch(b2 + p, { method: method || (body ? 'POST' : 'GET'), headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; return { status: r.status, text: await r.text() }; };
    assert.equal((await call('/api/run-sheet')).status, 401);
    await call('/api/login', { body: { email: 'boss@sheet.test', password: 'adminpass1' } });
    const ins = d2.prepare("INSERT INTO rides (type, customer_name, customer_phone, address, scheduled_at, status, track_token) VALUES (?, ?, '3035550142', '12 Elm St', ?, ?, ?)");
    const soon = new Date(Date.now() + 3 * 3600000);
    ins.run('pickup', 'Nora Quill', soon.toISOString(), 'requested', 'RS1');
    ins.run('dropoff', 'Cass Gone', soon.toISOString(), 'cancelled', 'RS2');
    ins.run('pickup', 'Far Future', new Date(Date.now() + 9 * 86400000).toISOString(), 'requested', 'RS3');
    const r = await call('/api/run-sheet?lang=en'); assert.equal(r.status, 200);
    assert.match(r.text, /Run sheet/); assert.match(r.text, /Nora Quill/); assert.match(r.text, /3035550142/);
    assert.doesNotMatch(r.text, /Cass Gone/); assert.doesNotMatch(r.text, /Far Future/);
    assert.match(r.text, /Rides added on paper/);
    assert.match((await call('/api/run-sheet?lang=es')).text, /Hoja de viajes/);
    await call('/api/users', { body: { name: 'Dex Drive', email: 'dex@sheet.test', role: 'driver', password: 'driverpass1' } });
    cookie = ''; await call('/api/login', { body: { email: 'dex@sheet.test', password: 'driverpass1' } });
    assert.equal((await call('/api/run-sheet')).status, 403, 'drivers can’t print everyone’s phone numbers');
  } finally { srv.close(); }
});
