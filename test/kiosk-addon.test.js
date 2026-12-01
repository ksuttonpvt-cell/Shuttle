process.removeAllListeners('warning');
// Lobby kiosks are an add-on: a hosted business has as many as its plan says. Older plans keep the one
// they had; plan changes keep kiosks a business added on top.
const { seedTestSite } = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');
const { cleanPlan, planFromPreset } = require('../src/businesses');

test('plans: kiosks are counted, not a feature switch', () => {
  assert.equal(planFromPreset('dealer').kiosks, 0, 'not in Dealer');
  assert.equal(planFromPreset('dealer').features.kiosk, false);
  assert.equal(planFromPreset('group').kiosks, 1, 'Group comes with one');
  assert.equal(cleanPlan({ tier: 'starter', features: { kiosk: true } }).kiosks, 1, 'saved before add-ons: keeps its kiosk');
  assert.equal(cleanPlan({ tier: 'starter', features: { kiosk: false } }).kiosks, 0);
  const p = cleanPlan({ tier: 'dealer', kiosks: 3 });
  assert.deepEqual([p.kiosks, p.features.kiosk], [3, true]);
  assert.equal(cleanPlan({ kiosks: 999 }).kiosks, 20);
});

let server; let base; let plan;
before(async () => {
  const db = seedTestSite(openDb(':memory:'));
  ensureAdmin(db, { email: 'admin@test.local', password: 'adminpass1', name: 'Admin' });
  plan = cleanPlan({ tier: 'dealer', kiosks: 1 });
  const app = createApp(db, { plan: () => plan, business: 'harbor' });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test('a business sets up only as many kiosks as it has', async () => {
  let cookie = '';
  const call = async (path, { method, body } = {}) => {
    const res = await fetch(base + path, { method: method || (body ? 'POST' : 'GET'), redirect: 'manual',
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), Cookie: cookie }, body: body ? JSON.stringify(body) : undefined });
    const sc = res.headers.getSetCookie().find((c) => c.startsWith('sid=')); if (sc) cookie = sc.split(';')[0];
    return { status: res.status, data: res.headers.get('content-type')?.includes('json') ? await res.json() : null };
  };
  await call('/api/login', { body: { email: 'admin@test.local', password: 'adminpass1' } });
  const a = await call('/api/kiosk/admin/kiosks', { body: { name: 'Lobby' } });
  assert.equal(a.status, 201);
  const b = await call('/api/kiosk/admin/kiosks', { body: { name: 'Service' } });
  assert.equal(b.status, 400); assert.match(b.data.error, /1 kiosk/);
  const d = (await call('/api/kiosk/admin')).data;
  assert.deepEqual([d.limit, d.hosted], [1, true]);
  const me = (await call('/api/me')).data.settings;
  assert.deepEqual([me.plan_info.kiosks, me.plan_info.used.kiosks], [1, 1]);
  assert.equal(me.feature_list.find((f) => f.key === 'kiosk').addon, true);
  // The add-on goes: no kiosk page at all.
  plan = cleanPlan({ tier: 'dealer', kiosks: 0 });
  assert.equal((await call('/api/kiosk/admin')).status, 403);
  // Two now: the second can be set up.
  plan = cleanPlan({ tier: 'dealer', kiosks: 2 });
  assert.equal((await call('/api/kiosk/admin/kiosks', { body: { name: 'Service' } })).status, 201);
});
