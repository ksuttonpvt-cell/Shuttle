// Messages to all drivers, a note for the next driver of a van, and the break reminder.
process.removeAllListeners('warning');
const { seedTestSite } = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');

let server; let base; let db; let app;
before(async () => {
  db = seedTestSite(openDb(':memory:'));
  ensureAdmin(db, { email: 'admin@notes.test', password: 'adminpass1', name: 'Mia Boss' });
  app = createApp(db, { noTimers: true });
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

test('message all drivers: sent to each driver, Got it shows who read it', async () => {
  const a = client(); await a('/api/login', { body: { email: 'admin@notes.test', password: 'adminpass1' } });
  assert.equal((await a('/api/team-messages', { body: { body: '   ' } })).status, 400);
  await a('/api/users', { body: { name: 'Dee Driver', email: 'dee@notes.test', role: 'driver', password: 'driverpass1' } });
  await a('/api/users', { body: { name: 'Al Other', email: 'al@notes.test', role: 'driver', password: 'driverpass1' } });
  const sent = await a('/api/team-messages', { body: { body: 'Lot B is closed today. Use the side gate.' } });
  assert.equal(sent.status, 201); assert.equal(sent.data.sent_to, 2);
  const d = client(); await d('/api/login', { body: { email: 'dee@notes.test', password: 'driverpass1' } });
  let n = (await d('/api/driver/notes')).data;
  assert.equal(n.messages.length, 1); assert.equal(n.messages[0].by, 'Mia Boss');
  assert.equal((await d('/api/team-messages')).status, 403, 'drivers cannot list or send');
  await d(`/api/driver/notes/${sent.data.id}/seen`, { body: {} });
  n = (await d('/api/driver/notes')).data; assert.equal(n.messages.length, 0);
  const list = (await a('/api/team-messages')).data.messages[0];
  assert.deepEqual(list.read.map((x) => x.name), ['Dee Driver']); assert.deepEqual(list.unread, ['Al Other']);
  assert.equal((await a(`/api/team-messages/${sent.data.id}`, { method: 'DELETE' })).status, 200);
  const al = client(); await al('/api/login', { body: { email: 'al@notes.test', password: 'driverpass1' } });
  assert.equal((await al('/api/driver/notes')).data.messages.length, 0, 'removed: gone for everyone');
});

test('a note for the next driver: the next driver in that van sees it once', async () => {
  const a = client(); await a('/api/login', { body: { email: 'admin@notes.test', password: 'adminpass1' } });
  const v = (await a('/api/vehicles', { body: { name: 'Van 7', seats: 7 } })).data.vehicle;
  const d = client(); await d('/api/login', { body: { email: 'dee@notes.test', password: 'driverpass1' } });
  const al = client(); await al('/api/login', { body: { email: 'al@notes.test', password: 'driverpass1' } });
  await d('/api/driver/shift', { body: { on_duty: true, vehicle_id: v.id } });
  assert.equal((await d('/api/driver/handoff', { body: { note: 'Low on gas. Car seat in the back.' } })).status, 200);
  assert.equal((await d('/api/driver/notes')).data.handoff, null, 'not shown to the one who wrote it');
  await d('/api/driver/shift', { body: { on_duty: false } });
  await al('/api/driver/shift', { body: { on_duty: true, vehicle_id: v.id } });
  const h = (await al('/api/driver/notes')).data.handoff;
  assert.equal(h.note, 'Low on gas. Car seat in the back.'); assert.equal(h.by, 'Dee Driver'); assert.equal(h.vehicle, 'Van 7');
  assert.equal((await a('/api/vehicles')).data.vehicles.find((x) => x.id === v.id).handoff_note, 'Low on gas. Car seat in the back.', 'managers see it too');
  await al('/api/driver/handoff/seen', { body: {} });
  assert.equal((await al('/api/driver/notes')).data.handoff, null);
  await al('/api/driver/shift', { body: { on_duty: false } });
});

test('break reminder: off by default, once per stretch, starts over after a break', async () => {
  const a = client(); await a('/api/login', { body: { email: 'admin@notes.test', password: 'adminpass1' } });
  const v = (await a('/api/vehicles', { body: { name: 'Van 8', seats: 7 } })).data.vehicle;
  const d = client(); await d('/api/login', { body: { email: 'dee@notes.test', password: 'driverpass1' } });
  await d('/api/driver/shift', { body: { on_duty: true, vehicle_id: v.id } });
  const dee = db.prepare("SELECT id FROM users WHERE email = 'dee@notes.test'").get().id;
  db.prepare('UPDATE shifts SET started_at = ? WHERE driver_id = ? AND ended_at IS NULL').run(new Date(Date.now() - 4.2 * 3600000).toISOString(), dee);
  assert.equal(app.locals.breakTick(), 0, 'off');
  assert.equal((await a('/api/settings', { method: 'PATCH', body: { break_remind_hours: '9' } })).status, 400);
  await a('/api/settings', { method: 'PATCH', body: { break_remind_hours: '4' } });
  assert.equal((await d('/api/driver/notes')).data.break_due.hours, 4);
  assert.equal(app.locals.breakTick(), 1);
  assert.equal(app.locals.breakTick(), 0, 'once per stretch');
  // A break, then 4 more hours: again.
  db.prepare('INSERT INTO breaks (driver_id, kind, started_at, ended_at) VALUES (?, ?, ?, ?)').run(dee, 'break', new Date(Date.now() - 4.6 * 3600000).toISOString(), new Date(Date.now() - 4.1 * 3600000).toISOString());
  db.prepare('UPDATE users SET break_nudged_at = ? WHERE id = ?').run(new Date(Date.now() - 4.4 * 3600000).toISOString(), dee);
  assert.equal(app.locals.breakTick(), 1);
  db.prepare('INSERT INTO breaks (driver_id, kind, started_at, ended_at) VALUES (?, ?, ?, ?)').run(dee, 'break', new Date(Date.now() - 600000).toISOString(), new Date().toISOString());
  assert.equal((await d('/api/driver/notes')).data.break_due, null, 'just had one');
  await a('/api/settings', { method: 'PATCH', body: { break_remind_hours: '' } });
});
