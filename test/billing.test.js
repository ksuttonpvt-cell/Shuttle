process.removeAllListeners('warning');
// Paying: a business builds its plan on the website and signs up. Free plans are made at once;
// paid ones go through Stripe checkout (a pretend Stripe here), then the business is made with
// exactly what it picked. It changes its plan in Settings → Billing; a subscription that ends
// moves it to the free basics. Stripe's messages must be signed with the owner's secret.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { seedTestSite } = require('./helpers');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');
const { createBus } = require('../src/cluster');
const { createSite } = require('../src/frontdoor');
const { quote, QUICK } = require('../src/pricing');

const SITE = 'turaslubtha.com';
const HOME = 'shuttle.test';
const WHSEC = 'whsec_testsecret1234567890';

// A pretend Stripe: remembers what it was asked and answers like Stripe does.
const stripeCalls = [];
let subStatus = 'trialing';
async function fakeStripe(url, o = {}) {
  const u = new URL(url); const body = Object.fromEntries(new URLSearchParams(o.body || ''));
  stripeCalls.push({ method: o.method, path: u.pathname, body, auth: o.headers && o.headers.Authorization });
  const ok = (j) => ({ ok: true, status: 200, json: async () => j });
  const sub = () => ({ id: 'sub_1', status: subStatus, trial_end: 1900000000, items: { data: [{ id: 'si_2', price: { product: 'prod_1' } }] } });
  if (u.pathname === '/v1/balance') return ok({ livemode: false });
  if (u.pathname === '/v1/checkout/sessions' && o.method === 'POST') return ok({ id: `cs_test_${stripeCalls.length}`, url: `https://checkout.stripe.test/${stripeCalls.length}` });
  if (u.pathname.startsWith('/v1/checkout/sessions/')) {
    const made = stripeCalls.find((c) => c.path === '/v1/checkout/sessions' && c.method === 'POST' && `cs_test_${stripeCalls.indexOf(c) + 1}` === u.pathname.split('/').pop());
    return ok({ id: u.pathname.split('/').pop(), status: 'complete', customer: 'cus_1', subscription: sub(), metadata: { signup: made && made.body['metadata[signup]'] } });
  }
  if (u.pathname === '/v1/subscriptions/sub_1') return ok(sub());
  if (u.pathname === '/v1/billing_portal/sessions') return ok({ url: 'https://billing.stripe.test/p_1' });
  return { ok: false, status: 404, json: async () => ({ error: { message: 'No such thing' } }) };
}

