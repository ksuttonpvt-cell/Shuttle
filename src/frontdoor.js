// The shared sign-in ("front door") and the address router.
//
// Sign in once, with your email and password, at app.turaslubtha.com (or the website's Sign in
// page). The password is checked in each business's own database; when it matches, a one-time
// hand-off (60 seconds, used once) takes you to your business's own address, already signed in.
// It never says whether an email exists or which businesses there are: a wrong email and a
// wrong password get the same answer.
const path = require('node:path');
const express = require('express');
const { verifyPasswordAsync } = require('./auth');
const { checkCode, twoStepOn } = require('./areas/sign-in/twostep');

const FRONT_NAMES = ['app']; // app.<domain> is the shared sign-in

function hostOf(req) { return String(req.headers.host || '').toLowerCase().replace(/:\d+$/, ''); }
function portOf(req) { const m = String(req.headers.host || '').match(/:(\d+)$/); return m ? m[1] : ''; }

// Which part of the system an address belongs to:
//   { front: true }            app.turaslubtha.com (and app.localhost on this PC)
//   { slug: 'pinevalley' }     pinevalley.turaslubtha.com (and pinevalley.localhost)
//   { home: true }             anything else: the PC's own shuttle and the website, as before
// domain can be a list: businesses also work under the home shuttle's own address while
// testing (pinevalley.example.com as well as pinevalley.turaslubtha.com).
function routeOf(host, domain) {
  for (const d of [...[].concat(domain || []), 'localhost']) {
    if (!d || !host.endsWith(`.${d}`)) continue;
    const sub = host.slice(0, -(d.length + 1));
    if (!sub || sub.includes('.')) return { home: true };
    if (sub === 'www' || sub === 'website') return { home: true }; // the website, served by the home app
    if (FRONT_NAMES.includes(sub)) return { front: true };
    return { slug: sub };
  }
  return { home: true };
}

// Which of the business domains an address is under (the first one when it's none of them).
function domainFor(host, domains) {
  const h = String(host || '').toLowerCase().replace(/:\d+$/, '');
  return domains.find((d) => h === d || h.endsWith(`.${d}`)) || domains[0];
}
// The home shuttle's own address (from Settings → Web address), without "www.".
function hostOfUrl(u) { try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; } }

