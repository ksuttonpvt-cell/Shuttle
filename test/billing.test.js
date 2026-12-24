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
let homeDb; const mails = [];

// A pretend Stripe: remembers what it was asked and answers like Stripe does.
const stripeCalls = [];
let subStatus = 'trialing'; let cancelAt = null;
let sessSub = 'sub_1'; let sessCus = 'cus_1'; // what the next finished checkout says it made
async function fakeStripe(url, o = {}) {
  const u = new URL(url); const body = Object.fromEntries(new URLSearchParams(o.body || ''));
  stripeCalls.push({ method: o.method, path: u.pathname, body, auth: o.headers && o.headers.Authorization, version: o.headers && o.headers['Stripe-Version'], idem: o.headers && o.headers['Idempotency-Key'] });
  const ok = (j) => ({ ok: true, status: 200, json: async () => j });
  const sub = (id = 'sub_1') => ({ id, status: subStatus, trial_end: 1900000000, cancel_at: cancelAt, items: { data: [{ id: 'si_2', price: { product: 'prod_1' } }] } });
  if (u.pathname === '/v1/subscriptions/sub_1' && o.method === 'POST') {
    if (body.cancel_at_period_end === 'true') cancelAt = 1950000000; else if (body.cancel_at_period_end === 'false') cancelAt = null;
    return ok(sub());
  }
  if (u.pathname === '/v1/customers' && o.method === 'GET') return ok({ object: 'list', data: [] });
  if (u.pathname === '/v1/customers' && o.method === 'POST') return ok({ id: 'cus_inv' });
  if (u.pathname === '/v1/products' && o.method === 'POST') return ok({ id: 'prod_inv' });
  if (u.pathname === '/v1/subscriptions' && o.method === 'POST') return ok({ id: 'sub_inv', status: 'active', items: { data: [{ id: 'si_inv' }] } });
  if (u.pathname === '/v1/checkout/sessions' && o.method === 'POST') return ok({ id: `cs_test_${stripeCalls.length}`, url: `https://checkout.stripe.test/${stripeCalls.length}` });
  if (u.pathname.startsWith('/v1/checkout/sessions/')) {
    const made = stripeCalls.find((c) => c.path === '/v1/checkout/sessions' && c.method === 'POST' && `cs_test_${stripeCalls.indexOf(c) + 1}` === u.pathname.split('/').pop());
    return ok({ id: u.pathname.split('/').pop(), status: 'complete', customer: sessCus, subscription: sub(sessSub), metadata: { signup: made && made.body['metadata[signup]'] } });
  }
  if (u.pathname === '/v1/subscriptions/sub_1') return ok(sub());
  if (/^\/v1\/customers\/cus_\w+\/balance_transactions$/.test(u.pathname) && o.method === 'POST') return ok({ id: `cbtxn_${stripeCalls.length}`, amount: Number(body.amount) });
  if (u.pathname === '/v1/billing_portal/sessions') return ok({ url: 'https://billing.stripe.test/p_1' });
  if (u.pathname === '/v1/subscription_items' && o.method === 'POST') return ok({ id: `si_line_${stripeCalls.length}` });
  if (u.pathname.startsWith('/v1/subscription_items/') && o.method === 'POST') return ok({ id: u.pathname.split('/').pop() });
  if (u.pathname.startsWith('/v1/subscription_items/') && o.method === 'DELETE') return ok({ id: u.pathname.split('/').pop(), deleted: true });
  return { ok: false, status: 404, json: async () => ({ error: { message: 'No such thing' } }) };
}

