process.removeAllListeners('warning');
// The manager side: customer ratings from the tracking link (low scores alert managers), the
// weekly driver schedule (drivers see theirs, the desk sees today), vehicle care (miles, service
// due, the pre-shift checklist) and the daily email summary.
const { seedTestSite } = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');

let server; let base; let db; let app;
const pushes = []; const mails = [];
before(async () => {
  db = seedTestSite(openDb(':memory:'));
  ensureAdmin(db, { email: 'admin@test.local', password: 'adminpass1', name: 'Mia Manager' });
  app = createApp(db, { noTimers: true,
    pushSender: async (sub, payload) => { pushes.push(JSON.parse(payload)); return { statusCode: 201 }; },
    mailer: { configured: true, config: () => ({}), send: async (m) => { mails.push(m); return { ok: true }; } } });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

function client() {
  let cookie = '';
  return async (path, { method, body, redirect } = {}) => {
    const res = await fetch(base + path, { method: method || (body ? 'POST' : 'GET'), redirect: redirect || 'follow',
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), Cookie: cookie }, body: body ? JSON.stringify(body) : undefined });
    const sc = res.headers.getSetCookie().find((c) => c.startsWith('sid=')); if (sc) cookie = sc.split(';')[0];
    const type = res.headers.get('content-type') || '';
    return { status: res.status, location: res.headers.get('location'), data: type.includes('json') ? await res.json() : await res.text() };
  };
}
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Denver' });
const addDays = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const mondayOf = (day) => addDays(day, -((new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7));

let admin; let driver; let driverId; let vanId; let adminId;
test('set up: a manager, a driver and a van', async () => {
  admin = client(); await admin('/api/login', { body: { email: 'admin@test.local', password: 'adminpass1' } });
  await admin('/api/users', { body: { first_name: 'Dana', last_name: 'Driver', email: 'dana@test.local', roles: ['driver'], password: 'drvpass1234' } });
  driverId = db.prepare("SELECT id FROM users WHERE email = 'dana@test.local'").get().id;
  adminId = db.prepare("SELECT id FROM users WHERE email = 'admin@test.local'").get().id;
  db.prepare("INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES (?, 'https://push.example/mia', 'k', 'a')").run(adminId);
  db.prepare("INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES (?, 'https://push.example/dana', 'k', 'a')").run(driverId);
  const v = await admin('/api/vehicles', { body: { name: 'Shuttle 7', make_model: 'Ford Transit', mileage: 4400 } });
  assert.equal(v.status, 201); vanId = v.data.vehicle.id;
  driver = client(); await driver('/api/login', { body: { email: 'dana@test.local', password: 'drvpass1234' } });
});

test('feedback: rate a finished ride once from the tracking link; low scores alert managers', async () => {
  const r = await admin('/api/rides', { body: { type: 'pickup', customer_name: 'Riley Rider', customer_phone: '(303) 555-0142', address: '1500 Pearl St, Boulder', lat: 40.019, lng: -105.274, scheduled_at: new Date().toISOString() } });
  const ride = r.data.ride; const token = ride.track_token;
  const pub = client();
  let t = await pub(`/api/public/track/${token}`);
  assert.equal(t.data.can_rate, false, 'not finished yet');
  assert.equal((await pub(`/api/public/track/${token}/rate`, { body: { stars: 5 } })).status, 409);
  db.prepare("UPDATE rides SET status = 'completed', completed_at = ?, driver_id = ? WHERE id = ?").run(new Date().toISOString(), driverId, ride.id);
  t = await pub(`/api/public/track/${token}`);
  assert.equal(t.data.can_rate, true);
  assert.equal((await pub(`/api/public/track/${token}/rate`, { body: { stars: 9 } })).status, 400);
  pushes.length = 0;
  const ok = await pub(`/api/public/track/${token}/rate`, { body: { stars: 2, comment: 'Waited a long time' } });
  assert.equal(ok.status, 201);
  assert.equal((await pub(`/api/public/track/${token}/rate`, { body: { stars: 5 } })).status, 409, 'only once');
  t = await pub(`/api/public/track/${token}`);
  assert.deepEqual([t.data.can_rate, t.data.rating.stars], [false, 2]);
  await new Promise((res) => setTimeout(res, 50));
  assert.ok(pushes.some((p) => /★★☆☆☆ from Riley \(driver Dana\)/.test(p.title) && /Waited/.test(p.body)), JSON.stringify(pushes));
  const fb = (await admin('/api/reports/feedback')).data;
  assert.deepEqual([fb.count, fb.avg, fb.stars[1]], [1, 2, 1]);
  assert.equal(fb.drivers[0].name, 'Dana Driver'); assert.equal(fb.drivers[0].low, 1);
  assert.equal(fb.recent[0].comment, 'Waited a long time');
  assert.equal((await driver('/api/reports/feedback')).status, 403);
  await admin('/api/reports/feedback/settings', { method: 'PUT', body: { alert_at: 1 } });
  assert.equal((await admin('/api/reports/feedback')).data.alert_at, 1);
});

test('schedule: plan a week, drivers see theirs (and get told), copy it, the desk sees today', async () => {
  const w = mondayOf(today());
  assert.equal((await admin('/api/schedule', { method: 'PUT', body: { week: w, shifts: [{ driver_id: driverId, day: addDays(w, 9), start: '08:00', end: '16:00' }] } })).status, 400, 'outside the week');
  assert.equal((await admin('/api/schedule', { method: 'PUT', body: { week: w, shifts: [{ driver_id: adminId + 999, day: w, start: '08:00', end: '16:00' }] } })).status, 400);
  pushes.length = 0;
  const days = [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(w, i));
  const put = await admin('/api/schedule', { method: 'PUT', body: { week: w, shifts: [
    ...days.slice(0, 5).map((day) => ({ driver_id: driverId, day, start: '07:30', end: '16:00', vehicle_id: vanId })),
    { driver_id: driverId, day: days[5], start: '22:00', end: '02:00', note: 'Late event' },
  ] } });
  assert.equal(put.status, 200, JSON.stringify(put.data));
  assert.equal(put.data.shifts.length, 6);
  assert.equal(put.data.drivers.find((d) => d.id === driverId).hours, 5 * 8.5 + 4, 'past midnight counts');
  assert.equal(put.data.notified, 1);
  await new Promise((res) => setTimeout(res, 50));
  assert.ok(pushes.some((p) => /Your shifts changed/.test(p.title)));
  const mine = (await driver('/api/driver/schedule')).data;
  assert.ok(mine.shifts.every((s) => s.day >= today()), 'only shifts from today on');
  if (days.slice(0, 6).some((d) => d >= today())) assert.ok(mine.shifts.length >= 1); // on a Sunday this week's shifts are all past
  assert.equal((await driver('/api/schedule')).status, 403);
  // Copy onto next week.
  const copy = await admin('/api/schedule/copy', { body: { from: w, to: addDays(w, 7) } });
  assert.equal(copy.data.copied, 6); assert.equal(copy.data.week, addDays(w, 7));
  assert.equal((await admin('/api/schedule/copy', { body: { from: w, to: addDays(w, 7) } })).data.copied, 0, 'already there');
  // The desk: today's plan.
  const t = (await admin('/api/schedule/today')).data;
  assert.equal(t.day, today());
  if (t.shifts.length) assert.equal(t.shifts[0].name, 'Dana Driver');
  // Today (whatever weekday it is): a shift that started an hour ago and nobody showed: late.
  const hm = (d) => new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Denver', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
  const startHM = hm(new Date(Date.now() - 3600000)); const endHM = hm(new Date(Date.now() + 3600000));
  if (startHM < endHM) { // not around midnight
    db.prepare('DELETE FROM driver_plan WHERE day = ?').run(today());
    db.prepare("INSERT INTO driver_plan (driver_id, day, start, end, updated_at) VALUES (?, ?, ?, ?, 'x')").run(driverId, today(), startHM, endHM);
    const late = (await admin('/api/schedule/today')).data.shifts[0];
    assert.equal(late.state, 'late');
  }
});

test('vehicle care: GPS miles add up, service due tells managers once, serviced resets', async () => {
  let c = (await admin('/api/vehicles/care')).data.vehicles.find((v) => v.id === vanId);
  assert.deepEqual([c.miles, c.service_every, c.next_due, c.state], [4400, 5000, 5000, 'ok']);
  // 650 miles of shifts since the odometer was typed: due soon (under 500 left)… then past due.
  db.prepare("INSERT INTO shifts (driver_id, vehicle_id, vehicle_name, started_at, ended_at, miles) VALUES (?, ?, 'Shuttle 7', ?, ?, 250)").run(driverId, vanId, new Date().toISOString(), new Date().toISOString());
  c = (await admin('/api/vehicles/care')).data.vehicles.find((v) => v.id === vanId);
  assert.deepEqual([c.miles, c.state, c.miles_left], [4650, 'soon', 350]);
  // The Fleet list shows the same miles as Service & checks.
  assert.equal((await admin('/api/vehicles')).data.vehicles.find((v) => v.id === vanId).miles_now, 4650);
  db.prepare("INSERT INTO shifts (driver_id, vehicle_id, vehicle_name, started_at, ended_at, miles) VALUES (?, ?, 'Shuttle 7', ?, ?, 400)").run(driverId, vanId, new Date().toISOString(), new Date().toISOString());
  pushes.length = 0;
  assert.deepEqual(app.locals.checkCare(), [vanId]);
  assert.deepEqual(app.locals.checkCare(), [], 'only once');
  await new Promise((res) => setTimeout(res, 50));
  assert.ok(pushes.some((p) => /Shuttle 7 is due for service/.test(p.title)));
  const s = await admin(`/api/vehicles/${vanId}/serviced`, { body: {} });
  assert.deepEqual([s.data.vehicle.miles, s.data.vehicle.next_due, s.data.vehicle.state], [5050, 10050, 'ok']);
  const e = await admin(`/api/vehicles/${vanId}/care`, { method: 'PATCH', body: { service_every: 3000 } });
  assert.equal(e.data.vehicle.next_due, 8050);
  assert.equal((await admin(`/api/vehicles/${vanId}/care`, { method: 'PATCH', body: { service_every: 10 } })).status, 400);
  // A new odometer reading replaces the GPS count.
  await admin(`/api/vehicles/${vanId}`, { method: 'PATCH', body: { mileage: 6000 } });
  c = (await admin('/api/vehicles/care')).data.vehicles.find((v) => v.id === vanId);
  assert.equal(c.miles, 6000);
});

test('vehicle care: electric vans get tire rotations (every 7,500 mi), not oil changes', async () => {
  const ev = (await admin('/api/vehicles', { body: { name: 'Shuttle EV', fuel: 'electric', seats: 4, mileage: 6920 } })).data.vehicle;
  let c = (await admin('/api/vehicles/care')).data.vehicles.find((v) => v.id === ev.id);
  assert.deepEqual([c.electric, c.service, c.service_every, c.next_due], [true, 'tires', 7500, 7500]);
  pushes.length = 0;
  db.prepare("INSERT INTO shifts (driver_id, vehicle_id, vehicle_name, started_at, ended_at, miles) VALUES (?, ?, 'Shuttle EV', ?, ?, 600)").run(driverId, ev.id, new Date().toISOString(), new Date().toISOString());
  assert.ok(app.locals.checkCare().includes(ev.id));
  await new Promise((res) => setTimeout(res, 50));
  assert.ok(pushes.some((p) => /Shuttle EV is due for a tire rotation/.test(p.title)));
  // A manager's own interval still wins.
  c = (await admin(`/api/vehicles/${ev.id}/care`, { method: 'PATCH', body: { service_every: 10000 } })).data.vehicle;
  assert.equal(c.service_every, 10000);
  await admin(`/api/vehicles/${ev.id}`, { method: 'DELETE' });
});

test('pre-shift checklist: drivers tick it, problems tell managers, odometer updates the van', async () => {
  let l = (await driver(`/api/driver/checklist?vehicle_id=${vanId}`)).data;
  assert.equal(l.on, true); assert.equal(l.items.length, 5); assert.equal(l.done_today, false);
  await admin('/api/checklist', { method: 'PUT', body: { items: ['Tires', 'Lights', 'Clean inside', 'Tires'] } });
  l = (await driver(`/api/driver/checklist?vehicle_id=${vanId}`)).data;
  assert.deepEqual(l.items, ['Tires', 'Lights', 'Clean inside']);
  pushes.length = 0;
  const r = await driver('/api/driver/checklist', { body: { vehicle_id: vanId, items: [{ item: 'Tires', ok: true }, { item: 'Lights', ok: false }, { item: 'Clean inside', ok: true }], note: 'Left blinker out', odometer: 6120 } });
  assert.equal(r.status, 201); assert.equal(r.data.problems, 1);
  await new Promise((res) => setTimeout(res, 50));
  assert.ok(pushes.some((p) => /Shuttle 7: 1 problem from Dana/.test(p.title) && /Lights · Left blinker out/.test(p.body)), JSON.stringify(pushes));
  assert.equal((await driver(`/api/driver/checklist?vehicle_id=${vanId}`)).data.done_today, true);
  const care = (await admin('/api/vehicles/care')).data;
  assert.equal(care.vehicles.find((v) => v.id === vanId).miles, 6120);
  assert.equal(care.checks[0].problems, 1);
  assert.deepEqual(care.vehicles.find((v) => v.id === vanId).last_check.items, ['Lights']);
  await admin('/api/checklist', { method: 'PUT', body: { on: false } });
  assert.equal((await driver(`/api/driver/checklist?vehicle_id=${vanId}`)).data.on, false);
});

test('daily summary: preview, settings, test email, and the timer sends once a day', async () => {
  const s = (await admin('/api/summary')).data;
  assert.equal(s.mode, 'off'); assert.deepEqual(s.sends_to, ['admin@test.local']);
  assert.match(s.preview.text, /RIDES: 1 done of 1/);
  assert.match(s.preview.text, /Ratings: 2 ★ average from 1 customer/);
  assert.match(s.preview.text, /NEEDS A LOOK/);
  assert.match(s.preview.text, /Shuttle 7 checklist \(Dana\): Lights · Left blinker out/);
  assert.match(s.preview.text, /Dana Driver: 1 ride/);
  assert.equal((await admin('/api/summary', { method: 'PUT', body: { mode: 'noon' } })).status, 400);
  assert.equal((await admin('/api/summary', { method: 'PUT', body: { to: 'not an email' } })).status, 400);
  await admin('/api/summary', { method: 'PUT', body: { mode: 'evening', to: 'gm@example.com, svc@example.com' } });
  mails.length = 0;
  const t = await admin('/api/summary/test', { body: {} });
  assert.equal(t.status, 200); assert.equal(mails[0].to, 'admin@test.local'); assert.match(mails[0].subject, /^\[Test\]/);
  // The timer: before 7pm nothing; at 7pm it sends to both, once.
  mails.length = 0;
  db.prepare("DELETE FROM settings WHERE key = 'summary_sent_day'").run();
  const at = (hh) => { const d = today(); const off = new Date(`${d}T12:00:00Z`).toLocaleString('en-US', { timeZone: 'America/Denver', timeZoneName: 'shortOffset' }).match(/GMT([+-]\d+)/)[1]; return new Date(`${d}T${hh}:00:00${off.startsWith('-') ? '-' : '+'}${String(Math.abs(Number(off))).padStart(2, '0')}:00`); };
  assert.equal(app.locals.summaryTick(at('18')), null);
  const sent = app.locals.summaryTick(at('19'));
  assert.deepEqual(sent.to, ['gm@example.com', 'svc@example.com']);
  await new Promise((res) => setTimeout(res, 20));
  assert.equal(mails.length, 2);
  assert.equal(app.locals.summaryTick(at('20')), null, 'once a day');
  // Morning: covers yesterday.
  await admin('/api/summary', { method: 'PUT', body: { mode: 'morning' } });
  db.prepare("DELETE FROM settings WHERE key = 'summary_sent_day'").run();
  const m = app.locals.summaryTick(at('08'));
  assert.equal(m.day, addDays(today(), -1));
});

test('Google reviews: 5-star customers are offered the review page, once the manager adds it', async () => {
  const mk = async (name) => { const r = await admin('/api/rides', { body: { type: 'pickup', customer_name: name, customer_phone: '(303) 555-0143', address: '1500 Pearl St, Boulder', lat: 40.019, lng: -105.274, scheduled_at: new Date().toISOString() } });
    db.prepare("UPDATE rides SET status = 'completed', completed_at = ?, driver_id = ? WHERE id = ?").run(new Date().toISOString(), driverId, r.data.ride.id); return r.data.ride.track_token; };
  const pub = client();
  const happy = await mk('Hana Happy'); const meh = await mk('Moe Meh');
  await pub(`/api/public/track/${happy}/rate`, { body: { stars: 5 } }); await pub(`/api/public/track/${meh}/rate`, { body: { stars: 4 } });
  assert.equal((await pub(`/api/public/track/${happy}`)).data.review, false, 'no link set: not asked');
  assert.equal((await pub(`/api/public/track/${happy}/review`)).status, 404);
  assert.equal((await admin('/api/reports/feedback/settings', { method: 'PUT', body: { review_url: 'javascript:alert(1)' } })).status, 400);
  assert.equal((await admin('/api/reports/feedback/settings', { method: 'PUT', body: { review_url: 'https://g.page/r/pine-valley/review' } })).data.review_url, 'https://g.page/r/pine-valley/review');
  assert.equal((await pub(`/api/public/track/${happy}`)).data.review, true);
  assert.equal((await pub(`/api/public/track/${meh}`)).data.review, false, 'only 5 stars');
  const go = await pub(`/api/public/track/${happy}/review`, { redirect: 'manual' });
  assert.equal(go.status, 302); assert.equal(go.location, 'https://g.page/r/pine-valley/review');
  await pub(`/api/public/track/${happy}/review`, { redirect: 'manual' });
  assert.equal((await pub(`/api/public/track/${meh}/review`, { redirect: 'manual' })).status, 404);
  assert.equal((await admin('/api/reports/feedback')).data.review_taps, 1, 'counted once per ride');
  for (const badUrl of [{ a: 1 }, 42, 'https://', 'https://localhost/x', 'https://g.page/"><b>', 'https://user:pw@g.page/x', 'https://g.page\\evil.test'])
    assert.equal((await admin('/api/reports/feedback/settings', { method: 'PUT', body: { review_url: badUrl } })).status, 400, JSON.stringify(badUrl));
  assert.equal((await admin('/api/reports/feedback/settings', { method: 'PUT', body: { review_url: ' HTTPS://G.PAGE/r/Up ' } })).data.review_url, 'https://g.page/r/Up');
  await admin('/api/reports/feedback/settings', { method: 'PUT', body: { review_url: '' } });
  assert.equal((await pub(`/api/public/track/${happy}`)).data.review, false, 'cleared: not asked any more');
});