function createFrontDoor({ businesses, homeDb, domain, domains: domainsOf, siteDir = path.join(__dirname, '..', 'site'), homeUrl = () => '' }) {
  const domains = domainsOf || (() => [domain]);
  const app = express();
  app.set('trust proxy', 'loopback');
  app.disable('x-powered-by');
  // The shared sign-in isn't for search engines: only the website (turaslubtha.com) is.
  const NO_ROBOTS = 'User-agent: *\nDisallow: /\n';
  app.use((req, res, next) => { res.setHeader('X-Robots-Tag', 'noindex, nofollow'); if (req.path === '/robots.txt') return res.type('text').send(NO_ROBOTS); next(); });
  // Stripe tells us about payments here. Its signature is checked on the exact bytes it sent,
  // so this route reads the raw body (before the JSON reader below).
  app.post('/api/stripe/webhook', express.raw({ type: '*/*', limit: '1mb' }), async (req, res) => {
    const billing = businesses.billing;
    if (!billing) return res.status(404).json({ error: 'Not found.' });
    try {
      const r = await billing.webhook(Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '', req.get('stripe-signature'));
      res.status(r.status).json(r.ok ? { received: true } : { error: r.error });
    } catch (e) { console.error('Stripe webhook:', e.message); res.status(500).json({ error: 'Try again.' }); }
  });
  app.use(express.json({ limit: '10kb' }));

  // Wrong passwords: 10 per 15 minutes for one email from one address, 30 for one email overall.
  const fails = new Map();
  const WINDOW = 15 * 60000;
  const count = (k) => { const a = (fails.get(k) || []).filter((t) => t > Date.now() - WINDOW); if (a.length) fails.set(k, a); else fails.delete(k); return a.length; };
  const fail = (k) => { fails.set(k, [...(fails.get(k) || []), Date.now()]); if (fails.size > 20000) fails.clear(); };
  const clientIp = (req) => {
    const peer = req.socket.remoteAddress || '';
    const local = peer === '127.0.0.1' || peer === '::1' || peer === '::ffff:127.0.0.1';
    return (local && req.get('cf-connecting-ip')) || req.ip || peer;
  };

  // The website's address: https://turaslubtha.com (http://website.localhost:3000 on this PC).
  const siteBase = (req) => {
    const host = hostOf(req);
    return host === 'localhost' || host.endsWith('.localhost') ? `http://website.localhost${portOf(req) ? `:${portOf(req)}` : ''}` : `https://${domains()[0]}`;
  };
  // Where a business lives, as a full address the browser can go to.
  function baseFor(req, slug) {
    const host = hostOf(req);
    if (!slug) {
      // This PC's own shuttle: at turaslubtha.com/<its name>, or its own address if it has none.
      const hs = businesses.getMeta('home_slug');
      if (hs) return `${siteBase(req)}/${hs}`;
      const hh = businesses.getMeta('home_host');
      return (homeUrl() || (hh ? `https://${hh}` : '')).replace(/\/+$/, '');
    }
    return `${siteBase(req)}/${slug}`;
  }
  const nameOf = (db, fallback) => {
    try { return (db.prepare("SELECT value FROM settings WHERE key = 'dealer_name'").get() || {}).value || fallback; } catch { return fallback; }
  };

  app.post('/api/frontdoor/signin', async (req, res) => {
    const text = (v) => (typeof v === 'string' ? v : ''); // a list or object is no email or password
    const email = text(req.body && req.body.email).trim().slice(0, 200);
    const password = text(req.body && req.body.password).slice(0, 200);
    // The Spanish sign-in page hears back in Spanish.
    const T = (en, es) => (req.body && req.body.lang === 'es' ? es : en);
    if (!email || !password) return res.status(400).json({ error: T('Enter your email and password.', 'Escribe tu correo y tu contraseña.') });
    const ipKey = `${clientIp(req)}|${email.toLowerCase()}`; const anyKey = `any|${email.toLowerCase()}`;
    if (count(ipKey) >= 10 || count(anyKey) >= 30) return res.status(429).json({ error: T('Too many attempts. Try again in 15 minutes.', 'Demasiados intentos. Inténtalo de nuevo en 15 minutos.') });

    // Every place this email has an account: the home shuttle and each business.
    const places = [{ slug: '', db: homeDb, name: nameOf(homeDb, 'Your shuttle'), paused: false }];
    for (const b of businesses.list()) {
      try { const e = businesses.load(b.slug); places.push({ slug: b.slug, db: e.db, name: nameOf(e.db, b.name), paused: b.paused }); } catch { /* skip a broken one */ }
    }
    const matches = [];
    let checked = 0;
    for (const p of places) {
      let u = null;
      try { u = p.db.prepare('SELECT * FROM users WHERE email = ? AND COALESCE(support, 0) = 0').get(email); } catch { /* no table yet */ }
      if (!u) continue;
      checked++;
      if (await verifyPasswordAsync(password, u.password_hash)) matches.push({ ...p, user: u });
    }
    if (!checked) await verifyPasswordAsync(password, undefined); // same time whether or not the email exists
    const usable = matches.filter((m) => m.user.active);
    if (!usable.length) {
      if (matches.some((m) => m.user.signup_at)) return res.status(403).json({ error: T('Your account is waiting for a shuttle manager to approve it. You can sign in as soon as they do.', 'Tu cuenta está esperando la aprobación de un gerente del shuttle. Podrás entrar en cuanto la apruebe.') });
      fail(ipKey); fail(anyKey);
      return res.status(401).json({ error: T('Email or password is incorrect.', 'El correo o la contraseña no son correctos.') });
    }
    let open = usable.filter((m) => !m.paused);
    // Two-step sign-in (src/areas/sign-in/twostep.js): an account with it on also needs the 6-digit code
    // from its authenticator app. Places whose code doesn't match aren't offered.
    const needing = open.filter((m) => twoStepOn(m.user));
    if (needing.length) {
      const code = text(req.body && req.body.code).slice(0, 20);
      if (!code) return res.status(401).json({ need_code: true, error: T('Enter the 6-digit code from your authenticator app.', 'Escribe el código de 6 dígitos de tu app de autenticación.') });
      const passed = needing.filter((m) => checkCode(m.db, m.user, code));
      if (!passed.length) { fail(ipKey); fail(anyKey); return res.status(401).json({ need_code: true, error: T('That code didn’t match. Type the newest code from your authenticator app.', 'Ese código no coincide. Escribe el código más reciente de tu app de autenticación.') }); }
      open = open.filter((m) => !twoStepOn(m.user) || passed.includes(m));
    }
    if (!open.length) return res.status(403).json({ error: T('This business is paused right now. Contact Turas Lúbtha to turn it back on.', 'Este negocio está en pausa. Contacta a Turas Lúbtha para volver a activarlo.') });
    const choices = [];
    for (const m of open) {
      const base = baseFor(req, m.slug);
      if (!base) continue; // the home shuttle's address isn't known (no Website address set)
      choices.push({ name: m.name, url: `${base}/auth/handoff?t=${encodeURIComponent(businesses.makeHandoff(m.slug, m.user.id))}` });
    }
    if (!choices.length) return res.status(409).json({ error: T('Sign in at your shuttle’s own address for now.', 'Por ahora, entra en la dirección propia de tu shuttle.') });
    fails.delete(ipKey);
    res.json(choices.length === 1 ? { go: choices[0].url } : { choose: choices });
  });

  // Plans and prices for the website's pricing section (prices set on the Server page).
  app.get('/api/frontdoor/pricing', (req, res) => {
    const { FEATURES, ADDONS } = require('./businesses');
    const pr = businesses.pricing();
    res.setHeader('Cache-Control', 'no-cache');
    res.json({
      show: pr.show, extra_van: pr.extra_van, kiosk_price: pr.kiosk_price, parts_price: pr.parts_price, bundle_off: pr.bundle_off, trial_days: pr.trial_days, trial_tiers: pr.trial_tiers,
      features: FEATURES.filter(([key]) => !ADDONS.includes(key)).map(([key, label]) => ({ key, label })),
      plans: pr.plans.map((p) => ({ key: p.key, name: p.name, price: p.price, blurb: p.blurb, limits: p.limits, features: p.features, kiosks: p.kiosks, changed: p.changed })),
      // Build your plan: the prices, the paid features, the quick starts, and whether paying online works yet.
      alc: pr.alc, paid: require('./pricing').paidList(pr.alc), always: require('./pricing').alwaysIncluded(),
      quick: require('./pricing').QUICK, payments_on: !!(businesses.billing && businesses.billing.config().configured),
    });
  });

  // ---------- sign up and pay (src/billing.js) ----------
  // Start: a free plan is made now; a paid one goes to Stripe's checkout (its address comes back).
  const signups = new Map();
  app.post('/api/frontdoor/checkout', async (req, res) => {
    const billing = businesses.billing; if (!billing) return res.status(404).json({ error: 'Not found.' });
    const ip = clientIp(req); const recent = (signups.get(ip) || []).filter((t) => t > Date.now() - 3600000);
    if (recent.length >= 8) return res.status(429).json({ error: 'That’s a lot of sign-ups. Try again later, or book a demo.' });
    if (String((req.body || {}).website || '')) return res.json({ ok: true }); // a robot filled the hidden field
    signups.set(ip, [...recent, Date.now()]); if (signups.size > 20000) signups.clear();
    try {
      const b = req.body || {};
      const r = await billing.checkout({ name: b.name, email: b.email, choice: b.choice, interval: b.interval, origin: siteBase(req), invite: typeof b.invite === 'string' ? b.invite : null });
      if (r.error) return res.status(r.no_payments ? 409 : 400).json(r);
      res.json(r);
    } catch (e) { console.error('Checkout:', e.message); res.status(502).json({ error: 'Payment couldn’t start just now. Please try again in a minute.' }); }
  });
  // The welcome page: the business is made (if Stripe hasn't told us yet) and its setup link shown.
  app.get('/api/frontdoor/welcome', async (req, res) => {
    const billing = businesses.billing; if (!billing) return res.status(404).json({ error: 'Not found.' });
    res.setHeader('Cache-Control', 'no-store');
    try {
      const r = await billing.welcome({ session: req.query.s, signup: req.query.w });
      if (r.error) return res.status(404).json(r);
      if (r.waiting) return res.json(r);
      const url = baseFor(req, r.slug);
      res.json({ ...r, url, setup_url: r.setup_code ? `${url}/setup?code=${encodeURIComponent(r.setup_code)}` : null, setup_code: undefined });
    } catch (e) { console.error('Welcome:', e.message); res.status(502).json({ error: 'We couldn’t check with Stripe just now. Refresh in a minute.' }); }
  });

  // What people press on the website, and how far they get (counts only: src/sitevisits.js).
  let visits = null;
  const taps = new Map(); // address → [window start, how many]: 200 per 15 minutes is plenty for a person
  const today = () => {
    let tz; try { tz = (homeDb.prepare("SELECT value FROM settings WHERE key = 'timezone'").get() || {}).value; } catch { /* no settings yet */ }
    try { return new Date().toLocaleDateString('en-CA', { timeZone: tz || undefined }); } catch { return new Date().toLocaleDateString('en-CA'); }
  };
  app.post('/api/frontdoor/count', (req, res) => {
    const ip = clientIp(req); const t = Date.now();
    let w = taps.get(ip); if (!w || t - w[0] > WINDOW) { if (taps.size > 20000) taps.clear(); w = [t, 0]; taps.set(ip, w); }
    if (++w[1] <= 200) {
      if (!visits) visits = require('./sitevisits').createSiteVisits(homeDb, { siteDir, today, ownHosts: new Set([...domains(), 'website.localhost']) });
      visits.note(req, req.body);
    }
    res.status(204).end();
  });

  // "Book a demo" on the website. Saved on this PC for the super admins (Server → Demo requests).
  // A hidden field catches robots; 5 requests per 15 minutes from one address, 200 a day in all.
  const DEMO_KINDS = new Set(['dealership', 'hotel', 'parking', 'other']);
  const DEMO_VANS = new Set(['1', '2-3', '4-6', '7+']);
  const field = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
  app.post('/api/frontdoor/demo', (req, res) => {
    const b = req.body || {};
    if (field(b.company_website, 200)) return res.json({ ok: true }); // a robot filled the hidden field
    const ipKey = `demo|${clientIp(req)}`;
    if (count(ipKey) >= 5) return res.status(429).json({ error: 'Thanks, we already have your request. We’ll be in touch soon.' });
    const d = {
      name: field(b.name, 100), business: field(b.business, 120), email: field(b.email, 200), phone: field(b.phone, 40),
      kind: DEMO_KINDS.has(b.kind) ? b.kind : 'other', vans: DEMO_VANS.has(b.vans) ? b.vans : '', best_time: field(b.best_time, 100),
      message: String(b.message == null ? '' : b.message).replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, ' ').trim().slice(0, 1000),
      lang: b.lang === 'es' ? 'es' : 'en',
    };
    if (!d.name || !d.business || !d.email) return res.status(400).json({ error: 'Please fill in your name, business and email.' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email)) return res.status(400).json({ error: 'That email doesn’t look right.' });
    if (businesses.demos.countSince(new Date(Date.now() - 86400000).toISOString()) >= 200) return res.status(503).json({ error: 'We can’t take more requests right now. Please email hello@turaslubtha.com.' });
    fail(ipKey);
    businesses.demos.add(d);
    console.log(new Date().toLocaleString(), `[demo] New demo request from ${d.business}.`);
    res.json({ ok: true });
  });

  // app.turaslubtha.com shows the website's Sign in page (and its styles and pictures).
  const siteFiles = express.static(siteDir, { maxAge: '10m', extensions: ['html'], index: false,
    setHeaders: (res, file) => { if (/\.(html|css|js)$/i.test(file)) res.setHeader('Cache-Control', 'no-cache'); } }); // never an old style file with a new page
  const sitePage = require('./sitepages').siteHtml(siteDir);
  const site = (req, res, next) => sitePage(req, res, () => siteFiles(req, res, next));
  // Its links to the rest of the website ("./#pricing") go to the website itself.
  const fs = require('node:fs');
  const signinPage = (req, res) => {
    const host = hostOf(req);
    const d = domainFor(host, domains());
    const web = host === 'localhost' || host.endsWith('.localhost') ? `http://website.localhost${portOf(req) ? `:${portOf(req)}` : ''}/`
      : d === domains()[0] ? `https://${d}/` : `https://${d}/website/`; // under the shuttle's address, the website is at /website/
    fs.readFile(path.join(siteDir, 'signin.html'), 'utf8', (err, html) => {
      if (err) return res.status(500).end();
      res.setHeader('Cache-Control', 'no-cache');
      res.type('html').send(sitePage.stamp(html).replace(/href="\.\/(#[^"]*)?"/g, (m, hash) => `href="${web}${hash || ''}"`).replace(/href="(privacy|terms|index)\.html"/g, (m, f) => `href="${web}${f}"`));
    });
  };
  app.get(['/', '/signin', '/signin.html'], signinPage);
  app.use((req, res, next) => { if (!['GET', 'HEAD'].includes(req.method)) return next(); res.setHeader('X-Content-Type-Options', 'nosniff'); site(req, res, next); });
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));
  app.use((req, res) => res.status(404).sendFile(path.join(siteDir, '404.html'), (err) => { if (err) res.end(); }));
  return app;
}

