// Payments: businesses sign up and pay through Stripe; their space is made for them.
//
//  - Sign up (website): a business builds its plan (pricing.js), gives its name and email, and pays
//    on Stripe's own checkout page (card details never reach this PC). A free plan needs no card.
//  - When Stripe says the checkout is done (a signed webhook, or the welcome page asking), the
//    business is created on what it picked, and the welcome page shows its setup link.
//  - Monthly or yearly, Stripe bills them (after the free trial). A business changes its plan in
//    Settings → Billing: the subscription changes with it (prorated); its card and invoices are on
//    Stripe's billing page.
//  - A subscription that ends (cancelled, or a card that kept failing) moves the business to the
//    free basics. Nothing it set up is deleted.
//
// Stripe is reached with plain HTTPS (fetch); keys live in the directory database on this PC and
// are never shown again after they're saved.
const crypto = require('node:crypto');
const { cleanPrices, cleanChoice, quote, planFromChoice, choiceFromPlan, PAID } = require('./pricing');

const API = 'https://api.stripe.com/v1';
// Pinned so Stripe's answers keep the same shape when the account's default version moves on.
const STRIPE_VERSION = '2026-11-18.endive';
// Stripe Tax's code for software sold to businesses (used for its free tax-threshold monitoring).
const TAX_CODE = 'txcd_10103001';
const ID = /^[A-Za-z0-9_]{6,255}$/;
// Which subscription an invoice is for (newer API versions keep it under parent).
const subOfInvoice = (inv) => {
  const s = (inv.parent && inv.parent.subscription_details && inv.parent.subscription_details.subscription) || inv.subscription;
  return s && typeof s === 'object' ? s.id : s;
};

