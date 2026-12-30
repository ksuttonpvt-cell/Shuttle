// Driver achievements: their own numbers and badges; off until switched on; new badges show once.
process.removeAllListeners('warning');
const { seedTestSite } = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');
const { statsOf, nextGoals } = require('../src/areas/driver/achievements');

let server; let base; let db;
before(async () => {
  db = seedTestSite(openDb(':memory:'));
  ensureAdmin(db, { email: 'admin@ach.test', password: 'adminpass1', name: 'Admin' });
  const app = createApp(db, { noTimers: true });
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

test('the numbers: pick ups, drop offs, people, early and late, best day and days in a row', () => {
  const at = (d, h) => new Date(`${d}T${String(h + 7).padStart(2, '0')}:30:00Z`).toISOString(); // Denver is UTC-7 in winter
  const rides = [
    { type: 'pickup', passengers: 2, lang: 'es', completed_at: at('2026-01-05', 6) },
    { type: 'dropoff', passengers: 1, completed_at: at('2026-01-06', 12) },
    { type: 'pickup', passengers: 3, completed_at: at('2026-01-07', 16) },
    { type: 'dropoff', passengers: null, completed_at: at('2026-01-09', 9) },
  ];
  const s = statsOf(rides, 42.6, 'America/Denver');
  assert.deepEqual(s, { rides: 4, pickups: 2, dropoffs: 2, people: 7, miles: 43, days: 4, best_day: 1, best_streak: 3, early: 1, late: 0, spanish: 1 });
  assert.deepEqual(nextGoals(s), [{ what: 'rides', have: 4, goal: 10 }, { what: 'people', have: 7, goal: 100 }, { what: 'miles', have: 43, goal: 100 }]);
});

test('off to start; then a driver sees only their own, and a new badge is new once', async () => {
  const a = client(); await a('/api/login', { body: { email: 'admin@ach.test', password: 'adminpass1' } });
  await a('/api/users', { body: { name: 'Dee Driver', email: 'dee@ach.test', role: 'driver', password: 'driverpass1' } });
  await a('/api/users', { body: { name: 'Al Other', email: 'al@ach.test', role: 'driver', password: 'driverpass1' } });
  const d = client(); const me = (await d('/api/login', { body: { email: 'dee@ach.test', password: 'driverpass1' } })).data.user;
  assert.equal((await d('/api/driver/achievements')).status, 403, 'off');
  await a('/api/settings', { method: 'PATCH', body: { features_on: 'achievements' } });
  const add = (n, who) => { const st = db.prepare("INSERT INTO rides (type, customer_name, address, scheduled_at, status, completed_at, driver_id, track_token) VALUES ('pickup', 'X', '1 Main', ?, 'completed', ?, ?, ?)"); const noon = new Date(Date.now() - 86400000); noon.setUTCHours(19, 0, 0, 0); /* midday in Denver, so no early or late badges */ for (let i = 0; i < n; i++) st.run(noon.toISOString(), noon.toISOString(), who, `A${Math.random().toString(36).slice(2, 12)}`); };
  add(12, me.id);
  const al = client(); const other = (await al('/api/login', { body: { email: 'al@ach.test', password: 'driverpass1' } })).data.user; add(3, other.id);
  const r = await d('/api/driver/achievements'); assert.equal(r.status, 200);
  assert.equal(r.data.stats.rides, 12, 'only theirs');
  const got = r.data.badges.filter((b) => b.earned).map((b) => b.key); assert.deepEqual(got, ['first', 'rides10']);
  assert.ok(r.data.badges.find((b) => b.key === 'rides10').new);
  assert.ok(!(await d('/api/driver/achievements')).data.badges.some((b) => b.new), 'new only once');
  assert.equal((await al('/api/driver/achievements')).data.stats.rides, 3);
  assert.equal((await client()('/api/driver/achievements')).status, 401);
  // Desk staff aren't drivers.
  await a('/api/users', { body: { name: 'Fay Desk', email: 'fay@ach.test', role: 'advisor', password: 'deskpass11' } });
  const f = client(); await f('/api/login', { body: { email: 'fay@ach.test', password: 'deskpass11' } });
  assert.equal((await f('/api/driver/achievements')).status, 403);
});
