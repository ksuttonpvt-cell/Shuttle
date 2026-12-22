// Health emails: the owner hears when something on this PC needs a look, once per problem.
process.removeAllListeners('warning');
const { seedTestSite } = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');
const { problems, due, email, AGAIN_AFTER } = require('../src/health');

const H = 3600000; const AT = Date.parse('2026-12-22T15:00:00Z');

test('what counts as a problem', () => {
  assert.deepEqual(problems({}, AT), [], 'nothing set up: nothing to worry about');
  const ok = { backupTime: '00:30', lastDaily: new Date(AT - 10 * H).toISOString(), backupCheck: { ok: true }, places: [{ id: 'a', label: 'USB', status: { ok: true } }],
    disk: { free_mb: 50000, total_mb: 500000 }, updater: { enabled: true, lastError: null }, errorsLastHour: 3 };
  assert.deepEqual(problems(ok, AT), []);
  const bad = { ...ok, lastDaily: new Date(AT - 40 * H).toISOString(), backupCheck: { ok: false, at: 'x', error: 'It would not open.' },
    places: [{ id: 'a', label: 'USB drive', status: { ok: false, at: new Date(AT).toISOString(), failed: [{ name: 'shuttle', error: 'Can’t find the folder' }] } }, { id: 'b', enabled: false, status: { ok: false } }],
    disk: { free_mb: 1500, total_mb: 500000 }, updater: { enabled: true, lastError: 'git fetch failed' }, errorsLastHour: 25, lastError: 'Boom' };
  const p = problems(bad, AT);
  assert.deepEqual(p.map((x) => x.key), ['backup-late', 'backup-check:x', 'copy:a', 'disk', 'update', 'errors']);
  assert.match(p[2].title, /USB drive/); assert.match(p[2].detail, /Can’t find the folder/);
  assert.match(problems({ backupTime: '00:30' }, AT)[0].detail, /none has been made yet/);
  assert.equal(problems({ ...ok, disk: { free_mb: 20000, total_mb: 1000000 } }, AT)[0].key, 'disk', 'under 5% free');
  assert.deepEqual(problems({ ...ok, updater: { enabled: false, lastError: 'x' } }, AT), [], 'updates switched off: not a problem');
});

test('each problem is emailed once, again after 3 days, and forgotten once fixed', () => {
  const a = { key: 'disk', title: 'The disk is nearly full', detail: '1 GB', where: 'backups' }; const b = { key: 'update', title: 'Updates aren’t working', detail: 'x', where: 'updates' };
  let r = due([a], {}, AT); assert.deepEqual(r.now, [a]);
  r = due([a, b], r.sent, AT + H); assert.deepEqual(r.now, [b], 'only the new one');
  r = due([a, b], r.sent, AT + 2 * H); assert.deepEqual(r.now, []);
  r = due([b], r.sent, AT + 3 * H); assert.deepEqual(Object.keys(r.sent), ['update'], 'the disk was fixed');
  r = due([a, b], r.sent, AT + 4 * H); assert.deepEqual(r.now, [a], 'back again: emailed again');
  r = due([a, b], r.sent, AT + H + AGAIN_AFTER + 1); assert.deepEqual(r.now, [b], 'still there after 3 days');
  const m = email([b], { link: 'https://shuttle.test/admin#server', all: [a, b] });
  assert.equal(m.subject, 'Your shuttle server: updates aren’t working');
  assert.match(m.text, /See Server → Updates/); assert.match(m.text, /Still there from before: the disk is nearly full/); assert.match(m.text, /shuttle\.test\/admin#server/);
  assert.match(email([a, b]).subject, /2 things need a look/);
});

let server; let base; let app; const sent = []; let backups = [];
before(async () => {
  const db = seedTestSite(openDb(':memory:'));
  ensureAdmin(db, { email: 'boss@health.test', password: 'adminpass1', name: 'Ken' });
  db.prepare("UPDATE users SET owner = 1 WHERE email = 'boss@health.test'").run();
  db.prepare("INSERT INTO settings (key, value) VALUES ('backup_time', '00:30') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
  const fakeBackups = { list: () => backups, make: () => ({}), prune: () => {}, totalSize: () => 0, pendingRestore: () => null };
  app = createApp(db, { noTimers: true, superEmail: 'boss@health.test', backups: fakeBackups, publicUrl: 'https://shuttle.test',
    mailer: { configured: true, send: async (m) => { sent.push(m); return { ok: true }; }, config: () => null } });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test('the owner gets one email about a late backup; the Server page shows it and can turn it off', async () => {
  backups = [{ kind: 'daily', made_at: new Date(Date.now() - 50 * H).toISOString() }];
  let r = app.locals.healthTick(); assert.deepEqual(r.sent, ['backup-late']); assert.deepEqual(r.to, ['boss@health.test']);
  await new Promise((res) => setTimeout(res, 20));
  assert.equal(sent.length, 1); assert.match(sent[0].subject, /no nightly backup/); assert.match(sent[0].text, /shuttle\.test\/admin#server/);
  assert.deepEqual(app.locals.healthTick().sent, [], 'not again');
  let cookie = '';
  const call = async (p, o = {}) => { const res = await fetch(base + p, { method: o.method || (o.body ? 'POST' : 'GET'), headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: o.body ? JSON.stringify(o.body) : undefined });
    const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; return { status: res.status, data: await res.json().catch(() => null) }; };
  assert.equal((await call('/api/server/health-email')).status, 401);
  await call('/api/login', { body: { email: 'boss@health.test', password: 'adminpass1' } });
  const g = (await call('/api/server/health-email')).data;
  assert.deepEqual([g.on, g.email_ready, g.problems.map((p) => p.key)], [true, true, ['backup-late']]);
  assert.equal((await call('/api/server/health-email', { method: 'PUT', body: { on: 'no' } })).status, 400);
  assert.equal((await call('/api/server/health-email', { method: 'PUT', body: { on: false } })).data.on, false);
  backups = [{ kind: 'daily', made_at: new Date().toISOString() }];
  assert.deepEqual(app.locals.healthTick().problems, [], 'fixed');
  backups = [];
  assert.deepEqual(app.locals.healthTick().sent, [], 'off: no email even for a new problem');
  await call('/api/server/health-email', { method: 'PUT', body: { on: true } });
  assert.deepEqual(app.locals.healthTick().sent, ['backup-late'], 'back on: the problem that’s still there is emailed');
});
