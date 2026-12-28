// Drive times and address search with a business's own key (Settings → Map): the key stays on
// the server, the answers from each service are read right, and a failing service falls back.
process.removeAllListeners('warning');
const { seedTestSite } = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');
const roads = require('../src/roads');

const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const STADIA_KEY = 'abcd1234-ef56-7890-abcd-1234567890ab';
const ORS_KEY = '5b3ce3597851110001cf6248aaaabbbbccccddddeeeeffff00001111';

// A pretend network: what each service would answer, and every call it was asked.
let calls = []; let failing = false;
async function fakeFetch(url, init = {}) {
  const u = String(url); calls.push({ url: u, init });
  if (failing) return json({ error: 'nope' }, 403);
  if (u.includes('/matrix/v1')) {
    const n = JSON.parse(init.body).sources.length;
    return json({ sources_to_targets: Array.from({ length: n }, (_, i) => Array.from({ length: n }, (__, j) => ({ time: i === j ? 0 : 300, distance: i === j ? 0 : 2.5 }))) });
  }
  if (u.includes('/v2/matrix/')) {
    const n = JSON.parse(init.body).locations.length;
    return json({ durations: Array.from({ length: n }, (_, i) => Array.from({ length: n }, (__, j) => (i === j ? 0 : 420))), distances: Array.from({ length: n }, () => Array(n).fill(3000)) });
  }
  if (u.includes('geocod')) return json({ features: [{ geometry: { coordinates: [-105.27, 40.01] }, properties: { label: '1200 Pearl St, Boulder, CO, USA' } }] });
  return json({}, 404);
}