let server; let port; let site; let dataDir;
before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-bill-'));
  homeDb = seedTestSite(openDb(path.join(dataDir, 'shuttle.db')));
  ensureAdmin(homeDb, { email: 'boss@home.test', password: 'home-pass-1', name: 'Home Boss' });
  site = createSite({ db: homeDb, dataDir, domain: SITE, bus: createBus(), openDb, createApp, stripeFetch: fakeStripe,
    homeOpts: { noTimers: true, superEmail: 'boss@home.test', publicUrl: 'https://shuttle.test', mailer: { configured: true, send: async (m) => { mails.push(m); return { ok: true }; }, config: () => null } }, businessOpts: () => ({ noTimers: true }), homeUrl: () => 'https://shuttle.test' });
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
        resolve({ status: res.statusCode, data: json, text, headers: res.headers, cookie: raw2 && raw2.split(';')[0] });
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
  assert.equal(pr.alc.van, 15); assert.equal(pr.paid.length, 11); assert.equal(pr.payments_on, false);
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
  // Stripe's plan: a pinned API version, flexible billing, a tax code, and no double sign-ups on a retry.
  assert.equal(made.version, require('../src/billing').STRIPE_VERSION);
  assert.equal(made.body['subscription_data[billing_mode][type]'], 'flexible');
  assert.equal(made.body['line_items[0][price_data][product_data][tax_code]'], 'txcd_10103001');
  assert.equal(made.idem, `checkout-${made.body['metadata[signup]']}`);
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

test('payments that fail and then succeed (invoices in the newer shape)', async () => {
  const inv = (type) => signed({ type, data: { object: { id: 'in_1', parent: { type: 'subscription_details', subscription_details: { subscription: 'sub_1' } } } } });
  let ev = inv('invoice.payment_failed');
  assert.equal((await call(SITE, '/api/stripe/webhook', { raw: ev.raw, headers: ev.headers })).status, 200);
  assert.equal(site.businesses.billing.statusOf(paidSlug).status, 'past_due');
  ev = inv('invoice.paid');
  assert.equal((await call(SITE, '/api/stripe/webhook', { raw: ev.raw, headers: ev.headers })).status, 200);
  assert.equal(site.businesses.billing.statusOf(paidSlug).status, 'active');
  // The older shape still works too.
  ev = signed({ type: 'invoice.payment_failed', data: { object: { subscription: 'sub_1' } } });
  await call(SITE, '/api/stripe/webhook', { raw: ev.raw, headers: ev.headers });
  assert.equal(site.businesses.billing.statusOf(paidSlug).status, 'past_due');
  ev = inv('invoice.paid'); await call(SITE, '/api/stripe/webhook', { raw: ev.raw, headers: ev.headers });
});