// Stripe's form encoding: { a: { b: 1 }, c: [x] } → a[b]=1&c[0]=x
function form(obj, prefix = '', out = []) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === 'object') form(v, key, out);
    else out.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(v))}`);
  }
  return out.join('&');
}

function createBilling({ businesses, fetch: doFetch = globalThis.fetch, log = () => {}, clock = () => Date.now(), allKeys }) {
  const dir = businesses.db;
  dir.exec(`
    CREATE TABLE IF NOT EXISTS signups (    -- a business on its way through checkout
      id          TEXT PRIMARY KEY,         -- random; also in Stripe's metadata
      created_at  TEXT NOT NULL,
      name        TEXT NOT NULL,
      email       TEXT NOT NULL,
      choice      TEXT NOT NULL,            -- JSON (pricing.js)
      interval    TEXT NOT NULL,            -- month | year
      slug        TEXT,                     -- set: an existing business changing to a paid plan
      session     TEXT,                     -- Stripe checkout session
      status      TEXT NOT NULL DEFAULT 'pending', -- pending | working | done
      done_slug   TEXT
    );
    CREATE TABLE IF NOT EXISTS billing (    -- each business's Stripe subscription
      slug         TEXT PRIMARY KEY,
      customer     TEXT,
      subscription TEXT,
      item         TEXT,
      product      TEXT,
      status       TEXT,                    -- trialing | active | past_due | unpaid | canceled | free
      interval     TEXT,
      amount       REAL,                    -- dollars a month
      choice       TEXT,                    -- JSON: what they're paying for
      email        TEXT,
      trial_end    TEXT,
      ends_at      TEXT,                    -- set: cancelled, still paid up until then
      collect      TEXT,                    -- card (default) | invoice (sent an invoice, net terms)
      updated_at   TEXT NOT NULL
    );`);
  // Money that moved, for the monthly summary: payments, first payments, plans that ended, free months given.
  // ref is unique, so Stripe sending the same message twice counts once.
  dir.exec(`CREATE TABLE IF NOT EXISTS money (
    id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, slug TEXT NOT NULL,
    kind TEXT NOT NULL,   -- paid | new | ended | free_month
    amount REAL NOT NULL DEFAULT 0, ref TEXT NOT NULL UNIQUE)`);
  const money = (slug, kind, amount, ref) => dir.prepare('INSERT OR IGNORE INTO money (at, slug, kind, amount, ref) VALUES (?, ?, ?, ?, ?)').run(now(), slug, kind, Math.round((Number(amount) || 0) * 100) / 100, ref).changes > 0;
  // "Invite a business": each business's own code, and who came in through whose.
  dir.exec(`
    CREATE TABLE IF NOT EXISTS invite_codes ( -- one per business, made the first time it opens Invite a business
      slug       TEXT PRIMARY KEY,
      code       TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS invited (      -- a business that signed up with another's invite link
      slug          TEXT PRIMARY KEY,         -- the new business
      by_slug       TEXT NOT NULL,            -- the one that invited it
      at            TEXT NOT NULL,
      paid_at       TEXT,                     -- its first real payment: both get a month free
      new_credit_at TEXT,                     -- the month credited to the new business (on Stripe)
      by_credit_at  TEXT                      -- the month credited to the inviter (waits until it pays by card)
    );`);
  // Every processor core starts at once on a brand-new site: another may add it first.
  if (!dir.prepare('PRAGMA table_info(signups)').all().some((c) => c.name === 'ref')) { try { dir.exec('ALTER TABLE signups ADD COLUMN ref TEXT'); } catch (e) { if (!/duplicate column/.test(e.message)) throw e; } }
  // payer: this location is a line on another location's subscription (one bill for a group).
  for (const [col, type] of [['ends_at', 'TEXT'], ['collect', 'TEXT'], ['payer', 'TEXT']]) {
    if (!dir.prepare('PRAGMA table_info(billing)').all().some((c) => c.name === col)) dir.exec(`ALTER TABLE billing ADD COLUMN ${col} ${type}`);
  }
  const now = () => new Date(clock()).toISOString();

  // ---------- the owner's Stripe keys ----------
  const cfg = () => { try { return JSON.parse(businesses.getMeta('stripe') || '{}') || {}; } catch { return {}; } };
  const hint = (k) => (k ? `${k.slice(0, 8)}…${k.slice(-4)}` : '');
  function config() {
    const c = cfg();
    return { configured: !!c.secret, live: /^(sk|rk|rkcs)_live_/.test(c.secret || ''), secret_hint: hint(c.secret), webhook_set: !!c.webhook, webhook_hint: hint(c.webhook), currency: c.currency || 'usd' };
  }
  function setConfig({ secret, webhook } = {}) {
    const c = cfg();
    if (secret !== undefined) {
      const k = String(secret || '').trim();
      if (k && !/^(sk|rk|rkcs)_(test|live)_[A-Za-z0-9]{10,}$/.test(k)) return { error: 'That doesn’t look like a Stripe secret key (it starts with sk_live_ or sk_test_).' };
      c.secret = k || undefined;
    }
    if (webhook !== undefined) {
      const k = String(webhook || '').trim();
      if (k && !/^whsec_[A-Za-z0-9]{10,}$/.test(k)) return { error: 'That doesn’t look like a Stripe webhook signing secret (it starts with whsec_).' };
      c.webhook = k || undefined;
    }
    businesses.setMeta('stripe', JSON.stringify(c));
    return { config: config() };
  }
  // POSTs carry an idempotency key, so a retried request can't make a second charge or subscription.
  async function stripe(method, path, params, idem) {
    const key = cfg().secret; if (!key) throw new Error('Online payments aren’t set up yet.');
    const res = await doFetch(`${API}${path}`, {
      method, headers: { Authorization: `Bearer ${key}`, 'Stripe-Version': STRIPE_VERSION,
        ...(method === 'POST' ? { 'Idempotency-Key': idem || crypto.randomUUID() } : {}),
        ...(params ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
      body: params ? form(params) : undefined,
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((j.error && j.error.message) || `Stripe said ${res.status}.`);
    return j;
  }
  // The Server page's "Test": can Stripe be reached with this key?
  // (A list call, which every kind of key may make, unlike /balance.)
  async function test() { await stripe('GET', '/customers?limit=1'); return { ok: true, live: config().live }; }

  const prices = () => cleanPrices(businesses.pricing().alc);
  const trialDays = () => businesses.pricing().trial_days;
  const cents = (dollars) => Math.round(dollars * 100);
  const describe = (q) => q.lines.filter((l) => l.amount).map((l) => l.label).join(' · ').slice(0, 480) || 'The basics';

  // ---------- sign up ----------
  const pickSlug = (name) => {
    const { suggestName, checkName } = require('./businesses');
    const base = (suggestName(name) || 'shuttle').slice(0, 26).replace(/-+$/, '') || 'shuttle';
    for (let i = 0; i < 50; i++) {
      const s = i ? `${base}${i + 1}` : base;
      if (!checkName(s).error && !businesses.row(s) && businesses.getMeta('home_slug') !== s) return s;
    }
    return `${base}${crypto.randomInt(1000, 9999)}`;
  };
  const getSignup = (id) => (typeof id === 'string' && /^[a-f0-9]{32}$/.test(id) ? dir.prepare('SELECT * FROM signups WHERE id = ?').get(id) : null);
  function saveBilling(slug, b) {
    const old = dir.prepare('SELECT * FROM billing WHERE slug = ?').get(slug) || {};
    const r = { ...old, ...b, slug, updated_at: now() };
    dir.prepare(`INSERT INTO billing (slug, customer, subscription, item, product, status, interval, amount, choice, email, trial_end, ends_at, collect, payer, updated_at)
                 VALUES (@slug, @customer, @subscription, @item, @product, @status, @interval, @amount, @choice, @email, @trial_end, @ends_at, @collect, @payer, @updated_at)
                 ON CONFLICT(slug) DO UPDATE SET customer=@customer, subscription=@subscription, item=@item, product=@product, status=@status,
                 interval=@interval, amount=@amount, choice=@choice, email=@email, trial_end=@trial_end, ends_at=@ends_at, collect=@collect, payer=@payer, updated_at=@updated_at`)
      .run({ customer: null, subscription: null, item: null, product: null, status: null, interval: null, amount: null, choice: null, email: null, trial_end: null, ends_at: null, collect: null, payer: null, ...r });
  }

  // A new business (or an existing one moving to a paid plan) after checkout, or straight away for
  // a free plan. Done once, however many times Stripe or the welcome page asks.
  async function fulfil(signup, session = null) {
    if (signup.status === 'done') return { slug: signup.done_slug };
    // Only one of the webhook and the welcome page makes it: the other waits for it to finish.
    if (!dir.prepare("UPDATE signups SET status = 'working' WHERE id = ? AND status = 'pending'").run(signup.id).changes) {
      for (let i = 0; i < 40; i++) {
        const s = getSignup(signup.id);
        if (s && s.status === 'done') return { slug: s.done_slug };
        if (s && s.status === 'pending') return fulfil(s, session); // the other one gave up
        await new Promise((r) => setTimeout(r, 250));
      }
      throw new Error('Still setting up. Refresh in a moment.');
    }
    try { return await make(signup, session); } catch (e) { dir.prepare("UPDATE signups SET status = 'pending' WHERE id = ? AND status = 'working'").run(signup.id); throw e; }
  }
  async function make(signup, session) {
    const choice = cleanChoice(JSON.parse(signup.choice), prices());
    const plan = { ...planFromChoice(choice, allKeys, prices()) };
    let slug = signup.slug;
    if (!slug) {
      slug = pickSlug(signup.name);
      const made = businesses.create({ slug, name: signup.name, by: session ? 'Stripe checkout' : 'Website sign-up (free)', plan });
      if (made.error) throw new Error(made.error);
    } else businesses.setPlan(slug, plan);
    const q = quote(choice, prices());
    const b = { email: signup.email, choice: JSON.stringify(choice), amount: q.month, interval: signup.interval, status: 'free' };
    if (session && session.subscription) {
      const sub = typeof session.subscription === 'object' ? session.subscription : await stripe('GET', `/subscriptions/${session.subscription}`);
      const item = sub.items && sub.items.data && sub.items.data[0];
      Object.assign(b, { customer: typeof session.customer === 'object' ? session.customer.id : session.customer, subscription: sub.id, item: item && item.id,
        product: item && item.price && (typeof item.price.product === 'object' ? item.price.product.id : item.price.product), status: sub.status,
        trial_end: sub.trial_end ? new Date(sub.trial_end * 1000).toISOString() : null });
    }
    saveBilling(slug, b);
    if (!signup.slug && signup.ref && signup.ref !== slug && businesses.row(signup.ref) && !sameCompany(signup.email, signup.ref)) {
      dir.prepare('INSERT OR IGNORE INTO invited (slug, by_slug, at) VALUES (?, ?, ?)').run(slug, signup.ref, now());
      log(`${slug}: joined with ${signup.ref}'s invite link.`);
    }
    dir.prepare("UPDATE signups SET status = 'done', done_slug = ? WHERE id = ?").run(slug, signup.id);
    if (b.customer) await settleInvites().catch((e) => log(`Invite credits: ${e.message}`)); // an inviter that just started paying gets its month
    log(`${slug}: ${signup.slug ? 'moved to a paid plan' : 'signed up'} (${q.month ? `$${q.month}/mo` : 'free'}).`);
    return { slug, created: !signup.slug };
  }

  // Start a sign-up: free plans are made now; paid ones go to Stripe checkout.
  async function checkout({ name, email, choice, interval, origin, slug = null, returnUrl = null, invite = null }) {
    const nm = String(name || '').trim().slice(0, 120); const em = String(email || '').trim().toLowerCase().slice(0, 200);
    if (!slug && !nm) return { error: 'Enter your business name.' };
    if (!/^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/.test(em)) return { error: 'Enter a valid email address.' };
    const iv = interval === 'year' ? 'year' : 'month';
    const q = quote(choice, prices());
    const id = crypto.randomBytes(16).toString('hex');
    const ref = !slug && invite ? bySlugOf(invite) : null; // an invite link only counts for a new business
    dir.prepare('INSERT INTO signups (id, created_at, name, email, choice, interval, slug, ref) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, now(), nm || slug, em, JSON.stringify(q.choice), iv, slug, ref);
    if (q.month <= 0) {
      if (slug) return { error: 'Pick at least one paid feature, or more vans or drivers.' };
      const r = await fulfil(getSignup(id));
      return { free: true, signup: id, slug: r.slug, welcome: `${origin}/welcome.html?w=${id}` };
    }
    if (!cfg().secret) return { error: 'Online payment isn’t switched on yet. Book a demo and we’ll set you up.', no_payments: true };
    const amount = cents(iv === 'year' ? q.year : q.month);
    const days = slug ? 0 : trialDays();
    const session = await stripe('POST', '/checkout/sessions', {
      mode: 'subscription', customer_email: em, client_reference_id: id, allow_promotion_codes: 'true',
      success_url: returnUrl ? `${returnUrl}${returnUrl.includes('?') ? '&' : '?'}paid=1` : `${origin}/welcome.html?s={CHECKOUT_SESSION_ID}`,
      cancel_url: returnUrl || `${origin}/#pricing`,
      metadata: { signup: id },
      line_items: [{ quantity: 1, price_data: { currency: cfg().currency || 'usd', unit_amount: amount, recurring: { interval: iv },
        product_data: { name: `Turas Lúbtha shuttle${slug ? '' : `: ${nm}`}`.slice(0, 120), description: describe(q), tax_code: TAX_CODE } } }],
      subscription_data: { metadata: { signup: id }, billing_mode: { type: 'flexible' }, ...(days ? { trial_period_days: days } : {}) },
    }, `checkout-${id}`);
    dir.prepare('UPDATE signups SET session = ? WHERE id = ?').run(session.id, id);
    return { url: session.url, signup: id };
  }

  // The welcome page: by Stripe session (after paying) or by sign-up (free). Makes the business if
  // the webhook hasn't yet, and says where to set it up.
  async function welcome({ session: sid, signup: wid }) {
    let su = null;
    if (sid) {
      if (!ID.test(String(sid))) return { error: 'That link isn’t right.' };
      su = dir.prepare('SELECT * FROM signups WHERE session = ?').get(String(sid));
      if (!su) return { error: 'We couldn’t find that sign-up.' };
      if (su.status !== 'done') {
        const s = await stripe('GET', `/checkout/sessions/${encodeURIComponent(sid)}?expand[]=subscription`);
        if (s.status !== 'complete') return { waiting: true };
        await fulfil(su, s);
        su = getSignup(su.id);
      }
    } else {
      su = getSignup(String(wid || ''));
      if (!su || su.status !== 'done' || su.session) return { error: 'We couldn’t find that sign-up.' };
    }
    const slug = su.done_slug; const d = businesses.details(slug);
    if (!d) return { error: 'That business isn’t here any more.' };
    const b = dir.prepare('SELECT * FROM billing WHERE slug = ?').get(slug) || {};
    return { slug, name: d.name, setup_done: d.setup_done, setup_code: d.setup_done ? null : d.setup_code, trial_end: b.trial_end || null, amount: b.amount || 0, interval: b.interval || 'month' };
  }

  // ---------- Stripe's webhook ----------
  function verify(raw, header) {
    const secret = cfg().webhook; if (!secret) return false;
    const parts = Object.fromEntries(String(header || '').split(',').map((x) => x.split('=')).filter((x) => x.length === 2).map(([k, v]) => [k.trim(), v.trim()]));
    const t = Number(parts.t); if (!t || Math.abs(clock() / 1000 - t) > 300) return false;
    const want = crypto.createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex');
    const sigs = String(header).split(',').filter((x) => x.trim().startsWith('v1=')).map((x) => x.trim().slice(3));
    return sigs.some((s) => s.length === want.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(want)));
  }
  // The location that pays (its own row, payer empty), and every location on that subscription.
  const slugBySub = (id) => (dir.prepare('SELECT slug FROM billing WHERE subscription = ? ORDER BY payer IS NOT NULL').get(String(id)) || {}).slug;
  const slugsBySub = (id) => dir.prepare('SELECT slug FROM billing WHERE subscription = ? ORDER BY payer IS NOT NULL').all(String(id)).map((r) => r.slug);
  // Ended for good: back to the free basics (everything they set up stays).
  function toFree(slug, why) {
    const { planFromPreset } = require('./businesses');
    const b = dir.prepare('SELECT choice FROM billing WHERE slug = ?').get(slug) || {};
    let choice = null; try { choice = b.choice ? JSON.parse(b.choice) : null; } catch { choice = null; }
    // They chose a $0 plan themselves (it waited for the paid month to end): use it.
    if (choice && quote(choice, prices()).month <= 0) businesses.setPlan(slug, planFromChoice(quote(choice, prices()).choice, allKeys, prices()));
    else businesses.setPlan(slug, planFromPreset('free'));
    const was = dir.prepare('SELECT subscription, amount, status FROM billing WHERE slug = ?').get(slug) || {};
    const payerOf = (dir.prepare('SELECT payer FROM billing WHERE slug = ?').get(slug) || {}).payer;
    if (!payerOf && was.subscription && Number(was.amount) > 0 && dir.prepare("SELECT 1 FROM money WHERE slug = ? AND kind = 'paid'").get(slug)) money(slug, 'ended', was.amount, `ended:${was.subscription}`);
    saveBilling(slug, { status: 'canceled', subscription: null, item: null, amount: 0, ends_at: null, payer: null });
    log(`${slug}: subscription ended (${why}); now on the free basics.`);
  }
  async function webhook(raw, header) {
    if (!verify(raw, header)) return { status: 400, error: 'Bad signature.' };
    let ev; try { ev = JSON.parse(raw); } catch { return { status: 400, error: 'Bad body.' }; }
    const o = (ev.data && ev.data.object) || {};
    if (ev.type === 'checkout.session.completed') {
      const su = getSignup(o.metadata && o.metadata.signup);
      if (su) await fulfil(su, o);
    } else if (ev.type === 'customer.subscription.updated' || ev.type === 'customer.subscription.created') {
      for (const slug of slugsBySub(o.id)) {
        if (o.status === 'canceled' || o.status === 'incomplete_expired') toFree(slug, o.status);
        else saveBilling(slug, { status: o.status, trial_end: o.trial_end ? new Date(o.trial_end * 1000).toISOString() : null, ends_at: o.cancel_at ? new Date(o.cancel_at * 1000).toISOString() : null });
      }
    } else if (ev.type === 'customer.subscription.deleted') {
      for (const slug of slugsBySub(o.id)) toFree(slug, 'cancelled');
    } else if (ev.type === 'invoice.payment_failed') {
      const all = slugsBySub(subOfInvoice(o));
      for (const slug of all) saveBilling(slug, { status: 'past_due' });
      if (all.length) log(`${all[0]}: a payment failed; Stripe will try again.`);
    } else if (ev.type === 'invoice.paid') {
      const all = slugsBySub(subOfInvoice(o)); const slug = all[0];
      for (const other of all.slice(1)) saveBilling(other, { status: 'active' });
      if (slug) {
        saveBilling(slug, { status: 'active' });
        const paid = (Number(o.amount_paid) || 0) / 100;
        if (paid > 0) {
          if (!dir.prepare("SELECT 1 FROM money WHERE slug = ? AND kind = 'paid'").get(slug)) money(slug, 'new', paid, `new:${slug}`);
          money(slug, 'paid', paid, `inv:${o.id || ev.id}`);
        }
        // A business that came in with an invite link paid for real (not a $0 trial invoice): both get a month free.
        if (Number(o.amount_paid) > 0 && dir.prepare('UPDATE invited SET paid_at = ? WHERE slug = ? AND paid_at IS NULL').run(now(), slug).changes) log(`${slug}: first payment on an invite; a month free for both.`);
        await settleInvites().catch((e) => log(`Invite credits: ${e.message}`));
      }
    }
    return { status: 200, ok: true };
  }

  // ---------- Invite a business: a month free for both once the new one pays ----------
  const CODE_ABC = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O or 1/I/L to misread
  function codeOf(slug) {
    const had = dir.prepare('SELECT code FROM invite_codes WHERE slug = ?').get(slug); if (had) return had.code;
    for (let i = 0; i < 20; i++) {
      const code = Array.from(crypto.randomBytes(8), (b) => CODE_ABC[b % CODE_ABC.length]).join('');
      if (dir.prepare('INSERT OR IGNORE INTO invite_codes (slug, code, created_at) VALUES (?, ?, ?)').run(slug, code, now()).changes) return code;
    }
    throw new Error('Couldn’t make an invite code.');
  }
  // Inviting yourself doesn't count: the same email, or the same company email address (not gmail and the like).
  const FREE_MAIL = new Set(['gmail.com', 'googlemail.com', 'yahoo.com', 'hotmail.com', 'outlook.com', 'live.com', 'msn.com', 'icloud.com', 'me.com', 'aol.com', 'proton.me', 'protonmail.com', 'gmx.com', 'mail.com', 'yandex.com', 'zoho.com']);
  function sameCompany(email, bySlug) {
    const b = dir.prepare('SELECT email FROM billing WHERE slug = ?').get(bySlug); const theirs = String((b && b.email) || '').toLowerCase().trim();
    const mine = String(email || '').toLowerCase().trim(); if (!theirs || !mine) return false;
    const dom = (e) => e.split('@').pop();
    if (mine === theirs || (dom(mine) === dom(theirs) && !FREE_MAIL.has(dom(mine)))) { log(`An invite from ${bySlug} wasn’t counted: same email or company as theirs.`); return true; }
    return false;
  }
  const bySlugOf = (code) => { const c = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12); return c ? (dir.prepare('SELECT slug FROM invite_codes WHERE code = ?').get(c) || {}).slug || null : null; };
  // A month of what they pay now, as credit on their Stripe account (used on the next invoices).
  async function creditMonth(slug, why, idem) {
    const b = dir.prepare('SELECT * FROM billing WHERE slug = ?').get(slug);
    const amt = cents(Number(b && b.amount) || 0);
    if (!b || !b.customer || !b.subscription || b.collect === 'invoice' || ['canceled', 'free'].includes(b.status) || amt <= 0) return false; // not paying by card (yet): waits
    await stripe('POST', `/customers/${encodeURIComponent(b.customer)}/balance_transactions`, { amount: -amt, currency: cfg().currency || 'usd', description: why.slice(0, 350) }, idem);
    money(slug, 'free_month', amt / 100, `free:${idem}`);
    return true;
  }
  async function settleInvites() {
    if (!cfg().secret) return;
    const due = dir.prepare('SELECT * FROM invited WHERE paid_at IS NOT NULL AND (new_credit_at IS NULL OR by_credit_at IS NULL)').all();
    const nameOf = (s) => (businesses.details(s) || { name: s }).name;
    for (const r of due) {
      if (!r.new_credit_at && await creditMonth(r.slug, `A month free: thanks for joining through ${nameOf(r.by_slug)}`, `invite-new-${r.slug}`)) {
        dir.prepare('UPDATE invited SET new_credit_at = ? WHERE slug = ?').run(now(), r.slug); log(`${r.slug}: a month credited (joined by invite).`);
      }
      if (!r.by_credit_at && businesses.row(r.by_slug) && await creditMonth(r.by_slug, `A month free: thanks for inviting ${nameOf(r.slug)}`, `invite-by-${r.slug}`)) {
        dir.prepare('UPDATE invited SET by_credit_at = ? WHERE slug = ?').run(now(), r.slug); log(`${r.by_slug}: a month credited (invited ${r.slug}).`);
      }
    }
  }
  // Settings → Billing → Invite a business: the link, and who joined with it.
  function invite(slug, site) {
    const code = codeOf(slug);
    const joined = dir.prepare('SELECT * FROM invited WHERE by_slug = ? ORDER BY at DESC').all(slug).map((r) => ({
      name: (businesses.details(r.slug) || { name: 'A business that left' }).name, at: r.at,
      status: r.by_credit_at ? 'credited' : r.paid_at ? 'owed' : 'waiting' }));
    return { code, url: `${String(site || '').replace(/\/+$/, '')}/?invite=${code}`, payments_on: !!cfg().secret, joined };
  }
  // What a business should hear about (src/nudges.js emails it once each): who joined with its link,
  // and free months added, from the last 30 days.
  function inviteNews(slug) {
    const since = new Date(clock() - 30 * 86400000).toISOString(); const out = [];
    const nameOf = (s) => (businesses.details(s) || { name: 'A business' }).name;
    for (const r of dir.prepare('SELECT * FROM invited WHERE by_slug = ?').all(slug)) {
      if (r.at >= since) out.push({ key: `joined:${r.slug}`, kind: 'joined', other: nameOf(r.slug) });
      if (r.by_credit_at && r.by_credit_at >= since) out.push({ key: `credit_by:${r.slug}`, kind: 'credit_by', other: nameOf(r.slug) });
    }
    const mine = dir.prepare('SELECT * FROM invited WHERE slug = ?').get(slug);
    if (mine && mine.new_credit_at && mine.new_credit_at >= since) out.push({ key: `credit_new:${slug}`, kind: 'credit_new', other: nameOf(mine.by_slug) });
    return out;
  }
  // Server → Businesses → Invites: every business that came in through another, and where each free month is.
  function allInvites() {
    const nameOf = (s) => { const d = businesses.details(s); return d ? d.name : null; };
    const month = (slug) => { const b = dir.prepare('SELECT amount FROM billing WHERE slug = ?').get(slug); return b ? Number(b.amount) || 0 : 0; };
    return dir.prepare('SELECT * FROM invited ORDER BY at DESC').all().map((r) => ({
      slug: r.slug, name: nameOf(r.slug), by_slug: r.by_slug, by_name: nameOf(r.by_slug), at: r.at, paid_at: r.paid_at,
      new_credit: r.new_credit_at ? 'done' : r.paid_at ? 'owed' : 'waiting', new_credit_at: r.new_credit_at, new_month: month(r.slug),
      by_credit: r.by_credit_at ? 'done' : r.paid_at ? 'owed' : 'waiting', by_credit_at: r.by_credit_at, by_month: month(r.by_slug) }));
  }
  const invitedBy = (slug) => { const r = dir.prepare('SELECT by_slug FROM invited WHERE slug = ?').get(slug); return r ? r.by_slug : null; };

  // ---------- a business's own billing (Settings → Billing) ----------
  function info(slug) {
    const b = dir.prepare('SELECT * FROM billing WHERE slug = ?').get(slug) || null;
    const P = prices();
    let choice; try { choice = b && b.choice ? JSON.parse(b.choice) : null; } catch { choice = null; }
    if (!choice) choice = choiceFromPlan(businesses.getPlan(slug));
    const q = quote(choice, P);
    return {
      payments_on: !!cfg().secret, subscribed: !!(b && b.subscription), status: b ? b.status : null, interval: (b && b.interval) || 'month',
      trial_end: b && b.trial_end, ends_at: b && b.ends_at, collect: (b && b.collect) || 'card', email: b && b.email, choice: q.choice, quote: q,
      payer: b && b.payer ? { slug: b.payer, name: nameOf(b.payer) } : null,
      on_my_bill: b && b.subscription && !b.payer ? dir.prepare('SELECT slug, amount FROM billing WHERE payer = ?').all(slug).map((r) => ({ slug: r.slug, name: nameOf(r.slug), amount: r.amount })) : [],
      prices: P, paid: require('./pricing').paidList(P), always: require('./pricing').alwaysIncluded(), trial_days: trialDays(),
    };
  }
  // The business picks new vans, drivers or features. With a subscription, Stripe's price changes
  // too (prorated). Without one, a paid plan needs checkout first (returns its address).
  async function change(slug, choice, { origin, returnUrl, email } = {}) {
    const P = prices(); const q = quote(choice, P);
    const b = dir.prepare('SELECT * FROM billing WHERE slug = ?').get(slug);
    if (b && b.subscription) {
      const riders = b.payer ? [] : dir.prepare('SELECT slug FROM billing WHERE payer = ?').all(slug);
      if (q.month <= 0 && riders.length) return { error: `Other locations are on this bill (${riders.map((r) => nameOf(r.slug)).join(', ')}). Take them off it first, in Settings → Locations.` };
      if (q.month <= 0 && !b.payer) {
        // Stripe's advice: cancel at the end of the paid period. They keep what they paid for
        // until then; the webhook moves them to this plan when it ends.
        const sub = await stripe('POST', `/subscriptions/${b.subscription}`, { cancel_at_period_end: 'true' });
        if (sub.status === 'trialing' || !sub.cancel_at) {
          // Still in the free trial (nothing paid): stop now.
          await stripe('DELETE', `/subscriptions/${b.subscription}`);
          businesses.setPlan(slug, planFromChoice(q.choice, allKeys, P));
          saveBilling(slug, { status: 'free', subscription: null, item: null, amount: 0, ends_at: null, choice: JSON.stringify(q.choice) });
          return { ok: true, quote: q };
        }
        const ends = new Date(sub.cancel_at * 1000).toISOString();
        saveBilling(slug, { ends_at: ends, choice: JSON.stringify(q.choice) });
        log(`${slug}: cancelled; paid features stay until ${ends.slice(0, 10)}.`);
        return { ok: true, quote: q, ends_at: ends };
      }
      const amount = cents((b.interval === 'year' ? q.year : q.month));
      if (b.payer) {
        // A line on another location's bill: only its own line's price changes.
        const it = await stripe('POST', `/subscription_items/${b.item}`, { proration_behavior: 'create_prorations',
          price_data: { currency: cfg().currency || 'usd', product: b.product, unit_amount: amount, recurring: { interval: b.interval || 'month' } } });
        businesses.setPlan(slug, planFromChoice(q.choice, allKeys, P));
        saveBilling(slug, { item: it.id || b.item, amount: q.month, choice: JSON.stringify(q.choice) });
        log(`${slug}: plan changed to $${q.month}/mo (on ${b.payer}'s bill).`);
        return { ok: true, quote: q };
      }
      await stripe('POST', `/subscriptions/${b.subscription}`, {
        proration_behavior: 'create_prorations', cancel_at_period_end: 'false',
        items: [{ id: b.item, price_data: { currency: cfg().currency || 'usd', product: b.product, unit_amount: amount, recurring: { interval: b.interval || 'month' } } }],
      });
      // The item gets a new price: keep its id for next time.
      const sub = await stripe('GET', `/subscriptions/${b.subscription}`);
      const item = sub.items && sub.items.data && sub.items.data[0];
      businesses.setPlan(slug, planFromChoice(q.choice, allKeys, P));
      saveBilling(slug, { item: item ? item.id : b.item, amount: q.month, ends_at: null, choice: JSON.stringify(q.choice) });
      log(`${slug}: plan changed to $${q.month}/mo.`);
      return { ok: true, quote: q };
    }
    if (q.month <= 0) {
      businesses.setPlan(slug, planFromChoice(q.choice, allKeys, P));
      saveBilling(slug, { status: 'free', amount: 0, choice: JSON.stringify(q.choice) });
      return { ok: true, quote: q };
    }
    const r = await checkout({ name: slug, email: email || (b && b.email), choice: q.choice, interval: 'month', origin, slug, returnUrl });
    if (r.no_payments) return { error: 'Paying online isn’t switched on yet. Send Turas Lúbtha a message (Help) and we’ll change your plan for you.' };
    return r.error ? r : { checkout: r.url, quote: q };
  }
  // ---------- One bill for a group: other locations as lines on this location's subscription ----------
  const nameOf = (slug) => { const d = businesses.details(slug); return (d && d.name) || slug; };
  // Every location in the group: what it pays, and on whose bill.
  function groupBill(slugs) {
    const P = prices();
    return slugs.map((slug) => {
      const b = dir.prepare('SELECT * FROM billing WHERE slug = ?').get(slug) || {};
      const month = quote(choiceFromPlan(businesses.getPlan(slug)), P).month;
      return { slug, name: nameOf(slug), month, interval: b.interval || 'month', status: b.status || null, own_bill: !!(b.subscription && !b.payer),
        payer: b.payer ? { slug: b.payer, name: nameOf(b.payer) } : null, collect: b.collect || 'card' };
    });
  }
  async function joinBill(slug, payerSlug) {
    if (slug === payerSlug) return { error: 'That’s this location.' };
    const p = dir.prepare('SELECT * FROM billing WHERE slug = ?').get(payerSlug);
    if (!p || !p.subscription || p.payer) return { error: 'This location needs its own paid plan first (Settings → Billing). Then the others can go on its bill.' };
    if (!['active', 'trialing', 'past_due'].includes(p.status)) return { error: 'This location’s plan isn’t active right now.' };
    const b = dir.prepare('SELECT * FROM billing WHERE slug = ?').get(slug) || {};
    if (b.payer === payerSlug && b.subscription) return { ok: true, already: true };
    if (b.subscription && !b.payer) return { error: `${nameOf(slug)} pays on its own right now. Cancel its plan there first (Settings → Billing), then put it on this bill.` };
    if (b.payer) return { error: `${nameOf(slug)} is already on ${nameOf(b.payer)}’s bill.` };
    const P = prices(); const q = quote(choiceFromPlan(businesses.getPlan(slug)), P);
    const tag = crypto.randomBytes(6).toString('hex');
    const product = await stripe('POST', '/products', { name: `Turas Lúbtha shuttle: ${nameOf(slug)}`.slice(0, 120), description: describe(q), tax_code: TAX_CODE, metadata: { business: slug } }, `prod-${slug}-${tag}`);
    const item = await stripe('POST', '/subscription_items', {
      subscription: p.subscription, proration_behavior: 'create_prorations', metadata: { business: slug },
      price_data: { currency: cfg().currency || 'usd', product: product.id, unit_amount: cents(p.interval === 'year' ? q.year : q.month), recurring: { interval: p.interval || 'month' } },
    }, `si-${slug}-${tag}`);
    saveBilling(slug, { customer: p.customer, subscription: p.subscription, item: item.id, product: product.id, status: p.status, interval: p.interval, amount: q.month,
      choice: JSON.stringify(q.choice), email: p.email, collect: p.collect, trial_end: p.trial_end, ends_at: null, payer: payerSlug });
    log(`${slug}: now on ${payerSlug}'s bill ($${q.month}/mo).`);
    return { ok: true, amount: q.month };
  }
  // Off the group's bill: its line comes off the subscription (prorated), and it goes to the free
  // basics until it picks a plan of its own.
  async function leaveBill(slug) {
    const b = dir.prepare('SELECT * FROM billing WHERE slug = ?').get(slug);
    if (!b || !b.payer || !b.subscription) return { error: 'This location isn’t on another location’s bill.' };
    if (b.item) await stripe('DELETE', `/subscription_items/${b.item}`, { proration_behavior: 'create_prorations' });
    const { planFromPreset } = require('./businesses');
    businesses.setPlan(slug, planFromPreset('free'));
    saveBilling(slug, { status: 'free', customer: null, subscription: null, item: null, product: null, amount: 0, ends_at: null, payer: null, collect: null });
    log(`${slug}: taken off ${b.payer}'s bill; now on the free basics.`);
    return { ok: true };
  }
  // Stripe's page for their card and invoices (and cancelling).
  async function portal(slug, returnUrl) {
    const b = dir.prepare('SELECT customer FROM billing WHERE slug = ?').get(slug);
    if (!b || !b.customer) return { error: 'There’s no card on file yet.' };
    const s = await stripe('POST', '/billing_portal/sessions', { customer: b.customer, return_url: returnUrl });
    return { url: s.url };
  }
  // For the owner's Businesses list.
  const statusOf = (slug) => { const b = dir.prepare('SELECT status, amount, interval, trial_end, ends_at, collect, payer FROM billing WHERE slug = ?').get(slug); return b || null; };

  // Dealer groups that pay by invoice (bank transfer or card, net terms) instead of a card on
  // file: the owner starts it from Server → Businesses. Stripe emails an invoice every month
  // (or year) for what the business has; Settings → Billing changes keep working.
  async function billByInvoice(slug, { email, days = 30, interval = 'month' } = {}) {
    const d = businesses.details(slug); if (!d) return { error: 'There’s no business with that name.' };
    const em = String(email || '').trim().toLowerCase();
    if (!/^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/.test(em)) return { error: 'Enter the email the invoices go to.' };
    const due = Math.max(1, Math.min(90, Math.round(Number(days) || 30)));
    const iv = interval === 'year' ? 'year' : 'month';
    const b = dir.prepare('SELECT * FROM billing WHERE slug = ?').get(slug);
    if (b && b.subscription) return { error: b.payer ? `This business is on ${nameOf(b.payer)}’s bill. Invoice that one instead.` : 'This business already has a subscription. Cancel it first (or change it in Settings → Billing).' };
    // What the owner has set under Features & limits is what gets invoiced.
    const P = prices(); const q = quote(choiceFromPlan(businesses.getPlan(slug)), P);
    if (q.month <= 0) return { error: 'This business is on the free basics: there’s nothing to invoice.' };
    const tag = crypto.randomBytes(6).toString('hex');
    const customer = (b && b.customer) || (await stripe('POST', '/customers', { name: d.name, email: em, metadata: { business: slug } }, `cus-${slug}-${tag}`)).id;
    const product = await stripe('POST', '/products', { name: `Turas Lúbtha shuttle: ${d.name}`.slice(0, 120), description: describe(q), tax_code: TAX_CODE, metadata: { business: slug } }, `prod-${slug}-${tag}`);
    const sub = await stripe('POST', '/subscriptions', {
      customer, collection_method: 'send_invoice', days_until_due: due, billing_mode: { type: 'flexible' },
      items: [{ price_data: { currency: cfg().currency || 'usd', product: product.id, unit_amount: cents(iv === 'year' ? q.year : q.month), recurring: { interval: iv } } }],
      metadata: { business: slug },
    }, `sub-${slug}-${tag}`);
    const item = sub.items && sub.items.data && sub.items.data[0];
    saveBilling(slug, { customer, subscription: sub.id, item: item && item.id, product: product.id, status: sub.status, interval: iv, amount: q.month,
      choice: JSON.stringify(q.choice), email: em, collect: 'invoice', ends_at: null });
    log(`${slug}: billed by invoice to ${em} (net ${due}, $${q.month}/mo).`);
    return { ok: true, subscription: sub.id, status: sub.status, amount: q.month, days: due };
  }

  // ---------- The monthly money summary (month: 'YYYY-MM', in UTC) ----------
  function moneyMonth(month) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(month))) return null;
    const [y, m] = month.split('-').map(Number);
    const from = new Date(Date.UTC(y, m - 1, 1)).toISOString(); const to = new Date(Date.UTC(y, m, 1)).toISOString();
    const rows = dir.prepare('SELECT * FROM money WHERE at >= ? AND at < ? ORDER BY at').all(from, to);
    const name = (slug) => { const d = businesses.details(slug); return d ? d.name : slug; };
    const r2 = (n) => Math.round(n * 100) / 100;
    const pick = (kind) => rows.filter((x) => x.kind === kind).map((x) => ({ slug: x.slug, name: name(x.slug), amount: x.amount, at: x.at }));
    const paid = rows.filter((x) => x.kind === 'paid');
    const now_ = dir.prepare("SELECT slug, amount, interval FROM billing WHERE subscription IS NOT NULL AND amount > 0 AND status IN ('active', 'past_due', 'trialing') AND ends_at IS NULL").all();
    const leaving_ = dir.prepare("SELECT COUNT(*) AS n FROM billing WHERE subscription IS NOT NULL AND ends_at IS NOT NULL").get().n;
    const free = pick('free_month');
    return {
      month, earned: r2(paid.reduce((n, x) => n + x.amount, 0)), payments: paid.length,
      new: pick('new'), ended: pick('ended'), free_months: free, free_given: r2(free.reduce((n, x) => n + x.amount, 0)),
      // Right now (not just this month): what comes in each month, and from how many businesses.
      monthly_now: r2(now_.reduce((n, x) => n + Number(x.amount || 0), 0)), paying_now: now_.length, cancelling_now: leaving_,
    };
  }
  // A whole year of money, for the accountant: each payment (marking first payments), free month and cancellation.
  function moneyYear(year) {
    const y = Number(year); if (!Number.isInteger(y) || y < 2000 || y > 2100) return null;
    const rows = dir.prepare("SELECT * FROM money WHERE kind != 'new' AND at >= ? AND at < ? ORDER BY at, id").all(`${y}-01-01`, `${y + 1}-01-01`);
    const firstPaid = new Map(); // each business's earliest payment (by date, then by when it was recorded)
    for (const r of dir.prepare("SELECT slug, id FROM money WHERE kind = 'paid' ORDER BY at DESC, id DESC").all()) firstPaid.set(r.slug, r.id);
    const names = new Map();
    const name = (slug) => { if (!names.has(slug)) { const d = businesses.details(slug); names.set(slug, d ? d.name : slug); } return names.get(slug); };
    return rows.map((r) => ({ at: r.at, slug: r.slug, name: name(r.slug), kind: r.kind, amount: r.amount, first: r.kind === 'paid' && firstPaid.get(r.slug) === r.id,
      stripe: r.kind === 'paid' ? r.ref.replace(/^inv:/, '') : '' }));
  }
  // Businesses whose card payment didn't go through (Stripe is still trying), oldest first.
  const behind = () => dir.prepare("SELECT slug, amount, status, email, collect, updated_at FROM billing WHERE subscription IS NOT NULL AND status IN ('past_due', 'unpaid') ORDER BY updated_at").all()
    .map((r) => { const d = businesses.details(r.slug); return { ...r, name: d ? d.name : r.slug }; });
  // Months that have anything in them, newest first (for the picker), always including this month.
  const moneyMonths = () => {
    const cur = new Date().toISOString().slice(0, 7);
    const got = dir.prepare("SELECT DISTINCT substr(at, 1, 7) AS m FROM money ORDER BY m DESC LIMIT 36").all().map((r) => r.m);
    return [...new Set([cur, ...got])].sort().reverse();
  };

  // ---------- "Why are you leaving?" (asked when a business cancels or drops to Free) ----------
  dir.exec(`CREATE TABLE IF NOT EXISTS leaving (
    id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT NOT NULL, slug TEXT NOT NULL,
    reasons TEXT NOT NULL DEFAULT '[]', comment TEXT, was_month REAL, by TEXT)`);
  const LEAVE_REASONS = ['price', 'not_using', 'missing', 'hard', 'switched', 'closing', 'season', 'other'];
  function leaving(slug, { reasons, comment, by } = {}) {
    const list = Array.isArray(reasons) ? [...new Set(reasons.filter((r) => LEAVE_REASONS.includes(r)))] : [];
    const text = String(comment == null ? '' : comment).replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, ' ').trim().slice(0, 1000);
    if (!list.length && !text) return { error: 'Pick a reason or write a few words.' };
    // One answer a day per business is plenty.
    if (dir.prepare('SELECT 1 FROM leaving WHERE slug = ? AND created_at > ?').get(slug, new Date(Date.now() - 86400000).toISOString())) return { ok: true, already: true };
    const b = dir.prepare('SELECT amount FROM billing WHERE slug = ?').get(slug);
    dir.prepare('INSERT INTO leaving (created_at, slug, reasons, comment, was_month, by) VALUES (?, ?, ?, ?, ?, ?)')
      .run(now(), slug, JSON.stringify(list), text || null, b ? Number(b.amount) || 0 : 0, by ? String(by).slice(0, 200) : null);
    log(`${slug}: said why they're leaving (${list.join(', ') || 'a note'}).`);
    return { ok: true };
  }
  const allLeaving = () => dir.prepare('SELECT * FROM leaving ORDER BY id DESC LIMIT 300').all().map((r) => {
    const d = businesses.details ? businesses.details(r.slug) : null;
    let reasons = []; try { reasons = JSON.parse(r.reasons); } catch { /* none */ }
    return { ...r, reasons, name: d ? d.name : r.slug, gone: !d };
  });

  return { config, setConfig, test, checkout, welcome, webhook, verify, info, change, portal, statusOf, billByInvoice, groupBill, joinBill, leaveBill, fulfil, invite, invitedBy, inviteNews, allInvites, settleInvites, leaving, allLeaving, LEAVE_REASONS, moneyMonth, moneyMonths, moneyYear, behind, quote: (c) => quote(c, prices()), prices };
}

module.exports = { createBilling, form, subOfInvoice, STRIPE_VERSION };
