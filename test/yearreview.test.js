// "Your year in rides": once each January, to the managers, only when turned on.
process.removeAllListeners('warning');
const { seedTestSite } = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');

let server; let base; let app; let db; const sent = [];
before(async () => {
  db = seedTestSite(openDb(':memory:'));
  ensureAdmin(db, { email: 'boss@year.test', password: 'adminpass1', name: 'Ken' });
  const set = (k, v) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);
  set('timezone', 'America/Denver'); set('dealer_name', 'Maple Motors');
  db.prepare("INSERT INTO users (name, email, role, password_hash, lang, active) VALUES ('Rosa Díaz', 'rosa@year.test', 'admin', 'x', 'es', 1), ('Dee Driver', 'dee@year.test', 'driver', 'x', NULL, 1), ('Sal Driver', 'sal@year.test', 'driver', 'x', NULL, 1)").run();
  const dee = db.prepare("SELECT id FROM users WHERE email = 'dee@year.test'").get().id; const sal = db.prepare("SELECT id FROM users WHERE email = 'sal@year.test'").get().id;
  const ins = db.prepare("INSERT INTO rides (type, customer_name, address, scheduled_at, status, passengers, driver_id, track_token) VALUES (?, 'X', 'Y', ?, ?, ?, ?, ?)");
  let n = 0; const tok = () => `tok${n++}`;
  // 2026: 12 finished rides, mostly Tuesdays in March; one cancelled; one on Dec 31 at 8pm Denver (Jan 1 in UTC) counts for 2026.
  for (let i = 0; i < 8; i++) ins.run('pickup', `2026-03-${String(3 + (i % 4) * 7).padStart(2, '0')}T16:00:00Z`, 'completed', 2, dee, tok());
  for (let i = 0; i < 3; i++) ins.run('dropoff', `2026-06-1${i}T16:00:00Z`, 'completed', 1, sal, tok());
  ins.run('dropoff', '2027-01-01T03:00:00Z', 'completed', 1, sal, tok());
  ins.run('pickup', '2026-05-05T16:00:00Z', 'cancelled', 1, dee, tok());
  for (let i = 0; i < 8; i++) ins.run('pickup', `2025-04-0${1 + (i % 8)}T16:00:00Z`, 'completed', 1, dee, tok()); // 2025: 8
  const first = db.prepare("SELECT id FROM rides WHERE scheduled_at LIKE '2026-03%' ORDER BY id LIMIT 3").all();
  const rate = db.prepare('INSERT INTO ride_ratings (ride_id, driver_id, stars, created_at) VALUES (?, ?, ?, ?)');
  rate.run(first[0].id, dee, 5, '2026-03-03T18:00:00Z'); rate.run(first[1].id, dee, 5, '2026-03-10T18:00:00Z'); rate.run(first[2].id, dee, 4, '2026-03-17T18:00:00Z');
  app = createApp(db, { noTimers: true, superEmail: 'boss@year.test', publicUrl: 'https://shuttle.test',
    mailer: { configured: true, send: async (m) => { sent.push(m); return { ok: true }; }, config: () => null } });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test('the numbers and the email, in English and Spanish', () => {
  const { yearStats, yearEmail } = require('../src/yearreview');
  const st = yearStats((sql) => db.prepare(sql), 2026, 'America/Denver');
  assert.deepEqual([st.rides, st.pickups, st.dropoffs, st.people, st.before], [12, 8, 4, 20, 8]);
  assert.deepEqual([st.busiest_month, st.busiest_month_rides, st.busiest_day], [2, 8, 2], 'March, Tuesday');
  assert.deepEqual(st.drivers.map((d) => [d.name, d.rides]), [['Dee Driver', 8], ['Sal Driver', 4]]);
  assert.deepEqual([st.ratings, st.avg_stars, st.five_stars], [3, 4.7, 2]);
  const en = yearEmail(st, { dealer: 'Maple Motors', link: 'https://shuttle.test/admin#reports' });
  assert.equal(en.subject, 'Maple Motors: your 2026 in rides');
  for (const re of [/12 rides \(8 pickups, 4 drop-offs\)/, /20 people carried/, /50% more than 2025/, /Busiest month: March \(8 rides\)/, /Busiest day of the week: Tuesday/, /4\.7 stars on average from 3 ratings \(2 five-star\)/, /1\. Dee Driver: 8/, /admin#reports/]) assert.match(en.text, re);
  const es = yearEmail(st, { dealer: 'Maple Motors', lang: 'es' });
  assert.equal(es.subject, 'Maple Motors: su 2026 en viajes'); assert.match(es.text, /Mes con más trabajo: marzo/); assert.match(es.text, /martes/);
  assert.doesNotMatch(yearEmail({ ...st, before: 0, ratings: 0, drivers: [] }, { dealer: 'X' }).text, /more than|stars|Most rides/);
});

test('sent once in early January, only when turned on, in each manager’s language', async () => {
  const jan5 = new Date('2027-01-05T17:00:00Z'); // 10am in Denver
  assert.equal(app.locals.yearTick(jan5), null, 'off until turned on');
  let cookie = '';
  const call = async (p, o = {}) => { const res = await fetch(base + p, { method: o.method || (o.body ? 'POST' : 'GET'), headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: o.body ? JSON.stringify(o.body) : undefined });
    const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; return { status: res.status, data: await res.json().catch(() => null) }; };
  assert.equal((await call('/api/email/year-preview')).status, 401);
  await call('/api/login', { body: { email: 'boss@year.test', password: 'adminpass1' } });
  const pv = (await call('/api/email/year-preview')).data; assert.equal(pv.year, 2026); assert.match(pv.email.subject, /your 2026 in rides/);
  assert.equal((await call('/api/email', { method: 'PUT', body: { options: true, send_reset: true, send_approved: true, send_year: true } })).status, 200);
  assert.equal((await call('/api/email')).data.send_year, true);
  assert.equal(app.locals.yearTick(new Date('2027-01-01T17:00:00Z')), null, 'not on New Year’s Day');
  assert.equal(app.locals.yearTick(new Date('2027-01-05T14:00:00Z')), null, '7am there');
  assert.equal(app.locals.yearTick(new Date('2027-02-05T17:00:00Z')), null, 'February');
  const r = app.locals.yearTick(jan5);
  assert.deepEqual([r.year, r.to.sort()], [2026, ['boss@year.test', 'rosa@year.test']]);
  await new Promise((res) => setTimeout(res, 20));
  assert.match(sent.find((m) => m.to === 'rosa@year.test').subject, /su 2026 en viajes/);
  assert.match(sent.find((m) => m.to === 'boss@year.test').text, /shuttle\.test\/admin#reports/);
  assert.equal(app.locals.yearTick(new Date('2027-01-06T17:00:00Z')), null, 'once');
  // A quiet year (under 10 rides) isn't worth an email.
  assert.deepEqual(app.locals.yearTick(new Date('2026-01-05T17:00:00Z')), { year: 2025, skipped: 'quiet year' });
  await call('/api/email', { method: 'PUT', body: { options: true, send_reset: true, send_approved: true } });
  assert.equal((await call('/api/email')).data.send_year, false, 'turned off again');
});
