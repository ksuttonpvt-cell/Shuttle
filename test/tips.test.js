process.removeAllListeners('warning');
const { seedTestSite } = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');

// Driver tips: each driver adds their own tip apps (Venmo, Cash App, PayPal, Zelle and more); customers see it after
// the ride and tips go straight to the driver. Ratings stay with managers.
let server; let base;
before(async () => {
  const db = seedTestSite(openDb(':memory:'));
  ensureAdmin(db, { email: 'boss@tips.test', password: 'adminpass1', name: 'Ken' });
  const app = createApp(db, { publicUrl: 'https://shuttle.test', noTimers: true, restart: () => {} });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
function client() {
  let cookie = '';
  return async (p, { method, body } = {}) => {
    const res = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'), headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    return { status: res.status, data: await res.json().catch(() => null) };
  };
}

test('a driver adds their own tip link; customers see it after the ride; managers can switch it off', async () => {
  const a = client(); await a('/api/login', { body: { email: 'boss@tips.test', password: 'adminpass1' } });
  const sam = (await a('/api/users', { body: { name: 'Sam Rivera', email: 'sam@tips.test', roles: ['driver'], password: 'password123' } })).data.user;
  const d = client(); await d('/api/login', { body: { email: 'sam@tips.test', password: 'password123' } });

  // Only a name on a known tip app: pasted links are cut down to the name, anything else is refused.
  const add = (service, handle) => d('/api/me/tips', { body: { service, handle } });

  // Tips start off: nothing until a manager turns Driver tips on.
  assert.equal((await d('/api/me')).data.settings.features.tips, false);
  assert.equal((await add('venmo', 'Sam-Rivera')).status, 403);
  assert.equal((await a('/api/settings', { method: 'PATCH', body: { features_on: 'tips,nonsense' } })).status, 200);
  assert.equal((await a('/api/me')).data.settings.features_on, 'tips');
  assert.equal((await d('/api/me')).data.settings.features.tips, true);
  assert.equal((await a('/api/me')).data.settings.feature_list.find((f) => f.key === 'tips').starts_off, true);
  assert.equal((await add('bitcoin', 'sam')).status, 400);
  assert.equal((await add('venmo', 'https://evil.test/x')).status, 400);
  assert.equal((await add('cashapp', '$sam rivera')).status, 400);
  assert.equal((await add('zelle', 'not an email')).status, 400);
  let r = await add('venmo', 'https://venmo.com/u/Sam-Rivera');
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.user.tips, [{ service: 'venmo', service_name: 'Venmo', handle: 'Sam-Rivera', show: '@Sam-Rivera', url: 'https://venmo.com/u/Sam-Rivera' }]);
  r = await add('cashapp', '$SamRivera');
  // Zelle has no web page: the email or phone is shown to copy.
  r = await add('zelle', '1-303-555-0177');
  assert.deepEqual(r.data.user.tips.map((t) => [t.service, t.show, t.url]), [['venmo', '@Sam-Rivera', 'https://venmo.com/u/Sam-Rivera'], ['cashapp', '$SamRivera', 'https://cash.app/$SamRivera'], ['zelle', '(303) 555-0177', null]]);
  assert.equal((await add('kofi', 'samrivera')).status, 400, 'up to 3');
  r = await add('cashapp', 'https://cash.app/$SamR');
  assert.equal(r.data.user.tips.find((t) => t.service === 'cashapp').url, 'https://cash.app/$SamR', 'same app again: changed, not added');
  r = await d('/api/me/tips/zelle', { method: 'DELETE' });
  r = await add('kofi', 'ko-fi.com/samrivera');
  assert.equal(r.data.user.tips[2].url, 'https://ko-fi.com/samrivera');

  // A ride with Sam: no tip while it's open, the tip card once it's done.
  const ride = (await a('/api/rides', { body: { type: 'pickup', customer_name: 'Pat Rider', customer_phone: '(303) 555-0142', address: '1 Main St', lat: 40.01, lng: -105.27, scheduled_at: new Date(Date.now() + 3600000).toISOString(), passengers: 1 } })).data.ride;
  await a(`/api/rides/${ride.id}`, { method: 'PATCH', body: { driver_id: sam.id } });
  const pub = client(); const T = `/api/public/track/${ride.track_token}`;
  assert.deepEqual((await pub(T)).data.tips, [], 'not before the ride');
  await a(`/api/rides/${ride.id}`, { method: 'PATCH', body: { status: 'completed' } });
  let t = (await pub(T)).data;
  assert.deepEqual(t.tips.map((x) => x.service), ['venmo', 'cashapp', 'kofi']);
  assert.equal(t.can_rate, true);

  // The customer rates the ride: managers see it, Sam can't.
  assert.equal((await pub(`${T}/rate`, { body: { stars: 4, comment: 'Friendly' } })).status, 201);
  assert.equal((await d('/api/reports/feedback')).status, 403, 'drivers never see their ratings');
  assert.equal((await a('/api/reports/feedback')).data.drivers[0].avg, 4);

  // Managers switch tips off: no tip card, and drivers can't set one.
  assert.equal((await a('/api/settings', { method: 'PATCH', body: { features_on: '' } })).status, 200);
  t = (await pub(T)).data;
  assert.deepEqual(t.tips, []);
  assert.equal((await add('paypal', 'SamRivera')).status, 403);
  await a('/api/settings', { method: 'PATCH', body: { features_on: 'tips' } });

  // A manager turns tips off for Sam alone: no tip card, and Sam can't add links. Turned back on: they're back.
  let u = (await a(`/api/users/${sam.id}`, { method: 'PATCH', body: { tips_allowed: false } })).data.user;
  assert.equal(u.tips_allowed, false);
  assert.deepEqual((await pub(T)).data.tips, []);
  assert.equal((await add('paypal', 'SamRivera')).status, 403);
  assert.equal((await d('/api/me')).data.user.tips_allowed, false);
  u = (await a(`/api/users/${sam.id}`, { method: 'PATCH', body: { tips_allowed: true } })).data.user;
  assert.equal(u.tips_allowed, true);
  assert.equal((await pub(T)).data.tips.length, 3);

  // The driver takes them off.
  for (const k of ['venmo', 'cashapp', 'kofi']) r = await d(`/api/me/tips/${k}`, { method: 'DELETE' });
  assert.deepEqual(r.data.user.tips, []);
  assert.deepEqual((await pub(T)).data.tips, []);
});
