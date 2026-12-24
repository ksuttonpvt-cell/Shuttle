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
// A time n minutes from now (negative: ago) that stays on today in Denver, so the test passes near midnight too.
const sameDay = (n) => {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Denver', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(new Date());
  const m = Number(p.find((x) => x.type === 'hour').value) * 60 + Number(p.find((x) => x.type === 'minute').value);
  const k = n < 0 ? -Math.min(-n, Math.max(1, m - 1)) : Math.min(n, Math.max(1, 1438 - m));
  return new Date(Date.now() + k * 60000).toISOString();
};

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
  const at = sameDay(-30);
  await call(SITE, '/acme-north/api/rides', { cookie: north, body: { type: 'pickup', customer_name: 'Lee Late', address: '5 Elm St', scheduled_at: at } });
  await call(SITE, '/acme-north/api/rides', { cookie: north, body: { type: 'pickup', customer_name: 'Sue Soon', address: '6 Elm St', scheduled_at: sameDay(20) } });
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

test('help between locations: North asks South to take a ride; only South can say yes, and only once', async () => {
  const soon = new Date(Date.now() + 40 * 60000).toISOString();
  const made = (await call(SITE, '/acme-north/api/rides', { cookie: north, body: { type: 'dropoff', customer_name: 'Hana Helped', customer_phone: '(970) 555-0177', address: '12 Oak St', scheduled_at: soon, lang: 'es' } })).data.ride;
  // South hasn't said yes to helping: it isn't offered.
  let h = (await call(SITE, '/acme-north/api/group/help', { cookie: north })).data;
  assert.deepEqual(h.targets, []);
  assert.equal((await call(SITE, '/acme-north/api/group/help', { cookie: north, body: { ride_id: made.id, to: 'acme-south' } })).status, 409);
  await call(SITE, '/acme-south/api/settings', { cookie: south, method: 'PATCH', body: { group_help: '1' } });
  h = (await call(SITE, '/acme-north/api/group/help', { cookie: north })).data;
  assert.deepEqual(h.targets, [{ slug: 'acme-south', name: 'Acme South' }]);
  const ask = await call(SITE, '/acme-north/api/group/help', { cookie: north, body: { ride_id: made.id, to: 'acme-south', note: 'Both our vans are out' } });
  assert.equal(ask.status, 201, ask.text);
  assert.equal((await call(SITE, '/acme-north/api/group/help', { cookie: north, body: { ride_id: made.id, to: 'acme-south' } })).status, 409, 'asked once at a time');
  // South sees a first name and the time, not the phone.
  const inc = (await call(SITE, '/acme-south/api/group/help', { cookie: south })).data.incoming;
  assert.equal(inc.length, 1); assert.equal(inc[0].ride.first_name, 'Hana'); assert.equal(inc[0].from.name, 'Acme North');
  assert.ok(!JSON.stringify(inc).includes('555-0177'), 'no phone before they say yes');
  // Ned (a driver) and East (outside the group) can't answer.
  const ned = (await call(SITE, '/acme-north/api/login', { body: { email: 'ned@acme.test', password: 'driver-pass-1' } })).cookie;
  assert.equal((await call(SITE, '/acme-north/api/group/help', { cookie: ned })).status, 403);
  assert.equal((await call(SITE, `/acme-north/api/group/help/${inc[0].id}/take`, { cookie: north, body: {} })).status, 409, 'the asker can’t take its own');
  const took = await call(SITE, `/acme-south/api/group/help/${inc[0].id}/take`, { cookie: south, body: {} });
  assert.equal(took.status, 200, took.text);
  assert.equal((await call(SITE, `/acme-south/api/group/help/${inc[0].id}/take`, { cookie: south, body: {} })).status, 409, 'taken once');
  // South's board has it, with where North is; North's ride is closed and points on.
  const sr = (await call(SITE, `/acme-south/api/rides/${took.data.ride_id}`, { cookie: south })).data.ride;
  assert.equal(sr.customer_phone, '(970) 555-0177'); assert.equal(sr.help_from, 'Acme North'); assert.equal(sr.help_place, '1 Main St, Loveland, CO');
  assert.match(sr.notes, /Pick them up at Acme North/); assert.equal(sr.lang, 'es'); assert.equal(sr.status, 'requested');
  const nr = (await call(SITE, `/acme-north/api/rides/${made.id}`, { cookie: north })).data.ride;
  assert.equal(nr.status, 'completed'); assert.equal(nr.handed_to, 'Acme South');
  const tr = (await call(SITE, `/acme-north/api/public/track/${made.track_token}`)).data;
  assert.equal(tr.handed.name, 'Acme South'); assert.match(tr.handed.url, /^https:\/\/turaslubtha\.com\/acme-south\/t\//);
  const out = (await call(SITE, '/acme-north/api/group/help', { cookie: north })).data.outgoing;
  assert.equal(out[0].status, 'taken'); assert.equal(out[0].answered_by, 'Gia Group');
  // The details left the directory once it was answered.
  assert.equal(site.businesses.db.prepare('SELECT ride FROM group_help WHERE id = ?').get(inc[0].id).ride, null);
  // Decline and take back.
  const two = (await call(SITE, '/acme-north/api/rides', { cookie: north, body: { type: 'pickup', customer_name: 'Ivo Ito', address: '14 Oak St', scheduled_at: soon } })).data.ride;
  const a2 = (await call(SITE, '/acme-north/api/group/help', { cookie: north, body: { ride_id: two.id, to: 'acme-south' } })).data.help;
  assert.equal((await call(SITE, `/acme-south/api/group/help/${a2.id}/decline`, { cookie: south, body: { note: 'We’re full too' } })).status, 200);
  assert.equal((await call(SITE, '/acme-north/api/group/help', { cookie: north })).data.outgoing[0].answer_note, 'We’re full too');
  assert.equal((await call(SITE, `/acme-north/api/rides/${two.id}`, { cookie: north })).data.ride.status, 'requested', 'a no leaves the ride alone');
  const a3 = (await call(SITE, '/acme-north/api/group/help', { cookie: north, body: { ride_id: two.id, to: 'acme-south' } })).data.help;
  assert.equal((await call(SITE, `/acme-north/api/group/help/${a3.id}/withdraw`, { cookie: north, body: {} })).status, 200);
  assert.equal((await call(SITE, `/acme-south/api/group/help/${a3.id}/take`, { cookie: south, body: {} })).status, 409, 'taken back');
});