let server; let port; let site; let dataDir;
before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-bill-'));
  const homeDb = seedTestSite(openDb(path.join(dataDir, 'shuttle.db')));
  ensureAdmin(homeDb, { email: 'boss@home.test', password: 'home-pass-1', name: 'Home Boss' });
  site = createSite({ db: homeDb, dataDir, domain: SITE, bus: createBus(), openDb, createApp, stripeFetch: fakeStripe,
    homeOpts: { noTimers: true, superEmail: 'boss@home.test', publicUrl: 'https://shuttle.test' }, businessOpts: () => ({ noTimers: true }), homeUrl: () => 'https://shuttle.test' });
  await new Promise((r) => { server = http.createServer(site.handler).listen(0, r); });
  port = server.address().port;
});
after(() => { server.close(); site.businesses.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

function call(host, p, { body, cookie, method, raw, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const data = raw != null ? raw : body ? JSON.stringify(body) : null;
    const req = http.request({ host: '127.0.0.1', port, path: p, method: method || (data ? 'POST' : 'GET'),
      headers: { Host: host, 'CF-Visitor': '{"scheme":"https"}', ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers } }, (res) => {
      let text = ''; res.setEncoding('utf8'); res.on('data', (d) => { text += d; });
      res.on('end', () => {
        let json = null; try { json = JSON.parse(text); } catch { /* page */ }
        const raw2 = (res.headers['set-cookie'] || []).find((c) => /^sid=[^;]+/.test(c));
        resolve({ status: res.statusCode, data: json, cookie: raw2 && raw2.split(';')[0] });
      });
    });
    req.on('error', reject); if (data) req.write(data); req.end();
  });
}
const signed = (obj, secret = WHSEC, t = Math.floor(Date.now() / 1000)) => {
  const raw = JSON.stringify(obj);
  return { raw, headers: { 'Stripe-Signature': `t=${t},v1=${crypto.createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex')}`, 'Content-Type': 'application/json' } };
};

test('the price adds up from vans, drivers and features', () => {
  assert.deepEqual(QUICK.map((q) => quote(q).month), [45, 171.5, 483, 0]);
  const q = quote({ vans: 3, drivers: 2, features: ['bdc', 'nonsense'], kiosks: 0, parts: false });
  assert.deepEqual(q.lines.map((l) => l.amount), [30, 0, 20]);
});

let boss;
test('the website shows the prices; paying online waits until Stripe is set up', async () => {
  const pr = (await call(SITE, '/api/frontdoor/pricing')).data;
  assert.equal(pr.alc.van, 15); assert.equal(pr.paid.length, 7); assert.equal(pr.payments_on, false);
  const r = await call(SITE, '/api/frontdoor/checkout', { body: { name: 'Pine Valley Auto', email: 'pat@pine.test', choice: QUICK[1] } });
  assert.equal(r.status, 409); assert.equal(r.data.no_payments, true);
  // A free plan doesn't need a card: made straight away.
  const free = await call(SITE, '/api/frontdoor/checkout', { body: { name: 'Tiny Tire', email: 'tt@tire.test', choice: QUICK[3] } });
  assert.equal(free.status, 200, JSON.stringify(free.data)); assert.equal(free.data.free, true);
  const w = (await call(SITE, `/api/frontdoor/welcome?w=${free.data.signup}`)).data;
  assert.equal(w.name, 'Tiny Tire'); assert.match(w.setup_url, /^https:\/\/turaslubtha\.com\/tinytire\/setup\?code=/);
  assert.equal(site.businesses.getPlan('tinytire').limits.max_vans, 1);

  boss = (await call(HOME, '/api/login', { body: { email: 'boss@home.test', password: 'home-pass-1' } })).cookie;
  assert.equal((await call(HOME, '/api/server/billing', { cookie: boss, method: 'PUT', body: { secret: 'nope' } })).status, 400);
  assert.equal((await call(HOME, '/api/server/billing', { cookie: boss, method: 'PUT', body: { secret: 'sk_test_abcdefghijklmnop', webhook: WHSEC } })).status, 200);
  const cfg = (await call(HOME, '/api/server/billing', { cookie: boss })).data;
  assert.equal(cfg.config.configured, true); assert.equal(cfg.config.secret_hint, 'sk_test_…mnop', 'the key is never shown again');
  assert.ok(!JSON.stringify(cfg).includes('abcdefghijklmnop'));
  assert.equal(cfg.webhook_url, 'https://turaslubtha.com/api/stripe/webhook');
  assert.equal((await call(HOME, '/api/server/billing/test', { cookie: boss, body: {} })).data.ok, true);
});

let paidSlug;
test('a paid plan goes through Stripe checkout; the business is made with what it picked', async () => {
  const r = await call(SITE, '/api/frontdoor/checkout', { body: { name: 'Pine Valley Auto', email: 'pat@pine.test', choice: QUICK[1], interval: 'month' } });
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.match(r.data.url, /^https:\/\/checkout\.stripe\.test\//);
  const made = stripeCalls.filter((c) => c.path === '/v1/checkout/sessions').pop();
  assert.equal(made.body['line_items[0][price_data][unit_amount]'], '17150');
  assert.equal(made.body['line_items[0][price_data][recurring][interval]'], 'month');
  assert.equal(made.body['subscription_data[trial_period_days]'], '14');
  assert.equal(made.body.customer_email, 'pat@pine.test');
  assert.equal(made.auth, 'Bearer sk_test_abcdefghijklmnop');
  const sid = `cs_test_${stripeCalls.indexOf(made) + 1}`;
  // Stripe tells us it's paid. A forged message is turned away.
  const ev = { type: 'checkout.session.completed', data: { object: { id: sid, customer: 'cus_1', subscription: 'sub_1', metadata: { signup: made.body['metadata[signup]'] } } } };
  const bad = signed(ev, 'whsec_someoneelse12345');
  assert.equal((await call(SITE, '/api/stripe/webhook', { raw: bad.raw, headers: bad.headers })).status, 400);
  const good = signed(ev);
  assert.equal((await call(SITE, '/api/stripe/webhook', { raw: good.raw, headers: good.headers })).status, 200);
  assert.equal((await call(SITE, '/api/stripe/webhook', { raw: good.raw, headers: good.headers })).status, 200, 'told twice: made once');
  const w = (await call(SITE, `/api/frontdoor/welcome?s=${sid}`)).data;
  paidSlug = w.slug;
  assert.equal(w.name, 'Pine Valley Auto'); assert.ok(w.setup_url); assert.equal(w.amount, 171.5);
  assert.equal(site.businesses.list().filter((b) => b.name === 'Pine Valley Auto').length, 1);
  const plan = site.businesses.getPlan(paidSlug);
  assert.deepEqual([plan.limits.max_vans, plan.limits.max_drivers, plan.kiosks, plan.features.bdc, plan.features.spectate, plan.features.reports, plan.features.qr], [4, 10, 1, true, false, true, true]);
  const list = (await call(HOME, '/api/server/businesses', { cookie: boss })).data.businesses;
  const row = list.find((b) => b.slug === paidSlug);
  assert.deepEqual([row.billing.status, row.billing.price], ['trialing', 171.5]);
});

test('the business changes its plan; Stripe’s price changes with it', async () => {
  // Its owner finishes setup and signs in.
  const w = (await call(SITE, `/api/frontdoor/welcome?s=${stripeCalls.filter((c) => c.path === '/v1/checkout/sessions').map((c) => `cs_test_${stripeCalls.indexOf(c) + 1}`).pop()}`)).data;
  const code = new URL(w.setup_url).searchParams.get('code');
  const setup = await call(SITE, `/${paidSlug}/api/setup`, { body: { code, admin: { first_name: 'Pat', last_name: 'Owner', name: 'Pat Owner', email: 'pat@pine.test', password: 'pine-pass-123' },
    business_type: 'shuttle', dealer_name: 'Pine Valley Auto', dealer_phone: '(970) 555-0100', place_word: 'dealership', dealer_address: '1 Main St, Loveland, CO', dealer_lat: 40.39, dealer_lng: -105.07, timezone: 'America/Denver', brand_color: '#6d28d9', brand_dark: '#1e1b4b' } });
  assert.ok([200, 201].includes(setup.status), JSON.stringify(setup.data));
  const pat = (await call(SITE, `/${paidSlug}/api/login`, { body: { email: 'pat@pine.test', password: 'pine-pass-123' } })).cookie;
  const info = (await call(SITE, `/${paidSlug}/api/billing`, { cookie: pat })).data;
  assert.equal(info.subscribed, true); assert.equal(info.quote.month, 171.5); assert.equal(info.choice.vans, 4);
  const more = { ...info.choice, vans: 6, features: [...info.choice.features, 'spectate'] };
  assert.equal((await call(SITE, `/${paidSlug}/api/billing/quote`, { cookie: pat, body: { choice: more } })).data.quote.month, 206, '5 more vans $75 + 8 drivers $40 + 7 features $80 less 10% + a kiosk $19');
  const ch = await call(SITE, `/${paidSlug}/api/billing/change`, { cookie: pat, body: { choice: more } });
  assert.equal(ch.status, 200, JSON.stringify(ch.data));
  const upd = stripeCalls.filter((c) => c.path === '/v1/subscriptions/sub_1' && c.method === 'POST').pop();
  assert.equal(upd.body['items[0][id]'], 'si_2'); assert.equal(upd.body['items[0][price_data][unit_amount]'], '20600'); assert.equal(upd.body.proration_behavior, 'create_prorations');
  const plan = site.businesses.getPlan(paidSlug);
  assert.deepEqual([plan.limits.max_vans, plan.features.spectate], [6, true]);
  assert.equal((await call(SITE, `/${paidSlug}/api/billing/portal`, { cookie: pat, body: {} })).data.url, 'https://billing.stripe.test/p_1');
  // Their managers only; drivers can't.
  await call(SITE, `/${paidSlug}/api/users`, { cookie: pat, body: { first_name: 'Dee', last_name: 'Drive', email: 'dee@pine.test', roles: ['driver'], password: 'drive-pass-11' } });
  const dee = (await call(SITE, `/${paidSlug}/api/login`, { body: { email: 'dee@pine.test', password: 'drive-pass-11' } })).cookie;
  assert.equal((await call(SITE, `/${paidSlug}/api/billing`, { cookie: dee })).status, 403);
});

test('a subscription that ends moves the business to the free basics', async () => {
  const ev = signed({ type: 'customer.subscription.deleted', data: { object: { id: 'sub_1', status: 'canceled' } } });
  assert.equal((await call(SITE, '/api/stripe/webhook', { raw: ev.raw, headers: ev.headers })).status, 200);
  const plan = site.businesses.getPlan(paidSlug);
  assert.deepEqual([plan.tier, plan.limits.max_vans, plan.features.bdc], ['free', 1, false]);
  const old = signed({ type: 'invoice.paid', data: { object: { subscription: 'sub_1' } } }, WHSEC, Math.floor(Date.now() / 1000) - 3600);
  assert.equal((await call(SITE, '/api/stripe/webhook', { raw: old.raw, headers: old.headers })).status, 400, 'an old message is turned away');
  // The PC's own shuttle has no billing page.
  assert.equal((await call(HOME, '/api/billing', { cookie: boss })).status, 404);
});
