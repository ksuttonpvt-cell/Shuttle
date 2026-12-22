// More easter eggs: off until switched on; the weather at the place; a party at ride milestones.
process.removeAllListeners('warning');
const { seedTestSite } = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');

let server; let base; let db; let app; let weatherCalls = 0; let weather = { current: { temperature_2m: 28.4, weather_code: 73, is_day: 1 } };
before(async () => {
  db = seedTestSite(openDb(':memory:'));
  ensureAdmin(db, { email: 'admin@fun.test', password: 'adminpass1', name: 'Admin' });
  app = createApp(db, { noTimers: true, weatherFetch: async (lat, lng) => { weatherCalls++; assert.ok(Number.isFinite(lat) && Number.isFinite(lng)); if (weather instanceof Error) throw weather; return weather; } });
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

test('easter eggs: off to start, only known ones saved, weather from the place (looked up at most every 30 minutes)', async () => {
  const a = client(); await a('/api/login', { body: { email: 'admin@fun.test', password: 'adminpass1' } });
  assert.equal((await a('/api/me')).data.settings.fun_extras, '');
  assert.deepEqual((await a('/api/fun/weather')).data, { weather: null }, 'off: nothing looked up');
  assert.equal(weatherCalls, 0);
  await a('/api/settings', { method: 'PATCH', body: { fun_extras: 'weather,bogus,seasons,weather,<b>' } });
  assert.equal((await a('/api/me')).data.settings.fun_extras, 'weather,seasons');
  assert.deepEqual((await a('/api/fun/weather')).data.weather, { kind: 'snow', temp_f: 28 });
  await a('/api/fun/weather'); assert.equal(weatherCalls, 1, 'cached');
  assert.equal((await client()('/api/fun/weather')).status, 401);
});

test('weather kinds, and a failed lookup is just no weather', async () => {
  const a = client(); await a('/api/login', { body: { email: 'admin@fun.test', password: 'adminpass1' } });
  const kinds = [[61, 50, 'rain'], [81, 60, 'rain'], [95, 70, 'storm'], [0, 101, 'hot'], [1, 5, 'cold'], [2, 70, null], [85, 30, 'snow']];
  for (const [code, temp, kind] of kinds) {
    weather = { current: { temperature_2m: temp, weather_code: code } };
    // A new place each time skips the cache.
    db.prepare("UPDATE settings SET value = ? WHERE key = 'dealer_lat'").run(String(40 + code / 1000));
    assert.equal((await a('/api/fun/weather')).data.weather.kind, kind, `code ${code} at ${temp}°F`);
  }
  weather = new Error('no network'); db.prepare("UPDATE settings SET value = '41.5' WHERE key = 'dealer_lat'").run();
  assert.deepEqual((await a('/api/fun/weather')).data.weather, { kind: null, temp_f: null });
});

test('ride milestones: one party when the 100th ride finishes, and none for old news', async () => {
  const add = (n) => { const st = db.prepare("INSERT INTO rides (type, customer_name, address, scheduled_at, status, track_token) VALUES ('pickup', 'X', '1 Main', ?, 'completed', ?)"); for (let i = 0; i < n; i++) st.run(new Date().toISOString(), `M${Math.random().toString(36).slice(2, 12)}`); };
  const a = client(); await a('/api/login', { body: { email: 'admin@fun.test', password: 'adminpass1' } });
  add(99);
  assert.equal(app.locals.checkMilestone(), null, 'off');
  await a('/api/settings', { method: 'PATCH', body: { fun_extras: 'surprises' } });
  assert.equal(app.locals.checkMilestone(), null, 'not yet');
  add(1);
  assert.equal(app.locals.checkMilestone(), 100);
  assert.equal(app.locals.checkMilestone(), null, 'once');
  add(410); // way past 250 and 500 at once (switched on late, or a big import): no party
  assert.equal(app.locals.checkMilestone(), null);
  assert.equal(db.prepare("SELECT value FROM settings WHERE key = 'milestone_last'").get().value, '500');
});

test('morning snow warning: off to start; once a day, early, only when snow or ice is forecast', async () => {
  const forecast = { daily: { weather_code: [73], snowfall_sum: [3.24], temperature_2m_min: [21.6] } };
  const app2 = createApp(db, { noTimers: true, forecastFetch: async () => forecast });
  const morning = new Date('2027-01-12T14:00:00Z'); // 7 AM in Denver
  db.prepare("INSERT INTO settings (key, value) VALUES ('snow_warn', '0') ON CONFLICT(key) DO UPDATE SET value = '0'").run();
  assert.equal(await app2.locals.snowTick(morning), null, 'off');
  db.prepare("UPDATE settings SET value = '1' WHERE key = 'snow_warn'").run();
  assert.equal(await app2.locals.snowTick(new Date('2027-01-12T10:00:00Z')), null, '3 AM is too early');
  assert.deepEqual(await app2.locals.snowTick(morning), { kind: 'snow', inches: 3.2, low_f: 22 });
  assert.equal(await app2.locals.snowTick(new Date('2027-01-12T15:00:00Z')), null, 'once a day');
  const set = (k) => db.prepare('SELECT value FROM settings WHERE key = ?').get(k).value;
  assert.equal(JSON.parse(set('forecast_today')).day, '2027-01-12');
  forecast.daily = { weather_code: [66], snowfall_sum: [0], temperature_2m_min: [30] };
  assert.equal((await app2.locals.snowTick(new Date('2027-01-13T14:00:00Z'))).kind, 'ice');
  forecast.daily = { weather_code: [3], snowfall_sum: [0.1], temperature_2m_min: [40] };
  assert.equal(await app2.locals.snowTick(new Date('2027-01-14T14:00:00Z')), null, 'no snow: nothing sent');
  assert.equal(set('forecast_today'), '');
});

test('team goal: off when empty; counts this week’s finished rides; one party when reached', async () => {
  const fires = [];
  const app3 = createApp(db, { noTimers: true });
  const set = (k, v) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);
  set('team_goal', ''); assert.equal(app3.locals.teamGoalState(), null);
  set('team_goal', '1000000'); assert.equal(app3.locals.teamGoalState(), null, 'too big: off');
  const before = db.prepare("SELECT COUNT(*) AS n FROM rides WHERE status = 'completed' AND completed_at >= ?").get(new Date(Date.now() - 6 * 86400000).toISOString()).n;
  const st0 = (set('team_goal', '1'), app3.locals.teamGoalState());
  set('team_goal', String(st0.done + 2)); set('team_goal_hit', '');
  let s = app3.locals.teamGoalState(); assert.equal(s.hit, false); assert.ok(s.days_left >= 1 && s.days_left <= 7); assert.match(s.week_start, /^\d{4}-\d\d-\d\d$/);
  assert.equal(new Date(`${s.week_start}T12:00:00Z`).getUTCDay(), 1, 'weeks start Monday');
  assert.equal(app3.locals.checkTeamGoal(), null);
  const ins = db.prepare("INSERT INTO rides (type, customer_name, address, scheduled_at, status, completed_at, track_token) VALUES ('pickup', 'G', '1 Main', ?, 'completed', ?, ?)");
  ins.run(new Date().toISOString(), new Date().toISOString(), `TG${Math.random()}`); ins.run(new Date().toISOString(), new Date().toISOString(), `TG${Math.random()}`);
  s = app3.locals.teamGoalState(); assert.equal(s.hit, true);
  assert.equal(app3.locals.checkTeamGoal(), s.goal, 'party');
  assert.equal(app3.locals.checkTeamGoal(), null, 'once a week');
  assert.ok(before >= 0); void fires;
});
