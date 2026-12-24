// Groups: one business with several locations. Each location is still its own business (its own
// staff, rides and settings); the group lets a manager add locations, move between them without
// signing in again, and see them side by side. Businesses outside the group can't reach in.
process.removeAllListeners('warning');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { seedTestSite } = require('./helpers');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');
const { createBus } = require('../src/cluster');
const { createSite } = require('../src/frontdoor');

const SITE = 'turaslubtha.com';
const HOME = 'shuttle.test';
let server; let port; let site; let dataDir; let homeDb;
before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-grp-'));
  homeDb = seedTestSite(openDb(path.join(dataDir, 'shuttle.db')));
  ensureAdmin(homeDb, { email: 'boss@home.test', password: 'home-pass-1', name: 'Home Boss' });
  site = createSite({ db: homeDb, dataDir, domain: SITE, bus: createBus(), openDb, createApp,
    homeOpts: { noTimers: true, superEmail: 'boss@home.test', publicUrl: 'https://shuttle.test' }, businessOpts: () => ({ noTimers: true }), homeUrl: () => 'https://shuttle.test' });
  await new Promise((r) => { server = http.createServer(site.handler).listen(0, r); });
  port = server.address().port;
});
after(() => { server.close(); site.businesses.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

function call(host, p, { body, cookie, method } = {}) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request({ host: '127.0.0.1', port, path: p, method: method || (data ? 'POST' : 'GET'),
      headers: { Host: host, 'CF-Visitor': '{"scheme":"https"}', ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), ...(cookie ? { Cookie: cookie } : {}) } }, (res) => {
      let text = ''; res.setEncoding('utf8'); res.on('data', (d) => { text += d; });
      res.on('end', () => {
        let json = null; try { json = JSON.parse(text); } catch { /* page */ }
        const raw = (res.headers['set-cookie'] || []).find((c) => /^sid=[^;]+/.test(c));
        resolve({ status: res.statusCode, data: json, text, location: res.headers.location, cookie: raw && raw.split(';')[0] });
      });
    });
    req.on('error', reject); if (data) req.write(data); req.end();
  });
}
const SETUP = { business_type: 'dealership', dealer_phone: '(970) 555-0100', place_word: 'dealership', dealer_address: '1 Main St, Loveland, CO', dealer_lat: 40.39, dealer_lng: -105.07, timezone: 'America/Denver', brand_color: '#0f766e', brand_dark: '#134e4a' };
let boss;
async function newBusiness(slug, name, email) {
  if (!boss) boss = (await call(HOME, '/api/login', { body: { email: 'boss@home.test', password: 'home-pass-1' } })).cookie;
  const b = (await call(HOME, '/api/server/businesses', { cookie: boss, body: { name, slug } })).data.business;
  const code = new URL(b.setup_url).searchParams.get('code');
  const done = await call(SITE, `/${slug}/api/setup`, { body: { ...SETUP, dealer_name: name, code, admin: { first_name: 'Gia', last_name: 'Group', email, password: 'group-pass-1' } } });
  assert.equal(done.status, 200, done.text);
  return done.cookie;
}

let north; let south;
test('a manager adds a second location: its own business in the same group, opened on Setup', async () => {
  north = await newBusiness('acme-north', 'Acme North', 'gia@acme.test');
  assert.equal((await call(SITE, '/acme-north/api/me', { cookie: north })).data.group, null, 'a single business is no group');
  assert.equal((await call(SITE, '/acme-north/api/group', { cookie: north })).data.group, null);
  const r = await call(SITE, '/acme-north/api/group/locations', { cookie: north, body: { name: 'Acme South', slug: 'acme-south', group_name: 'Acme Auto Group' } });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.data.group.name, 'Acme Auto Group'); assert.equal(r.data.url, 'https://turaslubtha.com/acme-south');
  const go = new URL(r.data.go); assert.equal(go.pathname, '/acme-south/auth/handoff');
  const landed = await call(SITE, `/acme-south/auth/handoff${go.search}`);
  assert.equal(landed.location, '/acme-south/'); south = landed.cookie;
  assert.equal((await call(SITE, '/acme-south/', { cookie: south })).location, '/acme-south/setup', 'the new location starts on Setup');
  const me = (await call(SITE, '/acme-south/api/me', { cookie: south })).data;
  assert.deepEqual([me.user.email, me.user.role, me.user.super_admin], ['gia@acme.test', 'admin', true]);
  assert.equal(me.settings.brand_color, '#0f766e', 'it looks like the first location');
  assert.equal(me.settings.dealer_name, 'Acme South');
  assert.equal(site.businesses.getPlan('acme-south').tier, 'free', 'a new location starts on Free');
  const fin = await call(SITE, '/acme-south/api/setup', { cookie: south, body: { ...SETUP, dealer_name: 'Acme South', dealer_address: '9 South St, Loveland, CO' } });
  assert.equal(fin.status, 200, fin.text);
  // Its own space: North's staff and rides aren't there.
  await call(SITE, '/acme-north/api/users', { cookie: north, body: { name: 'Ned North', email: 'ned@acme.test', role: 'driver', password: 'driver-pass-1' } });
  const southStaff = (await call(SITE, '/acme-south/api/users', { cookie: south })).data.users.map((u) => u.email);
  assert.deepEqual(southStaff, ['gia@acme.test']);
  assert.equal((await call(SITE, '/acme-north/api/group/locations', { cookie: north, body: { name: 'Dup', slug: 'acme-south' } })).status, 400, 'names are taken once');
});