// A small page for an address with no business behind it, or a paused one.
function notice(res, status, title, text, signin) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font:17px/1.5 system-ui,sans-serif;background:#0b1020;color:#e4e7eb;padding:16px}main{max-width:460px}h1{font-size:26px;margin:0 0 8px}a{color:#39ff88}</style></head>
<body><main><h1>${title}</h1><p>${text}</p><p><a href="${signin}">Go to Turas Lúbtha sign-in</a></p></main></body></html>`);
}

// The one request handler for the whole PC: picks the shared sign-in, a business, or the home app.
// The website's own addresses: turaslubtha.com, www.turaslubtha.com (and website.localhost on
// this PC). There, the first part of the path picks a business: turaslubtha.com/pinevalley.
function websiteHostsFor(domain) {
  const set = new Set(['website.localhost', domain, `www.${domain}`]);
  for (const h of String(process.env.WEBSITE_HOSTS || '').split(',')) {
    const host = h.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    if (host) { set.add(host); set.add(host.startsWith('www.') ? host.slice(4) : `www.${host}`); }
  }
  return set;
}

function createRouter({ businesses, frontDoor, homeApp, domain, domains: domainsOf, appReleases = null, releases = null }) {
  const domains = domainsOf || (() => [domain]);
  const { mountAt } = require('./pathmount');
  const websiteHosts = websiteHostsFor(domain);
  const mounts = new Map(); // "/name" + app → handler
  const mounted = (base, app) => {
    const m = mounts.get(base);
    if (m && m.app === app) return m.handler;
    const handler = mountAt(base, app);
    mounts.set(base, { app, handler });
    return handler;
  };
  return (req, res) => {
    const host = hostOf(req);
    const url = String(req.url || '');
    delete req.tlBase;
    // Came through Cloudflare on plain http (someone typed http://, or an old link): send them to
    // https first, so a sign-in page (and the password typed into it) is never sent unencrypted.
    // Only page visits move; a form sent on http still goes through (nothing to redirect it to).
    const visitor = String(req.headers['cf-visitor'] || '');
    if (/"scheme"\s*:\s*"http"/.test(visitor) && ['GET', 'HEAD'].includes(req.method) && host) {
      res.statusCode = 301; res.setHeader('Location', `https://${host}${url.startsWith('/') ? url : `/${url}`}`); return res.end();
    }
    if (/"scheme"\s*:\s*"https"/.test(visitor)) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    // Another website can't show these pages inside a hidden frame to trick a signed-in person into
    // clicking (the "clickjacking" trick). Customer pages (booking, tracking) can still be framed.
    if (!/^(\/[a-z0-9-]{2,32})?\/(request|ride|t|track|loop|r)(\/|\?|$)/i.test(url)) res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    // The shared sign-in's form works from any address (the website's Sign in page, its preview).
    if (url.startsWith('/api/frontdoor/')) return frontDoor(req, res);
    // Stripe's payment messages (any address the owner gave Stripe).
    if (url === '/api/stripe/webhook' || url.startsWith('/api/stripe/webhook?')) return frontDoor(req, res);
    // Driver app updates (any address): what's newest, the download, and GitHub's upload.
    if (appReleases && appReleases.handles(req)) return appReleases.handle(req, res);
    if (releases && releases.handles(req)) return releases.handle(req, res);
    // turaslubtha.com/<name>/…: a business, or this PC's own shuttle, under its own path.
    if (websiteHosts.has(host)) {
      const m = url.match(/^\/([a-z0-9-]{2,32})(?=\/|\?|$)/i);
      const name = m && m[1].toLowerCase();
      if (name && m[1] !== name && (businesses.row(name) || name === businesses.getMeta('home_slug'))) { // /PineValley → /pinevalley
        res.statusCode = 301; res.setHeader('Location', `/${name}${url.slice(name.length + 1)}`); return res.end();
      }
      if (name && name === businesses.getMeta('home_slug')) return mounted(`/${name}`, homeApp)(req, res);
      const b = name && businesses.row(name);
      if (b) {
        const signin = `/signin`;
        if (b.paused) return notice(res, 503, 'Paused', 'This business’s shuttle is paused right now. Contact Turas Lúbtha to turn it back on.', signin);
        let entry;
        try { entry = businesses.load(name); } catch (e) { console.error(`Opening ${name} failed:`, e.message); return notice(res, 500, 'Something went wrong', 'This shuttle couldn’t be opened. Try again in a minute.', signin); }
        return mounted(`/${name}`, entry.app)(req, res);
      }
      return homeApp(req, res); // the website itself
    }
    const r = routeOf(host, domains());
    if (r.front) return frontDoor(req, res);
    // This PC's own shuttle under its Turas Lúbtha name (Server → Businesses → This shuttle).
    if (r.slug && r.slug === businesses.getMeta('home_slug')) return homeApp(req, res);
    if (r.slug) {
      const signin = host.endsWith('.localhost') ? `http://app.localhost${portOf(req) ? `:${portOf(req)}` : ''}/` : `https://app.${domainFor(host, domains())}/`;
      const b = businesses.row(r.slug);
      if (!b) return notice(res, 404, 'No shuttle here', 'There’s no business at this address. Check the spelling, or sign in and we’ll take you to yours.', signin);
      if (b.paused) return notice(res, 503, 'Paused', 'This business’s shuttle is paused right now. Contact Turas Lúbtha to turn it back on.', signin);
      let entry;
      try { entry = businesses.load(r.slug); } catch (e) { console.error(`Opening ${r.slug} failed:`, e.message); return notice(res, 500, 'Something went wrong', 'This shuttle couldn’t be opened. Try again in a minute.', signin); }
      return entry.app(req, res);
    }
    return homeApp(req, res);
  };
}