test('invite a business: once the new one really pays, both get a month free (once)', async () => {
  const pat = (await call(SITE, `/${paidSlug}/api/login`, { body: { email: 'pat@pine.test', password: 'pine-pass-123' } })).cookie;
  const inv = (await call(SITE, `/${paidSlug}/api/billing/invite`, { cookie: pat })).data;
  assert.match(inv.code, /^[A-Z2-9]{8}$/); assert.equal(inv.url, `https://${SITE}/?invite=${inv.code}`); assert.equal(inv.payments_on, true); assert.deepEqual(inv.joined, []);
  assert.equal((await call(SITE, `/${paidSlug}/api/billing/invite`, { cookie: pat })).data.code, inv.code, 'the same link every time');
  sessSub = 'sub_9'; sessCus = 'cus_9';
  try {
    const r = await call(SITE, '/api/frontdoor/checkout', { body: { name: 'Aspen Body Shop', email: 'ash@aspen.test', choice: QUICK[1], interval: 'month', invite: inv.code.toLowerCase() } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const made = stripeCalls.filter((c) => c.path === '/v1/checkout/sessions').pop();
    const w = (await call(SITE, `/api/frontdoor/welcome?s=cs_test_${stripeCalls.indexOf(made) + 1}`)).data;
    assert.equal(w.name, 'Aspen Body Shop');
    assert.equal(site.businesses.billing.invitedBy(w.slug), paidSlug);
    let joined = (await call(SITE, `/${paidSlug}/api/billing/invite`, { cookie: pat })).data.joined;
    assert.deepEqual(joined.map((j) => [j.name, j.status]), [['Aspen Body Shop', 'waiting']]);
    const credits = () => stripeCalls.filter((c) => /balance_transactions/.test(c.path));
    const paid = (amount) => signed({ type: 'invoice.paid', data: { object: { id: `in_${amount}`, amount_paid: amount, parent: { type: 'subscription_details', subscription_details: { subscription: 'sub_9' } } } } });
    let ev = paid(0); await call(SITE, '/api/stripe/webhook', { raw: ev.raw, headers: ev.headers });
    assert.equal(credits().length, 0, 'a $0 trial invoice isn’t paying yet');
    ev = paid(17150); assert.equal((await call(SITE, '/api/stripe/webhook', { raw: ev.raw, headers: ev.headers })).status, 200);
    const c = credits();
    assert.deepEqual(c.map((x) => [x.path, x.body.amount, x.idem]).sort(), [
      ['/v1/customers/cus_1/balance_transactions', '-20600', `invite-by-${w.slug}`],
      ['/v1/customers/cus_9/balance_transactions', '-17150', `invite-new-${w.slug}`]]);
    assert.match(c.find((x) => x.path.includes('cus_1')).body.description, /inviting Aspen Body Shop/);
    joined = (await call(SITE, `/${paidSlug}/api/billing/invite`, { cookie: pat })).data.joined;
    assert.equal(joined[0].status, 'credited');
    ev = paid(17151); await call(SITE, '/api/stripe/webhook', { raw: ev.raw, headers: ev.headers });
    assert.equal(credits().length, 2, 'only the first payment counts');
    // A made-up code, or one sent by a business that's changing its own plan, counts for nothing.
    const r2 = await call(SITE, '/api/frontdoor/checkout', { body: { name: 'Birch Hotel', email: 'bo@birch.test', choice: QUICK[0], interval: 'month', invite: 'NOPE2345' } });
    assert.ok(r2.status === 200, JSON.stringify(r2.data));
    // Inviting yourself (the same company email) doesn't count.
    const me = await call(SITE, '/api/frontdoor/checkout', { body: { name: 'Pine Valley Two', email: 'sam@pine.test', choice: QUICK[3], interval: 'month', invite: inv.code } });
    assert.equal(me.status, 200, JSON.stringify(me.data)); assert.ok(me.data.slug);
    assert.equal(site.businesses.billing.invitedBy(me.data.slug), null);
    // The owner sees it on Server → Businesses → Invites; a business can't.
    const all = (await call(HOME, '/api/server/invites', { cookie: boss })).data;
    assert.equal(all.payments_on, true);
    const row = all.items.find((x) => x.slug === w.slug);
    assert.deepEqual([row.name, row.by_name, row.new_credit, row.by_credit, row.new_month, row.by_month], ['Aspen Body Shop', 'Pine Valley Auto', 'done', 'done', 171.5, 206]);
    assert.ok(row.paid_at);
    assert.notEqual((await call(SITE, `/${paidSlug}/api/server/invites`, { cookie: pat })).status, 200);
  } finally { sessSub = 'sub_1'; sessCus = 'cus_1'; }
});

test('dropping to free waits for the paid month to end; changing back un-cancels', async () => {
  subStatus = 'active';
  const pat = (await call(SITE, `/${paidSlug}/api/login`, { body: { email: 'pat@pine.test', password: 'pine-pass-123' } })).cookie;
  const ch = await call(SITE, `/${paidSlug}/api/billing/change`, { cookie: pat, body: { choice: QUICK[3] } });
  assert.equal(ch.status, 200, JSON.stringify(ch.data)); assert.ok(ch.data.ends_at);
  assert.ok(!stripeCalls.some((c) => c.method === 'DELETE'), 'not cancelled on the spot');
  assert.equal(site.businesses.getPlan(paidSlug).limits.max_vans, 6, 'keeps what it paid for until then');
  assert.ok((await call(SITE, `/${paidSlug}/api/billing`, { cookie: pat })).data.ends_at);
  const back = await call(SITE, `/${paidSlug}/api/billing/change`, { cookie: pat, body: { choice: QUICK[1] } });
  assert.equal(back.status, 200);
  assert.equal(stripeCalls.filter((c) => c.path === '/v1/subscriptions/sub_1' && c.method === 'POST').pop().body.cancel_at_period_end, 'false');
  assert.equal(site.businesses.billing.statusOf(paidSlug).ends_at, null);
  // And down to free again: this time the month runs out (below).
  await call(SITE, `/${paidSlug}/api/billing/change`, { cookie: pat, body: { choice: QUICK[3] } });
});

test('why are you leaving: a business answers; the owner sees it; nobody else does', async () => {
  const pat = (await call(SITE, `/${paidSlug}/api/login`, { body: { email: 'pat@pine.test', password: 'pine-pass-123' } })).cookie;
  assert.equal((await call(SITE, `/${paidSlug}/api/billing/leaving`, { body: { reasons: ['price'] } })).status, 401);
  assert.equal((await call(SITE, `/${paidSlug}/api/billing/leaving`, { cookie: pat, body: {} })).status, 400, 'nothing picked');
  assert.equal((await call(SITE, `/${paidSlug}/api/billing/leaving`, { cookie: pat, body: { reasons: 'price' } })).status, 400);
  assert.equal((await call(SITE, `/${paidSlug}/api/billing/leaving`, { cookie: pat, body: { reasons: ['made-up'] } })).status, 400, 'unknown reasons dropped');
  const r = await call(SITE, `/${paidSlug}/api/billing/leaving`, { cookie: pat, body: { reasons: ['price', 'season', 'price', '<b>'], comment: '  Back in the spring.\u0007 ' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await call(SITE, `/${paidSlug}/api/billing/leaving`, { cookie: pat, body: { reasons: ['hard'] } })).status, 200, 'a second answer the same day is taken quietly');
  assert.equal((await call(HOME, '/api/server/leaving', { cookie: pat })).status, 401);
  const list = (await call(HOME, '/api/server/leaving', { cookie: boss })).data.items;
  assert.equal(list.length, 1);
  assert.deepEqual([list[0].slug, list[0].reasons, list[0].comment, list[0].by], [paidSlug, ['price', 'season'], 'Back in the spring.', 'pat@pine.test']);
  assert.ok(list[0].was_month > 0); assert.ok(list[0].name);
});

test('the owner bills a dealer group by invoice (net 30)', async () => {
  // Tiny Tire (free) grows into a group: the owner sets its plan, then bills it by invoice.
  const plan = { ...site.businesses.getPlan('tinytire'), limits: { max_vans: 5, max_drivers: 12 } };
  site.businesses.setPlan('tinytire', plan);
  assert.equal((await call(HOME, '/api/server/businesses/tinytire/invoice', { cookie: boss, body: { email: 'nope' } })).status, 400);
  const r = await call(HOME, '/api/server/businesses/tinytire/invoice', { cookie: boss, body: { email: 'ap@tire.test', days: 45 } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const sub = stripeCalls.filter((c) => c.path === '/v1/subscriptions' && c.method === 'POST').pop();
  assert.equal(sub.body.collection_method, 'send_invoice'); assert.equal(sub.body.days_until_due, '45'); assert.equal(sub.body.customer, 'cus_inv');
  assert.equal(sub.body['items[0][price_data][product]'], 'prod_inv');
  assert.equal(Number(sub.body['items[0][price_data][unit_amount]']), Math.round(r.data.amount * 100));
  assert.ok(r.data.amount > 0);
  const row = (await call(HOME, '/api/server/businesses', { cookie: boss })).data.businesses.find((b) => b.slug === 'tinytire');
  assert.deepEqual([row.billing.status, row.billing.collect], ['active', 'invoice']);
  assert.equal((await call(HOME, '/api/server/businesses/tinytire/invoice', { cookie: boss, body: { email: 'ap@tire.test' } })).status, 400, 'only once');
});

test('a subscription that ends moves the business to the free basics', async () => {
  const ev = signed({ type: 'customer.subscription.deleted', data: { object: { id: 'sub_1', status: 'canceled' } } });
  assert.equal((await call(SITE, '/api/stripe/webhook', { raw: ev.raw, headers: ev.headers })).status, 200);
  const plan = site.businesses.getPlan(paidSlug);
  assert.deepEqual([plan.limits.max_vans, plan.limits.max_drivers, plan.features.bdc, plan.features.advisor], [1, 2, false, false]);
  assert.equal(site.businesses.billing.statusOf(paidSlug).status, 'canceled');
  const old = signed({ type: 'invoice.paid', data: { object: { subscription: 'sub_1' } } }, WHSEC, Math.floor(Date.now() / 1000) - 3600);
  assert.equal((await call(SITE, '/api/stripe/webhook', { raw: old.raw, headers: old.headers })).status, 400, 'an old message is turned away');
  // The PC's own shuttle has no billing page.
  assert.equal((await call(HOME, '/api/billing', { cookie: boss })).status, 404);
});

test('the monthly money summary: paid, new, cancelled and free months, on the Server page and on the 1st by email', async () => {
  const month = new Date().toISOString().slice(0, 7);
  const before = site.businesses.billing.moneyMonth(month);
  assert.equal(before.new.length, 1, 'the invited business paid for the first time'); assert.equal(before.free_months.length, 2, 'both invite months');
  // Tiny Tire (billed by invoice) pays twice (Stripe sends one of them twice), then its plan ends.
  const sub = site.businesses.db.prepare("SELECT subscription FROM billing WHERE slug = 'tinytire'").get().subscription; assert.ok(sub);
  const pay = (id, cents) => signed({ type: 'invoice.paid', data: { object: { id, amount_paid: cents, subscription: sub } } });
  for (const ev of [pay('in_t1', 12000), pay('in_t1', 12000), pay('in_t2', 12000), pay('in_t3', 0)]) assert.equal((await call(SITE, '/api/stripe/webhook', { raw: ev.raw, headers: ev.headers })).status, 200);
  const end = signed({ type: 'customer.subscription.deleted', data: { object: { id: sub, status: 'canceled' } } });
  await call(SITE, '/api/stripe/webhook', { raw: end.raw, headers: end.headers }); await call(SITE, '/api/stripe/webhook', { raw: end.raw, headers: end.headers });
  const sum = site.businesses.billing.moneyMonth(month);
  assert.equal(Math.round((sum.earned - before.earned) * 100), 24000, 'counted once each; $0 invoices aren’t payments');
  assert.equal(sum.payments - before.payments, 2);
  assert.deepEqual(sum.new.map((r) => r.slug).sort(), [before.new[0].slug, 'tinytire'].sort());
  assert.deepEqual(sum.ended.map((r) => [r.slug, r.amount > 0]), [['tinytire', true]], 'Pine Valley never paid, so it isn’t counted as cancelled');
  assert.equal(site.businesses.billing.moneyMonth('2026-13'), null);
  // The owner's view.
  assert.equal((await call(HOME, '/api/server/money?month=nope', { cookie: boss })).status, 400);
  const v = (await call(HOME, `/api/server/money?month=${month}`, { cookie: boss })).data;
  assert.equal(v.summary.ended.length, 1); assert.ok(v.months.includes(month)); assert.match(v.email.preview.subject, /in, 2 new, 1 cancelled$/);
  assert.match(v.email.preview.text, /Cancelled: 1\n  • .*\/tinytire/); assert.match(v.email.preview.text, /Free months given \(invites\): 2/);
  const pat = (await call(SITE, `/${paidSlug}/api/login`, { body: { email: 'pat@pine.test', password: 'pine-pass-123' } })).cookie;
  assert.equal((await call(HOME, '/api/server/money', { cookie: pat })).status, 401);
  assert.equal((await call(HOME, '/api/server/money-email', { method: 'PUT', cookie: boss, body: { on: 1 } })).status, 400);
  // The year as a spreadsheet for the accountant.
  const csv = await call(HOME, `/api/server/money.csv?year=${month.slice(0, 4)}`, { cookie: boss });
  assert.equal(csv.status, 200); assert.match(csv.headers['content-type'], /text\/csv/); assert.match(csv.headers['content-disposition'], /turas-lubtha-money-\d{4}\.csv/);
  const lines = csv.text.replace(/^\ufeff/, '').split('\r\n');
  assert.equal(lines[0], '"Date","Business","Web address","What","Amount (USD)","First payment","Stripe invoice"');
  assert.ok(lines.some((l) => /"\/tinytire","Payment","120\.00","Yes","in_t1"/.test(l)), 'first payment marked');
  assert.ok(lines.some((l) => /"\/tinytire","Payment","120\.00","","in_t2"/.test(l)));
  assert.ok(lines.some((l) => /"\/tinytire","Cancelled \(monthly amount lost\)"/.test(l)));
  assert.equal(lines.filter((l) => /Free month given/.test(l)).length, 2);
  assert.equal(lines.find((l) => /Total payments/.test(l)), `"","","","Total payments","${sum.earned.toFixed(2)}"`);
  for (const y of ['nope', '1999', '2026.5', '', '2026e0', `${month.slice(0, 4)}&year=2020`]) assert.equal((await call(HOME, `/api/server/money.csv?year=${y}`, { cookie: boss })).status, 400, y);
  assert.equal((await call(HOME, '/api/server/money.csv?year=2026', { cookie: pat })).status, 401);
  assert.equal((await call(HOME, '/api/server/money.csv?year=2019', { cookie: boss })).text.split('\r\n').length, 4, 'an empty year: headings and totals');
  // On the 1st after 8am (the PC's time zone), last month's summary goes out once; not before 8, not on the 10th.
  const home = site.homeApp; const tz = 'America/Denver';
  homeDb.prepare("INSERT INTO settings (key, value) VALUES ('timezone', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(tz);
  assert.equal(home.locals.moneyTick(new Date('2027-01-01T13:00:00Z')), null, '6am there');
  assert.equal(home.locals.moneyTick(new Date('2027-01-10T18:00:00Z')), null, 'the 10th');
  const sent = home.locals.moneyTick(new Date('2027-01-01T16:00:00Z'));
  assert.equal(sent.month, '2026-12'); assert.deepEqual(sent.to, ['boss@home.test']); assert.match(sent.subject, /^December 2026: /);
  assert.equal(home.locals.moneyTick(new Date('2027-01-02T16:00:00Z')), null, 'once');
  await call(HOME, '/api/server/money-email', { method: 'PUT', cookie: boss, body: { on: false } });
  assert.equal(home.locals.moneyTick(new Date('2027-02-01T16:00:00Z')), null, 'turned off');
});

test('one bill for a group: other locations go on one location’s subscription, and come off it', async () => {
  const B = site.businesses; const { planFromPreset } = require('../src/businesses');
  for (const [slug, name] of [['grp-main', 'Group Main'], ['grp-west', 'Group West'], ['grp-solo', 'Group Solo']]) assert.ok(B.create({ slug, name, by: 'boss@home.test', plan: 'free' }).business);
  const g = B.makeGroup('Bill Group').group; B.setGroup('grp-main', g.id); B.setGroup('grp-west', g.id);
  B.setPlan('grp-main', planFromPreset('dealer')); B.setPlan('grp-west', planFromPreset('dealer'));
  B.db.prepare("INSERT INTO billing (slug, customer, subscription, item, product, status, interval, amount, email, collect, updated_at) VALUES ('grp-main', 'cus_g', 'sub_g', 'si_main', 'prod_main', 'active', 'month', 129, 'pay@group.test', 'card', ?)").run(new Date().toISOString());
  const bill = B.billing;
  assert.match((await bill.joinBill('grp-main', 'grp-west')).error, /own paid plan first/, 'the payer needs a subscription');
  const before = stripeCalls.length;
  const r = await bill.joinBill('grp-west', 'grp-main');
  assert.equal(r.ok, true, JSON.stringify(r));
  const line = stripeCalls.slice(before).find((c) => c.path === '/v1/subscription_items');
  assert.equal(line.body.subscription, 'sub_g'); assert.equal(line.body.proration_behavior, 'create_prorations');
  assert.ok(Number(line.body['price_data[unit_amount]']) > 0, 'West’s plan is its line');
  const west = bill.statusOf('grp-west'); assert.equal(west.payer, 'grp-main'); assert.equal(west.status, 'active');
  assert.deepEqual(bill.info('grp-main').on_my_bill.map((x) => x.slug), ['grp-west']);
  assert.equal(bill.info('grp-west').payer.slug, 'grp-main');
  // Stripe's news about the one subscription reaches both.
  let ev = signed({ type: 'invoice.payment_failed', data: { object: { subscription: 'sub_g' } } });
  assert.equal((await call(SITE, '/api/stripe/webhook', { raw: ev.raw, headers: ev.headers })).status, 200);
  assert.deepEqual([bill.statusOf('grp-main').status, bill.statusOf('grp-west').status], ['past_due', 'past_due']);
  ev = signed({ type: 'invoice.paid', data: { object: { id: 'in_g1', subscription: 'sub_g', amount_paid: 25800 } } });
  await call(SITE, '/api/stripe/webhook', { raw: ev.raw, headers: ev.headers });
  assert.deepEqual([bill.statusOf('grp-main').status, bill.statusOf('grp-west').status], ['active', 'active']);
  assert.equal(B.db.prepare("SELECT COUNT(*) AS n FROM money WHERE ref = 'inv:in_g1' AND slug = 'grp-main'").get().n, 1, 'the payment counts once, for the payer');
  // The payer can't drop to free with West on its bill; West dropping to $0 changes its line only.
  assert.match((await bill.change('grp-main', { vans: 0, drivers: 0, features: [] })).error || '', /Other locations are on this bill/);
  const c0 = stripeCalls.length;
  const w0 = await bill.change('grp-west', { vans: 0, drivers: 0, features: [] });
  assert.ok(!w0.error, JSON.stringify(w0));
  assert.ok(!stripeCalls.slice(c0).some((c) => c.method === 'DELETE' || c.body.cancel_at_period_end === 'true'), 'the shared subscription isn’t cancelled');
  assert.ok(stripeCalls.slice(c0).some((c) => c.path.startsWith('/v1/subscription_items/') && c.body['price_data[unit_amount]'] === '0'), 'its line goes to $0');
  // A location paying on its own can't be put on another bill; off the bill goes back to free.
  B.setGroup('grp-solo', g.id);
  B.db.prepare("INSERT INTO billing (slug, customer, subscription, item, status, interval, amount, updated_at) VALUES ('grp-solo', 'cus_s', 'sub_s', 'si_s', 'active', 'month', 49, ?)").run(new Date().toISOString());
  assert.match((await bill.joinBill('grp-solo', 'grp-main')).error, /pays on its own/);
  const c1 = stripeCalls.length;
  assert.equal((await bill.leaveBill('grp-west')).ok, true);
  assert.ok(stripeCalls.slice(c1).some((c) => c.method === 'DELETE' && c.path.startsWith('/v1/subscription_items/')));
  assert.equal(bill.statusOf('grp-west').payer, null); assert.equal(B.getPlan('grp-west').tier, 'free');
  // Cancelling the payer's subscription ends every line on it.
  await bill.joinBill('grp-west', 'grp-main');
  ev = signed({ type: 'customer.subscription.deleted', data: { object: { id: 'sub_g', status: 'canceled' } } });
  await call(SITE, '/api/stripe/webhook', { raw: ev.raw, headers: ev.headers });
  assert.deepEqual([bill.statusOf('grp-main').status, bill.statusOf('grp-west').status], ['canceled', 'canceled']);
});