test('one sign-in: people with an account at both move between locations; others can’t', async () => {
  const me = (await call(SITE, '/acme-north/api/me', { cookie: north })).data;
  assert.deepEqual(me.group, { id: me.group.id, name: 'Acme Auto Group', count: 2, can_switch: 1 });
  const g = (await call(SITE, '/acme-north/api/group', { cookie: north })).data.group;
  assert.deepEqual(g.locations.map((l) => [l.slug, l.name, l.here, l.can_open]), [['acme-north', 'Acme North', true, false], ['acme-south', 'Acme South', false, true]]);
  assert.equal(g.locations[1].url, 'https://turaslubtha.com/acme-south');
  const open = await call(SITE, '/acme-north/api/group/open', { cookie: north, body: { slug: 'acme-south' } });
  const go = new URL(open.data.go);
  const landed = await call(SITE, `/acme-south/auth/handoff${go.search}`);
  assert.equal((await call(SITE, '/acme-south/api/me', { cookie: landed.cookie })).data.user.email, 'gia@acme.test');
  assert.equal((await call(SITE, `/acme-south/auth/handoff${go.search}`)).location, '/acme-south/login?expired=1', 'used once');
  // Ned drives at North only.
  const ned = (await call(SITE, '/acme-north/api/login', { body: { email: 'ned@acme.test', password: 'driver-pass-1' } })).cookie;
  assert.equal((await call(SITE, '/acme-north/api/me', { cookie: ned })).data.group.can_switch, 0, 'no switcher for Ned');
  const ng = (await call(SITE, '/acme-north/api/group', { cookie: ned })).data.group;
  assert.equal(ng.locations.find((l) => l.slug === 'acme-south').can_open, false);
  assert.equal((await call(SITE, '/acme-north/api/group/open', { cookie: ned, body: { slug: 'acme-south' } })).status, 403);
  assert.equal((await call(SITE, '/acme-north/api/group/locations', { cookie: ned, body: { name: 'X', slug: 'acme-x' } })).status, 403, 'only managers add locations');
  assert.equal((await call(SITE, '/acme-north/api/group', { cookie: ned, method: 'PATCH', body: { name: 'Mine' } })).status, 403);
  // A business outside the group can't reach in, even with the same person.
  const east = await newBusiness('east-auto', 'East Auto', 'gia@acme.test');
  assert.equal((await call(SITE, '/east-auto/api/group/open', { cookie: east, body: { slug: 'acme-north' } })).status, 403);
  assert.equal((await call(SITE, '/acme-north/api/group/open', { cookie: north, body: { slug: 'east-auto' } })).status, 403);
  assert.equal((await call(SITE, '/east-auto/api/group', { cookie: east })).data.group, null);
});

test('the group overview: every location the person manages, side by side', async () => {
  const at = new Date(Date.now() - 30 * 60000).toISOString();
  await call(SITE, '/acme-north/api/rides', { cookie: north, body: { type: 'pickup', customer_name: 'Lee Late', address: '5 Elm St', scheduled_at: at } });
  await call(SITE, '/acme-north/api/rides', { cookie: north, body: { type: 'pickup', customer_name: 'Sue Soon', address: '6 Elm St', scheduled_at: new Date(Date.now() + 20 * 60000).toISOString() } });
  const o = (await call(SITE, '/acme-north/api/group/overview', { cookie: north })).data.group;
  assert.equal(o.name, 'Acme Auto Group');
  const n = o.locations.find((l) => l.slug === 'acme-north'); const s = o.locations.find((l) => l.slug === 'acme-south');
  assert.ok(n.here); assert.equal(n.stats.open, 2); assert.equal(n.stats.late, 1);
  assert.equal(s.stats.open, 0); assert.equal(s.url, 'https://turaslubtha.com/acme-south');
  assert.equal((await call(SITE, '/acme-north/api/group', { cookie: north, method: 'PATCH', body: { name: 'Acme Motors' } })).data.group.name, 'Acme Motors');
  assert.equal((await call(SITE, '/acme-south/api/me', { cookie: south })).data.group.name, 'Acme Motors', 'one name for the whole group');
  // The owner's Server page shows the group.
  const list = (await call(HOME, '/api/server/businesses', { cookie: boss })).data.businesses;
  assert.equal(list.find((b) => b.slug === 'acme-south').group.name, 'Acme Motors');
  assert.equal(list.find((b) => b.slug === 'east-auto').group, null);
});