let server; let base; let db;
before(async () => {
  db = seedTestSite(openDb(':memory:'));
  ensureAdmin(db, { email: 'admin@test.local', password: 'adminpass1', name: 'Admin' });
  const app = createApp(db, { noTimers: true, roadFetch: fakeFetch });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
function client() {
  let cookie = '';
  return async (p, { method, body } = {}) => {
    const res = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'), headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    return { status: res.status, data: await res.json().catch(() => null), text: '' };
  };
}

test('each service’s drive times are read right, and both layouts of Stadia’s answer', async () => {
  const pts = [{ lat: 40, lng: -105 }, { lat: 40.01, lng: -105.01 }];
  const s = await roads.createKeyedRouter({ id: 'stadia', key: STADIA_KEY }, { fetchImpl: fakeFetch }).matrix(pts);
  assert.deepEqual(s.seconds, [[0, 300], [300, 0]]);
  assert.deepEqual(s.meters, [[0, 2500], [2500, 0]]);
  const short = await roads.createKeyedRouter({ id: 'stadia', key: STADIA_KEY }, { fetchImpl: async () => json({ sources_to_targets: { durations: [[0, 60], [60, 0]], distances: [[0, 1], [1, 0]] } }) }).matrix(pts);
  assert.deepEqual(short.meters, [[0, 1000], [1000, 0]]);
  const o = await roads.createKeyedRouter({ id: 'ors', key: ORS_KEY }, { fetchImpl: fakeFetch }).matrix(pts);
  assert.deepEqual(o.seconds, [[0, 420], [420, 0]]);
  assert.equal(calls.at(-1).init.headers.Authorization, ORS_KEY); // openrouteservice reads the key from a header
  const found = await roads.createKeyedGeocoder({ id: 'stadia', key: STADIA_KEY }, { fetchImpl: fakeFetch })('1200 pearl', { lat: 40, lng: -105 });
  assert.deepEqual(found, [{ label: '1200 Pearl St, Boulder, CO, USA', lat: 40.01, lng: -105.27 }]);
});

test('a failing service hands over to the next, and says which one answered', async () => {
  const used = [];
  const broken = { matrix: async () => { throw new Error('down'); } };
  const holes = { matrix: async () => ({ seconds: [[0, null], [null, 0]], meters: [[0, 0], [0, 0]] }) };
  const good = { matrix: async () => ({ seconds: [[0, 5], [5, 0]], meters: [[0, 9], [9, 0]] }) };
  const chain = roads.routerChain([{ name: 'stadia', router: broken }, { name: 'free', router: good }], { used: (x) => used.push(x) });
  assert.deepEqual((await chain.matrix([{}, {}])).seconds, [[0, 5], [5, 0]]);
  const none = roads.routerChain([{ name: 'stadia', router: holes }, { name: 'free', router: broken }], { used: (x) => used.push(x) });
  await assert.rejects(none.matrix([{}, {}])); // the caller then uses its straight-line estimate
  assert.deepEqual(used, ['free', 'estimate']);
  assert.equal(roads.routerChain([null, false]), null);
});

test('the key is checked, kept on the server, tested, and used for address search', async () => {
  const admin = client();
  await admin('/api/login', { body: { email: 'admin@test.local', password: 'adminpass1' } });
  let r = await admin('/api/settings/roads');
  assert.equal(r.data.provider, 'free');
  assert.equal(r.data.counts.search_30d, 0);

  assert.equal((await admin('/api/settings/roads', { method: 'PUT', body: { provider: 'stadia', key: 'short' } })).status, 400);
  assert.equal((await admin('/api/settings/roads', { method: 'PUT', body: { provider: 'stadia' } })).status, 400, 'no key yet');
  assert.equal((await admin('/api/settings/roads', { method: 'PUT', body: { provider: 'nope', key: STADIA_KEY } })).status, 400);

  // Test before saving: one drive time and one address search, nothing saved.
  r = await admin('/api/settings/roads/test', { body: { provider: 'stadia', key: STADIA_KEY } });
  assert.equal(r.data.ok, true);
  assert.equal(r.data.drive.minutes, 5);
  assert.equal((await admin('/api/settings/roads')).data.provider, 'free');
  failing = true;
  r = await admin('/api/settings/roads/test', { body: { provider: 'stadia', key: STADIA_KEY } });
  assert.equal(r.data.ok, false);
  assert.match(r.data.drive.error, /refused the key/);
  failing = false;

  r = await admin('/api/settings/roads', { method: 'PUT', body: { provider: 'stadia', key: STADIA_KEY } });
  assert.equal(r.status, 200);
  assert.equal(r.data.key_end, '90ab');
  assert.equal(r.data.using, 'stadia');
  // Saving again without pasting the key keeps the saved one.
  assert.equal((await admin('/api/settings/roads', { method: 'PUT', body: { provider: 'stadia' } })).data.key_end, '90ab');

  // The key never goes to a page.
  const me = await admin('/api/me');
  assert.ok(!JSON.stringify(me.data).includes(STADIA_KEY));
  assert.equal(me.data.settings.road_key, undefined);
  // ...and can't be set or read through the ordinary settings save.
  await admin('/api/settings', { method: 'PATCH', body: { road_key: 'x'.repeat(30), road_provider: 'ors' } });
  assert.equal((await admin('/api/settings/roads')).data.provider, 'stadia');

  // Address search now asks Stadia, near the business, and it's counted.
  calls = [];
  r = await admin('/api/geocode?q=1200%20pearl%20st');
  assert.equal(r.data.results[0].label, '1200 Pearl St, Boulder, CO, USA');
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /api\.stadiamaps\.com\/geocoding\/v1\/search\?.*focus\.point\.lat=/);
  r = await admin('/api/settings/roads');
  assert.equal(r.data.counts.search_30d, 1);
  assert.equal(r.data.counts.own_30d, 1);

  // Other staff can't see or change it.
  const anon = client();
  assert.equal((await anon('/api/settings/roads')).status, 401);

  // Back to the free servers: the key is forgotten.
  r = await admin('/api/settings/roads', { method: 'PUT', body: { provider: 'free' } });
  assert.equal(r.data.provider, 'free');
  assert.equal(r.data.key_end, '');
  assert.equal(db.prepare("SELECT value FROM settings WHERE key = 'road_key'").get().value, '');
});

test('the Server page’s usage counts map lookups', () => {
  const u = require('../src/businesses').usageIn(db);
  assert.equal(u.maps.month, 1);
  assert.equal(u.maps.free_month, 0);
  assert.equal(u.maps.own, null); // switched back to the free servers above
});
