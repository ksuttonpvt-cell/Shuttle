process.removeAllListeners('warning');
// Porters as backup drivers, time off, shift swaps, staffing suggestions and problem reports.
const { seedTestSite } = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');

let server; let base; let db; let app;
const pushes = [];
before(async () => {
  db = seedTestSite(openDb(':memory:'));
  ensureAdmin(db, { email: 'admin@test.local', password: 'adminpass1', name: 'Mia Manager' });
  app = createApp(db, { noTimers: true,
    pushSender: async (sub, payload) => { pushes.push({ to: sub.endpoint, ...JSON.parse(payload) }); return { statusCode: 201 }; },
    mailer: { configured: true, config: () => ({}), send: async () => ({ ok: true }) } });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

function client() {
  let cookie = '';
  return async (path, { method, body } = {}) => {
    const res = await fetch(base + path, { method: method || (body ? 'POST' : 'GET'),
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), Cookie: cookie }, body: body ? JSON.stringify(body) : undefined });
    const sc = res.headers.getSetCookie().find((c) => c.startsWith('sid=')); if (sc) cookie = sc.split(';')[0];
    const type = res.headers.get('content-type') || '';
    return { status: res.status, data: type.includes('json') ? await res.json() : await res.text(), type };
  };
}
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Denver' });
const addDays = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const mondayOf = (day) => addDays(day, -((new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7));
const settle = () => new Promise((r) => setTimeout(r, 50));
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

let admin; const ids = {}; const c = {};
test('a porter: driver access, the driver page, not counted as a driver, listed as a backup', async () => {
  admin = client(); await admin('/api/login', { body: { email: 'admin@test.local', password: 'adminpass1' } });
  for (const [first, last, email, roles] of [['Dana', 'Driver', 'dana', ['driver']], ['Eli', 'Brooks', 'eli', ['driver']], ['Jay', 'Okafor', 'jay', ['porter']], ['Ava', 'Advisor', 'ava', ['advisor', 'porter']]]) {
    const r = await admin('/api/users', { body: { first_name: first, last_name: last, email: `${email}@test.local`, roles, password: 'pass12345678' } });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    ids[email] = r.data.user.id;
    c[email] = client(); await c[email]('/api/login', { body: { email: `${email}@test.local`, password: 'pass12345678' } });
    db.prepare("INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES (?, ?, 'k', 'a')").run(ids[email], `https://push.example/${email}`);
  }
  db.prepare("INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES (?, 'https://push.example/mia', 'k', 'a')").run(db.prepare("SELECT id FROM users WHERE email = 'admin@test.local'").get().id);
  const jay = (await c.jay('/api/me')).data.user;
  assert.deepEqual(jay.roles, ['porter']); assert.equal(jay.home, '/driver'); assert.ok(jay.can.includes('driver')); assert.ok(!jay.can.includes('porter'));
  const ava = (await c.ava('/api/me')).data.user;
  assert.deepEqual(ava.roles, ['advisor', 'porter']); assert.ok(ava.can.includes('driver'));
  // Porters and advisor-porters can start a shift.
  const v = (await admin('/api/vehicles', { body: { name: 'Shuttle 1', mileage: 1000 } })).data.vehicle;
  ids.van = v.id;
  assert.equal((await c.ava('/api/driver/shift', { body: { on_duty: true, vehicle_id: v.id } })).status, 200);
  await c.ava('/api/driver/shift', { body: { on_duty: false } });
  // Only Dana and Eli count as drivers for the plan.
  const used = db.prepare("SELECT COUNT(*) AS n FROM users WHERE active = 1 AND ((role = 'driver' AND COALESCE(team, '') <> 'porter') OR instr(',' || COALESCE(extra_roles, '') || ',', ',driver,') > 0)").get().n;
  assert.equal(used, 2);
  const week = (await admin('/api/schedule')).data;
  assert.deepEqual(week.drivers.map((d) => [d.name, d.porter]), [['Dana Driver', false], ['Eli Brooks', false], ['Ava Advisor', true], ['Jay Okafor', true]]);
  // Giving Jay the driver role too makes him a driver (no longer a porter).
  const both = await admin(`/api/users/${ids.jay}`, { method: 'PATCH', body: { roles: ['driver', 'porter'] } });
  assert.deepEqual(both.data.user.roles, ['driver']);
  await admin(`/api/users/${ids.jay}`, { method: 'PATCH', body: { roles: ['porter'] } });
});

test('call in a backup: porters asked, first "I can" gets it, the others are told', async () => {
  const desk = c.ava; // Ava is front desk (and a porter, so she isn't asked herself)
  pushes.length = 0;
  const call = await desk('/api/backup', { body: { note: 'Two vans out, line is long' } });
  assert.equal(call.status, 201, JSON.stringify(call.data));
  assert.deepEqual(call.data.call.asked.map((p) => p.name), ['Jay Okafor']);
  await settle();
  assert.ok(pushes.some((p) => p.to.endsWith('/jay') && /Can you drive the shuttle/.test(p.title)));
  assert.equal((await desk('/api/backup', { body: {} })).status, 409, 'one at a time');
  const mine = (await c.jay('/api/backup/mine')).data.call;
  assert.equal(mine.note, 'Two vans out, line is long');
  assert.equal((await c.dana('/api/backup/mine')).data.call, null, 'Dana wasn’t asked');
  await desk(`/api/backup/${mine.id}/cancel`, { body: {} });
  // Ask the off-shift drivers too.
  const all = await desk('/api/backup', { body: { also_drivers: true } });
  assert.deepEqual(all.data.call.asked.map((p) => p.name).sort(), ['Dana Driver', 'Eli Brooks', 'Jay Okafor']);
  const id = all.data.call.id;
  assert.deepEqual((await c.eli(`/api/backup/${id}/answer`, { body: { yes: false } })).data, { filled: false, you: false });
  pushes.length = 0;
  assert.deepEqual((await c.jay(`/api/backup/${id}/answer`, { body: { yes: true } })).data, { filled: true, you: true });
  const late = (await c.dana(`/api/backup/${id}/answer`, { body: { yes: true } })).data;
  assert.deepEqual([late.filled, late.you, late.by], [true, false, 'Jay']);
  await settle();
  assert.ok(pushes.some((p) => p.to.endsWith('/mia') && /Jay can drive/.test(p.title)));
  assert.ok(pushes.some((p) => p.to.endsWith('/dana') && /Backup driver found/.test(p.title)));
  const st = (await desk('/api/backup')).data;
  assert.equal(st.open, null); assert.equal(st.last.filled_by, 'Jay Okafor');
});

test('time off: asked, approved (shifts come off), the schedule won’t put them back', async () => {
  const w = mondayOf(addDays(today(), 7)); // next week
  await admin('/api/schedule', { method: 'PUT', body: { week: w, notify: false, shifts: [0, 1, 2, 3, 4].map((i) => ({ driver_id: ids.dana, day: addDays(w, i), start: '08:00', end: '16:00' })) } });
  assert.equal((await c.dana('/api/driver/time-off', { body: { from: addDays(today(), -3) } })).status, 400, 'not in the past');
  pushes.length = 0;
  const r = await c.dana('/api/driver/time-off', { body: { from: addDays(w, 1), to: addDays(w, 2), note: 'Dentist and recovery' } });
  assert.equal(r.status, 201);
  assert.equal((await c.dana('/api/driver/time-off', { body: { from: addDays(w, 2) } })).status, 400, 'overlaps');
  await settle();
  assert.ok(pushes.some((p) => p.to.endsWith('/mia') && /Dana asked for time off/.test(p.title) && /2 shifts planned/.test(p.body)));
  const reqs = (await admin('/api/schedule/requests')).data;
  assert.equal(reqs.time_off[0].shifts, 2);
  assert.equal((await c.dana(`/api/schedule/time-off/${r.data.time_off.id}`, { body: { approve: true } })).status, 403);
  const ok = await admin(`/api/schedule/time-off/${r.data.time_off.id}`, { body: { approve: true, answer: 'Feel better' } });
  assert.equal(ok.data.removed, 2);
  const wk = (await admin(`/api/schedule?week=${w}`)).data;
  assert.equal(wk.shifts.length, 3); assert.equal(wk.time_off[0].status, 'approved');
  const back = await admin('/api/schedule', { method: 'PUT', body: { week: w, shifts: [...wk.shifts, { driver_id: ids.dana, day: addDays(w, 1), start: '08:00', end: '16:00' }] } });
  assert.equal(back.status, 400); assert.match(back.data.error, /time off/);
  const mine = (await c.dana('/api/driver/requests')).data;
  assert.equal(mine.time_off[0].status, 'approved'); assert.equal(mine.time_off[0].answer, 'Feel better');
  // Another one, taken back before it's answered.
  const two = await c.dana('/api/driver/time-off', { body: { from: addDays(w, 4) } });
  assert.equal((await c.dana(`/api/driver/time-off/${two.data.time_off.id}`, { method: 'DELETE' })).status, 200);
});

test('shift swaps: offered to anyone free, taken, approved by a manager (or right away when approval is off)', async () => {
  const w = mondayOf(addDays(today(), 7));
  const day = addDays(w, 3); // Dana's Thursday
  assert.equal((await c.dana('/api/driver/swaps', { body: { day: addDays(w, 1) } })).status, 400, 'no shift that day (time off)');
  pushes.length = 0;
  const s = await c.dana('/api/driver/swaps', { body: { day, note: 'Kid’s recital' } });
  assert.equal(s.status, 201); assert.equal(s.data.swap.hours, '8am–4pm');
  await settle();
  assert.ok(pushes.some((p) => p.to.endsWith('/eli') && /Dana needs someone to take a shift/.test(p.title)));
  assert.ok(pushes.some((p) => p.to.endsWith('/jay')), 'porters are asked too');
  assert.equal((await c.eli('/api/driver/requests')).data.open_swaps[0].day, day);
  assert.equal((await c.dana(`/api/driver/swaps/${s.data.swap.id}/take`, { body: {} })).status, 400);
  const take = await c.eli(`/api/driver/swaps/${s.data.swap.id}/take`, { body: {} });
  assert.equal(take.data.swap.status, 'taken');
  assert.equal((await c.jay(`/api/driver/swaps/${s.data.swap.id}/take`, { body: {} })).status, 409, 'already taken');
  assert.equal((await admin('/api/schedule/requests')).data.swaps[0].taker_name, 'Eli Brooks');
  await admin(`/api/schedule/swaps/${s.data.swap.id}`, { body: { approve: true } });
  const wk = (await admin(`/api/schedule?week=${w}`)).data;
  assert.equal(wk.shifts.find((x) => x.day === day).driver_id, ids.eli);
  // Approval off: it moves right away.
  await admin('/api/schedule/settings', { method: 'PUT', body: { swaps_need_ok: false } });
  const s2 = await c.dana('/api/driver/swaps', { body: { day: addDays(w, 0), to_id: ids.jay } });
  assert.equal((await c.eli(`/api/driver/swaps/${s2.data.swap.id}/take`, { body: {} })).status, 403, 'offered to Jay');
  const t2 = await c.jay(`/api/driver/swaps/${s2.data.swap.id}/take`, { body: {} });
  assert.equal(t2.data.swap.status, 'approved');
  assert.equal((await admin(`/api/schedule?week=${w}`)).data.shifts.find((x) => x.day === w).driver_id, ids.jay);
});

test('staffing: from past rides, short hours are flagged', async () => {
  // Four past weeks: 6 rides every Tuesday 8–9am (needs 3 drivers at 2 rides per driver-hour).
  await admin('/api/schedule/settings', { method: 'PUT', body: { rides_per_hour: 2 } });
  const w = mondayOf(today());
  const ins = db.prepare("INSERT INTO rides (type, customer_name, address, scheduled_at, status, track_token) VALUES ('pickup', 'X', 'Y', ?, 'completed', ?)");
  let n = 0;
  for (let k = 1; k <= 4; k++) {
    const tue = addDays(w, 1 - 7 * k);
    for (let i = 0; i < 6; i++) ins.run(new Date(`${tue}T08:${String(5 + i * 5).padStart(2, '0')}:00-07:00`).toISOString(), `TK${k}${i}${n++}`);
  }
  await admin('/api/schedule', { method: 'PUT', body: { week: w, notify: false, shifts: [{ driver_id: ids.eli, day: addDays(w, 1), start: '07:00', end: '15:00' }] } });
  const st = (await admin(`/api/schedule/staffing?week=${w}`)).data;
  assert.equal(st.rides_per_hour, 2); assert.equal(st.weeks_of_data, 4); assert.equal(st.enough, true);
  const tue = st.days[1];
  assert.equal(tue.hours[8].need, 3); assert.equal(tue.hours[8].planned, 1);
  assert.equal(tue.short[0].text, '8am–9am: usually 3 drivers, 1 planned');
  assert.equal(st.days[2].short.length, 0, 'no rides on Wednesdays, nothing needed');
});

test('problem reports: photos, can’t be driven takes the van out, managers told, fixed puts it back', async () => {
  pushes.length = 0;
  assert.equal((await c.jay('/api/driver/incidents', { body: { kind: 'oops' } })).status, 400);
  assert.equal((await c.jay('/api/driver/incidents', { body: { kind: 'damage' } })).status, 400, 'a note or a photo');
  const r = await c.jay('/api/driver/incidents', { body: { kind: 'damage', vehicle_id: ids.van, note: 'Scraped the back bumper on a post', photos: [PNG, PNG], cant_drive: true, lat: 40.01, lng: -105.27 } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.incident.photos.length, 2);
  assert.equal(db.prepare('SELECT status FROM vehicles WHERE id = ?').get(ids.van).status, 'maintenance');
  await settle();
  assert.ok(pushes.some((p) => p.to.endsWith('/mia') && /Damage · Shuttle 1 from Jay/.test(p.title) && /can’t be driven/.test(p.body)));
  const list = (await admin('/api/incidents')).data.incidents;
  assert.equal(list[0].driver, 'Jay Okafor');
  const img = await admin(`/api/incidents/photos/${list[0].photos[0]}`);
  assert.equal(img.status, 200); assert.match(img.type, /image\/png/);
  assert.equal((await c.jay(`/api/incidents/photos/${list[0].photos[0]}`)).status, 403);
  assert.equal((await admin('/api/vehicles/care')).data.vehicles[0].open_problems, 1);
  // In the evening email.
  assert.match((await admin('/api/summary')).data.preview.text, /Damage · Shuttle 1 reported by Jay \(can’t be driven\)/);
  await admin(`/api/incidents/${list[0].id}/fixed`, { body: { note: 'Bumper replaced', back_in_service: true } });
  assert.equal(db.prepare('SELECT status FROM vehicles WHERE id = ?').get(ids.van).status, 'available');
  assert.equal((await admin('/api/incidents')).data.incidents.length, 0);
  assert.equal((await c.jay('/api/driver/incidents')).data.incidents[0].status, 'fixed');
});

test('every part can be switched off on its own: its pages answer 403, the rest keep working', async () => {
  const off = (v) => admin('/api/settings', { method: 'PATCH', body: { features_off: v } });
  assert.equal((await off('swaps,incidents')).status, 200);
  assert.equal((await c.dana('/api/driver/swaps', { body: { day: addDays(today(), 1) } })).status, 403);
  assert.equal((await c.dana('/api/driver/incidents')).status, 403);
  assert.equal((await admin('/api/incidents')).status, 403);
  const req = await c.dana('/api/driver/requests');
  assert.equal(req.status, 200); assert.equal(req.data.swaps_on, false); assert.equal(req.data.time_off_on, true);
  assert.deepEqual(req.data.open_swaps, []);
  assert.equal((await c.dana('/api/driver/schedule')).status, 200);
  const s = (await admin('/api/me')).data.settings;
  assert.equal(s.features.swaps, false); assert.equal(s.features.timeoff, true);
  const sw = s.feature_list.find((f) => f.key === 'swaps');
  assert.equal(sw.part_of, 'schedule'); assert.equal(sw.category, 'team');
  assert.ok(s.feature_categories.some((x) => x.key === 'fleet'));

  // Turning off the whole schedule turns off its parts too.
  assert.equal((await off('schedule')).status, 200);
  for (const p of ['/api/driver/schedule', '/api/driver/requests', '/api/schedule/staffing', '/api/driver/time-off']) {
    assert.equal((await (p.includes('driver') ? c.dana : admin)(p)).status, 403, p);
  }
  const s2 = (await admin('/api/me')).data.settings;
  assert.equal(s2.features.timeoff, false); assert.equal(s2.features.staffing, false);

  // No backup drivers: no backup calls, and nobody can be made a porter.
  assert.equal((await off('backup,care,checklist,ratings,summary')).status, 200);
  assert.equal((await admin('/api/backup')).status, 403);
  assert.equal((await admin('/api/vehicles/care')).status, 403);
  assert.equal((await c.dana('/api/driver/checklist')).status, 403);
  assert.equal((await admin('/api/reports/feedback')).status, 403);
  const p = await admin('/api/users', { body: { first_name: 'Pat', last_name: 'Porter', email: 'pat@test.local', roles: ['porter'], password: 'pass12345678' } });
  assert.equal(p.status, 400);
  assert.equal((await admin('/api/schedule')).status, 200); // schedule itself is back on

  assert.equal((await off('')).status, 200);
  assert.equal((await admin('/api/backup')).status, 200);
});

test('pricing: the new features cost nothing extra and say what they come with; problem reports are on every plan', () => {
  const pricing = require('../src/pricing');
  const { PLAN_PRESETS } = require('../src/businesses');
  const list = pricing.paidList();
  const sch = list.find((f) => f.key === 'schedule');
  assert.equal(sch.price, 0);
  assert.deepEqual(sch.includes.length, 4);
  assert.equal(list.find((f) => f.key === 'care').includes.length, 2);
  assert.ok(pricing.alwaysIncluded().length >= 4);
  assert.ok(PLAN_PRESETS.find((p) => p.key === 'free').features.includes('incidents'));
  assert.ok(!PLAN_PRESETS.find((p) => p.key === 'free').features.includes('schedule'));
  // Free extras don't count toward the multi-feature discount.
  const { FEATURES } = require('../src/businesses');
  const plan = pricing.planFromChoice({ features: ['schedule', 'care'] }, FEATURES.map(([k]) => k));
  for (const k of ['schedule', 'timeoff', 'swaps', 'staffing', 'care', 'checklist', 'incidents']) assert.equal(plan.features[k], true, k);
  assert.equal(plan.features.backup, false);
  assert.equal(pricing.quote({ features: ['schedule', 'care', 'ratings'] }).total, pricing.quote({ features: [] }).total);
});

test('breaks: on break means no ride offers and the desks see it; ending the shift ends the break', async () => {
  const off = (v) => admin('/api/settings', { method: 'PATCH', body: { features_off: v } });
  await off('');
  const vans = (await admin('/api/vehicles')).data.vehicles.filter((v) => v.status === 'available' && v.use !== 'loaner');
  await c.eli('/api/driver/shift', { body: { on_duty: false } });
  assert.equal((await c.eli('/api/driver/break', { body: { kind: 'lunch', minutes: 30 } })).status, 400); // not on shift
  const v = vans.find((x) => !x.driver_name) || vans[vans.length - 1];
  const on = await c.eli('/api/driver/shift', { body: { on_duty: true, vehicle_id: v.id } });
  assert.equal(on.status, 200, JSON.stringify(on.data));
  const r = await c.eli('/api/driver/break', { body: { kind: 'lunch', minutes: 30 } });
  assert.equal(r.status, 200);
  assert.equal(r.data.user.on_break.kind, 'lunch');
  assert.ok(Date.parse(r.data.user.on_break.back) > Date.now() + 25 * 60000);
  const list = (await admin('/api/drivers')).data.drivers;
  assert.equal(list.find((d) => d.id === ids.eli).on_break.kind, 'lunch');
  const board = (await c.ava('/api/desk/board')).data;
  assert.equal(board.drivers.find((d) => d.id === ids.eli).on_break.kind, 'lunch');
  assert.equal((await c.eli('/api/driver/break', { body: { kind: 'break', minutes: 999 } })).status, 400);
  // Back.
  const back = await c.eli('/api/driver/break/end', { body: {} });
  assert.equal(back.data.user.on_break, null);
  // Ending the shift ends a break too.
  await c.eli('/api/driver/break', { body: { kind: 'break', minutes: 15 } });
  await c.eli('/api/driver/shift', { body: { on_duty: false } });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM breaks WHERE driver_id = ? AND ended_at IS NULL').get(ids.eli).n, 0);
  assert.equal(db.prepare('SELECT break_kind FROM users WHERE id = ?').get(ids.eli).break_kind, null);
  // Switched off.
  await off('breaks');
  assert.equal((await c.eli('/api/driver/break', { body: { kind: 'break' } })).status, 403);
  await off('');
});

test('timesheets: hours on shift next to the plan, breaks taken out, CSV for payroll', async () => {
  const off = 12 - Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Denver', hour: '2-digit', hourCycle: 'h23' }).format(new Date(`${today()}T12:00:00Z`)));
  const at = (h, m = 0) => new Date(Date.parse(`${today()}T00:00:00Z`) + ((h + off) * 60 + m) * 60000).toISOString();
  const eli = ids.eli;
  db.prepare('DELETE FROM shifts WHERE driver_id = ?').run(eli);
  db.prepare('DELETE FROM breaks WHERE driver_id = ?').run(eli);
  db.prepare('INSERT INTO shifts (driver_id, started_at, ended_at) VALUES (?, ?, ?)').run(eli, at(8), at(16, 30));
  db.prepare('INSERT INTO breaks (driver_id, kind, started_at, ended_at) VALUES (?, ?, ?, ?)').run(eli, 'lunch', at(12), at(12, 30));
  db.prepare("INSERT OR REPLACE INTO driver_plan (driver_id, day, start, end, updated_at) VALUES (?, ?, '08:00', '16:00', ?)").run(eli, today(), new Date().toISOString());
  const t = (await admin(`/api/schedule/timesheet?week=${today()}`)).data;
  const me = t.drivers.find((d) => d.id === eli);
  const d = me.days.find((x) => x.day === today());
  assert.equal(d.worked_min, 510); assert.equal(d.break_min, 30); assert.equal(d.paid_min, 480); assert.equal(d.planned_min, 480);
  assert.equal(d.in, '08:00'); assert.equal(d.out, '16:30');
  const csv = await admin(`/api/schedule/timesheet?week=${today()}&csv=1`);
  assert.match(csv.type, /text\/csv/);
  assert.match(csv.data, /"Eli Brooks","[\d-]+","08:00–16:00","8\.00","08:00","16:30","8\.50","0\.50","8\.00"/);
  assert.equal((await c.eli('/api/schedule/timesheet')).status, 403); // managers only
  // The driver app's My hours: Eli sees only Eli's own week.
  const mine = (await c.eli(`/api/driver/hours?week=${today()}`)).data;
  const md = mine.days.find((x) => x.day === today());
  assert.deepEqual([md.paid_min, md.in, md.out, mine.totals.paid_min], [480, '08:00', '16:30', mine.totals.paid_min]);
  assert.ok(mine.totals.paid_min >= 480); assert.equal(mine.drivers, undefined, 'no one else\'s hours');
  assert.match(mine.prev, /^\d{4}-\d\d-\d\d$/);
  await admin('/api/settings', { method: 'PATCH', body: { features_off: 'schedule' } });
  assert.equal((await admin('/api/schedule/timesheet')).status, 403);
  assert.equal((await c.eli('/api/driver/hours')).status, 403, 'off with the schedule');
  await admin('/api/settings', { method: 'PATCH', body: { features_off: '' } });
});

test('fuel log: drivers add fill-ups, the van shows cost and miles per gallon, CSV, switch', async () => {
  const v = (await admin('/api/vehicles')).data.vehicles.find((x) => x.use !== 'loaner');
  db.prepare('DELETE FROM fuel_log').run();
  assert.equal((await c.dana('/api/driver/fuel', { body: { vehicle_id: v.id, kind: 'fuel' } })).status, 400);
  assert.equal((await c.dana('/api/driver/fuel', { body: { vehicle_id: v.id, kind: 'fuel', amount: 12, cost: 40, odometer: 20000 } })).status, 201);
  assert.equal((await c.dana('/api/driver/fuel', { body: { vehicle_id: v.id, kind: 'fuel', amount: 15, cost: 51.5, odometer: 20300 } })).status, 201);
  const care = (await admin('/api/vehicles/care')).data.vehicles.find((x) => x.id === v.id);
  assert.equal(care.fuel.cost, 91.5); assert.equal(care.fuel.per_unit, 20); assert.equal(care.fuel.unit, 'gal');
  assert.equal(care.miles, 20300); // the odometer updates the van's miles
  const list = (await admin('/api/vehicles/fuel')).data;
  assert.equal(list.entries.length, 2); assert.equal(list.total_cost, 91.5);
  const csv = await admin('/api/vehicles/fuel?csv=1');
  assert.match(csv.data, /"fuel","15","gal","51.5","20300"/);
  await admin('/api/settings', { method: 'PATCH', body: { features_off: 'care' } }); // fuel is part of van care
  assert.equal((await c.dana('/api/driver/fuel', { body: { vehicle_id: v.id, amount: 1 } })).status, 403);
  await admin('/api/settings', { method: 'PATCH', body: { features_off: '' } });
});

test('cost per ride: rates are managers-only, miles x rate + hours x pay + fuel, by week', async () => {
  assert.equal((await c.dana('/api/reports/costs')).status, 403);
  const none = (await admin('/api/reports/costs')).data;
  assert.equal(none.set, false);
  assert.equal((await admin('/api/reports/costs/rates', { method: 'PUT', body: { per_mile: 99 } })).status, 400);
  const r = await admin('/api/reports/costs/rates', { method: 'PUT', body: { per_mile: 0.5, hourly: 20 } });
  assert.deepEqual(r.data.rates, { per_mile: 0.5, hourly: 20 });
  assert.equal((await admin('/api/me')).data.settings.cost_hourly, undefined); // not sent with the settings everyone gets
  db.prepare('DELETE FROM shifts').run(); db.prepare('DELETE FROM breaks').run(); db.prepare('DELETE FROM fuel_log').run();
  const t0 = new Date(Date.now() - 3 * 3600000).toISOString(); const t1 = new Date(Date.now() - 3600000).toISOString();
  db.prepare('INSERT INTO shifts (driver_id, started_at, ended_at, miles) VALUES (?, ?, ?, ?)').run(ids.dana, t0, t1, 40);
  const v = db.prepare('SELECT id FROM vehicles LIMIT 1').get();
  db.prepare("INSERT INTO fuel_log (vehicle_id, at, kind, cost) VALUES (?, ?, 'fuel', 30)").run(v.id, t1);
  const c2 = (await admin('/api/reports/costs')).data;
  assert.equal(c2.by, 'week');
  assert.equal(c2.totals.van, 20); assert.equal(c2.totals.pay, 40); assert.equal(c2.totals.fuel, 30); assert.equal(c2.totals.total, 90);
  if (c2.totals.rides) assert.equal(c2.totals.per_ride, Math.round((90 / c2.totals.rides) * 100) / 100);
  const long = (await admin('/api/reports/costs?from=2026-01-01&to=2026-12-31')).data;
  assert.equal(long.by, 'month');
  await admin('/api/settings', { method: 'PATCH', body: { features_off: 'costs' } });
  assert.equal((await admin('/api/reports/costs')).status, 403);
  await admin('/api/settings', { method: 'PATCH', body: { features_off: '' } });
});
