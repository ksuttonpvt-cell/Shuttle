process.removeAllListeners('warning');
// Many businesses on one PC, each at its own path: turaslubtha.com/pinevalley. Each gets its own
// separate space, and the shared Turas Lúbtha sign-in takes each person straight to their own.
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
const { createSite, routeOf } = require('../src/frontdoor');
const { checkName, suggestName } = require('../src/businesses');
const { rewrite } = require('../src/pathmount');

const SITE = 'turaslubtha.com';
const HOME = 'shuttle.test'; // the PC's shuttle at its old address

let server; let port; let site; let dataDir; let homeDb;
const posted = []; // what was sent to the owner's Discord
before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-biz-'));
  homeDb = seedTestSite(openDb(path.join(dataDir, 'shuttle.db')));
  ensureAdmin(homeDb, { email: 'boss@home.test', password: 'home-pass-1', name: 'Home Boss' });
  site = createSite({
    db: homeDb, dataDir, domain: SITE, bus: createBus(), openDb, createApp,
    homeOpts: { noTimers: true, superEmail: 'boss@home.test', publicUrl: 'https://shuttle.test', discordFetch: async (url, o) => { posted.push({ url, body: JSON.parse(o.body) }); return { ok: true }; } },
    businessOpts: () => ({ noTimers: true }),
    homeUrl: () => 'https://shuttle.test',
  });
  await new Promise((r) => { server = http.createServer(site.handler).listen(0, r); });
  port = server.address().port;
});
after(() => { server.close(); site.businesses.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

// fetch() won't send a made-up Host header, so ask with http.request. Visitors come over https.
function call(host, p, { body, cookie, method } = {}) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request({ host: '127.0.0.1', port, path: p, method: method || (data ? 'POST' : 'GET'),
      headers: { Host: host, 'CF-Visitor': '{"scheme":"https"}', ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), ...(cookie ? { Cookie: cookie } : {}) } }, (res) => {
      let text = ''; res.setEncoding('utf8'); res.on('data', (d) => { text += d; });
      res.on('end', () => {
        let json = null; try { json = JSON.parse(text); } catch { /* page */ }
        const raw = (res.headers['set-cookie'] || []).find((c) => /^sid=[^;]+/.test(c));
        resolve({ status: res.statusCode, data: json, text, location: res.headers.location, cookie: raw && raw.split(';')[0], rawCookie: raw, headers: res.headers });
      });
    });
    req.on('error', reject); if (data) req.write(data); req.end();
  });
}
const signIn = async (host, prefix, email, password) => (await call(host, `${prefix}/api/login`, { body: { email, password } })).cookie;
const SETUP = { business_type: 'shuttle', dealer_phone: '(970) 555-0100', place_word: 'dealership', dealer_address: '1 Main St, Loveland, CO', dealer_lat: 40.39, dealer_lng: -105.07, timezone: 'America/Denver', brand_color: '#6d28d9', brand_dark: '#1e1b4b' };

test('names: the rules, the suggestion, and website pages that can’t be taken', () => {
  assert.equal(suggestName('Pine Valley Auto & Tire'), 'pinevalleyautoandtire');
  assert.equal(checkName('pine-valley').slug, 'pine-valley');
  for (const bad of ['', 'a', '-pine', 'pine-', 'pine valley', 'pine.valley', 'app', 'www', 'website', 'signin', 'privacy', 'terms', 'css', 'img', 'x'.repeat(33)]) assert.ok(checkName(bad).error, bad);
  assert.deepEqual(routeOf('pinevalley.turaslubtha.com', SITE), { slug: 'pinevalley' }, 'name.turaslubtha.com still works too');
});