// Everything the PC serves, wired together: the home shuttle, every hosted business (each with
// its own database and private messages) and the shared sign-in. server.js and the tests use this.
function createSite({ db, dataDir, domain, bus, openDb, createApp, homeOpts = {}, businessOpts = () => ({}), homeUrl, homeName = process.env.HOME_NAME || 'shuttle', log = () => {}, clock, releasesRoot, stripeFetch } = {}) {
  const { createBusinesses, scopedBus, checkName } = require('./businesses');
  let groupKit = null; // set right below; each business's app is made later, when it's first opened
  const businesses = createBusinesses({
    dataDir, openDb, log, ...(clock ? { clock } : {}),
    makeApp: (slug, bdb, file) => createApp(bdb, {
      ...businessOpts(slug, bdb, file),
      business: slug, superEmail: null, dbFile: file, bus: scopedBus(bus, slug),
      plan: () => businesses.getPlan(slug), // features and limits the owner set
      logEmail: (m) => businesses.logEmail({ ...m, slug }), inviteNews: () => (businesses.billing ? businesses.billing.inviteNews(slug) : []), emailsOff: () => businesses.emailsOff(slug), // its automatic emails: logged, and the owner's off switch
      siteUrl: () => (/^localhost(:\d+)?$/.test(domain) ? `http://website.localhost/${slug}` : `https://${domain}/${slug}`), // for links in its emails
      ownerSupport: businesses.support, // "Message Turas Lúbtha"
      paused: () => !!(businesses.row(slug) || {}).paused, // paused businesses rest
      gone: () => !businesses.row(slug), // deleted: its timers stop
      redeemHandoff: (t) => businesses.redeemHandoff(slug, t),
      group: groupKit.forBusiness(slug), // its locations, when it's one of several (src/groups.js)
      // Settings → Billing: this business's own subscription (src/billing.js).
      billing: {
        info: () => businesses.billing.info(slug),
        change: (choice, o) => businesses.billing.change(slug, choice, o),
        portal: (returnUrl) => businesses.billing.portal(slug, returnUrl),
        quote: (choice) => businesses.billing.quote(choice),
        leaving: (r) => businesses.billing.leaving(slug, r),
        invite: () => businesses.billing.invite(slug, /^localhost(:\d+)?$/.test(domain) ? 'http://website.localhost' : `https://${domain}`),
      },
    }),
  });
  groupKit = require('./groups').createGroupKit({ businesses, log });
  const { FEATURE_KEYS } = require('./businesses');
  businesses.billing = require('./billing').createBilling({ businesses, log, allKeys: FEATURE_KEYS, ...(stripeFetch ? { fetch: stripeFetch } : {}), ...(clock ? { clock } : {}) });
  // This PC's own shuttle always has a Turas Lúbtha name (shuttle.turaslubtha.com unless one
  // was picked on Server → Businesses), so it can be reached there with no other address set up.
  if (!businesses.getMeta('home_slug') && homeName) {
    const c = checkName(homeName);
    if (!c.error && !businesses.row(c.slug)) businesses.setMeta('home_slug', c.slug);
  }
  if (bus.jobs) businesses.loadAll(); // keep every business's background jobs running
  // A business added, paused or deleted on another copy of the site: every copy lets go of deleted
  // ones; the jobs copy starts new ones and, a moment later, moves deleted ones to data/deleted.
  const finishDeletesSoon = () => setTimeout(() => { try { businesses.finishDeletes(); } catch (e) { log(`Moving a deleted business failed: ${e.message}`); } }, 3000).unref();
  bus.on('businesses-changed', () => {
    businesses.syncLoaded();
    if (bus.jobs) { businesses.loadAll(); finishDeletesSoon(); }
  });
  businesses.finishDeletesSoon = finishDeletesSoon;
  const urlOfHome = homeUrl || (() => {
    try { return (db.prepare("SELECT value FROM settings WHERE key = 'site_url'").get() || {}).value || process.env.PUBLIC_URL || ''; } catch { return ''; }
  });
  // Businesses live under the Turas Lúbtha domain, and also under the home shuttle's own
  // address (Settings → Web address), so they can be tried before that domain is set up.
  // The shuttle's own address comes from Settings → Web address, or else is remembered from
  // where a super admin opens Server → Businesses (businesses.rememberHome below).
  const usable = (h) => !!h && h !== domain && !h.endsWith(`.${domain}`) && h !== 'localhost' && !h.endsWith('.localhost')
    && /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(h) && !/^[0-9.]+$/.test(h);
  const domains = () => {
    const out = [domain];
    for (const h of [hostOfUrl(urlOfHome()), businesses.getMeta('home_host')]) if (usable(h) && !out.includes(h)) out.push(h);
    return out;
  };
  const rememberHome = (host) => {
    const h = String(host || '').toLowerCase().replace(/:\d+$/, '').replace(/^www\./, '');
    if (usable(h) && businesses.getMeta('home_host') !== h) businesses.setMeta('home_host', h);
  };
  // Driver app updates: GitHub uploads each new Android app here; phones download it from here.
  const { createAppReleases } = require('./appreleases');
  const appReleases = createAppReleases({
    dir: path.join(dataDir, 'app'),
    getKeyHash: () => businesses.getMeta('app_upload_key'),
    setKeyHash: (h) => businesses.setMeta('app_upload_key', h),
    log: (m) => console.log(new Date().toLocaleString(), '[app]', m),
  });
  // Signed releases for licensed businesses on their own servers (only from a git install: the owner's).
  const { createReleaseServer } = require('./releases');
  const releases = createReleaseServer({
    root: releasesRoot || path.join(__dirname, '..'), dir: path.join(dataDir, 'releases'),
    getMeta: businesses.getMeta, setMeta: businesses.setMeta, licenses: businesses.licenses,
    log: (m) => console.log(new Date().toLocaleString(), '[releases]', m),
  });
  const homeApp = createApp(db, { ...homeOpts, bus, businesses, appReleases, releases, businessDomain: domain, businessDomains: domains, rememberHome, redeemHandoff: (t) => businesses.redeemHandoff('', t) });
  const frontDoor = createFrontDoor({ businesses, homeDb: db, domain, domains, homeUrl: urlOfHome });
  return { handler: createRouter({ businesses, frontDoor, homeApp, domain, domains, appReleases, releases }), businesses, homeApp, frontDoor, domains, appReleases, releases };
}

module.exports = { createFrontDoor, createRouter, createSite, routeOf, domainFor, websiteHostsFor, FRONT_NAMES };
