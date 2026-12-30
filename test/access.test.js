process.removeAllListeners('warning');
// The safety net: every address the shuttle answers is tried by a stranger (no sign-in). Only the
// ones on the PUBLIC list below may answer; every other one must say "please sign in", "not
// allowed" or "not found". A new address that forgets its sign-in check fails here, so moving or
// adding files can't quietly open customer information to the internet.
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

// Public on purpose, and why. "METHOD path" exactly as the route is written.
const PUBLIC = {
  'GET /healthz': 'the site watch checks the site is up',
  'GET /api/me': 'tells a page whether anyone is signed in (says nobody) and the business name and look',
  'POST /api/login': 'signing in',
  'POST /api/logout': 'signing out',
  'GET /auth/handoff': 'the one-time pass from the shared sign-in (sends to /login without a good one)',
  'POST /api/password-reset/request': 'forgot password',
  'POST /api/signup': 'asking for a staff account (a manager approves it)',
  'GET /api/setup': 'first-run setup: whether it is done (no private details)',
  'POST /api/setup': 'first-run setup (refused once set up)',
  'GET /setup': 'first-run setup page',
  'GET /api/public/info': 'the booking page: business name, phone, hours',
  'POST /api/public/rides': 'customers asking for a ride',
  'GET /api/public/geocode': 'address search on the booking page (60 an hour per visitor)',
  'GET /api/public/request-qr': 'the QR code for the booking page',
  'GET /api/wait': 'how long the wait is, for the booking page (numbers only)',
  'GET /api/site-id': 'a random id for this site (the driver app checks it is the same site)',
  'POST /api/perf': 'page speed numbers (no names or links kept)',
  'GET /manifest.webmanifest': 'lets phones add the site to the home screen',
  'GET /sw.js': 'the background script for phone notifications',
  // Page shells: just the page's look. Their information comes from /api/… addresses that check sign-in.
  'GET /': 'sends to the sign-in page', 'GET /login': 'page', 'GET /advisor': 'page', 'GET /desk': 'page', 'GET /bdc': 'page',
  'GET /driver': 'page', 'GET /driver/map': 'page', 'GET /admin': 'page', 'GET /request': 'page', 'GET /how-to': 'page',
  'GET /kiosk': 'page', 'GET /t/:token': 'page', 'GET /s/:token': 'page', 'GET /reset/:token': 'page',
};
const CLOSED = new Set([401, 403, 404, 405, 409, 429]);

let server; let port; let dataDir; let routes = [];
before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'access-'));
  const homeDb = seedTestSite(openDb(path.join(dataDir, 'shuttle.db')));
  ensureAdmin(homeDb, { email: 'boss@home.test', password: 'home-pass-1', name: 'Boss' });
  const site = createSite({ db: homeDb, dataDir, domain: 'turaslubtha.com', bus: createBus(), openDb, createApp,
    homeOpts: { noTimers: true, superEmail: 'boss@home.test', publicUrl: 'https://shuttle.test' }, businessOpts: () => ({ noTimers: true }), homeUrl: () => 'https://shuttle.test' });
  for (const l of site.homeApp.router.stack) {
    if (!l.route) continue;
    for (const p of [].concat(l.route.path)) for (const m of Object.keys(l.route.methods)) if (m !== '_all' && m !== 'connect') routes.push([m.toUpperCase(), p]);
  }
  await new Promise((r) => { server = http.createServer(site.handler).listen(0, r); });
  port = server.address().port;
});
after(() => { server.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

const call = (method, p) => new Promise((resolve, reject) => {
  const req = http.request({ port, path: p, method, headers: { host: 'shuttle.test', 'content-type': 'application/json' } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
  req.on('error', reject); req.end(method === 'GET' || method === 'HEAD' ? undefined : '{}');
});

test('a stranger (no sign-in) gets nothing from any address that is not on the public list', async () => {
  assert.ok(routes.length > 300, `found only ${routes.length} addresses: the list of routes couldn't be read`);
  const open = [];
  for (const [m, p] of routes) {
    if (typeof p !== 'string' || PUBLIC[`${m} ${p}`]) continue;
    const url = p.replace(/:token/g, 'ZZZZ2345').replace(/:id\b/g, '1').replace(/:(\w+)/g, 'x');
    const status = await call(m, url);
    if (!CLOSED.has(status)) open.push(`${m} ${p} → ${status}`);
  }
  assert.deepEqual(open, [], `These answered a stranger. Add a sign-in check (requireRole), or if it's meant to be public, add it to PUBLIC with the reason:\n${open.join('\n')}`);
});

test('the public list has no leftovers (every address on it still exists)', () => {
  const have = new Set(routes.map(([m, p]) => `${m} ${p}`));
  assert.deepEqual(Object.keys(PUBLIC).filter((k) => !have.has(k)), []);
});