test('pages under a path keep every link, picture and request under that path', () => {
  const html = rewrite('<html><head><title>x</title></head><body><a href="/admin">A</a><img src="/brand/logo"><a href="https://x.test/y">B</a><a href="//cdn.test/z">C</a><form action="/api/login"></form><a href="/pv/driver">D</a></body></html>', '/pv', 'text/html');
  assert.match(html, /<head><script>\(function\(\)\{var B="\/pv"/, 'the helper script runs first');
  assert.match(html, /href="\/pv\/admin"/);
  assert.match(html, /src="\/pv\/brand\/logo"/);
  assert.match(html, /action="\/pv\/api\/login"/);
  assert.match(html, /href="https:\/\/x\.test\/y"/, 'other sites untouched');
  assert.match(html, /href="\/\/cdn\.test\/z"/);
  assert.match(html, /href="\/pv\/driver"/, 'never doubled');
  assert.equal(rewrite('a{background:url(/img/a.png)} b{src:url("/f.woff2")}', '/pv', 'text/css'), 'a{background:url(/pv/img/a.png)} b{src:url("/pv/f.woff2")}');
  assert.equal(rewrite('{"start_url": "/driver", "scope": "/", "icons": [{"src": "/i.png"}]}', '/pv', 'application/manifest+json'), '{"start_url": "/pv/driver", "scope": "/pv/", "icons": [{"src": "/pv/i.png"}]}');
});

test('a super admin adds a business: it gets its own empty space at turaslubtha.com/<name>', async () => {
  const boss = await signIn(HOME, '', 'boss@home.test', 'home-pass-1');
  assert.ok(boss);
  assert.equal((await call(HOME, '/api/server/businesses', { body: { name: 'X', slug: 'xx' } })).status, 401, 'only super admins');
  const made = await call(HOME, '/api/server/businesses', { cookie: boss, body: { name: 'Pine Valley Auto', slug: 'PineValley' } });
  assert.equal(made.status, 201, made.text);
  const b = made.data.business;
  assert.deepEqual([b.slug, b.url, b.setup_done], ['pinevalley', 'https://turaslubtha.com/pinevalley', false]);
  assert.match(b.setup_url, /^https:\/\/turaslubtha\.com\/pinevalley\/setup\?code=[A-Z0-9x]{4}-[A-Z0-9x]{4}$/i);
  assert.ok(fs.existsSync(path.join(dataDir, 'businesses', 'pinevalley', 'shuttle.db')), 'its own database file');
  assert.equal((await call(HOME, '/api/server/businesses', { cookie: boss, body: { name: 'Again', slug: 'pinevalley' } })).status, 400, 'taken');
  assert.equal((await call(HOME, '/api/server/businesses', { cookie: boss, body: { name: 'Page', slug: 'privacy' } })).status, 400, 'a website page');
  const list = (await call(HOME, '/api/server/businesses', { cookie: boss })).data;
  assert.equal(list.signin_url, 'https://turaslubtha.com/signin');
  assert.deepEqual(list.businesses.map((x) => [x.slug, x.name]), [['pinevalley', 'Pine Valley Auto']]);

  // Its owner opens the setup link: a brand-new site, with the name filled in.
  assert.equal((await call(SITE, '/pinevalley')).location, '/pinevalley/', 'adds the slash');
  assert.equal((await call(SITE, '/PineValley/login')).location, '/pinevalley/login', 'any capitals');
  assert.equal((await call(SITE, '/pinevalley/')).location, '/pinevalley/setup');
  const setupPage = await call(SITE, '/pinevalley/setup');
  assert.equal(setupPage.status, 200);
  assert.match(setupPage.text, /var B="\/pinevalley"/);
  assert.match(setupPage.text, /src="\/pinevalley\/js\/common\.js/);
  assert.doesNotMatch(setupPage.text, /src="\/js\//, 'no link escapes the path');
  const info = (await call(SITE, '/pinevalley/api/setup')).data;
  assert.deepEqual([info.done, info.need_admin, info.values.dealer_name], [false, true, 'Pine Valley Auto']);
  const code = new URL(b.setup_url).searchParams.get('code');
  const admin = { first_name: 'Pat', last_name: 'Owner', email: 'pat@pinevalley.test', password: 'pine-pass-1' };
  const done = await call(SITE, '/pinevalley/api/setup', { body: { ...SETUP, dealer_name: 'Pine Valley Auto', code, admin } });
  assert.equal(done.status, 200, done.text);
  assert.match(done.rawCookie, /; Path=\/pinevalley(;|$)/, 'its sign-in stays with its own path');
  const me = (await call(SITE, '/pinevalley/api/me', { cookie: done.cookie })).data;
  assert.deepEqual([me.user.email, me.user.role, me.user.super_admin, me.user.owner], ['pat@pinevalley.test', 'admin', true, false], 'the person who sets up a business is its super admin, never the PC owner');
  assert.equal(me.base_url, 'https://turaslubtha.com/pinevalley', 'its links and QR codes use its path');
  assert.equal((await call(SITE, '/pinevalley/api/server/status', { cookie: done.cookie })).status, 403, 'no Server page');
  assert.equal((await call(SITE, '/pinevalley/api/site-url', { cookie: done.cookie })).status, 403, 'no web address setting');
  // Redirects stay inside the path: signed out, its front page goes to its own sign-in.
  assert.equal((await call(SITE, '/pinevalley/')).location, '/pinevalley/login');
  // The owner sees how many people the business has (counts only).
  const people = (await call(HOME, '/api/server/businesses', { cookie: boss })).data.businesses[0].people;
  const usage = (await call(HOME, '/api/server/businesses', { cookie: boss })).data.businesses[0].usage;
  assert.deepEqual([usage.rides_week, usage.rides_total, usage.last_ride, usage.vans, usage.switched_on], [0, 0, null, 0, []], 'the owner sees how much each business uses it');
  assert.deepEqual([people.active, people.managers, people.drivers, people.rides_30d], [1, 1, 0, 0]);
  assert.equal((await call(HOME, '/api/server/businesses', { cookie: boss })).data.home.people.managers, 1, 'and for this shuttle');
  const manifest = await call(SITE, '/pinevalley/manifest.webmanifest');
  assert.match(manifest.text, /"start_url"\s*:\s*"\/pinevalley\//);
});

test('each business is separate: accounts and data never cross over', async () => {
  assert.equal((await call(SITE, '/pinevalley/api/login', { body: { email: 'boss@home.test', password: 'home-pass-1' } })).status, 401);
  assert.equal((await call(HOME, '/api/login', { body: { email: 'pat@pinevalley.test', password: 'pine-pass-1' } })).status, 401);
  const pat = await signIn(SITE, '/pinevalley', 'pat@pinevalley.test', 'pine-pass-1');
  const boss = await signIn(SITE, '/shuttle', 'boss@home.test', 'home-pass-1');
  assert.equal((await call(SITE, '/shuttle/api/me', { cookie: pat })).data.user, null);
  assert.equal((await call(SITE, '/pinevalley/api/me', { cookie: boss })).data.user, null);
  const staffAt = async (p, c) => (await call(SITE, `${p}/api/users`, { cookie: c })).data.users.map((u) => u.email).sort();
  assert.deepEqual(await staffAt('/pinevalley', pat), ['pat@pinevalley.test']);
  // A business under turaslubtha.com/<name> is never listed by search engines; the website is.
  assert.equal((await call(SITE, '/pinevalley/login')).headers['x-robots-tag'], 'noindex, nofollow');
  assert.equal((await call(SITE, '/')).headers['x-robots-tag'], undefined);
  assert.equal((await call(`app.${SITE}`, '/')).headers['x-robots-tag'], 'noindex, nofollow', 'the shared sign-in');
  assert.ok(!(await staffAt('/shuttle', boss)).includes('pat@pinevalley.test'));
  assert.equal(site.businesses.load('pinevalley').db.prepare("SELECT value FROM settings WHERE key = 'dealer_name'").get().value, 'Pine Valley Auto');
  assert.equal(homeDb.prepare("SELECT value FROM settings WHERE key = 'dealer_name'").get().value, 'Corwin Toyota of Boulder');
});

test('the shared sign-in takes you straight into your own business, once', async () => {
  const page = await call(SITE, '/signin');
  assert.equal(page.status, 200);
  assert.match(page.text, /api\/frontdoor\/signin/);
  const r = await call(SITE, '/api/frontdoor/signin', { body: { email: 'PAT@pinevalley.test', password: 'pine-pass-1' } });
  assert.equal(r.status, 200, r.text);
  const go = new URL(r.data.go);
  assert.equal(`${go.origin}${go.pathname}`, 'https://turaslubtha.com/pinevalley/auth/handoff');
  // The pass only works at Pine Valley…
  assert.equal((await call(SITE, `/shuttle/auth/handoff${go.search}`)).location, '/shuttle/login?expired=1');
  // …and that try used it up, so ask again.
  const r2 = await call(SITE, '/api/frontdoor/signin', { body: { email: 'pat@pinevalley.test', password: 'pine-pass-1' } });
  const go2 = new URL(r2.data.go);
  const landed = await call(SITE, `/pinevalley/auth/handoff${go2.search}`);
  assert.equal(landed.location, '/pinevalley/');
  assert.match(landed.rawCookie, /; Path=\/pinevalley(;|$)/);
  assert.equal((await call(SITE, '/pinevalley/api/me', { cookie: landed.cookie })).data.user.email, 'pat@pinevalley.test');
  assert.equal((await call(SITE, `/pinevalley/auth/handoff${go2.search}`)).location, '/pinevalley/login?expired=1', 'used once only');
  // This PC's own shuttle is at turaslubtha.com/shuttle.
  const home = await call(SITE, '/api/frontdoor/signin', { body: { email: 'boss@home.test', password: 'home-pass-1' } });
  assert.match(home.data.go, /^https:\/\/turaslubtha\.com\/shuttle\/auth\/handoff\?t=/);
  assert.equal((await call(SITE, `/shuttle/auth/handoff${new URL(home.data.go).search}`)).location, '/shuttle/');
});

test('the shared sign-in never says which emails or businesses exist', async () => {
  const wrongPw = await call(SITE, '/api/frontdoor/signin', { body: { email: 'pat@pinevalley.test', password: 'nope-nope-1' } });
  const noEmail = await call(SITE, '/api/frontdoor/signin', { body: { email: 'nobody@nowhere.test', password: 'nope-nope-1' } });
  assert.deepEqual([wrongPw.status, noEmail.status], [401, 401]);
  assert.equal(wrongPw.data.error, noEmail.data.error);
  assert.equal((await call(SITE, '/api/frontdoor/signin', { body: { email: 'x@y.test' } })).status, 400);
  // The Spanish sign-in page hears it in Spanish (and still says nothing about who exists).
  const es = await call(SITE, '/api/frontdoor/signin', { body: { email: 'nobody@nowhere.test', password: 'nope-nope-1', lang: 'es' } });
  assert.equal(es.status, 401); assert.match(es.data.error, /correo o la contraseña no son correctos/);
  for (let i = 0; i < 10; i++) await call(SITE, '/api/frontdoor/signin', { body: { email: 'guess@me.test', password: `wrong-${i}-pass` } });
  assert.equal((await call(SITE, '/api/frontdoor/signin', { body: { email: 'guess@me.test', password: 'wrong-x-pass' } })).status, 429);
});

test('someone at two businesses picks which one', async () => {
  const boss = await signIn(HOME, '', 'boss@home.test', 'home-pass-1');
  const made = await call(HOME, '/api/server/businesses', { cookie: boss, body: { name: 'Lakeside Hotel', slug: 'lakeside' } });
  const code = new URL(made.data.business.setup_url).searchParams.get('code');
  const admin = { first_name: 'Pat', last_name: 'Owner', email: 'pat@pinevalley.test', password: 'pine-pass-1' };
  assert.equal((await call(SITE, '/lakeside/api/setup', { body: { ...SETUP, dealer_name: 'Lakeside Hotel', code, admin } })).status, 200);
  const r = await call(SITE, '/api/frontdoor/signin', { body: { email: 'pat@pinevalley.test', password: 'pine-pass-1' } });
  assert.deepEqual(r.data.choose.map((c) => c.name).sort(), ['Lakeside Hotel', 'Pine Valley Auto']);
  for (const c of r.data.choose) assert.match(c.url, /^https:\/\/turaslubtha\.com\/(pinevalley|lakeside)\/auth\/handoff\?t=/);
});

test('a paused business is closed until it is turned back on; the website carries on', async () => {
  const boss = await signIn(HOME, '', 'boss@home.test', 'home-pass-1');
  assert.equal((await call(HOME, '/api/server/businesses/lakeside/pause', { cookie: boss, body: { paused: true } })).data.business.paused, true);
  const closed = await call(SITE, '/lakeside/login');
  assert.equal(closed.status, 503);
  assert.match(closed.text, /paused/i);
  const r = await call(SITE, '/api/frontdoor/signin', { body: { email: 'pat@pinevalley.test', password: 'pine-pass-1' } });
  assert.match(r.data.go, /\/pinevalley\//);
  await call(HOME, '/api/server/businesses/lakeside/pause', { cookie: boss, body: { paused: false } });
  assert.equal((await call(SITE, '/lakeside/login')).status, 200);
  // Anything else on turaslubtha.com is the website, as before.
  assert.match((await call(SITE, '/')).text, /Run your customer shuttle from/);
  assert.equal((await call(SITE, '/nobody/')).status, 404);
  assert.equal((await call(HOME, '/login')).status, 200, 'the old address still works');
});

test('this shuttle is at turaslubtha.com/shuttle, and can be renamed', async () => {
  assert.equal(site.businesses.getMeta('home_slug'), 'shuttle', 'the default name');
  const boss = await signIn(SITE, '/shuttle', 'boss@home.test', 'home-pass-1');
  assert.ok(boss, 'signs in at turaslubtha.com/shuttle');
  assert.equal((await call(SITE, '/shuttle/api/me', { cookie: boss })).data.base_url, 'https://turaslubtha.com/shuttle', 'links use the new address');
  for (const bad of ['pinevalley', 'app', 'signin', 'x']) assert.equal((await call(SITE, '/shuttle/api/server/businesses/home', { cookie: boss, body: { slug: bad } })).status, 400, bad);
  const set = await call(SITE, '/shuttle/api/server/businesses/home', { cookie: boss, body: { slug: 'Hometown' } });
  assert.deepEqual([set.data.home.slug, set.data.home.url], ['hometown', 'https://turaslubtha.com/hometown']);
  assert.equal((await call(SITE, '/hometown/login')).status, 200);
  assert.equal((await call(SITE, '/shuttle/login')).status, 404, 'the old name is free again');
  assert.equal((await call(HOME, '/api/server/businesses', { cookie: await signIn(HOME, '', 'boss@home.test', 'home-pass-1'), body: { name: 'Copycat', slug: 'hometown' } })).status, 400);
  // New links and QR codes: switch to the new address, and back.
  const boss2 = await signIn(HOME, '', 'boss@home.test', 'home-pass-1');
  assert.equal((await call(HOME, '/api/server/businesses/home/links', { cookie: boss2, body: { use: true } })).data.home.links_use_it, true);
  assert.equal(homeDb.prepare("SELECT value FROM settings WHERE key = 'site_url'").get().value, 'https://turaslubtha.com/hometown');
  await call(HOME, '/api/server/businesses/home/links', { cookie: boss2, body: { use: false } });
  assert.equal(homeDb.prepare("SELECT value FROM settings WHERE key = 'site_url'").get().value, 'https://shuttle.test');
  const pat = await signIn(SITE, '/pinevalley', 'pat@pinevalley.test', 'pine-pass-1');
  assert.equal((await call(SITE, '/pinevalley/api/server/businesses/home', { cookie: pat, body: { slug: 'mine' } })).status, 403);
});

test('“Book a demo” on the website: saved for super admins, safe from robots', async () => {
  const page = await call(SITE, '/demo');
  assert.equal(page.status, 200);
  assert.match(page.text, /api\/frontdoor\/demo/);
  assert.match((await call(SITE, '/')).text, /href="demo\.html"/, 'the home page links to it');
  const good = { name: 'Riley Buyer', business: 'Lakeview Motors', email: 'riley@lakeview.test', phone: '(555) 010-2000', kind: 'dealership', vans: '2-3', best_time: 'mornings', message: 'Two vans, busy Mondays.' };
  assert.equal((await call(SITE, '/api/frontdoor/demo', { body: { ...good, email: 'nope' } })).status, 400);
  assert.equal((await call(SITE, '/api/frontdoor/demo', { body: { ...good, business: '' } })).status, 400);
  const ok = await call(SITE, '/api/frontdoor/demo', { body: { ...good, kind: 'spaceship', vans: '99' } });
  assert.deepEqual([ok.status, ok.data], [200, { ok: true }]);
  // A robot that fills the hidden field is told "thanks" but nothing is saved.
  assert.equal((await call(SITE, '/api/frontdoor/demo', { body: { ...good, name: 'Bot', company_website: 'http://spam.test' } })).status, 200);
  const boss = await signIn(HOME, '', 'boss@home.test', 'home-pass-1');
  const list = (await call(HOME, '/api/server/demos', { cookie: boss })).data;
  assert.equal(list.new, 1);
  assert.equal(list.demos.length, 1);
  const r = list.demos[0];
  assert.deepEqual([r.name, r.business, r.email, r.kind, r.vans, r.status], ['Riley Buyer', 'Lakeview Motors', 'riley@lakeview.test', 'other', null, 'new'], 'unknown choices are cleaned up');
  assert.equal((await call(HOME, `/api/server/demos/${r.id}`, { cookie: boss, body: { status: 'contacted' } })).status, 200);
  assert.equal((await call(HOME, '/api/server/demos', { cookie: boss })).data.new, 0);
  // Business owners never see them.
  const pat = await signIn(SITE, '/pinevalley', 'pat@pinevalley.test', 'pine-pass-1');
  assert.equal((await call(SITE, '/pinevalley/api/server/demos', { cookie: pat })).status, 403);
  assert.equal((await call(HOME, `/api/server/demos/${r.id}`, { cookie: boss, method: 'DELETE' })).status, 200);
  assert.equal((await call(HOME, '/api/server/demos', { cookie: boss })).data.demos.length, 0);
  // Too many from one address.
  for (let i = 0; i < 6; i++) await call(SITE, '/api/frontdoor/demo', { body: { ...good, name: `Again ${i}` } });
  assert.equal((await call(SITE, '/api/frontdoor/demo', { body: good })).status, 429);
});

test('Prospects: demo requests land there, calls and notes go in the history, owners only', async () => {
  const boss = await signIn(HOME, '', 'boss@home.test', 'home-pass-1');
  const P = '/api/server/prospects';
  let d = (await call(HOME, P, { cookie: boss })).data;
  const fromDemo = d.prospects.find((p) => p.email === 'riley@lakeview.test');
  assert.ok(fromDemo, 'the demo request from the website is a prospect');
  assert.deepEqual([fromDemo.business, fromDemo.contact, fromDemo.stage, fromDemo.source], ['Lakeview Motors', 'Riley Buyer', 'new', 'Demo request']);
  // The same email asking again joins the same prospect.
  await call(SITE, '/api/frontdoor/demo', { body: { name: 'Riley Buyer', business: 'Lakeview Motors', email: 'RILEY@lakeview.test', message: 'Still interested.' } });
  d = (await call(HOME, P, { cookie: boss })).data;
  assert.equal(d.prospects.filter((p) => /riley@lakeview/i.test(p.email || '')).length, 1);
  // Add one by hand; bad input is refused.
  assert.equal((await call(HOME, P, { cookie: boss, body: { business: '' } })).status, 400);
  assert.equal((await call(HOME, P, { cookie: boss, body: { business: 'X', email: 'nope' } })).status, 400);
  assert.equal((await call(HOME, P, { cookie: boss, body: { business: 'X', follow_up: '2026-02-31' } })).status, 400);
  const add = await call(HOME, P, { cookie: boss, body: { business: 'Ridge Body Shop', contact: 'Sam', phone: '555-0101', kind: 'body_shop', source: 'Walk-in' } });
  assert.equal(add.status, 200);
  const id = add.data.prospect.id;
  // A call moves a new prospect to Contacted and sets the next follow-up.
  const logged = await call(HOME, `${P}/${id}/log`, { cookie: boss, body: { kind: 'call', text: 'Wants pricing for 2 vans.', follow_up: '2026-01-05' } });
  assert.equal(logged.status, 200);
  assert.deepEqual([logged.data.prospect.stage, logged.data.prospect.follow_up], ['contacted', '2026-01-05']);
  assert.ok(logged.data.prospect.last_touch);
  assert.ok(logged.data.log.some((l) => l.kind === 'call' && /pricing/.test(l.text)));
  assert.ok(logged.data.log.some((l) => l.kind === 'stage' && /New → Contacted/.test(l.text)));
  assert.equal((await call(HOME, `${P}/${id}/log`, { cookie: boss, body: { kind: 'note', text: '' } })).status, 400);
  assert.equal((await call(HOME, `${P}/${id}/log`, { cookie: boss, body: { kind: 'fax', text: 'x' } })).status, 400);
  // Edit: stage and details; an unknown shuttle is refused.
  assert.equal((await call(HOME, `${P}/${id}`, { cookie: boss, method: 'PUT', body: { stage: 'maybe' } })).status, 400);
  assert.equal((await call(HOME, `${P}/${id}`, { cookie: boss, method: 'PUT', body: { slug: 'nobody-here' } })).status, 400);
  const ed = await call(HOME, `${P}/${id}`, { cookie: boss, method: 'PUT', body: { stage: 'demo', city: 'Boulder', about: 'Owner is Pat.' } });
  assert.deepEqual([ed.data.prospect.stage, ed.data.prospect.city, ed.data.prospect.about], ['demo', 'Boulder', 'Owner is Pat.']);
  // Spreadsheet download, with formula-looking cells made safe.
  await call(HOME, `${P}/${id}`, { cookie: boss, method: 'PUT', body: { about: '=HYPERLINK("x")' } });
  const csv = await call(HOME, `${P}.csv`, { cookie: boss });
  assert.equal(csv.status, 200);
  assert.match(csv.text, /^business,contact/);
  assert.match(csv.text, /Ridge Body Shop,Sam/);
  assert.match(csv.text, /'=HYPERLINK/);
  // Business owners can't see or change them.
  const pat = await signIn(SITE, '/pinevalley', 'pat@pinevalley.test', 'pine-pass-1');
  assert.ok([403, 404].includes((await call(SITE, `/pinevalley${P}`, { cookie: pat })).status));
  // Delete.
  assert.equal((await call(HOME, `${P}/${id}`, { cookie: boss, method: 'DELETE' })).status, 200);
  assert.equal((await call(HOME, `${P}/${id}`, { cookie: boss })).status, 404);
});

test('the owner sets each business up: starting settings, features and limits', async () => {
  const boss = await signIn(HOME, '', 'boss@home.test', 'home-pass-1');
  // Starting settings and a plan, chosen when the business is added.
  const made = await call(HOME, '/api/server/businesses', { cookie: boss, body: {
    name: 'Harbor Hotel', slug: 'harbor',
    settings: { business_type: 'shuttle', place_word: 'hotel', timezone: 'America/Chicago', brand_color: '#0d9488' },
    plan: { features: { reports: false, bdc: false }, limits: { max_drivers: 1, max_vans: 1 } },
  } });
  assert.equal(made.status, 201, made.text);
  assert.deepEqual(made.data.business.plan.features.reports, false);
  assert.deepEqual(made.data.business.plan.limits, { max_drivers: 1, max_vans: 1 });
  const setup = (await call(SITE, '/harbor/api/setup')).data.values;
  assert.deepEqual([setup.business_type, setup.place_word, setup.timezone, setup.brand_color, setup.dealer_name], ['shuttle', 'hotel', 'America/Chicago', '#0d9488', 'Harbor Hotel'], 'their Setup page starts with the owner’s choices');
  const code = new URL(made.data.business.setup_url).searchParams.get('code');
  const done = await call(SITE, '/harbor/api/setup', { body: { ...SETUP, business_type: 'shuttle', place_word: 'hotel', dealer_name: 'Harbor Hotel', code, admin: { first_name: 'Hal', last_name: 'Harbor', email: 'hal@harbor.test', password: 'harbor-pass-1' } } });
  const hal = done.cookie;

  // Features that are off are gone for them: from their settings and from the server.
  assert.equal((await call(SITE, '/harbor/api/me', { cookie: hal })).data.settings.features.reports, false);
  const noReports = await call(SITE, '/harbor/api/reports', { cookie: hal });
  assert.equal(noReports.status, 403);
  assert.equal(noReports.data.upgrade, 'f-reports', 'not in the plan: the page offers to add it');
  assert.equal((await call(SITE, '/harbor/bdc')).status, 404);
  assert.equal((await call(SITE, '/harbor/api/bdc/stats', { cookie: hal })).status, 403, 'the BDC numbers go with the BDC page');
  assert.equal((await call(SITE, '/harbor/api/users', { cookie: hal, body: { first_name: 'Bea', last_name: 'Desk', email: 'bea@harbor.test', roles: ['bdc'], password: 'password123' } })).status, 400);
  assert.equal((await call(SITE, '/harbor/request')).status, 200, 'what is on stays on');
  // Limits: one driver, one van.
  assert.equal((await call(SITE, '/harbor/api/users', { cookie: hal, body: { first_name: 'Dee', last_name: 'One', email: 'dee@harbor.test', roles: ['driver'], password: 'password123' } })).status, 201);
  const second = await call(SITE, '/harbor/api/users', { cookie: hal, body: { first_name: 'Dan', last_name: 'Two', email: 'dan@harbor.test', roles: ['driver'], password: 'password123' } });
  assert.equal(second.status, 400);
  assert.match(second.data.error, /room for 1 driver/);
  assert.equal(second.data.upgrade, 'drivers', 'the page offers the way up');
  assert.equal((await call(SITE, '/harbor/api/vehicles', { cookie: hal, body: { name: 'Van 1', seats: 7 } })).status, 201);
  const van2 = await call(SITE, '/harbor/api/vehicles', { cookie: hal, body: { name: 'Van 2', seats: 7 } });
  assert.equal(van2.status, 400); assert.equal(van2.data.upgrade, 'vans');
  assert.equal((await call(SITE, '/harbor/api/vehicles', { cookie: hal, body: { name: 'Loaner', use: 'loaner' } })).status, 201, 'loaners don’t count');

  // The owner changes the plan any time: reports back on, room for more drivers.
  const changed = await call(HOME, '/api/server/businesses/harbor/plan', { cookie: boss, body: { features: { bdc: false }, limits: { max_drivers: 5 } } });
  assert.equal(changed.status, 200);
  assert.equal((await call(SITE, '/harbor/api/reports', { cookie: hal })).status, 200);
  assert.equal((await call(SITE, '/harbor/api/users', { cookie: hal, body: { first_name: 'Dan', last_name: 'Two', email: 'dan@harbor.test', roles: ['driver'], password: 'password123' } })).status, 201);
  assert.equal((await call(SITE, '/harbor/api/server/businesses/harbor/plan', { cookie: hal, body: { features: {} } })).status, 403, 'only the owner changes plans');
});

test('plans, prices and each business switching off what it doesn’t use', async () => {
  const boss = await signIn(HOME, '', 'boss@home.test', 'home-pass-1');
  const hal = await signIn(SITE, '/harbor', 'hal@harbor.test', 'harbor-pass-1');
  // The owner puts Harbor on Starter: reports (free on every plan), no BDC or watch-only links, 2 vans.
  const opts = (await call(HOME, '/api/server/plan-options', { cookie: boss })).data;
  assert.deepEqual(opts.presets.map((p) => p.key), ['free', 'starter', 'dealer', 'group']);
  const put = await call(HOME, '/api/server/businesses/harbor/plan', { cookie: boss, body: { preset: 'starter' } });
  assert.equal(put.status, 200, put.text);
  assert.equal(put.data.plan.tier, 'starter');
  assert.deepEqual(put.data.plan.limits, { max_drivers: 5, max_vans: 2 });
  let s = (await call(SITE, '/harbor/api/me', { cookie: hal })).data.settings;
  assert.equal(s.features.reports, true); assert.equal(s.features.spectate, false); assert.equal(s.plan_features.spectate, false); assert.equal(s.features.request, true);
  const refused = await call(SITE, '/harbor/api/spectate', { cookie: hal });
  assert.equal(refused.status, 403); assert.match(refused.data.error, /plan/);

  // Harbor switches off what it doesn't use. Unknown names are dropped.
  assert.equal((await call(SITE, '/harbor/api/settings', { cookie: hal, method: 'PATCH', body: { features_off: 'request,busy,nonsense' } })).status, 200);
  s = (await call(SITE, '/harbor/api/me', { cookie: hal })).data.settings;
  assert.equal(s.features_off, 'request,busy');
  assert.equal(s.features.request, false); assert.equal(s.plan_features.request, true, 'still in the plan');
  assert.equal((await call(SITE, '/harbor/request')).status, 404);
  const wait = await call(SITE, '/harbor/api/wait', { cookie: hal });
  assert.equal(wait.status, 403); assert.match(wait.data.error, /switched off/);
  assert.ok(s.feature_list.find((f) => f.key === 'bdc').from === 'Dealer', 'the Features page says which plan has it');
  // ...and turns them back on.
  assert.equal((await call(SITE, '/harbor/api/settings', { cookie: hal, method: 'PATCH', body: { features_off: '' } })).status, 200);
  assert.equal((await call(SITE, '/harbor/request')).status, 200);

  // The PC's own shuttle has every feature, and can switch things off too.
  assert.equal((await call(HOME, '/api/settings', { cookie: boss, method: 'PATCH', body: { features_off: ['reports'] } })).status, 200);
  assert.equal((await call(HOME, '/api/reports', { cookie: boss })).status, 403);
  assert.equal((await call(HOME, '/api/me', { cookie: boss })).data.settings.plan_features, null);
  assert.equal((await call(HOME, '/api/settings', { cookie: boss, method: 'PATCH', body: { features_off: '' } })).status, 200);

  // A free trial: the business sees its own plan, days left and what it uses.
  assert.equal((await call(HOME, '/api/server/businesses/harbor/plan', { cookie: boss, body: { preset: 'dealer', trial_days: 14 } })).status, 200);
  const info = (await call(SITE, '/harbor/api/me', { cookie: hal })).data.settings.plan_info;
  assert.deepEqual([info.name, info.trial_days_left, info.limits.max_vans], ['Dealer', 14, 6]);
  assert.equal(info.used.vans, 1, 'loaners don’t count');
  assert.equal((await call(HOME, '/api/me', { cookie: boss })).data.settings.plan_info, null, 'the PC’s own shuttle has no plan');
  assert.equal((await call(SITE, '/api/frontdoor/pricing')).data.trial_days, 14);

  // Prices: the owner sets them; the website reads them.
  let pub = (await call(SITE, '/api/frontdoor/pricing')).data;
  assert.deepEqual(pub.plans.map((p) => [p.key, p.price]), [['free', 0], ['starter', 49], ['dealer', 129], ['group', 249]]);
  assert.equal(pub.show, true);
  assert.equal((await call(HOME, '/api/server/pricing', { cookie: boss, method: 'PUT', body: { prices: { starter: 59 }, extra_van: 10, show: false } })).status, 200);
  pub = (await call(SITE, '/api/frontdoor/pricing')).data;
  assert.equal(pub.plans.find((p) => p.key === 'starter').price, 59);
  assert.deepEqual([pub.extra_van, pub.show], [10, false]);
  assert.equal((await call(SITE, '/harbor/api/server/pricing', { cookie: hal, method: 'PUT', body: { prices: { starter: 1 } } })).status, 403, 'only the owner');

  // The owner shapes the plans too: name, words, features, limits. Businesses on that plan follow.
  const ed = await call(HOME, '/api/server/pricing', { cookie: boss, method: 'PUT', body: { plans: { dealer: { name: 'Pro Store', blurb: 'For busy stores', features: ['reports', 'bdc', 'nonsense'], limits: { max_vans: 9, max_drivers: 0 } } } } });
  assert.equal(ed.status, 200);
  assert.equal(ed.data.pricing.businesses_updated, 1, 'harbor is on Dealer');
  pub = (await call(SITE, '/api/frontdoor/pricing')).data;
  const pro = pub.plans.find((p) => p.key === 'dealer');
  assert.deepEqual([pro.name, pro.blurb, pro.features, pro.limits.max_vans, pro.changed.features], ['Pro Store', 'For busy stores', ['bdc', 'reports'], 9, true]);
  s = (await call(SITE, '/harbor/api/me', { cookie: hal })).data.settings;
  assert.deepEqual([s.plan_info.name, s.plan_info.limits.max_vans, s.plan_features.bdc, s.plan_features.advisor], ['Pro Store', 9, true, false]);
  assert.ok(s.plan_info.trial_days_left > 0, 'their trial keeps running');
  // Kiosks are priced on their own; a plan can include some, and kiosks a business added stay with it.
  await call(HOME, '/api/server/businesses/harbor/plan', { cookie: boss, body: { tier: 'dealer', features: s.plan_features, limits: { max_vans: 9 }, kiosks: 2 } });
  const kp = await call(HOME, '/api/server/pricing', { cookie: boss, method: 'PUT', body: { kiosk_price: 25, plans: { dealer: { kiosks: 1 } } } });
  assert.equal(kp.data.pricing.kiosk_price, 25);
  assert.equal((await call(SITE, '/api/frontdoor/pricing')).data.kiosk_price, 25);
  assert.equal((await call(SITE, '/harbor/api/me', { cookie: hal })).data.settings.plan_info.kiosks, 3, '1 included + 2 they added');
  // Trial off for Dealer: new Dealer businesses start without one.
  await call(HOME, '/api/server/pricing', { cookie: boss, method: 'PUT', body: { plans: { dealer: { trial: false } } } });
  assert.deepEqual((await call(SITE, '/api/frontdoor/pricing')).data.trial_tiers, ['starter']);
  // Back to how it came.
  await call(HOME, '/api/server/pricing', { cookie: boss, method: 'PUT', body: { plans: { dealer: { reset: true } } } });
  pub = (await call(SITE, '/api/frontdoor/pricing')).data;
  assert.deepEqual([pub.plans.find((p) => p.key === 'dealer').name, pub.trial_tiers], ['Dealer', ['starter', 'dealer']]);
  assert.equal((await call(SITE, '/harbor/api/me', { cookie: hal })).data.settings.plan_features.advisor, true, 'harbor follows the reset');
});

test('anyone at any business can message Turas Lúbtha: Server page, Discord and a ping', async () => {
  const boss = await signIn(HOME, '', 'boss@home.test', 'home-pass-1');
  const hal = await signIn(SITE, '/harbor', 'hal@harbor.test', 'harbor-pass-1');
  assert.equal((await call(SITE, '/harbor/api/me', { cookie: hal })).data.settings.support_on, true);
  // The owner sets up Discord: a webhook and their user ID to ping. Bad ones are refused.
  assert.equal((await call(HOME, '/api/server/support/config', { cookie: boss, method: 'PUT', body: { webhook: 'https://example.com/x' } })).status, 400);
  assert.equal((await call(HOME, '/api/server/support/config', { cookie: boss, method: 'PUT', body: { ping: 'me' } })).status, 400);
  const saved = await call(HOME, '/api/server/support/config', { cookie: boss, method: 'PUT', body: { webhook: 'https://discord.com/api/webhooks/123/abc-DEF', ping: '123456789012345678', invite: 'https://discord.gg/turas', email: false } });
  assert.equal(saved.status, 200, saved.text);
  assert.equal(saved.data.config.webhook_set, true);
  assert.ok(!JSON.stringify(saved.data).includes('abc-DEF'), 'the webhook is never sent back');
  assert.equal((await call(SITE, '/harbor/api/me', { cookie: hal })).data.settings.support_invite, 'https://discord.gg/turas');

  // Hal writes in, even though Harbor's Help feature is off.
  assert.equal((await call(SITE, '/harbor/api/settings', { cookie: hal, method: 'PATCH', body: { features_off: 'help' } })).status, 200);
  const sent = await call(SITE, '/harbor/api/support', { cookie: hal, body: { kind: 'problem', message: 'The busy meter looks stuck.', page: '/advisor' } });
  assert.equal(sent.status, 201, sent.text);
  await new Promise((r) => setTimeout(r, 50));
  const hook = posted.find((p) => p.url.endsWith('/123/abc-DEF'));
  assert.ok(hook, 'posted to the owner’s Discord');
  assert.match(hook.body.content, /<@123456789012345678> New message from Harbor Hotel/);
  assert.deepEqual(hook.body.allowed_mentions, { users: ['123456789012345678'] }, 'pings only the owner');
  const list = (await call(HOME, '/api/server/support', { cookie: boss })).data;
  assert.equal(list.new, 1);
  const m = list.messages[0];
  assert.deepEqual([m.business, m.slug, m.from_name, m.from_role, m.kind, m.sent], ['Harbor Hotel', 'harbor', 'Hal Harbor', 'Manager', 'problem', 'Discord']);
  assert.equal((await call(HOME, `/api/server/support/${m.id}`, { cookie: boss, body: { status: 'done' } })).status, 200);
  assert.equal((await call(HOME, '/api/server/support', { cookie: boss })).data.new, 0);
  // Only the owner sees them.
  assert.equal((await call(SITE, '/harbor/api/server/support', { cookie: hal })).status, 403);
  assert.equal((await call(SITE, '/harbor/api/settings', { cookie: hal, method: 'PATCH', body: { features_off: '' } })).status, 200);
});

test('the owner opens any business as hidden Turas Lúbtha support', async () => {
  const boss = await signIn(HOME, '', 'boss@home.test', 'home-pass-1');
  const v = await call(HOME, '/api/server/businesses/harbor/visit', { cookie: boss, body: {} });
  assert.equal(v.status, 200, v.text);
  const u = new URL(v.data.url);
  assert.equal(u.pathname, '/harbor/auth/handoff');
  const landed = await call(SITE, `/harbor/auth/handoff${u.search}`);
  assert.equal(landed.location, '/harbor/');
  const support = landed.cookie;
  const me = (await call(SITE, '/harbor/api/me', { cookie: support })).data.user;
  assert.deepEqual([me.name, me.support, me.role, me.super_admin], ['Turas Lúbtha support', true, 'admin', true], 'full access, marked as support');
  assert.equal((await call(SITE, '/harbor/api/settings', { cookie: support, method: 'PATCH', body: { dealer_phone: '(312) 555-0100' } })).status, 200, 'can fix their settings');
  // Hidden from the business: not in the staff list or counts, can't be changed, can't sign in by password.
  const hal = await signIn(SITE, '/harbor', 'hal@harbor.test', 'harbor-pass-1');
  const staff = (await call(SITE, '/harbor/api/users', { cookie: hal })).data.users.map((x) => x.name);
  assert.ok(!staff.includes('Turas Lúbtha support'));
  assert.equal((await call(SITE, `/harbor/api/users/${me.id}`, { cookie: hal, method: 'PATCH', body: { active: false } })).status, 403);
  assert.equal((await call(SITE, `/harbor/api/users/${me.id}`, { cookie: hal, method: 'DELETE' })).status, 403);
  const people = (await call(HOME, '/api/server/businesses', { cookie: boss })).data.businesses.find((b) => b.slug === 'harbor').people;
  assert.equal(people.managers, 1, 'only Hal');
  assert.equal((await call(SITE, '/api/frontdoor/signin', { body: { email: 'support@turaslubtha.invalid', password: 'anything-1' } })).status, 401);
  // Only the owner can open a business; one that isn't set up yet can't be opened.
  assert.equal((await call(SITE, '/harbor/api/server/businesses/pinevalley/visit', { cookie: hal, body: {} })).status, 403);
  await call(HOME, '/api/server/businesses', { cookie: boss, body: { name: 'Not Ready', slug: 'notready' } });
  assert.equal((await call(HOME, '/api/server/businesses/notready/visit', { cookie: boss, body: {} })).status, 400);
});

test('backup copies: the owner adds places (drive, bucket, sign-in cloud), secrets stay on the server, every database goes to each', async () => {
  const got = new Map();
  const store = http.createServer((req, res) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => { got.set(decodeURIComponent(req.url), Buffer.concat(c)); res.end(); }); });
  await new Promise((r) => store.listen(0, r));
  const endpoint = `http://127.0.0.1:${store.address().port}`;
  const boss = await signIn(HOME, '', 'boss@home.test', 'home-pass-1');
  let d = (await call(HOME, '/api/server/backup-places', { cookie: boss })).data;
  assert.deepEqual(d.places, []);
  assert.ok(d.presets.some((x) => x.id === 'r2') && d.presets.some((x) => x.id === 'b2'), 'ready-made bucket choices');
  assert.deepEqual(d.clouds.map((x) => x.kind), ['dropbox', 'gdrive', 'onedrive']);
  assert.match(d.redirect_uri, /\/api\/server\/backup-places\/oauth\/callback$/);

  // A bucket (tested before it's saved).
  const secret = 'made-up-secret-key-0123456789';
  assert.equal((await call(HOME, '/api/server/backup-places', { cookie: boss, body: { kind: 's3', endpoint, bucket: 'Bad Name', access_key_id: 'AKIDEXAMPLE12345', secret_access_key: secret } })).status, 400);
  const added = await call(HOME, '/api/server/backup-places', { cookie: boss, body: { kind: 's3', preset: 'r2', label: 'R2', endpoint, bucket: 'turas-backups', access_key_id: 'AKIDEXAMPLE12345', secret_access_key: secret } });
  assert.equal(added.status, 201, added.text);
  assert.ok(got.has('/turas-backups/connection-test.txt'));
  assert.ok(!added.text.includes(secret), 'the secret is never sent back');
  // A folder (a second drive).
  const drive = path.join(dataDir, 'usb-drive'); fs.mkdirSync(drive);
  assert.equal((await call(HOME, '/api/server/backup-places', { cookie: boss, body: { kind: 'folder', label: 'USB drive', path: path.join(dataDir, 'not-plugged-in') } })).status, 400);
  assert.equal((await call(HOME, '/api/server/backup-places', { cookie: boss, body: { kind: 'folder', label: 'USB drive', path: drive, keep_days: 14 } })).status, 201);
  // A sign-in cloud: saved, then Connect sends you to sign in.
  const dbx = await call(HOME, '/api/server/backup-places', { cookie: boss, body: { kind: 'dropbox', client_id: 'my-app-key', client_secret: 'my-app-secret' } });
  assert.equal(dbx.status, 201);
  assert.ok(!dbx.text.includes('my-app-secret'));
  const dbxId = dbx.data.added.id;
  assert.equal(dbx.data.added.connected, false);
  const go = await call(HOME, `/api/server/backup-places/${dbxId}/connect`, { cookie: boss, body: {} });
  const u = new URL(go.data.url);
  assert.equal(u.host, 'www.dropbox.com');
  assert.equal(u.searchParams.get('client_id'), 'my-app-key');
  assert.ok(u.searchParams.get('state'));
  // Coming back with a wrong state is refused.
  const cb = await call(HOME, '/api/server/backup-places/oauth/callback?state=nope&code=x', { cookie: boss });
  assert.equal(cb.status, 302); assert.match(decodeURIComponent(cb.location), /backup_err=.*Press Connect again/);
  // Edit: turn the Dropbox place off (not connected, so it would only fail).
  assert.equal((await call(HOME, `/api/server/backup-places/${dbxId}`, { cookie: boss, method: 'PUT', body: { enabled: false } })).status, 200);

  const run = await call(HOME, '/api/server/backup-places/run', { cookie: boss, body: {} });
  assert.equal(run.status, 200, run.text);
  assert.equal(run.data.results.length, 2, 'only the places that are on');
  assert.ok(run.data.results.every((r) => r.ok), JSON.stringify(run.data.results));
  const day = run.data.results[0].at.slice(0, 10);
  assert.equal(got.get(`/turas-backups/${day}/businesses/pinevalley.db`).subarray(0, 15).toString(), 'SQLite format 3');
  assert.ok(fs.existsSync(path.join(drive, 'Turas Lubtha backups', day, 'shuttle.db')));
  assert.ok(fs.existsSync(path.join(drive, 'Turas Lubtha backups', day, 'directory.db')));

  // A business's own people never see it.
  const v = await call(HOME, '/api/server/businesses/harbor/visit', { cookie: boss, body: {} });
  const support = (await call(SITE, `/harbor/auth/handoff${new URL(v.data.url).search}`)).cookie;
  assert.equal((await call(SITE, '/harbor/api/server/backup-places', { cookie: support })).status, 403);
  for (const p of run.data.places) await call(HOME, `/api/server/backup-places/${p.id}`, { cookie: boss, method: 'DELETE' });
  assert.deepEqual((await call(HOME, '/api/server/backup-places', { cookie: boss })).data.places, []);
  store.close();
});

test('driver app updates: GitHub uploads with the owner\'s key, phones check and download from this PC', async () => {
  const boss = await signIn(HOME, '', 'boss@home.test', 'home-pass-1');
  const upload = (key, body, build = 7, version = '1.0.0') => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/api/app/upload', method: 'POST',
      headers: { Host: SITE, 'Content-Type': 'application/vnd.android.package-archive', 'Content-Length': body.length, 'X-App-Build': build, 'X-App-Version': version, ...(key ? { Authorization: `Bearer ${key}` } : {}) } }, (res) => {
      let t = ''; res.on('data', (d) => { t += d; }); res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(t) }));
    });
    req.on('error', reject); req.end(body);
  });
  const apk = Buffer.concat([Buffer.from('PK\u0003\u0004', 'latin1'), Buffer.alloc(5000, 7)]);
  assert.equal((await call(SITE, '/api/app/latest')).data.build, 0, 'nothing yet');
  assert.equal((await upload('tlu_nokeysetupyet', apk)).status, 401);

  const made = await call(HOME, '/api/server/app-updates/key', { cookie: boss, body: {} });
  assert.equal(made.status, 200, made.text);
  const key = made.data.key;
  assert.match(key, /^tlu_/);
  assert.equal((await call(HOME, '/api/server/app-updates', { cookie: boss })).data.has_key, true);
  assert.ok(!(await call(HOME, '/api/server/app-updates', { cookie: boss })).text.includes(key), 'the key is only shown once');

  assert.equal((await upload('tlu_wrongwrongwrong', apk)).status, 401);
  assert.equal((await upload(key, Buffer.from('not an app'))).status, 400);
  const ok = await upload(key, apk, 7, '1.0.0');
  assert.equal(ok.status, 201, JSON.stringify(ok.data));
  assert.equal((await upload(key, apk, 6, '0.9.0')).status, 409, 'never goes back to an older build');

  // Phones: what's newest, and the download (from any address).
  const l = (await call(SITE, '/api/app/latest')).data;
  assert.deepEqual([l.build, l.version, l.size, l.url], [7, '1.0.0', apk.length, '/download/turas-driver.apk']);
  const dl = await new Promise((resolve) => http.get({ host: '127.0.0.1', port, path: '/download/turas-driver.apk', headers: { Host: SITE } }, (res) => {
    const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], body: Buffer.concat(c) }));
  }));
  assert.equal(dl.status, 200);
  assert.equal(dl.type, 'application/vnd.android.package-archive');
  assert.ok(dl.body.equals(apk));
  // Links on a business's pages carry its path: those work too.
  const under = await new Promise((resolve) => http.get({ host: '127.0.0.1', port, path: '/shuttle/download/turas-driver.apk', headers: { Host: SITE } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); }));
  assert.equal(under, 200, '/shuttle/download/turas-driver.apk');
  assert.equal((await call(SITE, '/pinevalley/api/app/latest')).data.build, 7);
  assert.equal((await call(HOME, '/api/server/app-updates', { cookie: boss })).data.latest.build, 7);

  // A new key replaces the old one.
  await call(HOME, '/api/server/app-updates/key', { cookie: boss, body: {} });
  assert.equal((await upload(key, apk, 8)).status, 401);
});

