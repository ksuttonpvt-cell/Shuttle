process.removeAllListeners('warning');
const { seedTestSite } = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');
const { createBusinesses } = require('../src/businesses');

// Site-down watch: a business on its own server stops checking in, and the owner (and that
// business's contact) hear about it once, then again when it's back.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sitedown-'));
const mails = []; const texts = []; const posts = [];
let server; let base; let app; let dir;
before(async () => {
  dir = createBusinesses({ dataDir: path.join(tmp, 'data'), openDb, makeApp: () => () => {} });
  const rel = { isGit: () => true, latest: () => null, publicKey: () => '' };
  const db = seedTestSite(openDb(':memory:'));
  ensureAdmin(db, { email: 'owner@down.test', password: 'adminpass1', name: 'Kay Owner' });
  app = createApp(db, { publicUrl: 'https://shuttle.test', noTimers: true, restart: () => {}, businesses: dir, releases: rel, superEmail: 'owner@down.test',
    mailer: { configured: true, config: () => ({}), send: async (m) => { mails.push(m); return { ok: true }; } },
    sms: { configured: true, from: '+13035550123', config: () => ({}), send: async (to, body) => { texts.push({ to, body }); }, call: async () => {}, checkSignature: () => false },
    discordFetch: async (url, o) => { posts.push(JSON.parse(o.body)); return { ok: true, status: 204 }; } });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
function client() {
  let cookie = '';
  return async (p, { method, body } = {}) => {
    const res = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'), headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    return { status: res.status, data: await res.json().catch(() => null) };
  };
}

test('site-down watch: quiet for 20 minutes, alert once, then back', async () => {
  const a = client(); await a('/api/login', { body: { email: 'owner@down.test', password: 'adminpass1' } });
  dir.support.setConfig({ webhook: 'https://discord.com/api/webhooks/1/made-up', ping: '123456789012345678' });
  const harbor = dir.licenses.create('Harbor Hotel');
  const never = dir.licenses.create('Not Installed Yet');
  const off = dir.licenses.create('Switched Off Inn');
  // Contact at the business.
  assert.equal((await a(`/api/server/licenses/${harbor.license.id}/contact`, { method: 'PUT', body: { email: 'not-an-email' } })).status, 400);
  const c = await a(`/api/server/licenses/${harbor.license.id}/contact`, { method: 'PUT', body: { email: 'it@harbor.example', phone: '(720) 555-0188' } });
  assert.equal(c.status, 200); assert.equal(c.data.license.alert_phone, '(720) 555-0188');

  const t0 = Date.now();
  dir.licenses.check(harbor.key, { version: '3.40.0' });
  dir.licenses.check(off.key); dir.licenses.setActive(off.license.id, false);
  // 10 minutes later: fine.
  let w = await app.locals.licenseWatch(t0 + 10 * 60000);
  assert.deepEqual(w, { down: [], back: [] });
  // 25 minutes: Harbor is down (not the one never installed, not the switched-off one).
  w = await app.locals.licenseWatch(t0 + 25 * 60000);
  assert.deepEqual(w.down.map((x) => x.name), ['Harbor Hotel']);
  assert.ok(mails.some((m) => m.to === 'owner@down.test' && /Harbor Hotel's shuttle site looks down/.test(m.subject)));
  assert.ok(mails.some((m) => m.to === 'it@harbor.example' && /is the computer on and awake/.test(m.text)));
  assert.equal(texts.at(-1).to, '+17205550188'); assert.match(texts.at(-1).body, /^Turas Lúbtha: Harbor Hotel's shuttle site looks down/);
  assert.match(posts.at(-1).content, /<@123456789012345678>/); assert.match(posts.at(-1).embeds[0].title, /looks down/);
  assert.ok(dir.licenses.get(harbor.license.id).down_at, 'marked down');
  // Only once.
  const n = mails.length;
  w = await app.locals.licenseWatch(t0 + 40 * 60000);
  assert.deepEqual(w.down, []); assert.equal(mails.length, n);
  // It checks in again: "back" goes out, once.
  await new Promise((r) => setTimeout(r, 5));
  dir.licenses.check(harbor.key);
  w = await app.locals.licenseWatch(Date.now());
  assert.deepEqual(w.back.map((x) => x.name), ['Harbor Hotel']);
  assert.match(texts.at(-1).body, /shuttle site is back/);
  assert.equal(posts.at(-1).content, '', 'no ping when it is back');
  assert.equal(dir.licenses.get(harbor.license.id).down_at, null);
  assert.deepEqual(await app.locals.licenseWatch(Date.now()), { down: [], back: [] });
  // The list shows it for the Server page.
  const list = (await a('/api/server/licenses')).data.licenses;
  assert.ok(list.find((l) => l.name === 'Harbor Hotel').alert_email);
  assert.ok(never.license.id);
});
