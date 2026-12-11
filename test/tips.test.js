process.removeAllListeners('warning');
const { seedTestSite } = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');

// Driver tips: each driver adds their own Venmo, Cash App or PayPal; customers see it after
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

  // Only a name on Venmo, Cash App or PayPal: pasted links are cut down to the name, anything else is refused.
  assert.equal((await d('/api/me/tip', { method: 'PUT', body: { service: 'zelle', handle: 'sam' } })).status, 400);
  assert.equal((await d('/api/me/tip', { method: 'PUT', body: { service: 'venmo', handle: 'https://evil.test/x' } })).status, 400);
  assert.equal((await d('/api/me/tip', { method: 'PUT', body: { service: 'cashapp', handle: '$sam rivera' } })).status, 400);
  let r = await d('/api/me/tip', { method: 'PUT', body: { service: 'venmo', handle: 'https://venmo.com/u/Sam-Rivera' } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.user.tip, { service: 'venmo', service_name: 'Venmo', handle: 'Sam-Rivera', show: '@Sam-Rivera', url: 'https://venmo.com/u/Sam-Rivera' });
  r = await d('/api/me/tip', { method: 'PUT', body: { service: 'cashapp', handle: '$SamRivera' } });
  assert.equal(r.data.user.tip.url, 'https://cash.app/$SamRivera');

  // A ride with Sam: no tip while it's open, the tip card once it's done.
  const ride = (await a('/api/rides', { body: { type: 'pickup', customer_name: 'Pat Rider', customer_phone: '(303) 555-0142', address: '1 Main St', lat: 40.01, lng: -105.27, scheduled_at: new Date(Date.now() + 3600000).toISOString(), passengers: 1 } })).data.ride;
  await a(`/api/rides/${ride.id}`, { method: 'PATCH', body: { driver_id: sam.id } });
  const pub = client(); const T = `/api/public/track/${ride.track_token}`;
  assert.equal((await pub(T)).data.tip, null, 'not before the ride');
  await a(`/api/rides/${ride.id}`, { method: 'PATCH', body: { status: 'completed' } });
  let t = (await pub(T)).data;
  assert.equal(t.tip.url, 'https://cash.app/$SamRivera');
  assert.equal(t.can_rate, true);

  // The customer rates the ride: managers see it, Sam can't.
  assert.equal((await pub(`${T}/rate`, { body: { stars: 4, comment: 'Friendly' } })).status, 201);
  assert.equal((await d('/api/reports/feedback')).status, 403, 'drivers never see their ratings');
  assert.equal((await a('/api/reports/feedback')).data.drivers[0].avg, 4);

  // Managers switch tips off: no tip card, and drivers can't set one.
  assert.equal((await a('/api/settings', { method: 'PATCH', body: { features_off: 'tips' } })).status, 200);
  t = (await pub(T)).data;
  assert.equal(t.tip, null);
  assert.equal((await d('/api/me/tip', { method: 'PUT', body: { service: 'paypal', handle: 'SamRivera' } })).status, 403);
  await a('/api/settings', { method: 'PATCH', body: { features_off: '' } });

  // The driver takes it off.
  r = await d('/api/me/tip', { method: 'PUT', body: { service: '' } });
  assert.equal(r.data.user.tip, null);
  assert.equal((await pub(T)).data.tip, null);
});
