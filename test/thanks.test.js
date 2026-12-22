// Thank-yous: kind comments reach the driver; off to start; a manager can hide one.
process.removeAllListeners('warning');
const { seedTestSite } = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');

let server; let base; let db; const pushes = [];
before(async () => {
  db = seedTestSite(openDb(':memory:'));
  ensureAdmin(db, { email: 'admin@ty.test', password: 'adminpass1', name: 'Admin' });
  const app = createApp(db, { noTimers: true, pushSender: { send: async (sub, payload) => { pushes.push(JSON.parse(payload)); } } });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
function client() {
  let cookie = '';
  return async (p, { method, body } = {}) => {
    const r = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'), headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    return { status: r.status, data: await r.json().catch(() => null) };
  };
}
let n = 0;
const finished = (driverId, name) => { const tok = `TY${n++}ABCDEFG`; db.prepare("INSERT INTO rides (type, customer_name, address, scheduled_at, status, completed_at, driver_id, track_token) VALUES ('pickup', ?, '1 Main', ?, 'completed', ?, ?, ?)").run(name, new Date().toISOString(), new Date().toISOString(), driverId, tok); return tok; };

test('kind words go to the driver once a manager turns it on; hidden ones don’t', async () => {
  const a = client(); await a('/api/login', { body: { email: 'admin@ty.test', password: 'adminpass1' } });
  await a('/api/users', { body: { name: 'Tia Driver', email: 'tia@ty.test', role: 'driver', password: 'driverpass1' } });
  const d = client(); const tia = (await d('/api/login', { body: { email: 'tia@ty.test', password: 'driverpass1' } })).data.user;
  const pub = client();
  await pub(`/api/public/track/${finished(tia.id, 'Rosa Vega')}/rate`, { body: { stars: 5, comment: 'So friendly, thank you!' } });
  assert.deepEqual((await d('/api/driver/thanks')).data, { on: false, thanks: [] }, 'off to start');

  assert.equal((await a('/api/reports/feedback/settings', { method: 'PUT', body: { thanks: true } })).data.thanks, true);
  await pub(`/api/public/track/${finished(tia.id, 'Lou Park')}/rate`, { body: { stars: 4, comment: 'On time and careful.' } });
  await pub(`/api/public/track/${finished(tia.id, 'Max Grump')}/rate`, { body: { stars: 2, comment: 'Late.' } });
  await pub(`/api/public/track/${finished(tia.id, 'Ana Quiet')}/rate`, { body: { stars: 5 } });
  const t = (await d('/api/driver/thanks')).data;
  assert.equal(t.on, true);
  assert.deepEqual(t.thanks.map((x) => x.comment).sort(), ['On time and careful.', 'So friendly, thank you!'], 'only kind words, never the low ones');
  assert.ok(t.thanks.every((x) => x.new)); assert.equal(t.thanks.find((x) => x.comment.startsWith('On time')).customer, 'Lou', 'first name only');
  assert.ok(!(await d('/api/driver/thanks')).data.thanks.some((x) => x.new), 'new only once');

  const fb = (await a('/api/reports/feedback')).data;
  const lou = fb.recent.find((r) => r.customer === 'Lou'); assert.equal(lou.to_driver, true);
  assert.equal(fb.recent.find((r) => r.customer === 'Max').to_driver, false);
  await a(`/api/reports/feedback/${lou.ride_id}/hide`, { body: { hidden: true } });
  assert.deepEqual((await d('/api/driver/thanks')).data.thanks.map((x) => x.comment), ['So friendly, thank you!']);
  assert.equal((await d(`/api/reports/feedback/${lou.ride_id}/hide`, { body: { hidden: false } })).status, 403, 'drivers can’t unhide');
});
