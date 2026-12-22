process.removeAllListeners('warning');
// Reminder texts before a ride, the monthly backup check, Spanish rides in Reports, and the how-to sheets.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { seedTestSite } = require('./helpers');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');
const { createBackups } = require('../src/backup');

const sent = [];
const fakeSms = { configured: true, from: '+13035550100', send: async (to, body) => { sent.push({ to, body }); return { ok: true }; }, checkSignature: () => true };
let server; let base; let db; let app; let dir; let backups;
before(async () => {
  db = seedTestSite(openDb(':memory:'));
  ensureAdmin(db, { email: 'boss@remind.test', password: 'adminpass1', name: 'Boss' });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'remind-'));
  backups = createBackups({ db, dir });
  app = createApp(db, { publicUrl: 'https://shuttle.test', noTimers: true, sms: fakeSms, backups });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
function client() {
  let c = '';
  return async (p, body, method) => {
    const r = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'), headers: { 'Content-Type': 'application/json', ...(c ? { Cookie: c } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const s = r.headers.get('set-cookie'); if (s) c = s.split(';')[0];
    return { status: r.status, data: await r.json().catch(() => null), text: r.headers.get('content-type')?.includes('json') ? null : await r.text().catch(() => '') };
  };
}
const boss = async () => { const a = client(); await a('/api/login', { email: 'boss@remind.test', password: 'adminpass1' }); return a; };
const tick = () => new Promise((r) => setTimeout(r, 30));

test('a reminder goes about an hour before rides booked ahead, once, in the customer\'s language', async () => {
  const a = await boss();
  let n = 0;
  const inMin = (m) => new Date(Date.now() + m * 60000).toISOString();
  const mk = async (name, m, extra = {}) => (await a('/api/rides', { type: 'pickup', customer_name: name, customer_phone: `303-555-01${10 + (n++)}`, address: '1 Main St', scheduled_at: inMin(m), lat: 40.01, lng: -105.27, ...extra })).data.ride.id;
  const ahead = await mk('Ann Ahead', 55);
  const spanish = await mk('Sofía Sol', 60, { lang: 'es' });
  const lastMinute = await mk('Larry Late', 50);
  const called = await mk('Cal Called', 58);
  const far = await mk('Fay Far', 180);
  // Booked yesterday, except Larry (booked just now, so no reminder).
  db.prepare("UPDATE rides SET created_at = datetime('now', '-1 day') WHERE id IN (?, ?, ?, ?)").run(ahead, spanish, called, far);
  db.prepare("UPDATE rides SET confirm = 'confirmed' WHERE id = ?").run(called);

  sent.length = 0;
  assert.equal(app.locals.rideReminders(), 0, 'off until a manager turns it on');
  await a('/api/settings', { sms_reminder: '1' }, 'PATCH');
  assert.equal(app.locals.rideReminders(), 2);
  await tick();
  assert.equal(sent.length, 2);
  const en = sent.find((m) => /Reminder from/.test(m.body)); const es = sent.find((m) => /Recordatorio de/.test(m.body));
  assert.ok(en && es, 'one in English, one in Spanish');
  assert.match(en.body, /Reply YES to confirm/); assert.match(en.body, /https:\/\/shuttle\.test\/t\//);
  assert.match(es.body, /Responda SÍ/);
  assert.equal(app.locals.rideReminders(), 0, 'never twice');
  const row = (id) => db.prepare('SELECT reminded_at FROM rides WHERE id = ?').get(id).reminded_at;
  assert.ok(row(ahead) && row(spanish)); assert.equal(row(lastMinute), null); assert.equal(row(called), null); assert.equal(row(far), null);
  const log = db.prepare("SELECT COUNT(*) AS n FROM sms_log WHERE event = 'reminder' AND status = 'sent'").get().n;
  assert.equal(log, 2);
  await a('/api/settings', { sms_reminder: '0' }, 'PATCH');
});

test('the backup check opens the newest backup in a spare copy and remembers the result', async () => {
  const a = await boss();
  let r = await a('/api/server/backups/check', {});
  assert.equal(r.data.check.ok, false); assert.match(r.data.check.error, /no backup/);
  backups.make('daily');
  r = await a('/api/server/backups/check', {});
  assert.equal(r.data.check.ok, true, JSON.stringify(r.data.check));
  assert.ok(r.data.check.rides >= 1 && r.data.check.users >= 1);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.startsWith('.restore-check')), [], 'the spare copy is removed');
  r = await a('/api/server/backups');
  assert.equal(r.data.check.ok, true); assert.equal(r.data.check_every_days, 30);
  // Monthly: not again right away, but again once a month has passed.
  assert.equal(app.locals.monthlyBackupCheck(), null);
  assert.equal(app.locals.monthlyBackupCheck(new Date(Date.now() + 31 * 86400000)).ok, true);
  // A damaged backup fails the check.
  const bad = backups.make('manual');
  fs.writeFileSync(path.join(dir, bad.name), Buffer.alloc(4096, 7));
  r = await a('/api/server/backups/check', { name: bad.name });
  assert.equal(r.data.check.ok, false);
  assert.equal((await a('/api/server/backups/check', { name: 'shuttle-daily-1999-01-01-000000.db' })).status, 404);
  assert.equal((await client()('/api/server/backups/check', {})).status, 401);
});

test('Reports count the rides for Spanish-speaking customers', async () => {
  const a = await boss();
  // Through tomorrow (Denver time): the rides above are booked an hour or two ahead, which is tomorrow near midnight.
  const tomorrow = new Date(Date.now() + 86400000).toLocaleDateString('en-CA', { timeZone: 'America/Denver' });
  const r = await a(`/api/reports?to=${tomorrow}`);
  const sp = r.data.spanish;
  assert.ok(sp.rides >= 1 && sp.spanish >= 1 && sp.spanish <= sp.rides);
  assert.ok(Array.isArray(sp.weeks) && Array.isArray(sp.busiest_hours));
});

test('the how-to sheets page opens', async () => {
  const r = await fetch(`${base}/how-to`);
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.match(html, /data-sheet="driver-es"/); assert.match(html, /data-sheet="desk-en"/);
});

test('replying SÍ to the reminder confirms the ride (accents and all)', async () => {
  const a = await boss();
  const id = (await a('/api/rides', { type: 'pickup', customer_name: 'Rosa Ruiz', customer_phone: '303-555-0188', address: '1 Main St', scheduled_at: (() => { const day = (ms) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'America/Denver' }); const t = Date.now() + 3600000; return new Date(day(t) === day(Date.now()) ? t : Date.now() - 30 * 60000).toISOString(); })(), lat: 40.01, lng: -105.27, lang: 'es' })).data.ride.id;
  const r = await fetch(`${base}/api/phone/incoming/sms`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ From: '+13035550188', Body: 'SÍ' }) });
  assert.equal(r.status, 200);
  assert.equal(db.prepare('SELECT confirm FROM rides WHERE id = ?').get(id).confirm, 'confirmed');
});