test('deleting a business: confirm by name; its address stops; files are kept 30 days in data/deleted', async () => {
  const boss = await signIn(HOME, '', 'boss@home.test', 'home-pass-1');
  const made = await call(HOME, '/api/server/businesses', { cookie: boss, body: { name: 'Gone Soon', slug: 'gonesoon' } });
  assert.equal(made.status, 201, made.text);
  assert.equal((await call(SITE, '/gonesoon/api/me')).status, 200, 'open before');
  assert.equal((await call(HOME, '/api/server/businesses/gonesoon', { cookie: boss, method: 'DELETE', body: { confirm: 'wrong' } })).status, 400, 'must type the name');
  assert.ok(site.businesses.row('gonesoon'), 'nothing happened');
  const del = await call(HOME, '/api/server/businesses/gonesoon', { cookie: boss, method: 'DELETE', body: { confirm: 'gonesoon' } });
  assert.equal(del.status, 200, del.text + JSON.stringify(del.data));
  assert.match(del.data.kept_as, /^data\/deleted\/gonesoon-/);
  assert.equal(site.businesses.row('gonesoon'), null);
  assert.ok(!(await call(HOME, '/api/server/businesses', { cookie: boss })).data.businesses.some((b) => b.slug === 'gonesoon'), 'gone from the list');
  const after = await call(SITE, '/gonesoon/api/me');
  assert.ok(after.status === 404 && !after.data, `its address no longer opens it (${after.status})`);
  // The files move once every copy has let go (right away here: one copy).
  const r = site.businesses.finishDeletes();
  assert.deepEqual(r.moved, ['gonesoon']);
  assert.ok(!fs.existsSync(path.join(dataDir, 'businesses', 'gonesoon')));
  const kept = fs.readdirSync(path.join(dataDir, 'deleted')).filter((d) => d.startsWith('gonesoon-'));
  assert.equal(kept.length, 1);
  assert.ok(fs.existsSync(path.join(dataDir, 'deleted', kept[0], 'shuttle.db')), 'the database is kept');
  // The name can be used again.
  assert.equal((await call(HOME, '/api/server/businesses', { cookie: boss, body: { name: 'Gone Soon Again', slug: 'gonesoon' } })).status, 201);
  // Only the owner can delete.
  const v = await call(HOME, '/api/server/businesses/harbor/visit', { cookie: boss, body: {} });
  const support = (await call(SITE, `/harbor/auth/handoff${new URL(v.data.url).search}`)).cookie;
  assert.equal((await call(SITE, '/harbor/api/server/businesses/gonesoon', { cookie: support, method: 'DELETE', body: { confirm: 'gonesoon' } })).status, 403);
});
