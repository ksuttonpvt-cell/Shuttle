const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const QRCode = require('qrcode');
const { hashPassword, hashPasswordAsync, verifyPasswordAsync, validatePassword, randomToken, parseCookies } = require('./auth');
const { rankRides, distanceKm } = require('./priority');
const { toE164, createPhoneLine, xml, PROVIDERS: PHONE_PROVIDERS } = require('./sms');
const { createPush } = require('./push');
const { planTrip, KM_TO_MI, STOP_MINUTES } = require('./routing');
const fs = require('node:fs');
const { realDay, daysBetween, MAX_REPORT_DAYS } = require('./days');
const { createStats } = require('./serverstats');
const { createLive } = require('./live');
const tunnelKit = require('./tunnel');
const takeover = require('./takeover');
const { readSheet } = require('./sheets');
const { parseFleet, FUELS } = require('./fleet');
const { createLogbook } = require('./logbook');
const { cityOf, estimatedRideMiles } = require('./places');
const { createLimits } = require('./limits');
const { createMailer, ADDR_RE } = require('./mailer');
const { createBus, coresAvailable, coresWanted } = require('./cluster');
const { createThrottle } = require('./throttle');
const { mergeSnapshots, TRAFFIC_TYPES, percentile, BUCKETS } = require('./serverstats');
const { createOffsite, cleanPlace, publicPlace, S3_PRESETS, OAUTH } = require('./offsite');

// The site's version (package.json) and the "What's new" list (changelog.json).
// Both change only with an update, which restarts the site, so they're read once.
const ROOT_DIR = path.join(__dirname, '..');
function readJson(file, fallback) { try { return JSON.parse(fs.readFileSync(path.join(ROOT_DIR, file), 'utf8')); } catch { return fallback; } }
const APP_VERSION = String(readJson('package.json', {}).version || '0.0.0');
const CHANGELOG = (Array.isArray(readJson('changelog.json', [])) ? readJson('changelog.json', []) : [])
  .filter((e) => e && typeof e.version === 'string')
  .map((e) => ({ version: e.version, date: e.date || null, title: String(e.title || ''), changes: Array.isArray(e.changes) ? e.changes.map(String) : [] }));

const SESSION_DAYS = 14;
const RIDE_STATUSES = ['requested', 'assigned', 'en_route', 'onboard', 'completed', 'cancelled'];
const OPEN_STATUSES = ['requested', 'assigned', 'en_route', 'onboard'];

// Starting values for a brand-new install (filled in on the Setup page). An existing install
// keeps its own: every setting is saved in its database the first time it starts.
const PC_ZONE = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/New_York'; } catch { return 'America/New_York'; } })();
const DEFAULT_SETTINGS = {
  dealer_name: '',
  dealer_address: '',
  dealer_phone: '',
  dealer_lat: '39.8283',   // the middle of the US until Setup puts the real spot here
  dealer_lng: '-98.5795',
  public_requests: '1',
  customer_actions: '1', // customers can say they're running late or cancel from their tracking page
  staff_signup: '1', // new staff can ask for an account from the sign-in page (an admin approves it)
  // Driver location: always on while the driver page is open. On a low phone battery
  // (and not charging) it can share less often or pause; drivers can't switch it off
  // themselves unless allowed.
  gps_low_battery_pct: '20',
  break_remind_hours: '',
  preferred_drivers: '0',
  customer_milestones: '0', // the desk's lookup says "This will be their 10th ride!"
  group_help: '0', // in a group: other locations can ask this one to take a ride (Settings → Locations)
  wait_note: '',            // where customers wait for the shuttle at the business (shown on drop offs)
  wait_note_es: '',   // a customer's preferred driver gets their rides first when free   // remind a driver to take a break after this many hours on shift without one; empty: off
  gps_low_battery_mode: 'slow', // slow | pause | normal
  driver_gps_toggle: '0',
  timezone: PC_ZONE,
  service_radius_mi: '15',
  dropoff_wait_min: '30',   // drop offs leave at least this many minutes after booking, unless urgent
  auto_end_shift: '20:00', // every driver is taken off shift at this local time each day ('' = off)
  auto_sign_out: '00:00',  // everyone is signed out at this local time each day ('' = off)
  ride_offers: '1',
  discord_invite: '',       // optional "Join our Discord" link shown in the Help window
  snow_warn: '0',          // a morning heads-up to managers and the desk when snow or ice is forecast for today
  team_goal: '',           // rides the whole team aims for each week (Mon–Sun); empty: off
  fun_extras: '',           // more easter eggs, each switched on by a manager: seasons, holidays, weather, surprises
  easter_egg: '0',          // Easter egg: tacos rain for 10 seconds every Tuesday at noon (off until turned on)
  look: 'branded',          // 'branded' (your name, logo and colors) or 'classic', for everyone
  business_type: 'dealership', // dealership | shuttle (hotel, airport parking, office, events…)
  place_word: '',           // what riders call your base: blank = "dealership" (or "office" for a shuttle service)
  request_path: '',         // optional short link for customers to request a ride, e.g. "ride" -> yoursite.com/ride
  brand_color: '#6d28d9',   // Your color (buttons, highlights). Turas Lúbtha purple until you pick yours.
  brand_dark: '#1e1b4b',    // Dark color (QR signs, phone status bar). Deep purple until you pick yours.
  brand_name: '',           // Branded look: name shown in the header (blank = business name); first word is big        // offer waiting rides to the closest free driver, who can accept or pass
  clear_customer_info: '00:00',
  map_provider: 'osm',     // where map pictures come from: osm (free, no account), mapbox, maptiler, stadia, thunderforest or google (each needs its key)
  // Map keys. They're public by design (sent with every map), so restrict each one to your web address at the provider.
  mapbox_token: '',         // Mapbox public token (pk.…)
  maptiler_key: '',
  stadia_key: '',
  thunderforest_key: '',
  google_maps_key: '',      // Google Cloud API key with the Map Tiles API turned on
  keep_customer_days: '30', // finished rides keep the customer's details this many days, then the nightly clear removes them (0 = the same night)
  backup_time: '00:00',    // nightly database backup: at midnight, right after the day's report is saved and customer info is cleared ('' = off) // finished rides lose their customer details at this local time each day ('' = off)
  // Automatic customer texts (only sent once Twilio is set up in .env)
  sms_booked: '1',
  sms_en_route: '1',
  sms_cancelled: '1',
  sms_arrived: '1',
  sms_reminder: '0',        // a reminder about an hour before rides booked ahead (off until a manager turns it on: texts cost money)
  sms_auto_reply: '1',      // texts in answered on their own: "where's my shuttle?" gets the tracking link, "pick up" gets the booking link
  ro_numbers: '0',          // RO numbers on rides, for warranty shuttle claims (off: not asked for or shown)
  auto_close_stale: '0',    // each night, close rides left open more than a day past their time (off until a manager turns it on)
  arrive_wait_min: '5',     // how long a driver waits after "I'm here" before they can mark a no-show
  busy_at_min: '20',        // busy meter: "busy" from this wait (minutes)
  very_busy_at_min: '45',   // ..."very busy" from this wait
  busy_full_min: '60',      // ...and the meter is full at this wait
  features_off: '',         // parts the business switched off (Settings → Features), comma-separated keys
  features_on: '',          // features that start off (driver tips) that a manager switched on
  speed_flag_mph: '75',     // Safe-driving flags: going this fast or faster is flagged
  // Shuttle hours and pause (Settings → Rides & customers, when "Shuttle hours and pause" is on)
  shuttle_paused: '0',      // the shuttle isn't running right now: the booking page says so and takes no rides
  paused_note: '',          // why, or when it's back ("Back at 2 PM: our driver is at the airport")
  paused_note_es: '',
  who_rides: '',            // who the shuttle is for ("For customers waiting on repairs over 2 hours")
  who_rides_es: '',
  qualify_ask: '0',         // the booking page asks riders to tick that they're one of them
};
const YES_NO_SETTINGS = ['customer_milestones', 'group_help', 'preferred_drivers', 'snow_warn', 'public_requests', 'customer_actions', 'staff_signup', 'driver_gps_toggle', 'ride_offers', 'easter_egg', 'sms_booked', 'sms_en_route', 'sms_cancelled', 'sms_arrived', 'sms_reminder', 'sms_auto_reply', 'ro_numbers', 'auto_close_stale', 'shuttle_paused', 'qualify_ask'];

function createApp(db, opts = {}) {
  const app = express();
  const more = {}; // src/more.js fills this in (it's mounted further down, after the routes that call it)
  // Only trust forwarding headers from this same computer (the Cloudflare Tunnel program).
  // Trusting everyone let visitors fake their address to get around the sign-in and
  // request limits.
  app.set('trust proxy', 'loopback');
  // The visitor's real address: Cloudflare sends it in CF-Connecting-IP via the tunnel.
  const clientIp = (req) => {
    const peer = req.socket.remoteAddress || '';
    const fromTunnel = peer === '127.0.0.1' || peer === '::1' || peer === '::ffff:127.0.0.1';
    return (fromTunnel && req.get('cf-connecting-ip')) || req.ip || peer;
  };
  // Visitors reach the site over https through Cloudflare, but the tunnel hands requests
  // to this PC as plain http. Cloudflare says how the visitor connected (CF-Visitor), so
  // links, QR codes and secure sign-in cookies use https when the visitor did. This is
  // trusted however the tunnel reaches the site (this PC, another PC on the network, a
  // container): it only changes the links written for that visitor and their own cookie.
  app.use((req, res, next) => {
    const visitor = req.get('cf-visitor') || '';
    const forwarded = (req.get('x-forwarded-proto') || '').split(',')[0].trim();
    if (/"scheme"\s*:\s*"https"/.test(visitor) || forwarded === 'https') {
      Object.defineProperty(req, 'protocol', { value: 'https' });
      Object.defineProperty(req, 'secure', { value: true });
      // Browsers that have visited over https always come back over https (no http step).
      res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    }
    next();
  });

  // ---------- the Turas Lúbtha website ----------
  // The public website (site/) is served from this same PC when it's visited by its own
  // name: turaslubtha.com (point it at this PC in the Cloudflare tunnel, like the shuttle
  // address). Visits by that name only ever get the website's pages, never the shuttle app.
  // On this PC it can be previewed at http://website.localhost:3000. WEBSITE_HOSTS in .env
  // replaces the list (comma-separated; "www." is added for each).
  const siteDir = path.join(__dirname, '..', 'site');
  const websiteHosts = new Set(['website.localhost']);
  for (const h of String(process.env.WEBSITE_HOSTS || 'turaslubtha.com').split(',')) {
    const host = h.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    if (host) { websiteHosts.add(host); websiteHosts.add(host.startsWith('www.') ? host.slice(4) : `www.${host}`); }
  }
  // Pages, styles and scripts are checked for a newer copy on every visit (a quick "not changed"
  // answer when nothing did), so an update never shows a new page with an old style file.
  // Style and script links carry a fingerprint (?v=…, src/sitepages.js), so those copies are kept
  // for a year: a changed file gets a new fingerprint. Pictures are kept for a week.
  const freshSite = (res, file) => {
    if (/\.(css|js)$/i.test(file) && res.req && res.req.query && res.req.query.v) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    else if (/\.(html|css|js|json|webmanifest|txt|xml)$/i.test(file)) res.setHeader('Cache-Control', 'no-cache');
  };
  const siteFiles = express.static(siteDir, { maxAge: '7d', extensions: ['html'], index: 'index.html', setHeaders: freshSite });
  const sitePage = require('./sitepages').siteHtml(siteDir);
  const website = (req, res, next) => sitePage(req, res, () => siteFiles(req, res, next));
  // Search engines: only the website itself is for listing. Every shuttle page (sign-in, staff
  // pages, customer tracking and booking links) says "don't list", and a shuttle's own address
  // asks robots to stay out, so customers' names and links never show up in Google.
  app.use((req, res, next) => {
    const host = String(req.get('host') || '').toLowerCase().replace(/:\d+$/, '');
    if (websiteHosts.has(host) && !req.tlBase && !req.path.startsWith('/api/')) return next();
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    if (req.path === '/robots.txt' && !req.tlBase) return res.type('text').send('User-agent: *\nDisallow: /\n');
    next();
  });
  app.use((req, res, next) => {
    const host = String(req.get('host') || '').toLowerCase().replace(/:\d+$/, '');
    if (!websiteHosts.has(host) || req.tlBase) return next(); // a business under turaslubtha.com/<name> is not the website
    if (req.path === '/healthz') return next(); // the outside site watch checks the shuttle at the website's address too
    // Android checks this to let the Turas Lúbtha Driver app open turaslubtha.com full screen.
    // site/app-links.json lists the app's signing key (from the Android build's summary).
    if (req.path === '/.well-known/assetlinks.json') {
      res.setHeader('Cache-Control', 'no-cache');
      return res.type('application/json').sendFile(path.join(siteDir, 'app-links.json'), (err) => { if (err) res.status(404).json([]); });
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (!['GET', 'HEAD'].includes(req.method)) return res.status(405).type('text').send('Not allowed.');
    website(req, res, () => res.status(404).sendFile(path.join(siteDir, '404.html'), (err) => { if (err) res.end(); }));
  });
  // A preview of the website on any address, under /website/ (for example the shuttle's own
  // address, before turaslubtha.com is set up). The website's links are relative, so they work here.
  // ---------- what this business gets (set by the Turas Lúbtha owner) ----------
  // A hosted business has a plan: features on or off, and limits. The PC's own shuttle has
  // everything. A feature that's off is refused here, so it can't be used by any page or app.
  const plan = () => (opts.plan ? opts.plan() : null);
  const planAllows = (k) => { const p = plan(); return !p || p.features[k] !== false; };
  // ...and the business can switch off anything it doesn't need (Settings → Features).
  // Parts runs on the PC's own shuttle are off until a manager switches them on (Settings → Parts).
  const OPT_IN = require('./businesses').OPT_IN;
  const switchedOff = (k) => (OPT_IN.includes(k) ? !String(getSettings().features_on || '').split(',').includes(k) : String(getSettings().features_off || '').split(',').includes(k))
    || (k === 'parts' && !plan() && getSettings().parts_on !== '1');
  // Parts of a bigger feature (time off is part of the schedule) go off with it.
  const DEPENDS = require('./businesses').DEPENDS;
  const featureOn = (k) => planAllows(k) && !switchedOff(k) && (!DEPENDS[k] || featureOn(DEPENDS[k]));
  const limitOf = (k) => { const p = plan(); return p ? p.limits[k] || 0 : 0; };
  // Lobby kiosks are an add-on: the plan says how many (the PC's own shuttle: up to 20).
  const kioskLimit = () => { const p = plan(); return p ? p.kiosks || 0 : 20; };
  const FEATURE_NAMES = Object.fromEntries(require('./businesses').FEATURES.map(([k, label]) => [k, label]));
  const FEATURE_PATHS = [
    ['request', /^\/(request\/?$|api\/public\/rides$|api\/public\/request-qr)/],
    ['move', /^\/api\/public\/track\/[^/]+\/move$/],
    ['texting', /^\/api\/(rides\/\d+\/(text|call|ready-ask)$|phone|sms)/],
    ['spectate', /^\/(s\/|api\/spectate)/],
    ['breaks', /^\/api\/driver\/break/],
    ['reports', /^\/api\/reports/],
    ['bdc', /^\/(bdc\/?$|api\/bdc\/)/],
    ['advisor', /^\/advisor\/?$/],
    ['busy', /^\/api\/(public\/)?wait$/],
    ['branding', /^\/api\/brand\//],
    ['help', /^\/api\/feedback$/],
    ['kiosk', /^\/(kiosk(\/|$)|api\/kiosk)/],
    ['parts', /^\/(parts(\/reports)?\/?$|p\/|driver\/parts\/?$|api\/parts)/],
    ['schedule', /^\/api\/(schedule(\/(copy|today|settings|requests))?$|driver\/(schedule|requests)$)/],
    ['timeoff', /^\/api\/(driver|schedule)\/time-off/],
    ['swaps', /^\/api\/(driver|schedule)\/swaps/],
    ['staffing', /^\/api\/schedule\/staffing/],
    ['timesheets', /^\/api\/(schedule\/timesheet|driver\/hours)/],
    ['fuel', /^\/api\/(driver|vehicles)\/fuel/],
    ['costs', /^\/api\/reports\/costs/],
    ['backup', /^\/api\/backup/],
    ['incidents', /^\/api\/(driver\/)?incidents/],
    ['care', /^\/api\/vehicles\/(care$|\d+\/(care|serviced)$)/],
    ['checklist', /^\/api\/(driver\/)?checklist$/],
    ['ratings', /^\/api\/(public\/track\/[^/]+\/rate$|reports\/feedback)/],
    ['tips', /^\/api\/me\/tips/],
    ['summary', /^\/api\/summary/],
    ['monthly', /^\/api\/reports\/month/],
    ['records', /^\/api\/papers/],
    ['expenses', /^\/api\/expenses/],
    ['places', /^\/api\/(places|reports\/places)/],
    ['safedriving', /^\/api\/reports\/driving/],
    ['crewcar', /^\/api\/car-loans/],
    ['repeats', /^\/api\/repeats/],
    ['loops', /^\/(loop\/|api\/(loops|public\/loop))/],
    ['quickdrive', /^\/api\/(quickdrive|reports\/part-time)/],
    ['accessible', /^\/api\/reports\/accessible/],
    ['flights', /^\/api\/public\/track\/[^/]+\/where$/],
    ['lostfound', /^\/api\/lost(\/|$)/],
    ['again', /^\/api\/public\/track\/[^/]+\/again$/],
    ['achievements', /^\/api\/driver\/achievements/],
  ];
  app.use((req, res, next) => {
    // No full front desk on this plan (or it's switched off): the simple desk does the job.
    if (/^\/advisor\/?$/.test(req.path) && !featureOn('advisor') && req.method === 'GET') return res.redirect(302, `${req.baseUrl || ''}/desk`);
    for (const [k, re] of FEATURE_PATHS) {
      if (!re.test(req.path) || featureOn(k)) continue;
      const why = planAllows(k) ? 'is switched off for this business (Settings → Features)' : 'isn\'t in this business\'s plan';
      if (req.path.startsWith('/api/')) return planAllows(k) ? bad(res, `${FEATURE_NAMES[k]} ${why}.`, 403) : needsMore(res, `${FEATURE_NAMES[k]} ${why}.`, `f-${k}`, 403);
      return res.status(404).type('html').send(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Not available</title><body style="font:17px system-ui;padding:2rem;max-width:34rem;margin:auto"><h1>Not available</h1><p>${FEATURE_NAMES[k]} ${why}.</p><p><a href="./">Back</a></p>`);
    }
    next();
  });

  app.use('/website', (req, res, next) => {
    if (!['GET', 'HEAD'].includes(req.method)) return next();
    // "/website" needs its trailing slash, or the page's own links would point one folder up.
    if (req.originalUrl.split('?')[0] === '/website') return res.redirect(301, '/website/');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    website(req, res, () => res.status(404).sendFile(path.join(siteDir, '404.html'), (err) => { if (err) res.end(); }));
  });
  // Calls and texts to the business number: forms (Twilio, SignalWire, Telnyx calls) or JSON (Telnyx
  // texts). The raw body is kept: Telnyx signs it.
  const keepRaw = (req, res, buf) => { req.rawBody = buf; };
  // A path part that must be one of a few words (Express 5 routes no longer take patterns like :slot(a|b)).
  const onlyIf = (name, allowed) => (req, res, next) => (allowed.includes(req.params[name]) ? next() : next('route'));
  app.use('/api/phone/incoming', express.urlencoded({ extended: false, limit: '20kb', verify: keepRaw }), express.json({ limit: '50kb', verify: keepRaw }));
  // Routes that take pictures or files read their own (bigger) bodies.
  const OWN_BODY = ['/api/brand/logo', '/api/brand/logo-light', '/api/brand/icon', '/api/brand/banner', '/api/brand/wait-photo', '/api/vehicles/import', '/api/kiosk/admin/photos', '/api/kiosk/admin/config', '/api/parts/driver/deliver', '/api/driver/incidents'];
  app.use((req, res, next) => (OWN_BODY.includes(req.path) ? next()
    : express.json({ limit: /^\/api\/(me|users\/\d+)\/photo$/.test(req.path) ? '300kb' : /^\/api\/driver\/rides\/\d+\/photos$/.test(req.path) ? '3mb' : '100kb' })(req, res, next)));
  // A request with no JSON body still gets an empty one (as before Express 5), so a missing body
  // is a plain "please fill this in" answer, never a crash. Routes that read their own body
  // (above) overwrite it.
  app.use((req, res, next) => { if (req.body === undefined) req.body = {}; next(); });
  // Live numbers for Admin → Server.
  const stats = opts.stats || createStats({ timers: !opts.noTimers });
  const logbook = opts.logbook || createLogbook();
  let publicBase = opts.publicUrl || process.env.PUBLIC_URL || null; // learned from tunnel visits if not set
  app.use((req, res, next) => stats.middleware(req, res, next, opts.business || '')); // one count for the whole PC, split by business
  // Bandwidth limit (Admin → Server, super admins): shared out between the copies of the site.
  const throttle = createThrottle(() => {
    const mbps = Number(getSettings().server_bandwidth_mbps);
    if (!(mbps > 0)) return 0;
    return (mbps * 125000) / (Number(process.env.SHUTTLE_WORKERS) || 1); // megabits/s -> bytes/s per copy
  });
  app.use(throttle.middleware);
  // Instant updates: after any change to rides, offers, routes or drivers, tell open pages
  // right away (they still check now and then in case a message is missed).
  // With one copy of the site per processor core, changes made on one copy reach the
  // others through the bus (see cluster.js). Background jobs run in one copy only.
  const bus = opts.bus || createBus();
  const jobsHere = !opts.noTimers && bus.jobs;
  // A business the owner paused rests: no ride offers, daily report, backups or shift clean-up
  // (nothing changes while it's closed). Old customer details are still cleared, as promised.
  // A deleted business stops all its background jobs (its database is being moved away).
  const gone = () => !!(opts.gone && opts.gone());
  const resting = () => gone() || !!(opts.paused && opts.paused());
  const rawLive = opts.live || createLive();
  const livePending = new Map();
  const live = {
    handler: rawLive.handler,
    get count() { return rawLive.count; },
    send(event, data = {}, to = null) { rawLive.send(event, data, to); bus.publish('live', { event, data, to }); },
    // Many changes close together become one message (e.g. a driver's location every few seconds).
    soon(event, ms = 600, data = {}, to = null) {
      const key = event + (to ? `?${to.userId}` : '');
      if (livePending.has(key)) return;
      const t = setTimeout(() => { livePending.delete(key); live.send(event, data, to); }, ms);
      t.unref?.(); livePending.set(key, t);
    },
  };
  bus.on('live', (m) => rawLive.send(m.event, m.data, m.to));
  let ridesVersion = 0;
  const ridesChanged = () => { ridesVersion++; bus.publish('changed'); afterRidesChanged(); };
  bus.on('changed', () => { ridesVersion++; });
  app.use((req, res, next) => {
    if (req.method !== 'GET') {
      res.on('finish', () => {
        if (res.statusCode >= 400) return;
        if (!/^\/api\/(driver\/location|perf)/.test(req.path)) ridesChanged(); // shared ride lists are rebuilt
        const p = req.path;
        if (/^\/api\/(rides|public\/rides|offers|route)/.test(p)) live.soon('rides', 300);
        if (/^\/api\/driver\/location/.test(p)) live.soon('moved', 3000); // vans move: maps only (at most every 3 s)
        else if (/^\/api\/(driver\/shift|route|users|vehicles)/.test(p)) live.soon('drivers', 300);
      });
    }
    next();
  });
  app.use((req, _res, next) => {
    if (!publicBase && req.get('cf-connecting-ip') && req.get('host')) publicBase = `https://${req.get('host')}`;
    next();
  });

  // Express 4 doesn't catch errors from async handlers; an unhandled one stops the whole
  // server. Wrap every async handler so its errors go to the normal error handler instead.
  for (const method of ['get', 'post', 'patch', 'put', 'delete']) {
    const original = app[method].bind(app);
    app[method] = (path, ...handlers) => {
      if (!handlers.length) return original(path); // app.get('setting') reads a setting
      return original(path, ...handlers.map((h) => (typeof h === 'function' && h.constructor.name === 'AsyncFunction'
        ? (req, res, next) => h(req, res, next).catch(next) : h)));
    };
  }

  // ---------- helpers ----------
  const q = (sql) => db.prepare(sql);
  // Steps that check something and then change it (claiming a ride, taking a van, booking
  // the ride back) run as one database transaction. With a copy of the site on each core,
  // two people tapping at the same moment could otherwise both "win".
  function atomic(handler) {
    return (req, res, next) => {
      try { db.exec('BEGIN IMMEDIATE'); } catch (e) { return next(e); }
      try { handler(req, res, next); db.exec('COMMIT'); } catch (e) { try { db.exec('ROLLBACK'); } catch { /* already ended */ } next(e); }
    };
  }
  const now = () => new Date().toISOString();

  // A brand-new install (nothing saved yet) starts on the Setup page; an existing one is set up.
  // Written down the first time, so every copy of the site (one per core) agrees.
  const freshInstall = q('SELECT COUNT(*) AS n FROM settings').get().n === 0;
  q("INSERT OR IGNORE INTO settings (key, value) VALUES ('setup_done', ?)").run(freshInstall ? '0' : '1');
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    q('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)').run(k, v);
  }
  // The branded look became the site's look (Nov 2026). Switch existing sites over once;
  // a later choice in Admin → Settings → Look sticks.
  if (!q("SELECT 1 FROM settings WHERE key = 'look_corwin_switched'").get()) {
    q("UPDATE settings SET value = 'branded' WHERE key = 'look'").run();
    q("INSERT INTO settings (key, value) VALUES ('look_corwin_switched', '1')").run();
  }
  q("UPDATE settings SET value = 'branded' WHERE key = 'look' AND value = 'corwin'").run(); // its old name
  // The built-in app icon became a plain placeholder (Nov 2026). Sites from before keep the icon
  // they had (the red shuttle) as their own, so nothing changes for them.
  if (!q("SELECT 1 FROM settings WHERE key = 'legacy_icon_kept'").get()) {
    if (!freshInstall && !q("SELECT 1 FROM settings WHERE key = 'brand_icon_512'").get()) {
      try {
        const dir = path.join(__dirname, 'assets', 'legacy-icons');
        for (const [size, file] of [[512, 'icon-512.png'], [192, 'icon-192.png'], [180, 'apple-touch-icon.png']]) {
          q('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(`brand_icon_${size}`, `data:image/png;base64,${fs.readFileSync(path.join(dir, file)).toString('base64')}`);
        }
        q("INSERT OR REPLACE INTO settings (key, value) VALUES ('brand_icon_v', 'kept1')").run();
      } catch { /* the icons are optional */ }
    }
    q("INSERT INTO settings (key, value) VALUES ('legacy_icon_kept', '1')").run();
  }
  // Settings are read many times per request, so they're kept until the database changes.
  // The uploaded logo image isn't loaded here (only whether there is one).
  let settingsCache = null; let settingsAt = -1;
  function getSettings() {
    // total_changes: this copy's writes; data_version: writes by the copies on other cores.
    const changes = `${q('SELECT total_changes() AS n').get().n}|${q('PRAGMA data_version').get().data_version}`;
    if (settingsCache && changes === settingsAt) return { ...settingsCache };
    const s = {};
    for (const row of q("SELECT key, CASE WHEN key = 'brand_logo' THEN (CASE WHEN value <> '' THEN 'set' END) ELSE value END AS value FROM settings").all()) s[row.key] = row.value;
    settingsCache = s; settingsAt = changes;
    return { ...s };
  }
  // Only these settings ever leave the server (never the notification keys).
  // Map services that need a key: which setting holds it, what a key looks like, and the host
  // the pages connect to. OpenStreetMap needs none.
  const MAP_KEYS = {
    mapbox: { setting: 'mapbox_token', re: /^pk\.[A-Za-z0-9_.-]{20,250}$/, host: 'api.mapbox.com', bad: 'Paste a Mapbox public token. It starts with pk. and is one long line.' },
    maptiler: { setting: 'maptiler_key', re: /^[A-Za-z0-9]{16,64}$/, host: 'api.maptiler.com', bad: 'Paste your MapTiler API key: one word of letters and numbers.' },
    stadia: { setting: 'stadia_key', re: /^[A-Za-z0-9-]{16,64}$/, host: 'tiles.stadiamaps.com', bad: 'Paste your Stadia Maps API key: letters, numbers and dashes.' },
    thunderforest: { setting: 'thunderforest_key', re: /^[A-Za-z0-9]{16,64}$/, host: 'tile.thunderforest.com', bad: 'Paste your Thunderforest API key: one word of letters and numbers.' },
    google: { setting: 'google_maps_key', re: /^AIza[0-9A-Za-z_-]{35}$/, host: 'tile.googleapis.com', bad: 'Paste a Google API key. It starts with AIza and is 39 characters.' },
  };
  // The map service pages use right now: the chosen one if its key is saved, otherwise OpenStreetMap.
  function mapInUse(s = getSettings()) {
    const m = MAP_KEYS[s.map_provider];
    const key = m && String(s[m.setting] || '');
    return m && m.re.test(key) ? { provider: s.map_provider, key, host: m.host } : { provider: 'osm', key: '', host: 'tile.openstreetmap.org' };
  }
  // Where "Message Turas Lúbtha" goes: the owner's box (hosted businesses get it from the front door).
  const ownerSupport = () => opts.ownerSupport || (opts.businesses && opts.businesses.support) || null;
  function shareableSettings() {
    const s = getSettings(); const out = {};
    for (const k of Object.keys(DEFAULT_SETTINGS)) out[k] = s[k];
    out.logo_v = s.brand_logo ? (s.brand_logo_v || '1') : ''; // the logo itself is served from /brand/logo
    out.logo_light_v = s.brand_logo_light ? (s.brand_logo_light_v || '1') : ''; // ...and the one for light backgrounds from /brand/logo-light
    out.icon_v = s.brand_icon_512 ? (s.brand_icon_v || '1') : ''; out.banner_v = s.brand_banner ? (s.brand_banner_v || '1') : ''; out.wait_photo_v = s.wait_photo ? (s.wait_photo_v || '1') : '';
    out.place = placeWord();
    out.closed_days = closedDays(); // the staff pages warn when a ride is booked on one
    // What's on (plan and the business's own switches), and what the plan allows (null = everything: the PC's own shuttle).
    const pl = plan(); const { FEATURE_KEYS } = require('./businesses');
    out.features = Object.fromEntries(FEATURE_KEYS.map((k) => [k, featureOn(k)]));
    out.plan_features = pl ? pl.features : null; out.plan_tier = pl ? pl.tier : null; out.limits = pl ? pl.limits : null;
    const { FEATURES, freshPlans } = require('./businesses');
    const { ADDONS } = require('./businesses');
    const { CATEGORIES, DEPENDS: PART_OF } = require('./businesses');
    out.feature_list = FEATURES.map(([key, label, note, cat]) => ({ key, label, note, category: cat, part_of: PART_OF[key] || null, addon: ADDONS.includes(key), starts_off: OPT_IN.includes(key), from: ADDONS.includes(key) ? '' : (freshPlans().find((x) => x.features.includes(key)) || {}).name || '' }));
    out.feature_categories = CATEGORIES.map(([key, label]) => ({ key, label }));
    out.plan_info = planInfo(); // this business's own plan, trial and use (null on the PC's own shuttle)
    // "Message Turas Lúbtha" (always there, whatever the plan) and the owner's Discord invite, if shared.
    const sup = ownerSupport(); out.support_on = !!sup; out.support_invite = sup ? sup.config().invite || '' : '';
    const p = phonePolicy(); out.phone_calls = p.calls; out.phone_texts = p.texts; // how staff call and text customers
    // Call / Text buttons only show once a manager has picked how calls and texts work (Admin → Phone & email).
    { const s = getSettings(); out.can_call = !!s.phone_calls; out.can_text = !!s.phone_texts; }
    return out;
  }
  // Minutes a drop off waits after booking before the shuttle leaves (0 = none).
  const dropoffWait = () => { const n = Number(getSettings().dropoff_wait_min); return Number.isFinite(n) && n > 0 ? n : 0; };
  // How far from the dealership the shuttle will go, in miles (0 = no limit).
  const serviceRadius = () => Math.max(0, Number(getSettings().service_radius_mi) || 0);
  const milesFromDealer = (lat, lng) => distanceKm(dealerOrigin(), { lat, lng }) * 0.621371;
  function dealerOrigin() {
    const s = getSettings();
    return { lat: Number(s.dealer_lat), lng: Number(s.dealer_lng) };
  }
  // What riders call your base ("dealership", "hotel", "office"…), for driver and customer wording.
  function placeWord() {
    const s = getSettings();
    return String(s.place_word || '').trim().toLowerCase() || (s.business_type === 'shuttle' ? 'office' : 'dealership');
  }
  const cap = (w) => w.charAt(0).toUpperCase() + w.slice(1);
  function baseUrl(req) {
    // Running under a path (turaslubtha.com/pinevalley): links go there.
    if (req.tlBase) return `${req.protocol}://${req.get('host')}${req.tlBase}`;
    let base = (opts.publicUrl || getSettings().site_url || process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || `${req.protocol}://${req.get('host')}`).trim().replace(/\/+$/, '');
    // Opened at a Turas Lúbtha address (shuttle.turaslubtha.com) while the saved address is
    // somewhere else (an old one that may be switched off): links use the address that works.
    if (opts.businessDomain) {
      const d = opts.businessDomain;
      const under = (h) => h === d || h.endsWith(`.${d}`);
      const reqHost = String(req.get('host') || '').toLowerCase().replace(/:\d+$/, '');
      let baseHost = ''; try { baseHost = new URL(base).hostname.toLowerCase(); } catch { /* not a full address */ }
      if (under(reqHost) && !under(baseHost)) base = `${req.protocol}://${req.get('host')}`;
    }
    // A web address set as http:// (e.g. in .env) becomes https:// for visitors who came over https.
    if (req.secure && /^http:\/\//i.test(base)) base = `https://${base.slice(7)}`;
    return base;
  }
  const breakOf = (u) => (u && u.on_duty && u.break_kind ? { kind: u.break_kind, at: u.break_at, back: u.break_back || null } : null);
  // A driver's own tip links (up to 3). Tips go straight to the driver; the business never
  // touches the money. Only a name on a known tip service is kept, never a free-form link, so
  // the tracking page can't be used to send customers somewhere odd. Zelle and Apple Cash have
  // no web page: customers see the driver's email or phone to send to, with a Copy button.
  const TIP_EMAIL = /^[^\s@]{1,64}@[^\s@]{1,100}\.[A-Za-z]{2,}$/;
  const tipPhone = (h) => { const d = String(h).replace(/\D/g, '').replace(/^1(?=\d{10}$)/, ''); return /^\d{10}$/.test(d) ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : null; };
  const emailOrPhone = (h) => (TIP_EMAIL.test(h) ? h.toLowerCase() : tipPhone(h));
  const TIP_SERVICES = {
    venmo: { name: 'Venmo', ok: /^[A-Za-z0-9_-]{5,30}$/, url: (h) => `https://venmo.com/u/${h}`, show: (h) => `@${h}`, ask: 'Enter your Venmo username, like @Sam-Rivera.' },
    cashapp: { name: 'Cash App', ok: /^[A-Za-z][A-Za-z0-9_]{0,19}$/, url: (h) => `https://cash.app/$${h}`, show: (h) => `$${h}`, ask: 'Enter your $Cashtag, like $SamRivera.' },
    paypal: { name: 'PayPal', ok: /^[A-Za-z0-9]{1,20}$/, url: (h) => `https://paypal.me/${h}`, show: (h) => h, ask: 'Enter your PayPal.Me name, like SamRivera.' },
    zelle: { name: 'Zelle', clean: emailOrPhone, url: null, show: (h) => h, ask: 'Enter the email or phone number your Zelle uses.' },
    applecash: { name: 'Apple Cash', clean: emailOrPhone, url: null, show: (h) => h, ask: 'Enter the phone number or email of your Apple account.' },
    buymeacoffee: { name: 'Buy Me a Coffee', ok: /^[A-Za-z0-9_]{3,50}$/, url: (h) => `https://buymeacoffee.com/${h}`, show: (h) => h, ask: 'Enter your Buy Me a Coffee page name, like samrivera.' },
    kofi: { name: 'Ko-fi', ok: /^[A-Za-z0-9_]{3,40}$/, url: (h) => `https://ko-fi.com/${h}`, show: (h) => h, ask: 'Enter your Ko-fi page name, like samrivera.' },
  };
  const MAX_TIPS = 3;
  // What a driver typed or pasted ("@sam", "$sam", or a link to their page) → just the name, or null if it won't do.
  const tipHandle = (service, raw) => {
    const t = TIP_SERVICES[service]; let h = String(raw || '').trim();
    if (t.clean) return h.length <= 120 ? t.clean(h) : null;
    const m = /^(?:https?:\/\/)?(?:www\.|account\.)?(?:venmo\.com\/(?:u\/)?|cash\.app\/|paypal\.me\/|paypal\.com\/paypalme\/|buymeacoffee\.com\/|ko-fi\.com\/)([^/?#]+)/i.exec(h);
    if (m) { try { h = decodeURIComponent(m[1]); } catch { return null; } }
    h = h.replace(/^[@$]/, '');
    return t.ok.test(h) ? h : null;
  };
  const tipList = (u) => {
    let list = []; try { list = JSON.parse((u && u.tips) || '[]'); } catch { /* bad data: none */ }
    return (Array.isArray(list) ? list : []).filter((x) => x && TIP_SERVICES[x.service] && tipHandle(x.service, x.handle) === x.handle).slice(0, MAX_TIPS)
      .map(({ service, handle }) => { const t = TIP_SERVICES[service]; return { service, service_name: t.name, handle, show: t.show(handle), url: t.url ? t.url(handle) : null }; });
  };
  const publicUser = (u) => u && ({
    id: u.id, name: u.name, email: u.email, phone: u.phone, role: u.role, active: !!u.active,
    on_duty: !!u.on_duty, on_break: breakOf(u), vehicle_id: u.vehicle_id, last_lat: u.last_lat, last_lng: u.last_lng,
    last_loc_at: u.last_loc_at, created_at: u.created_at, reset_requested_at: u.reset_requested_at || null,
    signup_at: u.signup_at || null, signup_note: u.signup_note || null,
    team: u.team || null, home: homeOf(u), roles: rolesOf(u), can: canList(u), start_page: u.start_page || null,
    photo_url: u.photo ? `/api/users/${u.id}/photo?v=${u.photo_v || 1}` : null,
    tips: tipList(u), tips_allowed: !u.tips_off,
    super_admin: u.role === 'admin' && !!u.super_admin,
    owner: !opts.business && u.role === 'admin' && !!u.owner,
    support: !!u.support, // the Turas Lúbtha owner looking in
    loop_id: u.loop_id ?? null,
    lang: ['es', 'en'].includes(u.lang) ? u.lang : null, // the staff pages' language, once they've picked one (menu → Idioma · Language)
  });
  // BDC team members are advisors (same access) with their own page.
  // Porters move cars around the lot and drive the shuttle when needed (backup drivers): a
  // driver's access, on the schedule as backups, asked first by Call in a backup.
  const STAFF_ROLES = ['admin', 'advisor', 'driver', 'bdc', 'parts', 'porter'];
  // First and last name -> the full name kept for the person ("name" alone still works).
  const fullName = (b) => {
    const first = str(b.first_name, 50); const last = str(b.last_name, 50);
    if (b.first_name !== undefined || b.last_name !== undefined) return first && last ? `${first} ${last}`.replace(/\s+/g, ' ') : null;
    return str(b.name, 100);
  };
  const RESERVED_PATHS = new Set(['setup', 'website', 'admin', 'advisor', 'bdc', 'driver', 'login', 'logout', 'request', 'reset', 't', 's', 'p', 'parts', 'api', 'brand', 'icons', 'js', 'css', 'vendor', 'img', 'healthz', 'sw.js', 'manifest.webmanifest', 'favicon.ico', 'robots.txt']);
  const brandName = () => { const s = getSettings(); return String(s.brand_name || s.dealer_name || 'Turas Lúbtha').trim(); };
  // BDC and the parts counter are kept as an advisor on a team (the users table only knows admin,
  // advisor and driver); the parts counter gets none of an advisor's access (see canAct).
  const asRole = (r) => (r === 'bdc' || r === 'parts' ? { role: 'advisor', team: r } : r === 'porter' ? { role: 'driver', team: 'porter' } : { role: r, team: null });
  // Several roles: `role` (+ team) is a person's strongest role (admin, then advisor or BDC,
  // then driver), so every admin/advisor check keeps working; the others are in extra_roles.
  const ROLE_ORDER = ['admin', 'advisor', 'bdc', 'driver', 'parts', 'porter'];
  const extrasOf = (u) => String((u && u.extra_roles) || '').split(',').filter((r) => STAFF_ROLES.includes(r));
  const mainOf = (u) => (u.role === 'advisor' && (u.team === 'bdc' || u.team === 'parts') ? u.team : u.role === 'driver' && u.team === 'porter' ? 'porter' : u.role);
  const rolesOf = (u) => ROLE_ORDER.filter((r) => r === mainOf(u) || extrasOf(u).includes(r)); // as the admin picked them
  // Can this person act as `r`? Admins can do everything; BDC has an advisor's access.
  const canAct = (u, r) => !!u && (u.role === 'admin' || mainOf(u) === r || (u.role === r && mainOf(u) !== 'parts') || extrasOf(u).includes(r)
    || (r === 'advisor' && (mainOf(u) === 'bdc' || extrasOf(u).includes('bdc')))
    || (r === 'driver' && extrasOf(u).includes('porter')));
  // Pages they can open (a porter's page is the driver page).
  const canList = (u) => ROLE_ORDER.filter((r) => r !== 'porter' && (canAct(u, r) || (r === 'bdc' && rolesOf(u).includes('bdc'))));
  const pageOf = (r) => (r === 'porter' ? 'driver' : r);
  const homePage = (r) => (r === 'advisor' && !featureOn('advisor') ? 'desk' : pageOf(r)); // no full front desk on the plan: the simple desk
  const homeOf = (u) => (u.start_page && rolesOf(u).includes(u.start_page) ? `/${homePage(u.start_page)}` : `/${homePage(mainOf(u))}`);
  // A list of roles -> the columns. null = not given; { error } = a bad list.
  function rolesFrom(b) {
    const list = Array.isArray(b.roles) ? b.roles : b.role != null ? [b.role] : null;
    if (!list) return null;
    let set = [...new Set(list.map(String))];
    if (set.includes('driver')) set = set.filter((r) => r !== 'porter'); // a driver already drives
    if (!set.length || set.some((r) => !STAFF_ROLES.includes(r))) return { error: 'Pick at least one role.' };
    if (set.includes('bdc') && !featureOn('bdc')) return { error: 'The BDC desk isn\u2019t turned on for this business.' };
    if (set.includes('parts') && !featureOn('parts')) return { error: 'Parts runs aren\u2019t turned on for this business.' };
    if (set.includes('porter') && !featureOn('backup')) return { error: 'Backup drivers (porters) aren\u2019t turned on for this business (Settings → Features).' };
    const main = ['admin', 'advisor', 'bdc', 'driver', 'parts', 'porter'].find((r) => set.includes(r)); // the strongest one
    const rr = asRole(main);
    const extras = ROLE_ORDER.filter((r) => set.includes(r) && r !== main);
    const start = b.start_page && set.includes(b.start_page) && set.length > 1 ? b.start_page : null;
    return { ...rr, extra_roles: extras.join(',') || null, start_page: start, list: ROLE_ORDER.filter((r) => set.includes(r)) };
  }
  // SQL: is this person a driver (main or extra role)?
  // Drivers, and managers while they're on shift (a manager can drive the van too).
  const IS_DRIVER = (a = 'u') => `(${a}.role = 'driver' OR instr(',' || COALESCE(${a}.extra_roles, '') || ',', ',driver,') > 0 OR instr(',' || COALESCE(${a}.extra_roles, '') || ',', ',porter,') > 0 OR (${a}.role = 'admin' AND ${a}.on_duty = 1))`;
  // Porters (backup drivers), main or extra role.
  const IS_PORTER = (a = 'u') => `((${a}.role = 'driver' AND ${a}.team = 'porter') OR instr(',' || COALESCE(${a}.extra_roles, '') || ',', ',porter,') > 0)`;
  const IS_ADVISOR = (a = 'users') => `((${a}.role = 'advisor' AND COALESCE(${a}.team, '') NOT IN ('bdc', 'parts')) OR instr(',' || COALESCE(${a}.extra_roles, '') || ',', ',advisor,') > 0)`;
  // Text from a form. A list or object (never sent by our pages) counts as nothing, not "[object Object]".
  const str = (v, max = 500) => (v == null || typeof v === 'object' ? null : String(v).trim().slice(0, max) || null);
  const num = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? null : Number(v));
  function bad(res, msg, code = 400) { return res.status(code).json({ error: msg }); }
  // Over the plan: the page offers the way up (Settings → Billing, with that already added). upgrade: 'vans' | 'drivers' | 'f-<feature>'.
  const needsMore = (res, msg, upgrade, code = 400) => res.status(code).json({ error: msg, upgrade });

  const RIDE_SELECT = `
    SELECT r.*, a.name AS advisor_name, d.name AS driver_name, d.phone AS driver_phone,
           bb.name AS booked_by_name, bb.team AS booked_by_team,
           v.name AS vehicle_name, v.color AS vehicle_color, v.plate AS vehicle_plate, v.make_model AS vehicle_make_model,
           c.name AS cancelled_by_name,
           (SELECT x.id FROM rides x WHERE x.return_of = r.id AND x.status <> 'cancelled' LIMIT 1) AS return_ride_id,
           (SELECT ou.name FROM ride_offers o JOIN users ou ON ou.id = o.driver_id WHERE o.ride_id = r.id AND o.status = 'pending' LIMIT 1) AS offered_to,
           (SELECT COUNT(*) FROM ride_photos rp WHERE rp.ride_id = r.id) AS photos,
           (SELECT COUNT(*) FROM sms_log s WHERE s.ride_id = r.id AND s.status = 'sent' AND s.event NOT IN ('call', 'incoming-call', 'test', 'test-call')) AS texts,
           (SELECT s.status || '|' || s.event || '|' || s.created_at FROM sms_log s WHERE s.ride_id = r.id
              AND s.event IN ('booked', 'en_route', 'arrived', 'ready_booked', 'car_ready', 'reminder') ORDER BY s.id DESC LIMIT 1) AS last_text_row
    FROM rides r
    LEFT JOIN users c ON c.id = r.cancelled_by
    LEFT JOIN users a ON a.id = r.advisor_id
    LEFT JOIN users bb ON bb.id = r.booked_by
    LEFT JOIN users d ON d.id = r.driver_id
    LEFT JOIN vehicles v ON v.id = r.vehicle_id`;

  // Does the customer know the shuttle is coming? For the driver: the last automatic text (sent or
  // not) and when the customer last had their tracking link open. "Sent" means the phone company took
  // it; a customer watching their link is the surest sign they know.
  const sqlTime = (t) => (t && !String(t).includes('T') ? `${String(t).replace(' ', 'T')}Z` : t || null);
  function customerReach(r) {
    const [status, event, at] = String(r.last_text_row || '').split('|');
    const text = !r.last_text_row ? 'none' : status === 'sent' ? 'sent' : 'failed';
    return { text, text_event: event || null, text_at: sqlTime(at), link_seen_at: r.link_last_seen_at || null, automatic: !!sms.configured };
  }
  const withReach = (r) => { const { last_text_row, ...rest } = r; return { ...rest, reach: customerReach(r) }; };
  function withLinks(req, ride) {
    return ride && withReach({ ...ride, track_url: `${baseUrl(req)}/t/${ride.track_token}` });
  }

  // ---------- times in the dealership's time zone ----------
  function tz() {
    const zone = getSettings().timezone || 'America/Denver';
    try { new Intl.DateTimeFormat('en-US', { timeZone: zone }); return zone; } catch { return 'America/Denver'; }
  }
  // Spanish dates for customers who picked Español ("jue., 3 de dic., 9:30 a.m.").
  const fmtWhenEs = (iso) => new Date(iso).toLocaleString('es-US', { timeZone: tz(), weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const fmtWhen = (iso) => new Date(iso).toLocaleString('en-US', { timeZone: tz(), weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const localDate = (iso) => new Intl.DateTimeFormat('en-CA', { timeZone: tz() }).format(new Date(iso)); // YYYY-MM-DD
  // Midnight at the start of a local day (YYYY-MM-DD) in the business's time zone, as a Date.
  // (The shuttle PC's own clock setting doesn't matter.)
  function zoneOffsetMs(zone, d) {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
      .formatToParts(d).filter((x) => x.type !== 'literal').map((x) => [x.type, Number(x.value)]));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(d.getTime() / 1000) * 1000;
  }
  function localMidnight(day, zone) {
    const guess = Date.parse(`${day}T00:00:00Z`);
    let t = guess - zoneOffsetMs(zone, new Date(guess));
    t = guess - zoneOffsetMs(zone, new Date(t)); // again, in case daylight saving changed in between
    return new Date(t);
  }
  const nextDay = (day) => new Date(Date.parse(`${day}T12:00:00Z`) + 86400000).toISOString().slice(0, 10);


  // ---------- automatic customer texts ----------
  // The dealership's own number (Admin → Phone & email). The auth token stays on the server.
  const sms = opts.sms || createPhoneLine(() => {
    const s = getSettings();
    return { provider: s.phone_provider || 'twilio', sid: s.phone_sid, token: s.phone_token, from: s.phone_number, space: s.phone_space,
      app_id: s.phone_app_id, public_key: s.phone_public_key, signing_key: s.phone_signing_key };
  }, { fetchImpl: opts.phoneFetch, urls: opts.phoneUrls }); // tests: a pretend phone service
  // How this dealership wants calls and texts to work. Anything that needs the dealership
  // number falls back to staff's own phones until it's set up.
  const prettyPhone = (p) => { const e = toE164(p || ''); return e && e.startsWith('+1') && e.length === 12 ? `(${e.slice(2, 5)}) ${e.slice(5, 8)}-${e.slice(8)}` : (p || ''); };
  // Calls: personal (own phone), hidden (own phone, number hidden with *67), gvoice (Google Voice
  // app), dealership (the business number rings staff, then connects the customer).
  // Texts: personal, gvoice, dealership.
  function phonePolicy() {
    const s = getSettings(); const ready = !!sms.configured;
    const gvoice = toE164(s.phone_gvoice || ''); const zoom = toE164(s.phone_zoom || '');
    return {
      ready, line: ready ? sms.from : null, gvoice, zoom,
      calls: s.phone_calls === 'dealership' ? (ready && sms.canCall !== false ? 'dealership' : 'personal') : ['hidden', 'gvoice', 'zoom'].includes(s.phone_calls) ? s.phone_calls : 'personal',
      texts: s.phone_texts === 'dealership' ? (ready ? 'dealership' : 'personal') : ['gvoice', 'zoom'].includes(s.phone_texts) ? s.phone_texts : 'personal',
      customer_sees: ready && s.phone_customer_sees === 'line' ? 'line' : gvoice && s.phone_customer_sees === 'gvoice' ? 'gvoice' : zoom && s.phone_customer_sees === 'zoom' ? 'zoom' : 'desk',
      inbound: ['ride_driver', 'on_shift', 'desk'].includes(s.phone_inbound) ? s.phone_inbound : 'ride_driver',
      desk: s.phone_desk || '',
    };
  }
  // The number customers are given to call or text.
  const contactPhone = () => { const p = phonePolicy(); return p.customer_sees === 'line' ? prettyPhone(p.line) : p.customer_sees === 'gvoice' ? prettyPhone(p.gvoice) : p.customer_sees === 'zoom' ? prettyPhone(p.zoom) : getSettings().dealer_phone; };
  // Which emails go out (Admin → Phone & email). Customer booking emails are off unless turned on.
  const emailOn = (k) => { const v = getSettings()[`email_${k}`]; return k === 'booked' ? v === '1' : v !== '0'; };

  // ---------- driver phone notifications ----------
  const push = createPush(db, { sender: opts.pushSender, linkBase: () => (opts.siteUrl && opts.siteUrl()) || getSettings().link_base || getSettings().site_url || '' });
  // ---------- customer links ----------
  // Tracking links use a short code: 8 letters and digits that can't be mixed up
  // (no 0/O, 1/I/L or U), e.g. yoursite.com/t/K7M2Q9XA. Upper or lower case both work.
  const CODE_CHARS = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
  const CODE_RE = /^[23456789ABCDEFGHJKMNPQRSTVWXYZ]{8}$/;
  function newTrackCode() {
    for (;;) {
      let c = ''; for (let i = 0; i < 8; i++) c += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
      if (!q('SELECT 1 FROM rides WHERE track_token = ?').get(c)) return c;
    }
  }
  // Links sent before short codes keep working (they're matched exactly).
  const trackCode = (t) => { const v = String(t || '').trim(); return CODE_RE.test(v.toUpperCase()) ? v.toUpperCase() : v; };
  // QR codes: links written in capitals fit QR's simpler "alphanumeric" mode, so the code has
  // fewer, bigger squares and scans faster. Only for links where capitals work the same.
  function qrText(url) {
    const m = /^(https?:\/\/[^/?#]+)\/(t\/([^/?#]+)|request)$/i.exec(url);
    if (!m || (m[3] && !CODE_RE.test(m[3].toUpperCase()))) return url;
    return url.toUpperCase();
  }

  const rideLine = (r) => `${r.customer_name} — ${r.type === 'pickup' ? 'Pick up' : 'Drop off'} ${fmtWhen(r.scheduled_at)}${r.address ? ` · ${r.address}` : ''}`;
  const quietly = (p) => Promise.resolve(p).catch((e) => console.error('Notification failed:', e.message));
  function pushNewRide(rideId) {
    const r = q('SELECT * FROM rides WHERE id = ?').get(rideId);
    if (r) quietly(push.notifyOnDutyDrivers({ title: '🚐 New shuttle ride', body: rideLine(r), tag: `ride-${r.id}` }));
    scheduleOfferSweep();
  }
  function smsMessage(event, ride, trackUrl) {
    if (ride.lang === 'es') return smsMessageEs(event, ride, trackUrl);
    const s = getSettings();
    const first = (ride.customer_name || '').split(' ')[0] || 'there';
    const dealer = s.dealer_name;
    const call = contactPhone() ? ` Questions? Call ${contactPhone()}.` : '';
    const what = ride.type === 'pickup' ? 'shuttle pick up' : `shuttle ride from the ${placeWord()}`;
    if (event === 'booked') return `Hi ${first}, your ${dealer} ${what} is booked for ${fmtWhen(ride.scheduled_at)}. Track your driver here: ${trackUrl}${calLink(ride, trackUrl, false)}`;
    if (event === 'en_route') {
      const veh = [ride.vehicle_color, ride.vehicle_make_model].filter(Boolean).join(' ') || ride.vehicle_name;
      const driver = ride.driver_name ? ride.driver_name.split(' ')[0] : 'Your driver';
      return `${dealer}: ${driver} is on the way${veh ? ` in a ${veh}` : ''}${ride.vehicle_plate ? ` (plate ${ride.vehicle_plate})` : ''}. Track: ${trackUrl}`;
    }
    if (event === 'cancelled') return `${dealer}: your shuttle ride for ${fmtWhen(ride.scheduled_at)} has been cancelled.${call}`;
    if (event === 'ready_ask') return `Hi ${first}, your car is ready at ${dealer}! Reply READY when you'd like the shuttle to pick you up at ${String(ride.address || '').split(',')[0]}.${call}`;
    if (event === 'ready_booked') return `Got it, ${first}! The shuttle will pick you up at ${String(ride.address || '').split(',')[0]} around ${fmtWhen(ride.scheduled_at)}. Track your driver: ${trackUrl}`;
    if (event === 'car_ready') return `Hi ${first}, your car is ready at ${dealer}! The shuttle will pick you up at ${String(ride.address || '').split(',')[0]} around ${fmtWhen(ride.scheduled_at)}. Track your driver: ${trackUrl}`;
    if (event === 'reminder') return `Reminder from ${dealer}: your ${what} is at ${fmtWhen(ride.scheduled_at)}. Reply YES to confirm. Running late or need to cancel? ${trackUrl}`;
    if (event === 'arrived') {
      const veh = [ride.vehicle_color, ride.vehicle_make_model].filter(Boolean).join(' ') || ride.vehicle_name;
      const driver = ride.driver_name ? ride.driver_name.split(' ')[0] : 'Your driver';
      const where = ride.type === 'pickup' ? 'is here' : `is out front at the ${placeWord()}`;
      return `${dealer}: ${driver} ${where}${veh ? ` in the ${veh}` : ''}${ride.vehicle_plate ? ` (plate ${ride.vehicle_plate})` : ''}. Tap when you're coming out: ${trackUrl}`;
    }
    return null;
  }
  // The same texts in Spanish.
  function smsMessageEs(event, ride, trackUrl) {
    const s = getSettings();
    const first = (ride.customer_name || '').split(' ')[0] || '';
    const dealer = s.dealer_name;
    const call = contactPhone() ? ` ¿Preguntas? Llame al ${contactPhone()}.` : '';
    const place = placeWord() === 'dealership' ? 'concesionario' : placeWord();
    const what = ride.type === 'pickup' ? 'recogida en el shuttle' : `viaje en el shuttle desde el ${place}`;
    const when = fmtWhenEs(ride.scheduled_at);
    const veh = [ride.vehicle_color, ride.vehicle_make_model].filter(Boolean).join(' ') || ride.vehicle_name;
    const driver = ride.driver_name ? ride.driver_name.split(' ')[0] : 'Su conductor';
    const plate = ride.vehicle_plate ? ` (placa ${ride.vehicle_plate})` : '';
    if (event === 'booked') return `Hola ${first}, su ${what} con ${dealer} está reservado para ${when}. Siga a su conductor aquí: ${trackUrl}${calLink(ride, trackUrl, true)}`;
    if (event === 'en_route') return `${dealer}: ${driver} va en camino${veh ? ` en un ${veh}` : ''}${plate}. Siga el viaje: ${trackUrl}`;
    if (event === 'cancelled') return `${dealer}: su viaje en el shuttle para ${when} fue cancelado.${call}`;
    if (event === 'ready_ask') return `Hola ${first}, ¡su carro está listo en ${dealer}! Responda LISTO cuando quiera que el shuttle lo recoja en ${String(ride.address || '').split(',')[0]}.${call}`;
    if (event === 'ready_booked') return `¡Listo, ${first}! El shuttle lo recogerá en ${String(ride.address || '').split(',')[0]} alrededor de ${when}. Siga a su conductor: ${trackUrl}`;
    if (event === 'car_ready') return `Hola ${first}, ¡su carro está listo en ${dealer}! El shuttle lo recogerá en ${String(ride.address || '').split(',')[0]} alrededor de ${when}. Siga a su conductor: ${trackUrl}`;
    if (event === 'reminder') return `Recordatorio de ${dealer}: su ${what} es ${when}. Responda SÍ para confirmar. ¿Va tarde o necesita cancelar? ${trackUrl}`;
    if (event === 'arrived') return `${dealer}: ${driver} ${ride.type === 'pickup' ? 'ya llegó' : `lo espera afuera del ${place}`}${veh ? ` en el ${veh}` : ''}${plate}. Avísenos cuando salga: ${trackUrl}`;
    return null;
  }
  // Rides booked for a later day get an "add to calendar" link too (not one that's coming in minutes).
  const calLink = (ride, trackUrl, es) => (localDate(ride.scheduled_at) !== localDate(new Date().toISOString()) ? (es ? ` Agréguelo a su calendario: ${trackUrl}/calendar.ics` : ` Add it to your calendar: ${trackUrl}/calendar.ics`) : '');
  const smsLog = (rideId, event, to, body, status, error) =>
    q('INSERT INTO sms_log (ride_id, event, to_number, body, status, error) VALUES (?, ?, ?, ?, ?, ?)').run(rideId, event, to, body, status, error || null);
  // Sends in the background so a slow or failed text never holds up the page.
  function notifyCustomer(rideId, event, trackBase) {
    if (event === 'booked') emailCustomer(rideId, trackBase);
    // Remember the address customer links use, for texts sent with no visitor (the reminder).
    if (event !== 'reminder' && trackBase && trackBase !== getSettings().link_base) setSetting('link_base', trackBase);
    if (!sms.configured || getSettings()[`sms_${event}`] !== '1') return null;
    const ride = q(`${RIDE_SELECT} WHERE r.id = ?`).get(rideId);
    if (!ride) return null;
    const body = smsMessage(event, ride, `${trackBase}/t/${ride.track_token}`);
    const to = toE164(ride.customer_phone);
    if (!to) { smsLog(ride.id, event, ride.customer_phone, body, 'skipped', 'No valid mobile number'); return null; }
    return Promise.resolve()
      .then(() => sms.send(to, body))
      .then(() => smsLog(ride.id, event, to, body, 'sent'))
      .catch((e) => { smsLog(ride.id, event, to, body, 'failed', e.message); console.error('Text failed:', e.message); });
  }

  // ---------- auth middleware ----------
  app.use((req, _res, next) => {
    const token = parseCookies(req.headers.cookie).sid;
    if (token) {
      const row = q(`SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
                     WHERE s.token = ? AND s.expires_at > ? AND u.active = 1`).get(token, now());
      if (row) { req.user = row; req.sessionToken = token; stats.sawUser(row, opts.business || ''); }
    }
    next();
  });
  const requireRole = (...roles) => (req, res, next) => {
    if (!req.user) return bad(res, 'Please sign in.', 401);
    if (roles.length && !roles.some((r) => canAct(req.user, r))) return bad(res, 'Not allowed.', 403);
    next();
  };

  // ---------- super admins ----------
  // The Server page (health, logs, updates, restart, backups) is for super admins only.
  // The admin named in .env (ADMIN_EMAIL) is always one; if there are none, the first admin is.
  // Who's on top:
  //  - Owner: owns the whole Turas Lúbtha PC (only on the PC's own shuttle). Only owners see the
  //    server side: the Server page (updates, backups, logs, restart), businesses, demo
  //    requests and the web address.
  //  - Super admin: the top manager of one business (every business has at least one). They can
  //    change everything in their business, including other managers, and managers can't change
  //    them. They never see the server side.
  // A business hosted on this PC (opts.business) never has owners.
  const hosted = !!opts.business;
  (function ensureTop() {
    const email = hosted ? null : (opts.superEmail !== undefined ? opts.superEmail : process.env.ADMIN_EMAIL);
    if (email) q("UPDATE users SET super_admin = 1, owner = 1 WHERE email = ? AND role = 'admin'").run(email);
    if (!q("SELECT 1 FROM users WHERE super_admin = 1 AND role = 'admin' AND active = 1 AND COALESCE(support, 0) = 0").get()) {
      const first = q("SELECT id FROM users WHERE role = 'admin' AND active = 1 AND COALESCE(support, 0) = 0 ORDER BY id LIMIT 1").get();
      if (first) q('UPDATE users SET super_admin = 1 WHERE id = ?').run(first.id);
    }
    if (hosted) { q('UPDATE users SET owner = 0 WHERE owner = 1').run(); return; }
    // The PC's own shuttle always has an owner: at first, its super admins (so nobody loses access).
    if (!q("SELECT 1 FROM users WHERE owner = 1 AND role = 'admin' AND active = 1").get()) {
      q("UPDATE users SET owner = 1 WHERE super_admin = 1 AND role = 'admin' AND active = 1").run();
    }
  })();
  const isSuper = (u) => !!u && u.role === 'admin' && !!u.super_admin;
  const isOwner = (u) => !hosted && !!u && u.role === 'admin' && !!u.owner;
  const ownerOnly = (req, res, next) => {
    if (!req.user) return bad(res, 'Please sign in.', 401);
    if (!isOwner(req.user)) return bad(res, 'Only the Turas Lúbtha owner can do that.', 403);
    next();
  };
  app.use(['/api/server', '/api/version', '/api/updates', '/api/site-url'], ownerOnly);

  // Sign-in throttle: 10 wrong passwords per 15 min from one address for one email, and
  // 30 per 15 min for one email from anywhere (stops guessing spread over many addresses).
  // Counted in the database, so the limits hold across every copy of the site.
  const limits = createLimits(db);
  const LOGIN_WINDOW = 15 * 60000;
  const throttled = (key, limit = 10) => limits.count(`login|${key}`, LOGIN_WINDOW) >= limit;
  const recordFailure = (key) => limits.hit(`login|${key}`, LOGIN_WINDOW);

  function setSessionCookie(req, res, token, maxAgeSec) {
    const secure = req.secure ? '; Secure' : '';
    res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSec}${secure}`);
  }

  // ---------- auth routes ----------
  app.post('/api/login', async (req, res) => {
    const email = str(req.body.email, 200);
    const password = typeof req.body.password === 'string' ? req.body.password.slice(0, 200) : ''; // text only (a list or object is no password)
    if (!email || !password) return bad(res, 'Enter your email and password.');
    const key = `${clientIp(req)}|${email.toLowerCase()}`;
    const emailKey = `any|${email.toLowerCase()}`;
    if (throttled(key) || throttled(emailKey, 30)) return bad(res, 'Too many attempts. Try again in 15 minutes.', 429);
    const user = q('SELECT * FROM users WHERE email = ?').get(email);
    const ok = await verifyPasswordAsync(password, user && user.password_hash); // same time whether or not the email exists
    if (user && ok && !user.active && user.signup_at) {
      return bad(res, 'Your account is waiting for a shuttle manager to approve it. You can sign in as soon as they do.', 403);
    }
    if (!user || !user.active || !ok) {
      recordFailure(key); recordFailure(emailKey);
      return bad(res, 'Email or password is incorrect.', 401);
    }
    limits.clear(`login|${key}`);
    const token = randomToken(32);
    const expires = new Date(Date.now() + SESSION_DAYS * 86400000).toISOString();
    q('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(token, user.id, expires);
    q('DELETE FROM sessions WHERE expires_at < ?').run(now());
    setSessionCookie(req, res, token, SESSION_DAYS * 86400);
    res.json({ user: publicUser(user) });
  });

  // Arriving from the shared Turas Lúbtha sign-in: a one-time pass (60 seconds, used once,
  // only good here) signs this device in, like the normal sign-in does.
  app.get('/auth/handoff', (req, res) => {
    const userId = opts.redeemHandoff ? opts.redeemHandoff(String(req.query.t || '')) : null;
    const user = userId && q('SELECT * FROM users WHERE id = ? AND active = 1').get(userId);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (!user) return res.redirect('/login?expired=1');
    const token = randomToken(32);
    q('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(token, user.id, new Date(Date.now() + SESSION_DAYS * 86400000).toISOString());
    q('DELETE FROM sessions WHERE expires_at < ?').run(now());
    setSessionCookie(req, res, token, SESSION_DAYS * 86400);
    res.redirect('/');
  });

  app.post('/api/logout', (req, res) => {
    if (req.sessionToken) q('DELETE FROM sessions WHERE token = ?').run(req.sessionToken);
    setSessionCookie(req, res, '', 0);
    res.json({ ok: true });
  });

  app.get('/healthz', (req, res) => { q('SELECT 1').get(); res.json({ ok: true }); });
  app.get('/api/events', requireRole(), (req, res) => live.handler(req, res, req.user, { build: buildId() }));
  app.locals.live = live;

  // The business's current address (turaslubtha.com/pinevalley), when it's known for sure.
  const homeUrl = () => { const u = String((opts.siteUrl && opts.siteUrl()) || getSettings().site_url || '').trim().replace(/\/+$/, ''); return /^https:\/\//i.test(u) ? u : null; };
  app.get('/api/me', (req, res) => {
    const isAdmin = req.user?.role === 'admin';
    res.json({ user: publicUser(req.user) || null, settings: shareableSettings(), base_url: baseUrl(req), home_url: homeUrl(), group: req.user && opts.group ? opts.group.brief(req.user.support ? '' : req.user.email) : null, groups_on: !!(opts.group && opts.business), ...(isAdmin ? { version: APP_VERSION } : {}) });
  });

  // English or Spanish on the staff pages: saved on the person, so it follows them to any computer.
  app.post('/api/me/lang', requireRole(), (req, res) => {
    const lang = req.body && req.body.lang === 'es' ? 'es' : 'en';
    q('UPDATE users SET lang = ? WHERE id = ?').run(lang, req.user.id);
    res.json({ ok: true, lang });
  });

  app.post('/api/me/password', requireRole(), async (req, res) => {
    const { current, next: nextPw } = req.body;
    const key = `pw|${req.user.id}`;
    if (throttled(key)) return bad(res, 'Too many attempts. Try again in 15 minutes.', 429);
    if (!(await verifyPasswordAsync(typeof current === 'string' ? current.slice(0, 200) : '', req.user.password_hash))) {
      recordFailure(key);
      return bad(res, 'Current password is incorrect.');
    }
    const err = validatePassword(nextPw);
    if (err) return bad(res, err);
    q('UPDATE users SET password_hash = ?, reset_requested_at = NULL WHERE id = ?').run(await hashPasswordAsync(nextPw), req.user.id);
    q('DELETE FROM password_resets WHERE user_id = ?').run(req.user.id);
    q('DELETE FROM sessions WHERE user_id = ? AND token <> ?').run(req.user.id, req.sessionToken);
    res.json({ ok: true });
  });

  // ---------- forgot password ----------
  // There's no email server, so "Forgot password?" alerts the admins, and an admin sends the
  // person a one-time reset link (valid 24 hours) by text, QR code or however they like.
  const RESET_HOURS = 24;
  const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
  function validReset(token) {
    if (!token || String(token).length > 100) return null;
    return q(`SELECT u.*, r.token_hash FROM password_resets r JOIN users u ON u.id = r.user_id
              WHERE r.token_hash = ? AND r.expires_at > ? AND u.active = 1`).get(hashToken(token), now()) || null;
  }

  // ---------- email (for password reset links) ----------
  // The dealership's own email account. The password is kept on the server only.
  const mailer = opts.mailer || createMailer(() => {
    const s = getSettings();
    const names = { fromName: s.email_from_name || s.smtp_from_name || s.dealer_name, replyTo: s.email_reply_to || '' };
    return s.smtp_host ? { host: s.smtp_host, port: s.smtp_port, user: s.smtp_user, pass: s.smtp_pass, from: s.smtp_from || s.smtp_user, ...names } : names;
  });
  // "Your ride is booked" email, for customers who gave an email address (if turned on).
  function emailCustomer(rideId, trackBase) {
    if (!mailer.configured || !emailOn('booked')) return;
    const ride = q(`${RIDE_SELECT} WHERE r.id = ?`).get(rideId);
    if (!ride || !ride.customer_email || !ADDR_RE.test(ride.customer_email)) return;
    const s = getSettings(); const first = ride.customer_name.split(' ')[0];
    const what = ride.type === 'pickup' ? 'shuttle pick up' : `shuttle ride from the ${placeWord()}`;
    if (ride.lang === 'es') {
      const place = placeWord() === 'dealership' ? 'concesionario' : placeWord();
      const que = ride.type === 'pickup' ? 'recogida en el shuttle' : `viaje en el shuttle desde el ${place}`;
      mailer.send({ to: ride.customer_email, subject: `Su ${que} con ${s.dealer_name} está reservado`,
        text: `Hola ${first},\n\nSu ${que} está reservado para ${fmtWhenEs(ride.scheduled_at)}.\n\nSiga a su conductor aquí:\n${trackBase}/t/${ride.track_token}\n\nAgréguelo a su calendario:\n${trackBase}/t/${ride.track_token}/calendar.ics\n\n${contactPhone() ? `¿Preguntas? Llame al ${contactPhone()}.\n\n` : ''}${s.dealer_name}` })
        .catch((e) => console.error(new Date().toLocaleString(), `[email] Booking email for ride ${ride.id} failed: ${e.message}`));
      return;
    }
    mailer.send({ to: ride.customer_email, subject: `Your ${s.dealer_name} ${what} is booked`,
      text: `Hi ${first},\n\nYour ${what} is booked for ${fmtWhen(ride.scheduled_at)}.\n\nFollow your driver here:\n${trackBase}/t/${ride.track_token}\n\nAdd it to your calendar:\n${trackBase}/t/${ride.track_token}/calendar.ics\n\n${contactPhone() ? `Questions? Call ${contactPhone()}.\n\n` : ''}${s.dealer_name}` })
      .then(() => console.log(new Date().toLocaleString(), `[email] Booking email sent for ride ${ride.id}.`))
      .catch((e) => console.error(new Date().toLocaleString(), `[email] Booking email for ride ${ride.id} failed: ${e.message}`));
  }
  const SELF_RESET_MIN = 60; // a link sent straight to the person works for an hour
  // "Forgot password": the reset link goes straight to the person by email (and by text if
  // texting is set up and they have a phone number). If neither can be sent, admins are
  // alerted to send one, as before. Same answer whether or not the email has an account.
  app.post('/api/password-reset/request', (req, res) => {
    const email = str(req.body.email, 200);
    if (!email) return bad(res, 'Enter your email.');
    const ipKey = `reset|${clientIp(req)}`;
    if (throttled(ipKey, 5)) return bad(res, 'Too many requests. Try again in 15 minutes.', 429);
    recordFailure(ipKey);
    const mailOk = mailer.configured && emailOn('reset');
    const auto = mailOk || sms.configured;
    res.json({ ok: true, auto });
    const user = q('SELECT * FROM users WHERE email = ? AND active = 1').get(email);
    if (!user) return;
    const base = baseUrl(req);
    (async () => {
      let sentBy = [];
      const key = `resetsend|${user.id}`;
      if (auto && limits.count(key, 3600000) < 4) { // at most 4 links an hour per person
        limits.hit(key, 3600000);
        const token = randomToken(24);
        q('DELETE FROM password_resets WHERE user_id = ? OR expires_at < ?').run(user.id, now()); // only the newest link works
        q('INSERT INTO password_resets (token_hash, user_id, expires_at, created_by) VALUES (?, ?, ?, NULL)')
          .run(hashToken(token), user.id, new Date(Date.now() + SELF_RESET_MIN * 60000).toISOString());
        const url = `${base}/reset/${token}`;
        const dealer = getSettings().dealer_name || 'Turas Lúbtha';
        const jobs = [];
        if (mailOk) {
          jobs.push(mailer.send({ to: user.email, subject: `Reset your ${dealer} shuttle password`,
            text: `Hi ${user.name.split(' ')[0]},\n\nSomeone (hopefully you) asked to reset your shuttle password. Tap this link to choose a new one:\n\n${url}\n\nIt works once, for the next hour.\n\nDidn't ask? You can ignore this email; your password stays the same.\n\n${dealer} shuttle` })
            .then(() => sentBy.push('email'), (e) => console.error(new Date().toLocaleString(), `[reset] Email to ${user.name} failed: ${e.message}`)));
        }
        const phone = toE164(user.phone || '');
        if (sms.configured && phone) {
          jobs.push(sms.send(phone, `${dealer} shuttle: reset your password here (works once, for 1 hour): ${url} Didn't ask? Ignore this.`)
            .then(() => sentBy.push('text'), (e) => console.error(new Date().toLocaleString(), `[reset] Text to ${user.name} failed: ${e.message}`)));
        }
        await Promise.all(jobs);
        sentBy = [...new Set(sentBy)];
        if (sentBy.length) { console.log(new Date().toLocaleString(), `[reset] Reset link sent to ${user.name} by ${sentBy.join(' and ')}.`); return; }
      }
      // Nothing could be sent: alert admins (once an hour per person, so it can't be used to spam them).
      if (!(user.reset_requested_at && Date.now() - new Date(user.reset_requested_at) < 3600000)) {
        q('UPDATE users SET reset_requested_at = ? WHERE id = ?').run(now(), user.id);
        const admins = q("SELECT id FROM users WHERE role = 'admin' AND active = 1").all().map((a) => a.id);
        quietly(push.notifyUsers(admins, { title: '🔑 Password reset requested', body: `${user.name} (${user.email}) forgot their password. Open Manager → Staff & logins to send a reset link.`, tag: `reset-${user.id}`, url: '/admin#users' }));
        live.soon('drivers', 300); // the staff list shows the request
      }
    })().catch((e) => console.error('Password reset failed:', e.message));
  });

  const personalEmail = (addr) => (q('SELECT name FROM users WHERE lower(email) = lower(?)').get(String(addr).trim()) || {}).name || null;
  // Admin → Phone & email → Email: set up, test, or remove the dealership's email account.
  const emailInfo = () => {
    const c = mailer.config();
    const s = getSettings();
    return { configured: mailer.configured, from_env: !!(c && c.source === 'env'), host: c?.host || '', port: Number(c?.port) || 587, user: c?.user || '', from: c?.from || '', has_password: !!(c && c.pass), texting: sms.configured,
      from_name: s.email_from_name || '', reply_to: s.email_reply_to || '', default_name: s.dealer_name || '',
      send_reset: emailOn('reset'), send_approved: emailOn('approved'), send_booked: emailOn('booked'), send_year: s.year_review === '1', report_to: s.report_email || '' };
  };
  app.get('/api/email', requireRole('admin'), (req, res) => res.json(emailInfo()));
  app.put('/api/email', requireRole('admin'), (req, res) => {
    const b = req.body || {};
    const set = (k, v) => (v ? q('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v) : q('DELETE FROM settings WHERE key = ?').run(k));
    if (b.clear) { for (const k of ['smtp_host', 'smtp_port', 'smtp_user', 'smtp_pass', 'smtp_from']) set(k, ''); return res.json(emailInfo()); }
    // Which emails go out, the name they come from, replies, and the daily report: saved on their own.
    if (b.options) {
      const name = str(b.from_name, 80); const reply = str(b.reply_to, 200);
      if (reply && !ADDR_RE.test(reply)) return bad(res, 'Enter a valid reply-to address, or leave it empty.');
      const who = reply && personalEmail(reply); if (who) return bad(res, `${reply} is ${who}'s sign-in email. Use a shared dealership mailbox for replies.`);
      const report = String(b.report_to || '').split(/[\s,;]+/).filter(Boolean);
      if (report.length > 5) return bad(res, 'Send the daily report to 5 addresses at most.');
      if (report.some((a) => !ADDR_RE.test(a))) return bad(res, 'Check the daily report addresses.');
      set('email_from_name', name || ''); set('email_reply_to', reply || ''); set('report_email', report.join(', '));
      set('email_reset', b.send_reset ? '' : '0'); set('email_approved', b.send_approved ? '' : '0'); set('email_booked', b.send_booked ? '1' : ''); set('year_review', b.send_year === true ? '1' : '');
      return res.json(emailInfo());
    }
    const host = str(b.host, 200); const user = str(b.user, 200); const from = str(b.from, 200) || user;
    const port = Number(b.port) || 587;
    if (!host || !/^[a-z0-9.-]+$/i.test(host)) return bad(res, 'Enter the email server, like smtp.office365.com.');
    if (![25, 465, 587, 2525].includes(port)) return bad(res, 'Use port 587 (most common) or 465.');
    if (user && !ADDR_RE.test(user) && user.length < 2) return bad(res, 'Enter the email account to sign in with.');
    if (!from || !ADDR_RE.test(from)) return bad(res, 'Enter the email address the links come from.');
    // A dealership mailbox (like shuttle@yourdealership.com), never a person's own email.
    for (const addr of [from, user]) { const who = addr && ADDR_RE.test(addr) && personalEmail(addr); if (who) return bad(res, `${addr} is ${who}'s sign-in email. Use a shared dealership mailbox, like shuttle@yourdealership.com, not a person's own email.`); }
    set('smtp_host', host); set('smtp_port', String(port)); set('smtp_user', user || ''); set('smtp_from', from);
    if (b.password) set('smtp_pass', String(b.password).slice(0, 300)); // blank keeps the saved one
    console.log(new Date().toLocaleString(), `[server] ${req.user.name} set up email for reset links (${host}).`);
    res.json(emailInfo());
  });
  app.post('/api/email/test', requireRole('admin'), async (req, res) => {
    if (!mailer.configured) return bad(res, 'Set up the email account first.');
    const to = str(req.body && req.body.to, 200) || req.user.email;
    try {
      await mailer.send({ to, subject: 'Shuttle test email', text: `This is a test from the ${getSettings().dealer_name || ''} shuttle site. Password reset links will be sent like this.` }, { timeoutMs: 15000 });
      res.json({ ok: true, message: `Sent to ${to}. Check that inbox (and spam).` });
    } catch (e) { bad(res, `Couldn't send: ${e.message}`, 502); }
  });

  app.post('/api/users/:id/reset-link', requireRole('admin'), (req, res) => {
    const user = q('SELECT * FROM users WHERE id = ?').get(Number(req.params.id));
    if (!user) return bad(res, 'User not found.', 404);
    if (!user.active) return bad(res, 'Enable this account first.');
    const token = randomToken(24);
    const expires = new Date(Date.now() + RESET_HOURS * 3600000).toISOString();
    q('DELETE FROM password_resets WHERE user_id = ? OR expires_at < ?').run(user.id, now()); // only the newest link works
    q('INSERT INTO password_resets (token_hash, user_id, expires_at, created_by) VALUES (?, ?, ?, ?)').run(hashToken(token), user.id, expires, req.user.id);
    q('UPDATE users SET reset_requested_at = NULL WHERE id = ?').run(user.id);
    res.json({ url: `${baseUrl(req)}/reset/${token}`, expires_at: expires, user: publicUser(q('SELECT * FROM users WHERE id = ?').get(user.id)) });
  });

  app.post('/api/users/:id/dismiss-reset', requireRole('admin'), (req, res) => {
    q('UPDATE users SET reset_requested_at = NULL WHERE id = ?').run(Number(req.params.id));
    res.json({ ok: true });
  });

  app.get('/api/password-reset/:token', (req, res) => {
    const user = validReset(req.params.token);
    if (!user) return bad(res, 'This reset link has expired or was already used. Ask a shuttle manager for a new one.', 404);
    res.json({ name: user.name, email: user.email });
  });

  app.post('/api/password-reset/:token', async (req, res) => {
    const ipKey = `resetuse|${clientIp(req)}`;
    if (throttled(ipKey, 20)) return bad(res, 'Too many attempts. Try again in 15 minutes.', 429);
    const user = validReset(req.params.token);
    if (!user) { recordFailure(ipKey); return bad(res, 'This reset link has expired or was already used. Ask a shuttle manager for a new one.', 404); }
    const err = validatePassword(req.body.password);
    if (err) return bad(res, err);
    const hash = await hashPasswordAsync(String(req.body.password));
    // Check again after the slow hash so two taps can't both use the link.
    if (!q('SELECT 1 FROM password_resets WHERE token_hash = ?').get(user.token_hash)) return bad(res, 'This reset link was already used.', 404);
    q('DELETE FROM password_resets WHERE user_id = ?').run(user.id);
    q('UPDATE users SET password_hash = ?, reset_requested_at = NULL WHERE id = ?').run(hash, user.id);
    q('DELETE FROM sessions WHERE user_id = ?').run(user.id); // sign out every old device
    const token = randomToken(32);
    q('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(token, user.id, new Date(Date.now() + SESSION_DAYS * 86400000).toISOString());
    setSessionCookie(req, res, token, SESSION_DAYS * 86400);
    res.json({ user: publicUser(q('SELECT * FROM users WHERE id = ?').get(user.id)) });
  });

  // ---------- users (admin) ----------
  // Staff list with emails and phone numbers: admins only.
  // The plan's limits (0 = none). Drivers are people with the driver role (managers who drive don't count).
  const DRIVER_ROLE = "((role = 'driver' AND COALESCE(team, '') <> 'porter') OR instr(',' || COALESCE(extra_roles, '') || ',', ',driver,') > 0)"; // porters (backups) don't count
  function driverLimitHit(exceptId = 0) {
    const max = limitOf('max_drivers');
    if (!max) return null;
    const n = q(`SELECT COUNT(*) AS n FROM users WHERE active = 1 AND removed_at IS NULL AND ${DRIVER_ROLE} AND id <> ?`).get(exceptId).n;
    return n >= max ? `Your plan has room for ${max} driver${max === 1 ? '' : 's'}. Add room for more under Settings → Billing.` : null;
  }
  const vansUsed = () => q("SELECT COUNT(*) AS n FROM vehicles WHERE status <> 'retired' AND COALESCE(use, 'shuttle') <> 'loaner'").get().n;
  const driversUsed = () => q(`SELECT COUNT(*) AS n FROM users WHERE active = 1 AND removed_at IS NULL AND ${DRIVER_ROLE}`).get().n;
  // What a hosted business sees about its own plan: name, free trial, and how much of it is in use.
  function planInfo() {
    const pl = plan(); if (!pl) return null;
    const { presetOf } = require('./businesses');
    const name = (presetOf(pl.tier) || { name: 'Custom' }).name;
    const left = pl.trial_ends ? Math.max(0, Math.ceil((Date.parse(pl.trial_ends) - Date.now()) / 86400000)) : null;
    const endedRecently = pl.trial_ended && Date.now() - Date.parse(pl.trial_ended) < 30 * 86400000;
    return {
      tier: pl.tier, name, limits: pl.limits, used: { vans: vansUsed(), drivers: driversUsed(), kiosks: q('SELECT COUNT(*) AS n FROM kiosks WHERE active = 1').get().n },
      kiosks: pl.kiosks || 0, parts: pl.parts || 'off',
      trial_ends: pl.trial_ends || null, trial_days_left: left,
      trial_ended: endedRecently ? pl.trial_ended : null, trial_was: endedRecently ? (presetOf(pl.trial_was) || { name: 'your plan' }).name : null,
    };
  }
  function vanLimitHit(adding = 1) {
    const max = limitOf('max_vans');
    if (!max) return null;
    const n = q("SELECT COUNT(*) AS n FROM vehicles WHERE status <> 'retired' AND COALESCE(use, 'shuttle') <> 'loaner'").get().n;
    return n + adding > max ? `Your plan has room for ${max} van${max === 1 ? '' : 's'}. Add room for more under Settings → Billing.` : null;
  }

  app.get('/api/users', requireRole('admin'), (req, res) => {
    const rows = q('SELECT * FROM users WHERE removed_at IS NULL AND COALESCE(support, 0) = 0 ORDER BY role, name').all();
    res.json({ users: rows.map(publicUser) });
  });

  // ---------- asking for an account (sign-in page) ----------
  // New staff fill in their details and pick a password; the account stays off until an
  // admin approves it (and picks the role). Nobody can ask to be an admin. Same answer
  // whether or not the email already has an account.
  app.post('/api/signup', async (req, res) => {
    if (getSettings().staff_signup === '0') return bad(res, 'Ask a shuttle manager to make your account.', 403);
    const b = req.body || {};
    const name = fullName(b); const email = str(b.email, 200); const role = b.role;
    if (!name || name.length < 3) return bad(res, 'Enter your first and last name.');
    if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return bad(res, 'Enter a valid email.');
    if (!['advisor', 'driver', 'bdc'].includes(role)) return bad(res, 'Pick Advisor, BDC or Driver.');
    const err = validatePassword(b.password);
    if (err) return bad(res, err);
    const key = `signup|${clientIp(req)}`;
    if (limits.count(key, 3600000) >= 5) return bad(res, 'Too many requests from here. Try again later, or ask a shuttle manager.', 429);
    limits.hit(key, 3600000);
    const hash = await hashPasswordAsync(b.password);
    const done = { ok: true, message: 'Thanks! A shuttle manager will look at your request. Once they approve it, sign in with this email and password.' };
    if (q('SELECT id FROM users WHERE email = ?').get(email)) return res.json(done);
    let id;
    try {
      const r = asRole(role);
      id = Number(q('INSERT INTO users (name, email, phone, role, team, password_hash, active, signup_at, signup_note) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)')
        .run(name, email, str(b.phone, 40), r.role, r.team, hash, now(), str(b.note, 300)).lastInsertRowid);
    } catch { return res.json(done); } // the same email at the same moment
    const admins = q("SELECT id FROM users WHERE role = 'admin' AND active = 1").all().map((a) => a.id);
    quietly(push.notifyUsers(admins, { title: '🙋 New account request', body: `${name} (${email}) wants to be a ${role}. Open Manager → Staff & logins to approve.`, tag: `signup-${id}`, url: '/admin#users' }));
    console.log(new Date().toLocaleString(), `[staff] ${name} asked for a ${role} account.`);
    live.soon('drivers', 300);
    res.json(done);
  });
  app.post('/api/users/:id/approve', requireRole('admin'), (req, res) => {
    const u = q('SELECT * FROM users WHERE id = ? AND signup_at IS NOT NULL').get(Number(req.params.id));
    if (!u) return bad(res, 'Request not found.', 404);
    const rr = rolesFrom(req.body || {}) || rolesFrom({ role: mainOf(u) });
    if (rr.error) return bad(res, rr.error);
    const role = rr.list.join(' + ');
    q('UPDATE users SET active = 1, role = ?, team = ?, extra_roles = ?, start_page = ?, signup_at = NULL, signup_note = NULL WHERE id = ?').run(rr.role, rr.team, rr.extra_roles, rr.start_page, u.id);
    console.log(new Date().toLocaleString(), `[staff] ${req.user.name} approved ${u.name} as ${role}.`);
    const mailOk = mailer.configured && emailOn('approved');
    if (mailOk) {
      const dealer = getSettings().dealer_name || 'Turas Lúbtha';
      mailer.send({ to: u.email, subject: `Your ${dealer} shuttle account is ready`,
        text: `Hi ${u.name.split(' ')[0]},\n\nYour shuttle account has been approved. Sign in here with your email and the password you chose:\n\n${baseUrl(req)}/login\n\n${dealer} shuttle` })
        .catch((e) => console.error(new Date().toLocaleString(), `[staff] Approval email to ${u.name} failed: ${e.message}`));
    }
    res.json({ user: publicUser(q('SELECT * FROM users WHERE id = ?').get(u.id)), emailed: mailOk });
  });
  app.post('/api/users/:id/decline', requireRole('admin'), (req, res) => {
    const u = q('SELECT * FROM users WHERE id = ? AND signup_at IS NOT NULL AND active = 0').get(Number(req.params.id));
    if (!u) return bad(res, 'Request not found.', 404);
    q('DELETE FROM users WHERE id = ?').run(u.id);
    console.log(new Date().toLocaleString(), `[staff] ${req.user.name} declined ${u.name}'s account request.`);
    res.json({ ok: true });
  });

  app.post('/api/users', requireRole('admin'), async (req, res) => {
    const name = fullName(req.body);
    const email = str(req.body.email, 200);
    const rr = rolesFrom(req.body);
    if (!name) return bad(res, 'Enter their first and last name.');
    if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return bad(res, 'Enter a valid email.');
    if (!rr || rr.error) return bad(res, 'Pick a role.');
    const err = validatePassword(req.body.password);
    if (err) return bad(res, err);
    if (q('SELECT id FROM users WHERE email = ?').get(email)) return bad(res, 'That email already has an account.');
    if (rr.list.includes('driver')) { const full = driverLimitHit(); if (full) return needsMore(res, full, 'drivers'); }
    const r = q('INSERT INTO users (name, email, phone, role, team, extra_roles, start_page, password_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(name, email, str(req.body.phone, 40), rr.role, rr.team, rr.extra_roles, rr.start_page, await hashPasswordAsync(req.body.password));
    res.status(201).json({ user: publicUser(q('SELECT * FROM users WHERE id = ?').get(r.lastInsertRowid)) });
  });

  app.patch('/api/users/:id', requireRole('admin'), async (req, res) => {
    const user = q('SELECT * FROM users WHERE id = ?').get(Number(req.params.id));
    if (!user) return bad(res, 'User not found.', 404);
    const before = { ...user };
    const origEmail = String(user.email || '').toLowerCase();
    const b = req.body;
    // A new password is checked first: a short one used to fail only after the other changes were saved.
    if (b.password) { const err = validatePassword(b.password); if (err) return bad(res, err); }
    if (b.email != null) {
      const email = str(b.email, 200);
      if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return bad(res, 'Enter a valid email.');
      const clash = q('SELECT id FROM users WHERE email = ? AND id <> ?').get(email, user.id);
      if (clash) return bad(res, 'That email already has an account.');
      user.email = email;
    }
    if (b.first_name !== undefined || b.last_name !== undefined) { const n = fullName(b); if (!n) return bad(res, 'Enter their first and last name.'); user.name = n; }
    else if (b.name != null) user.name = str(b.name, 100) || user.name;
    if (b.phone !== undefined) user.phone = str(b.phone, 40);
    if (user.support && !req.user.support) return bad(res, 'That’s the Turas Lúbtha support login; it can’t be changed here.', 403);
    if (user.id !== req.user.id && user.super_admin && user.role === 'admin' && !isSuper(req.user)) return bad(res, 'Only a super admin can change a super admin.', 403);
    if (user.id !== req.user.id && user.owner && !isOwner(req.user)) return bad(res, 'Only the owner can change the owner.', 403);
    const rr = rolesFrom(b);
    if (rr) {
      if (rr.error) return bad(res, rr.error);
      if (user.id === req.user.id && rr.role !== 'admin') return bad(res, "You can't remove your own manager access.");
      if (rr.role !== 'admin' && user.super_admin && !isSuper(req.user)) return bad(res, 'Only a super admin can change a super admin.', 403);
      user.role = rr.role; user.team = rr.team; user.extra_roles = rr.extra_roles; user.start_page = rr.start_page;
      if (user.role !== 'admin') { user.super_admin = 0; user.owner = 0; }
    } else if (b.start_page !== undefined) { // only the page they open to
      user.start_page = b.start_page && rolesOf(user).includes(b.start_page) ? b.start_page : null;
    }
    if (b.super_admin != null) {
      if (!isSuper(req.user)) return bad(res, 'Only a super admin can give or remove super admin.', 403);
      if (user.id === req.user.id && !b.super_admin) return bad(res, "You can't remove your own super admin access.");
      if (b.super_admin && user.role !== 'admin') return bad(res, 'Only managers can be super admins.');
      user.super_admin = b.super_admin ? 1 : 0;
      if (!user.super_admin) user.owner = 0;
    }
    if (b.owner != null) {
      if (!isOwner(req.user)) return bad(res, 'Only the owner can give or remove owner access.', 403);
      if (user.id === req.user.id && !b.owner) return bad(res, "You can't remove your own owner access.");
      if (b.owner && user.role !== 'admin') return bad(res, 'Only managers can be owners.');
      user.owner = b.owner ? 1 : 0;
      if (user.owner) user.super_admin = 1;
    }
    const emailChanged = b.email != null && String(b.email).trim().toLowerCase() !== origEmail;
    if ((b.active != null || b.password || emailChanged) && user.super_admin && user.id !== req.user.id && !isSuper(req.user)) {
      return bad(res, "Only a super admin can change another super admin's sign-in.", 403);
    }
    if (b.active != null) {
      if (user.id === req.user.id && !b.active) return bad(res, "You can't deactivate yourself.");
      user.active = b.active ? 1 : 0;
    }
    const drives = (u) => !!u.active && ((u.role === 'driver' && u.team !== 'porter') || String(u.extra_roles || '').split(',').includes('driver'));
    if (drives(user) && !drives(before)) { const full = driverLimitHit(user.id); if (full) return needsMore(res, full, 'drivers'); }
    q('UPDATE users SET name=?, email=?, phone=?, role=?, team=?, extra_roles=?, start_page=?, active=?, super_admin=?, owner=? WHERE id=?')
      .run(user.name, user.email, user.phone, user.role, user.team || null, user.extra_roles || null, user.start_page || null, user.active, user.super_admin ? 1 : 0, !hosted && user.owner ? 1 : 0, user.id);
    if (user.active) q('UPDATE users SET signup_at = NULL, signup_note = NULL WHERE id = ?').run(user.id); // turned on = approved
    if (b.password) {
      const err = validatePassword(b.password);
      if (err) return bad(res, err);
      q('UPDATE users SET password_hash = ?, reset_requested_at = NULL WHERE id = ?').run(await hashPasswordAsync(b.password), user.id);
      q('DELETE FROM sessions WHERE user_id = ?').run(user.id);
      q('DELETE FROM password_resets WHERE user_id = ?').run(user.id);
    }
    if (!user.active) q('DELETE FROM sessions WHERE user_id = ?').run(user.id);
    if (b.tips_allowed != null) q('UPDATE users SET tips_off = ? WHERE id = ?').run(b.tips_allowed ? 0 : 1, user.id); // tips for this driver (Driver tips must be on too)
    res.json({ user: publicUser(q('SELECT * FROM users WHERE id = ?').get(user.id)) });
  });

  // ---------- driver photos ----------
  // A small JPEG the phone makes from the camera or a picture (the page shrinks it first).
  // Customers see it on their tracking page; staff see it in the staff list.
  function sendPhoto(res, photo) {
    const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(photo || '');
    if (!m) return bad(res, 'No photo.', 404);
    res.type('image/jpeg').set('Cache-Control', 'private, max-age=86400').send(Buffer.from(m[1], 'base64'));
  }
  function savePhoto(userId, image, res) {
    if (image === null) { q('UPDATE users SET photo = NULL, photo_v = NULL WHERE id = ?').run(userId); return true; }
    const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(image || ''));
    if (!m) { bad(res, 'Pick a photo.'); return false; }
    const bytes = Buffer.from(m[1], 'base64');
    if (bytes.length > 150 * 1024) { bad(res, 'That photo is too big. Try another one.'); return false; }
    if (!(bytes[0] === 0xff && bytes[1] === 0xd8)) { bad(res, 'Pick a photo.'); return false; }
    q('UPDATE users SET photo = ?, photo_v = COALESCE(photo_v, 0) + 1 WHERE id = ?').run(`data:image/jpeg;base64,${bytes.toString('base64')}`, userId);
    return true;
  }
  app.get('/api/users/:id/photo', requireRole(), (req, res) => sendPhoto(res, (q('SELECT photo FROM users WHERE id = ?').get(Number(req.params.id)) || {}).photo));
  app.post('/api/me/photo', requireRole('driver'), (req, res) => {
    if (!savePhoto(req.user.id, req.body && req.body.image, res)) return;
    res.json({ user: publicUser(q('SELECT * FROM users WHERE id = ?').get(req.user.id)) });
  });
  // The driver's own tip links: add one (or change the one on that service), or take one off.
  const saveTips = (id, list) => q('UPDATE users SET tips = ? WHERE id = ?').run(list.length ? JSON.stringify(list.map(({ service, handle }) => ({ service, handle }))) : null, id);
  const meNow = (id) => publicUser(q('SELECT * FROM users WHERE id = ?').get(id));
  app.post('/api/me/tips', requireRole('driver'), (req, res) => {
    const b = req.body || {}; const service = String(b.service || '');
    if (q('SELECT tips_off FROM users WHERE id = ?').get(req.user.id).tips_off) return bad(res, 'A manager has turned off tips for you.', 403);
    if (!Object.hasOwn(TIP_SERVICES, service)) return bad(res, 'Pick where customers can tip you.');
    const h = tipHandle(service, b.handle);
    if (!h) return bad(res, TIP_SERVICES[service].ask);
    const list = tipList(q('SELECT tips FROM users WHERE id = ?').get(req.user.id)).filter((x) => x.service !== service);
    if (list.length >= MAX_TIPS) return bad(res, `You can add up to ${MAX_TIPS}. Remove one first.`);
    saveTips(req.user.id, [...list, { service, handle: h }]);
    res.json({ user: meNow(req.user.id) });
  });
  app.delete('/api/me/tips/:service', requireRole('driver'), (req, res) => {
    saveTips(req.user.id, tipList(q('SELECT tips FROM users WHERE id = ?').get(req.user.id)).filter((x) => x.service !== req.params.service));
    res.json({ user: meNow(req.user.id) });
  });
  app.delete('/api/me/photo', requireRole(), (req, res) => { savePhoto(req.user.id, null); res.json({ user: publicUser(q('SELECT * FROM users WHERE id = ?').get(req.user.id)) }); });
  app.post('/api/users/:id/photo', requireRole('admin'), (req, res) => {
    const u = q('SELECT id FROM users WHERE id = ?').get(Number(req.params.id));
    if (!u) return bad(res, 'User not found.', 404);
    if (!savePhoto(u.id, req.body && req.body.image === null ? null : req.body && req.body.image, res)) return;
    res.json({ user: publicUser(q('SELECT * FROM users WHERE id = ?').get(u.id)) });
  });

  // ---------- "I'm here" ----------
  // The driver taps it at the pick-up spot (the customer's address, or the dealership for a
  // drop off). The customer gets a text (if texting is on) and their tracking page shows
  // "Your shuttle is here" with a wait timer. Tapping it again undoes it.
  app.post('/api/rides/:id/arrived', requireRole('driver'), atomic((req, res) => {
    const ride = q('SELECT * FROM rides WHERE id = ?').get(Number(req.params.id));
    if (!ride) return bad(res, 'Ride not found.', 404);
    if (ride.driver_id !== req.user.id && req.user.role !== 'admin') return bad(res, 'Take this ride first.', 403);
    if (!['assigned', 'en_route'].includes(ride.status)) return bad(res, 'This ride isn’t waiting for a pick up.', 409);
    if (req.body && req.body.undo) {
      q('UPDATE rides SET arrived_at = NULL, customer_reply = NULL, customer_reply_at = NULL, updated_at = ? WHERE id = ?').run(now(), ride.id);
    } else {
      if (ride.arrived_at) return res.json({ ride: q(`${RIDE_SELECT} WHERE r.id = ?`).get(ride.id) });
      q(`UPDATE rides SET arrived_at = ?, customer_reply = NULL, customer_reply_at = NULL, status = 'en_route',
         en_route_at = COALESCE(en_route_at, ?), updated_at = ? WHERE id = ?`).run(now(), now(), now(), ride.id);
      notifyCustomer(ride.id, 'arrived', baseUrl(req));
    }
    res.json({ ride: q(`${RIDE_SELECT} WHERE r.id = ?`).get(ride.id) });
  }));

  // ---------- how long is the wait right now? ----------
  // A rough "a shuttle can get to you in about N minutes", for the request page and the
  // advisor and BDC desks. Each van on shift is free when its planned route ends (or after
  // ~20 min per open ride without one); rides already waiting take the first free vans;
  // then it's the drive from the dealership (or the free van) to the customer.
  const AVG_RIDE_MS = 20 * 60000;
  const driveMin = (a, b) => (a && b ? Math.max(3, Math.round(((distanceKm(a, b) * KM_TO_MI * 1.35) / 28) * 60)) : 10);
  function estimateWait(point) {
    const vans = q(`SELECT u.* FROM users u WHERE ${IS_DRIVER()} AND u.active = 1 AND u.on_duty = 1`).all();
    if (!vans.length) return { on_duty: 0, out: 0, wait_min: null, level: 'closed' };
    const t0 = Date.now(); const dealer = dealerOrigin();
    const free = vans.map((d) => {
      const open = q("SELECT COUNT(*) AS n FROM rides WHERE driver_id = ? AND status IN ('assigned','en_route','onboard')").get(d.id).n;
      const rt = open ? liveRoute(d) : null;
      let t = rt && rt.finish_at ? Math.max(t0, new Date(rt.finish_at).getTime()) : t0 + open * AVG_RIDE_MS;
      if (d.break_kind) t = Math.max(t, d.break_back ? Date.parse(d.break_back) : t0 + 15 * 60000);
      // A free van counts from where it is, unless that's over an hour from the base: then it's
      // almost always a phone signed in somewhere else (testing, a wrong location), not a real van.
      const spot = open ? null : freshSpot(d);
      const from = open ? dealer : (spot && driveMin(spot, dealer) <= 60 ? spot : dealer);
      return { t, from, busy: open > 0 };
    });
    const waiting = q("SELECT COUNT(*) AS n FROM rides WHERE driver_id IS NULL AND status = 'requested' AND scheduled_at <= ?")
      .get(new Date(t0 + 30 * 60000).toISOString()).n;
    for (let i = 0; i < waiting; i++) { const f = free.reduce((a, b) => (b.t < a.t ? b : a)); f.t = Math.max(f.t, t0) + AVG_RIDE_MS; f.from = dealer; f.busy = true; }
    const target = point || dealer;
    const best = Math.min(...free.map((f) => (f.t - t0) / 60000 + driveMin(f.from, target)));
    const wait = Math.max(5, Math.ceil(best / 5) * 5);
    // Each business sets what counts as busy (Settings → Rides & customers); a city shuttle and a
    // rural dealership have very different normal waits.
    const { busyAt, veryBusyAt, fullAt } = busyLevels();
    return { on_duty: vans.length, out: free.filter((f) => f.busy).length, wait_min: wait,
      level: wait < busyAt ? 'quiet' : wait < veryBusyAt ? 'busy' : 'very_busy', full: wait >= fullAt,
      pct: Math.min(100, Math.round((wait / fullAt) * 100)), levels: { busy: busyAt, very_busy: veryBusyAt, full: fullAt } };
  }
  function busyLevels() {
    const s = getSettings(); const n = (k, d) => { const v = Number(s[k]); return Number.isFinite(v) && v > 0 ? v : d; };
    const busyAt = n('busy_at_min', 20); const veryBusyAt = Math.max(busyAt, n('very_busy_at_min', 45)); const fullAt = Math.max(veryBusyAt, n('busy_full_min', 60));
    return { busyAt, veryBusyAt, fullAt };
  }
  app.get('/api/wait', (req, res) => {
    const lat = Number(req.query.lat); const lng = Number(req.query.lng);
    const point = req.query.type !== 'dropoff' && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
      ? { lat: Math.round(lat * 100) / 100, lng: Math.round(lng * 100) / 100 } : null;
    res.type('json').set('Cache-Control', 'no-store')
      .send(briefly(`wait|${ridesVersion}|${point ? `${point.lat},${point.lng}` : '-'}`, 15000, () => JSON.stringify(estimateWait(point))));
  });

  // ---------- vehicles ----------
  const VEHICLE_FIELDS = ['name', 'make_model', 'year', 'color', 'plate', 'vin', 'seats', 'mileage', 'status', 'notes', 'fuel', 'use', 'accessible'];
  function cleanVehicle(b, existing = {}) {
    const v = { ...existing };
    for (const f of VEHICLE_FIELDS) {
      if (b[f] === undefined) continue;
      v[f] = ['year', 'seats', 'mileage'].includes(f) ? num(b[f]) : str(b[f], 300);
    }
    if (!v.name) return { error: 'Vehicle name is required (e.g. "Shuttle 1").' };
    if (!['available', 'maintenance', 'retired'].includes(v.status || 'available')) return { error: 'Bad status.' };
    if (v.fuel && !FUELS.includes(v.fuel)) return { error: 'Pick gas, hybrid, plug-in hybrid or electric.' };
    if (!v.fuel) v.fuel = null;
    v.use = v.use === 'loaner' ? 'loaner' : 'shuttle';
    v.status = v.status || 'available';
    v.seats = v.seats || 7;
    if (b.accessible !== undefined) v.accessible = b.accessible === true || b.accessible === 1 || b.accessible === '1' || b.accessible === 'on' ? 1 : 0;
    v.accessible = v.accessible ? 1 : 0;
    return { v };
  }

  app.get('/api/vehicles', requireRole(), (req, res) => {
    const rows = q(`SELECT v.*, u.name AS driver_name, u.id AS driver_id FROM vehicles v
                    LEFT JOIN users u ON u.vehicle_id = v.id AND u.on_duty = 1
                    ORDER BY v.status = 'retired', v.name`).all();
    // Miles now: the odometer as typed in plus GPS miles from shifts since (the same count as Service & checks).
    res.json({ vehicles: rows.map((v) => ({ ...v, miles_now: v.use === 'loaner' ? v.mileage : managerKit.milesNow(v) })) });
  });

  // Delete every loaner at once (the cars imported from the dealer's list that the shuttle doesn't use).
  app.post('/api/vehicles/delete-loaners', requireRole('admin'), (req, res) => {
    const n = q("DELETE FROM vehicles WHERE use = 'loaner'").run().changes;
    console.log(new Date().toLocaleString(), `[vehicles] ${req.user.name} deleted all ${n} fleet vehicle${n === 1 ? '' : 's'} (not shuttles).`);
    res.json({ deleted: n });
  });

  app.post('/api/vehicles', requireRole('admin'), (req, res) => {
    const { v, error } = cleanVehicle(req.body);
    if (error) return bad(res, error);
    if (v.use !== 'loaner' && v.status !== 'retired') { const full = vanLimitHit(1); if (full) return needsMore(res, full, 'vans'); }
    const r = q(`INSERT INTO vehicles (${VEHICLE_FIELDS.join(',')}) VALUES (${VEHICLE_FIELDS.map(() => '?').join(',')})`)
      .run(...VEHICLE_FIELDS.map((f) => v[f] ?? null));
    q('UPDATE vehicles SET mileage_at = ? WHERE id = ?').run(now(), r.lastInsertRowid);
    res.status(201).json({ vehicle: q('SELECT * FROM vehicles WHERE id = ?').get(r.lastInsertRowid) });
  });

  app.patch('/api/vehicles/:id', requireRole('admin'), (req, res) => {
    const existing = q('SELECT * FROM vehicles WHERE id = ?').get(Number(req.params.id));
    if (!existing) return bad(res, 'Vehicle not found.', 404);
    const { v, error } = cleanVehicle(req.body, existing);
    if (error) return bad(res, error);
    q(`UPDATE vehicles SET ${VEHICLE_FIELDS.map((f) => `${f}=?`).join(',')} WHERE id = ?`)
      .run(...VEHICLE_FIELDS.map((f) => v[f] ?? null), existing.id);
    if ((v.mileage ?? null) !== (existing.mileage ?? null)) q('UPDATE vehicles SET mileage_at = ? WHERE id = ?').run(now(), existing.id); // GPS miles count from here
    // A manager changing the status by hand takes over from "in the shop" dates.
    if (v.status !== existing.status && (existing.out_from || existing.out_auto)) q('UPDATE vehicles SET out_from = NULL, out_until = NULL, out_note = NULL, out_auto = 0 WHERE id = ?').run(existing.id);
    res.json({ vehicle: q('SELECT * FROM vehicles WHERE id = ?').get(existing.id) });
  });

  // Import the dealership's vehicle list (.xlsx or .csv). Matched by VIN: new vehicles are
  // added as loaners, except service-department ones (status "Service"), which are added as
  // shuttles; flip any of them with one tap. Existing ones get their plate,
  // mileage and status updated. Fuel, seats and Shuttle/Loaner you've set are kept.
  // Vehicles missing from the list are left as they are. New loaners are only added when asked
  // (loaners: true): most shuttles only want their own vans.
  app.post('/api/vehicles/import', requireRole('admin'), express.json({ limit: '15mb' }), (req, res) => {
    const m = /^data:[^;,]*(;base64)?,(.*)$/s.exec(String(req.body.data || ''));
    if (!m) return bad(res, 'Choose the vehicle list file (.xlsx or .csv).');
    let parsed;
    try { parsed = parseFleet(readSheet(Buffer.from(m[2], m[1] ? 'base64' : 'utf8'), String(req.body.filename || ''))); }
    catch (e) { return bad(res, e.message); }
    if (!parsed.vehicles.length) return bad(res, 'No vehicles with a VIN were found in that file.');
    const plan = parsed.vehicles.map((v) => {
      const old = q('SELECT * FROM vehicles WHERE UPPER(vin) = ?').get(v.vin);
      if (!old) return { action: v.use === 'loaner' && !req.body.loaners ? 'skip' : 'add', v };
      const changes = {};
      for (const k of ['plate', 'year', 'make_model', 'mileage', 'status', 'fleet_id', 'fleet_status']) if (v[k] != null && v[k] !== old[k]) changes[k] = v[k];
      if (!old.fuel && v.fuel) changes.fuel = v.fuel;
      return { action: Object.keys(changes).length ? 'update' : 'same', v, old, changes };
    });
    const summary = { found: plan.length, add: plan.filter((p) => p.action === 'add').length, update: plan.filter((p) => p.action === 'update').length,
      same: plan.filter((p) => p.action === 'same').length, skipped: parsed.skipped, loaners_left_out: plan.filter((p) => p.action === 'skip').length };
    const rows = plan.map((p) => ({ action: p.action, name: p.old ? p.old.name : p.v.name, make_model: p.v.make_model, year: p.v.year, plate: p.v.plate,
      fuel: p.old?.fuel || p.v.fuel, status: p.v.status, fleet_status: p.v.fleet_status, use: p.old ? p.old.use : p.v.use, changes: Object.keys(p.changes || {}) }));
    if (req.body.preview) return res.json({ summary, rows });
    { const full = vanLimitHit(plan.filter((p) => p.action === 'add' && p.v.use !== 'loaner' && p.v.status !== 'retired').length); if (full) return needsMore(res, full, 'vans'); }
    const add = q(`INSERT INTO vehicles (name, make_model, year, plate, vin, seats, mileage, status, fuel, use, fleet_id, fleet_status, color)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const p of plan) {
        if (p.action === 'add') add.run(p.v.name, p.v.make_model, p.v.year, p.v.plate, p.v.vin, p.v.seats, p.v.mileage, p.v.status, p.v.fuel, p.v.use, p.v.fleet_id, p.v.fleet_status, p.v.color);
        else if (p.action === 'update') {
          const keys = Object.keys(p.changes);
          q(`UPDATE vehicles SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => p.changes[k]), p.old.id);
          if ('mileage' in p.changes) q('UPDATE vehicles SET mileage_at = ? WHERE id = ?').run(now(), p.old.id);
        }
      }
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); return bad(res, `Import failed, nothing was changed: ${e.message}`, 500); }
    console.log(new Date().toLocaleString(), `[vehicles] ${req.user.name} imported the vehicle list: ${summary.add} added, ${summary.update} updated.`);
    res.json({ summary, rows });
  });

  app.delete('/api/vehicles/:id', requireRole('admin'), (req, res) => {
    q('DELETE FROM vehicles WHERE id = ?').run(Number(req.params.id));
    res.json({ ok: true });
  });

  // ---------- drivers: shift + location ----------
  app.post('/api/driver/shift', requireRole('driver'), atomic((req, res) => {
    const onDuty = !!req.body.on_duty;
    let vehicleId = num(req.body.vehicle_id);
    if (onDuty) {
      if (!vehicleId) return bad(res, 'Pick the vehicle you are driving.');
      const v = q('SELECT * FROM vehicles WHERE id = ?').get(vehicleId);
      if (!v || v.status !== 'available') return bad(res, 'That vehicle is not available.');
      if (v.use === 'loaner') return bad(res, "That's a fleet vehicle, not a shuttle. A manager can mark it as a shuttle under Vehicles.");
      const taken = q('SELECT name FROM users WHERE vehicle_id = ? AND on_duty = 1 AND id <> ?').get(vehicleId, req.user.id);
      if (taken) return bad(res, `${taken.name} is already driving that vehicle.`);
    } else vehicleId = null;
    const was = q('SELECT on_duty, vehicle_id FROM users WHERE id = ?').get(req.user.id);
    q('UPDATE users SET on_duty = ?, vehicle_id = ? WHERE id = ?').run(onDuty ? 1 : 0, vehicleId, req.user.id);
    if (onDuty && (!was.on_duty || was.vehicle_id !== vehicleId)) openShift(req.user.id, vehicleId);
    if (!onDuty) closeShifts('driver_id = ?', [req.user.id], 'driver');
    // Ending the shift with rides still on them: hand_back marks on-board rides done (the customer got there;
    // the tap was missed) and puts the rest back in line for another driver, so nothing is left open overnight.
    let handed = null;
    if (!onDuty && req.body.hand_back === true) {
      const mine = q("SELECT id, status FROM rides WHERE driver_id = ? AND status IN ('assigned','en_route','onboard')").all(req.user.id);
      const at = now(); handed = { done: 0, back: 0 };
      for (const r of mine) {
        if (r.status === 'onboard') { q("UPDATE rides SET status = 'completed', completed_at = ?, updated_at = ? WHERE id = ?").run(at, at, r.id); handed.done++; }
        else { q("UPDATE rides SET status = 'requested', driver_id = NULL, vehicle_id = NULL, arrived_at = NULL, customer_reply = NULL, customer_reply_at = NULL, updated_at = ? WHERE id = ?").run(at, r.id); handed.back++; }
        stampPlace(r.id);
      }
      if (mine.length) live.soon('rides', 300);
    }
    if (!onDuty) {
      q('UPDATE users SET route_json = NULL WHERE id = ?').run(req.user.id);
      q("UPDATE ride_offers SET status = 'expired', responded_at = ? WHERE driver_id = ? AND status = 'pending'").run(now(), req.user.id);
    }
    scheduleOfferSweep();
    res.json({ user: publicUser(q('SELECT * FROM users WHERE id = ?').get(req.user.id)), ...(handed ? { handed } : {}) });
  }));

  // End-of-shift summary for the driver app: the shift (current, or the last one), what got done,
  // and anything still open to hand back.
  app.get('/api/driver/shift-summary', requireRole('driver'), (req, res) => {
    const me = req.user.id;
    const sh = q('SELECT * FROM shifts WHERE driver_id = ? ORDER BY started_at DESC LIMIT 1').get(me);
    const from = sh ? sh.started_at : new Date(Date.now() - 12 * 3600000).toISOString();
    const to = (sh && sh.ended_at) || now();
    const done = q("SELECT type, passengers FROM rides WHERE driver_id = ? AND status = 'completed' AND completed_at >= ? AND completed_at <= ?").all(me, from, to);
    const noShows = q("SELECT COUNT(*) AS n FROM rides WHERE driver_id = ? AND status = 'cancelled' AND cancelled_at >= ? AND cancelled_at <= ? AND lower(COALESCE(cancel_reason, '')) LIKE '%no-show%'").get(me, from, to).n;
    const open = q("SELECT id, customer_name, type, status FROM rides WHERE driver_id = ? AND status IN ('assigned','en_route','onboard') ORDER BY scheduled_at").all(me);
    let parts = null;
    if (featureOn('parts')) {
      const del = q("SELECT shop_id, delivered_at, cores_back FROM parts_tickets WHERE driver_id = ? AND status = 'delivered' AND delivered_at >= ? AND delivered_at <= ?").all(me, from, to);
      parts = { stops: new Set(del.map((t) => `${t.shop_id}|${t.delivered_at}`)).size, tickets: del.length, cores_back: del.reduce((n, t) => n + (t.cores_back || 0), 0),
        out: q("SELECT COUNT(DISTINCT shop_id) AS n FROM parts_tickets WHERE driver_id = ? AND status = 'out'").get(me).n };
    }
    res.json({
      shift: sh ? { started_at: sh.started_at, ended_at: sh.ended_at, vehicle: sh.vehicle_name, miles: Math.round((sh.miles || 0) * 10) / 10, moving_min: Math.round((sh.moving_s || 0) / 60),
        minutes: Math.round((Date.parse(to) - Date.parse(sh.started_at)) / 60000) } : null,
      rides: { done: done.length, pickups: done.filter((r) => r.type === 'pickup').length, dropoffs: done.filter((r) => r.type === 'dropoff').length,
        people: done.reduce((n, r) => n + (r.passengers || 1), 0), no_shows: noShows },
      // Kind words from customers during the shift (4 or 5 stars), so the summary ends on a good note.
      thanks: featureOn('ratings') && getSettings().thanks_to_drivers === '1'
        ? q("SELECT COUNT(*) AS n FROM ride_ratings WHERE driver_id = ? AND stars >= 4 AND hidden = 0 AND trim(COALESCE(comment, '')) <> '' AND created_at >= ? AND created_at <= ?").get(me, from, to).n : null,
      open: open.map((r) => ({ id: r.id, customer_name: r.customer_name, type: r.type, status: r.status })),
      parts,
    });
  });

  // ---------- shifts (for reports) ----------
  function openShift(userId, vehicleId) {
    closeShifts('driver_id = ?', [userId], 'driver');
    const v = vehicleId ? q('SELECT name FROM vehicles WHERE id = ?').get(vehicleId) : null;
    q('INSERT INTO shifts (driver_id, vehicle_id, vehicle_name, started_at) VALUES (?, ?, ?, ?)').run(userId, vehicleId || null, v ? v.name : null, now());
  }
  function closeShifts(where, args, by) {
    // A break ends with the shift.
    const ids = q(`SELECT driver_id FROM shifts WHERE ended_at IS NULL AND ${where}`).all(...args).map((r) => r.driver_id);
    for (const id of ids) endBreak(id);
    return q(`UPDATE shifts SET ended_at = ?, ended_by = ? WHERE ended_at IS NULL AND ${where}`).run(now(), by, ...args).changes;
  }

  function endBreak(userId) {
    q('UPDATE breaks SET ended_at = ? WHERE driver_id = ? AND ended_at IS NULL').run(now(), userId);
    return q('UPDATE users SET break_kind = NULL, break_at = NULL, break_back = NULL WHERE id = ? AND break_kind IS NOT NULL').run(userId).changes;
  }
  // On break / lunch: no ride offers until they're back. minutes is how long they expect (optional).
  app.post('/api/driver/break', requireRole('driver'), (req, res) => {
    const me = q('SELECT * FROM users WHERE id = ?').get(req.user.id);
    if (!me.on_duty) return bad(res, 'Start your shift first.');
    const kind = req.body.kind === 'lunch' ? 'lunch' : 'break';
    const min = Math.round(num(req.body.minutes) || 0);
    if (min && (min < 1 || min > 240)) return bad(res, 'Pick between 1 and 240 minutes.');
    endBreak(me.id);
    const at = now(); const back = min ? new Date(Date.now() + min * 60000).toISOString() : null;
    q('INSERT INTO breaks (driver_id, kind, started_at, back_at) VALUES (?, ?, ?, ?)').run(me.id, kind, at, back);
    q('UPDATE users SET break_kind = ?, break_at = ?, break_back = ? WHERE id = ?').run(kind, at, back, me.id);
    q("UPDATE ride_offers SET status = 'expired', responded_at = ? WHERE driver_id = ? AND status = 'pending'").run(now(), me.id);
    ridesChanged(); live.soon('drivers', 300); scheduleOfferSweep();
    res.json({ user: publicUser(q('SELECT * FROM users WHERE id = ?').get(me.id)) });
  });
  app.post('/api/driver/break/end', requireRole('driver'), (req, res) => {
    endBreak(req.user.id);
    ridesChanged(); live.soon('drivers', 300); scheduleOfferSweep();
    res.json({ user: publicUser(q('SELECT * FROM users WHERE id = ?').get(req.user.id)) });
  });

  app.post('/api/driver/location', requireRole('driver'), (req, res) => {
    const lat = num(req.body.lat); const lng = num(req.body.lng);
    if (lat == null || lng == null || Math.abs(lat) > 90 || Math.abs(lng) > 180) return bad(res, 'Bad location.');
    const heading = num(req.body.heading); const speed = num(req.body.speed);
    const bl = num(req.body.battery); // 0–100 (phones that tell), with "+" when charging
    const battery = bl != null && bl >= 0 && bl <= 100 ? `${Math.round(bl)}${req.body.charging ? '+' : ''}` : null;
    // Odometer: add the distance since the last report (on shift, gaps up to 5 minutes,
    // ignoring GPS jitter under 20 m and impossible jumps).
    const u = req.user;
    if (u.on_duty && u.last_lat != null && u.last_loc_at) {
      const dt = (Date.now() - new Date(u.last_loc_at)) / 1000;
      const meters = distanceKm({ lat: u.last_lat, lng: u.last_lng }, { lat, lng }) * 1000;
      const mph = dt > 0 ? (meters / dt) * 2.237 : 0;
      if (dt > 0 && dt <= 300 && mph <= 95 && meters >= 20) {
        q(`INSERT INTO driver_days (driver_id, day, miles, moving_s) VALUES (?, ?, ?, ?)
           ON CONFLICT(driver_id, day) DO UPDATE SET miles = miles + excluded.miles, moving_s = moving_s + excluded.moving_s`)
          .run(u.id, localDate(now()), meters / 1609.344, mph >= 3 ? Math.round(dt) : 0);
        q('UPDATE shifts SET miles = miles + ?, moving_s = moving_s + ? WHERE driver_id = ? AND ended_at IS NULL').run(meters / 1609.344, mph >= 3 ? Math.round(dt) : 0, u.id);
      }
    }
    // How steady the phone's location was this shift: quiet for 2+ minutes counts as a gap.
    if (u.on_duty) {
      const sh = q('SELECT id, started_at FROM shifts WHERE driver_id = ? AND ended_at IS NULL').get(u.id);
      if (sh) {
        const gap = u.last_loc_at && u.last_loc_at > sh.started_at ? Math.round((Date.now() - new Date(u.last_loc_at)) / 1000) : 0;
        q(`UPDATE shifts SET gps_points = gps_points + 1, gps_gaps = gps_gaps + ?, longest_gap_s = MAX(longest_gap_s, ?) WHERE id = ?`).run(gap >= 120 ? 1 : 0, gap, sh.id);
      }
    }
    try { const spot = { lat, lng, speed: speed != null && speed >= 0 && speed < 100 ? speed : null }; if (more.onLocation) more.onLocation(u, spot); if (more.loopPing) more.loopPing(u, spot); } catch (e) { console.error('Location extras failed:', e.message); }
    q('UPDATE users SET last_lat = ?, last_lng = ?, last_loc_at = ?, last_heading = ?, last_speed = ?, last_battery = ? WHERE id = ?')
      .run(lat, lng, now(), heading != null && heading >= 0 && heading <= 360 ? heading : null, speed != null && speed >= 0 && speed < 100 ? speed : null, battery, req.user.id);
    scheduleOfferSweep();
    res.json({ ok: true });
  });

  // ---------- live map + planned routes ----------
  // A saved route, minus stops whose ride is finished, cancelled or handed to someone else.
  function liveRoute(user) {
    if (!user.route_json) return null;
    let route; try { route = JSON.parse(user.route_json); } catch { return null; }
    // Every ride on the route: its own stops, and riders listed at dealership stops.
    const ids = [...new Set(route.stops.flatMap((x) => [x.ride_id, ...(x.drop_ids || []), ...(x.load_ids || [])]).filter(Boolean))];
    if (!ids.length) return route;
    const rows = q(`SELECT id, type, status FROM rides WHERE id IN (${ids.map(() => '?').join(',')})
                    AND status IN ('requested','assigned','en_route','onboard') AND (driver_id = ? OR driver_id IS NULL)`).all(...ids, user.id);
    const open = new Map(rows.map((r) => [r.id, r]));
    // A dealership stop along the way is done once the people it was for are off (picked-up
    // customers finished) and on (drop-off customers riding). The last stop always stays.
    const last = route.stops[route.stops.length - 1];
    const dealerDone = (x) => (x.drop_ids || []).every((id) => !open.has(id)) && (x.load_ids || []).every((id) => !open.has(id) || open.get(id).status === 'onboard');
    const stopLeft = (x) => open.has(x.ride_id) && !(x.kind === 'pickup' && open.get(x.ride_id).status === 'onboard'); // picked up = that stop is done
    route.stops = route.stops.filter((x) => (x.ride_id ? stopLeft(x) : x === last || !x.drop_ids || !dealerDone(x)));
    if (!rows.length) return null; // every ride on it is done
    // Older saved routes: the "collect drop-off customers" stop is done once they're all on board.
    const waiting = rows.some((r) => r.type === 'dropoff' && r.status !== 'onboard');
    if (!waiting && route.stops.length > 1 && route.stops[0].kind === 'dealer' && !route.stops[0].drop_ids) route.stops.shift();
    return aheadOnly(route, user);
  }
  // A driver's location counts only if it's recent (the phone may have stopped sharing hours ago).
  const FRESH_MS = 10 * 60000;
  const freshSpot = (u) => (u && u.last_lat != null && u.last_loc_at && Date.now() - new Date(u.last_loc_at) < FRESH_MS ? { lat: u.last_lat, lng: u.last_lng } : null);
  // Maps show only the part of the route still ahead: from the van to the next stop and on.
  // (Only the stretch before the next stop is searched, so a route that comes back past the
  // dealership isn't cut short.)
  function aheadOnly(route, user) {
    const here = freshSpot(user);
    const path = route.path;
    if (!here || !Array.isArray(path) || path.length < 2 || !route.stops.length) return route;
    const pt = ([lat, lng]) => ({ lat, lng });
    const next = route.stops[0];
    let stopAt = path.length - 1; let near = Infinity;
    for (let i = 0; i < path.length; i++) { const km = distanceKm(pt(path[i]), next); if (km < near) { near = km; stopAt = i; } if (km < 0.05) break; }
    // Closest point on each stretch of the line (flat-earth math is fine over a few miles).
    const k = Math.cos((here.lat * Math.PI) / 180);
    let seg = 0; let bestKm = Infinity;
    for (let i = 0; i < Math.max(1, stopAt); i++) {
      const [aLat, aLng] = path[i]; const [bLat, bLng] = path[Math.min(i + 1, path.length - 1)];
      const ax = aLng * k; const bx = bLng * k; const px = here.lng * k;
      const dx = bx - ax; const dy = bLat - aLat; const len = dx * dx + dy * dy;
      const t = len ? Math.max(0, Math.min(1, ((px - ax) * dx + (here.lat - aLat) * dy) / len)) : 0;
      const km = distanceKm({ lat: aLat + t * dy, lng: (ax + t * dx) / k }, here);
      if (km < bestKm) { bestKm = km; seg = i; }
    }
    if (bestKm > 1.5) return { ...route, path: [[here.lat, here.lng], ...path.slice(stopAt)] }; // off the planned roads: from the van to the next stop's part
    return { ...route, path: [[here.lat, here.lng], ...path.slice(seg + 1)] };
  }
  // Small and fast, so maps can ask every few seconds.
  // Every map asks for this every few seconds; the same answer is shared for 2 seconds.
  const brief = new Map();
  function briefly(key, ms, build) {
    const hit = brief.get(key);
    if (hit && Date.now() - hit.at < ms) return hit.body;
    const body = build(); brief.set(key, { at: Date.now(), body });
    if (brief.size > 200) brief.delete(brief.keys().next().value);
    return body;
  }
  app.get('/api/drivers/live', requireRole(), (req, res) => {
    res.type('json').send(briefly(`live|${ridesVersion}`, 2000, () => { // rebuilt at once when rides/routes/shifts change
      const rows = q(`SELECT u.*, v.name AS vehicle_name FROM users u LEFT JOIN vehicles v ON v.id = u.vehicle_id
                      WHERE ${IS_DRIVER()} AND u.active = 1 AND u.on_duty = 1`).all();
      return JSON.stringify({
        at: now(),
        drivers: rows.map((u) => ({
          id: u.id, name: u.name, vehicle_name: u.vehicle_name, lat: u.last_lat, lng: u.last_lng, at: u.last_loc_at,
          heading: u.last_heading, speed: u.last_speed, battery: u.last_battery || null, route: liveRoute(u),
        })),
      });
    }));
  });

  // ---------- the driver's team ----------
  // Drivers see who else is on shift: where they are, roughly what they're doing (no customer
  // names), and a number to call them, plus the shuttle's own line.
  app.get('/api/driver/team', requireRole('driver'), (req, res) => {
    const rows = q(`SELECT u.id, u.name, u.phone, u.last_lat, u.last_lng, u.last_loc_at, u.break_kind, v.name AS vehicle_name FROM users u LEFT JOIN vehicles v ON v.id = u.vehicle_id
                    WHERE ${IS_DRIVER()} AND u.active = 1 AND u.on_duty = 1 AND u.removed_at IS NULL ORDER BY u.name`).all();
    const busy = q(`SELECT driver_id, status, type FROM rides WHERE status IN ('en_route','onboard','assigned') AND driver_id IS NOT NULL`).all();
    const onBreak = new Set(rows.filter((r) => r.break_kind).map((r) => r.id));
    const doing = (id) => {
      const mine = busy.filter((r) => r.driver_id === id);
      if (!mine.length && onBreak.has(id)) return 'on_break';
      if (mine.some((r) => r.status === 'onboard')) return 'with_customer';
      if (mine.some((r) => r.status === 'en_route')) return mine.find((r) => r.status === 'en_route').type === 'pickup' ? 'to_pickup' : 'to_dropoff';
      return mine.length ? 'has_rides' : 'free';
    };
    const s = getSettings();
    res.json({
      drivers: rows.map((u) => ({
        id: u.id, name: u.name, first: String(u.name || '').split(' ')[0], vehicle_name: u.vehicle_name || null, phone: u.phone || null,
        lat: u.last_lat, lng: u.last_lng, at: u.last_loc_at, doing: doing(u.id), me: u.id === req.user.id,
      })),
      base: { name: s.dealer_name || '', word: placeWord(), phone: s.dealer_phone || null },
    });
  });

  // ---------- nearby ride offers ----------
  // A ride waiting for a driver is offered to the closest free driver (no rides, or just
  // finishing one) with a ding and a phone notification. They accept or pass; if they
  // pass or don't answer in time, it goes to the next closest driver.
  const OFFER_SECONDS = 90;
  let sweepTimer = null;
  function scheduleOfferSweep() {
    if (!featureOn('offers') || resting()) return; // ride offers turned off, or the business is paused
    if (opts.noTimers || sweepTimer) return; // tests run app.locals.offerSweep themselves
    if (!bus.jobs) { bus.ask('jobs', 'sweep').catch(() => {}); return; } // one copy hands out offers
    sweepTimer = setTimeout(() => {
      sweepTimer = null;
      try { if (offerSweep().length) { ridesChanged(); live.soon('rides', 300); } } catch (e) { console.error('Ride offers failed:', e.message); }
    }, 1000);
    if (sweepTimer.unref) sweepTimer.unref();
  }
  function offerSweep(at = new Date()) {
    const nowIso = at.toISOString();
    // Close offers that ran out of time, or whose ride was taken or cancelled.
    q(`UPDATE ride_offers SET status = 'expired', responded_at = ? WHERE status = 'pending'
       AND (expires_at <= ? OR ride_id NOT IN (SELECT id FROM rides WHERE status = 'requested' AND driver_id IS NULL))`).run(nowIso, nowIso);
    if (resting() || getSettings().ride_offers !== '1') return []; // off, or the business is paused
    const soon = new Date(at.getTime() + 90 * 60000).toISOString(); // rides due in the next 90 minutes (or late)
    const rides = q(`SELECT * FROM rides WHERE status = 'requested' AND driver_id IS NULL AND scheduled_at <= ?
                     AND id NOT IN (SELECT ride_id FROM ride_offers WHERE status = 'pending')
                     ORDER BY priority = 'urgent' DESC, scheduled_at`).all(soon);
    if (!rides.length) return [];
    let drivers = q(`SELECT u.*, (SELECT COUNT(*) FROM rides r WHERE r.driver_id = u.id AND r.status IN ('assigned','en_route','onboard')) AS load,
                       (SELECT COALESCE(SUM(r.passengers), 0) FROM rides r WHERE r.driver_id = u.id AND r.status = 'onboard') AS riding,
                       (SELECT v.seats FROM vehicles v WHERE v.id = u.vehicle_id) AS seats,
                       (SELECT v.accessible FROM vehicles v WHERE v.id = u.vehicle_id) AS van_accessible
                     FROM users u WHERE ${IS_DRIVER()} AND u.active = 1 AND u.on_duty = 1 AND u.break_kind IS NULL AND u.last_lat IS NOT NULL AND u.last_loc_at >= ?
                     AND u.id NOT IN (SELECT driver_id FROM ride_offers WHERE status = 'pending')`)
      .all(new Date(at.getTime() - 10 * 60000).toISOString());
    const dealer = dealerOrigin();
    // Rotation: a busy driver heading back to the dealership (next stop is the dealership, or
    // within 3 miles of it) can take a ride waiting within 3 miles of where they are: drop
    // the customers off, then grab the next one. Their route updates when they take it.
    const ROTATION_KM = 3 / KM_TO_MI;
    drivers = drivers.map((d) => {
      if (d.load <= 1) return d; // free, or only finishing one ride
      if (!d.riding || d.load >= 4) return null; // rotation is for a van coming back with customers on board
      const here = { lat: d.last_lat, lng: d.last_lng };
      const next = d.route_json ? liveRoute(d)?.stops?.[0] : null;
      const back = (next && next.kind === 'dealer') || distanceKm(here, dealer) <= ROTATION_KM;
      return back ? { ...d, rotation: true } : null;
    }).filter(Boolean);
    const recent = new Date(at.getTime() - 30 * 60000).toISOString();
    const made = [];
    for (const r of rides) {
      if (!drivers.length) break;
      const passed = new Set(q(`SELECT driver_id FROM ride_offers WHERE ride_id = ? AND status IN ('declined','expired') AND created_at >= ?`)
        .all(r.id, recent).map((x) => x.driver_id));
      // Pick ups: go to the customer. Drop offs: the customer is at the dealership.
      const target = r.type === 'pickup' && r.lat != null ? { lat: r.lat, lng: r.lng } : dealer;
      const fav = preferredOf(r.customer_phone);
      const best = drivers.filter((d) => !passed.has(d.id)
        && (!r.accessible || d.van_accessible) // a wheelchair ride only goes to a van with a lift or ramp
        && (d.rotation ? (!d.seats || r.passengers <= d.seats) && distanceKm({ lat: d.last_lat, lng: d.last_lng }, target) <= ROTATION_KM // close by; seats free up at the dealership
          : (!d.seats || d.riding + r.passengers <= d.seats))) // room in the van
        .map((d) => ({ d, km: distanceKm({ lat: d.last_lat, lng: d.last_lng }, target) + d.load * 2.5 - (fav && fav.id === d.id && !d.load ? 1e6 : 0) })) // busy drivers count as a bit further away; a free preferred driver goes first
        .sort((a, b) => a.km - b.km)[0];
      if (!best) continue;
      const miles = Math.round(distanceKm({ lat: best.d.last_lat, lng: best.d.last_lng }, target) * KM_TO_MI * 1.35 * 10) / 10;
      const minutes = Math.max(1, Math.round((miles / 28) * 60));
      const id = Number(q('INSERT INTO ride_offers (ride_id, driver_id, miles, minutes, created_at, expires_at, rotation) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(r.id, best.d.id, miles, minutes, nowIso, new Date(at.getTime() + OFFER_SECONDS * 1000).toISOString(), best.d.rotation ? 1 : 0).lastInsertRowid);
      drivers = drivers.filter((d) => d.id !== best.d.id);
      const where = r.type === 'pickup' ? `${miles} mi away (about ${minutes} min)` : `customer is at the ${placeWord()}, ${miles} mi from you`;
      quietly(push.notifyUsers([best.d.id], {
        title: best.d.rotation ? '🔄 On your way back: ride near you' : best.d.load ? '🚐 Ride near you when you finish' : "🚐 You're free: ride near you",
        body: `${r.type === 'pickup' ? 'Pick up' : 'Drop off'} ${r.customer_name} · ${where}. Want it?`,
        tag: `offer-${id}`, url: '/driver', offer_id: id,
      }));
      made.push({ id, ride_id: r.id, driver_id: best.d.id, miles, minutes });
      live.send('offer', { id }, { userId: best.d.id }); // pops up right away on that driver's phone
    }
    return made;
  }
  bus.answer('sweep', () => { scheduleOfferSweep(); return true; });
  app.locals.offerSweep = (...a) => { const made = offerSweep(...a); if (made.length) { ridesChanged(); live.soon('rides', 300); } return made; };
  if (jobsHere) setInterval(() => { if (resting()) return; try { if (offerSweep().length) { ridesChanged(); live.soon('rides', 300); } } catch (e) { console.error('Ride offers failed:', e.message); } }, 15000).unref();

  app.get('/api/offers/mine', requireRole('driver'), (req, res) => {
    const o = q(`SELECT o.*, r.customer_name, r.type, r.address, r.lat, r.lng, r.scheduled_at, r.passengers, r.priority, r.notes
                 FROM ride_offers o JOIN rides r ON r.id = o.ride_id
                 WHERE o.driver_id = ? AND o.status = 'pending' AND o.expires_at > ? ORDER BY o.id DESC LIMIT 1`).get(req.user.id, now());
    res.json({ offer: o ? { ...o, seconds_left: Math.max(0, Math.round((new Date(o.expires_at) - Date.now()) / 1000)) } : null });
  });
  app.post('/api/offers/:id/:answer', requireRole('driver'), (req, res) => {
    const answer = req.params.answer;
    if (!['accept', 'decline'].includes(answer)) return bad(res, 'Not found.', 404);
    const o = q('SELECT * FROM ride_offers WHERE id = ? AND driver_id = ?').get(Number(req.params.id), req.user.id);
    if (!o) return bad(res, 'Offer not found.', 404);
    if (o.status !== 'pending' || o.expires_at <= now()) return bad(res, o.status === 'accepted' ? 'You already took this ride.' : 'This offer has ended.', 409);
    if (answer === 'decline') {
      q("UPDATE ride_offers SET status = 'declined', responded_at = ? WHERE id = ?").run(now(), o.id);
      scheduleOfferSweep(); // offer it to the next closest driver
      return res.json({ ok: true });
    }
    const took = q("UPDATE rides SET driver_id = ?, vehicle_id = ?, status = 'assigned', updated_at = ? WHERE id = ? AND driver_id IS NULL AND status = 'requested'")
      .run(req.user.id, req.user.vehicle_id, now(), o.ride_id).changes;
    q('UPDATE ride_offers SET status = ?, responded_at = ? WHERE id = ?').run(took ? 'accepted' : 'expired', now(), o.id);
    if (!took) return bad(res, 'Someone else just took this ride.', 409);
    scheduleOfferSweep();
    const ride = withLinks(req, q(`${RIDE_SELECT} WHERE r.id = ?`).get(o.ride_id));
    // A driver with a saved route gets the new ride worked into it (dealership stop, seats and all).
    const me = q('SELECT * FROM users WHERE id = ?').get(req.user.id);
    const current = liveRoute(me);
    if (!current) return res.json({ ok: true, ride });
    const ids = [...new Set([...current.stops.flatMap((x) => [x.ride_id, ...(x.drop_ids || []), ...(x.load_ids || [])]).filter(Boolean), o.ride_id])]
      .filter((id) => q("SELECT 1 FROM rides WHERE id = ? AND driver_id = ? AND status IN ('assigned','en_route','onboard')").get(id, me.id));
    buildRoute({ body: { ride_ids: ids }, user: me })
      .then((built) => { q('UPDATE users SET route_json = ? WHERE id = ?').run(JSON.stringify(built.route), me.id); live.soon('drivers', 300); res.json({ ok: true, ride, route: built.route }); })
      .catch((e) => { console.error(new Date().toLocaleString(), `[routes] Couldn't add the ride to ${me.name}'s route: ${e.message}`); res.json({ ok: true, ride, route_note: 'Plan your route again to fit this ride in.' }); });
  });

  const MAX_ROUTE_RIDES = 12;
  const keepOrderRequested = (req) => !!(req.body && req.body.keep_order); // saving a route already previewed: same start
  async function buildRoute(req) {
    const asked = (Array.isArray(req.body.ride_ids) ? req.body.ride_ids : []).map(Number).filter(Boolean);
    // Customers already in this driver's van are always part of the trip, whatever was checked.
    const riding = q("SELECT id FROM rides WHERE driver_id = ? AND status = 'onboard'").all(req.user.id).map((r) => r.id);
    const ids = [...new Set([...asked, ...(asked.length ? riding : [])])];
    if (!ids.length) throw new Error('Pick at least one ride for the route.');
    if (ids.length > MAX_ROUTE_RIDES) throw new Error(`A route can have up to ${MAX_ROUTE_RIDES} rides.`);
    const rides = q(`${RIDE_SELECT} WHERE r.id IN (${ids.map(() => '?').join(',')})`).all(...ids);
    for (const r of rides) {
      if (!OPEN_STATUSES.includes(r.status)) throw new Error(`${r.customer_name}'s ride is already ${r.status}.`);
      if (r.driver_id && r.driver_id !== req.user.id) throw new Error(`${r.customer_name}'s ride belongs to ${r.driver_name || 'another driver'}.`);
    }
    if (rides.length !== ids.length) throw new Error('One of those rides no longer exists. Refresh and try again.');
    const dealer = { ...dealerOrigin(), label: cap(placeWord()), kind: 'dealer' };
    const f = req.body.from || {};
    const fromLat = num(f.lat); const fromLng = num(f.lng);
    let start;
    // Start where the van is now. An old location (the phone stopped sharing) would send the
    // route somewhere the van isn't, so then the route starts at the dealership.
    const fresh = freshSpot(req.user);
    const sent = fromLat != null && fromLng != null && Math.abs(fromLat) <= 90 && Math.abs(fromLng) <= 180 ? { lat: fromLat, lng: fromLng } : null;
    if (sent && (keepOrderRequested(req) || !f.at || Date.now() - Number(f.at) < FRESH_MS)) start = { ...sent, label: 'You' };
    else if (fresh) start = { ...fresh, label: 'You' };
    else start = { ...dealer, label: cap(placeWord()) };

    const keepOrder = !!req.body.keep_order;
    // Drop offs need an address; picked-up customers already on board just ride back.
    const skipped = rides.filter((r) => r.lat == null && !(r.type === 'pickup' && r.status === 'onboard')).map((r) => r.customer_name);
    const van = req.user.vehicle_id ? q('SELECT name, seats FROM vehicles WHERE id = ?').get(req.user.vehicle_id) : null;
    const capacity = van && van.seats > 0 ? van.seats : null;
    const tripRides = rides.filter((r) => r.lat != null || (r.type === 'pickup' && r.status === 'onboard')).map((r) => ({
      id: r.id, type: r.type, lat: r.lat, lng: r.lng, people: r.passengers || 1, onboard: r.status === 'onboard',
      due: r.scheduled_at ? Date.parse(r.scheduled_at) : null, urgent: r.priority === 'urgent', name: r.customer_name, address: r.address,
    }));
    // keep_order: save exactly the trip the driver just previewed (and sent to Google Maps),
    // including any dealership stops along the way (0 in the sequence).
    let sequence = null;
    if (keepOrder) {
      const want = Array.isArray(req.body.sequence) ? req.body.sequence.map(Number) : ids;
      const need = tripRides.filter((r) => !(r.type === 'pickup' && r.onboard)).map((r) => r.id);
      const given = want.filter((x) => x !== 0);
      if (given.length !== need.length || !need.every((x) => given.includes(x))) throw new Error('The rides changed. Plan the route again.');
      sequence = want.filter((x, i) => x !== 0 || i === 0 || want[i - 1] !== 0); // no two dealership stops in a row
      if (!Array.isArray(req.body.sequence)) { // older pages: collect drop offs at the dealership before the first one
        const i = sequence.findIndex((x) => { const r = tripRides.find((y) => y.id === x); return r && r.type === 'dropoff' && !r.onboard; });
        if (i >= 0 && distanceKm(start, dealer) >= 0.25) sequence.splice(i, 0, 0);
      }
    }
    const plan = await planTrip({ start, dealer: { ...dealer }, rides: tripRides, router: opts.router, capacity, sequence,
      log: (m) => console.log(new Date().toLocaleString(), '[routes]', m) });
    if (capacity && plan.peak > capacity) {
      const e = new Error(keepOrder
        ? `In this order, ${plan.peak} people would be in ${van.name} at once, but it has ${capacity} seats. Plan the route again.`
        : `Too many people for ${van.name}: it has ${capacity} seats, but this trip needs room for ${plan.peak} at once in any order. Uncheck a ride or two and plan again.`);
      e.status = 400; throw e;
    }

    const t0 = Date.now(); let miles = 0; let mins = 0;
    const names = (list) => list.map((r) => r.name).join(', ');
    const out = plan.stops.map((x, i) => {
      miles += x.meters / 1000 * KM_TO_MI; mins += x.seconds / 60;
      let label; let address = x.point.address || getSettings().dealer_address;
      if (x.kind === 'dealer') {
        const bits = [x.off.length ? `drop off ${names(x.off)}` : '', x.on.length ? `pick up ${names(x.on)}` : ''].filter(Boolean).join(' · ');
        label = x.last ? `Back at the ${placeWord()}${x.off.length ? ` (drop off ${names(x.off)})` : ''}` : `${cap(placeWord())}${bits ? `: ${bits}` : ''}`;
        address = getSettings().dealer_address;
      } else label = `${x.kind === 'pickup' ? 'Pick up' : 'Drop off'} ${x.ride.name}`;
      return {
        kind: x.kind, ride_id: x.ride ? x.ride.id : null, label, address, lat: x.point.lat, lng: x.point.lng,
        leg_mi: Math.round(x.meters / 1000 * KM_TO_MI * 10) / 10, leg_min: i === 0 && x.startVisit ? 0 : Math.max(1, Math.round(x.seconds / 60)),
        on_board: x.load, // people in the van after this stop
        eta: new Date(t0 + x.arrive * 1000).toISOString(),
        ...(x.kind === 'dealer' ? { drop_ids: x.off.map((r) => r.id), load_ids: x.on.map((r) => r.id) } : {}),
        // Pick ups only: a drop off's time is when the customer leaves the dealership, not when they get home.
        ...(x.kind === 'pickup' && x.ride.due && x.arrive * 1000 + t0 > x.ride.due + 5 * 60000 ? { late_min: Math.round((x.arrive * 1000 + t0 - x.ride.due) / 60000) } : {}),
      };
    });
    const startLoad = tripRides.filter((r) => r.onboard).reduce((n, r) => n + r.people, 0);
    // Keep the saved path small: round and thin it out.
    let path = plan.path.map(([a, b]) => [Math.round(a * 1e5) / 1e5, Math.round(b * 1e5) / 1e5]);
    if (path.length > 1500) { const step = Math.ceil(path.length / 1500); path = path.filter((_, i) => i % step === 0 || i === path.length - 1); }
    return {
      route: { planned_at: now(), source: plan.source, start: { lat: start.lat, lng: start.lng }, seats: capacity, start_load: startLoad, peak: plan.peak, total_mi: Math.round(miles * 10) / 10,
        total_min: Math.round(plan.finish / 60), finish_at: out.length ? out[out.length - 1].eta : now(), stops: out, path, sequence: plan.sequence },
      skipped, rides,
    };
  }

  app.get('/api/route', requireRole('driver'), (req, res) => {
    res.json({ route: liveRoute(req.user) });
  });
  // Plan (preview) a route; with save: true it becomes the driver's route and any
  // unassigned rides on it are taken by this driver.
  app.post('/api/route', requireRole('driver'), async (req, res) => {
    let built;
    try { built = await buildRoute(req); } catch (e) { return bad(res, e.message); }
    if (req.body.save) {
      for (const r of built.rides) {
        if (r.driver_id) continue;
        const ok = q("UPDATE rides SET driver_id = ?, vehicle_id = ?, status = CASE WHEN status = 'requested' THEN 'assigned' ELSE status END, updated_at = ? WHERE id = ? AND driver_id IS NULL")
          .run(req.user.id, req.user.vehicle_id, now(), r.id).changes;
        if (!ok) return bad(res, `${r.customer_name}'s ride was just taken by someone else. Plan again.`);
      }
      q('UPDATE users SET route_json = ? WHERE id = ?').run(JSON.stringify(built.route), req.user.id);
    }
    res.json({ route: built.route, skipped: built.skipped, saved: !!req.body.save });
  });
  app.delete('/api/route', requireRole('driver'), (req, res) => {
    q('UPDATE users SET route_json = NULL WHERE id = ?').run(req.user.id);
    res.json({ ok: true });
  });

  app.get('/api/drivers', requireRole(), (req, res, next) => {
    const admin = req.user.role === 'admin';
    const key = `drivers|${admin}|${ridesVersion}`;
    const hit = brief.get(key);
    if (hit && Date.now() - hit.at < 2000) return res.type('json').send(hit.body);
    const send = res.json.bind(res);
    res.json = (data) => { brief.set(key, { at: Date.now(), body: JSON.stringify(data) }); if (brief.size > 200) brief.delete(brief.keys().next().value); return send(data); };
    next();
  }, (req, res) => {
    const rows = q(`SELECT u.*, v.name AS vehicle_name,
                      (SELECT COUNT(*) FROM rides r WHERE r.driver_id = u.id AND r.status IN ('assigned','en_route','onboard')) AS open_rides
                    FROM users u LEFT JOIN vehicles v ON v.id = u.vehicle_id
                    WHERE ${IS_DRIVER()} AND u.active = 1 ORDER BY u.on_duty DESC, u.name`).all();
    // Advisors and drivers see a driver's name and phone (to call them), not their sign-in email.
    const admin = req.user.role === 'admin';
    res.json({ drivers: rows.map((u) => { const d = { ...publicUser(u), vehicle_name: u.vehicle_name, open_rides: u.open_rides }; if (!admin) delete d.email; return d; }) });
  });


  // ---------- rides ----------
  // byAdmin: admins may book outside the service area.
  function cleanRide(b, existing = {}, { byAdmin = false, forCustomer = false } = {}) {
    const r = { ...existing };
    const set = (k, v) => { if (b[k] !== undefined) r[k] = v; };
    set('type', b.type);
    set('customer_name', str(b.customer_name, 120));
    set('customer_phone', str(b.customer_phone, 40));
    set('customer_email', str(b.customer_email, 200));
    set('address', str(b.address, 300));
    set('lat', num(b.lat));
    set('lng', num(b.lng));
    set('priority', b.priority);
    set('passengers', num(b.passengers));
    set('customer_vehicle', str(b.customer_vehicle, 120));
    set('notes', str(b.notes, 1000));
    if (!forCustomer && getSettings().ro_numbers === '1') set('ro_number', str(b.ro_number, 30) || null);
    // Accessible van, flight number and bags: only when those parts are switched on.
    if (featureOn('accessible')) set('accessible', b.accessible === true || b.accessible === 1 || b.accessible === '1' || b.accessible === 'on' ? 1 : 0);
    if (featureOn('flights')) set('flight', (str(b.flight, 12) || '').toUpperCase().replace(/[^A-Z0-9 ]/g, '').replace(/\s+/g, ' ').trim() || null);
    if (featureOn('repeats') || featureOn('flights')) { if (b.bags !== undefined) { const n = Math.round(num(b.bags) ?? -1); r.bags = n >= 0 ? Math.min(n, 60) : null; } }
    if (b.lang !== undefined) r.lang = b.lang === 'es' ? 'es' : null;
    // How the customer would like to be reached: by text or by a call (empty: either).
    if (b.reach_by !== undefined) r.reach_by = ['text', 'call'].includes(b.reach_by) ? b.reach_by : null;
    // What a customer sees comes back in their language (the desks always get English).
    const T = (en, es) => (forCustomer && b.lang === 'es' ? es : en);
    const placeEs = () => (placeWord() === 'dealership' ? 'concesionario' : placeWord());
    // Customers type their own number and email: make sure the driver can really reach them.
    if (forCustomer) {
      const es = b.lang === 'es';
      if (b.customer_phone !== undefined && r.customer_phone && !toE164(r.customer_phone)) return { error: es ? 'Escriba su número de celular completo, con código de área.' : 'Please enter your full mobile number, with area code.' };
      if (b.customer_email !== undefined && r.customer_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.customer_email)) return { error: es ? 'Ese correo no parece correcto. Revíselo o déjelo en blanco.' : 'That email doesn’t look right. Check it, or leave it blank.' };
    }
    set('urgent_reason', str(b.urgent_reason, 300));
    if (b.scheduled_at !== undefined) {
      const d = new Date(b.scheduled_at);
      if (Number.isNaN(d.getTime())) return { error: T('Pick a valid date and time.', 'Elija una fecha y hora válidas.') };
      // A new time has to be a real one: not long gone (a typo like 1970), not years away.
      // Managers can log a ride after the fact (up to a year back); the desks, up to a day.
      if (d.toISOString() !== existing.scheduled_at) {
        // A customer books from now on (a few minutes back is "as soon as possible").
        if (forCustomer && d < Date.now() - 15 * 60000) return { error: b.lang === 'es' ? 'Esa hora ya pasó. Elija una hora a partir de ahora.' : 'That time has already passed. Pick a time from now on.' };
        if (!byAdmin && d < Date.now() - 24 * 3600e3) return { error: 'That time is more than a day ago. Pick today or later.' };
        if (d < Date.now() - 400 * 24 * 3600e3) return { error: 'That time is more than a year ago. Check the date.' };
        if (d > Date.now() + 400 * 24 * 3600e3) return { error: 'That time is more than a year away. Check the date.' };
      }
      r.scheduled_at = d.toISOString();
    }
    // A place on the map needs both numbers, and real ones (a bad one hides every van on the map).
    if ((r.lat == null) !== (r.lng == null)) { r.lat = null; r.lng = null; }
    if (r.lat != null && !(Number.isFinite(r.lat) && Number.isFinite(r.lng) && Math.abs(r.lat) <= 90 && Math.abs(r.lng) <= 180)) {
      return { error: T('That location isn’t a real place on the map. Pick the address again.', 'Esa ubicación no es un lugar real en el mapa. Elija la dirección otra vez.') };
    }
    if (!['pickup', 'dropoff'].includes(r.type)) return { error: T('Choose pick up or drop off.', 'Elija si lo recogemos o lo llevamos.') };
    if (!r.customer_name) return { error: T('Customer name is required.', 'Escriba su nombre.') };
    if (!r.address) return { error: T('Address is required.', 'Escriba su dirección.') };
    if (!r.scheduled_at) return { error: T('Pick a date and time.', 'Elija una fecha y hora.') };
    r.priority = r.priority === 'urgent' ? 'urgent' : 'normal';
    // Urgent needs a reason, so everyone knows why it jumped the line.
    if (r.priority === 'urgent' && !r.urgent_reason) return { error: 'Give a reason for making this ride urgent.' };
    if (r.priority !== 'urgent') r.urgent_reason = null;
    r.passengers = Math.min(Math.max(r.passengers || 1, 1), 15);
    r.accessible = r.accessible ? 1 : 0;
    // Drop offs wait a set time after booking (unless urgent). Only checked when the time,
    // type or urgency is being set, so editing notes on an older ride doesn't move it.
    let adjusted = null;
    const wait = dropoffWait();
    const timing = !existing.id || r.scheduled_at !== existing.scheduled_at || r.type !== existing.type || r.priority !== existing.priority;
    if (timing && wait > 0 && r.type === 'dropoff' && r.priority !== 'urgent') {
      const earliest = new Date(Date.now() + wait * 60000);
      if (new Date(r.scheduled_at) < new Date(earliest.getTime() - 60000)) {
        earliest.setSeconds(0, 0);
        r.scheduled_at = earliest.toISOString(); adjusted = r.scheduled_at;
      }
    }
    // Service area: refuse a new or moved location that's too far from the dealership.
    const moved = r.lat != null && r.lng != null && (r.lat !== existing.lat || r.lng !== existing.lng);
    const radius = serviceRadius();
    if (moved && radius > 0 && !byAdmin) {
      const mi = milesFromDealer(r.lat, r.lng);
      if (mi > radius) {
        const phone = contactPhone();
        return { error: T(`That address is ${mi.toFixed(1)} miles from the ${placeWord()}. The shuttle only goes up to ${radius} miles. ${
          forCustomer ? `Please call the service department${phone ? ` at ${phone}` : ''} and we'll help you make other arrangements.` : '(A manager can book it if needed.)'}`,
        `Esa dirección está a ${mi.toFixed(1)} millas del ${placeEs()}. El shuttle llega hasta ${radius} millas. Llame al departamento de servicio${phone ? ` al ${phone}` : ''} y le ayudaremos con otra opción.`) };
      }
    }
    return { r, adjusted };
  }

  const RIDE_FIELDS = ['type', 'customer_name', 'customer_phone', 'customer_email', 'address', 'lat', 'lng',
    'scheduled_at', 'priority', 'urgent_reason', 'passengers', 'customer_vehicle', 'notes', 'lang', 'ro_number', 'accessible', 'flight', 'bags', 'reach_by'];

  // City and estimated miles for reports (kept when customer details are cleared).
  function stampPlace(id) {
    const r = q('SELECT id, address, lat, lng FROM rides WHERE id = ?').get(id);
    if (!r || r.address === '(cleared)') return;
    q('UPDATE rides SET city = ?, est_miles = ? WHERE id = ?').run(cityOf(r.address, r.lat, r.lng), estimatedRideMiles(dealerOrigin(), r.lat, r.lng), r.id);
  }
  // Rides from before this update get theirs now.
  for (const r of q("SELECT id FROM rides WHERE city IS NULL AND est_miles IS NULL AND address <> '(cleared)'").all()) stampPlace(r.id);

  function insertRide(r, extra) {
    const cols = [...RIDE_FIELDS, 'status', 'source', 'advisor_id', 'booked_by', 'track_token', 'return_of'];
    const vals = [...RIDE_FIELDS.map((f) => r[f] ?? null), extra.status || 'requested', extra.source, extra.advisor_id ?? null, extra.booked_by ?? null, newTrackCode(), extra.return_of ?? null];
    const res = q(`INSERT INTO rides (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...vals);
    stampPlace(res.lastInsertRowid);
    return q(`${RIDE_SELECT} WHERE r.id = ?`).get(res.lastInsertRowid);
  }

  // Many screens ask for the same ride list. Build it once per change and share it:
  // anything that changes rides bumps ridesVersion (see the update middleware), and a
  // copy is never more than 5 seconds old.
  const shared = new Map();
  function sharedRows(key, build) {
    const hit = shared.get(key);
    if (hit && hit.version === ridesVersion && Date.now() - hit.at < 5000) return hit.rows;
    const rows = build();
    shared.set(key, { version: ridesVersion, at: Date.now(), rows });
    if (shared.size > 50) shared.delete(shared.keys().next().value);
    return rows;
  }
  // Queue positions for customers' tracking pages, from the shared open list.
  function queuePositions() {
    return sharedRows('positions', () => {
      const open = q(`${RIDE_SELECT} WHERE r.status IN ('requested','assigned','en_route','onboard') ORDER BY r.scheduled_at LIMIT 500`).all();
      return new Map(rankRides(open, dealerOrigin()).map((r) => [r.id, r.rank]));
    });
  }

  // Notes drivers were given at the same address before ("Gate code 4411, use the back door"):
  // up to two, newest first, on rides still to do. Notes the system wrote ([Repeat]...) are left out.
  const placeKey = (a) => String(a || '').toLowerCase().replace(/\s+/g, ' ').trim();
  function withPlaceNotes(rides) {
    const todo = rides.filter((r) => OPEN_STATUSES.includes(r.status) && placeKey(r.address));
    if (!todo.length) return rides;
    const keys = [...new Set(todo.map((r) => placeKey(r.address)))].slice(0, 200);
    const past = q(`SELECT id, address, notes FROM rides WHERE lower(trim(address)) IN (${keys.map(() => '?').join(',')})
                    AND notes IS NOT NULL AND trim(notes) <> '' AND notes NOT LIKE '[%' ORDER BY scheduled_at DESC LIMIT 400`).all(...keys);
    const byKey = new Map();
    for (const x of past) { const k = placeKey(x.address); if (!byKey.has(k)) byKey.set(k, []); byKey.get(k).push(x); }
    return rides.map((r) => {
      if (!OPEN_STATUSES.includes(r.status)) return r;
      const mine = String(r.notes || '').trim().toLowerCase(); const seen = new Set([mine]); const out = [];
      for (const x of byKey.get(placeKey(r.address)) || []) {
        const t = String(x.notes).trim(); const k = t.toLowerCase();
        if (x.id === r.id || seen.has(k) || mine.includes(k)) continue;
        seen.add(k); out.push(t.slice(0, 200)); if (out.length >= 2) break;
      }
      return out.length ? { ...r, place_notes: out } : r;
    });
  }
  app.get('/api/rides', requireRole(), (req, res) => {
    const where = []; const args = [];
    const scope = req.query.scope || 'open';
    if (scope === 'open') where.push(`r.status IN (${OPEN_STATUSES.map(() => '?').join(',')})`), args.push(...OPEN_STATUSES);
    else if (scope === 'today') {
      const start = localMidnight(localDate(now()), tz());
      where.push('(r.scheduled_at >= ? OR r.cancelled_at >= ? OR r.completed_at >= ? OR r.status IN (\'requested\',\'assigned\',\'en_route\',\'onboard\'))');
      args.push(start.toISOString(), start.toISOString(), start.toISOString());
    }
    else if (scope === 'upcoming') { // booked for after today
      const end = localMidnight(nextDay(localDate(now())), tz());
      where.push(`r.status IN (${OPEN_STATUSES.map(() => '?').join(',')}) AND r.scheduled_at >= ?`); args.push(...OPEN_STATUSES, end.toISOString());
    } else if (scope === 'day') { // one day's rides (the BDC call list), every status
      const day = realDay(req.query.date) || nextDay(localDate(now()));
      where.push('r.scheduled_at >= ? AND r.scheduled_at < ?'); args.push(localMidnight(day, tz()).toISOString(), localMidnight(nextDay(day), tz()).toISOString());
    } else if (scope === 'recent') { // finished in the last 3 days
      where.push("r.status IN ('completed','cancelled') AND COALESCE(r.completed_at, r.cancelled_at, r.updated_at) >= ?");
      args.push(new Date(Date.now() - 3 * 86400000).toISOString());
    } else if (scope === 'search') { // a customer on the phone: name or phone (last 30 days, or as long as customer info is kept, and ahead)
      const text = String(req.query.q || '').trim().slice(0, 60);
      if (text.length < 2) return res.json({ rides: [], queue: [] });
      const digits = text.replace(/\D/g, '');
      const like = `%${text.replace(/[%_]/g, '')}%`;
      where.push(`(r.customer_name LIKE ?${digits.length >= 3 ? " OR REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(r.customer_phone,'-',''),' ',''),'(',''),')',''),'.',''),'+','') LIKE ?" : ''}) AND r.scheduled_at >= ? AND r.cleared_at IS NULL`);
      args.push(like, ...(digits.length >= 3 ? [`%${digits}%`] : []), new Date(Date.now() - Math.max(30, keepDays()) * 86400000).toISOString());
    }
    if ((req.query.mine === '1' && req.user.role === 'advisor') || req.query.mine === 'advisor') { where.push('r.advisor_id = ?'); args.push(req.user.id); }
    if ((req.query.mine === '1' && req.user.role === 'driver') || req.query.mine === 'driver') { where.push('r.driver_id = ?'); args.push(req.user.id); }
    const sql = `${RIDE_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY r.scheduled_at LIMIT 500`;
    const key = `${sql}|${args.join('|')}`;
    const base = baseUrl(req);
    // Rank from the driver's live position if we have it, else from the dealership.
    let origin = null;
    if ((req.user.role === 'driver' || (canAct(req.user, 'driver') && req.user.on_duty)) && req.user.last_lat != null) origin = { lat: req.user.last_lat, lng: req.user.last_lng };
    const build = () => {
      const rides = withPlaceNotes(sharedRows(key, () => q(sql).all(...args)).map((r) => withReach({ ...r, track_url: `${base}/t/${r.track_token}` })));
      const ranked = rankRides(rides, origin || dealerOrigin());
      const rankById = new Map(ranked.map((r) => [r.id, r]));
      return JSON.stringify({ rides: rides.map((r) => rankById.get(r.id) || r), queue: ranked.map((r) => r.id) });
    };
    // Everyone ranked from the dealership gets the very same answer: send one finished copy.
    const body = origin ? build() : sharedRows(`json|${base}|${key}`, build);
    res.type('json').send(body);
  });

  app.get('/api/rides/:id', requireRole(), (req, res) => {
    const ride = q(`${RIDE_SELECT} WHERE r.id = ?`).get(Number(req.params.id));
    if (!ride) return bad(res, 'Ride not found.', 404);
    res.json({ ride: withLinks(req, ride) });
  });

  // Service advisors a ride can belong to (not the BDC team), for the BDC booking form.
  const serviceAdvisor = (id) => (id ? q(`SELECT id, name FROM users WHERE id = ? AND active = 1 AND (${IS_ADVISOR()} OR role = 'admin')`).get(id) : null);
  app.get('/api/advisors', requireRole('advisor'), (req, res) => {
    res.json({ advisors: q(`SELECT id, name FROM users WHERE active = 1 AND ${IS_ADVISOR()} ORDER BY name`).all() });
  });
  // Tell an advisor a ride was booked for them (or moved to them) by someone else: a phone
  // notification and, if their page is open, a pop-up.
  function tellAdvisor(advisorId, ride, by, how) {
    const what = `${ride.customer_name} · ${fmtWhen(ride.scheduled_at)}`;
    const who = `${by.name.split(' ')[0]}${by.team === 'bdc' ? ' (BDC)' : ''}`;
    const title = how === 'moved' ? `📋 ${who} gave you a ${ride.type === 'pickup' ? 'pick up' : 'drop off'}` : `📞 ${who} booked a ${ride.type === 'pickup' ? 'pick up' : 'drop off'} for you`;
    quietly(push.notifyUsers([advisorId], { title, body: `${ride.customer_name} · ${fmtWhen(ride.scheduled_at)}`, tag: `ride-${ride.id}`, url: '/advisor' }));
    live.send('foryou', { ride_id: ride.id, title, what }, { userId: advisorId });
  }

  app.post('/api/rides', requireRole('advisor'), atomic((req, res) => {
    const { r, error, adjusted } = cleanRide(req.body, {}, { byAdmin: req.user.role === 'admin' });
    if (error) return bad(res, error);
    // The ride back remembers the ride it returns from: "Customer ready" (a drop off home after a
    // pick up) and "Car ready" (a pick up to bring them back after a drop off).
    let returnOf = null;
    if (req.body.return_of != null) {
      const from = q('SELECT id, type, lang FROM rides WHERE id = ?').get(num(req.body.return_of));
      if (!from) return bad(res, 'That ride was not found.');
      if (req.body.lang === undefined) r.lang = from.lang || null; // the ride back speaks the same language
      if (from.type === r.type) return bad(res, from.type === 'pickup' ? 'The ride back from a pick up is a drop off.' : 'The ride back from a drop off is a pick up.');
      const existing = q("SELECT id FROM rides WHERE return_of = ? AND status <> 'cancelled'").get(from.id);
      if (existing) return bad(res, from.type === 'pickup' ? 'A drop off is already booked for this customer.' : 'A pick up is already booked to bring this customer back.');
      returnOf = from.id;
    }
    // Whose customer it is: the person booking, or (BDC) the advisor they picked.
    let advisorId = req.user.id;
    if (req.body.advisor_id != null && req.body.advisor_id !== '') {
      const a = serviceAdvisor(num(req.body.advisor_id));
      if (!a) return bad(res, 'Pick a service advisor from the list.');
      advisorId = a.id;
    } else if (req.user.team === 'bdc') return bad(res, 'Pick the service advisor this customer is with.');
    if (featureOn('returns') && req.body.return_at && returnOf == null) {
      const at = new Date(String(req.body.return_at));
      if (Number.isNaN(at.getTime()) || at <= new Date(r.scheduled_at)) return bad(res, 'The ride back has to be after the first ride.');
      if (at > Date.now() + 400 * 86400000) return bad(res, 'That ride back is more than a year away. Check the date.');
    }
    const ride = insertRide(r, { source: 'advisor', advisor_id: advisorId, booked_by: advisorId === req.user.id ? null : req.user.id, return_of: returnOf });
    const back = returnOf == null ? bookReturn(ride, req.body, { source: 'advisor', advisor_id: advisorId, booked_by: advisorId === req.user.id ? null : req.user.id }) : { ride: null };
    if (back.ride) pushNewRide(back.ride.id);
    // "Car ready": text them that their car is done and the shuttle is coming (instead of the usual booking text).
    let carReady = null;
    if (req.body.car_ready_text && returnOf && r.type === 'pickup') carReady = textCarReady(ride.id, baseUrl(req));
    else notifyCustomer(ride.id, 'booked', baseUrl(req));
    pushNewRide(ride.id);
    if (advisorId !== req.user.id) tellAdvisor(advisorId, ride, req.user, 'booked');
    res.status(201).json({ ride: withLinks(req, ride), adjusted_to: adjusted, wait_min: adjusted ? dropoffWait() : 0, car_ready_text: carReady, return_ride: back.ride ? withLinks(req, back.ride) : null, ...(back.error ? { return_error: back.error } : {}) });
  }));

  // "Your car is ready" text, sent by the front desk on purpose (not one of the automatic texts).
  // Returns sent | no_phone | no_texting (then the desk sends it from their own phone).
  function textCarReady(rideId, base) {
    const ride = q(`${RIDE_SELECT} WHERE r.id = ?`).get(rideId);
    const to = toE164(ride.customer_phone || '');
    if (!to) return 'no_phone';
    if (!sms.configured || phonePolicy().texts !== 'dealership') return 'no_texting';
    const body = smsMessage('car_ready', ride, `${base}/t/${ride.track_token}`);
    Promise.resolve().then(() => sms.send(to, body)).then(() => smsLog(ride.id, 'car_ready', to, body, 'sent'))
      .catch((e) => { smsLog(ride.id, 'car_ready', to, body, 'failed', e.message); console.error('Text failed:', e.message); });
    return 'sent';
  }

  // "Car ready, reply READY": text a customer we dropped off that their car is done, and book the
  // pick up back only when they answer READY (or LISTO). Nothing is booked until they do.
  app.post('/api/rides/:id/ready-ask', requireRole('advisor'), (req, res) => {
    const ride = q(`${RIDE_SELECT} WHERE r.id = ?`).get(Number(req.params.id));
    if (!ride) return bad(res, 'Ride not found.', 404);
    if (ride.type !== 'dropoff' || ride.status !== 'completed') return bad(res, 'This works for customers we dropped off.');
    if (q("SELECT id FROM rides WHERE return_of = ? AND status <> 'cancelled'").get(ride.id)) return bad(res, 'A pick up is already booked to bring this customer back.');
    const to = toE164(ride.customer_phone || '');
    if (!to) return res.json({ status: 'no_phone' });
    if (!sms.configured || phonePolicy().texts !== 'dealership') return res.json({ status: 'no_texting', message: smsMessage('ready_ask', ride).replace(/Reply READY when/, 'Text us when').replace(/Responda LISTO cuando/, 'Envíenos un texto cuando') });
    const body = smsMessage('ready_ask', ride);
    // A double tap (or two people on the desk at once) asks once: no second text within 2 minutes.
    if (ride.ready_asked_at && Date.now() - new Date(ride.ready_asked_at).getTime() < 2 * 60000) return res.json({ status: 'sent', message: body, already: true });
    q('UPDATE rides SET ready_asked_at = ?, updated_at = ? WHERE id = ?').run(now(), now(), ride.id);
    Promise.resolve().then(() => sms.send(to, body)).then(() => smsLog(ride.id, 'ready_ask', to, body, 'sent'))
      .catch((e) => { smsLog(ride.id, 'ready_ask', to, body, 'failed', e.message); console.error('Text failed:', e.message); });
    ridesChanged(); live.soon('rides', 300);
    res.json({ status: 'sent', message: body });
  });
  // The drop off waiting on a READY from this phone (asked in the last day, nobody booked yet).
  function waitingForReady(phone) {
    const d = digits10(phone); if (d.length < 10) return null;
    const since = new Date(Date.now() - 24 * 3600000).toISOString();
    return q(`${RIDE_SELECT} WHERE r.ready_asked_at >= ? AND r.type = 'dropoff' AND r.customer_phone IS NOT NULL ORDER BY r.ready_asked_at DESC`).all(since)
      .find((r) => digits10(r.customer_phone) === d && !q("SELECT id FROM rides WHERE return_of = ? AND status <> 'cancelled'").get(r.id)) || null;
  }
  function bookFromReady(from, base) {
    const r = {}; for (const f of RIDE_FIELDS) r[f] = from[f] ?? null;
    Object.assign(r, { type: 'pickup', priority: 'normal', urgent_reason: null, notes: null, scheduled_at: new Date(Date.now() + 15 * 60000).toISOString() });
    const ride = insertRide(r, { source: 'customer', advisor_id: from.advisor_id, return_of: from.id });
    const to = toE164(ride.customer_phone || '');
    const body = smsMessage('ready_booked', ride, `${base}/t/${ride.track_token}`);
    if (to) Promise.resolve().then(() => sms.send(to, body)).then(() => smsLog(ride.id, 'ready_booked', to, body, 'sent'))
      .catch((e) => { smsLog(ride.id, 'ready_booked', to, body, 'failed', e.message); });
    pushNewRide(ride.id);
    if (from.advisor_id) quietly(push.notifyUsers([from.advisor_id], { title: `🚐 ${ride.customer_name.split(' ')[0]} is ready for the shuttle`, body: `They replied to "car ready". Pick up booked · ${rideLine(ride)}`, tag: `ride-${ride.id}`, url: '/advisor' }));
    ridesChanged(); scheduleOfferSweep();
    return ride;
  }

  // ---------- returning customers (faster booking) ----------
  // Type part of a phone number or name: past customers, their usual places and their last ride.
  // ---------- a customer's preferred driver (Settings → Drivers; off to start) ----------
  // Kept by the last 10 digits of their phone. When that driver is on shift and free, the
  // customer's rides are offered to them first.
  db.exec(`CREATE TABLE IF NOT EXISTS preferred_drivers (
    phone_tail TEXT PRIMARY KEY, driver_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, set_by TEXT, set_at TEXT NOT NULL)`);
  const prefTail = (p) => String(p || '').replace(/\D/g, '').slice(-10);
  const preferOn = () => getSettings().preferred_drivers === '1';
  function preferredOf(phone) {
    const t = prefTail(phone); if (!preferOn() || t.length < 7) return null;
    return q(`SELECT u.id, u.name FROM preferred_drivers p JOIN users u ON u.id = p.driver_id WHERE p.phone_tail = ? AND u.active = 1`).get(t) || null;
  }
  app.put('/api/customers/preferred', requireRole('advisor'), (req, res) => {
    if (!preferOn()) return bad(res, 'Preferred drivers are switched off (Settings → Drivers).');
    const t = prefTail((req.body || {}).phone);
    if (t.length < 7) return bad(res, 'This customer needs a phone number first.');
    const id = Number((req.body || {}).driver_id) || null;
    if (!id) { q('DELETE FROM preferred_drivers WHERE phone_tail = ?').run(t); return res.json({ prefers: null }); }
    const d = q(`SELECT u.id, u.name FROM users u WHERE u.id = ? AND u.active = 1 AND (u.role = 'driver' OR instr(',' || COALESCE(u.extra_roles, '') || ',', ',driver,') > 0)`).get(id);
    if (!d) return bad(res, 'Pick one of your drivers.');
    q('INSERT INTO preferred_drivers (phone_tail, driver_id, set_by, set_at) VALUES (?, ?, ?, ?) ON CONFLICT(phone_tail) DO UPDATE SET driver_id = excluded.driver_id, set_by = excluded.set_by, set_at = excluded.set_at').run(t, d.id, req.user.name, now());
    res.json({ prefers: { id: d.id, name: d.name } });
  });
  // Booked twice? Open rides of the same kind for the same phone within 2 hours of this time.
  app.get('/api/customers/clash', requireRole('advisor'), (req, res) => {
    const tail = String(req.query.phone || '').replace(/\D/g, '').slice(-10);
    const at = Date.parse(String(req.query.at || ''));
    const type = ['pickup', 'dropoff'].includes(req.query.type) ? req.query.type : null;
    if (tail.length < 7 || !Number.isFinite(at)) return res.json({ rides: [] });
    const rows = q(`SELECT id, type, customer_name, scheduled_at, status, customer_phone FROM rides WHERE status IN ('requested','assigned','en_route','onboard')
                    AND scheduled_at >= ? AND scheduled_at <= ? ${type ? 'AND type = ?' : ''}`)
      .all(new Date(at - 2 * 3600000).toISOString(), new Date(at + 2 * 3600000).toISOString(), ...(type ? [type] : []))
      .filter((r) => String(r.customer_phone || '').replace(/\D/g, '').slice(-10) === tail && r.id !== Number(req.query.id));
    res.json({ rides: rows.map((r) => ({ id: r.id, type: r.type, customer_name: r.customer_name, scheduled_at: r.scheduled_at, status: r.status })) });
  });

  app.get('/api/customers/lookup', requireRole('advisor'), (req, res) => {
    const raw = String(req.query.q || '').trim().slice(0, 60);
    const digits = raw.replace(/\D/g, '');
    const since = new Date(Date.now() - 2 * 365 * 86400000).toISOString();
    let rows;
    if (digits.length >= 4 && digits.length >= raw.replace(/[\s()+.-]/g, '').length - 1) {
      rows = q("SELECT * FROM rides WHERE created_at >= ? AND customer_phone IS NOT NULL AND customer_phone <> '' ORDER BY created_at DESC, id DESC LIMIT 4000").all(since)
        .filter((r) => String(r.customer_phone).replace(/\D/g, '').includes(digits));
    } else if (raw.length >= 2) {
      rows = q("SELECT * FROM rides WHERE created_at >= ? AND customer_name LIKE ? ESCAPE '\\' ORDER BY created_at DESC, id DESC LIMIT 400").all(since, `%${raw.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    } else return res.json({ customers: [] });
    const tail = (p) => String(p || '').replace(/\D/g, '').slice(-10);
    const groups = new Map();
    for (const r of rows) {
      const key = tail(r.customer_phone) || `name:${String(r.customer_name).toLowerCase().trim()}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    }
    const customers = [...groups.values()].slice(0, 8).map((list) => {
      const last = list[0]; // newest first
      const places = new Map();
      for (const r of list) {
        const k = String(r.address || '').toLowerCase().trim(); if (!k) continue;
        const p = places.get(k) || { address: r.address, lat: r.lat, lng: r.lng, n: 0 };
        p.n++; if (p.lat == null && r.lat != null) { p.lat = r.lat; p.lng = r.lng; }
        places.set(k, p);
      }
      const people = list.map((r) => r.passengers || 1).sort((a, b) => list.filter((x) => x.passengers === b).length - list.filter((x) => x.passengers === a).length)[0] || 1;
      return {
        name: last.customer_name, phone: last.customer_phone || '', email: last.customer_email || '', rides: list.length, last_at: last.scheduled_at,
        passengers: people, places: [...places.values()].sort((a, b) => b.n - a.n).slice(0, 3),
        lang: last.lang === 'es' ? 'es' : 'en', // the language of their last ride's texts: a new booking starts with it
        no_shows: list.filter((r) => r.status === 'cancelled' && /no-show/i.test(r.cancel_reason || '') && Date.parse(r.cancelled_at || r.scheduled_at) >= Date.now() - 60 * 86400000).length,
        prefers: preferredOf(last.customer_phone),
        reach_by: list.map((r) => r.reach_by).find(Boolean) || null,
        // "This will be their 10th ride!" (setting, off to start): the desk can say thanks.
        milestone: (() => { if (getSettings().customer_milestones !== '1') return null; const n = list.filter((r) => r.status === 'completed').length + 1; return [10, 25, 50, 100, 250, 500].includes(n) ? n : null; })(),
        last: { type: last.type, address: last.address, lat: last.lat, lng: last.lng, passengers: last.passengers || 1, notes: last.notes && !/^\[/.test(last.notes) ? last.notes : '' },
      };
    });
    res.json({ customers });
  });

  // ---------- BDC: the call list and the call helper ----------
  // Mark how the confirm call went: confirmed, left a message, no answer (or clear it).
  app.post('/api/rides/:id/confirm', requireRole('advisor'), (req, res) => {
    const ride = q('SELECT * FROM rides WHERE id = ?').get(Number(req.params.id)); if (!ride) return bad(res, 'Ride not found.', 404);
    const state = String((req.body || {}).state || '');
    if (!['confirmed', 'left_message', 'no_answer', 'clear'].includes(state)) return bad(res, 'Pick Confirmed, Left message or No answer.');
    if (state === 'clear') q('UPDATE rides SET confirm = NULL, confirm_at = NULL, confirm_by = NULL, updated_at = ? WHERE id = ?').run(now(), ride.id);
    else q('UPDATE rides SET confirm = ?, confirm_at = ?, confirm_by = ?, updated_at = ? WHERE id = ?').run(state, now(), req.user.id, now(), ride.id);
    ridesChanged();
    res.json({ ride: withLinks(req, q(`${RIDE_SELECT} WHERE r.id = ?`).get(ride.id)) });
  });
  // On the phone with a customer the driver is waiting for: "they're coming out" / "5 more minutes".
  app.post('/api/rides/:id/reply', requireRole('advisor'), (req, res) => {
    const ride = q('SELECT * FROM rides WHERE id = ?').get(Number(req.params.id)); if (!ride) return bad(res, 'Ride not found.', 404);
    const reply = String((req.body || {}).reply || '');
    if (!['coming', 'five_minutes'].includes(reply)) return bad(res, 'Pick coming or five minutes.');
    if (!ride.arrived_at || !['assigned', 'en_route'].includes(ride.status)) return bad(res, 'The driver isn’t there yet.', 409);
    q('UPDATE rides SET customer_reply = ?, customer_reply_at = ?, updated_at = ? WHERE id = ?').run(reply, now(), now(), ride.id);
    if (ride.driver_id) quietly(push.notifyUsers([ride.driver_id], { title: `${ride.customer_name.split(' ')[0]}: ${reply === 'coming' ? 'coming out now' : 'needs 5 more minutes'}`, body: `Told the ${req.user.team === 'bdc' ? 'BDC' : 'desk'} on the phone`, tag: `reply-${ride.id}`, url: '/driver' }));
    ridesChanged();
    res.json({ ok: true });
  });

  // ---------- BDC numbers ----------
  // Per BDC person and per day: rides booked, confirm calls made and confirmed, and how confirmed
  // rides went (no-shows) next to unconfirmed ones.
  app.get('/api/bdc/stats', requireRole('advisor'), (req, res) => {
    const isDay = (d) => !!realDay(d);
    const to = isDay(req.query.to) ? req.query.to : localDate(now());
    let from = isDay(req.query.from) ? req.query.from : localDate(new Date(Date.now() - 13 * 86400000).toISOString());
    if (from > to) from = to;
    if (daysBetween(from, to) > MAX_REPORT_DAYS) return bad(res, 'Pick up to a year at a time.');
    const lo = localMidnight(from, tz()).toISOString(); const hi = localMidnight(nextDay(to), tz()).toISOString();
    const people = q("SELECT id, name, team, role FROM users WHERE active = 1 AND (team = 'bdc' OR role = 'admin' OR role = 'advisor')").all();
    const name = new Map(people.map((p) => [p.id, p.name]));
    const booked = q('SELECT id, booked_by, advisor_id, created_at FROM rides WHERE created_at >= ? AND created_at < ? AND source = \'advisor\'').all(lo, hi);
    const calls = q('SELECT id, confirm, confirm_by, confirm_at, status, cancel_reason, scheduled_at FROM rides WHERE confirm_at >= ? AND confirm_at < ?').all(lo, hi);
    const ran = q("SELECT confirm, status, cancel_reason FROM rides WHERE scheduled_at >= ? AND scheduled_at < ? AND status IN ('completed','cancelled')").all(lo, hi);
    const noShow = (r) => r.status === 'cancelled' && /no-show/i.test(r.cancel_reason || '');
    const dayOf = (iso) => localDate(iso);
    const byPerson = new Map(); const byDay = new Map();
    const P = (id) => { if (!byPerson.has(id)) byPerson.set(id, { id, name: id ? (name.get(id) || 'Former staff') : 'Customer (texted YES)', booked: 0, calls: 0, confirmed: 0, left_message: 0, no_answer: 0 }); return byPerson.get(id); };
    const D = (d) => { if (!byDay.has(d)) byDay.set(d, { day: d, booked: 0, calls: 0, confirmed: 0 }); return byDay.get(d); };
    for (const r of booked) { const who = r.booked_by || r.advisor_id; P(who).booked++; D(dayOf(r.created_at)).booked++; }
    for (const r of calls) { const p = P(r.confirm_by || 0); p.calls++; p[r.confirm]++; const d = D(dayOf(r.confirm_at)); d.calls++; if (r.confirm === 'confirmed') d.confirmed++; }
    const conf = ran.filter((r) => r.confirm === 'confirmed'); const unconf = ran.filter((r) => r.confirm !== 'confirmed');
    const people_ = [...byPerson.values()].filter((p) => p.booked || p.calls).sort((a, b) => (b.booked + b.calls) - (a.booked + a.calls));
    const days = []; for (let d = from; d <= to; d = nextDay(d)) days.push(byDay.get(d) || { day: d, booked: 0, calls: 0, confirmed: 0 });
    const out = {
      from, to, people: people_, days,
      totals: { booked: booked.length, calls: calls.length, confirmed: calls.filter((r) => r.confirm === 'confirmed').length,
        confirmed_rides: conf.length, confirmed_no_shows: conf.filter(noShow).length, other_rides: unconf.length, other_no_shows: unconf.filter(noShow).length },
    };
    if (req.query.csv) {
      const cell = (v) => `"${String(v ?? '').replace(/"/g, '""').replace(/^([=+\-@])/, "'$1")}"`;
      const rows = req.query.csv === 'days' ? [['Day', 'Rides booked', 'Confirm calls', 'Confirmed'], ...days.map((d) => [d.day, d.booked, d.calls, d.confirmed])]
        : [['Person', 'Rides booked', 'Confirm calls', 'Confirmed', 'Left message', 'No answer'], ...people_.map((p) => [p.name, p.booked, p.calls, p.confirmed, p.left_message, p.no_answer])];
      return res.type('text/csv').set('Content-Disposition', `attachment; filename="bdc-${req.query.csv === 'days' ? 'days' : 'people'}-${from}-to-${to}.csv"`).send(rows.map((r) => r.map(cell).join(',')).join('\r\n'));
    }
    res.json(out);
  });

  // ---------- quick texts and the text history on a ride ----------
  const QUICK_DEFAULT = ['I’m on my way.', 'I’m about 5 minutes away.', 'I’m here, out front.', 'Your car is ready! Let us know when you’d like a ride back.', 'Sorry, we’re running about 10 minutes late.'];
  // The same, for customers who get their texts in Spanish (usted, like the automatic texts).
  const QUICK_DEFAULT_ES = ['Voy en camino.', 'Llego en unos 5 minutos.', 'Ya llegué, estoy afuera.', '¡Su carro está listo! Avísenos cuando quiera su viaje de regreso.', 'Disculpe, vamos unos 10 minutos tarde.'];
  const savedList = (key, dflt) => { try { const v = JSON.parse(getSettings()[key] || 'null'); return Array.isArray(v) && v.length ? v : dflt; } catch { return dflt; } };
  const quickTexts = () => savedList('quick_texts', QUICK_DEFAULT);
  const quickTextsEs = () => savedList('quick_texts_es', QUICK_DEFAULT_ES);
  app.get('/api/quick-texts', requireRole('driver', 'advisor'), (req, res) => res.json({ texts: quickTexts(), texts_es: quickTextsEs() }));
  app.put('/api/quick-texts', requireRole('admin'), (req, res) => {
    const clean = (v) => (Array.isArray(v) ? v : []).filter((t) => typeof t === 'string').map((t) => str(t, 160)).filter(Boolean).slice(0, 10);
    const b = req.body || {};
    if (b.texts !== undefined || b.texts_es === undefined) { const list = clean(b.texts); setSetting('quick_texts', JSON.stringify(list.length ? list : QUICK_DEFAULT)); } // each list changes only when it's sent
    if (req.body && req.body.texts_es !== undefined) { const es = clean(req.body.texts_es); setSetting('quick_texts_es', JSON.stringify(es.length ? es : QUICK_DEFAULT_ES)); }
    res.json({ texts: quickTexts(), texts_es: quickTextsEs() });
  });
  // Every text on a ride, both ways: the automatic ones, the staff's, and the customer's replies.
  app.get('/api/rides/:id/texts', requireRole('driver', 'advisor'), (req, res) => {
    const ride = q('SELECT id, customer_name, customer_phone, driver_id FROM rides WHERE id = ?').get(Number(req.params.id));
    if (!ride) return bad(res, 'Ride not found.', 404);
    if (!canAct(req.user, 'advisor') && ride.driver_id !== req.user.id) return bad(res, 'That ride isn’t yours.', 403);
    const label = { booked: 'Booking text', en_route: 'On the way', arrived: 'Driver is here', cancelled: 'Cancelled', car_ready: 'Car ready', ready_ask: 'Car ready, reply READY', ready_booked: 'Booked from READY', staff: 'From staff', 'incoming-text': 'Customer' };
    const texts = q("SELECT event, body, status, error, created_at FROM sms_log WHERE ride_id = ? AND event NOT IN ('call', 'incoming-call', 'test', 'test-call') ORDER BY id").all(ride.id)
      .map((t) => ({ from: t.event === 'incoming-text' ? 'customer' : 'us', kind: label[t.event] || t.event, body: t.body, ok: t.status === 'sent', error: t.status === 'sent' ? null : (t.error || t.status), at: /Z$/.test(t.created_at) ? t.created_at : `${String(t.created_at).replace(' ', 'T')}Z` }));
    res.json({ texts, can_send: phonePolicy().texts === 'dealership' && sms.configured });
  });

  app.patch('/api/rides/:id', requireRole(), atomic((req, res) => {
    const ride = q('SELECT * FROM rides WHERE id = ?').get(Number(req.params.id));
    if (!ride) return bad(res, 'Ride not found.', 404);
    const b = req.body; const role = req.user.role;
    const updates = {}; let movedTo = null;

    // Details: advisors/admins can edit.
    if (role !== 'driver' && RIDE_FIELDS.some((f) => b[f] !== undefined)) {
      const { r, error } = cleanRide(b, ride, { byAdmin: role === 'admin' });
      if (error) return bad(res, error);
      for (const f of RIDE_FIELDS) updates[f] = r[f];
    }

    // Drivers move a ride forward only: on the way, on board, done (or cancel it as a no-show).
    // A finished ride stays finished: a tap saved offline and sent late can't reopen it.
    if (role === 'driver' && b.status !== undefined) {
      if (b.status === ride.status && b.driver_id === undefined) return res.json({ ride: withLinks(req, q(`${RIDE_SELECT} WHERE r.id = ?`).get(ride.id)) }); // already so
      if (['completed', 'cancelled'].includes(ride.status)) return bad(res, `This ride is already ${ride.status === 'completed' ? 'done' : 'cancelled'}. Ask the desk if it needs changing.`, 409);
      if (!['en_route', 'onboard', 'completed', 'cancelled'].includes(b.status)) return bad(res, 'Take the ride or give it back instead.');
    }
    if (role === 'driver' && b.driver_id === null && ride.status === 'onboard') {
      return bad(res, 'The customer is on board. Finish the ride first, or ask the desk to move it to another driver.', 409);
    }

    // Assignment.
    if (b.driver_id !== undefined) {
      if (role === 'driver') {
        // A driver can claim an unassigned ride, or release their own.
        if (b.driver_id === req.user.id && !ride.driver_id) updates.driver_id = req.user.id;
        else if (b.driver_id === null && ride.driver_id === req.user.id) updates.driver_id = null;
        else return bad(res, 'That ride belongs to another driver.', 403);
      } else {
        const id = num(b.driver_id) || null; // 0, false or blank means "no driver"
        if (id && !q(`SELECT id FROM users WHERE id = ? AND ${IS_DRIVER('users')} AND active = 1`).get(id)) return bad(res, 'Driver not found.');
        updates.driver_id = id;
      }
      if (updates.driver_id) {
        const d = q('SELECT vehicle_id FROM users WHERE id = ?').get(updates.driver_id);
        updates.vehicle_id = d.vehicle_id;
        if (ride.status === 'requested') updates.status = 'assigned';
      } else {
        updates.vehicle_id = null;
        if (['assigned', 'en_route'].includes(ride.status)) updates.status = 'requested';
      }
      if (updates.driver_id !== ride.driver_id) { updates.arrived_at = null; updates.customer_reply = null; updates.customer_reply_at = null; }
    }
    if (b.advisor_id !== undefined && b.advisor_id !== '' && role !== 'driver') { // move the customer to another advisor
      const a = serviceAdvisor(num(b.advisor_id));
      if (!a) return bad(res, 'Pick a service advisor from the list.');
      if (a.id !== ride.advisor_id) { updates.advisor_id = a.id; movedTo = a.id; }
    }
    if (b.vehicle_id !== undefined && role !== 'driver') {
      const vid = num(b.vehicle_id) || null;
      if (vid && !q('SELECT id FROM vehicles WHERE id = ?').get(vid)) return bad(res, 'Vehicle not found.');
      updates.vehicle_id = vid;
    }
    if (b.no_return !== undefined && role !== 'driver') updates.no_return = b.no_return ? 1 : 0;

    // Status.
    if (b.status !== undefined) {
      if (!RIDE_STATUSES.includes(b.status)) return bad(res, 'Bad status.');
      if (role === 'driver' && ride.driver_id !== req.user.id && updates.driver_id !== req.user.id) {
        return bad(res, 'Claim this ride before updating it.', 403);
      }
      if (b.status === 'cancelled') {
        if (['completed', 'cancelled'].includes(ride.status)) return bad(res, `This ride is already ${ride.status}.`);
        const reason = str(b.cancel_reason, 500);
        if (!reason || reason.length < 3) return bad(res, 'Please give a reason for cancelling.');
        updates.cancel_reason = reason;
        updates.cancelled_by = req.user.id;
        updates.cancelled_at = now();
      } else if (ride.status === 'cancelled') {
        // Re-opening a cancelled ride clears the cancellation.
        updates.cancel_reason = null; updates.cancelled_by = null; updates.cancelled_at = null;
      }
      updates.status = b.status;
      updates.completed_at = b.status === 'completed' ? now() : null;
      // Timestamps for the reports (kept from the first time each step happened).
      if (b.status === 'en_route' && !ride.en_route_at) updates.en_route_at = now();
      if (b.status === 'onboard' && !ride.onboard_at) updates.onboard_at = now();
      if (['en_route', 'onboard', 'completed'].includes(b.status) && !ride.driver_id && !updates.driver_id && (role === 'driver' || (canAct(req.user, 'driver') && req.user.on_duty))) {
        updates.driver_id = req.user.id;
      }
    }

    const keys = Object.keys(updates);
    if (!keys.length) return bad(res, 'Nothing to update.');
    q(`UPDATE rides SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
      .run(...keys.map((k) => updates[k] ?? null), now(), ride.id);
    if (updates.status && updates.status !== ride.status && ['en_route', 'cancelled'].includes(updates.status)) {
      notifyCustomer(ride.id, updates.status, baseUrl(req));
    }
    // Tell the driver when someone else gives them a ride, or cancels one of theirs.
    const after = q('SELECT * FROM rides WHERE id = ?').get(ride.id);
    if (after.driver_id && after.driver_id !== ride.driver_id && after.driver_id !== req.user.id) {
      quietly(push.notifyUsers([after.driver_id], { title: '🚐 Ride assigned to you', body: rideLine(after), tag: `ride-${after.id}` }));
    }
    if (updates.status === 'cancelled' && ride.status !== 'cancelled' && ride.driver_id && ride.driver_id !== req.user.id) {
      quietly(push.notifyUsers([ride.driver_id], { title: '❌ Ride cancelled', body: `${rideLine(after)}${after.cancel_reason ? ` — ${after.cancel_reason}` : ''}`, tag: `ride-${after.id}` }));
    }
    if (movedTo && movedTo !== req.user.id) tellAdvisor(movedTo, after, req.user, 'moved');
    scheduleOfferSweep(); // a driver may be free now, or a ride may need someone again
    stampPlace(ride.id);
    res.json({ ride: withLinks(req, q(`${RIDE_SELECT} WHERE r.id = ?`).get(ride.id)) });
  }));

  // Rides left open more than a day past their time (nobody tapped Done or Cancel). A manager closes them in one go:
  // rides that got going (on the way or on board) are marked done, with no finish time so they don't skew ride times;
  // rides that never started are cancelled. Customers aren't texted: these are old.
  const STALE_MS = 24 * 3600000;
  // ids: the rides a manager ticked, or null for every stale ride (the nightly clean-up).
  function closeStale(ids, byUserId, reason) {
    const cutoff = new Date(Date.now() - STALE_MS).toISOString();
    const rows = (ids ? q(`SELECT id, status, scheduled_at FROM rides WHERE id IN (${ids.map(() => '?').join(',')})
      AND status IN ('requested','assigned','en_route','onboard')`).all(...ids)
      : q("SELECT id, status, scheduled_at FROM rides WHERE status IN ('requested','assigned','en_route','onboard') AND scheduled_at < ?").all(cutoff))
      .filter((r) => r.scheduled_at < cutoff);
    const at = now(); let done = 0; let cancelled = 0;
    for (const r of rows) {
      if (['en_route', 'onboard'].includes(r.status)) {
        q("UPDATE rides SET status = 'completed', completed_at = NULL, updated_at = ? WHERE id = ?").run(at, r.id); done++;
      } else {
        q("UPDATE rides SET status = 'cancelled', cancel_reason = ?, cancelled_by = ?, cancelled_at = ?, updated_at = ? WHERE id = ?").run(reason, byUserId || null, at, at, r.id); cancelled++;
      }
    }
    if (rows.length) scheduleOfferSweep();
    return { closed: rows.length, done, cancelled };
  }
  app.post('/api/rides/close-stale', requireRole('admin'), (req, res) => {
    const ids = (Array.isArray(req.body && req.body.ids) ? req.body.ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 500);
    if (!ids.length) return bad(res, 'Pick the rides to close.');
    res.json({ ok: true, ...closeStale(ids, req.user.id, 'Left open: closed by a manager') }); // open pages hear about it on their own (see the live updates above)
  });

  // "Sent a rideshare instead": the van was full, or it was after hours, so the desk booked an Uber, Lyft
  // or taxi. The ride is done (the customer got their ride), no driver, with what it cost for Reports.
  const RIDESHARE = { uber: 'Uber', lyft: 'Lyft', taxi: 'Taxi', other: 'Other' };
  const fare = (v) => { if (v === undefined || v === null || v === '') return { cost: null }; const n = Number(v); return n >= 0 && n <= 1000 ? { cost: Math.round(n * 100) / 100 } : { error: 'That fare doesn’t look right ($0 to $1,000).' }; };
  app.post('/api/rides/:id/rideshare', requireRole('advisor'), atomic((req, res) => {
    const ride = q('SELECT * FROM rides WHERE id = ?').get(Number(req.params.id));
    if (!ride) return bad(res, 'Ride not found.', 404);
    if (!['requested', 'assigned', 'en_route'].includes(ride.status)) return bad(res, ride.status === 'onboard' ? 'The customer is already in the shuttle.' : 'This ride is already finished.', 409);
    const b = req.body || {};
    const service = Object.hasOwn(RIDESHARE, b.service) ? b.service : null;
    if (!service) return bad(res, 'Pick Uber, Lyft, taxi or other.');
    const { cost, error } = fare(b.cost); if (error) return bad(res, error);
    const note = str(b.note, 200);
    const at = now();
    const line = `[${fmtWhen(at)}] Sent by ${RIDESHARE[service]}${cost != null ? ` ($${cost.toFixed(2)})` : ''}${note ? `: ${note}` : ''}`;
    q(`UPDATE rides SET status = 'completed', completed_at = ?, driver_id = NULL, rideshare = ?, rideshare_cost = ?, rideshare_by = ?,
       notes = CASE WHEN notes IS NULL OR notes = '' THEN ? ELSE notes || char(10) || ? END, updated_at = ? WHERE id = ?`)
      .run(at, service, cost, req.user.id, line, line, at, ride.id);
    q("UPDATE ride_offers SET status = 'expired' WHERE ride_id = ? AND status = 'pending'").run(ride.id);
    if (ride.driver_id && ride.driver_id !== req.user.id) quietly(push.notifyUsers([ride.driver_id], { title: `🚗 ${String(ride.customer_name).split(' ')[0]} is going by ${RIDESHARE[service]}`, body: 'The desk took this ride off your list.', tag: `ride-${ride.id}` }));
    scheduleOfferSweep();
    res.json({ ride: withLinks(req, q(`${RIDE_SELECT} WHERE r.id = ?`).get(ride.id)) });
  }));
  // Fix the fare later (the receipt came in after).
  app.patch('/api/rides/:id/rideshare', requireRole('advisor'), (req, res) => {
    const ride = q('SELECT * FROM rides WHERE id = ? AND rideshare IS NOT NULL').get(Number(req.params.id));
    if (!ride) return bad(res, 'Ride not found.', 404);
    const { cost, error } = fare((req.body || {}).cost); if (error) return bad(res, error);
    q('UPDATE rides SET rideshare_cost = ?, updated_at = ? WHERE id = ?').run(cost, now(), ride.id);
    res.json({ ride: withLinks(req, q(`${RIDE_SELECT} WHERE r.id = ?`).get(ride.id)) });
  });

  // Photos on a ride (the driver's): damage a rider caused, a lost item, the customer's car if they drive it.
  // Up to 6 a ride; staff see them on the ride, and they go with the customer's details overnight.
  const RIDE_PHOTO = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;
  app.post('/api/driver/rides/:id/photos', requireRole('driver'), (req, res) => {
    const ride = q('SELECT id, driver_id, cleared_at FROM rides WHERE id = ?').get(Number(req.params.id));
    if (!ride || ride.cleared_at) return bad(res, 'Ride not found.', 404);
    if (ride.driver_id !== req.user.id && req.user.role !== 'admin') return bad(res, 'Only the ride’s driver can add photos.', 403);
    const photo = (req.body || {}).photo;
    if (typeof photo !== 'string' || !RIDE_PHOTO.test(photo) || photo.length > 2_800_000) return bad(res, 'That photo didn’t come through. Try again.');
    if (q('SELECT COUNT(*) AS n FROM ride_photos WHERE ride_id = ?').get(ride.id).n >= 6) return bad(res, 'Up to 6 photos a ride.');
    q('INSERT INTO ride_photos (ride_id, driver_id, data, created_at) VALUES (?, ?, ?, ?)').run(ride.id, req.user.id, photo, now());
    ridesChanged(); live.soon('rides', 300);
    res.status(201).json({ photos: q('SELECT id, created_at FROM ride_photos WHERE ride_id = ? ORDER BY id').all(ride.id) });
  });
  app.get('/api/rides/:id/photos', requireRole(), (req, res) => {
    const ride = q('SELECT id, driver_id FROM rides WHERE id = ?').get(Number(req.params.id));
    if (!ride) return bad(res, 'Ride not found.', 404);
    if (req.user.role === 'driver' && ride.driver_id !== req.user.id) return bad(res, 'Not allowed.', 403);
    res.json({ photos: q('SELECT id, created_at FROM ride_photos WHERE ride_id = ? ORDER BY id').all(ride.id) });
  });
  app.get('/api/ride-photos/:id', requireRole(), (req, res) => {
    const p = q('SELECT p.data, r.driver_id FROM ride_photos p JOIN rides r ON r.id = p.ride_id WHERE p.id = ?').get(Number(req.params.id));
    if (!p) return res.status(404).end();
    if (req.user.role === 'driver' && p.driver_id !== req.user.id) return res.status(403).end();
    const m = /^data:([^;]+);base64,(.*)$/s.exec(p.data);
    res.type(m[1]).set('Cache-Control', 'private, max-age=86400').send(Buffer.from(m[2], 'base64'));
  });
  // The nightly clean-up (a manager turns it on): once a night, in the first minutes after midnight (or the first
  // minute the server is up before 6am). Turning it on during the day waits for that night.
  const staleNightly = (() => {
    const LAST = 'auto_close_last';
    return { tick(at = new Date()) {
      const s = getSettings();
      if (s.auto_close_stale !== '1') return null;
      const today = localDate(at.toISOString());
      const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz(), hour: '2-digit', hourCycle: 'h23' }).format(at));
      if (s[LAST] === today || hour >= 6) return null;
      q("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(LAST, today);
      const r = closeStale(null, null, 'Left open: closed automatically overnight');
      if (r.closed) { ridesChanged(); live.soon('rides', 300); console.log(new Date().toLocaleString(), `[rides] Closed ${r.closed} ride(s) left open (${r.done} done, ${r.cancelled} cancelled).`); }
      return r;
    } };
  })();
  app.locals.closeStaleNightly = staleNightly.tick;

  // Reminder text about an hour before a ride (Settings → Automatic customer texts). Only for rides
  // booked at least 3 hours ahead (a ride booked this morning doesn't need one), and not when the BDC
  // already called about it. Replying YES confirms it, like the BDC's own confirm text.
  function rideReminders(at = new Date()) {
    const s = getSettings();
    if (s.sms_reminder !== '1' || !sms.configured) return 0;
    const base = String(s.link_base || opts.publicUrl || s.site_url || process.env.PUBLIC_URL || publicBase || '').trim().replace(/\/+$/, '');
    if (!base) return 0;
    const t = at.getTime(); const iso = (ms) => new Date(ms).toISOString();
    const due = q(`SELECT id, created_at, scheduled_at FROM rides WHERE status IN ('requested','assigned') AND reminded_at IS NULL AND confirm IS NULL
                   AND customer_phone IS NOT NULL AND customer_phone != '' AND scheduled_at >= ? AND scheduled_at <= ?`).all(iso(t + 45 * 60000), iso(t + 65 * 60000))
      .filter((r) => new Date(String(r.created_at).replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(r.created_at) ? '' : 'Z')).getTime() <= new Date(r.scheduled_at).getTime() - 3 * 3600000);
    for (const r of due) {
      q('UPDATE rides SET reminded_at = ? WHERE id = ?').run(now(), r.id); // marked first: never twice, even if the text fails
      notifyCustomer(r.id, 'reminder', base);
    }
    return due.length;
  }
  app.locals.rideReminders = rideReminders;

  app.delete('/api/rides/:id', requireRole('admin'), (req, res) => {
    q('DELETE FROM rides WHERE id = ?').run(Number(req.params.id));
    res.json({ ok: true });
  });

  // ---------- public: customer requests + tracking ----------
  app.get('/api/public/info', (req, res) => {
    const s = getSettings();
    res.json({
      dealer_name: s.dealer_name, dealer_address: s.dealer_address, dealer_phone: contactPhone(),
      dealer_lat: Number(s.dealer_lat), dealer_lng: Number(s.dealer_lng), public_requests: s.public_requests === '1',
      service_radius_mi: serviceRadius(), dropoff_wait_min: dropoffWait(),
      customer_actions: s.customer_actions !== '0', // the tracking link lets them change or cancel
      ...publicExtras(),
    });
  });
  // What the booking page shows and asks for the small-operator parts that are switched on.
  function publicExtras() {
    const s = getSettings(); const out = { accessible: featureOn('accessible'), flights: featureOn('flights'), returns: featureOn('returns') };
    out.closed_days = closedDays().filter((d) => d.date <= localDate(new Date(Date.now() + 120 * 86400000).toISOString()));
    if (featureOn('hours')) {
      const k = kioskConfig();
      Object.assign(out, { hours: { days: k.pick_days, open: k.pick_open, close: k.pick_close, by_day: k.pick_days.map((d) => ({ day: d, ...k.pick_hours[d] })) }, paused: s.shuttle_paused === '1',
        paused_note: s.paused_note || '', paused_note_es: s.paused_note_es || '', who_rides: s.who_rides || '', who_rides_es: s.who_rides_es || '', qualify_ask: s.qualify_ask === '1' && !!s.who_rides });
    }
    return out;
  }
  const shuttlePaused = () => featureOn('hours') && getSettings().shuttle_paused === '1';
  function pausedMessage(es) {
    const s = getSettings(); const note = es ? (s.paused_note_es || s.paused_note) : s.paused_note; const phone = contactPhone();
    return es ? `El shuttle está en pausa por ahora.${note ? ` ${note}` : ''}${phone ? ` Llámenos al ${phone}.` : ''}`
      : `The shuttle is paused right now.${note ? ` ${note}` : ''}${phone ? ` Please call us at ${phone}.` : ''}`;
  }
  // ---------- closed days (holidays, inventory days): set in Settings → Rides ----------
  // [{ date: 'YYYY-MM-DD', note, note_es }], days already past dropped. Customers can't book on them;
  // the staff are warned but can still book (an owner's car, a regular who called ahead).
  const DAY_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
  function closedDays() {
    let list = []; try { list = JSON.parse(getSettings().closed_days || '[]'); } catch { list = []; }
    const today = localDate(new Date().toISOString());
    return (Array.isArray(list) ? list : []).filter((d) => d && DAY_RE.test(d.date) && d.date >= today).sort((a, b) => (a.date < b.date ? -1 : 1));
  }
  // A day with short hours (open/close set) is only "closed" outside those hours.
  const hmIn = (t) => new Intl.DateTimeFormat('en-GB', { timeZone: tz(), hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(t));
  const closedOn = (iso) => {
    const t = Date.parse(iso); if (!Number.isFinite(t)) return null;
    const day = localDate(new Date(t).toISOString()); const all = closedDays().filter((x) => x.date === day); if (!all.length) return null;
    const d = all.find((x) => !x.open) || all[0]; // "no shuttle today" wins over short hours
    if (d.open && d.close) { const hm = hmIn(t); if (hm >= d.open && hm <= d.close) return null; }
    return d;
  };
  const clock12 = (hm, es) => { const [h, m] = hm.split(':').map(Number); return es ? `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'a.m.' : 'p.m.'}` : `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`; };
  function closedMessage(d, es) {
    const day = new Date(`${d.date}T12:00:00Z`).toLocaleDateString(es ? 'es-US' : 'en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
    const note = es ? (d.note_es || d.note) : d.note; const phone = contactPhone();
    if (d.open && d.close) {
      return es ? `El ${day} el shuttle funciona solo de ${clock12(d.open, true)} a ${clock12(d.close, true)}.${note ? ` ${note}` : ''} Elija una hora en ese horario${phone ? ` o llámenos al ${phone}` : ''}.`
        : `On ${day} the shuttle only runs from ${clock12(d.open)} to ${clock12(d.close)}.${note ? ` ${note}` : ''} Please pick a time in those hours${phone ? ` or call us at ${phone}` : ''}.`;
    }
    return es ? `El shuttle no funciona el ${day}.${note ? ` ${note}` : ''} Elija otro día${phone ? ` o llámenos al ${phone}` : ''}.`
      : `The shuttle isn't running on ${day}.${note ? ` ${note}` : ''} Please pick another day${phone ? ` or call us at ${phone}` : ''}.`;
  }
  app.locals.closedOn = closedOn;
  app.get('/api/closed-days/holidays', requireRole('admin'), (req, res) => {
    const have = new Set(closedDays().map((d) => d.date));
    res.json({ holidays: require('./holidays').upcoming(localDate(new Date().toISOString())).map((h) => ({ ...h, already: have.has(h.date) })) });
  });
  app.put('/api/closed-days', requireRole('admin'), (req, res) => {
    const list = (req.body || {}).days;
    if (!Array.isArray(list) || list.length > 60) return bad(res, 'Send up to 60 closed days.');
    const today = localDate(new Date().toISOString()); const seen = new Set(); const out = [];
    for (const d of list) {
      if (!d || typeof d !== 'object' || typeof d.date !== 'string' || !DAY_RE.test(d.date) || (new Date(`${d.date}T12:00:00Z`).toISOString() || '').slice(0, 10) !== d.date) return bad(res, 'Pick each day from the calendar.');
      if (d.date < today || seen.has(d.date)) continue; seen.add(d.date);
      const clean = (v) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, 120) : '');
      const HM = /^([01]\d|2[0-3]):[0-5]\d$/; const hours = d.open || d.close;
      if (hours && (!HM.test(String(d.open || '')) || !HM.test(String(d.close || '')) || d.open >= d.close)) return bad(res, 'For short hours, pick a start time before the end time.');
      out.push({ date: d.date, note: clean(d.note), note_es: clean(d.note_es), ...(hours ? { open: d.open, close: d.close } : {}) });
    }
    out.sort((a, b) => (a.date < b.date ? -1 : 1));
    setSetting('closed_days', JSON.stringify(out)); logClosedDays(out, req.user.name || req.user.email);
    res.json({ days: out });
  });
  // "Ride back on a later day": the return ride, booked with the first one. The ride back goes the
  // other way (a drop off at the airport comes back as a pick up there) and remembers the first ride.
  function bookReturn(first, b, extra) {
    if (!featureOn('returns') || !b || !b.return_at) return { ride: null };
    const es = first.lang === 'es';
    const at = new Date(String(b.return_at));
    if (Number.isNaN(at.getTime())) return { error: es ? 'Elija la fecha y hora del regreso.' : 'Pick the date and time for the ride back.' };
    if (at <= new Date(first.scheduled_at)) return { error: es ? 'El regreso tiene que ser después del primer viaje.' : 'The ride back has to be after the first ride.' };
    const r = {}; for (const f of RIDE_FIELDS) r[f] = first[f] ?? null;
    const back = { type: first.type === 'pickup' ? 'dropoff' : 'pickup', scheduled_at: at.toISOString(), notes: null, priority: 'normal', urgent_reason: null,
      flight: b.return_flight !== undefined ? b.return_flight : null };
    if (b.return_address) Object.assign(back, { address: b.return_address, lat: b.return_lat ?? null, lng: b.return_lng ?? null });
    const { r: clean, error } = cleanRide({ ...r, ...back, lang: first.lang }, {}, { forCustomer: extra.source === 'customer' });
    if (error) return { error };
    // A ride back days away isn't moved by the drop-off wait.
    return { ride: insertRide(clean, { ...extra, return_of: first.id }) };
  }

  // ---------- logo (Branded look) ----------
  // Stored in the database so it's included in backups. SVGs are served so they can't run
  // scripts even if opened directly.
  const LOGO_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/svg+xml': 'svg' };
  const setSetting = (k, v) => q('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);
  // Two logos: one for the dark header and banners, and (optional) one for light backgrounds
  // such as the sign-in card. Without the light one, the main logo is used there too.
  const LOGO_SLOTS = { logo: 'brand_logo', 'logo-light': 'brand_logo_light' };
  app.get('/brand/logo-light', (req, res) => {
    const logo = q("SELECT value FROM settings WHERE key = 'brand_logo_light'").get()?.value || '';
    const m = /^data:([a-z/+]+);base64,(.+)$/.exec(logo);
    if (!m || !LOGO_TYPES[m[1]]) return res.status(404).end();
    res.set({ 'Content-Type': m[1], 'Cache-Control': 'public, max-age=31536000, immutable',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox", 'X-Content-Type-Options': 'nosniff' });
    res.send(Buffer.from(m[2], 'base64'));
  });
  app.get('/brand/logo', (req, res) => {
    const logo = q("SELECT value FROM settings WHERE key = 'brand_logo'").get()?.value || '';
    const m = /^data:([a-z/+]+);base64,(.+)$/.exec(logo);
    if (!m || !LOGO_TYPES[m[1]]) return res.status(404).end();
    res.set({ 'Content-Type': m[1], 'Cache-Control': 'public, max-age=31536000, immutable',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox", 'X-Content-Type-Options': 'nosniff' });
    res.send(Buffer.from(m[2], 'base64'));
  });
  app.post('/api/brand/:slot', onlyIf('slot', ['logo', 'logo-light']), requireRole('admin'), express.json({ limit: '900kb' }), (req, res) => {
    const key = LOGO_SLOTS[req.params.slot];
    const m = /^data:([a-z/+]+);base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body.data || ''));
    if (!m || !LOGO_TYPES[m[1]]) return bad(res, 'Upload a PNG, JPG, WebP or SVG image.');
    const bytes = Buffer.from(m[2], 'base64');
    if (bytes.length > 600 * 1024) return bad(res, 'That image is too big. Keep the logo under 600 KB.');
    if (m[1] === 'image/svg+xml' && !/<svg[\s>]/i.test(bytes.toString('utf8'))) return bad(res, "That file isn't an SVG image.");
    setSetting(key, `data:${m[1]};base64,${m[2]}`);
    setSetting(`${key}_v`, Date.now().toString(36));
    res.json({ settings: shareableSettings() });
  });
  app.delete('/api/brand/:slot', onlyIf('slot', ['logo', 'logo-light']), requireRole('admin'), (req, res) => {
    const key = LOGO_SLOTS[req.params.slot];
    q('DELETE FROM settings WHERE key IN (?, ?)').run(key, `${key}_v`);
    res.json({ settings: shareableSettings() });
  });
  // App icon: the browser tab, phones' home screens and notifications. The admin page makes
  // square PNGs at each size from any picture; without one, the shuttle icon is used.
  const ICON_SIZES = { 512: 'icon-512.png', 192: 'icon-192.png', 180: 'apple-touch-icon.png' };
  const dataImage = (v, types) => { const m = /^data:([a-z/+]+);base64,([A-Za-z0-9+/=]+)$/.exec(String(v || '')); return m && types.includes(m[1]) ? { type: m[1], bytes: Buffer.from(m[2], 'base64') } : null; };
  const isPng = (b) => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
  const isJpeg = (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8;
  app.get('/brand/icon-:size.png', (req, res) => {
    const size = Number(req.params.size); if (!ICON_SIZES[size]) return res.status(404).end();
    const img = dataImage(getSettings()[`brand_icon_${size}`], ['image/png']);
    if (!img) return res.set('Cache-Control', 'public, max-age=3600').sendFile(path.join(pub, 'icons', ICON_SIZES[size]));
    res.set({ 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' }).send(img.bytes);
  });
  app.post('/api/brand/icon', requireRole('admin'), express.json({ limit: '1500kb' }), (req, res) => {
    const imgs = {};
    for (const size of Object.keys(ICON_SIZES)) {
      const img = dataImage(req.body && req.body[`i${size}`], ['image/png']);
      if (!img || !isPng(img.bytes)) return bad(res, 'Pick a picture for the icon (PNG, JPG or WebP).');
      if (img.bytes.length > 500 * 1024) return bad(res, 'That picture is too detailed for an icon. Try a simpler one.');
      imgs[size] = img;
    }
    for (const [size, img] of Object.entries(imgs)) setSetting(`brand_icon_${size}`, `data:image/png;base64,${img.bytes.toString('base64')}`);
    setSetting('brand_icon_v', Date.now().toString(36));
    res.json({ settings: shareableSettings() });
  });
  app.delete('/api/brand/icon', requireRole('admin'), (req, res) => {
    q("DELETE FROM settings WHERE key IN ('brand_icon_512', 'brand_icon_192', 'brand_icon_180', 'brand_icon_v')").run();
    res.json({ settings: shareableSettings() });
  });
  // Banner picture: behind the name on the sign-in page and the customer pages.
  app.get('/brand/banner.jpg', (req, res) => {
    const img = dataImage(getSettings().brand_banner, ['image/jpeg']);
    if (!img) return res.status(404).end();
    res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' }).send(img.bytes);
  });
  // Where to wait: a photo of the spot where customers wait for the shuttle at the business.
  app.get('/brand/wait.jpg', (req, res) => {
    const img = dataImage(getSettings().wait_photo, ['image/jpeg']);
    if (!img) return res.status(404).end();
    res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' }).send(img.bytes);
  });
  app.post('/api/brand/wait-photo', requireRole('admin'), express.json({ limit: '1500kb' }), (req, res) => {
    const img = dataImage(req.body && req.body.data, ['image/jpeg']);
    if (!img || !isJpeg(img.bytes)) return bad(res, 'Pick a photo (JPG, PNG or WebP).');
    if (img.bytes.length > 900 * 1024) return bad(res, 'That photo is too big. Try a smaller one.');
    setSetting('wait_photo', `data:image/jpeg;base64,${img.bytes.toString('base64')}`);
    setSetting('wait_photo_v', Date.now().toString(36));
    res.json({ settings: shareableSettings() });
  });
  app.delete('/api/brand/wait-photo', requireRole('admin'), (req, res) => {
    q("DELETE FROM settings WHERE key IN ('wait_photo', 'wait_photo_v')").run();
    res.json({ settings: shareableSettings() });
  });
  app.post('/api/brand/banner', requireRole('admin'), express.json({ limit: '1500kb' }), (req, res) => {
    const img = dataImage(req.body && req.body.data, ['image/jpeg']);
    if (!img || !isJpeg(img.bytes)) return bad(res, 'Pick a photo for the banner (JPG, PNG or WebP).');
    if (img.bytes.length > 900 * 1024) return bad(res, 'That photo is too big. Try a smaller one.');
    setSetting('brand_banner', `data:image/jpeg;base64,${img.bytes.toString('base64')}`);
    setSetting('brand_banner_v', Date.now().toString(36));
    res.json({ settings: shareableSettings() });
  });
  app.delete('/api/brand/banner', requireRole('admin'), (req, res) => {
    q("DELETE FROM settings WHERE key IN ('brand_banner', 'brand_banner_v')").run();
    res.json({ settings: shareableSettings() });
  });

  // ---------- your own web address ----------
  // The address in links, texts, emails and QR codes. Set here it wins over PUBLIC_URL in .env.
  // "Check" asks that address for this site's id, to prove it reaches this shuttle PC.
  let siteId = getSettings().site_id;
  if (!siteId) { siteId = randomToken(12); setSetting('site_id', siteId); }
  app.get('/api/site-id', (req, res) => res.set('Cache-Control', 'no-store').json({ id: siteId }));
  const siteUrlInfo = (req) => ({ url: getSettings().site_url || '', env_url: process.env.PUBLIC_URL || '', in_use: baseUrl(req), request_path: getSettings().request_path || '' });
  app.get('/api/site-url', requireRole('admin'), (req, res) => res.json(siteUrlInfo(req)));
  function cleanSiteUrl(v) {
    let u = String(v || '').trim(); if (!u) return '';
    if (!/^https?:\/\//i.test(u)) u = `https://${u}`;
    let url; try { url = new URL(u); } catch { return null; }
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || (url.pathname && url.pathname !== '/') || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname)) return null;
    return `https://${url.host.toLowerCase()}`;
  }
  app.put('/api/site-url', requireRole('admin'), (req, res) => {
    const url = cleanSiteUrl(req.body && req.body.url);
    if (url === null) return bad(res, 'Enter a web address like shuttle.yourdealership.com (https, no page or path).');
    if (url) setSetting('site_url', url); else q("DELETE FROM settings WHERE key = 'site_url'").run();
    console.log(new Date().toLocaleString(), `[server] ${req.user.name} set the site's web address to ${url || '(automatic)'}.`);
    res.json(siteUrlInfo(req));
  });
  app.post('/api/site-url/check', requireRole('admin'), async (req, res) => {
    const url = cleanSiteUrl(req.body && req.body.url) || getSettings().site_url;
    if (!url) return bad(res, 'Enter the web address to check.');
    try {
      const r = await fetch(`${url}/api/site-id`, { signal: AbortSignal.timeout(8000), redirect: 'follow' });
      const d = await r.json().catch(() => ({}));
      if (d.id === siteId) return res.json({ ok: true, message: `✅ ${url} reaches this shuttle site.` });
      res.json({ ok: false, message: `${url} answered, but it isn't this shuttle site. Point it at this PC (in Cloudflare: Zero Trust → Networks → Tunnels → your tunnel → Public hostnames).` });
    } catch (e) {
      res.json({ ok: false, message: `${url} didn't answer (${e.name === 'TimeoutError' ? 'timed out' : e.message}). Check its DNS and the Cloudflare tunnel's public hostname.` });
    }
  });

  app.post('/api/public/rides', (req, res) => {
    const T = (en, es) => (req.body && req.body.lang === 'es' ? es : en);
    if (getSettings().public_requests !== '1') return bad(res, T('Online ride requests are turned off. Please call us.', 'Las solicitudes en línea están apagadas. Llámenos, por favor.'), 403);
    const key = `public|${clientIp(req)}`;
    if (limits.count(key, 3600000) >= 10) return bad(res, T('Too many requests. Please call us.', 'Demasiadas solicitudes. Llámenos, por favor.'), 429);
    limits.hit(key, 3600000);
    // "Book this again" from a finished ride's tracking link: the same number as last time, unless they typed a new one.
    if (!str(req.body.customer_phone) && featureOn('again') && typeof req.body.again === 'string') {
      const was = q("SELECT customer_phone FROM rides WHERE track_token = ? AND status = 'completed' AND cleared_at IS NULL").get(trackCode(req.body.again));
      if (was && was.customer_phone) req.body.customer_phone = was.customer_phone;
    }
    if (!str(req.body.customer_phone)) return bad(res, T('A phone number is required so the driver can reach you.', 'Necesitamos un número de teléfono para que el conductor pueda comunicarse con usted.'));
    if (shuttlePaused()) return bad(res, pausedMessage(req.body.lang === 'es'), 409);
    if (featureOn('hours') && getSettings().qualify_ask === '1' && getSettings().who_rides && !req.body.qualifies) {
      return bad(res, T('Please tick the box to say the shuttle is for you.', 'Marque la casilla para confirmar que el shuttle es para usted.'));
    }
    const body = { ...req.body, priority: 'normal', urgent_reason: null };
    const { r, error } = cleanRide(body, {}, { forCustomer: true });
    if (error) return bad(res, error);
    { const shut = closedOn(r.scheduled_at); if (shut) return bad(res, closedMessage(shut, req.body.lang === 'es'), 409); }
    if (featureOn('returns') && req.body.return_at) { const shut = closedOn(String(req.body.return_at)); if (shut) return bad(res, closedMessage(shut, req.body.lang === 'es'), 409); }
    if (featureOn('returns') && req.body.return_at) { // check the ride back before booking anything
      const at = new Date(String(req.body.return_at));
      if (Number.isNaN(at.getTime()) || at <= new Date(r.scheduled_at)) return bad(res, T('The ride back has to be after the first ride.', 'El regreso tiene que ser después del primer viaje.'));
      if (at > Date.now() + 400 * 86400000) return bad(res, T('That ride back is more than a year away. Check the date.', 'Ese regreso es en más de un año. Revise la fecha.'));
    }
    if (serviceRadius() > 0 && (r.lat == null || r.lng == null)) {
      return bad(res, T(`Please choose your address from the suggestions, or tap the map, so we can check it's within our ${serviceRadius()}-mile shuttle area.`,
        `Elija su dirección de la lista, o toque el mapa, para confirmar que está dentro de nuestra área de ${serviceRadius()} millas.`));
    }
    const ride = insertRide(r, { source: 'customer' });
    notifyCustomer(ride.id, 'booked', baseUrl(req));
    pushNewRide(ride.id);
    const back = bookReturn(ride, req.body, { source: 'customer' });
    if (back.ride) pushNewRide(back.ride.id);
    res.status(201).json({ track_url: `${baseUrl(req)}/t/${ride.track_token}`, token: ride.track_token,
      ...(back.ride ? { return_track_url: `${baseUrl(req)}/t/${back.ride.track_token}`, return_at: back.ride.scheduled_at } : {}), ...(back.error ? { return_error: back.error } : {}) });
  });

  // ---------- Lobby kiosk ----------
  // A tablet in the lobby where customers book their own ride. A manager makes a kiosk (a name and
  // a secret key, kept only as a hash), opens its setup link on the tablet once, and the tablet keeps
  // a kiosk cookie: it can book rides and show the wait and the vans, nothing else. Everything the
  // kiosk shows is set under QR codes & links → Lobby kiosk (stored as one JSON setting).
  const KIOSK_DEFAULTS = {
    greeting: 'Welcome!\nNeed a ride?', tagline: 'Free shuttle for our customers', theme: 'light', background: 'map', map_style: 'brand',
    font: 'clean', corners: 'round', show_here: true, show_van_names: true, dropoff: true, pickup: true, show_wait: true,
    ask_phone: true, ask_people: false, spanish: true, places: [], idle_on: true, slide_seconds: 5, slides: [],
    banner: { text: '', from: '', until: '' }, thank_you: { kind: 'rate', line: '10% off your next service with code', code: '' },
    reset_after: 60, off_shift: 'book', board: true, checkin: true,
    // "Pick me up later": the customer picks a time inside these hours.
    pick_time: true, pick_open: '08:00', pick_close: '17:30', pick_days: [1, 2, 3, 4, 5, 6], pick_step: 30, pick_lead: 30,
    // Breakfast and lunch spots (places marked Breakfast or Lunch) show at the top in these hours,
    // and the kiosk offers to come back for the customer after.
    breakfast_from: '05:00', breakfast_until: '11:00', lunch_from: '11:00', lunch_until: '14:00',
  };
  const MEAL_KINDS = ['any', 'breakfast', 'lunch'];
  const STAYS = [30, 45, 60, 90];
  const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
  const kDate = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '');
  const kText = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, ' ').slice(0, max);
  const pickOf = (v, ok, d) => (ok.includes(v) ? v : d);
  function cleanKiosk(c = {}) {
    const d = KIOSK_DEFAULTS; const b = (v, def) => (v === undefined ? def : !!v);
    const num = (v) => (Number.isFinite(Number(v)) && v !== '' && v != null ? Number(v) : null);
    const out = {
      greeting: kText(c.greeting ?? d.greeting, 80) || d.greeting, tagline: kText(c.tagline ?? d.tagline, 80),
      theme: pickOf(c.theme, ['light', 'dark'], d.theme), background: pickOf(c.background, ['map', 'plain'], d.background),
      map_style: pickOf(c.map_style, ['brand', 'light', 'dark'], d.map_style), font: pickOf(c.font, ['clean', 'friendly', 'modern', 'rounded'], d.font),
      corners: pickOf(c.corners, ['round', 'soft', 'square'], d.corners),
      show_here: b(c.show_here, d.show_here), show_van_names: b(c.show_van_names, d.show_van_names),
      dropoff: b(c.dropoff, d.dropoff), pickup: b(c.pickup, d.pickup), show_wait: b(c.show_wait, d.show_wait),
      ask_phone: b(c.ask_phone, d.ask_phone), ask_people: b(c.ask_people, d.ask_people), spanish: b(c.spanish, d.spanish),
      places: (Array.isArray(c.places) ? c.places : []).slice(0, 16).map((p) => ({ name: kText(p && p.name, 40).trim(), address: kText(p && p.address, 160).trim(), lat: num(p && p.lat), lng: num(p && p.lng),
        kind: pickOf(p && p.kind, MEAL_KINDS, 'any'), stay: pickOf(Number(p && p.stay), STAYS, 45) })).filter((p) => p.name && p.address),
      idle_on: b(c.idle_on, d.idle_on), slide_seconds: pickOf(Number(c.slide_seconds), [3, 5, 8, 12, 20], d.slide_seconds),
      slides: (Array.isArray(c.slides) ? c.slides : []).slice(0, 12).map((x) => ({ text: kText(x && x.text, 120).trim(), photo: Number.isInteger(Number(x && x.photo)) && Number(x.photo) > 0 ? Number(x.photo) : null, from: kDate(x && x.from), until: kDate(x && x.until) })).filter((x) => x.text || x.photo),
      banner: { text: kText(c.banner && c.banner.text, 120).trim(), from: kDate(c.banner && c.banner.from), until: kDate(c.banner && c.banner.until) },
      thank_you: { kind: pickOf(c.thank_you && c.thank_you.kind, ['rate', 'coupon', 'none'], d.thank_you.kind), line: kText(c.thank_you && c.thank_you.line, 80) || d.thank_you.line, code: kText(c.thank_you && c.thank_you.code, 24).trim() },
      reset_after: pickOf(Number(c.reset_after), [30, 60, 120], d.reset_after), off_shift: pickOf(c.off_shift, ['book', 'desk'], d.off_shift),
      board: b(c.board, d.board), checkin: b(c.checkin, d.checkin),
      pick_time: b(c.pick_time, d.pick_time),
      pick_open: HHMM.test(String(c.pick_open)) ? String(c.pick_open) : d.pick_open,
      pick_close: HHMM.test(String(c.pick_close)) ? String(c.pick_close) : d.pick_close,
      pick_days: (() => { const v = (Array.isArray(c.pick_days) ? c.pick_days : d.pick_days).map(Number).filter((x) => Number.isInteger(x) && x >= 0 && x <= 6); return v.length ? [...new Set(v)].sort() : d.pick_days; })(),
      pick_step: pickOf(Number(c.pick_step), [15, 30, 60], d.pick_step), pick_lead: pickOf(Number(c.pick_lead), [15, 30, 60, 120], d.pick_lead),
    };
    for (const k of ['breakfast_from', 'breakfast_until', 'lunch_from', 'lunch_until']) out[k] = HHMM.test(String(c[k])) ? String(c[k]) : d[k];
    if (out.breakfast_until <= out.breakfast_from) { out.breakfast_from = d.breakfast_from; out.breakfast_until = d.breakfast_until; }
    if (out.lunch_until <= out.lunch_from) { out.lunch_from = d.lunch_from; out.lunch_until = d.lunch_until; }
    // Each day's own first and last pick up (Sunday first). A day left out uses the hours above.
    const hrs = Array.isArray(c.pick_hours) ? c.pick_hours : [];
    out.pick_hours = [0, 1, 2, 3, 4, 5, 6].map((i) => {
      const h = hrs[i] || {}; const open = HHMM.test(String(h.open)) ? String(h.open) : out.pick_open; const close = HHMM.test(String(h.close)) ? String(h.close) : out.pick_close;
      return close > open ? { open, close } : { open: out.pick_open, close: out.pick_close };
    });
    return out;
  }
  function kioskConfig() { let c = {}; try { c = JSON.parse(getSettings().kiosk_config || '{}') || {}; } catch { c = {}; } return cleanKiosk({ ...KIOSK_DEFAULTS, ...c }); }
  const kioskHash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
  // The tablet's kiosk (from its cookie), or null. Switched-off kiosks get nothing.
  function kioskOf(req) {
    const t = parseCookies(req.headers.cookie).kiosk; if (!t || t.length < 20) return null;
    let k = q('SELECT * FROM kiosks WHERE token_hash = ? AND active = 1').get(kioskHash(t));
    // More kiosks switched on than the business has (its add-on went down): the newest ones rest.
    if (k && q('SELECT COUNT(*) AS n FROM kiosks WHERE active = 1 AND id < ?').get(k.id).n >= kioskLimit()) k = null;
    if (k && (!k.last_seen || Date.now() - Date.parse(k.last_seen) > 60000)) q('UPDATE kiosks SET last_seen = ? WHERE id = ?').run(now(), k.id);
    return k || null;
  }
  const kioskFull = () => { const n = kioskLimit(); return `Your plan has ${n} kiosk${n === 1 ? '' : 's'}, and ${n === 1 ? 'it’s' : 'they’re'} all in use. Switch one off, or ask Turas Lúbtha to add another (Settings → Your plan).`; };
  const needKiosk = (req, res) => { const k = kioskOf(req); if (!k) bad(res, 'This tablet isn’t set up as a kiosk (or it was switched off). Ask a manager.', 401); return k; };
  const todayISO = () => new Date().toLocaleDateString('en-CA', { timeZone: tz() });
  // Breakfast or lunch time right now at the business (or null), for the kiosk's meal spots.
  function mealNow(c, at = Date.now()) {
    const hm = new Date(at).toLocaleTimeString('en-GB', { timeZone: tz(), hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    if (hm >= c.breakfast_from && hm < c.breakfast_until) return 'breakfast';
    if (hm >= c.lunch_from && hm < c.lunch_until) return 'lunch';
    return null;
  }
  const inDates = (from, until) => { const t = todayISO(); return (!from || t >= from) && (!until || t <= until); };

  // Managers: the kiosk's settings, its tablets and slide photos.
  app.get('/api/kiosk/admin', requireRole('admin'), (req, res) => {
    const today = `${todayISO()}`;
    const kiosks = q('SELECT id, name, active, created_at, last_seen, battery, charging, screen FROM kiosks ORDER BY id').all().map((k) => {
      const rides = q("SELECT COUNT(*) AS n FROM rides WHERE kiosk_name = ? AND created_at >= ?").get(k.name, new Date(Date.now() - 86400000).toISOString()).n;
      const checkins = q('SELECT COUNT(*) AS n FROM rides WHERE kiosk_checkin = ? AND checked_in_at >= ?').get(k.name, new Date(Date.now() - 86400000).toISOString()).n;
      const r = q('SELECT COUNT(*) AS n, AVG(stars) AS avg FROM kiosk_ratings WHERE kiosk_id = ?').get(k.id);
      return { ...k, charging: k.charging == null ? null : !!k.charging, online: kioskOnline(k), rides_today: rides, checkins_today: checkins, ratings: r.n, stars: r.avg ? Math.round(r.avg * 10) / 10 : null };
    });
    res.json({ config: kioskConfig(), kiosks, photos: q('SELECT id FROM kiosk_photos ORDER BY id').all().map((p) => p.id), today, limit: kioskLimit(), hosted: !!plan() });
  });
  app.put('/api/kiosk/admin/config', requireRole('admin'), express.json({ limit: '200kb' }), async (req, res) => {
    const body = req.body || {}; const old = kioskConfig();
    // Hours sent the old way (one first and last time for every day) replace the per-day hours.
    if (body.pick_hours === undefined && (body.pick_open !== undefined || body.pick_close !== undefined)) delete old.pick_hours;
    const c = cleanKiosk({ ...old, ...body });
    // Popular places are looked up once here, so the kiosk never waits on an address search.
    const before = kioskConfig().places;
    for (const p of c.places) {
      if (p.lat != null && p.lng != null) continue;
      const known = before.find((x) => x.address === p.address && x.lat != null);
      if (known) { p.lat = known.lat; p.lng = known.lng; continue; }
      try {
        const found = await Promise.race([Promise.resolve(opts.geocoder ? opts.geocoder(p.address) : lookupAddress(p.address)), new Promise((_, no) => setTimeout(() => no(new Error('slow')), 6000))]);
        if (found && found[0]) { p.lat = found[0].lat; p.lng = found[0].lng; }
      } catch { /* the kiosk will look it up when tapped */ }
    }
    setSetting('kiosk_config', JSON.stringify(c));
    res.json({ config: c });
  });
  app.post('/api/kiosk/admin/kiosks', requireRole('admin'), (req, res) => {
    const name = str(req.body.name, 60); if (!name) return bad(res, 'Give the kiosk a name, like Service lobby.');
    if (q('SELECT COUNT(*) AS n FROM kiosks').get().n >= 20) return bad(res, 'That’s a lot of kiosks. Remove one first.');
    if (q('SELECT COUNT(*) AS n FROM kiosks WHERE active = 1').get().n >= kioskLimit()) return bad(res, kioskFull());
    const token = randomToken(24);
    const id = Number(q('INSERT INTO kiosks (name, token_hash, created_at) VALUES (?, ?, ?)').run(name, kioskHash(token), now()).lastInsertRowid);
    res.status(201).json({ kiosk: q('SELECT id, name, active, created_at, last_seen FROM kiosks WHERE id = ?').get(id), setup_url: `${baseUrl(req)}/kiosk/setup?t=${encodeURIComponent(token)}` });
  });
  app.patch('/api/kiosk/admin/kiosks/:id', requireRole('admin'), (req, res) => {
    const k = q('SELECT * FROM kiosks WHERE id = ?').get(Number(req.params.id)); if (!k) return bad(res, 'Not found.', 404);
    if (req.body.name !== undefined) { const n = str(req.body.name, 60); if (!n) return bad(res, 'Give the kiosk a name.'); q('UPDATE kiosks SET name = ? WHERE id = ?').run(n, k.id); }
    if (req.body.active && !k.active && q('SELECT COUNT(*) AS n FROM kiosks WHERE active = 1').get().n >= kioskLimit()) return bad(res, kioskFull());
    if (req.body.active !== undefined) q('UPDATE kiosks SET active = ? WHERE id = ?').run(req.body.active ? 1 : 0, k.id);
    res.json({ kiosk: q('SELECT id, name, active, created_at, last_seen FROM kiosks WHERE id = ?').get(k.id) });
  });
  app.delete('/api/kiosk/admin/kiosks/:id', requireRole('admin'), (req, res) => {
    if (!q('DELETE FROM kiosks WHERE id = ?').run(Number(req.params.id)).changes) return bad(res, 'Not found.', 404);
    res.json({ ok: true });
  });
  app.post('/api/kiosk/admin/photos', requireRole('admin'), express.json({ limit: '1500kb' }), (req, res) => {
    const img = dataImage(req.body && req.body.data, ['image/jpeg']);
    if (!img || !isJpeg(img.bytes)) return bad(res, 'Pick a photo (JPG, PNG or WebP).');
    if (img.bytes.length > 900 * 1024) return bad(res, 'That photo is too big. Try a smaller one.');
    if (q('SELECT COUNT(*) AS n FROM kiosk_photos').get().n >= 24) return bad(res, 'Up to 24 slide photos. Remove one first.');
    const id = Number(q('INSERT INTO kiosk_photos (data, created_at) VALUES (?, ?)').run(`data:image/jpeg;base64,${img.bytes.toString('base64')}`, now()).lastInsertRowid);
    res.status(201).json({ id });
  });
  app.delete('/api/kiosk/admin/photos/:id', requireRole('admin'), (req, res) => {
    q('DELETE FROM kiosk_photos WHERE id = ?').run(Number(req.params.id));
    res.json({ ok: true });
  });

  // The tablet: set up once with the manager's link, then the kiosk page.
  app.get('/kiosk/setup', (req, res) => {
    const t = String(req.query.t || '');
    const k = t.length >= 20 && q('SELECT * FROM kiosks WHERE token_hash = ? AND active = 1').get(kioskHash(t));
    if (!k) return res.status(404).type('html').send('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Kiosk</title><body style="font:18px system-ui;padding:2rem;max-width:34rem;margin:auto"><h1>This kiosk link doesn’t work</h1><p>It may have been switched off. Ask a manager for a new one.</p>');
    const secure = req.secure ? '; Secure' : '';
    res.setHeader('Set-Cookie', `kiosk=${t}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${5 * 365 * 86400}${secure}`);
    res.set('Referrer-Policy', 'no-referrer').redirect('../kiosk');
  });
  // The map server refuses tiles from pages that hide which site is asking, so share the site's
  // address only (the kiosk page's own address holds nothing secret; the setup link never stays in it).
  app.get('/kiosk', (req, res, next) => { res.set('Referrer-Policy', 'strict-origin').set('X-Robots-Tag', 'noindex'); page('kiosk.html')(req, res, next); });
  app.get('/kiosk/photo/:id', (req, res) => {
    if (!kioskOf(req) && !(req.user && canAct(req.user, 'admin'))) return res.status(404).end();
    const p = q('SELECT data FROM kiosk_photos WHERE id = ?').get(Number(req.params.id));
    const img = p && dataImage(p.data, ['image/jpeg']); if (!img) return res.status(404).end();
    res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' }).send(img.bytes);
  });
  // Everything the kiosk shows. Managers can see it too (the preview), with ?preview=1.
  // When the tablet loses the shuttle server: customers book on their own phone instead. The
  // tablet keeps this (the request page's QR code, its link, the desk's number) to show offline.
  const fallbackQr = new Map();
  async function kioskFallback(req) {
    const url = featureOn('request') && getSettings().public_requests === '1' ? `${baseUrl(req)}/request` : null;
    let qr = null;
    if (url) {
      qr = fallbackQr.get(url);
      if (!qr) { qr = await QRCode.toDataURL(qrText(url), { width: 360, margin: 2 }).catch(() => null); fallbackQr.clear(); if (qr) fallbackQr.set(url, qr); }
    }
    return { url, qr, phone: contactPhone() || null };
  }
  app.get('/api/kiosk/state', async (req, res) => {
    const k = kioskOf(req); const preview = !k && req.user && canAct(req.user, 'admin');
    if (!k && !preview) return bad(res, 'This tablet isn’t set up as a kiosk (or it was switched off). Ask a manager.', 401);
    const c = kioskConfig(); const s = getSettings();
    // Vans only: never who's driving. Labels (when on) are the van's own name, like "Van 2".
    const vans = q(`SELECT u.id, u.last_lat AS lat, u.last_lng AS lng, v.name AS van FROM users u LEFT JOIN vehicles v ON v.id = u.vehicle_id WHERE ${IS_DRIVER()} AND u.active = 1 AND u.on_duty = 1 AND u.last_lat IS NOT NULL`).all();
    res.set('Cache-Control', 'no-store').json({
      kiosk: k ? { name: k.name } : { name: 'Preview' }, preview: !!preview, board: c.board ? kioskBoard(c) : null,
      pick_slots: c.pickup && c.pick_time ? pickSlots(c) : null, meal: c.dropoff && c.places.some((p) => p.kind !== 'any') ? mealNow(c) : null,
      config: { ...c, slides: c.slides.filter((x) => inDates(x.from, x.until)), banner: shuttlePaused() ? { text: pausedMessage(false).slice(0, 160) } : closedOn(new Date().toISOString()) ? { text: closedMessage(closedOn(new Date().toISOString()), false).slice(0, 160) } : c.banner.text && inDates(c.banner.from, c.banner.until) ? c.banner : null }, paused: shuttlePaused(),
      business: { name: brandName(), place: placeWord(), lat: Number(s.dealer_lat), lng: Number(s.dealer_lng), brand: s.brand_color || '#0f766e', radius: serviceRadius(), tz: tz() },
      fallback: await kioskFallback(req),
      wait: estimateWait(null), on_shift: vans.length || q(`SELECT COUNT(*) AS n FROM users u WHERE ${IS_DRIVER()} AND u.active = 1 AND u.on_duty = 1`).get().n,
      vans: vans.map((v) => ({ id: v.id, lat: v.lat, lng: v.lng, name: c.show_van_names ? (v.van || 'Shuttle') : '' })),
    });
  });
  app.get('/api/kiosk/geocode', async (req, res) => {
    // A tablet, or a manager trying the preview (Settings → Kiosk), which looks up addresses too.
    if (!kioskOf(req) && !(req.user && canAct(req.user, 'admin')) && !needKiosk(req, res)) return;
    const key = `kgeo|${clientIp(req)}`;
    if (limits.count(key, 3600000) >= 300) return bad(res, 'Too many lookups. Try again later.', 429);
    limits.hit(key, 3600000);
    return geocode(req, res);
  });
  app.post('/api/kiosk/ride', (req, res) => {
    const k = needKiosk(req, res); if (!k) return;
    const key = `kiosk|${k.id}`;
    if (limits.count(key, 3600000) >= 60) return bad(res, 'Lots of rides from this kiosk in an hour. Please ask the front desk.', 429);
    if (shuttlePaused()) return bad(res, pausedMessage((req.body || {}).lang === 'es'), 409);
    const c = kioskConfig(); const b = req.body || {};
    const type = b.type === 'pickup' ? 'pickup' : 'dropoff';
    if ((type === 'pickup' && !c.pickup) || (type === 'dropoff' && !c.dropoff)) return bad(res, 'That kind of ride isn’t booked here. Please ask the front desk.');
    if (c.ask_phone && !str(b.customer_phone)) return bad(res, 'Please add a mobile number so we can text you.');
    if (!str(b.customer_name)) return bad(res, 'Please add your name.');
    const people = Math.max(1, Math.min(8, Math.floor(Number(b.passengers) || 1)));
    // A drop off leaves now. "Pick me up later": at the time the customer picked from the pick-up
    // hours; without times switched on, two hours ahead, and the front desk confirms it.
    const later = type === 'pickup';
    let pickAt = null;
    if (later && c.pick_time) {
      const want = Date.parse(b.pickup_at || '');
      const ok = Number.isFinite(want) && pickSlots(c, Date.now() - 10 * 60000).some((d) => d.slots.some((s) => Date.parse(s) === want));
      if (!ok) return bad(res, 'Please pick a pick-up time from the list.');
      pickAt = new Date(want).toISOString();
    }
    const notes = [later && !pickAt ? 'Pick up when their car is ready: please confirm the time with the customer.' : '', later && pickAt ? 'Pick-up time chosen at the kiosk.' : '', b.lang === 'es' ? 'Booked at the kiosk in Spanish.' : ''].filter(Boolean).join(' ') || null;
    const { r, error } = cleanRide({ type, customer_name: b.customer_name, customer_phone: b.customer_phone, address: b.address, lat: b.lat, lng: b.lng,
      passengers: people, priority: 'normal', notes, lang: b.lang, scheduled_at: pickAt || new Date(Date.now() + (later ? 2 * 3600000 : 60000)).toISOString() }, {}, { forCustomer: true });
    if (error) return bad(res, error);
    { const shut = closedOn(r.scheduled_at); if (shut) return bad(res, closedMessage(shut, b.lang === 'es'), 409); }
    if (serviceRadius() > 0 && (r.lat == null || r.lng == null)) return bad(res, 'Please pick the address from the list so we can check it’s in our shuttle area.');
    limits.hit(key, 3600000);
    const ride = insertRide(r, { source: 'kiosk' });
    q('UPDATE rides SET kiosk_name = ? WHERE id = ?').run(k.name, ride.id);
    // Breakfast or lunch: "Want us to pick you up after?" The ride back is its own pick up from the
    // same spot, linked to the drop off. A time: about that long after we drop them off. "When my
    // car is ready": the front desk texts them first.
    let back = null;
    const meal = type === 'dropoff' && (b.back_in != null || b.back === 'ready') ? c.places.find((p) => p.kind !== 'any' && p.address === r.address) : null;
    if (meal) {
      const ready = b.back === 'ready'; const mins = ready ? null : pickOf(Number(b.back_in), STAYS, null);
      if (ready || mins) {
        const wait = estimateWait(null).wait_min || 10;
        const drive = r.lat != null && r.lng != null ? Math.max(5, Math.round(milesFromDealer(r.lat, r.lng) * 2.5)) : 10; // about 25 mph
        const at = new Date(Date.now() + (ready ? 2 * 3600000 : (wait + drive + mins) * 60000));
        const shut = closedOn(at.toISOString());
        if (!shut) {
          const what = meal.kind === 'breakfast' ? '🍳 Back from breakfast' : '🥪 Back from lunch';
          const note = ready ? `${what} at ${meal.name}: pick up when their car is ready. Text them first.` : `${what} at ${meal.name}: about ${mins} min after the drop off.`;
          const { r: rb } = cleanRide({ type: 'pickup', customer_name: r.customer_name, customer_phone: r.customer_phone, address: r.address, lat: r.lat, lng: r.lng,
            passengers: people, priority: 'normal', notes: note, lang: b.lang, scheduled_at: at.toISOString() }, {}, { forCustomer: true });
          if (rb) {
            const ret = insertRide(rb, { source: 'kiosk', return_of: ride.id });
            q('UPDATE rides SET kiosk_name = ? WHERE id = ?').run(k.name, ret.id);
            q("UPDATE rides SET notes = CASE WHEN notes IS NULL OR notes = '' THEN ? ELSE notes || char(10) || ? END WHERE id = ?").run(...((t) => [t, t])(`${what}: ${ready ? 'when their car is ready' : `pick up booked for about ${fmtWhen(at.toISOString())}`}.`), ride.id);
            pushNewRide(ret.id);
            back = { ride_id: ret.id, at: ready ? null : at.toISOString(), ready };
          }
        }
      }
    }
    if (r.customer_phone) notifyCustomer(ride.id, 'booked', baseUrl(req));
    pushNewRide(ride.id);
    res.status(201).json({ ride_id: ride.id, track_url: `${baseUrl(req)}/t/${ride.track_token}`, wait: estimateWait(null), pickup_at: pickAt, back });
  });
  // ---------- "Pick me up later": times inside the pick-up hours ----------
  // A time of day on a date, in the business's time zone, as a moment (so a tablet in another zone,
  // or a server on UTC, still offers the right times).
  function atLocal(day, hm) {
    const [y, mo, d] = day.split('-').map(Number); const [h, mi] = hm.split(':').map(Number);
    const guess = Date.UTC(y, mo - 1, d, h, mi);
    const off = Date.parse(new Date(guess).toLocaleString('en-US', { timeZone: tz() })) - Date.parse(new Date(guess).toLocaleString('en-US', { timeZone: 'UTC' }));
    return new Date(guess - off);
  }
  // The pick-up times offered: today's still to come (at least pick_lead minutes away), and the next
  // open day's, so a customer late in the day can still pick tomorrow morning.
  function pickSlots(c, now = Date.now(), days = 2) {
    const out = [];
    for (let i = 0; i < 8 + days && out.length < days; i++) {
      const date = new Date(now + i * 86400000);
      const day = date.toLocaleDateString('en-CA', { timeZone: tz() });
      const wd = new Date(`${day}T12:00:00Z`).getUTCDay();
      if (!c.pick_days.includes(wd) || closedDays().some((x) => x.date === day)) continue;
      const hrs = (c.pick_hours && c.pick_hours[wd]) || { open: c.pick_open, close: c.pick_close };
      const [oh, om] = hrs.open.split(':').map(Number); const [ch, cm] = hrs.close.split(':').map(Number);
      const slots = [];
      for (let m = oh * 60 + om; m <= ch * 60 + cm; m += c.pick_step) {
        const at = atLocal(day, `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
        if (at.getTime() >= now + c.pick_lead * 60000) slots.push(at.toISOString());
      }
      if (slots.length) out.push({ day, slots });
    }
    return out;
  }

  // ---------- the ride board (on the welcome screen) ----------
  // Who's waiting in the lobby for a shuttle (rides leaving from here today), by first name and
  // initial only, with how their ride is doing. Never phone numbers, addresses or full names.
  function kioskBoard(c) {
    const soon = new Date(Date.now() + 3 * 3600000).toISOString(); const since = new Date(Date.now() - 4 * 3600000).toISOString();
    const rows = q(`SELECT r.id, r.customer_name, r.status, r.arrived_at, r.checked_in_at, r.scheduled_at, v.name AS van FROM rides r LEFT JOIN users d ON d.id = r.driver_id
                    LEFT JOIN vehicles v ON v.id = d.vehicle_id WHERE r.type = 'dropoff' AND r.status IN ('requested','assigned','en_route')
                    AND r.scheduled_at <= ? AND r.scheduled_at >= ? ORDER BY r.scheduled_at LIMIT 8`).all(soon, since);
    const short = (n) => { const p = String(n || '').trim().split(/\s+/); return p.length > 1 ? `${p[0]} ${p[p.length - 1][0].toUpperCase()}.` : (p[0] || 'Guest'); };
    return rows.map((r) => ({
      name: short(r.customer_name),
      state: r.arrived_at ? 'here' : r.status === 'en_route' ? 'coming' : r.status === 'assigned' ? 'assigned' : 'waiting',
      van: c.show_van_names && r.status !== 'requested' ? (r.van || null) : null,
      at: r.scheduled_at, checked_in: !!r.checked_in_at,
    }));
  }

  // ---------- check in: "I already booked, I'm here" ----------
  // The customer types the mobile number they booked with; the kiosk shows their ride(s) leaving
  // from here today, by first name; they tap "I'm ready" and their driver hears about it.
  const phoneTail = (p) => String(p || '').replace(/\D/g, '').slice(-10);
  function ridesForPhone(phone) {
    const tail = phoneTail(phone); if (tail.length < 7) return [];
    const since = new Date(Date.now() - 4 * 3600000).toISOString(); const until = new Date(Date.now() + 8 * 3600000).toISOString();
    return q(`SELECT r.* FROM rides r WHERE r.type = 'dropoff' AND r.status IN ('requested','assigned','en_route') AND r.scheduled_at >= ? AND r.scheduled_at <= ? AND r.customer_phone IS NOT NULL ORDER BY r.scheduled_at`)
      .all(since, until).filter((r) => phoneTail(r.customer_phone) === tail);
  }
  app.post('/api/kiosk/checkin/find', (req, res) => {
    const k = needKiosk(req, res); if (!k) return;
    if (!kioskConfig().checkin) return bad(res, 'Please ask the front desk.', 403);
    const key = `kcheck|${k.id}`;
    if (limits.count(key, 3600000) >= 40) return bad(res, 'Please ask the front desk.', 429);
    limits.hit(key, 3600000);
    const list = ridesForPhone(req.body && req.body.phone);
    res.json({ rides: list.map((r) => ({ id: r.id, name: String(r.customer_name || '').split(/\s+/)[0], at: r.scheduled_at, address: (r.address || '').split(',')[0], checked_in: !!r.checked_in_at })) });
  });
  app.post('/api/kiosk/checkin', (req, res) => {
    const k = needKiosk(req, res); if (!k) return;
    if (!kioskConfig().checkin) return bad(res, 'Please ask the front desk.', 403);
    const b = req.body || {};
    const ride = ridesForPhone(b.phone).find((r) => r.id === Number(b.ride_id));
    if (!ride) return bad(res, 'We couldn’t find that ride. Please ask the front desk.', 404);
    if (!ride.checked_in_at) {
      q('UPDATE rides SET checked_in_at = ?, kiosk_checkin = ? WHERE id = ?').run(now(), k.name, ride.id);
      const first = String(ride.customer_name || '').split(/\s+/)[0];
      const to = ride.driver_id ? [ride.driver_id] : q("SELECT id FROM users WHERE active = 1 AND role IN ('admin','advisor')").all().map((u) => u.id);
      quietly(push.notifyUsers(to, { title: `${first} is ready in the lobby`, body: `Checked in at the ${k.name} kiosk${ride.address ? ` · going to ${ride.address.split(',')[0]}` : ''}`, tag: `checkin-${ride.id}`, url: ride.driver_id ? '/driver' : '/advisor' }));
      console.log(new Date().toLocaleString(), `[kiosk] Ride ${ride.id} checked in at ${k.name}.`);
      ridesChanged(); live.soon('rides', 300);
    }
    const wait = estimateWait(null);
    res.json({ ok: true, name: String(ride.customer_name || '').split(/\s+/)[0], driver: !!ride.driver_id, wait });
  });

  // ---------- tablet health ----------
  // The kiosk page checks in every minute with its battery and whether its screen is on.
  const kioskOnline = (k) => !!(k.last_seen && Date.now() - Date.parse(k.last_seen) < 3 * 60000);
  app.post('/api/kiosk/ping', (req, res) => {
    const k = needKiosk(req, res); if (!k) return;
    const b = req.body || {};
    const battery = Number.isFinite(Number(b.battery)) && b.battery !== null && b.battery !== '' ? Math.max(0, Math.min(100, Math.round(Number(b.battery)))) : null;
    q('UPDATE kiosks SET last_seen = ?, battery = ?, charging = ?, screen = ?, quiet_alert_at = NULL WHERE id = ?')
      .run(now(), battery, b.charging == null ? null : (b.charging ? 1 : 0), b.screen === 'off' ? 'off' : 'on', k.id);
    if (battery != null && (battery > 30 || b.charging)) q('UPDATE kiosks SET battery_alert_at = NULL WHERE id = ?').run(k.id);
    res.json({ ok: true });
  });
  // Managers hear (once) when a tablet goes quiet for 10 minutes, or its battery runs low unplugged.
  function checkKiosks() {
    const out = [];
    const managers = () => q("SELECT id FROM users WHERE active = 1 AND role = 'admin'").all().map((u) => u.id);
    for (const k of q('SELECT * FROM kiosks WHERE active = 1 AND last_seen IS NOT NULL').all()) {
      const age = Date.now() - Date.parse(k.last_seen);
      if (age > 10 * 60000 && age < 24 * 3600000 && !k.quiet_alert_at) {
        q('UPDATE kiosks SET quiet_alert_at = ? WHERE id = ?').run(now(), k.id);
        console.warn(new Date().toLocaleString(), `[kiosk] The ${k.name} kiosk hasn't checked in for ${Math.round(age / 60000)} minutes (tablet off, asleep or offline?).`);
        quietly(push.notifyUsers(managers(), { title: `${k.name} kiosk went quiet`, body: 'It hasn’t checked in for 10 minutes. Is the tablet on, awake and on Wi-Fi?', tag: `kiosk-quiet-${k.id}`, url: '/admin#settings/kiosk' }));
        out.push({ id: k.id, why: 'quiet' });
      }
      if (age < 10 * 60000 && k.battery != null && k.battery <= 20 && !k.charging && !k.battery_alert_at) {
        q('UPDATE kiosks SET battery_alert_at = ? WHERE id = ?').run(now(), k.id);
        console.warn(new Date().toLocaleString(), `[kiosk] The ${k.name} kiosk's battery is at ${k.battery}% and it isn't charging.`);
        quietly(push.notifyUsers(managers(), { title: `${k.name} kiosk battery ${k.battery}%`, body: 'It isn’t charging. Plug the tablet in.', tag: `kiosk-battery-${k.id}`, url: '/admin#settings/kiosk' }));
        out.push({ id: k.id, why: 'battery' });
      }
    }
    return out;
  }
  app.locals.checkKiosks = checkKiosks;
  if (jobsHere) setInterval(() => { if (resting()) return; try { checkKiosks(); } catch (e) { console.error('Kiosk check failed:', e.message); } }, 120000).unref();

  app.post('/api/kiosk/rate', (req, res) => {
    const k = needKiosk(req, res); if (!k) return;
    const stars = Math.floor(Number(req.body && req.body.stars));
    if (!(stars >= 1 && stars <= 5)) return bad(res, 'Pick 1 to 5 stars.');
    const rideId = Number(req.body.ride_id) || null;
    const ride = rideId && q('SELECT id FROM rides WHERE id = ? AND kiosk_name = ?').get(rideId, k.name);
    if (ride && q('SELECT 1 FROM kiosk_ratings WHERE ride_id = ?').get(ride.id)) return res.json({ ok: true }); // once per ride
    q('INSERT INTO kiosk_ratings (kiosk_id, ride_id, stars, created_at) VALUES (?, ?, ?, ?)').run(k.id, ride ? ride.id : null, stars, now());
    res.status(201).json({ ok: true });
  });

  // Wrong codes are limited per address, so nobody can try codes until one works.
  // ---------- parts runs (src/parts.js) ----------
  require('./parts').mountParts(app, {
    q, express, requireRole, canAct, featureOn, plan, getSettings, setSetting, bad, str, num, now, tz, placeWord, brandName, baseUrl, live, push, quietly, atomic, randomToken,
    IS_DRIVER, sms, mailer, toE164, geocode: (text) => Promise.race([Promise.resolve(opts.geocoder ? opts.geocoder(text) : lookupAddress(text)), new Promise((_, no) => setTimeout(() => no(new Error('slow')), 6000))]),
  });
  // ---------- the manager side: feedback, daily summary, schedule, vehicle care (src/manager.js) ----------
  const crew = require('./crew').mountCrew(app, {
    featureOn, q, express, requireRole, getSettings, setSetting, bad, str, num, now, tz, localDate, nextDay, localMidnight, push, quietly, atomic, IS_DRIVER, IS_PORTER, live,
  });
  const managerKit = require('./manager').mountManager(app, {
    featureOn, q, requireRole, getSettings, setSetting, bad, str, num, now, tz, localDate, nextDay, localMidnight, push, quietly, mailer, jobsHere, resting, atomic,
    trackedRide, limits, clientIp, IS_DRIVER, IS_PORTER, RIDE_SELECT, buildDailyReport, live, crew, more,
  });
  // ---------- small-operator tools: papers, van costs, fee places, safe driving, crew car (src/more.js) ----------
  require('./more').mountMore(app, Object.assign(more, {
    db, q, express, requireRole, featureOn, getSettings, bad, str, num, now, tz, localDate, push, quietly, jobsHere, resting, crew, IS_DRIVER, distanceKm,
  }));
  // ---------- repeating trips, loop routes, quick drive, accessible log (src/trips.js) ----------
  require('./trips').mountTrips(app, Object.assign(more, {
    atLocal, cleanRide, insertRide, pushNewRide, ridesChanged, scheduleOfferSweep, live, atomic, openShift, closeShifts, publicUser, baseUrl, randomToken, brandName,
    limits, clientIp, QRCode, canAct, pub: path.join(__dirname, '..', 'public'), path,
  }));
  // ---------- more easter eggs: weather at the place, and ride milestones ----------
  const FUN = ['seasons', 'holidays', 'weather', 'surprises'];
  const funOn = (k) => String(getSettings().fun_extras || '').split(',').includes(k);
  // The weather at the business's address (Open-Meteo, no key needed), looked up at most every 30 minutes.
  let weatherCache = null; let weatherAt = 0; let weatherBusy = null;
  const weatherKind = (code, temp) => {
    if ([71, 73, 75, 77, 85, 86].includes(code)) return 'snow';
    if (code >= 95) return 'storm';
    if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) return 'rain';
    if (temp != null && temp >= 95) return 'hot';
    if (temp != null && temp <= 15) return 'cold';
    return null;
  };
  async function weatherNow() {
    const s = getSettings(); const lat = Number(s.dealer_lat); const lng = Number(s.dealer_lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || (!lat && !lng)) return null;
    if (weatherCache && Date.now() - weatherAt < 30 * 60000 && weatherCache.where === `${lat},${lng}`) return weatherCache;
    if (weatherBusy) return weatherBusy;
    const get = opts.weatherFetch || (async (la, ln) => {
      const r = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${la.toFixed(3)}&longitude=${ln.toFixed(3)}&current=temperature_2m,weather_code,is_day&temperature_unit=fahrenheit`, { signal: AbortSignal.timeout(5000) });
      if (!r.ok) throw new Error(`weather ${r.status}`); return r.json();
    });
    weatherBusy = (async () => {
      try {
        const j = await get(lat, lng); const c = j && j.current ? j.current : {};
        const code = Number(c.weather_code); const temp = Number.isFinite(Number(c.temperature_2m)) ? Math.round(Number(c.temperature_2m)) : null;
        weatherCache = { where: `${lat},${lng}`, code: Number.isFinite(code) ? code : null, temp_f: temp, kind: weatherKind(code, temp) };
      } catch { weatherCache = { where: `${lat},${lng}`, code: null, temp_f: null, kind: null }; }
      weatherAt = Date.now(); weatherBusy = null; return weatherCache;
    })();
    return weatherBusy;
  }
  app.get('/api/fun/weather', requireRole(), async (req, res) => {
    if (!funOn('weather')) return res.json({ weather: null });
    const w = await weatherNow(); res.json({ weather: w ? { kind: w.kind, temp_f: w.temp_f } : null });
  });
  // ---------- snow warning: early in the morning, when snow or ice is forecast for today ----------
  const ICE_CODES = [56, 57, 66, 67]; const SNOW_CODES = [71, 73, 75, 77, 85, 86];
  async function forecastToday() {
    const s = getSettings(); const lat = Number(s.dealer_lat); const lng = Number(s.dealer_lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || (!lat && !lng)) return null;
    const get = opts.forecastFetch || (async (la, ln) => {
      const r = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${la.toFixed(3)}&longitude=${ln.toFixed(3)}&daily=weather_code,snowfall_sum,temperature_2m_min&forecast_days=1&timezone=auto&precipitation_unit=inch&temperature_unit=fahrenheit`, { signal: AbortSignal.timeout(8000) });
      if (!r.ok) throw new Error(`forecast ${r.status}`); return r.json();
    });
    const j = await get(lat, lng); const d = (j && j.daily) || {};
    const code = Number((d.weather_code || [])[0]); const snow = Number((d.snowfall_sum || [])[0]) || 0;
    const kind = ICE_CODES.includes(code) ? 'ice' : (SNOW_CODES.includes(code) || snow >= 0.5) ? 'snow' : null;
    return { kind, inches: Math.round(snow * 10) / 10, low_f: Number.isFinite(Number((d.temperature_2m_min || [])[0])) ? Math.round(Number(d.temperature_2m_min[0])) : null };
  }
  async function snowTick(at = new Date()) {
    if (getSettings().snow_warn !== '1') return null;
    const day = localDate(at.toISOString());
    const h = Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz(), hour: '2-digit', hourCycle: 'h23' }).format(at));
    if (h < 5 || h >= 10 || getSettings().snow_warn_sent === day) return null;
    let f; try { f = await forecastToday(); } catch (e) { console.error(new Date().toLocaleString(), `[weather] Forecast failed: ${e.message}`); return null; }
    setSetting('snow_warn_sent', day);
    if (!f || !f.kind) { setSetting('forecast_today', ''); return null; }
    setSetting('forecast_today', JSON.stringify({ day, ...f }));
    const what = f.kind === 'ice' ? 'Ice is forecast today' : `Snow is forecast today${f.inches >= 0.5 ? ` (about ${f.inches} in)` : ''}`;
    const ids = q("SELECT id FROM users WHERE active = 1 AND role IN ('admin', 'advisor') AND COALESCE(support, 0) = 0").all().map((u) => u.id);
    if (ids.length) quietly(push.notifyUsers(ids, { title: `❄️ ${what}`, body: 'If the roads get slow, you can text today’s riders from Overview: “Snow, breakdown or running late?”', tag: `snow-${day}`, url: '/admin' }));
    console.log(new Date().toLocaleString(), `[weather] ${what}: told ${ids.length} people.`);
    return f;
  }
  app.locals.snowTick = snowTick;
  if (jobsHere) setInterval(() => { if (resting()) return; snowTick().catch(() => {}); }, 600000).unref();
  // Today's forecast for the "message today's riders" bar (only when it's snow or ice, and only today).
  const forecastNote = () => { let f = null; try { f = JSON.parse(getSettings().forecast_today || 'null'); } catch { f = null; } return f && f.day === localDate(new Date().toISOString()) ? f : null; };
  // Ride milestones: the 100th, 250th, 500th, 1,000th finished ride… one celebration on every open staff page.
  const MILESTONES = [100, 250, 500, 1000, 2500, 5000, 10000, 25000, 50000, 100000];
  let milestoneTimer = null;
  function checkMilestone() {
    if (!funOn('surprises')) return null;
    const n = q("SELECT COUNT(*) AS n FROM rides WHERE status = 'completed'").get().n;
    const last = Number(getSettings().milestone_last) || 0;
    const hit = MILESTONES.filter((m) => m <= n && m > last).pop();
    if (!hit) return null;
    setSetting('milestone_last', String(hit));
    if (n - hit > 3) return null; // switched on long after it passed: no party for old news
    live.send('fun', { kind: 'milestone', n: hit });
    return hit;
  }
  app.locals.checkMilestone = checkMilestone;
  // ---------- the team's goal for the week: every finished ride counts toward one number ----------
  const teamGoal = () => { const n = Math.floor(Number(getSettings().team_goal)); return n >= 1 && n <= 100000 ? n : 0; };
  function weekStart(at = new Date()) {
    const today = localDate(at.toISOString());
    const wd = new Date(`${today}T12:00:00Z`).getUTCDay(); // 0 Sunday
    return new Date(Date.parse(`${today}T12:00:00Z`) - ((wd + 6) % 7) * 86400000).toISOString().slice(0, 10);
  }
  function teamGoalState(at = new Date()) {
    const goal = teamGoal(); if (!goal) return null;
    const ws = weekStart(at); const we = new Date(Date.parse(`${ws}T12:00:00Z`) + 7 * 86400000).toISOString().slice(0, 10);
    const done = q("SELECT COUNT(*) AS n FROM rides WHERE status = 'completed' AND completed_at >= ? AND completed_at < ?")
      .get(localMidnight(ws, tz()).toISOString(), localMidnight(we, tz()).toISOString()).n;
    const daysLeft = Math.max(0, Math.round((Date.parse(`${we}T12:00:00Z`) - Date.parse(`${localDate(at.toISOString())}T12:00:00Z`)) / 86400000));
    return { goal, done, week_start: ws, days_left: daysLeft, hit: done >= goal };
  }
  function checkTeamGoal() {
    const st = teamGoalState(); if (!st || !st.hit || getSettings().team_goal_hit === st.week_start) return null;
    setSetting('team_goal_hit', st.week_start);
    live.send('fun', { kind: 'teamgoal', n: st.goal });
    return st.goal;
  }
  app.locals.checkTeamGoal = checkTeamGoal; app.locals.teamGoalState = teamGoalState;
  app.get('/api/team-goal', requireRole(), (req, res) => res.json({ team_goal: teamGoalState() }));
  function afterRidesChanged() {
    if (milestoneTimer || (!funOn('surprises') && !teamGoal())) return;
    milestoneTimer = setTimeout(() => { milestoneTimer = null; try { checkMilestone(); } catch { /* never mind */ } try { checkTeamGoal(); } catch { /* never mind */ } }, 1500); milestoneTimer.unref?.();
  }
  // ---------- paper run sheet (src/runsheet.js) ----------
  require('./runsheet').mountRunSheet(app, { q, requireRole, tz, localDate, brandName, contactPhone });
  // ---------- vans in the shop on set days (src/vanout.js) ----------
  const vanOut = require('./vanout').mountVanOut(app, { db, q, requireRole, bad, localDate, live, ridesChanged });
  app.locals.vanOutTick = vanOut.tick;
  if (jobsHere) { setTimeout(() => { try { vanOut.tick(); } catch (e) { console.error('Van dates failed:', e.message); } }, 5000).unref(); setInterval(() => { if (gone()) return; try { vanOut.tick(); } catch (e) { console.error('Van dates failed:', e.message); } }, 600000).unref(); }
  // ---------- messages to drivers, notes for the next driver, break reminders (src/teamnotes.js) ----------
  const teamNotes = require('./teamnotes').mountTeamNotes(app, { db, q, requireRole, bad, now, live, push, quietly, getSettings, featureOn, IS_DRIVER });
  app.locals.breakTick = teamNotes.breakTick;
  if (jobsHere) setInterval(() => { if (gone()) return; try { teamNotes.breakTick(); } catch (e) { console.error('Break reminders failed:', e.message); } }, 5 * 60000).unref();
  // ---------- driver achievements (src/achievements.js) ----------
  require('./achievements').mountAchievements(app, { db, q, requireRole, tz });
  // ---------- lost and found (src/lostfound.js) ----------
  // A business with several locations (src/groups.js): only hosted businesses can be in a group.
  if (opts.group && opts.business) {
    require('./groups').mountGroups(app, { kit: opts.group, requireRole, bad, baseUrl, business: opts.business, siteUrl: opts.siteUrl, limits, clientIp, bus,
      userRow: (id) => q('SELECT name, email, phone, password_hash, lang FROM users WHERE id = ?').get(id),
      rideRow: (id) => q('SELECT * FROM rides WHERE id = ?').get(id),
      addRideNote: (id, text) => { const line = `[${fmtWhen(now())}] ${text}`; q("UPDATE rides SET notes = CASE WHEN notes IS NULL OR notes = '' THEN ? ELSE notes || char(10) || ? END, updated_at = ? WHERE id = ?").run(line, line, now(), id); },
      // Another location's ride, now on this board: it starts (drop off) or ends (pick up) at that location.
      bookHelp: (req, d, h) => {
        const from = d.from || {};
        const where = `${d.type === 'dropoff' ? 'Pick them up at' : 'Take them to'} ${from.name || 'the other location'}${from.address ? `, ${from.address}` : ''}`;
        const notes = `🤝 For ${from.name || 'another location'}. ${where}.${h.note ? ` ${h.note}` : ''}${from.phone ? ` Their desk: ${from.phone}.` : ''}`.slice(0, 500);
        const r = Object.fromEntries(RIDE_FIELDS.map((f) => [f, d[f] ?? null]));
        Object.assign(r, { notes, ro_number: null, urgent_reason: null, priority: d.priority === 'urgent' ? 'urgent' : 'normal', passengers: Number(d.passengers) || 1, accessible: d.accessible ? 1 : 0 });
        if (!r.customer_name || !r.address || !r.scheduled_at || !['pickup', 'dropoff'].includes(r.type)) return { error: 'This request is missing its ride details.' };
        const ride = insertRide(r, { source: 'group', booked_by: req.user.id });
        q('UPDATE rides SET help_from = ?, help_place = ?, help_lat = ?, help_lng = ? WHERE id = ?').run(from.name || null, from.address || null, from.lat ?? null, from.lng ?? null, ride.id);
        pushNewRide(ride.id);
        return { id: ride.id, url: `${baseUrl(req)}/t/${ride.track_token}` };
      } });
  }
  const lostKit = require('./lostfound').mountLost(app, { db, q, requireRole, bad, now, getSettings, sms, toE164, smsLog, contactPhone, canAct, live, push });
  app.locals.lostNudge = lostKit.nudge;
  if (jobsHere) setInterval(() => { if (gone()) return; try { lostKit.tidy(); } catch (e) { console.error('Lost and found tidy failed:', e.message); } }, 6 * 3600000).unref();
  // ---------- Settings → Billing: a hosted business pays for what it uses ----------
  const noBilling = (res) => bad(res, 'Billing is handled by Turas Lúbtha for this shuttle.', 404);
  app.get('/api/billing', requireRole('admin'), (req, res) => { if (!opts.billing) return noBilling(res); res.json(opts.billing.info()); });
  app.post('/api/billing/quote', requireRole('admin'), (req, res) => { if (!opts.billing) return noBilling(res); res.json({ quote: opts.billing.quote((req.body || {}).choice) }); });
  app.post('/api/billing/leaving', requireRole('admin'), (req, res) => {
    if (!opts.billing || !opts.billing.leaving) return noBilling(res);
    const b = req.body || {};
    if (b.reasons != null && !Array.isArray(b.reasons)) return bad(res, 'Pick a reason or write a few words.');
    const r = opts.billing.leaving({ reasons: b.reasons, comment: typeof b.comment === 'string' ? b.comment : '', by: req.user.email });
    if (r.error) return bad(res, r.error);
    res.json({ ok: true });
  });
  app.post('/api/billing/change', requireRole('admin'), async (req, res) => {
    if (!opts.billing) return noBilling(res);
    try {
      const r = await opts.billing.change((req.body || {}).choice, { origin: baseUrl(req), returnUrl: `${baseUrl(req)}/admin#settings/billing`, email: req.user.email });
      if (r.error) return bad(res, r.error);
      console.log(new Date().toLocaleString(), `[billing] plan changed by ${req.user.email}.`);
      res.json(r);
    } catch (e) { bad(res, `Stripe: ${e.message}`, 502); }
  });
  // Invite a business: this business's link, and who joined with it (a month free for both once they pay).
  app.get('/api/billing/invite', requireRole('admin'), (req, res) => {
    if (!opts.billing || !opts.billing.invite) return noBilling(res);
    try { res.json(opts.billing.invite()); } catch (e) { bad(res, e.message); }
  });
  app.post('/api/billing/portal', requireRole('admin'), async (req, res) => {
    if (!opts.billing) return noBilling(res);
    try { const r = await opts.billing.portal(`${baseUrl(req)}/admin#settings/billing`); if (r.error) return bad(res, r.error); res.json(r); }
    catch (e) { bad(res, `Stripe: ${e.message}`, 502); }
  });

  // The PC's own shuttle switches parts runs on and off itself (a hosted business gets them with its plan).
  app.post('/api/settings/parts-on', requireRole('admin'), (req, res) => {
    if (plan()) return bad(res, 'Parts runs come with your plan. Ask Turas Lúbtha to add them.');
    setSetting('parts_on', req.body && req.body.on ? '1' : '0');
    res.json({ on: featureOn('parts') });
  });
  app.get('/parts', (req, res, next) => page('parts.html')(req, res, next));
  app.get('/parts/reports', (req, res, next) => page('parts-reports.html')(req, res, next));
  app.get('/driver/parts', (req, res, next) => page('parts-driver.html')(req, res, next));
  app.get('/p/:token', (req, res, next) => { res.set('Referrer-Policy', 'strict-origin').set('X-Robots-Tag', 'noindex'); page('parts-shop.html')(req, res, next); });

  function trackedRide(req, res) {
    const key = `trackmiss|${clientIp(req)}`;
    if (limits.count(key, 3600000) >= 40) { bad(res, 'Too many tries. Check the link in your text message, or call us.', 429); return null; }
    const ride = q(`${RIDE_SELECT} WHERE r.track_token = ?`).get(trackCode(req.params.token));
    if (!ride) { limits.hit(key, 3600000); bad(res, 'Ride not found. Check the link in your text message, or call us.', 404); return null; }
    return ride;
  }
  // How far along a ride is: when the driver should get there (from their route, or estimated from
  // how far the van is), how many stops come first, and its place in line. Used by the customer's
  // tracking page and the BDC / advisor desk.
  function rideProgress(ride) {
    let driverLoc = null;
    if (ride.driver_id && ['en_route', 'onboard'].includes(ride.status)) {
      const d = q('SELECT last_lat, last_lng, last_loc_at FROM users WHERE id = ?').get(ride.driver_id);
      if (d && d.last_lat != null) driverLoc = { lat: d.last_lat, lng: d.last_lng, at: d.last_loc_at };
    }
    // Planned arrival from the driver's route (only while the driver is on the way).
    let eta = null;
    if (ride.driver_id && ['assigned', 'en_route'].includes(ride.status)) {
      const d = q('SELECT * FROM users WHERE id = ?').get(ride.driver_id);
      const stop = d && liveRoute(d)?.stops.find((x) => x.ride_id === ride.id);
      if (stop && new Date(stop.eta) > Date.now() - 15 * 60000) eta = stop.eta;
    }
    // No planned route? Estimate from how far the van is (road miles ≈ 1.35 × straight line, ~28 mph in town).
    let etaEstimated = false;
    if (!eta && driverLoc && ride.status === 'en_route' && ride.lat != null) {
      const km = distanceKm(driverLoc, { lat: ride.lat, lng: ride.lng });
      eta = new Date(Date.now() + Math.max(1, Math.round(((km * KM_TO_MI * 1.35) / 28) * 60)) * 60000).toISOString(); etaEstimated = true;
    } else if (!eta && driverLoc && ride.status === 'onboard') {
      const target = ride.type === 'pickup' ? dealerOrigin() : (ride.lat != null ? { lat: ride.lat, lng: ride.lng } : null);
      if (target) { const km = distanceKm(driverLoc, target); eta = new Date(Date.now() + Math.max(1, Math.round(((km * KM_TO_MI * 1.35) / 28) * 60)) * 60000).toISOString(); etaEstimated = true; }
    }
    let position = null;
    if (ride.status === 'requested' || ride.status === 'assigned') position = queuePositions().get(ride.id) ?? null;
    // Who's coming: the driver's photo, and how many stops they make before this customer.
    let driverPhoto = null; let stopsBefore = null;
    if (ride.driver_id && ['assigned', 'en_route', 'onboard'].includes(ride.status)) {
      const d = q('SELECT * FROM users WHERE id = ?').get(ride.driver_id);
      if (d && d.photo) driverPhoto = `/api/public/track/${encodeURIComponent(ride.track_token)}/photo?v=${d.photo_v || 1}`;
      const stops = d && liveRoute(d)?.stops;
      if (stops) {
        const onboard = ride.status === 'onboard';
        const mine = (x) => (x.kind === 'dealer'
          ? ((onboard ? x.drop_ids : x.load_ids) || []).includes(ride.id) && (onboard ? ride.type === 'pickup' : ride.type === 'dropoff')
          : x.ride_id === ride.id && (onboard ? x.kind === 'dropoff' : x.kind === 'pickup'));
        const at = stops.findIndex(mine);
        if (at >= 0) stopsBefore = at;
      }
    }
    return { driverLoc, eta, etaEstimated, position, driverPhoto, stopsBefore };
  }
  // ---------- desk board (BDC and advisors) ----------
  // Everything a person answering a customer's call needs at a glance: every driver on shift and
  // what they're doing, rides that need attention (no driver yet, running late, customer replied),
  // and how far along each open ride is (arrival time, stops before it, place in line).
  // Who has what: every driver on shift (or still holding rides) with all their open rides in the
  // order they'll do them, and the rides nobody has yet. Drivers see a short version (teamLine).
  function lanes() {
    const nowMs = Date.now();
    const open = q(`${RIDE_SELECT} WHERE r.status IN ('requested','assigned','en_route','onboard') ORDER BY r.scheduled_at`).all();
    const ORDER = { onboard: 0, en_route: 1, assigned: 2, requested: 3 };
    const card = (r) => {
      const p = rideProgress(r);
      return { id: r.id, type: r.type, status: r.status, customer: r.customer_name, passengers: r.passengers || 1, address: r.address || '',
        scheduled_at: r.scheduled_at, eta: p.eta || null, urgent: r.priority === 'urgent', arrived: !!r.arrived_at, accessible: !!r.accessible,
        late_min: r.status !== 'onboard' && nowMs - Date.parse(r.scheduled_at) > 5 * 60000 ? Math.round((nowMs - Date.parse(r.scheduled_at)) / 60000) : null,
        booked_by: r.booked_by_name || r.advisor_name || (r.source === 'customer' ? 'Online request' : r.source === 'kiosk' ? 'Kiosk' : r.source === 'repeat' ? 'Repeating trip' : ''),
        offered_to: r.offered_to || null };
    };
    const holders = new Set(open.map((r) => r.driver_id).filter(Boolean));
    const people = q(`SELECT u.*, v.name AS vehicle_name, v.seats AS vehicle_seats FROM users u LEFT JOIN vehicles v ON v.id = u.vehicle_id
                      WHERE u.active = 1 AND (( ${IS_DRIVER()} AND u.on_duty = 1) OR u.id IN (${[...holders].map(() => '?').join(',') || 'NULL'})) ORDER BY u.name`).all(...holders);
    const drivers = people.map((u) => {
      const route = liveRoute(u); const stops = route ? route.stops : [];
      const rank = new Map(); stops.forEach((x, i) => [x.ride_id, ...(x.load_ids || []), ...(x.drop_ids || [])].filter(Boolean).forEach((id) => { if (!rank.has(id)) rank.set(id, i); }));
      const mine = open.filter((r) => r.driver_id === u.id)
        .sort((a, b) => ORDER[a.status] - ORDER[b.status] || (rank.get(a.id) ?? 99) - (rank.get(b.id) ?? 99) || Date.parse(a.scheduled_at) - Date.parse(b.scheduled_at));
      return { id: u.id, name: u.name, on_duty: !!u.on_duty, on_break: breakOf(u), van: u.vehicle_name || null, seats: u.vehicle_seats || null,
        on_board: mine.filter((r) => r.status === 'onboard').reduce((n, r) => n + (r.passengers || 1), 0),
        free_at: stops.length ? stops[stops.length - 1].eta : null, rides: mine.map(card) };
    });
    const waiting = open.filter((r) => !r.driver_id).map(card).sort((a, b) => (b.urgent - a.urgent) || Date.parse(a.scheduled_at) - Date.parse(b.scheduled_at));
    return { drivers, waiting, at: new Date(nowMs).toISOString() };
  }
  app.get('/api/desk/lanes', requireRole('advisor'), (req, res) => res.json(lanes()));
  // For drivers: the rest of the team in one line each ("Maria: 3 rides, free about 2:40").
  app.get('/api/driver/team-line', requireRole('driver'), (req, res) => {
    const l = lanes();
    // Who has who: each teammate's customers (first name and last initial), so a driver can tell at a glance.
    const short = (n) => { const w = String(n || '').trim().split(/\s+/); return w.length > 1 ? `${w[0]} ${w[w.length - 1][0]}.` : w[0] || ''; };
    res.json({ team: l.drivers.filter((d) => d.id !== req.user.id && d.on_duty).map((d) => ({ name: d.name.split(' ')[0], rides: d.rides.length, on_break: !!d.on_break, free_at: d.free_at, van: d.van,
      who: d.rides.map((c) => ({ customer: short(c.customer), type: c.type, status: c.status, at: c.scheduled_at, arrived: !!c.arrived })) })),
      waiting: l.waiting.length });
  });
  app.get('/api/desk/board', requireRole('advisor'), (req, res) => {
    const nowMs = Date.now();
    const open = q(`${RIDE_SELECT} WHERE r.status IN ('requested','assigned','en_route','onboard') ORDER BY r.scheduled_at`).all();
    const progress = {};
    for (const r of open) {
      const p = rideProgress(r);
      progress[r.id] = { eta: p.eta, eta_estimated: p.etaEstimated, stops_before: p.stopsBefore, place_in_line: p.position };
    }
    const first = (n) => String(n || '').split(' ')[0];
    const ORDER = { onboard: 0, en_route: 1, assigned: 2 };
    const drivers = q(`SELECT u.*, v.name AS vehicle_name, v.color AS vehicle_color, v.make_model AS vehicle_make_model, v.plate AS vehicle_plate
                       FROM users u LEFT JOIN vehicles v ON v.id = u.vehicle_id WHERE ${IS_DRIVER()} AND u.active = 1 AND u.on_duty = 1 ORDER BY u.name`).all().map((u) => {
      const mine = open.filter((r) => r.driver_id === u.id).sort((a, b) => ORDER[a.status] - ORDER[b.status] || new Date(a.scheduled_at) - new Date(b.scheduled_at));
      const now1 = mine[0] || null;
      const route = liveRoute(u);
      const stops = route ? route.stops : [];
      const onboard = mine.filter((r) => r.status === 'onboard');
      return {
        id: u.id, name: u.name, first: first(u.name), phone: u.phone || '', on_break: breakOf(u),
        vehicle: u.vehicle_name ? { name: u.vehicle_name, color: u.vehicle_color, make_model: u.vehicle_make_model, plate: u.vehicle_plate } : null,
        location_age_min: u.last_loc_at ? Math.round((nowMs - new Date(u.last_loc_at)) / 60000) : null,
        doing: now1 ? { status: now1.status, ride_id: now1.id, customer: first(now1.customer_name), type: now1.type, arrived: !!now1.arrived_at } : null,
        on_board: onboard.map((r) => first(r.customer_name)),
        rides: mine.length,
        next_stop: stops[0] ? { label: stops[0].label, eta: stops[0].eta } : null,
        free_at: stops.length ? stops[stops.length - 1].eta : null,
      };
    });
    // Needs attention.
    const late = open.filter((r) => r.status !== 'onboard' && nowMs - new Date(r.scheduled_at) > 5 * 60000)
      .map((r) => ({ ride_id: r.id, customer: r.customer_name, type: r.type, late_min: Math.round((nowMs - new Date(r.scheduled_at)) / 60000), driver: first(r.driver_name) || null }));
    const lateIds = new Set(late.map((x) => x.ride_id));
    const waiting = open.filter((r) => !r.driver_id && new Date(r.scheduled_at) - nowMs < 60 * 60000 && !lateIds.has(r.id))
      .map((r) => ({ ride_id: r.id, customer: r.customer_name, type: r.type, in_min: Math.max(0, Math.round((new Date(r.scheduled_at) - nowMs) / 60000)) }));
    const REPLY = { coming: 'is coming out', need5: 'needs 5 more minutes' };
    const said = [];
    for (const r of open) {
      if (r.customer_reply && r.customer_reply_at && nowMs - new Date(r.customer_reply_at) < 60 * 60000) said.push({ ride_id: r.id, customer: r.customer_name, what: REPLY[r.customer_reply] || r.customer_reply, at: r.customer_reply_at });
      const lastLine = String(r.notes || '').split('\n').filter(Boolean).pop() || '';
      const m = /^\[(.+?)\] (Customer texted: |Customer: )(.+)$/.exec(lastLine);
      if (m && r.updated_at && nowMs - new Date(r.updated_at) < 60 * 60000) said.push({ ride_id: r.id, customer: r.customer_name, what: m[2].startsWith('Customer texted') ? `texted: “${m[3].slice(0, 120)}”` : m[3].replace(/\.$/, ''), at: r.updated_at });
    }
    res.json({ at: new Date(nowMs).toISOString(), drivers, attention: { late, waiting, said }, progress });
  });

  // ---------- the record of late and closed days (Reports → Late and closed days) ----------
  db.exec(`CREATE TABLE IF NOT EXISTS day_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT, day TEXT NOT NULL, kind TEXT NOT NULL, minutes INTEGER, note TEXT,
    by_name TEXT, texted INTEGER NOT NULL DEFAULT 0, rides INTEGER, at TEXT NOT NULL, cleared_at TEXT)`);
  db.exec('CREATE INDEX IF NOT EXISTS day_log_day ON day_log(day)');
  // Closed days: one row each, kept in step with the list (a future day taken off the list goes too).
  function logClosedDays(list, by) {
    const today = localDate(new Date().toISOString());
    const had = q("SELECT id, day FROM day_log WHERE kind = 'closed_day' AND day >= ?").all(today);
    for (const r of had) if (!list.some((d) => d.date === r.day)) q('DELETE FROM day_log WHERE id = ?').run(r.id);
    for (const d of list) {
      const row = q("SELECT id FROM day_log WHERE kind = 'closed_day' AND day = ?").get(d.date);
      const note = `${d.open ? `Short hours ${d.open}–${d.close}. ` : ''}${d.note || ''}`.trim();
      if (row) q('UPDATE day_log SET note = ? WHERE id = ?').run(note, row.id);
      else q("INSERT INTO day_log (day, kind, note, by_name, at) VALUES (?, 'closed_day', ?, ?, ?)").run(d.date, note, by, now());
    }
  }
  // ---------- today's message to riders (snow, a breakdown, running late) ----------
  // One button: every customer with a ride still to come today gets a text in their language, and
  // the same note shows on their tracking page. "No shuttle today" also closes today for new bookings.
  function dayNotice() {
    let n = null; try { n = JSON.parse(getSettings().day_notice || 'null'); } catch { n = null; }
    return n && n.day === localDate(new Date().toISOString()) ? n : null;
  }
  function dayNoticeText(n, es, { link = '' } = {}) {
    const dealer = getSettings().dealer_name || 'The shuttle'; const phone = contactPhone();
    const note = es ? (n.note_es || n.note) : n.note;
    if (n.kind === 'late') return es ? `${dealer}: hoy el shuttle va unos ${n.minutes} minutos tarde.${note ? ` ${note}` : ''} Disculpe la espera.${link ? ` Siga su viaje: ${link}` : ''}`
      : `${dealer}: the shuttle is running about ${n.minutes} minutes late today.${note ? ` ${note}` : ''} Sorry for the wait.${link ? ` Track your ride: ${link}` : ''}`;
    if (n.kind === 'closed') return es ? `${dealer}: hoy no hay shuttle.${note ? ` ${note}` : ''}${phone ? ` Llámenos al ${phone} para arreglar su viaje.` : ''}`
      : `${dealer}: there's no shuttle today.${note ? ` ${note}` : ''}${phone ? ` Please call us at ${phone} to sort out your ride.` : ''}`;
    return `${dealer}: ${note}${link ? ` ${es ? 'Su viaje' : 'Your ride'}: ${link}` : ''}`;
  }
  const todaysOpenRides = () => {
    const today = localDate(new Date().toISOString());
    return q("SELECT * FROM rides WHERE status IN ('requested','assigned','en_route') AND scheduled_at >= ? AND scheduled_at <= ? ORDER BY scheduled_at")
      .all(new Date(Date.now() - 36 * 3600000).toISOString(), new Date(Date.now() + 36 * 3600000).toISOString()).filter((r) => localDate(r.scheduled_at) === today);
  };
  app.get('/api/reports/days', requireRole('admin'), (req, res) => {
    const days = [30, 90, 365].includes(Number(req.query.days)) ? Number(req.query.days) : 90;
    const today = localDate(new Date().toISOString());
    const from = new Date(Date.parse(`${today}T12:00:00Z`) - days * 86400000).toISOString().slice(0, 10);
    const rows = q('SELECT day, kind, minutes, note, by_name, texted, rides, at, cleared_at FROM day_log WHERE day >= ? AND day <= ? ORDER BY day DESC, at DESC').all(from, today);
    const count = (k) => new Set(rows.filter((r) => k.includes(r.kind)).map((r) => r.day)).size;
    res.json({ days, rows, summary: { late: count(['late']), no_shuttle: count(['closed']), closed: count(['closed_day']), other: count(['other']), texted: rows.reduce((a, r) => a + (r.texted || 0), 0) } });
  });
  app.get('/api/day-notice', requireRole('admin', 'advisor'), (req, res) => {
    const rides = todaysOpenRides();
    res.json({ forecast: forecastNote(), notice: dayNotice(), rides: rides.length, with_phone: new Set(rides.map((r) => toE164(r.customer_phone || '')).filter(Boolean)).size, texting: !!sms.configured });
  });
  // Drivers see today's message too (what customers were told), and the snow forecast.
  app.get('/api/driver/today-note', requireRole('driver'), (req, res) => {
    const n = dayNotice();
    res.json({ notice: n ? { kind: n.kind, minutes: n.minutes || null, note: n.note || '', note_es: n.note_es || '' } : null, forecast: forecastNote() });
  });
  app.post('/api/day-notice', requireRole('admin', 'advisor'), (req, res) => {
    const b = req.body || {}; const clean = (v) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, 160) : '');
    if (!['late', 'closed', 'other'].includes(b.kind)) return bad(res, 'Pick running late, no shuttle today, or your own message.');
    const n = { kind: b.kind, note: clean(b.note), note_es: clean(b.note_es), day: localDate(new Date().toISOString()), at: new Date().toISOString(), by: req.user.name || req.user.email };
    if (b.kind === 'late') { n.minutes = Math.round(Number(b.minutes)); if (!Number.isInteger(n.minutes) || n.minutes < 5 || n.minutes > 240) return bad(res, 'Say how late, from 5 to 240 minutes.'); }
    if (b.kind === 'other' && !n.note) return bad(res, 'Write the message for riders.');
    // Texts: one per phone number, in that customer's language, with their tracking link.
    const rides = todaysOpenRides(); const seen = new Set(); let sent = 0; let skipped = 0;
    const wantText = b.text !== false && sms.configured;
    if (wantText) {
      for (const r of rides) {
        const to = toE164(r.customer_phone || ''); if (!to) { skipped++; continue; } if (seen.has(to)) continue; seen.add(to);
        const body = dayNoticeText(n, r.lang === 'es', { link: n.kind === 'closed' ? '' : `${baseUrl(req)}/t/${r.track_token}` });
        sent++;
        Promise.resolve().then(() => sms.send(to, body)).then(() => smsLog(r.id, 'day_notice', to, body, 'sent'))
          .catch((e) => { smsLog(r.id, 'day_notice', to, body, 'failed', e.message); console.error('Text failed:', e.message); });
      }
    }
    n.texted = sent; setSetting('day_notice', JSON.stringify(n));
    q('INSERT INTO day_log (day, kind, minutes, note, by_name, texted, rides, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(n.day, n.kind, n.minutes || null, n.note || '', n.by || '', sent, rides.length, n.at);
    // No shuttle today: also stop new bookings for today (a closed day, with the same note).
    if (n.kind === 'closed' && !closedDays().some((x) => x.date === n.day && !x.open)) {
      let list = []; try { list = JSON.parse(getSettings().closed_days || '[]'); } catch { list = []; }
      setSetting('closed_days', JSON.stringify([...(Array.isArray(list) ? list : []), { date: n.day, note: n.note, note_es: n.note_es }].sort((x, y) => (x.date < y.date ? -1 : 1))));
    }

    console.log(new Date().toLocaleString(), `[day notice] ${n.kind} by ${n.by}: ${sent} text${sent === 1 ? '' : 's'}.`);
    res.json({ notice: n, rides: rides.length, sent, skipped, texting: !!sms.configured });
  });
  app.delete('/api/day-notice', requireRole('admin', 'advisor'), (req, res) => {
    const n = dayNotice(); setSetting('day_notice', '');
    if (n) q('UPDATE day_log SET cleared_at = ? WHERE day = ? AND kind = ? AND at = ?').run(now(), n.day, n.kind, n.at);
    // Lift the closed day it added (only if it's the same day and nobody changed the note).
    if (n && n.kind === 'closed') {
      let list = []; try { list = JSON.parse(getSettings().closed_days || '[]'); } catch { list = []; }
      setSetting('closed_days', JSON.stringify((Array.isArray(list) ? list : []).filter((d) => !(d.date === n.day && (d.note || '') === n.note))));
    }
    res.json({ ok: true });
  });
  // "Book this again": what the booking page fills in (never the whole phone number).
  const canBookAgain = (ride) => featureOn('again') && getSettings().public_requests === '1' && ride.status === 'completed' && !ride.cleared_at;
  app.get('/api/public/track/:token/again', (req, res) => {
    const ride = trackedRide(req, res); if (!ride) return;
    if (!canBookAgain(ride)) return bad(res, 'This ride can’t be booked again from here. Please call us.', 404);
    const digits = String(ride.customer_phone || '').replace(/\D/g, '');
    res.json({ type: ride.type, customer_name: ride.customer_name, address: ride.address, lat: ride.lat, lng: ride.lng, lang: ride.lang === 'es' ? 'es' : 'en', phone_end: digits.length >= 4 ? digits.slice(-2) : '' });
  });
  app.get('/api/public/track/:token', (req, res) => {
    const ride = trackedRide(req, res);
    if (!ride) return;
    stats.sawTracker(ride.track_token);
    // The customer has their link open (staff signed in on this browser don't count): the driver sees it.
    if (!req.user && ['requested', 'assigned', 'en_route', 'onboard'].includes(ride.status)) {
      const at = now(); const last = ride.link_last_seen_at ? new Date(ride.link_last_seen_at).getTime() : 0;
      if (Date.now() - last > 60000) {
        q('UPDATE rides SET link_seen_at = COALESCE(link_seen_at, ?), link_last_seen_at = ? WHERE id = ?').run(at, at, ride.id);
        if (!ride.link_seen_at || ride.arrived_at) ridesChanged(); // first look, or the driver is waiting: show it now
      }
    }
    const { driverLoc, eta, etaEstimated, position, driverPhoto, stopsBefore } = rideProgress(ride);
    const s = getSettings();
    res.json({
      ride: {
        type: ride.type, status: ride.status, customer_first_name: ride.customer_name.split(' ')[0],
        address: ride.address, lat: ride.lat, lng: ride.lng, scheduled_at: ride.scheduled_at,
        driver_name: ride.driver_name ? ride.driver_name.split(' ')[0] : null,
        vehicle: ride.vehicle_name ? { name: ride.vehicle_name, color: ride.vehicle_color, make_model: ride.vehicle_make_model, plate: ride.vehicle_plate } : null,
        updated_at: /^\d{4}-\d\d-\d\d \d/.test(String(ride.updated_at)) ? `${String(ride.updated_at).replace(' ', 'T')}Z` : ride.updated_at, lang: ride.lang === 'es' ? 'es' : 'en',
        // When it really happened (the scheduled time can be later, e.g. the drop-off wait).
        onboard_at: ride.onboard_at || null, completed_at: ride.status === 'completed' ? ride.completed_at : null,
      },
      driver_location: driverLoc,
      eta, eta_estimated: etaEstimated,
      queue_position: position,
      driver_photo: driverPhoto, stops_before: stopsBefore,
      // Another location in the group took this ride: its tracking page has the van.
      handed: ride.handed_url ? { name: ride.handed_to, url: ride.handed_url } : null,
      // A drop off starts at the business: where to wait for the shuttle there (note and photo, if set).
      wait_here: ride.type === 'dropoff' && ['requested', 'assigned', 'en_route'].includes(ride.status) && (s.wait_note || s.wait_photo)
        ? { note: (ride.lang === 'es' && s.wait_note_es) || s.wait_note || '', photo: s.wait_photo ? `/brand/wait.jpg?v=${s.wait_photo_v || 1}` : null } : null,
      arrived_at: ['assigned', 'en_route'].includes(ride.status) ? ride.arrived_at : null,
      arrive_wait_min: Number(s.arrive_wait_min) || 5,
      customer_reply: ride.arrived_at ? ride.customer_reply : null,
      can_change: s.customer_actions !== '0' && ['requested', 'assigned', 'en_route'].includes(ride.status),
      can_move: canMove(ride),
      // Flight pickups: the flight, and where the rider says they are (Landed, At baggage claim, At the curb).
      flight: featureOn('flights') ? ride.flight || null : null,
      rider_status: featureOn('flights') && ride.rider_status ? { status: ride.rider_status, door: ride.rider_door || '', at: ride.rider_status_at } : null,
      can_status: canSayWhere(ride),
      accessible: !!ride.accessible,
      book_again: canBookAgain(ride),
      // Today's message to riders (snow, running late), on rides still to come today.
      day_notice: (() => { const n = dayNotice(); return n && ['requested', 'assigned', 'en_route'].includes(ride.status) && localDate(ride.scheduled_at) === n.day ? { kind: n.kind, text: dayNoticeText(n, ride.lang === 'es') } : null; })(),
      return_ride: featureOn('returns') ? returnInfo(ride) : null,
      ...managerKit.rateState(ride),
      // Tip the driver: their own link, after the ride (for a week). Tips go straight to them.
      tips: featureOn('tips') && ride.status === 'completed' && ride.driver_id && ride.completed_at && Date.now() - Date.parse(ride.completed_at) < 7 * 86400000
        ? (() => { const u = q('SELECT tips, tips_off FROM users WHERE id = ?').get(ride.driver_id); return u && !u.tips_off ? tipList(u) : []; })() : [],
      dealer: { name: s.dealer_name, address: s.dealer_address, phone: contactPhone(), can_text: phonePolicy().customer_sees !== 'desk', lat: Number(s.dealer_lat), lng: Number(s.dealer_lng) },
    });
  });

  // ---------- spectator links ----------
  // Admins share a read-only live map of one driver (or every driver on shift) that runs
  // out after a few hours. It shows vans, speed, battery and the planned route line, but no
  // customer names, phones or addresses. Only a hash of the link is stored.
  const SPECTATE_HOURS = [1, 4, 12, 24];
  const specRow = (l) => {
    const d = l.driver_id ? q('SELECT name FROM users WHERE id = ?').get(l.driver_id) : null;
    return { id: l.id, label: l.label, driver_id: l.driver_id, driver_name: d ? d.name : null, created_at: l.created_at, expires_at: l.expires_at,
      revoked: !!l.revoked_at, active: !l.revoked_at && l.expires_at > now(), views: l.views,
      created_by: l.created_by ? (q('SELECT name FROM users WHERE id = ?').get(l.created_by) || {}).name || null : null };
  };
  app.get('/api/spectate-links', requireRole('admin'), (req, res) => {
    q('DELETE FROM spectate_links WHERE expires_at < ?').run(new Date(Date.now() - 7 * 86400000).toISOString());
    res.json({ links: q('SELECT * FROM spectate_links ORDER BY id DESC LIMIT 50').all().map(specRow) });
  });
  app.post('/api/spectate-links', requireRole('admin'), (req, res) => {
    const b = req.body || {};
    const hours = Number(b.hours);
    if (!SPECTATE_HOURS.includes(hours)) return bad(res, 'Pick how long the link works: 1, 4, 12 or 24 hours.');
    let driverId = null;
    if (b.driver_id) {
      const d = q(`SELECT id FROM users WHERE id = ? AND ${IS_DRIVER('users')} AND active = 1`).get(Number(b.driver_id));
      if (!d) return bad(res, 'Driver not found.');
      driverId = d.id;
    }
    const token = randomToken(18);
    const expires = new Date(Date.now() + hours * 3600000).toISOString();
    const id = Number(q('INSERT INTO spectate_links (token_hash, driver_id, label, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(hashToken(token), driverId, str(b.label, 80), req.user.id, now(), expires).lastInsertRowid);
    console.log(new Date().toLocaleString(), `[spectate] ${req.user.name} made a ${hours}-hour spectator link${driverId ? '' : ' for all drivers'}.`);
    res.status(201).json({ url: `${baseUrl(req)}/s/${token}`, link: specRow(q('SELECT * FROM spectate_links WHERE id = ?').get(id)) });
  });
  app.post('/api/spectate-links/:id/revoke', requireRole('admin'), (req, res) => {
    const done = q('UPDATE spectate_links SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(now(), Number(req.params.id)).changes;
    if (!done) return bad(res, 'Link not found.', 404);
    res.json({ ok: true });
  });
  // The live view (public, by link). Wrong links are limited like tracking codes.
  app.get('/api/spectate/:token', (req, res) => {
    const key = `specmiss|${clientIp(req)}`;
    if (limits.count(key, 3600000) >= 40) return bad(res, 'Too many tries.', 429);
    const l = q('SELECT * FROM spectate_links WHERE token_hash = ?').get(hashToken(String(req.params.token).slice(0, 100)));
    if (!l) { limits.hit(key, 3600000); return bad(res, 'This link doesn’t work. Ask us for a new one.', 404); }
    if (l.revoked_at || l.expires_at <= now()) return bad(res, 'This link has ended. Ask us for a new one.', 410);
    if (!req.query.again) q('UPDATE spectate_links SET views = views + 1 WHERE id = ?').run(l.id);
    const rows = q(`SELECT u.*, v.name AS vehicle_name, v.make_model, v.color FROM users u LEFT JOIN vehicles v ON v.id = u.vehicle_id
                    WHERE ${IS_DRIVER()} AND u.active = 1 ${l.driver_id ? 'AND u.id = ?' : 'AND u.on_duty = 1'}`).all(...(l.driver_id ? [l.driver_id] : []));
    const s = getSettings();
    res.set('Cache-Control', 'no-store').json({
      label: l.label, expires_at: l.expires_at, one_driver: !!l.driver_id,
      dealer: { name: s.dealer_name, lat: Number(s.dealer_lat), lng: Number(s.dealer_lng) },
      drivers: rows.map((u) => {
        const rt = liveRoute(u);
        const fresh = u.last_loc_at && Date.now() - new Date(u.last_loc_at) < 6 * 3600000; // nothing older than 6 hours
        return {
          id: u.id, name: u.name.split(' ')[0], on_duty: !!u.on_duty,
          vehicle: u.vehicle_name ? [u.color, u.make_model].filter(Boolean).join(' ') || u.vehicle_name : null, vehicle_name: u.vehicle_name,
          lat: fresh ? u.last_lat : null, lng: fresh ? u.last_lng : null, at: fresh ? u.last_loc_at : null,
          heading: u.last_heading, speed: u.last_speed, battery: u.last_battery || null,
          // The route line and stop order only: no customer names or addresses.
          route: rt ? { path: rt.path, finish_at: rt.finish_at, stops: rt.stops.map((x) => ({ kind: x.kind, lat: x.lat, lng: x.lng, eta: x.eta })) } : null,
        };
      }),
    });
  });

  // ---------- customer actions from the tracking page ----------
  // "Running late" adds a dated note to the ride; "Cancel" cancels it with a reason. The driver
  // (and the advisor) get a phone notification, and every open screen updates right away.
  const tellStaff = (ride, title, body) => {
    const ids = [ride.driver_id, ride.advisor_id].filter(Boolean);
    if (ids.length) quietly(push.notifyUsers([...new Set(ids)], { title, body, tag: `ride-${ride.id}`, url: '/driver' }));
    live.soon('rides', 300);
  };
  // Flight pickups: the rider says where they are. Any pick up can use it once flights are on
  // (a hotel guest at the bus stop, a crew at door 3), but it's shown first for rides with a flight.
  const canSayWhere = (ride) => featureOn('flights') && ride.type === 'pickup' && ['requested', 'assigned', 'en_route'].includes(ride.status);
  const RIDER_STATUS = { landed: ['🛬 Landed', '🛬 Aterrizó'], bags: ['🧳 At baggage claim', '🧳 En el reclamo de equipaje'], curb: ['🚏 At the curb', '🚏 En la acera'] };
  app.post('/api/public/track/:token/where', atomic((req, res) => {
    const ride = trackedRide(req, res); if (!ride) return;
    const es = ride.lang === 'es'; const b = req.body || {};
    if (!canSayWhere(ride)) return bad(res, es ? 'Esto ya no se puede cambiar.' : 'This can’t be changed now.', 409);
    if (!Object.hasOwn(RIDER_STATUS, b.status)) return bad(res, es ? 'Elija dónde está.' : 'Pick where you are.');
    const key = `where|${ride.id}`;
    if (limits.count(key, 3600000) >= 12) return bad(res, es ? 'Ya recibimos sus avisos. Llámenos si algo cambia.' : 'We have your updates. Please call us if anything else changes.', 429);
    limits.hit(key, 3600000);
    const door = b.status === 'curb' ? (str(b.door, 30) || null) : null;
    q('UPDATE rides SET rider_status = ?, rider_door = ?, rider_status_at = ?, updated_at = ? WHERE id = ?').run(b.status, door, now(), now(), ride.id);
    const label = RIDER_STATUS[b.status][0];
    tellStaff(ride, `${label}: ${ride.customer_name.split(' ')[0]}${door ? ` · ${door}` : ''}`, `${ride.flight ? `${ride.flight} · ` : ''}${rideLine(ride)}`);
    ridesChanged();
    res.json({ ok: true, rider_status: { status: b.status, door: door || '', at: now() }, message: es ? '¡Gracias! Le avisamos a su conductor.' : 'Thanks! We told your driver.' });
  }));
  // The ride back booked with this one (or the one this ride is the way back from).
  function returnInfo(ride) {
    const other = q("SELECT type, scheduled_at, track_token, status FROM rides WHERE ((return_of = ? AND status <> 'cancelled') OR id = ?) AND id <> ? LIMIT 1").get(ride.id, ride.return_of || -1, ride.id);
    return other ? { type: other.type, scheduled_at: other.scheduled_at, track_token: other.track_token, status: other.status, is_first: ride.return_of != null } : null;
  }
  // "I'm coming out" / "I need 5 more minutes", after the driver says they're here.
  app.post('/api/public/track/:token/reply', atomic((req, res) => {
    const ride = trackedRide(req, res); if (!ride) return;
    const answer = String((req.body && req.body.answer) || '');
    if (!['coming', 'need5'].includes(answer)) return bad(res, 'Pick an answer.');
    if (!ride.arrived_at || !['assigned', 'en_route'].includes(ride.status)) return bad(res, 'Your driver isn’t there yet. We’ll let you know when they are.', 409);
    const key = `reply|${ride.id}`;
    if (limits.count(key, 3600000) >= 4) return bad(res, 'Your driver already knows. Please call us if anything changes.', 429);
    limits.hit(key, 3600000);
    q('UPDATE rides SET customer_reply = ?, customer_reply_at = ?, updated_at = ? WHERE id = ?').run(answer, now(), now(), ride.id);
    const first = ride.customer_name.split(' ')[0];
    tellStaff(ride, answer === 'coming' ? `👋 ${first} is coming out` : `⏳ ${first} needs 5 more minutes`, rideLine(ride));
    const es = ride.lang === 'es';
    res.json({ ok: true, message: answer === 'coming' ? (es ? '¡Gracias! Su conductor sabe que ya sale.' : 'Thanks! Your driver knows you’re on your way out.') : (es ? '¡Gracias! Le dijimos a su conductor que necesita 5 minutos más.' : 'Thanks! We told your driver you need 5 more minutes.') });
  }));
  // English or Español on the tracking page: texts after this follow it too.
  app.post('/api/public/track/:token/lang', (req, res) => {
    const ride = trackedRide(req, res); if (!ride) return;
    const lang = req.body && req.body.lang === 'es' ? 'es' : null;
    q('UPDATE rides SET lang = ? WHERE id = ?').run(lang, ride.id);
    res.json({ ok: true, lang: lang || 'en' });
  });
  // The driver's photo for the customer, only while the ride is open.
  app.get('/api/public/track/:token/photo', (req, res) => {
    const ride = trackedRide(req, res); if (!ride) return;
    const d = ride.driver_id && ['assigned', 'en_route', 'onboard'].includes(ride.status) ? q('SELECT photo FROM users WHERE id = ?').get(ride.driver_id) : null;
    sendPhoto(res, d && d.photo);
  });

  const LATE = { 5: 'about 5 minutes', 10: 'about 10 minutes', 15: 'about 15 minutes', 20: '20 minutes or more' };
  app.post('/api/public/track/:token/late', atomic((req, res) => {
    const ride = trackedRide(req, res); if (!ride) return;
    if (getSettings().customer_actions === '0') return bad(res, 'Please call us.', 403);
    if (!['requested', 'assigned', 'en_route'].includes(ride.status)) return bad(res, 'This ride can’t be changed now.', 409);
    const mins = Number(req.body && req.body.minutes);
    if (!LATE[mins]) return bad(res, 'Pick how late you’ll be.');
    const key = `late|${ride.id}`;
    if (limits.count(key, 3600000) >= 3) return bad(res, 'We already have your update. Please call us if anything else changes.', 429);
    limits.hit(key, 3600000);
    const line = `[${fmtWhen(now())}] Customer: running ${LATE[mins]} late.`;
    q('UPDATE rides SET notes = ?, updated_at = ? WHERE id = ?').run(ride.notes ? `${ride.notes}\n${line}` : line, now(), ride.id);
    tellStaff(ride, `⏰ ${ride.customer_name.split(' ')[0]} is running late`, `Running ${LATE[mins]} late · ${rideLine(ride)}`);
    res.json({ ok: true, message: ride.lang === 'es' ? '¡Gracias! Le avisamos a su conductor.' : 'Thanks! We told your driver.' });
  }));
  // "Move my ride": the customer picks a new time inside the shuttle hours (the same hours the lobby
  // kiosk offers), before the driver has set off. If the driver had it and the time moves more than
  // half an hour, it goes back in line so it can be offered again. The desk and driver are told.
  function canMove(ride) {
    return featureOn('move') && getSettings().customer_actions !== '0' && ['requested', 'assigned'].includes(ride.status) && !ride.arrived_at;
  }
  app.get('/api/public/track/:token/move', (req, res) => {
    const ride = trackedRide(req, res); if (!ride) return;
    if (!canMove(ride)) return bad(res, 'This ride can’t be moved now. Please call us.', 409);
    res.json({ days: pickSlots(kioskConfig(), Date.now(), 4), current: ride.scheduled_at });
  });
  app.post('/api/public/track/:token/move', atomic((req, res) => {
    const ride = trackedRide(req, res); if (!ride) return;
    const es = ride.lang === 'es';
    if (!canMove(ride)) return bad(res, es ? 'Este viaje ya no se puede cambiar. Llámenos, por favor.' : 'This ride can’t be moved now. Please call us.', 409);
    const at = new Date(String((req.body && req.body.scheduled_at) || ''));
    const ok = !Number.isNaN(at.getTime()) && pickSlots(kioskConfig(), Date.now(), 4).some((d) => d.slots.includes(at.toISOString()));
    if (!ok) return bad(res, es ? 'Elija una de las horas de la lista.' : 'Pick one of the times on the list.');
    if (at.toISOString() === new Date(ride.scheduled_at).toISOString()) return bad(res, es ? 'Esa ya es la hora de su viaje.' : 'That’s already your ride’s time.');
    const key = `move|${ride.id}`;
    if (limits.count(key, 86400000) >= 3) return bad(res, es ? 'Ya cambió este viaje varias veces. Llámenos, por favor.' : 'You’ve moved this ride a few times already. Please call us.', 429);
    limits.hit(key, 86400000);
    const { r, error } = cleanRide({ scheduled_at: at.toISOString() }, ride, { forCustomer: true });
    if (error) return bad(res, error);
    const from = fmtWhen(ride.scheduled_at);
    const bigMove = Math.abs(new Date(r.scheduled_at) - new Date(ride.scheduled_at)) > 30 * 60000;
    const release = ride.driver_id && bigMove;
    const line = `[${fmtWhen(now())}] Customer moved the ride from ${from} to ${fmtWhen(r.scheduled_at)}.`;
    q(`UPDATE rides SET scheduled_at = ?, notes = ?, updated_at = ?${release ? ", driver_id = NULL, vehicle_id = NULL, status = 'requested'" : ''} WHERE id = ?`)
      .run(r.scheduled_at, ride.notes ? `${ride.notes}\n${line}` : line, now(), ride.id);
    if (release) q("UPDATE ride_offers SET status = 'expired', responded_at = ? WHERE ride_id = ? AND status = 'pending'").run(now(), ride.id);
    tellStaff(ride, `🕒 ${ride.customer_name.split(' ')[0]} moved their ride`, `Now ${fmtWhen(r.scheduled_at)} (was ${from})${release ? ' · back in line for a driver' : ''} · ${ride.address}`);
    ridesChanged(); scheduleOfferSweep();
    const when = es ? fmtWhenEs(r.scheduled_at) : fmtWhen(r.scheduled_at);
    res.json({ ok: true, scheduled_at: r.scheduled_at, message: es ? `Listo. Su viaje ahora es el ${when}.` : `Done. Your ride is now ${when}.` });
  }));
  const CUSTOMER_CANCEL = ['My plans changed', 'I found another ride', 'I don’t need the shuttle anymore', 'Other'];
  app.post('/api/public/track/:token/cancel', atomic((req, res) => {
    const ride = trackedRide(req, res); if (!ride) return;
    if (getSettings().customer_actions === '0') return bad(res, 'Please call us to cancel.', 403);
    const reason = String((req.body && req.body.reason) || '');
    if (!CUSTOMER_CANCEL.includes(reason)) return bad(res, 'Pick a reason.');
    const details = str(req.body.details, 200);
    if (reason === 'Other' && (!details || details.length < 3)) return bad(res, 'Please tell us a little more.');
    const text = `Customer cancelled: ${reason === 'Other' ? details : reason}${reason !== 'Other' && details ? ` (${details})` : ''}`;
    const done = q(`UPDATE rides SET status = 'cancelled', cancel_reason = ?, cancelled_by = NULL, cancelled_at = ?, updated_at = ?
                    WHERE id = ? AND status IN ('requested','assigned','en_route')`).run(text, now(), now(), ride.id).changes;
    if (!done) return bad(res, 'This ride can’t be cancelled now. Please call us.', 409);
    q("UPDATE ride_offers SET status = 'expired', responded_at = ? WHERE ride_id = ? AND status = 'pending'").run(now(), ride.id);
    tellStaff(ride, `❌ ${ride.customer_name.split(' ')[0]} cancelled their ride`, `${text} · ${rideLine(ride)}`);
    res.json({ ok: true, message: ride.lang === 'es' ? 'Su viaje fue cancelado. Gracias por avisarnos.' : 'Your ride is cancelled. Thanks for letting us know.' });
  }));
  // "Add to calendar": a one-event calendar file for the ride.
  // (The tracking page's Add to calendar button; texts and emails use the shorter /t/<code>/calendar.ics.)
  app.get('/api/public/track/:token/calendar', (req, res) => rideCalendar(req, res));

  // ---------- settings ----------
  app.patch('/api/settings', requireRole('admin'), (req, res) => {
    // Every value is checked first and only then saved, all together: one bad field saves nothing
    // (before, the fields ahead of it were saved while the page showed an error).
    const pending = [];
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) return bad(res, 'Nothing to save.');
    for (const k of Object.keys(DEFAULT_SETTINGS)) {
      if (req.body[k] === undefined) continue;
      let v = String(req.body[k]).slice(0, 300);
      if (k === 'dealer_lat' || k === 'dealer_lng') {
        const n = Number(v); const lim = k === 'dealer_lat' ? 90 : 180;
        if (String(v).trim() === '' || !Number.isFinite(n) || Math.abs(n) > lim) return bad(res, 'That location isn’t a real place on the map. Search your address again, or tap the map.');
        v = String(n);
      }
      if (k === 'dealer_name' || k === 'brand_name') v = v.replace(/\s+/g, ' ').trim().slice(0, 80);
      if (k === 'dealer_name' && !v) return bad(res, 'Give your business a name.');
      if (YES_NO_SETTINGS.includes(k)) v = req.body[k] && req.body[k] !== '0' ? '1' : '0';
      if (k === 'look' && v === 'corwin') v = 'branded'; // its old name
      if (k === 'break_remind_hours') { v = v.trim(); if (v && !['2', '3', '4', '5', '6'].includes(v)) return bad(res, 'Pick 2 to 6 hours, or Off.'); }
      if (k === 'team_goal') { v = v.trim(); if (v && !(/^\d{1,6}$/.test(v) && Number(v) >= 1 && Number(v) <= 100000)) return bad(res, 'The team goal is a number of rides, like 300, or leave it empty.'); if (v) v = String(Number(v)); }
      if (k === 'fun_extras') v = [...new Set(v.split(',').map((x) => x.trim()).filter((x) => ['seasons', 'holidays', 'weather', 'surprises'].includes(x)))].join(',');
      if (k === 'look' && !['classic', 'branded'].includes(v)) return bad(res, 'Pick Classic or Branded.');
      if (k === 'business_type' && !['dealership', 'shuttle'].includes(v)) return bad(res, 'Pick a dealership or a shuttle service.');
      if (k === 'place_word') { v = v.trim().toLowerCase(); if (v && !/^[a-z][a-z '&-]{1,29}$/.test(v)) return bad(res, 'Use a short word for your base, like hotel, office or terminal.'); }
      if (k === 'request_path') {
        v = v.trim().toLowerCase().replace(/^\/+|\/+$/g, '');
        const taken = v !== getSettings().request_path && (RESERVED_PATHS.has(v) || fs.existsSync(path.join(__dirname, '..', 'public', v)) || fs.existsSync(path.join(__dirname, '..', 'public', `${v}.html`)));
        if (v && (!/^[a-z0-9][a-z0-9-]{1,29}$/.test(v) || taken)) return bad(res, 'Use 2–30 letters, numbers or dashes for the short link, and not a word the site already uses (like admin or driver).');
      }
      if (k === 'discord_invite' && v && !/^https:\/\/(discord\.gg|(www\.)?discord\.com\/invite)\/[\w-]+$/.test(v.trim())) return bad(res, 'Use a Discord invite link like https://discord.gg/abc123.');
      if ((k === 'brand_color' || k === 'brand_dark') && !/^#[0-9a-f]{6}$/i.test(v)) return bad(res, 'Colors must look like #475569.');
      if (k === 'gps_low_battery_pct' && !(Number.isInteger(Number(v)) && Number(v) >= 5 && Number(v) <= 50)) return bad(res, 'Pick a battery level from 5% to 50%.');
      if (k === 'gps_low_battery_mode' && !['slow', 'pause', 'normal'].includes(v)) return bad(res, 'Pick what happens on a low battery.');
      if (k === 'timezone') { try { new Intl.DateTimeFormat('en-US', { timeZone: v }); } catch { return bad(res, 'Unknown time zone.'); } }
      if (k === 'auto_end_shift' || k === 'auto_sign_out' || k === 'clear_customer_info' || k === 'backup_time') {
        v = v.trim();
        if (v && !/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) return bad(res, 'Pick a time, like 8:00 PM, or leave it empty to turn it off.');
      }
      if (k === 'map_provider' && !['osm', ...Object.keys(MAP_KEYS)].includes(v)) return bad(res, 'Pick one of the map services.');
      const mapKey = Object.values(MAP_KEYS).find((m) => m.setting === k);
      if (mapKey) {
        v = v.trim();
        if (k === 'mapbox_token' && /^sk\./.test(v)) return bad(res, 'That is a secret Mapbox token (it starts with sk.). Use a public token instead: it starts with pk.');
        if (v && !mapKey.re.test(v)) return bad(res, mapKey.bad);
      }
      if (k === 'keep_customer_days') {
        const n = Number(v);
        if (v === '' || !Number.isInteger(n) || n < 0 || n > 365) return bad(res, 'Keep customer info for 0 to 365 days.');
        v = String(n);
      }
      if (k === 'features_off' || k === 'features_on') {
        const { FEATURE_KEYS } = require('./businesses');
        const list = Array.isArray(req.body[k]) ? req.body[k] : String(req.body[k]).split(',');
        v = [...new Set(list.map((x) => String(x).trim()).filter((x) => FEATURE_KEYS.includes(x)))].join(',');
      }
      if (['busy_at_min', 'very_busy_at_min', 'busy_full_min'].includes(k)) {
        const n = Number(v);
        if (!Number.isInteger(n) || n < 5 || n > 240) return bad(res, 'Busy meter times must be 5 to 240 minutes.');
        v = String(n);
      }
      if (k === 'speed_flag_mph') {
        const n = Number(v);
        if (!Number.isInteger(n) || n < 40 || n > 100) return bad(res, 'The speed for safe-driving flags must be 40 to 100 mph.');
        v = String(n);
      }
      if (k === 'arrive_wait_min') {
        const n = Number(v);
        if (!Number.isInteger(n) || n < 1 || n > 30) return bad(res, 'The waiting time at a pick up must be 1 to 30 minutes.');
        v = String(n);
      }
      if (k === 'dropoff_wait_min') {
        const n = Number(v);
        if (v === '' || !Number.isInteger(n) || n < 0 || n > 240) return bad(res, 'The drop-off waiting time must be 0 to 240 minutes.');
        v = String(n);
      }
      if (k === 'service_radius_mi') {
        const n = Number(v);
        if (v === '' || Number.isNaN(n) || n < 0 || n > 500) return bad(res, 'The service distance must be a number of miles (0 means no limit).');
        v = String(Math.round(n * 10) / 10);
      }
      pending.push([k, v]);
    }
    // The busy meter's three times go up in order: busy, then very busy, then full.
    const after = { ...getSettings(), ...Object.fromEntries(pending) };
    if (pending.some(([k]) => k.includes('busy')) && !(Number(after.busy_at_min) <= Number(after.very_busy_at_min) && Number(after.very_busy_at_min) <= Number(after.busy_full_min))) {
      return bad(res, 'Busy meter times go up in order: busy, then very busy, then full.');
    }
    const before = getSettings();
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const [k, v] of pending) q('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    for (const [k, v] of pending) {
      const changed = before[k] !== v;
      if (k === 'auto_sign_out' && changed) resetSignOutSchedule(v);
      if (k === 'clear_customer_info' && changed) customerWipe.reset(v);
      if (k === 'backup_time' && changed) nightlyBackup.reset(v);
    }
    res.json({ settings: shareableSettings() });
  });

  // ---------- phone notifications (sign up / test) ----------
  app.get('/api/push', requireRole('driver'), (req, res) => {
    res.json({ key: push.publicKey, devices: push.countFor(req.user.id) });
  });
  app.post('/api/push/subscribe', requireRole('driver'), (req, res) => {
    try { push.subscribe(req.user.id, req.body.subscription, req.get('user-agent')); }
    catch (e) { return bad(res, e.message); }
    res.json({ ok: true, devices: push.countFor(req.user.id) });
  });
  app.post('/api/push/unsubscribe', requireRole('driver'), (req, res) => {
    push.unsubscribe(req.body.endpoint);
    res.json({ ok: true, devices: push.countFor(req.user.id) });
  });
  app.post('/api/push/test', requireRole('driver'), async (req, res) => {
    const r = await push.notifyUsers([req.user.id], { title: '🔔 Test notification', body: 'Notifications are working on this phone.', tag: 'test' });
    if (!r.sent) return bad(res, r.failed ? 'The phone\'s notification service refused it. Try turning notifications off and on again.' : 'Notifications aren\'t turned on for any of your phones yet.');
    res.json({ ok: true, sent: r.sent });
  });

  // ---------- automatic end of shift ----------
  // Once a day at the set time (dealership time zone), every driver still on duty is
  // taken off shift: no more new-ride notifications, and their vehicle is freed.
  // Rides they're in the middle of stay assigned so they can still finish them.
  function autoEndShifts(at = new Date()) {
    const s = getSettings();
    const cutoff = (s.auto_end_shift || '').trim();
    if (!/^\d{2}:\d{2}$/.test(cutoff)) return 0;
    const nowHM = new Intl.DateTimeFormat('en-GB', { timeZone: tz(), hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
    const today = localDate(at.toISOString());
    if (nowHM < cutoff || s.auto_end_last === today) return 0;
    q("INSERT INTO settings (key, value) VALUES ('auto_end_last', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(today);
    const drivers = q("SELECT id FROM users WHERE on_duty = 1").all().map((u) => u.id);
    if (!drivers.length) return 0;
    q("UPDATE users SET on_duty = 0, vehicle_id = NULL, route_json = NULL WHERE on_duty = 1").run();
    closeShifts('1 = 1', [], 'auto');
    const [h, m] = cutoff.split(':').map(Number);
    const label = new Date(2000, 0, 1, h, m).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    quietly(push.notifyUsers(drivers, { title: '🌙 Shift ended', body: `Your shift was ended automatically at ${label}. Start a new shift in the app if you're still driving.`, tag: 'shift-ended' }));
    console.log(new Date().toLocaleString(), `[shifts] Ended ${drivers.length} driver shift(s) automatically at ${label}.`);
    ridesChanged();
    live.soon('drivers', 300);
    return drivers.length;
  }
  app.locals.autoEndShifts = autoEndShifts;

  // ---------- automatic sign-out ----------
  // Once a day at the set time (default midnight, dealership time zone) everyone is signed
  // out on every device, and any driver still on shift is taken off. The first time the
  // server sees the setting after its time has already passed today, it waits for the next
  // day, so installing this never signs everyone out on the spot.
  const markSignOutPending = () => q("INSERT INTO settings (key, value) VALUES ('auto_signout_last', 'pending') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
  // Called when an admin saves a new sign-out time: a time later today still runs tonight.
  function resetSignOutSchedule(cutoff, at = new Date()) {
    q("DELETE FROM settings WHERE key = 'auto_signout_last'").run();
    if (cutoff) autoSignOut(at); // records 'pending' or today, without signing anyone out
  }
  app.locals.resetSignOutSchedule = resetSignOutSchedule;
  function autoSignOut(at = new Date()) {
    const s = getSettings();
    const cutoff = (s.auto_sign_out || '').trim();
    if (!/^\d{2}:\d{2}$/.test(cutoff)) return 0;
    const nowHM = new Intl.DateTimeFormat('en-GB', { timeZone: tz(), hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
    const today = localDate(at.toISOString());
    const setLast = () => q("INSERT INTO settings (key, value) VALUES ('auto_signout_last', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(today);
    // First time this setting is seen: if its time already passed today, start tomorrow;
    // otherwise mark it 'pending' so it still runs later today.
    if (!s.auto_signout_last) { if (nowHM >= cutoff) setLast(); else markSignOutPending(); return 0; }
    if (nowHM < cutoff || s.auto_signout_last === today) return 0;
    setLast();
    const signedOut = q('DELETE FROM sessions').run().changes;
    live.soon('drivers', 300);
    q("UPDATE users SET on_duty = 0, vehicle_id = NULL, route_json = NULL WHERE on_duty = 1").run();
    closeShifts('1 = 1', [], 'sign-out');
    console.log(new Date().toLocaleString(), `[sign-out] Signed everyone out automatically (${signedOut} session(s)).`);
    return signedOut;
  }
  app.locals.autoSignOut = autoSignOut;

  // ---------- nightly customer-info wipe ----------
  // Once a day at the set time (default midnight, dealership time zone), finished rides
  // (completed or cancelled) more than "keep customer info" days old (30 by default; 0 = all
  // of them, the same night) lose the customer's name, phone, email, address, map spot and
  // notes, and their tracking links stop working. Texts older than that are deleted too.
  // Ride counts, times, drivers, vehicles and cancel reasons stay, so reports still work.
  // Rides that are still open keep their details until they're done.
  const CLEARED_NAME = 'Customer (info cleared)';
  const keepDays = () => { const n = Number(getSettings().keep_customer_days); return Number.isInteger(n) && n > 0 ? n : 0; };
  function clearCustomerInfo(at = new Date()) {
    ridesChanged();
    const days = keepDays();
    const before = days ? new Date(at.getTime() - days * 86400000).toISOString() : null;
    const ids = q(`SELECT id FROM rides WHERE status IN ('completed','cancelled') AND cleared_at IS NULL
                     AND (? IS NULL OR COALESCE(completed_at, cancelled_at, updated_at) <= ?)`).all(before, before).map((r) => r.id);
    const wipe = q(`UPDATE rides SET customer_name = ?, customer_phone = NULL, customer_email = NULL,
                      address = '(cleared)', lat = NULL, lng = NULL, notes = NULL, ro_number = NULL,
                      customer_vehicle = NULL, flight = NULL, rider_door = NULL, track_token = ?, cleared_at = ? WHERE id = ?`);
    const stamp = now();
    const dropPhotos = q('DELETE FROM ride_photos WHERE ride_id = ?');
    for (const id of ids) { wipe.run(CLEARED_NAME, randomToken(18), stamp, id); dropPhotos.run(id); }
    const texts = (before ? q("DELETE FROM sms_log WHERE datetime(created_at) <= datetime(?)").run(before) : q('DELETE FROM sms_log').run()).changes;
    geoCache.clear(); // searched addresses
    // Hand-made and before-restore backups still hold the day's customer details: remove them.
    if (opts.backups) { try { opts.backups.prune({ temporary: true }); } catch (e) { console.error('Removing temporary backups failed:', e.message); } }
    if (ids.length || texts) console.log(new Date().toLocaleString(), `[privacy] Cleared customer info from ${ids.length} finished ride(s) and ${texts} text log entr${texts === 1 ? 'y' : 'ies'}.`);
    return ids.length;
  }
  // Same daily timing rules as the sign-out above.
  const customerWipe = (() => {
    const LAST = 'clear_customer_last';
    const setLast = (v) => q("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(LAST, v);
    function tick(at = new Date()) {
      const s = getSettings();
      const cutoff = (s.clear_customer_info || '').trim();
      if (!/^\d{2}:\d{2}$/.test(cutoff)) return 0;
      const nowHM = new Intl.DateTimeFormat('en-GB', { timeZone: tz(), hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
      const today = localDate(at.toISOString());
      if (!s[LAST]) { setLast(nowHM >= cutoff ? today : 'pending'); return 0; }
      if (nowHM < cutoff || s[LAST] === today) return 0;
      setLast(today);
      return clearCustomerInfo(at);
    }
    function reset(cutoff, at = new Date()) {
      q('DELETE FROM settings WHERE key = ?').run(LAST);
      if (cutoff) tick(at);
    }
    return { tick, reset };
  })();
  app.locals.clearCustomerInfo = customerWipe.tick;

  // ---------- nightly backup ----------
  // Same daily timing rules: installing it never runs on the spot; a time later today still runs tonight.
  const nightlyBackup = (() => {
    const LAST = 'backup_last';
    const setLast = (v) => q("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(LAST, v);
    function tick(at = new Date()) {
      if (!opts.backups) return null;
      const s = getSettings();
      const cutoff = (s.backup_time || '').trim();
      if (!/^\d{2}:\d{2}$/.test(cutoff)) return null;
      const nowHM = new Intl.DateTimeFormat('en-GB', { timeZone: tz(), hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
      const today = localDate(at.toISOString());
      if (!s[LAST]) { setLast(nowHM >= cutoff ? today : 'pending'); return null; }
      if (nowHM < cutoff || s[LAST] === today) return null;
      setLast(today);
      const made = opts.backups.make('daily', at);
      opts.backups.prune();
      return made;
    }
    function reset(cutoff, at = new Date()) {
      q('DELETE FROM settings WHERE key = ?').run(LAST);
      if (cutoff) tick(at);
    }
    return { tick, reset };
  })();
  app.locals.nightlyBackup = nightlyBackup.tick;
  // Once a month, right after a nightly backup: restore it into a spare copy and make sure it opens
  // (Server → Backups shows the result; managers get a push if it fails).
  const CHECK_EVERY_DAYS = 30;
  const lastCheck = () => { try { return JSON.parse(getSettings().backup_check || 'null'); } catch { return null; } };
  function runBackupCheck(name) {
    if (!opts.backups || !opts.backups.check) return null;
    const r = opts.backups.check(name);
    setSetting('backup_check', JSON.stringify(r));
    if (!r.ok) {
      const admins = q("SELECT id FROM users WHERE role = 'admin' AND active = 1").all().map((a) => a.id);
      quietly(push.notifyUsers(admins, { title: '⚠️ A backup did not pass its check', body: r.error || 'It would not open.', tag: 'backup-check', url: '/admin#server' }));
    }
    return r;
  }
  function monthlyBackupCheck(at = new Date()) {
    const last = lastCheck();
    if (last && last.ok && at.getTime() - new Date(last.checked_at).getTime() < (CHECK_EVERY_DAYS - 1) * 86400000) return null;
    if (last && !last.ok && at.getTime() - new Date(last.checked_at).getTime() < 20 * 3600000) return null; // a failure tries again the next night
    return runBackupCheck();
  }
  app.locals.monthlyBackupCheck = monthlyBackupCheck;
  // Backups used to run at 12:30 AM: move them to midnight (once), so the day is backed up right away.
  if (q("SELECT value FROM settings WHERE key = 'backup_time'").get()?.value === '00:30' && !q("SELECT 1 FROM settings WHERE key = 'backup_midnight_v1'").get()) {
    q("UPDATE settings SET value = '00:00' WHERE key = 'backup_time'").run();
  }
  q("INSERT OR IGNORE INTO settings (key, value) VALUES ('backup_midnight_v1', '1')").run();

  // ---------- server numbers per hour ----------
  // Every copy of the site adds what it saw to server_hours once a minute (kept 90 days).
  function saveServerHours() {
    // The PC's own shuttle saves them for every business (they share one count; see server.js).
    const hours = stats.drain && !opts.business ? stats.drain() : new Map();
    if (!hours.size) return;
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const [hour, h] of hours) {
        const row = q('SELECT * FROM server_hours WHERE hour = ?').get(hour);
        const buckets = row ? JSON.parse(row.buckets) : []; const routes = row ? JSON.parse(row.routes) : {};
        h.buckets.forEach((n, i) => { buckets[i] = (buckets[i] || 0) + n; });
        for (const [k, r] of Object.entries(h.routes)) {
          const o = routes[k] || (Object.keys(routes).length < 120 ? (routes[k] = [0, 0, 0, 0]) : (routes.other = routes.other || [0, 0, 0, 0]));
          o[0] += r[0]; o[1] += r[1]; o[2] = Math.max(o[2], r[2]); o[3] += r[3];
        }
        q(`INSERT INTO server_hours (hour, requests, s4xx, s5xx, ms_total, buckets, routes) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(hour) DO UPDATE SET requests = requests + excluded.requests, s4xx = s4xx + excluded.s4xx, s5xx = s5xx + excluded.s5xx,
           ms_total = ms_total + excluded.ms_total, buckets = excluded.buckets, routes = excluded.routes`)
          .run(hour, h.requests, h.s4xx, h.s5xx, h.ms, JSON.stringify(buckets), JSON.stringify(routes));
      }
      q('DELETE FROM server_hours WHERE hour < ?').run(new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 13));
      db.exec('COMMIT');
    } catch (e) { try { db.exec('ROLLBACK'); } catch { /* already done */ } throw e; }
  }
  app.locals.saveServerHours = saveServerHours;
  if (!opts.noTimers) setInterval(() => { try { saveServerHours(); } catch (e) { console.error('Saving server numbers failed:', e.message); } }, 60000).unref();

  // ---------- the daily report ----------
  // One report per day, built just after midnight for the day before (before customer info is
  // cleared and the backup runs, so it's in that night's backup): the shuttle's day, and how the
  // server did (requests, errors, response times, page speed on real devices, drivers' GPS).
  // No customer names, phone numbers or addresses go in it.
  function buildDailyReport(day) {
    const r1 = (n) => Math.round(n * 10) / 10;
    const avg = (xs) => (xs.length ? r1(xs.reduce((s, x) => s + x, 0) / xs.length) : null);
    const mins = (a, b) => (new Date(b) - new Date(a)) / 60000;
    const lo = new Date(new Date(day + 'T00:00:00Z').getTime() - 86400000).toISOString();
    const hi = new Date(new Date(day + 'T00:00:00Z').getTime() + 2 * 86400000).toISOString();
    const inDay = (iso) => iso && localDate(iso) === day;
    // The shuttle.
    const rides = q(`${RIDE_SELECT} WHERE r.scheduled_at >= ? AND r.scheduled_at < ?`).all(lo, hi).filter((r) => inDay(r.scheduled_at));
    const done = rides.filter((r) => r.status === 'completed');
    const created = (r) => r.created_at.replace(' ', 'T') + (r.created_at.includes('T') ? '' : 'Z');
    const shiftsToday = q('SELECT s.*, u.name FROM shifts s JOIN users u ON u.id = s.driver_id WHERE s.started_at >= ? AND s.started_at < ?').all(lo, hi).filter((s) => inDay(s.started_at));
    const byDriver = new Map();
    for (const r of done) { if (!r.driver_name) continue; const o = byDriver.get(r.driver_name) || { name: r.driver_name, rides: 0, pickups: 0, dropoffs: 0, people: 0 }; o.rides++; o[r.type === 'pickup' ? 'pickups' : 'dropoffs']++; o.people += r.passengers || 1; byDriver.set(r.driver_name, o); }
    for (const s of shiftsToday) { const o = byDriver.get(s.name) || { name: s.name, rides: 0, pickups: 0, dropoffs: 0, people: 0 }; o.shift_min = Math.round((o.shift_min || 0) + Math.max(0, mins(s.started_at, s.ended_at || now()))); o.miles = r1((o.miles || 0) + s.miles); o.gps_gaps = (o.gps_gaps || 0) + s.gps_gaps; o.longest_gap_min = Math.max(o.longest_gap_min || 0, Math.round(s.longest_gap_s / 60)); byDriver.set(s.name, o); }
    const shuttle = {
      rides: rides.length, completed: done.length, cancelled: rides.filter((r) => r.status === 'cancelled').length,
      no_shows: rides.filter((r) => r.status === 'cancelled' && /no-show/i.test(r.cancel_reason || '')).length,
      still_open: rides.filter((r) => OPEN_STATUSES.includes(r.status)).length,
      pickups: rides.filter((r) => r.type === 'pickup').length, dropoffs: rides.filter((r) => r.type === 'dropoff').length,
      people: done.reduce((n, r) => n + (r.passengers || 1), 0), urgent: rides.filter((r) => r.priority === 'urgent').length,
      online_requests: rides.filter((r) => r.source === 'customer').length,
      // How fast rides moved: booking to "on my way", driving to the customer, waiting there, the ride itself, and lateness.
      avg_notice_min: avg(rides.map((r) => Math.max(0, mins(created(r), r.scheduled_at)))),
      avg_to_pickup_min: avg(done.filter((r) => r.type === 'pickup' && r.en_route_at && (r.arrived_at || r.onboard_at)).map((r) => Math.max(0, mins(r.en_route_at, r.arrived_at || r.onboard_at)))),
      avg_at_pickup_min: avg(done.filter((r) => r.arrived_at && r.onboard_at).map((r) => Math.max(0, mins(r.arrived_at, r.onboard_at)))),
      avg_ride_min: avg(done.filter((r) => r.onboard_at && r.completed_at).map((r) => mins(r.onboard_at, r.completed_at))),
      avg_late_min: avg(done.filter((r) => r.onboard_at).map((r) => Math.max(0, mins(r.scheduled_at, r.onboard_at)))),
      on_time_pct: (() => { const t = done.filter((r) => r.onboard_at); return t.length ? Math.round((t.filter((r) => mins(r.scheduled_at, r.onboard_at) <= 10).length / t.length) * 100) : null; })(),
      shifts: shiftsToday.length, shift_min: Math.round(shiftsToday.reduce((n, s) => n + Math.max(0, mins(s.started_at, s.ended_at || now())), 0)),
      gps_miles: r1(shiftsToday.reduce((n, s) => n + s.miles, 0)), gps_gaps: shiftsToday.reduce((n, s) => n + s.gps_gaps, 0),
      drivers: [...byDriver.values()].sort((a, b) => b.rides - a.rides),
    };
    // Texts and calls (before the nightly clear removes the log).
    const log = q('SELECT event, status FROM sms_log').all();
    const msgs = { sent: log.filter((l) => l.status === 'sent').length, failed: log.filter((l) => l.status === 'failed').length };
    // The server: every UTC hour that falls on this local day.
    const hours = q('SELECT * FROM server_hours WHERE hour >= ? AND hour < ?').all(lo.slice(0, 13), hi.slice(0, 13)).filter((h) => localDate(`${h.hour}:00:00Z`) === day);
    const buckets = BUCKETS.map(() => 0).concat(0); const routes = {};
    let requests = 0; let s4xx = 0; let s5xx = 0; let ms = 0; let busiest = null;
    for (const h of hours) {
      requests += h.requests; s4xx += h.s4xx; s5xx += h.s5xx; ms += h.ms_total;
      JSON.parse(h.buckets).forEach((n, i) => { buckets[i] += n || 0; });
      for (const [k, r] of Object.entries(JSON.parse(h.routes))) { const o = routes[k] || (routes[k] = [0, 0, 0, 0]); o[0] += r[0]; o[1] += r[1]; o[2] = Math.max(o[2], r[2]); o[3] += r[3]; }
      if (!busiest || h.requests > busiest.requests) busiest = h;
    }
    const routeList = Object.entries(routes).map(([name, [n, t, max, err]]) => ({ name, requests: n, avg_ms: Math.round(t / n), slowest_ms: Math.round(max), errors: err }));
    const hourLabel = (h) => new Date(`${h.hour}:00:00Z`).toLocaleTimeString('en-US', { timeZone: tz(), hour: 'numeric' });
    // The log: errors and warnings that day, most common first.
    const logDay = { errors: 0, warnings: 0, top_errors: [] };
    const lf = opts.logsDir && createLogbook({ dir: opts.logsDir }).filePath(day);
    if (lf) {
      const seen = new Map();
      for (const line of fs.readFileSync(lf, 'utf8').split('\n')) {
        const m = /^\S+ \S+\s+(ERROR|WARN)\s+(.*)$/.exec(line); if (!m) continue;
        if (m[1] === 'WARN') { logDay.warnings++; continue; }
        logDay.errors++;
        const key = m[2].replace(/\d+/g, '#').slice(0, 140); seen.set(key, (seen.get(key) || 0) + 1);
      }
      logDay.top_errors = [...seen.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([text, count]) => ({ text, count }));
    }
    // Page speed on real devices.
    const readies = q('SELECT at, page, ready FROM perf WHERE at >= ? AND at < ?').all(lo, hi).filter((p) => inDay(p.at) && p.ready != null).map((p) => p.ready).sort((a, b) => a - b);
    const pct = (xs, p) => (xs.length ? xs[Math.min(xs.length - 1, Math.floor(p * xs.length))] : null);
    const server = {
      requests, errors_5xx: s5xx, refused_4xx: s4xx, avg_ms: requests ? Math.round(ms / requests) : null,
      p50_ms: percentile(buckets, 0.5), p95_ms: percentile(buckets, 0.95), slow_over_1s: buckets[5] + buckets[6], buckets,
      busiest_hour: busiest ? { hour: hourLabel(busiest), requests: busiest.requests } : null,
      slowest: routeList.filter((r) => r.requests >= 3 && r.name !== 'files').sort((a, b) => b.avg_ms - a.avg_ms).slice(0, 8),
      most_errors: routeList.filter((r) => r.errors).sort((a, b) => b.errors - a.errors).slice(0, 8),
      page_loads: readies.length, page_ready_median_ms: pct(readies, 0.5), page_ready_p90_ms: pct(readies, 0.9),
      log: logDay, texts_and_calls: msgs,
    };
    const data = { day, timezone: tz(), version: APP_VERSION, shuttle, server };
    q('INSERT INTO daily_reports (day, built_at, data) VALUES (?, ?, ?) ON CONFLICT(day) DO UPDATE SET built_at = excluded.built_at, data = excluded.data').run(day, now(), JSON.stringify(data));
    q('DELETE FROM daily_reports WHERE day < ?').run(localDate(new Date(Date.now() - 400 * 86400000).toISOString()));
    return data;
  }
  // The report as plain text (for email and download).
  function reportText(d) {
    const s = d.shuttle; const v = d.server; const m = (x) => (x == null ? '—' : `${x} min`); const h = (x) => `${Math.floor(x / 60)}h ${String(x % 60).padStart(2, '0')}m`;
    const lines = [
      `${getSettings().dealer_name || 'Turas Lúbtha'} · daily report for ${new Date(d.day + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}`, '',
      'SHUTTLE',
      `Rides: ${s.rides} (${s.pickups} pick ups, ${s.dropoffs} drop offs) · completed ${s.completed} · cancelled ${s.cancelled} · no-shows ${s.no_shows}${s.still_open ? ` · still open ${s.still_open}` : ''}`,
      `People carried: ${s.people} · urgent: ${s.urgent} · online requests: ${s.online_requests}`,
      `On time: ${s.on_time_pct == null ? '—' : `${s.on_time_pct}%`} · avg late: ${m(s.avg_late_min)} · avg drive to pick up: ${m(s.avg_to_pickup_min)} · avg wait at pick up: ${m(s.avg_at_pickup_min)} · avg ride: ${m(s.avg_ride_min)}`,
      `Shifts: ${s.shifts} (${h(s.shift_min)}) · GPS miles: ${s.gps_miles} · GPS gaps: ${s.gps_gaps}`,
      ...s.drivers.map((x) => `  ${x.name}: ${x.rides} rides (${x.pickups} up / ${x.dropoffs} down), ${x.people} people${x.shift_min != null ? `, ${h(x.shift_min)} on shift` : ''}${x.miles != null ? `, ${x.miles} mi` : ''}${x.gps_gaps ? `, ${x.gps_gaps} GPS gaps (longest ${x.longest_gap_min} min)` : ''}`),
      '', 'SERVER',
      `Requests: ${v.requests.toLocaleString()} · server errors: ${v.errors_5xx} · refused: ${v.refused_4xx} · busiest: ${v.busiest_hour ? `${v.busiest_hour.hour} (${v.busiest_hour.requests})` : '—'}`,
      `Response time: average ${v.avg_ms ?? '—'} ms · most under ${v.p50_ms ?? '—'} ms · 95% under ${v.p95_ms ?? '—'} ms · over 1 s: ${v.slow_over_1s}`,
      `Page loads on devices: ${v.page_loads} · ready in ${v.page_ready_median_ms ?? '—'} ms typically, ${v.page_ready_p90_ms ?? '—'} ms for the slowest 10%`,
      `Log: ${v.log.errors} errors, ${v.log.warnings} warnings · texts & calls: ${v.texts_and_calls.sent} sent, ${v.texts_and_calls.failed} failed`,
      ...(v.slowest.length ? ['Slowest requests:', ...v.slowest.map((r) => `  ${r.name}: ${r.avg_ms} ms average, slowest ${r.slowest_ms} ms (${r.requests}×)`)] : []),
      ...(v.log.top_errors.length ? ['Most common errors:', ...v.log.top_errors.map((e) => `  ${e.count}× ${e.text}`)] : []),
    ];
    return lines.join('\n');
  }
  const dailyReport = (() => {
    const LAST = 'daily_report_last';
    const setLast = (v) => q("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(LAST, v);
    function tick(at = new Date()) {
      const today = localDate(at.toISOString());
      const last = getSettings()[LAST];
      if (!last) { setLast(today); return null; } // first run: start tonight
      if (last === today) return null;
      setLast(today);
      const yesterday = localDate(new Date(new Date(today + 'T12:00:00Z').getTime() - 86400000).toISOString());
      try { saveServerHours(); } catch { /* the hour numbers so far are enough */ }
      const data = buildDailyReport(yesterday);
      const to = String(getSettings().report_email || '').split(/[\s,;]+/).filter((a) => ADDR_RE.test(a));
      if (to.length && mailer.configured) {
        const text = reportText(data);
        for (const addr of to) mailer.send({ to: addr, subject: `Shuttle daily report · ${yesterday}`, text }).catch((e) => console.error(new Date().toLocaleString(), `[report] Emailing the daily report to ${addr} failed: ${e.message}`));
      }
      console.log(new Date().toLocaleString(), `[report] Saved the daily report for ${yesterday}.`);
      return data;
    }
    return { tick };
  })();
  app.locals.dailyReport = dailyReport.tick;
  // ---------- "Your year in rides": early January, to the managers, if turned on (src/yearreview.js) ----------
  const yearReview = require('./yearreview');
  const yearManagers = () => q("SELECT name, email, lang FROM users WHERE active = 1 AND role = 'admin' AND COALESCE(support, 0) = 0 AND email LIKE '%@%'").all();
  const yearLink = () => {
    const b = String((opts.siteUrl && opts.siteUrl()) || getSettings().link_base || opts.publicUrl || getSettings().site_url || publicBase || '').trim().replace(/\/+$/, '');
    return b ? `${b}/admin#reports` : '';
  };
  const localParts = (at) => Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz(), year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', hourCycle: 'h23' }).formatToParts(at).map((x) => [x.type, Number(x.value)]));
  function yearTick(at = new Date()) {
    const s = getSettings(); if (s.year_review !== '1' || !mailer.configured || (opts.emailsOff && opts.emailsOff())) return null;
    const p = localParts(at); if (p.month !== 1 || p.day < 2 || p.day > 14 || p.hour < 9 || p.hour >= 18) return null;
    const year = p.year - 1; if (s.year_review_sent === String(year)) return null;
    setSetting('year_review_sent', String(year));
    const st = yearReview.yearStats(q, year, tz()); if (st.rides < 10) return { year, skipped: 'quiet year' };
    const dealer = s.dealer_name || 'Your shuttle'; const to = [];
    for (const u of yearManagers()) {
      const m = yearReview.yearEmail(st, { dealer, link: yearLink(), lang: u.lang === 'es' ? 'es' : 'en' });
      mailer.send({ to: u.email, subject: m.subject, text: m.text })
        .then(() => { if (opts.logEmail) try { opts.logEmail({ kind: 'year', to: u.email, subject: m.subject }); } catch { /* fine */ } })
        .catch((e) => console.error(new Date().toLocaleString(), `[email] Year in rides to ${u.email} failed: ${e.message}`));
      to.push(u.email);
    }
    return { year, to, stats: st };
  }
  app.locals.yearTick = yearTick;
  app.get('/api/email/year-preview', requireRole('admin'), (req, res) => {
    const p = localParts(new Date()); const year = p.month <= 2 ? p.year - 1 : p.year;
    const st = yearReview.yearStats(q, year, tz());
    res.json({ year, stats: st, email: yearReview.yearEmail(st, { dealer: getSettings().dealer_name || 'Your shuttle', link: yearLink(), lang: req.user.lang === 'es' ? 'es' : 'en' }) });
  });
  if (jobsHere) setInterval(() => { if (gone()) return; try { yearTick(); } catch (e) { console.error('Year in rides failed:', e.message); } }, 600000).unref();
  app.locals.buildDailyReport = buildDailyReport;
  app.get('/api/server/daily-reports', requireRole('admin'), (req, res) => {
    res.json({ reports: q('SELECT day, built_at, data FROM daily_reports ORDER BY day DESC LIMIT 60').all().map((r) => { const d = JSON.parse(r.data); return { day: r.day, built_at: r.built_at,
      rides: d.shuttle.rides, completed: d.shuttle.completed, no_shows: d.shuttle.no_shows, on_time_pct: d.shuttle.on_time_pct, requests: d.server.requests, errors: d.server.errors_5xx + d.server.log.errors, p95_ms: d.server.p95_ms }; }),
      emailed_to: getSettings().report_email || '', time: getSettings().backup_time || '' });
  });
  app.get('/api/server/daily-reports/:day', requireRole('admin'), (req, res) => {
    const row = q('SELECT * FROM daily_reports WHERE day = ?').get(String(req.params.day));
    if (!row) return bad(res, 'No report for that day.', 404);
    const d = JSON.parse(row.data);
    if (req.query.format === 'txt') return res.type('text/plain').set('Content-Disposition', `attachment; filename="shuttle-report-${d.day}.txt"`).send(reportText(d));
    res.json({ report: d, built_at: row.built_at });
  });
  app.post('/api/server/daily-reports', requireRole('admin'), (req, res) => {
    const day = realDay(req.body && req.body.day) || localDate(now());
    try { saveServerHours(); } catch { /* fine */ }
    res.json({ report: buildDailyReport(day) });
  });
  app.locals.resetClearSchedule = customerWipe.reset;
  if (jobsHere) {
    setInterval(() => {
      if (gone()) return;
      const rest = resting();
      if (!rest) try { autoEndShifts(); } catch (e) { console.error('Auto end of shift failed:', e.message); }
      try { autoSignOut(); } catch (e) { console.error('Auto sign-out failed:', e.message); }
      if (!rest) try { dailyReport.tick(); } catch (e) { console.error('Building the daily report failed:', e.message); } // before the clear and the backup
      if (!rest) try { rideReminders(); } catch (e) { console.error('Ride reminders failed:', e.message); }
      if (!rest) try { staleNightly.tick(); } catch (e) { console.error('Closing rides left open failed:', e.message); }
      try { customerWipe.tick(); } catch (e) { console.error('Clearing customer info failed:', e.message); }
      let backedUp = null;
      if (!rest) try { backedUp = nightlyBackup.tick(); } catch (e) { console.error('Nightly backup failed:', e.message); }
      // Then a copy of every database leaves the PC (when the owner set it up).
      if (backedUp) try { monthlyBackupCheck(); } catch (e) { console.error('Backup check failed:', e.message); }
      if (backedUp && offsite && anyPlaceOn()) offsite.run().catch((e) => console.error('Backup copies failed:', e.message));
    }, 60000).unref();
  }

  // ---------- reports ----------
  app.get('/api/reports', requireRole('admin'), (req, res) => {
    const isDay = (d) => !!realDay(d);
    const today = localDate(now());
    const to = isDay(req.query.to) ? req.query.to : today;
    const from = isDay(req.query.from) ? req.query.from : localDate(new Date(Date.now() - 6 * 86400000).toISOString());
    if (from > to) return bad(res, 'The start date is after the end date.');
    if (daysBetween(from, to) > MAX_REPORT_DAYS) return bad(res, 'Pick up to a year at a time.');
    // Look a day either side in UTC, then keep rides whose local date is in range.
    const lo = new Date(new Date(from + 'T00:00:00Z').getTime() - 86400000).toISOString();
    const hi = new Date(new Date(to + 'T00:00:00Z').getTime() + 2 * 86400000).toISOString();
    const inRange = q(`${RIDE_SELECT} WHERE r.scheduled_at >= ? AND r.scheduled_at < ?`).all(lo, hi)
      .map((r) => ({ ...r, day: localDate(r.scheduled_at) }))
      .filter((r) => r.day >= from && r.day <= to);
    // Optional pick up / drop off filter; the counts for each are sent for the filter buttons.
    const type = ['pickup', 'dropoff'].includes(req.query.type) ? req.query.type : 'all';
    const typeCounts = { all: inRange.length, pickup: inRange.filter((r) => r.type === 'pickup').length, dropoff: inRange.filter((r) => r.type === 'dropoff').length };
    const rides = type === 'all' ? inRange : inRange.filter((r) => r.type === type);

    const mins = (a, b) => (new Date(b) - new Date(a)) / 60000;
    const isNoShow = (r) => r.status === 'cancelled' && /no-show/i.test(r.cancel_reason || '');
    const avg = (xs) => (xs.length ? Math.round((xs.reduce((s, x) => s + x, 0) / xs.length) * 10) / 10 : null);
    function summarize(list) {
      const done = list.filter((r) => r.status === 'completed');
      const timed = done.filter((r) => r.onboard_at);
      const waits = timed.map((r) => Math.max(0, mins(r.scheduled_at, r.onboard_at)));
      return {
        rides: list.length,
        pickups: list.filter((r) => r.type === 'pickup').length,
        dropoffs: list.filter((r) => r.type === 'dropoff').length,
        completed: done.length,
        cancelled: list.filter((r) => r.status === 'cancelled').length,
        no_shows: list.filter(isNoShow).length,
        open: list.filter((r) => OPEN_STATUSES.includes(r.status)).length,
        avg_wait_min: avg(waits),
        on_time_pct: timed.length ? Math.round((waits.filter((w) => w <= 10).length / timed.length) * 100) : null,
        avg_ride_min: avg(timed.filter((r) => r.completed_at).map((r) => mins(r.onboard_at, r.completed_at))),
        passengers: done.reduce((n, r) => n + (r.passengers || 1), 0),
        // Pick ups: driving to the customer ("on my way" to "I'm here", or to on board), and waiting there.
        avg_to_pickup_min: avg(done.filter((r) => r.type === 'pickup' && r.en_route_at && (r.arrived_at || r.onboard_at)).map((r) => Math.max(0, mins(r.en_route_at, r.arrived_at || r.onboard_at)))),
        avg_at_pickup_min: avg(done.filter((r) => r.arrived_at && r.onboard_at).map((r) => Math.max(0, mins(r.arrived_at, r.onboard_at)))),
        // Estimated miles (dealership <-> customer round trip) for completed rides.
        est_miles: Math.round(done.reduce((n, r) => n + (r.est_miles || 0), 0) * 10) / 10,
        // Time on rides: from "on my way" (or customer in) until the ride was complete.
        ride_time_min: Math.round(done.filter((r) => r.completed_at && (r.en_route_at || r.onboard_at))
          .reduce((n, r) => n + Math.max(0, mins(r.en_route_at || r.onboard_at, r.completed_at)), 0)),
      };
    }
    const days = [];
    for (let d = new Date(from + 'T12:00:00Z'); localDate(d.toISOString()) <= to && days.length < 400; d = new Date(d.getTime() + 86400000)) {
      const day = d.toISOString().slice(0, 10);
      days.push({ day, ...summarize(rides.filter((r) => r.day === day)) });
    }
    const group = (keyFn) => {
      const m = new Map();
      for (const r of rides) { const k = keyFn(r); if (k) m.set(k, [...(m.get(k) || []), r]); }
      return [...m.entries()].map(([name, list]) => ({ name, ...summarize(list) })).sort((a, b) => b.rides - a.rides);
    };
    // GPS miles and moving time per driver per day (from the drivers' phones while on shift).
    const gps = q(`SELECT g.*, u.name FROM driver_days g JOIN users u ON u.id = g.driver_id WHERE g.day >= ? AND g.day <= ?`).all(from, to);
    const gpsBy = (key) => { const m = new Map(); for (const g of gps) { const k = key(g); const o = m.get(k) || { miles: 0, moving_s: 0 }; o.miles += g.miles; o.moving_s += g.moving_s; m.set(k, o); } return m; };
    const gpsDriver = gpsBy((g) => g.name); const gpsDay = gpsBy((g) => g.day);
    const r1 = (n) => Math.round(n * 10) / 10;
    for (const d of days) { const g = gpsDay.get(d.day); d.gps_miles = g ? r1(g.miles) : 0; d.moving_min = g ? Math.round(g.moving_s / 60) : 0; }
    const drivers = group((r) => r.driver_name);
    for (const [name] of gpsDriver) if (!drivers.some((d) => d.name === name)) drivers.push({ name, ...summarize([]) });
    for (const d of drivers) { const g = gpsDriver.get(d.name); d.gps_miles = g ? r1(g.miles) : 0; d.moving_min = g ? Math.round(g.moving_s / 60) : 0; }
    // Shifts in range: hours on shift per driver and per van, and the van's GPS miles.
    const shiftRows = q(`SELECT s.*, u.name FROM shifts s JOIN users u ON u.id = s.driver_id WHERE s.started_at < ? AND COALESCE(s.ended_at, ?) >= ?`).all(hi, now(), lo)
      .filter((s) => localDate(s.started_at) >= from && localDate(s.started_at) <= to);
    const shiftMin = (s) => Math.max(0, mins(s.started_at, s.ended_at || now()));
    const shiftsBy = (key) => { const m = new Map(); for (const s of shiftRows) { const k = key(s); if (!k) continue; const o = m.get(k) || { shifts: 0, min: 0, miles: 0, gaps: 0 }; o.shifts++; o.min += shiftMin(s); o.miles += s.miles; o.gaps += s.gps_gaps; m.set(k, o); } return m; };
    const byDriverShift = shiftsBy((s) => s.name);
    for (const d of drivers) {
      const sh = byDriverShift.get(d.name);
      d.shifts = sh ? sh.shifts : 0; d.on_shift_min = sh ? Math.round(sh.min) : 0; d.gps_gaps = sh ? sh.gaps : 0;
      d.rides_per_hour = sh && sh.min >= 30 ? Math.round((d.completed / (sh.min / 60)) * 10) / 10 : null;
    }
    if (type === 'all') for (const [name] of byDriverShift) if (!drivers.some((d) => d.name === name)) { const sh = byDriverShift.get(name); drivers.push({ name, ...summarize([]), gps_miles: 0, moving_min: 0, shifts: sh.shifts, on_shift_min: Math.round(sh.min), gps_gaps: sh.gaps, rides_per_hour: null }); }
    const vehicles = group((r) => r.vehicle_name);
    const byVanShift = shiftsBy((s) => s.vehicle_name);
    if (type === 'all') for (const [name] of byVanShift) if (!vehicles.some((v) => v.name === name)) vehicles.push({ name, ...summarize([]) }); // pick up / drop off filter: only vans with those rides
    for (const v of vehicles) { const sh = byVanShift.get(v.name); v.shifts = sh ? sh.shifts : 0; v.on_shift_min = sh ? Math.round(sh.min) : 0; v.gps_miles = sh ? r1(sh.miles) : 0; }
    // Busiest hours (local time the ride was for).
    const hourOf = (iso) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz(), hour: '2-digit', hourCycle: 'h23' }).format(new Date(iso)));
    const hours = Array.from({ length: 24 }, (_, h) => ({ hour: h, pickups: 0, dropoffs: 0 }));
    for (const r of rides) hours[hourOf(r.scheduled_at)][r.type === 'pickup' ? 'pickups' : 'dropoffs']++;
    // Customers who get their texts in Spanish: how many, each week (weeks start Monday), and when they ride.
    const isEs = (r) => r.lang === 'es' && r.status !== 'cancelled';
    const weekOf = (day) => { const d = new Date(`${day}T12:00:00Z`); return new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * 86400000).toISOString().slice(0, 10); };
    const wk = new Map();
    for (const r of rides.filter((x) => x.status !== 'cancelled')) { const k = weekOf(r.day); const o = wk.get(k) || { week: k, rides: 0, spanish: 0 }; o.rides++; if (isEs(r)) o.spanish++; wk.set(k, o); }
    const esHours = Array.from({ length: 24 }, () => 0);
    for (const r of rides.filter(isEs)) esHours[hourOf(r.scheduled_at)]++;
    const kept = rides.filter((x) => x.status !== 'cancelled');
    const spanish = { rides: kept.length, spanish: kept.filter(isEs).length, weeks: [...wk.values()].sort((a, b) => b.week.localeCompare(a.week)),
      busiest_hours: esHours.map((n, h) => ({ hour: h, rides: n })).filter((x) => x.rides).sort((a, b) => b.rides - a.rides || a.hour - b.hour).slice(0, 3) };
    // Cities.
    const cities = group((r) => r.city || 'Unknown');
    // Advisor scheduling: what each advisor booked and how much notice they gave.
    const advisors = group((r) => r.advisor_name || (r.source === 'customer' ? 'Customer (online request)' : null));
    for (const a of advisors) {
      const mine = rides.filter((r) => (r.advisor_name || (r.source === 'customer' ? 'Customer (online request)' : null)) === a.name);
      const notice = mine.map((r) => Math.max(0, mins(r.created_at.replace(' ', 'T') + (r.created_at.includes('T') ? '' : 'Z'), r.scheduled_at)));
      a.avg_notice_min = notice.length ? Math.round(notice.reduce((n, x) => n + x, 0) / notice.length) : null;
      a.ahead_pct = notice.length ? Math.round((notice.filter((x) => x >= 30).length / notice.length) * 100) : null;
      a.customer_ready = mine.filter((r) => r.return_of).length;
    }
    const allGps = [...gpsDriver.values()].reduce((t, g) => ({ miles: t.miles + g.miles, s: t.s + g.moving_s }), { miles: 0, s: 0 });
    const reasons = new Map();
    for (const r of rides.filter((x) => x.status === 'cancelled')) {
      const k = (r.cancel_reason || 'No reason given').split(':')[0].trim();
      reasons.set(k, (reasons.get(k) || 0) + 1);
    }
    res.json({
      from, to, timezone: tz(), type, type_counts: typeCounts,
      totals: { ...summarize(rides), gps_miles: r1(allGps.miles), moving_min: Math.round(allGps.s / 60) },
      days,
      drivers: drivers.sort((a, b) => b.rides - a.rides || b.gps_miles - a.gps_miles),
      vehicles: vehicles.sort((a, b) => b.rides - a.rides || b.gps_miles - a.gps_miles), hours, spanish,
      totals_shifts: { shifts: shiftRows.length, on_shift_min: Math.round(shiftRows.reduce((n, s) => n + shiftMin(s), 0)) },
      advisors,
      cities: cities.sort((a, b) => b.rides - a.rides),
      cancel_reasons: [...reasons.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count),
    });
  });

  // ---------- the dealership phone number ----------
  // Admin → Phone & email. Each dealership picks:
  //  - calls: staff call customers from their own phones, or through the dealership number
  //    (the site rings the staff member's phone, then connects them; the customer sees the
  //    dealership number and nobody's own number);
  //  - texts: from staff's own phones, or from the dealership number (sent from the site);
  //  - which number customers are given (the service desk, or the shuttle number);
  //  - where calls and texts to the shuttle number go.
  const phoneHooks = (req) => ({ voice: `${baseUrl(req)}/api/phone/incoming/voice`, sms: `${baseUrl(req)}/api/phone/incoming/sms` });
  function phoneInfo(req) {
    const c = sms.config ? sms.config() : null; const p = phonePolicy(); const s = getSettings();
    return {
      configured: p.ready, from_env: !!(c && c.source === 'env'), number: p.line ? prettyPhone(p.line) : (s.phone_number || ''),
      provider: (c && c.provider) || s.phone_provider || 'twilio', providers: PHONE_PROVIDERS, can_call: !!sms.canCall,
      space: s.phone_space || '', app_id: s.phone_app_id || '',
      sid_hint: c && c.sid ? `…${String(c.sid).slice(-4)}` : '', has_token: !!(c && c.token) || !!s.phone_token,
      has_public_key: !!s.phone_public_key, has_signing_key: !!s.phone_signing_key,
      calls: ['dealership', 'hidden', 'gvoice', 'zoom'].includes(s.phone_calls) ? s.phone_calls : 'personal',
      texts: ['dealership', 'gvoice', 'zoom'].includes(s.phone_texts) ? s.phone_texts : 'personal',
      customer_sees: ['line', 'gvoice', 'zoom'].includes(s.phone_customer_sees) ? s.phone_customer_sees : 'desk',
      gvoice: p.gvoice ? prettyPhone(p.gvoice) : '', zoom: p.zoom ? prettyPhone(p.zoom) : '',
      inbound: p.inbound, desk: s.phone_desk || '', desk_number: s.dealer_phone || '',
      in_effect: { calls: p.calls, texts: p.texts, customer_sees: p.customer_sees }, hooks: phoneHooks(req),
    };
  }
  app.get('/api/phone', requireRole('admin'), (req, res) => res.json(phoneInfo(req)));
  app.put('/api/phone', requireRole('admin'), (req, res) => {
    const b = req.body || {};
    const set = (k, v) => (v ? q('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v) : q('DELETE FROM settings WHERE key = ?').run(k));
    const PHONE_KEYS = ['phone_sid', 'phone_token', 'phone_number', 'phone_space', 'phone_app_id', 'phone_public_key', 'phone_signing_key'];
    if (b.clear) { for (const k of PHONE_KEYS) set(k, ''); console.log(new Date().toLocaleString(), `[phone] ${req.user.name} removed the business number.`); return res.json(phoneInfo(req)); }
    if (b.account) { // the phone service and number (secrets left blank keep the saved ones)
      const cur = getSettings();
      const provider = PHONE_PROVIDERS[b.provider] ? b.provider : 'twilio';
      const switched = provider !== (cur.phone_provider || 'twilio');
      const keep = (k, v) => (v ? String(v).trim() : switched ? '' : cur[k] || '');
      const number = toE164(b.number || '');
      const token = keep('phone_token', b.token);
      if (!number) return bad(res, `Enter the business phone number from ${PHONE_PROVIDERS[provider].name}, like (303) 555-0100.`);
      const vals = { phone_provider: provider, phone_number: number, phone_token: token, phone_sid: '', phone_space: '', phone_app_id: '', phone_public_key: '', phone_signing_key: '' };
      if (provider === 'twilio') {
        const sid = str(b.sid, 64) || (switched ? '' : cur.phone_sid);
        if (!sid || !/^AC[0-9a-f]{32}$/i.test(sid)) return bad(res, 'The Account SID starts with AC and has 34 letters and numbers. Find it on your Twilio console home page.');
        if (!/^[0-9a-f]{32}$/i.test(token)) return bad(res, token ? 'The Auth Token has 32 letters and numbers. Find it next to the Account SID.' : 'Enter the Auth Token.');
        vals.phone_sid = sid;
      } else if (provider === 'signalwire') {
        const space = String(b.space || cur.phone_space || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
        if (!/^[a-z0-9-]+\.signalwire\.com$/.test(space)) return bad(res, 'The Space URL looks like yourname.signalwire.com. Find it on your SignalWire dashboard.');
        const sid = str(b.sid, 64) || (switched ? '' : cur.phone_sid);
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sid || '')) return bad(res, 'The Project ID looks like 1a2b3c4d-…-…-…-… (from SignalWire → API).');
        if (!/^PT[0-9a-zA-Z]{20,80}$/.test(token)) return bad(res, token ? 'The API token starts with PT (SignalWire → API → API Tokens).' : 'Enter the API token.');
        Object.assign(vals, { phone_sid: sid, phone_space: space, phone_signing_key: keep('phone_signing_key', b.signing_key) });
      } else {
        if (!/^KEY[0-9A-Za-z_-]{20,120}$/.test(token)) return bad(res, token ? 'The Telnyx API key starts with KEY (Mission Control → Account settings → Keys & Credentials).' : 'Enter the API key.');
        const appId = String(b.app_id ?? cur.phone_app_id ?? '').trim();
        if (appId && !/^\d{6,30}$/.test(appId)) return bad(res, 'The TeXML app ID is a long number (Voice → TeXML Applications). Leave it empty if you only want texts.');
        const pub = keep('phone_public_key', b.public_key);
        if (pub && Buffer.from(pub, 'base64').length !== 32) return bad(res, 'The public key is a short line ending in = (Keys & Credentials → Public Key).');
        Object.assign(vals, { phone_app_id: appId, phone_public_key: pub });
      }
      for (const [k, v] of Object.entries(vals)) set(k, v);
      console.log(new Date().toLocaleString(), `[phone] ${req.user.name} set up the business number ${prettyPhone(number)} with ${PHONE_PROVIDERS[provider].name}.`);
      return res.json(phoneInfo(req));
    }
    // How calls and texts work.
    const pick = (v, ok, dflt) => (ok.includes(v) ? v : dflt);
    const desk = String(b.desk || '').trim();
    if (desk && !toE164(desk)) return bad(res, 'Enter the desk phone as a 10-digit number, or leave it empty.');
    if (b.inbound === 'desk' && !desk) return bad(res, 'Enter the desk phone that calls should ring.');
    const gv = String(b.gvoice || '').trim();
    if (gv && !toE164(gv)) return bad(res, 'Enter the Google Voice number as a 10-digit number, or leave it empty.');
    if (b.customer_sees === 'gvoice' && !gv) return bad(res, 'Enter the Google Voice number customers should see.');
    const zm = String(b.zoom || '').trim();
    if (zm && !toE164(zm)) return bad(res, 'Enter the Zoom Phone number as a 10-digit number, or leave it empty.');
    if (b.customer_sees === 'zoom' && !zm) return bad(res, 'Enter the Zoom Phone number customers should see.');
    set('phone_calls', pick(b.calls, ['personal', 'hidden', 'gvoice', 'zoom', 'dealership'], 'personal'));
    set('phone_texts', pick(b.texts, ['personal', 'gvoice', 'zoom', 'dealership'], 'personal'));
    set('phone_customer_sees', pick(b.customer_sees, ['desk', 'line', 'gvoice', 'zoom'], 'desk'));
    set('phone_gvoice', gv ? toE164(gv) : '');
    set('phone_zoom', zm ? toE164(zm) : '');
    set('phone_inbound', pick(b.inbound, ['ride_driver', 'on_shift', 'desk'], 'ride_driver'));
    set('phone_desk', desk ? toE164(desk) : '');
    live.soon('drivers', 300); // staff pages pick up the change
    res.json(phoneInfo(req));
  });
  // SignalWire and Telnyx fetch a call's instructions from a link: kept 10 minutes, unguessable.
  function bridgeUrl(req, twiml) {
    if (!sms.needsBridge) return null;
    const tok = crypto.randomBytes(18).toString('base64url');
    const nowMs = Date.now();
    for (const r of q("SELECT key, value FROM settings WHERE key LIKE 'call_bridge:%'").all()) { try { if (JSON.parse(r.value).until < nowMs) q('DELETE FROM settings WHERE key = ?').run(r.key); } catch { q('DELETE FROM settings WHERE key = ?').run(r.key); } }
    q('INSERT INTO settings (key, value) VALUES (?, ?)').run(`call_bridge:${tok}`, JSON.stringify({ twiml, until: nowMs + 10 * 60000 }));
    return `${baseUrl(req)}/api/phone/bridge/${tok}`;
  }
  app.all('/api/phone/bridge/:tok', (req, res) => {
    const row = /^[\w-]{20,40}$/.test(req.params.tok) && q('SELECT value FROM settings WHERE key = ?').get(`call_bridge:${req.params.tok}`);
    let b = null; try { b = row && JSON.parse(row.value); } catch { /* gone */ }
    if (!b || b.until < Date.now()) return res.status(404).type('text/plain').send('Not found.');
    res.type('text/xml').send(`<?xml version="1.0" encoding="UTF-8"?>${b.twiml}`);
  });
  app.post('/api/phone/test-call', requireRole('admin'), async (req, res) => {
    if (!sms.configured) return bad(res, 'Set up the business number first.');
    if (!sms.canCall) return bad(res, 'Calls through Telnyx need a TeXML app ID (see the steps).');
    const to = toE164(req.body && req.body.to) || toE164(req.user.phone || '');
    if (!to) return bad(res, 'Enter your mobile number.');
    try {
      const twiml = `<Response><Say>This is a test call from the ${xml(getSettings().dealer_name || '')} shuttle. Calls through the business number are working. Goodbye.</Say></Response>`;
      await sms.call(to, twiml, bridgeUrl(req, twiml));
      smsLog(null, 'test-call', to, 'Test call', 'sent');
      res.json({ ok: true, message: 'Calling you now.' });
    } catch (e) { smsLog(null, 'test-call', to, 'Test call', 'failed', e.message); bad(res, `The phone service said: ${e.message}`, 502); }
  });

  // Staff call a customer through the dealership number: their own phone rings first.
  const rideForContact = (req, res) => {
    const ride = q(`${RIDE_SELECT} WHERE r.id = ?`).get(Number(req.params.id));
    if (!ride) { bad(res, 'Ride not found.', 404); return null; }
    if (!toE164(ride.customer_phone || '')) { bad(res, 'This ride has no customer phone number.'); return null; }
    return ride;
  };
  app.post('/api/rides/:id/call', requireRole('driver', 'advisor'), async (req, res) => {
    const p = phonePolicy();
    if (p.calls !== 'dealership') return bad(res, 'Calls go from your own phone at this dealership.', 409);
    const ride = rideForContact(req, res); if (!ride) return;
    const mine = toE164(req.user.phone || '');
    if (!mine) return bad(res, 'Your mobile number isn’t on file. Ask a manager to add it under Staff & logins, so the call can ring you.');
    const key = `call|${req.user.id}`;
    if (limits.count(key, 3600000) >= 30) return bad(res, 'That’s a lot of calls this hour. Try again later.', 429);
    limits.hit(key, 3600000);
    const first = ride.customer_name.split(' ')[0];
    const twiml = `<Response><Say>Connecting you to ${xml(first)}. They will see the dealership number.</Say><Dial callerId="${xml(p.line)}" timeout="30"><Number>${xml(toE164(ride.customer_phone))}</Number></Dial><Say>The customer did not answer. Goodbye.</Say></Response>`;
    try {
      await sms.call(mine, twiml, bridgeUrl(req, twiml));
      smsLog(ride.id, 'call', toE164(ride.customer_phone), `Call from ${req.user.name} through the dealership number`, 'sent');
      res.json({ ok: true, message: `Your phone will ring in a moment. Answer it and you'll be connected to ${first}. They'll see the dealership number.` });
    } catch (e) {
      smsLog(ride.id, 'call', toE164(ride.customer_phone), `Call from ${req.user.name}`, 'failed', e.message);
      bad(res, `The call didn't go through: ${e.message}`, 502);
    }
  });
  // Staff text a customer from the dealership number; it's kept on the ride.
  app.post('/api/rides/:id/text', requireRole('driver', 'advisor'), async (req, res) => {
    const p = phonePolicy();
    if (p.texts !== 'dealership') return bad(res, 'Texts go from your own phone at this dealership.', 409);
    const ride = rideForContact(req, res); if (!ride) return;
    const body = str(req.body && req.body.body, 480);
    if (!body || body.length < 2) return bad(res, 'Type a message.');
    const key = `stafftext|${req.user.id}`;
    if (limits.count(key, 3600000) >= 40) return bad(res, 'That’s a lot of texts this hour. Try again later.', 429);
    limits.hit(key, 3600000);
    const to = toE164(ride.customer_phone);
    const msg = `${body}\n– ${req.user.name.split(' ')[0]}, ${getSettings().dealer_name}`;
    try {
      await sms.send(to, msg);
      smsLog(ride.id, 'staff', to, msg, 'sent');
      const line = `[${fmtWhen(now())}] Text to customer from ${req.user.name.split(' ')[0]}: ${body}`;
      q('UPDATE rides SET notes = ?, updated_at = ? WHERE id = ?').run(ride.notes ? `${ride.notes}\n${line}` : line, now(), ride.id);
      res.json({ ok: true, message: 'Sent from the dealership number.' });
    } catch (e) { smsLog(ride.id, 'staff', to, msg, 'failed', e.message); bad(res, `The text didn't send: ${e.message}`, 502); }
  });

  // Calls and texts TO the dealership number (Twilio sends them here; signed, or refused).
  function twilioOk(req, res) {
    const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k.toLowerCase(), v]));
    const params = req.is('json') ? {} : (req.body || {});
    const ok = sms.checkInbound ? sms.checkInbound({ url: `${baseUrl(req)}${req.originalUrl}`, params, headers, rawBody: req.rawBody })
      : (sms.checkSignature && sms.checkSignature(`${baseUrl(req)}${req.originalUrl}`, params, req.get('X-Twilio-Signature')));
    if (!ok) { res.status(403).type('text/plain').send('Not allowed.'); return false; }
    // Telnyx sends texts as JSON events: use the same names as the others.
    if (req.is('json')) {
      const d = (req.body && req.body.data) || {};
      if (d.event_type !== 'message.received') { res.json({ ok: true }); return false; } // delivery receipts etc.
      req.body = { From: d.payload && d.payload.from && d.payload.from.phone_number, Body: (d.payload && d.payload.text) || '' };
    }
    return true;
  }
  const digits10 = (p) => String(p || '').replace(/\D/g, '').slice(-10);
  function openRideFor(phone) {
    const d = digits10(phone); if (d.length < 10) return null;
    return q(`${RIDE_SELECT} WHERE r.status IN ('requested','assigned','en_route','onboard') AND r.customer_phone IS NOT NULL ORDER BY
              CASE r.status WHEN 'onboard' THEN 0 WHEN 'en_route' THEN 1 WHEN 'assigned' THEN 2 ELSE 3 END, r.scheduled_at`).all()
      .find((r) => digits10(r.customer_phone) === d) || null;
  }
  app.post('/api/phone/incoming/voice', (req, res) => {
    if (!twilioOk(req, res)) return;
    const p = phonePolicy(); const s = getSettings(); const caller = req.body.From;
    const ride = openRideFor(caller);
    const onShift = () => q(`SELECT phone FROM users u WHERE ${IS_DRIVER()} AND u.active = 1 AND u.on_duty = 1`).all().map((u) => toE164(u.phone)).filter(Boolean).slice(0, 5);
    const driverPhone = ride && ride.driver_phone ? toE164(ride.driver_phone) : null;
    let first = []; let then = [];
    if (p.inbound === 'ride_driver') { first = driverPhone ? [driverPhone] : (p.desk ? [p.desk] : onShift()); then = driverPhone && p.desk ? [p.desk] : []; }
    else if (p.inbound === 'on_shift') { first = onShift(); then = p.desk ? [p.desk] : []; if (!first.length) { first = then; then = []; } }
    else { first = p.desk ? [p.desk] : onShift(); }
    const dial = (nums) => (nums.length ? `<Dial timeout="20">${nums.map((n) => `<Number>${xml(n)}</Number>`).join('')}</Dial>` : '');
    const sorry = `<Say>Sorry, nobody from the ${xml(s.dealer_name || '')} shuttle could answer right now.${s.dealer_phone ? ` Please call the service department at ${xml(s.dealer_phone)}.` : ''} Goodbye.</Say>`;
    smsLog(ride ? ride.id : null, 'incoming-call', toE164(caller) || String(caller || '').slice(0, 20), `Call to the dealership number${ride ? ` (${ride.customer_name})` : ''}`, first.length ? 'sent' : 'skipped', first.length ? null : 'Nobody to ring');
    res.type('text/xml').send(`<?xml version="1.0" encoding="UTF-8"?><Response>${first.length ? `<Say>Connecting you to the ${xml(s.dealer_name || '')} shuttle.</Say>` : ''}${dial(first)}${dial(then)}${sorry}</Response>`);
  });
  app.post('/api/phone/incoming/sms', (req, res) => {
    if (!twilioOk(req, res)) return;
    const from = req.body.From; const body = String(req.body.Body || '').slice(0, 600);
    // "READY" / "LISTO" to the car-ready text: book the pick up back.
    const asked = /^\s*(ready|listo|lista)\b/i.test(body) ? waitingForReady(from) : null;
    if (asked) {
      const booked = bookFromReady(asked, baseUrl(req));
      smsLog(booked.id, 'incoming-text', toE164(from) || String(from || '').slice(0, 20), body, 'sent');
      return res.type('text/xml').send('<?xml version="1.0" encoding="UTF-8"?><Response></Response>');
    }
    const ride = openRideFor(from);
    // Answered on their own (Settings → Phone & email): "where's my shuttle?" or "pick up" from someone with
    // a ride gets its tracking link; "pick up" from someone without one gets the booking link.
    const reply = autoReply(ride, from, body, baseUrl(req));
    if (ride) {
      const line = `[${fmtWhen(now())}] Customer texted: ${body}`;
      q('UPDATE rides SET notes = ?, updated_at = ? WHERE id = ?').run(ride.notes ? `${ride.notes}\n${line}` : line, now(), ride.id);
      // "YES" to the BDC's confirm text: the ride is confirmed.
      if (/^\s*(yes|y|yep|yeah|ok|okay|confirm(ed)?|s[ií])(?![\p{L}\d])/iu.test(body) && ride.confirm !== 'confirmed') {
        q("UPDATE rides SET confirm = 'confirmed', confirm_at = ?, confirm_by = NULL WHERE id = ?").run(now(), ride.id);
      }
      ridesChanged(); live.soon('rides', 300);
      tellStaff(ride, `💬 ${ride.customer_name.split(' ')[0]} texted`, body.slice(0, 140));
    } else {
      const admins = q("SELECT id FROM users WHERE role = 'admin' AND active = 1").all().map((a) => a.id);
      quietly(push.notifyUsers(admins, { title: `💬 Text to the shuttle number from ${prettyPhone(from)}`, body: body.slice(0, 140), tag: 'shuttle-line', url: '/admin#comms' }));
    }
    smsLog(ride ? ride.id : null, 'incoming-text', toE164(from) || String(from || '').slice(0, 20), body, 'sent');
    if (reply && sms.configured && toE164(from)) {
      const to = toE164(from); const rid = ride ? ride.id : null;
      Promise.resolve().then(() => sms.send(to, reply)).then(() => smsLog(rid, 'auto-reply', to, reply, 'sent'))
        .catch((e) => { smsLog(rid, 'auto-reply', to, reply, 'failed', e.message); console.error('Text failed:', e.message); });
    }
    res.type('text/xml').send('<?xml version="1.0" encoding="UTF-8"?><Response></Response>');
  });
  const WHERE_RE = /^[\s¿¡"'“]*(where|where's|wheres|eta|status|d[oó]nde)(?![\p{L}\d])/iu;
  const PICKUP_RE = /^[\s¿¡"'“]*(pick\s*-?\s*up|ride|shuttle|landed|i\s*(have|'ve|’ve)?\s*landed|recoger|recogida|recójanme|recojanme|aterric\p{L}*|ya\s+aterric\p{L}*|viaje)(?![\p{L}\d])/iu;
  const ES_RE = /^[\s¿¡"'“]*(d[oó]nde|recog|rec[oó]jan|aterric|ya\s+aterric|viaje)/iu;
  // A number gets at most one answer a minute and 6 an hour, so nobody can run up the texting bill.
  const replied = new Map();
  function mayReply(num) {
    const t = Date.now(); const list = (replied.get(num) || []).filter((x) => t - x < 3600000);
    if (replied.size > 5000) replied.clear();
    if (list.length >= 6 || (list.length && t - list[list.length - 1] < 60000)) { replied.set(num, list); return false; }
    list.push(t); replied.set(num, list); return true;
  }
  function autoReply(ride, from, body, base) {
    const s = getSettings();
    if (s.sms_auto_reply === '0') return null;
    const where = WHERE_RE.test(body); const pickup = PICKUP_RE.test(body);
    if (!where && !pickup) return null;
    if (!mayReply(toE164(from) || String(from || ''))) return null;
    const es = ride ? ride.lang === 'es' || ES_RE.test(body) : ES_RE.test(body);
    const dealer = s.dealer_name || '';
    if (ride) {
      const url = `${base}/t/${ride.track_token}`;
      const drv = ride.driver_name ? ride.driver_name.split(' ')[0] : null;
      if (es) {
        const st = ride.status === 'onboard' ? 'Su viaje está en camino.' : ride.status === 'en_route' ? `${drv || 'Su conductor'} va en camino.` : `Su viaje es ${fmtWhenEs(ride.scheduled_at)}${drv ? `, con ${drv}` : ''}.`;
        return `${dealer}: ${st} Sígalo aquí: ${url}`;
      }
      const st = ride.status === 'onboard' ? 'Your ride is under way.' : ride.status === 'en_route' ? `${drv || 'Your driver'} is on the way.` : `Your ride is set for ${fmtWhen(ride.scheduled_at)}${drv ? `, with ${drv}` : ''}.`;
      return `${dealer}: ${st} Track it here: ${url}`;
    }
    if (!pickup || s.public_requests !== '1') return null;
    const phone = toE164(from);
    const link = `${base}/request?type=pickup${phone ? `&phone=${encodeURIComponent(phone)}` : ''}${es ? '&lang=es' : ''}`;
    const call = contactPhone();
    return es ? `${dealer}: para pedir el shuttle, use este enlace: ${link}${call ? ` ¿Preguntas? Llame al ${call}.` : ''}`
      : `${dealer}: book your shuttle pick up here: ${link}${call ? ` Questions? Call ${call}.` : ''}`;
  }

  // ---------- warranty shuttle claims: finished rides with an RO number, one line each way ----------
  // Some automakers pay back shuttle or rideshare rides on warranty repairs; this is the list to file from.
  app.get('/api/reports/warranty.csv', requireRole('admin'), (req, res) => {
    const isDay = (d) => !!realDay(d);
    const to = isDay(req.query.to) ? req.query.to : localDate(now());
    const from = isDay(req.query.from) ? req.query.from : `${to.slice(0, 7)}-01`;
    if (from > to) return bad(res, 'The start date is after the end date.');
    if (daysBetween(from, to) > MAX_REPORT_DAYS) return bad(res, 'Pick up to a year at a time.');
    const lo = new Date(new Date(from + 'T00:00:00Z').getTime() - 86400000).toISOString();
    const hi = new Date(new Date(to + 'T00:00:00Z').getTime() + 2 * 86400000).toISOString();
    const rows = q(`${RIDE_SELECT} WHERE r.status = 'completed' AND r.ro_number IS NOT NULL AND r.ro_number <> '' AND r.scheduled_at >= ? AND r.scheduled_at < ? ORDER BY r.ro_number, r.scheduled_at`).all(lo, hi)
      .filter((r) => { const d = localDate(r.scheduled_at); return d >= from && d <= to; });
    const cell = (v) => `"${String(v ?? '').replace(/"/g, '""').replace(/^([=+\-@\t\r])/, "'$1")}"`;
    const time = (iso) => new Date(iso).toLocaleTimeString('en-US', { timeZone: tz(), hour: 'numeric', minute: '2-digit' });
    const out = [['RO number', 'Date', 'Time', 'Trip', 'Customer', 'How', 'Driver', 'Vehicle', 'Miles one way (est.)', 'Rideshare fare'],
      ...rows.map((r) => [r.ro_number, localDate(r.scheduled_at), time(r.scheduled_at), r.type === 'pickup' ? 'To the ' + placeWord() : 'From the ' + placeWord(), r.customer_name,
        r.rideshare ? ({ uber: 'Uber', lyft: 'Lyft', taxi: 'Taxi' }[r.rideshare] || 'Rideshare') : 'Shuttle', r.driver_name || '', r.vehicle_name || '',
        r.est_miles != null ? Math.round(r.est_miles / 2 * 10) / 10 : '', r.rideshare_cost != null ? r.rideshare_cost.toFixed(2) : ''])];
    res.type('text/csv').set('Content-Disposition', `attachment; filename="warranty-shuttle-${from}-to-${to}.csv"`).send(out.map((r) => r.map(cell).join(',')).join('\r\n'));
  });

  // ---------- ride log: every ride, with its times (Reports → Ride log, and CSV) ----------
  app.get('/api/reports/rides', requireRole('admin'), (req, res) => {
    const isDay = (d) => !!realDay(d);
    const to = isDay(req.query.to) ? req.query.to : localDate(now());
    const from = isDay(req.query.from) ? req.query.from : to;
    if (from > to) return bad(res, 'The start date is after the end date.');
    if (daysBetween(from, to) > MAX_REPORT_DAYS) return bad(res, 'Pick up to a year at a time.');
    const lo = new Date(new Date(from + 'T00:00:00Z').getTime() - 86400000).toISOString();
    const hi = new Date(new Date(to + 'T00:00:00Z').getTime() + 2 * 86400000).toISOString();
    const type = ['pickup', 'dropoff'].includes(req.query.type) ? req.query.type : null;
    const m = (a, b) => (a && b ? Math.round(((new Date(b) - new Date(a)) / 60000) * 10) / 10 : null);
    const at = (iso) => (iso ? new Date(iso).toLocaleString('en-US', { timeZone: tz(), hour: 'numeric', minute: '2-digit' }) : '');
    const created = (r) => (r.created_at ? r.created_at.replace(' ', 'T') + (r.created_at.includes('T') ? '' : 'Z') : null);
    const rows = q(`${RIDE_SELECT} WHERE r.scheduled_at >= ? AND r.scheduled_at < ? ORDER BY r.scheduled_at`).all(lo, hi)
      .filter((r) => { const d = localDate(r.scheduled_at); return d >= from && d <= to && (!type || r.type === type); })
      .map((r) => ({
        id: r.id, day: localDate(r.scheduled_at), scheduled: at(r.scheduled_at), type: r.type === 'pickup' ? 'Pick up' : 'Drop off', status: r.status,
        customer: r.customer_name, city: r.city || '', passengers: r.passengers, driver: r.driver_name || '', vehicle: r.vehicle_name || '',
        advisor: r.advisor_name || (r.source === 'customer' ? 'Online request' : ''), booked_by: r.booked_by_name || '',
        booked: at(created(r)), on_the_way: at(r.en_route_at), arrived: at(r.arrived_at), on_board: at(r.onboard_at), done: at(r.completed_at),
        notice_min: m(created(r), r.scheduled_at), to_pickup_min: r.type === 'pickup' ? m(r.en_route_at, r.arrived_at || r.onboard_at) : null,
        waited_at_pickup_min: m(r.arrived_at, r.onboard_at), ride_min: m(r.onboard_at, r.completed_at),
        late_min: r.onboard_at ? Math.max(0, m(r.scheduled_at, r.onboard_at)) : null, est_miles: r.est_miles != null ? Math.round(r.est_miles * 10) / 10 : null,
        customer_reply: r.customer_reply || '', cancel_reason: r.cancel_reason || '', urgent: r.priority === 'urgent' ? 'yes' : '',
      }));
    if (req.query.format === 'csv') {
      const cols = [['day', 'Day'], ['scheduled', 'Time'], ['type', 'Type'], ['status', 'Status'], ['urgent', 'Urgent'], ['customer', 'Customer'], ['city', 'City'], ['passengers', 'People'],
        ['driver', 'Driver'], ['vehicle', 'Vehicle'], ['advisor', 'Front desk'], ['booked_by', 'Booked by'], ['booked', 'Booked at'], ['on_the_way', 'On the way'], ['arrived', 'Driver arrived'],
        ['on_board', 'On board'], ['done', 'Done'], ['notice_min', 'Notice (min)'], ['to_pickup_min', 'Drive to pick up (min)'], ['waited_at_pickup_min', 'Wait at pick up (min)'],
        ['ride_min', 'Ride (min)'], ['late_min', 'Late (min)'], ['est_miles', 'Ride miles (est.)'], ['customer_reply', 'Customer answer'], ['cancel_reason', 'Cancel reason']];
      // Names and notes come from customers too: text starting with = + - @ is kept as text, not
      // run as a spreadsheet formula. (Numbers, like minutes early, stay numbers.)
      const cell = (v) => (typeof v === 'number' ? String(v) : `"${String(v ?? '').replace(/"/g, '""').replace(/^([=+\-@\t\r])/, "'$1")}"`);
      const csv = [cols.map(([, l]) => cell(l)).join(','), ...rows.map((r) => cols.map(([k]) => cell(r[k])).join(','))].join('\r\n');
      return res.type('text/csv').set('Content-Disposition', `attachment; filename="shuttle-ride-log-${from}-to-${to}.csv"`).send(csv);
    }
    res.json({ from, to, rides: rows });
  });

  // ---------- customer texting (admin) ----------
  app.get('/api/sms', requireRole('admin'), (req, res) => {
    res.json({
      configured: sms.configured, from: sms.from || null,
      log: q(`SELECT l.*, r.customer_name FROM sms_log l LEFT JOIN rides r ON r.id = l.ride_id ORDER BY l.id DESC LIMIT 25`).all(),
    });
  });
  app.post('/api/sms/test', requireRole('admin'), async (req, res) => {
    if (!sms.configured) return bad(res, 'Set up the dealership number first (Manager → Phone & email).');
    const to = toE164(req.body.to);
    if (!to) return bad(res, 'Enter a valid mobile number.');
    const body = `Test message from the ${getSettings().dealer_name} shuttle website. Customer texts are working.`;
    try { await sms.send(to, body); smsLog(null, 'test', to, body, 'sent'); res.json({ ok: true }); }
    catch (e) { smsLog(null, 'test', to, body, 'failed', e.message); bad(res, `The phone service said: ${e.message}`, 502); }
  });

  // ---------- version + updates ----------
  // The copy running background jobs also runs the automatic updates: ask it.
  async function updaterState() {
    if (!opts.updater) return {};
    if (bus.jobs) return opts.updater.state;
    try { return await bus.ask('jobs', 'updater-state', null, 3000); } catch { return opts.updater.state; }
  }
  bus.answer('updater-state', () => (opts.updater ? opts.updater.state : {}));
  bus.answer('update-check', async () => ({ result: await opts.updater.check(), state: opts.updater.state }));
  // Each copy's live numbers (Admin → Server adds them up).
  bus.answer('stats', () => ({ snapshot: stats.snapshot(), active: stats.active(), live: rawLive.count, worker: bus.worker, pid: process.pid }));
  async function allStats() {
    try { return await bus.gather('stats'); } catch { return [{ snapshot: stats.snapshot(), active: stats.active(), live: rawLive.count, worker: bus.worker, pid: process.pid }]; }
  }
  // With several cores the main process keeps the log: ask it.
  const fromPrimary = async (kind, data, fallback) => {
    if (!bus.clustered) return fallback();
    try { return await bus.ask('primary', kind, data, 3000); } catch { return fallback(); }
  };
  const serverSetting = (k) => q('SELECT value FROM settings WHERE key = ?').get(k)?.value || '';
  async function coresInfo(parts) {
    const setting = serverSetting('server_cores') || 'auto';
    const ram = Number(serverSetting('server_ram_mb')) || 0;
    const primary = bus.clustered ? await fromPrimary('info', null, () => null) : null;
    return {
      setting, available: coresAvailable(), wanted: coresWanted(setting), running: parts.length,
      ram_mb: ram, bandwidth_mbps: Number(serverSetting('server_bandwidth_mbps')) || 0,
      fixed_by_env: { cores: process.env.CORES || null, ram_mb: process.env.RAM_MB || null }, // .env wins over these settings
      rss_mb: primary ? primary.rss_mb : null, pc_total_mb: Math.round(require('node:os').totalmem() / 1048576),
      used_by_ram: primary ? primary.count : parts.length, ram_restarts: primary ? primary.ram_restarts : 0,
      copies: parts.map((p) => ({ worker: p.worker, pid: p.pid, site_mb: p.snapshot.memory.site_mb, cpu: p.snapshot.cpu.process, live: p.live })).sort((a, b) => a.worker - b.worker),
    };
  }

  app.get('/api/version', requireRole('admin'), async (req, res) => {
    const u = await updaterState();
    res.json({ version: u.version || null, version_date: u.versionDate || null, auto_update: !!u.enabled,
      reason: u.reason || null, last_check: u.lastCheck || null, last_error: u.lastError || null, undone: u.undone || null });
  });
  app.post('/api/updates/check', requireRole('admin'), async (req, res) => {
    if (!opts.updater) return bad(res, 'Updates are not available here.');
    const { result, state } = bus.jobs ? { result: await opts.updater.check(), state: opts.updater.state } : await bus.ask('jobs', 'update-check', null, 600000);
    const msg = { 'up-to-date': 'You already have the latest version.', updated: 'Update installed. The site is restarting — reload in a few seconds.',
      busy: 'Already checking — try again in a moment.', skipped: state.reason || 'Automatic updates are off.',
      error: state.lastError || 'The update check failed.' }[result];
    res.status(result === 'error' ? 502 : 200).json({ result, message: msg });
  });

  // ---------- server (Admin → Server) ----------
  const dataDir = opts.dbFile && opts.dbFile !== ':memory:' ? path.dirname(opts.dbFile) : null;
  const fileSize = (f) => { try { return fs.statSync(f).size; } catch { return 0; } };
  function diskFree() {
    if (!dataDir || !fs.statfsSync) return null;
    try { const s = fs.statfsSync(dataDir); return { free_mb: Math.round((s.bavail * s.bsize) / 1048576), total_mb: Math.round((s.blocks * s.bsize) / 1048576) }; } catch { return null; }
  }
  // Version and "What's new", for admins.
  app.get('/api/about', requireRole('admin'), (req, res) => {
    const u = opts.updater?.state || {};
    res.json({ version: APP_VERSION, build: { hash: u.version || null, date: u.versionDate || null }, changelog: CHANGELOG });
  });

  // ---------- other businesses on this PC (Server → Businesses) ----------
  // Each one gets its own separate database and its own address; its owner finishes setting it
  // up with a one-time setup link. Super admins only (the /api/server gate above).
  const bizzes = opts.businesses || null;
  const bizDomain = opts.businessDomain || 'turaslubtha.com';
  // Each business lives at turaslubtha.com/<name> (http://website.localhost:3000/<name> on this PC).
  const siteBase = (req) => {
    const host = String(req.get('host') || '').toLowerCase();
    return /(^|\.)localhost(:\d+)?$/.test(host) ? `http://website.localhost${(host.match(/:\d+$/) || [''])[0]}` : `https://${bizDomain}`;
  };
  const bizUrl = (req, slug) => `${siteBase(req)}/${slug}`;

  // ---------- backup copies in other places (owner only) ----------
  // Another drive or folder, cloud buckets, Dropbox, Google Drive, OneDrive. Kept in the businesses
  // directory (not any business's settings); secrets and sign-in tokens never leave the server.
  const PLACES = 'backup_places'; const OAUTH_STATE = 'backup_oauth_state';
  const readMeta = (k) => { try { return JSON.parse(bizzes.getMeta(k) || 'null'); } catch { return null; } };
  const placesList = () => {
    if (!bizzes) return [];
    let list = readMeta(PLACES);
    if (!Array.isArray(list)) {
      // The one bucket from before (Off-PC copy) becomes the first place.
      const oldCfg = readMeta('offsite_config');
      list = oldCfg ? [{ id: crypto.randomBytes(6).toString('hex'), kind: 's3', preset: /r2\.cloudflarestorage/.test(oldCfg.endpoint) ? 'r2' : 'other',
        label: /r2\.cloudflarestorage/.test(oldCfg.endpoint) ? 'Cloudflare R2' : 'Cloud bucket', enabled: true, ...oldCfg, status: readMeta('offsite_status') }] : [];
      bizzes.setMeta(PLACES, JSON.stringify(list));
    }
    return list;
  };
  const savePlaces = (list) => bizzes.setMeta(PLACES, JSON.stringify(list.map(({ access, ...p }) => p))); // short-lived access tokens aren't kept
  const savePlace = (p) => { const list = placesList(); const i = list.findIndex((x) => x.id === p.id); if (i >= 0) { list[i] = { ...list[i], ...p }; savePlaces(list); } };
  const offsite = bizzes ? createOffsite({
    places: placesList, savePlace,
    sources: () => {
      const dir = path.dirname(bizzes.dirFile);
      return [{ name: 'shuttle', file: opts.dbFile && opts.dbFile !== ':memory:' ? opts.dbFile : path.join(dir, 'shuttle.db') },
        { name: 'directory', file: bizzes.dirFile },
        ...bizzes.list().map((b) => ({ name: `businesses/${b.slug}`, file: bizzes.fileOf(b.slug) }))];
    },
    tmpDir: path.join(path.dirname(bizzes.dirFile), 'backups'),
    log: (m, level) => (level === 'error' ? console.error : console.log)(new Date().toLocaleString(), '[backups]', m),
    urls: opts.backupUrls || {},
  }) : null;
  const anyPlaceOn = () => placesList().some((p) => p.enabled !== false);
  const oauthRedirect = (req) => `${baseUrl(req)}/api/server/backup-places/oauth/callback`;
  const placesOut = (req) => ({ available: !!offsite, busy: !!(offsite && offsite.busy), places: placesList().map(publicPlace),
    presets: S3_PRESETS, clouds: Object.entries(OAUTH).map(([kind, o]) => ({ kind, name: o.name, price: o.price, how: o.how })),
    redirect_uri: oauthRedirect(req) });
  const findPlace = (req, res) => {
    const p = placesList().find((x) => x.id === req.params.id);
    if (!p) { res.status(404).json({ error: 'That place is gone. Reload the page.' }); return null; }
    return p;
  };
  const sayBackup = (m) => console.log(new Date().toLocaleString(), '[backups]', m);
  // ---------- driver app updates (owner only) ----------
  // GitHub uploads each new Android app with this key; phones then update from this PC.
  const releases = opts.appReleases || null;
  const appOut = () => ({ available: !!releases, has_key: !!(releases && releases.hasKey()), latest: releases ? releases.latest() : null, download: releases ? releases.DOWNLOAD_PATH : null });
  app.get('/api/server/app-updates', requireRole('admin'), (req, res) => res.json(appOut()));
  app.post('/api/server/app-updates/key', requireRole('admin'), (req, res) => {
    if (!releases) return bad(res, 'App updates are not available here.');
    const key = releases.newKey();
    console.log(new Date().toLocaleString(), `[app] ${req.user.name} made a new app upload key (the old one no longer works).`);
    res.json({ ...appOut(), key });
  });
  app.get('/api/server/backup-places', requireRole('admin'), (req, res) => res.json(placesOut(req)));
  // Add a place. Drives, folders and buckets are tested first; sign-in clouds then need Connect.
  app.post('/api/server/backup-places', requireRole('admin'), async (req, res) => {
    if (!offsite) return bad(res, 'Backup copies are not available here.');
    let p;
    try { p = { id: crypto.randomBytes(6).toString('hex'), ...cleanPlace(req.body || {}) }; } catch (e) { return bad(res, e.message); }
    if (placesList().length >= 12) return bad(res, 'That\'s plenty of places (12). Remove one first.');
    if (!OAUTH[p.kind]) { try { await offsite.test(p); } catch (e) { return bad(res, `Not saved: the test copy didn't work. ${e.message}`); } }
    savePlaces([...placesList(), p]);
    sayBackup(`${req.user.name} added a backup place: ${p.label} (${publicPlace(p).where}).`);
    res.status(201).json({ ...placesOut(req), added: publicPlace(p) });
  });
  app.put('/api/server/backup-places/:id', requireRole('admin'), async (req, res) => {
    const old = findPlace(req, res); if (!old) return;
    let p;
    try { p = { ...old, ...cleanPlace({ ...req.body, kind: old.kind }, old) }; } catch (e) { return bad(res, e.message); }
    const onlyToggle = Object.keys(req.body || {}).every((k) => k === 'enabled' || k === 'label');
    if (!OAUTH[p.kind] && !onlyToggle) { try { await offsite.test(p); } catch (e) { return bad(res, `Not saved: the test copy didn't work. ${e.message}`); } }
    savePlace(p);
    res.json(placesOut(req));
  });
  app.delete('/api/server/backup-places/:id', requireRole('admin'), (req, res) => {
    const p = findPlace(req, res); if (!p) return;
    savePlaces(placesList().filter((x) => x.id !== p.id));
    sayBackup(`${req.user.name} removed the backup place ${p.label}. Copies already there are kept.`);
    res.json(placesOut(req));
  });
  app.post('/api/server/backup-places/:id/test', requireRole('admin'), async (req, res) => {
    const p = findPlace(req, res); if (!p) return;
    try { await offsite.test(p); res.json({ ok: true }); } catch (e) { bad(res, e.message); }
  });
  // Sign-in clouds: send the owner to sign in; they come back to /oauth/callback.
  app.post('/api/server/backup-places/:id/connect', requireRole('admin'), (req, res) => {
    const p = findPlace(req, res); if (!p) return;
    if (!OAUTH[p.kind]) return bad(res, 'Only Dropbox, Google Drive and OneDrive need connecting.');
    const state = crypto.randomBytes(18).toString('base64url');
    const redirectUri = oauthRedirect(req);
    bizzes.setMeta(OAUTH_STATE, JSON.stringify({ state, id: p.id, redirectUri, until: Date.now() + 15 * 60000 }));
    res.json({ url: offsite.authUrl(p, { redirectUri, state }) });
  });
  app.get('/api/server/backup-places/oauth/callback', requireRole('admin'), async (req, res) => {
    const back = (msg, ok) => res.redirect(`/admin?backup_${ok ? 'ok' : 'err'}=${encodeURIComponent(msg)}#server`);
    const st = readMeta(OAUTH_STATE);
    if (!st || st.state !== req.query.state || st.until < Date.now()) return back('That sign-in link is old or wasn\'t started here. Press Connect again.');
    bizzes.setMeta(OAUTH_STATE, '');
    const p = placesList().find((x) => x.id === st.id);
    if (!p) return back('That place was removed. Add it again.');
    if (req.query.error) return back(`Sign-in was cancelled (${String(req.query.error_description || req.query.error).slice(0, 120)}).`);
    try {
      const done = await offsite.finishSignIn(p, { code: String(req.query.code || ''), redirectUri: st.redirectUri });
      savePlace(done);
      await offsite.test(done);
      sayBackup(`${req.user.name} connected ${OAUTH[p.kind].name} for backups.`);
      back(`${p.label} is connected. A test copy was saved there.`, true);
    } catch (e) { back(e.message); }
  });
  // Send a copy now: to every place, or one (?id=).
  app.post('/api/server/backup-places/run', requireRole('admin'), async (req, res) => {
    if (!offsite) return bad(res, 'Backup copies are not available here.');
    const only = req.body && req.body.id ? String(req.body.id) : null;
    if (!only && !anyPlaceOn()) return bad(res, 'Add a place first.');
    try { const results = await offsite.run({ only }); res.json({ ...placesOut(req), results }); } catch (e) { bad(res, e.message, 500); }
  });
  // Each business's billing: what it pays (from its vans, drivers and features) and its Stripe status.
  const billingOf = (slug, plan) => {
    if (!bizzes || !bizzes.billing) return null;
    const { choiceFromPlan } = require('./pricing');
    return { ...(bizzes.billing.statusOf(slug) || {}), price: bizzes.billing.quote(choiceFromPlan(plan || {})).month };
  };
  const noteOf = (slug) => { const n = bizzes && bizzes.notes ? bizzes.notes.get(slug) : null; return n ? { has: !!n.notes, last_spoke: n.last_spoke, follow_up: n.follow_up } : null; };
  const bizOut = (req, d) => ({ ...d, my_notes: noteOf(d.slug), billing: billingOf(d.slug, d.plan),
    check: require('./nudges').checkUp(d, { billing: billingOf(d.slug, d.plan), note: noteOf(d.slug), today: localDate(now()) }), url: bizUrl(req, d.slug), also_url: '', setup_url: d.setup_code ? `${bizUrl(req, d.slug)}/setup?code=${encodeURIComponent(d.setup_code)}` : '' });
  app.get('/api/server/businesses', requireRole('admin'), (req, res) => {
    if (!bizzes) return res.json({ available: false, businesses: [] });
    // Opened at the shuttle's own address: businesses can be tried under that address too.
    if (opts.rememberHome) opts.rememberHome(req.get('host'));
    const { suggestName } = require('./businesses');
    res.json({ available: true, domain: bizDomain, site: siteBase(req), signin_url: `${siteBase(req)}/signin`,
      suggest: req.query.name ? suggestName(req.query.name) : undefined,
      home: homeInfo(), main_domain: bizDomain,
      businesses: bizzes.list().map((b) => bizzes.details(b.slug)).filter(Boolean).map((d) => bizOut(req, d)) });
  });
  app.post('/api/server/businesses', requireRole('admin'), (req, res) => {
    if (!bizzes) return bad(res, 'Hosting other businesses isn’t turned on for this site.');
    const b = req.body || {};
    const made = bizzes.create({ slug: b.slug, name: str(b.name, 120), by: req.user.email, plan: b.plan, settings: b.settings });
    if (made.error) return bad(res, made.error);
    bus.publish('businesses-changed');
    res.status(201).json({ business: bizOut(req, bizzes.details(made.business.slug)) });
  });
  // ---------- the owner's Monday email: every business, busy, quiet or out of room (src/nudges.js) ----------
  if (bizzes && !hosted) {
    const { weeklyOwner } = require('./nudges');
    const owners = () => q("SELECT email FROM users WHERE owner = 1 AND role = 'admin' AND active = 1 AND email LIKE '%@%'").all().map((u) => u.email);
    const ownerBase = () => String(getSettings().link_base || opts.publicUrl || getSettings().site_url || process.env.PUBLIC_URL || publicBase || '').trim().replace(/\/+$/, '');
    const weekly = () => weeklyOwner(bizzes.list().map((b) => bizzes.details(b.slug)).filter(Boolean),
      { link: (slug) => `https://${bizDomain}/${slug}`, serverUrl: ownerBase() ? `${ownerBase()}/admin#server/businesses` : '' });
    function weeklyTick(at = new Date()) {
      const st = getSettings(); if (st.owner_weekly === '0' || !mailer.configured || !bizzes.list().length) return null;
      const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz(), weekday: 'short', hour: '2-digit', hourCycle: 'h23' }).formatToParts(at).map((x) => [x.type, x.value]));
      if (parts.weekday !== 'Mon' || Number(parts.hour) < 7) return null;
      const today = localDate(at.toISOString()); if (st.owner_weekly_last === today) return null;
      setSetting('owner_weekly_last', today);
      const m = weekly(); const to = owners();
      for (const addr of to) mailer.send({ to: addr, subject: m.subject, text: m.text }).then(() => bizzes.logEmail({ slug: '', kind: 'weekly', to: addr, subject: m.subject })).catch((e) => console.error(new Date().toLocaleString(), `[weekly] Emailing ${addr} failed: ${e.message}`));
      return { ...m, to };
    }
    app.locals.ownerWeeklyTick = weeklyTick;
    // ---------- the owner's notes on each business, and a reminder on the follow-up date ----------
    const DAY_RE2 = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
    const okDay = (v) => v === '' || v == null || (typeof v === 'string' && DAY_RE2.test(v) && new Date(`${v}T12:00:00Z`).toISOString().slice(0, 10) === v);
    app.get('/api/server/businesses/:slug/notes', requireRole('admin'), (req, res) => {
      if (!bizzes.row(String(req.params.slug))) return bad(res, 'Business not found.', 404);
      res.json({ notes: bizzes.notes.get(String(req.params.slug)) || { notes: '', last_spoke: null, follow_up: null } });
    });
    app.put('/api/server/businesses/:slug/notes', requireRole('admin'), (req, res) => {
      const slug = String(req.params.slug); if (!bizzes.row(slug)) return bad(res, 'Business not found.', 404);
      const b = req.body || {};
      if (b.notes != null && typeof b.notes !== 'string') return bad(res, 'Notes are text.');
      if (!okDay(b.last_spoke) || !okDay(b.follow_up)) return bad(res, 'Pick the dates from the calendar.');
      const text = String(b.notes || '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, ' ').slice(0, 5000);
      bizzes.notes.set(slug, { notes: text, last_spoke: b.last_spoke || null, follow_up: b.follow_up || null });
      res.json({ notes: bizzes.notes.get(slug) });
    });
    function followTick(at = new Date()) {
      if (!mailer.configured) return [];
      const h = Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz(), hour: '2-digit', hourCycle: 'h23' }).format(at)); if (h < 8) return [];
      const due = bizzes.notes.due(localDate(at.toISOString())).filter((n) => bizzes.row(n.slug));
      if (!due.length) return [];
      for (const n of due) bizzes.notes.markReminded(n.slug);
      const name = (slug) => (bizzes.details(slug) || { name: slug }).name;
      const subject = due.length === 1 ? `Follow up today: ${name(due[0].slug)}` : `Follow up today: ${due.length} businesses`;
      const text = ['You asked to be reminded to follow up with:', '',
        ...due.flatMap((n) => [`• ${name(n.slug)} (/${n.slug})${n.last_spoke ? ` · last spoke ${n.last_spoke}` : ''}`, ...(n.notes ? [`  ${String(n.notes).split('\n').filter(Boolean).slice(-2).join(' / ').slice(0, 300)}`] : []), '']),
        ...(ownerBase() ? [`Your notes: ${ownerBase()}/admin#server/businesses`, ''] : []), 'Turas Lúbtha'].join('\n');
      for (const addr of owners()) mailer.send({ to: addr, subject, text }).then(() => bizzes.logEmail({ slug: '', kind: 'follow_up', to: addr, subject })).catch((e) => console.error(new Date().toLocaleString(), `[email] Follow-up reminder failed: ${e.message}`));
      return due.map((n) => n.slug);
    }
    app.locals.followTick = followTick;
    // ---------- the monthly money summary: on the 1st, last month's money (Server → Payments) ----------
    const usd = (n) => `$${Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: Number(n) % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;
    const monthName = (m) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    function moneyText(sum) {
      const list = (rows, what) => rows.map((r) => `  • ${r.name} (/${r.slug})${r.amount ? ` · ${usd(r.amount)}${what}` : ''}`);
      const base = ownerBase();
      return {
        subject: `${monthName(sum.month)}: ${usd(sum.earned)} in, ${sum.new.length} new, ${sum.ended.length} cancelled`,
        text: [`Your money for ${monthName(sum.month)}`, '',
          `Earned: ${usd(sum.earned)} (${sum.payments === 1 ? '1 payment' : `${sum.payments} payments`})`,
          `New paying businesses: ${sum.new.length}`, ...list(sum.new, ' first payment'),
          `Cancelled: ${sum.ended.length}`, ...list(sum.ended, '/month'),
          `Free months given (invites): ${sum.free_months.length}${sum.free_given ? ` · ${usd(sum.free_given)}` : ''}`, ...list(sum.free_months, ''), '',
          `Right now: ${usd(sum.monthly_now)} a month from ${sum.paying_now === 1 ? '1 business' : `${sum.paying_now} businesses`}${sum.cancelling_now ? ` (${sum.cancelling_now} cancelling at the end of their month)` : ''}.`, '',
          ...(base ? [`More on Server → Payments: ${base}/admin#server/payments`, ''] : []),
          'Turn this email off on Server → Payments.', 'Turas Lúbtha'].join('\n'),
      };
    }
    const lastMonth = (at) => { const d = new Date(at); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 15)).toISOString().slice(0, 7); };
    function moneyTick(at = new Date()) {
      const st = getSettings(); if (st.money_email === '0' || !mailer.configured || !bizzes.billing || !bizzes.billing.config().configured) return null;
      const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz(), day: 'numeric', hour: '2-digit', hourCycle: 'h23' }).formatToParts(at).map((x) => [x.type, x.value]));
      if (Number(parts.day) > 3 || Number(parts.hour) < 8) return null; // the 1st (or soon after, if the PC was off)
      const month = lastMonth(at); if (st.money_last === month) return null;
      setSetting('money_last', month);
      const m = moneyText(bizzes.billing.moneyMonth(month)); const to = owners();
      for (const addr of to) mailer.send({ to: addr, subject: m.subject, text: m.text }).then(() => bizzes.logEmail({ slug: '', kind: 'money', to: addr, subject: m.subject })).catch((e) => console.error(new Date().toLocaleString(), `[email] Money summary failed: ${e.message}`));
      return { ...m, to, month };
    }
    app.locals.moneyTick = moneyTick;
    app.get('/api/server/money', requireRole('admin'), (req, res) => {
      if (!bizzes.billing) return res.json({ available: false });
      const months = bizzes.billing.moneyMonths(); const month = req.query.month == null ? months[0] : String(req.query.month);
      const sum = bizzes.billing.moneyMonth(month); if (!sum) return bad(res, 'Pick a month like 2026-12.');
      const st = getSettings();
      res.json({ available: true, months, years: [...new Set(months.map((m) => m.slice(0, 4)))], summary: sum, behind: bizzes.billing.behind(), email: { on: st.money_email !== '0', email_ready: !!mailer.configured, last_sent: st.money_last || null, preview: moneyText(sum) } });
    });
    app.get('/api/server/money.csv', requireRole('admin'), (req, res) => {
      if (!bizzes.billing) return bad(res, 'Payments aren’t set up on this server.', 404);
      const year = /^\d{4}$/.test(String(req.query.year)) ? Number(req.query.year) : NaN; const rows = bizzes.billing.moneyYear(year);
      if (!rows) return bad(res, 'Pick a year like 2026.');
      const cell = (v) => `"${String(v ?? '').replace(/"/g, '""').replace(/^([=+\-@\t\r])/, "'$1")}"`;
      const WHAT = { paid: 'Payment', ended: 'Cancelled (monthly amount lost)', free_month: 'Free month given (invite credit)' };
      const day = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: tz() });
      const total = (k) => rows.filter((r) => r.kind === k).reduce((n, r) => n + r.amount, 0).toFixed(2);
      const out = [['Date', 'Business', 'Web address', 'What', 'Amount (USD)', 'First payment', 'Stripe invoice'],
        ...rows.map((r) => [day(r.at), r.name, `/${r.slug}`, WHAT[r.kind] || r.kind, r.amount.toFixed(2), r.first ? 'Yes' : '', r.stripe]),
        [], ['', '', '', 'Total payments', total('paid')], ['', '', '', 'Total free months given', total('free_month')]];
      res.type('text/csv').set('Content-Disposition', `attachment; filename="turas-lubtha-money-${year}.csv"`).send('\ufeff' + out.map((r) => r.map(cell).join(',')).join('\r\n'));
    });
    app.put('/api/server/money-email', requireRole('admin'), (req, res) => {
      const on = (req.body || {}).on; if (typeof on !== 'boolean') return bad(res, 'Say on: true or on: false.');
      setSetting('money_email', on ? '1' : '0'); res.json({ on });
    });
    app.get('/api/server/weekly-email', requireRole('admin'), (req, res) => {
      const st = getSettings(); res.json({ on: st.owner_weekly !== '0', email_ready: !!mailer.configured, last_sent: st.owner_weekly_last || null, to: owners(), preview: weekly() });
    });
    app.put('/api/server/weekly-email', requireRole('admin'), (req, res) => { setSetting('owner_weekly', (req.body || {}).on === false ? '0' : '1'); res.json({ on: getSettings().owner_weekly !== '0' }); });
    app.post('/api/server/weekly-email/send', requireRole('admin'), async (req, res) => {
      if (!mailer.configured) return bad(res, 'Email isn’t set up yet (Settings → Phone & email).');
      const m = weekly();
      try { await mailer.send({ to: req.user.email, subject: `[Test] ${m.subject}`, text: m.text }, { timeoutMs: 15000 }); } catch (e) { return bad(res, `Sending failed: ${e.message}`, 502); }
      res.json({ ok: true, to: req.user.email });
    });
    // What went out on its own, newest first (a business's, or all), and a business's switch to stop its managers' emails.
    // Invite a business: who came in through whom, and the free months (given, or still owed).
    // "Why are you leaving?": what businesses said when they cancelled or dropped to Free.
    app.get('/api/server/leaving', requireRole('admin'), (req, res) => {
      if (!bizzes.billing) return res.json({ items: [] });
      res.json({ items: bizzes.billing.allLeaving() });
    });
    app.get('/api/server/invites', requireRole('admin'), (req, res) => {
      if (!bizzes.billing) return res.json({ items: [], payments_on: false });
      res.json({ items: bizzes.billing.allInvites(), payments_on: !!bizzes.billing.config().configured });
    });
    app.get('/api/server/email-log', requireRole('admin'), (req, res) => {
      const slug = req.query.slug == null || req.query.slug === 'all' ? null : String(req.query.slug);
      const names = Object.fromEntries(bizzes.list().map((b) => [b.slug, (bizzes.details(b.slug) || b).name]));
      res.json({ items: bizzes.emailLog({ slug, limit: req.query.limit }).map((e) => ({ ...e, business: e.slug ? names[e.slug] || e.slug : 'You (Monday email)' })) });
    });
    app.put('/api/server/businesses/:slug/emails', requireRole('admin'), (req, res) => {
      if (!bizzes.row(req.params.slug)) return bad(res, 'There is no business with that name.', 404);
      const on = (req.body || {}).on; if (typeof on !== 'boolean') return bad(res, 'Say on: true or on: false.');
      bizzes.setEmailsOff(req.params.slug, !on);
      res.json({ on: !bizzes.emailsOff(req.params.slug) });
    });
    if (jobsHere) setInterval(() => { if (gone()) return; try { weeklyTick(); } catch (e) { console.error('Weekly email failed:', e.message); } try { moneyTick(); } catch (e) { console.error('Money summary failed:', e.message); } try { followTick(); } catch (e) { console.error('Follow-up reminder failed:', e.message); } }, 600000).unref();
  }
  // ---------- "Book a demo" requests from the website (Server → Demo requests) ----------
  if (bizzes && bizzes.demos && !hosted) {
    const KIND = { dealership: 'car dealership', hotel: 'hotel', parking: 'airport parking', other: 'business' };
    bizzes.demos.onNew((d) => {
      const supers = q("SELECT * FROM users WHERE owner = 1 AND role = 'admin' AND active = 1").all();
      quietly(push.notifyUsers(supers.map((u) => u.id), { title: '📅 New demo request', body: `${d.name} at ${d.business}${d.vans ? ` (${d.vans} vans)` : ''}`, tag: `demo-${d.id}`, url: '/admin#server' }));
      if (mailer.configured) {
        for (const u of supers) {
          mailer.send({ to: u.email, subject: `Demo request: ${d.business}`,
            text: `${d.name} at ${d.business} (${KIND[d.kind] || 'business'}${d.vans ? `, ${d.vans} vans` : ''}) asked for a demo.\n\nEmail: ${d.email}\n${d.phone ? `Phone: ${d.phone}\n` : ''}${d.best_time ? `Best time: ${d.best_time}\n` : ''}${d.message ? `\n${d.message}\n` : ''}\nSee all requests on the Server page.` })
            .catch((e) => console.error(new Date().toLocaleString(), `[email] Demo request email failed: ${e.message}`));
        }
      }
      // A friendly reply to the person who asked, in the website's language (once a day per email address).
      try { demoReply(d); } catch (e) { console.error('Demo reply failed:', e.message); }
    });
    const site = `https://${bizDomain}/`;
    // Words typed on the website go back out in our email: anything that looks like a link or an address is left out,
    // so nobody can use the form to send their own message through us.
    const plainWords = (v, max) => { const t = String(v || '').trim(); return !t || t.length > max || /https?:|www\.|@|[a-z0-9-]\.(com|net|org|io|ru|cn|xyz|info|biz|co|us|me|top|link|click|site|online)\b|[<>{}\[\]]/i.test(t) ? '' : t; };
    function demoReplyText(d) {
      const es = d.lang === 'es'; d = { ...d, name: plainWords(d.name, 60), business: plainWords(d.business, 80) || (es ? 'su negocio' : 'your business'), best_time: plainWords(d.best_time, 60) };
      const first = String(d.name || '').trim().split(/\s+/)[0] || (es ? 'hola' : 'there');
      return es ? {
        subject: 'Gracias por su interés en Turas Lúbtha',
        text: [`Hola, ${first}:`, '', `Gracias por pedir una demo para ${d.business}. Le escribiremos en un día hábil para encontrar un horario${d.best_time ? ` (nos dijo que le conviene: ${d.best_time})` : ''}.`, '',
          'Mientras tanto, puede verlo funcionando ahora mismo con un negocio de ejemplo:', `${site}es/live.html`, '', 'Nuestras guías cortas:', `${site}es/help.html`, '',
          'Si quiere probarlo usted mismo, es gratis con una camioneta:', `${site}es/#pricing`, '', 'Puede responder a este correo cuando quiera.', '', 'Turas Lúbtha'].join('\n'),
      } : {
        subject: 'Thanks for asking about Turas Lúbtha',
        text: [`Hi ${first},`, '', `Thanks for asking for a demo for ${d.business}. We'll be in touch within one business day to find a time${d.best_time ? ` (you said ${d.best_time} works best)` : ''}.`, '',
          'While you wait, you can see it running right now with a made-up business:', `${site}live.html`, '', 'Our short how-to guides:', `${site}help.html`, '',
          'If you’d like to try it yourself, it’s free with one van:', `${site}#pricing`, '', 'Reply to this email any time.', '', 'Turas Lúbtha'].join('\n'),
      };
    }
    app.locals.demoReplyText = demoReplyText;
    function demoReply(d) {
      if (getSettings().demo_autoreply === '0' || !mailer.configured) return false;
      if (bizzes.demos.repliedSince(d.email, new Date(Date.now() - 86400000).toISOString())) return false;
      bizzes.demos.markReplied(d.id); const m = demoReplyText(d);
      mailer.send({ to: d.email, subject: m.subject, text: m.text })
        .then(() => { try { bizzes.logEmail({ slug: '', kind: 'demo_reply', to: d.email, subject: m.subject }); } catch { /* fine */ } })
        .catch((e) => console.error(new Date().toLocaleString(), `[email] Demo reply failed: ${e.message}`));
      return true;
    }
    // Still not marked contacted a day later: one reminder to the owner.
    function demoWaitTick(at = Date.now()) {
      if (!mailer.configured) return [];
      const list = bizzes.demos.waiting(new Date(at - 86400000).toISOString(), new Date(at - 7 * 86400000).toISOString());
      if (!list.length) return [];
      bizzes.demos.markReminded(list.map((d) => d.id));
      const base = String(getSettings().link_base || opts.publicUrl || getSettings().site_url || publicBase || '').trim().replace(/\/+$/, '');
      const subject = list.length === 1 ? `Still waiting: ${list[0].business} asked for a demo` : `${list.length} demo requests are still waiting`;
      const text = [list.length === 1 ? 'This demo request hasn’t been marked contacted yet:' : 'These demo requests haven’t been marked contacted yet:', '',
        ...list.flatMap((d) => [`• ${d.name} at ${d.business}${d.vans ? ` (${d.vans} vans)` : ''}`, `  ${d.email}${d.phone ? ` · ${d.phone}` : ''}${d.best_time ? ` · best time: ${d.best_time}` : ''}`, `  Asked ${new Date(d.created_at).toLocaleString('en-US', { timeZone: tz(), weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`, '']),
        ...(base ? [`Mark them contacted on Server → Messages & demos: ${base}/admin#server`, ''] : []), 'You get this once per request.', 'Turas Lúbtha'].join('\n');
      const to = q("SELECT email FROM users WHERE owner = 1 AND role = 'admin' AND active = 1 AND email LIKE '%@%'").all().map((u) => u.email);
      for (const addr of to) mailer.send({ to: addr, subject, text }).then(() => { try { bizzes.logEmail({ slug: '', kind: 'demo_wait', to: addr, subject }); } catch { /* fine */ } }).catch((e) => console.error(new Date().toLocaleString(), `[email] Demo reminder failed: ${e.message}`));
      return list.map((d) => d.id);
    }
    app.locals.demoWaitTick = demoWaitTick;
    // One click: email the person a sign-up link with their business, email and vans filled in (and mark them contacted).
    function demoStartLink(d) {
      const p = new URLSearchParams({ start: '1', biz: d.business, email: d.email, ...(d.vans ? { vans: d.vans } : {}) });
      return `https://${bizDomain}/${d.lang === 'es' ? 'es/' : ''}?${p}#pricing`;
    }
    function demoStartText(d, link) {
      const es = d.lang === 'es'; const first = String(d.name || '').trim().split(/\s+/)[0] || (es ? 'hola' : 'there');
      return es ? { subject: `Su shuttle de ${d.business}, listo para empezar`,
        text: [`Hola, ${first}:`, '', `Le dejamos todo listo para ${d.business}. Este enlace abre el registro con su negocio y su correo ya escritos:`, link, '',
          'Elija lo que necesita (puede cambiarlo cuando quiera) y en unos minutos tendrá su shuttle funcionando. Con una camioneta es gratis.', '', 'Si tiene preguntas, responda a este correo.', '', 'Turas Lúbtha'].join('\n') }
        : { subject: `Your shuttle for ${d.business}, ready to start`,
          text: [`Hi ${first},`, '', `We've set things up for ${d.business}. This link opens sign-up with your business and email already filled in:`, link, '',
            'Pick what you need (you can change it any time) and your shuttle will be running in a few minutes. One van is free.', '', 'Questions? Just reply to this email.', '', 'Turas Lúbtha'].join('\n') };
    }
    app.post('/api/server/demos/:id/start', requireRole('admin'), async (req, res) => {
      const d = bizzes.demos.get(Number(req.params.id)); if (!d) return bad(res, 'Request not found.', 404);
      const link = demoStartLink(d);
      if (!mailer.configured) return bad(res, 'Email isn’t set up yet (Settings → Phone & email).');
      const m = demoStartText(d, link);
      try { await mailer.send({ to: d.email, subject: m.subject, text: m.text }, { timeoutMs: 15000 }); } catch (e) { return bad(res, `Sending failed: ${e.message}`, 502); }
      try { bizzes.logEmail({ slug: '', kind: 'demo_start', to: d.email, subject: m.subject }); } catch { /* fine */ }
      bizzes.demos.markStarted(d.id); bizzes.demos.setStatus(d.id, 'contacted');
      res.json({ ok: true, to: d.email, link });
    });
    app.put('/api/server/demos/autoreply', requireRole('admin'), (req, res) => {
      const on = (req.body || {}).on; if (typeof on !== 'boolean') return bad(res, 'Say on: true or on: false.');
      setSetting('demo_autoreply', on ? '1' : '0'); res.json({ on });
    });
    if (jobsHere) setInterval(() => { if (gone()) return; try { demoWaitTick(); } catch (e) { console.error('Demo reminder failed:', e.message); } }, 600000).unref();
  }
  // ---------- Licenses: businesses on their own server (Server → Own-server licenses) ----------
  const rel = opts.releases || null;
  const relAvailable = () => !!(rel && bizzes && bizzes.licenses && rel.isGit());
  const installCommand = (req, key) => `curl -fsSL ${siteBase(req)}/api/releases/install.sh | sudo bash -s -- --license ${key} --from ${siteBase(req)}`;
  const relOut = (r) => (r ? { commit: r.commit, version: r.version, date: r.date, size: r.size, built_at: r.built_at } : null);
  app.get('/api/server/licenses', requireRole('admin'), (req, res) => {
    if (!relAvailable()) return res.json({ available: false, licenses: [] });
    res.json({ available: true, latest: relOut(rel.latest()), public_key: rel.publicKey(), licenses: bizzes.licenses.list(), site: siteBase(req) });
  });
  app.post('/api/server/licenses', requireRole('admin'), (req, res) => {
    if (!relAvailable()) return bad(res, 'Licenses need this site to be the one installed with git (the owner’s).');
    const name = str(req.body.name, 120); if (!name) return bad(res, 'Type the business’s name.');
    const made = bizzes.licenses.create(name, str(req.body.note, 300));
    res.status(201).json({ ...made, install: installCommand(req, made.key) });
  });
  app.post('/api/server/licenses/:id', requireRole('admin'), (req, res) => {
    if (!relAvailable()) return bad(res, 'Licenses aren’t available here.');
    if (!bizzes.licenses.setActive(Number(req.params.id), !!req.body.active)) return bad(res, 'Not found.', 404);
    res.json({ license: bizzes.licenses.get(Number(req.params.id)) });
  });
  app.delete('/api/server/licenses/:id', requireRole('admin'), (req, res) => {
    if (!relAvailable()) return bad(res, 'Licenses aren’t available here.');
    if (!bizzes.licenses.remove(Number(req.params.id))) return bad(res, 'Not found.', 404);
    res.json({ ok: true });
  });
  // ---------- Takeover: a free backup server that runs the shuttle when this PC can't ----------
  // See src/takeover.js. Set up here: a Cloudflare key makes the backup's tunnel and addresses,
  // then a one-line command (with a license and a one-time code) installs the backup server.
  const tkDir = opts.takeoverDir || dataDir;
  const tkFetch = opts.takeoverFetch || fetch;
  const tkRaw = () => (tkDir && (() => { try { return JSON.parse(fs.readFileSync(path.join(tkDir, takeover.CONFIG), 'utf8')); } catch { return null; } })()) || null;
  const tkSave = (raw) => takeover.saveConfig(tkDir, raw);
  async function tkStatus() {
    const raw = tkRaw(); const c = tkDir ? takeover.loadConfig(tkDir) : null;
    const out = { available: !!tkDir && relAvailable(), set_up: !!(c && takeover.ready({ ...c, on: true })), on: !!(c && c.on), auto_handback: c ? c.auto_handback : true,
      home: c && c.home.name, cloud: c && c.cloud.name, domain: bizDomain, warnings: (raw && raw.warnings) || [], backup: null,
      join: raw && raw.join ? { expires: raw.join.expires, used: raw.join.used || null } : null };
    if (out.set_up && c.cloud.url) {
      try {
        const r = await tkFetch(`${c.cloud.url}/_takeover/status`, { signal: AbortSignal.timeout(5000) });
        out.backup = r.ok ? await r.json() : { error: `It answered ${r.status}${r.status === 530 || r.status === 502 ? ' (not installed or not running yet)' : ''}.` };
      } catch (e) { out.backup = { error: `Couldn't reach it (${e.message}).` }; }
    }
    return out;
  }
  const needTk = (res) => { if (!tkDir || !relAvailable()) { bad(res, 'The backup server is set up from the owner’s shuttle PC (the one installed with git).'); return false; } return true; };
  app.get('/api/server/takeover', requireRole('admin'), async (req, res) => { if (!needTk(res)) return; res.json(await tkStatus()); });
  app.post('/api/server/takeover/setup', requireRole('admin'), async (req, res) => {
    if (!needTk(res)) return;
    const token = str(req.body.token, 200).trim();
    if (!/^[A-Za-z0-9_-]{30,200}$/.test(token)) return bad(res, 'Paste the Cloudflare API token (a long code of letters and numbers).');
    let made;
    try { made = await takeover.setupCloudflare({ token, domain: bizDomain, fetchImpl: tkFetch }); }
    catch (e) { return bad(res, e.message, 502); }
    const old = tkRaw() || {};
    tkSave({ ...old, on: true, me: 'home', key: old.key || crypto.randomBytes(24).toString('hex'), cf_token: token,
      zone: made.zone, zone_id: made.zone_id, public_name: made.public_name, home: made.home, cloud: made.cloud,
      cloud_tunnel_token: made.cloud_tunnel_token, warnings: made.warnings, auto_handback: old.auto_handback !== false,
      down_after_min: old.down_after_min || 3, back_after_min: old.back_after_min || 10 });
    res.json(await tkStatus());
  });
  // The command for the backup server: a license (for its updates) and a code good for an hour.
  app.post('/api/server/takeover/install', requireRole('admin'), (req, res) => {
    if (!needTk(res)) return;
    const raw = tkRaw();
    if (!raw || !raw.cloud_tunnel_token) return bad(res, 'Connect Cloudflare first (step 1).');
    if (raw.license_id) bizzes.licenses.remove(raw.license_id); // one license for the backup, the newest
    const lic = bizzes.licenses.create('Backup server (takeover)', 'Made by the takeover setup on the Server page.');
    const code = crypto.randomBytes(9).toString('base64url');
    tkSave({ ...raw, license_id: lic.license.id, join: { hash: crypto.createHash('sha256').update(code).digest('hex'), expires: new Date(Date.now() + 3600000).toISOString() } });
    res.json({ command: `curl -fsSL ${siteBase(req)}/api/releases/install.sh | sudo bash -s -- --license ${lic.key} --from ${siteBase(req)} --takeover ${code}`, expires_in_min: 60 });
  });
  app.put('/api/server/takeover', requireRole('admin'), async (req, res) => {
    if (!needTk(res)) return;
    const raw = tkRaw(); if (!raw) return bad(res, 'Set it up first.');
    if (req.body.on != null) raw.on = !!req.body.on;
    if (req.body.auto_handback != null) raw.auto_handback = !!req.body.auto_handback;
    tkSave(raw); res.json(await tkStatus());
  });

  app.post('/api/server/releases/build', requireRole('admin'), async (req, res) => {
    if (!relAvailable()) return bad(res, 'Releases are made on the git install only.');
    try { res.json({ latest: relOut(await rel.build()) }); } catch (e) { bad(res, `Couldn't make the release: ${e.message}`); }
  });

  // ---------- Messages to Turas Lúbtha (Server → Messages from businesses) ----------
  const SUPPORT_HOOK_RE = /^https:\/\/((ptb|canary)\.)?discord(app)?\.com\/api\/webhooks\/\d+\/[\w-]+$/;
  // ping: a Discord user ID (digits), "role:<id>", "here" or "everyone".
  function pingOf(ping) {
    const p = String(ping || '').trim();
    if (/^\d{15,22}$/.test(p)) return { content: `<@${p}>`, allowed: { users: [p] } };
    const r = /^role:(\d{15,22})$/.exec(p); if (r) return { content: `<@&${r[1]}>`, allowed: { roles: [r[1]] } };
    if (p === 'here' || p === 'everyone') return { content: `@${p}`, allowed: { parse: ['everyone'] } };
    return { content: '', allowed: { parse: [] } };
  }
  async function supportToDiscord(m, cfg) {
    const ping = pingOf(cfg.ping);
    const [title, color] = KINDS[m.kind] || KINDS.help;
    const body = {
      username: 'Turas Lúbtha', content: ping.content ? `${ping.content} New message from ${m.business}` : `New message from ${m.business}`, allowed_mentions: ping.allowed,
      embeds: [{ title: `${title} · ${m.business}`.slice(0, 250), description: String(m.message).slice(0, 3900), color, timestamp: new Date().toISOString(),
        fields: [{ name: 'From', value: `${m.from_name} (${m.from_role})`.slice(0, 200), inline: true }, { name: 'Email', value: m.from_email || '—', inline: true },
          ...(m.slug ? [{ name: 'Business', value: `/${m.slug}`, inline: true }] : []), ...(m.page ? [{ name: 'Page', value: m.page.slice(0, 200), inline: true }] : [])],
        footer: { text: 'Reply by email, or open the business from Server → Businesses' } }],
    };
    const r = await (opts.discordFetch || fetch)(cfg.webhook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`Discord answered ${r.status}`);
  }
  if (bizzes && bizzes.support && !hosted) {
    bizzes.support.onNew((m) => {
      const cfg = bizzes.support.config(); const went = [];
      const owners = q("SELECT * FROM users WHERE owner = 1 AND role = 'admin' AND active = 1").all();
      quietly(push.notifyUsers(owners.map((u) => u.id), { title: `💬 ${m.business}`, body: `${m.from_name}: ${String(m.message).slice(0, 120)}`, tag: `support-${m.id}`, url: '/admin#server' }));
      const jobs = [];
      if (cfg.webhook) jobs.push(supportToDiscord(m, cfg).then(() => went.push('Discord')).catch((e) => went.push(`Discord failed: ${e.message}`)));
      if (cfg.email && mailer.configured) {
        for (const u of owners) {
          jobs.push(mailer.send({ to: u.email, subject: `${m.business}: ${(KINDS[m.kind] || KINDS.help)[0].replace(/^\S+\s/, '')}`,
            text: `${m.from_name} (${m.from_role}) at ${m.business} wrote:\n\n${m.message}\n\n${m.from_email ? `Reply to this email to answer them (${m.from_email}).\n` : ''}See every message on the Server page.` })
            .then(() => { if (!went.includes('email')) went.push('email'); }).catch((e) => went.push(`email failed: ${e.message}`)));
        }
      }
      Promise.all(jobs).then(() => bizzes.support.markSent(m.id, went.join(', ') || 'Server page only')).catch(() => {});
    });
  }
  // ---------- Site-down watch: own-server businesses that stop checking in ----------
  // Licensed servers check for updates every 5 minutes. If one is quiet for 20, the owner hears about
  // it (phone notice, email, Discord) and so does the business's contact (email and text), once;
  // and again when it's back. Runs on the owner's server only.
  const DOWN_AFTER_MIN = 20;
  async function licenseAlert(l, up) {
    const when = new Date(l.last_seen).toLocaleString('en-US', { timeZone: tz(), month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const title = up ? `✅ ${l.name}'s shuttle site is back` : `🔴 ${l.name}'s shuttle site looks down`;
    const body = up ? `It checked in again at ${when}.` : `Its server hasn't checked in since ${when}. It may be off, asleep or offline.`;
    const owners = q("SELECT * FROM users WHERE owner = 1 AND role = 'admin' AND active = 1").all();
    const went = [];
    quietly(push.notifyUsers(owners.map((u) => u.id), { title, body, tag: `license-${l.id}`, url: '/admin#server' }));
    const jobs = [];
    if (mailer.configured) {
      const to = [...new Set([...owners.map((u) => u.email), l.alert_email].filter(Boolean))];
      const advice = up ? '' : '\n\nWorth checking: is the computer on and awake, is it online, and is the Turas Lúbtha service running? Restarting the computer fixes most of these.';
      for (const addr of to) jobs.push(mailer.send({ to: addr, subject: title.replace(/^\S+\s/, ''), text: `${body}${advice}\n\nTuras Lúbtha` }).then(() => went.push(`email ${addr}`)).catch((e) => went.push(`email failed: ${e.message}`)));
    }
    const phone = toE164(l.alert_phone || '');
    if (phone && sms.configured) jobs.push(Promise.resolve().then(() => sms.send(phone, `Turas Lúbtha: ${title.replace(/^\S+\s/, '')}. ${body}`)).then(() => went.push('text')).catch((e) => went.push(`text failed: ${e.message}`)));
    const cfg = bizzes.support && bizzes.support.config();
    if (cfg && cfg.webhook) {
      jobs.push((opts.discordFetch || fetch)(cfg.webhook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(8000),
        body: JSON.stringify({ content: cfg.ping && !up ? (/^\d+$/.test(cfg.ping) ? `<@${cfg.ping}>` : cfg.ping.startsWith('role:') ? `<@&${cfg.ping.slice(5)}>` : `@${cfg.ping}`) : '', embeds: [{ title, description: body, color: up ? 0x15803d : 0xb91c1c, timestamp: new Date().toISOString() }] }) })
        .then((r) => { if (!r.ok) throw new Error(`Discord answered ${r.status}`); went.push('Discord'); }).catch((e) => went.push(`Discord failed: ${e.message}`)));
    }
    await Promise.all(jobs);
    return went;
  }
  async function licenseWatch(at = Date.now()) {
    if (!relAvailable()) return { down: [], back: [] };
    const out = { down: [], back: [] };
    for (const l of bizzes.licenses.back()) { bizzes.licenses.setDown(l.id, null); out.back.push({ id: l.id, name: l.name, sent: await licenseAlert(l, true) }); }
    for (const l of bizzes.licenses.quiet(new Date(at - DOWN_AFTER_MIN * 60000).toISOString())) {
      bizzes.licenses.setDown(l.id, l.last_seen); // quiet since: any check-in after this means it's back
      out.down.push({ id: l.id, name: l.name, sent: await licenseAlert(l, false) });
    }
    return out;
  }
  app.locals.licenseWatch = licenseWatch;
  if (jobsHere && !hosted && bizzes && bizzes.licenses) {
    setInterval(() => { licenseWatch().catch((e) => console.error('Site-down watch failed:', e.message)); }, 5 * 60000).unref();
  }
  app.put('/api/server/licenses/:id/contact', requireRole('admin'), (req, res) => {
    if (!relAvailable()) return bad(res, 'Licenses aren’t available on this server.');
    const email = str(req.body.email, 200) || null; const phone = str(req.body.phone, 40) || null;
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return bad(res, 'That email address doesn’t look right.');
    if (phone && !toE164(phone)) return bad(res, 'That phone number doesn’t look right.');
    if (!bizzes.licenses.setContact(Number(req.params.id), { email, phone })) return bad(res, 'Not found.', 404);
    res.json({ license: bizzes.licenses.get(Number(req.params.id)) });
  });
  const needSupport = (res) => { if (!bizzes || !bizzes.support) { bad(res, 'Messages aren’t available on this site.'); return false; } return true; };
  const supportCfgOut = () => { const c = bizzes.support.config(); return { webhook_set: !!c.webhook, webhook_hint: c.webhook ? `…/${c.webhook.split('/').pop().slice(-4)}` : null, ping: c.ping, invite: c.invite, email: c.email !== false, email_ready: !!mailer.configured }; };
  app.get('/api/server/support', requireRole('admin'), (req, res) => {
    if (!bizzes || !bizzes.support) return res.json({ available: false, messages: [], new: 0 });
    res.json({ available: true, config: supportCfgOut(), messages: bizzes.support.list(), new: bizzes.support.countNew() });
  });
  app.put('/api/server/support/config', requireRole('admin'), (req, res) => {
    if (!needSupport(res)) return;
    const b = req.body || {}; const next = {};
    if (b.remove_webhook) next.webhook = '';
    else if (b.webhook !== undefined && String(b.webhook).trim()) {
      const h = String(b.webhook).trim(); if (!SUPPORT_HOOK_RE.test(h)) return bad(res, 'Paste a Discord webhook link (it starts with https://discord.com/api/webhooks/).');
      next.webhook = h;
    }
    if (b.ping !== undefined) {
      const p = String(b.ping || '').trim();
      if (p && !/^(\d{15,22}|role:\d{15,22}|here|everyone)$/.test(p)) return bad(res, 'Ping: your Discord user ID (a long number), role:<role ID>, here, everyone, or leave it empty.');
      next.ping = p;
    }
    if (b.invite !== undefined) {
      const v = String(b.invite || '').trim();
      if (v && !/^https:\/\/(discord\.gg|(www\.)?discord\.com\/invite)\/[\w-]+$/.test(v)) return bad(res, 'Use a Discord invite link like https://discord.gg/abc123.');
      next.invite = v;
    }
    if (b.email !== undefined) next.email = !!b.email;
    bizzes.support.setConfig(next);
    res.json({ config: supportCfgOut() });
  });
  app.post('/api/server/support/test', requireRole('admin'), async (req, res) => {
    if (!needSupport(res)) return;
    const cfg = bizzes.support.config(); if (!cfg.webhook) return bad(res, 'Add your Discord webhook first.');
    try { await supportToDiscord({ business: 'Turas Lúbtha (test)', from_name: req.user.name, from_role: 'Owner', from_email: '', kind: 'help', message: 'Test message: messages from businesses will show up here.' }, cfg); res.json({ ok: true }); }
    catch (e) { bad(res, `Couldn't post to Discord: ${e.message}`); }
  });
  app.post('/api/server/support/:id', requireRole('admin'), (req, res) => {
    if (!needSupport(res)) return;
    const status = req.body && req.body.status === 'done' ? 'done' : 'new';
    if (!bizzes.support.setStatus(Number(req.params.id), status)) return bad(res, 'Not found.', 404);
    res.json({ ok: true });
  });
  app.delete('/api/server/support/:id', requireRole('admin'), (req, res) => {
    if (!needSupport(res)) return;
    if (!bizzes.support.remove(Number(req.params.id))) return bad(res, 'Not found.', 404);
    res.json({ ok: true });
  });
  const needDemos = (res) => { if (!bizzes || !bizzes.demos) { bad(res, 'Demo requests aren’t available on this site.'); return false; } return true; };
  app.get('/api/server/demos', requireRole('admin'), (req, res) => {
    if (!bizzes || !bizzes.demos) return res.json({ available: false, demos: [], new: 0 });
    res.json({ available: true, demos: bizzes.demos.list(), new: bizzes.demos.countNew(), autoreply: getSettings().demo_autoreply !== '0', email_ready: !!mailer.configured, reply_preview: app.locals.demoReplyText ? app.locals.demoReplyText({ name: 'Sam Lee', business: 'Your business', best_time: '' }) : null });
  });
  app.post('/api/server/demos/:id', requireRole('admin'), (req, res) => {
    if (!needDemos(res)) return;
    const status = req.body && req.body.status === 'new' ? 'new' : 'contacted';
    if (!bizzes.demos.setStatus(Number(req.params.id), status)) return bad(res, 'Request not found.', 404);
    res.json({ ok: true });
  });
  app.delete('/api/server/demos/:id', requireRole('admin'), (req, res) => {
    if (!needDemos(res)) return;
    if (!bizzes.demos.remove(Number(req.params.id))) return bad(res, 'Request not found.', 404);
    res.json({ ok: true });
  });

  // This shuttle's own Turas Lúbtha name (yourname.turaslubtha.com). Its old address keeps working.
  const homeInfo = () => {
    const slug = bizzes.getMeta('home_slug');
    const url = slug ? `https://${bizDomain}/${slug}` : '';
    const siteUrl = (getSettings().site_url || '').replace(/\/+$/, '');
    const oldHost = bizzes.getMeta('home_host');
    const { peopleIn } = require('./businesses');
    return { slug, url, links_use_it: !!url && siteUrl === url, old_url: oldHost ? `https://${oldHost}` : '', people: peopleIn(db) };
  };
  app.post('/api/server/businesses/home', requireRole('admin'), (req, res) => {
    if (!bizzes) return bad(res, 'Hosting other businesses isn’t turned on for this site.');
    const { checkName } = require('./businesses');
    const c = checkName(req.body && req.body.slug);
    if (c.error) return bad(res, c.error);
    if (bizzes.row(c.slug)) return bad(res, `${c.slug} is already a business on this PC. Choose another.`);
    const before = homeInfo();
    bizzes.setMeta('home_slug', c.slug);
    // New links were using the old name: move them to the new one.
    if (before.links_use_it) setSetting('site_url', `https://${bizDomain}/${c.slug}`);
    console.log(new Date().toLocaleString(), `[businesses] This shuttle is now also at ${bizDomain}/${c.slug} (set by ${req.user.email}).`);
    res.json({ home: homeInfo() });
  });
  app.post('/api/server/businesses/home/links', requireRole('admin'), (req, res) => {
    if (!bizzes) return bad(res, 'Hosting other businesses isn’t turned on for this site.');
    const h = homeInfo();
    if (req.body && req.body.use) {
      if (!h.url) return bad(res, 'Choose this shuttle’s Turas Lúbtha name first.');
      setSetting('site_url', h.url);
    } else if (h.old_url) setSetting('site_url', h.old_url);
    else q("DELETE FROM settings WHERE key = 'site_url'").run();
    console.log(new Date().toLocaleString(), `[businesses] New links and QR codes now use ${getSettings().site_url || 'the address they are opened from'} (set by ${req.user.email}).`);
    res.json({ home: homeInfo() });
  });

  // Features and limits for one business (the owner's plan for it). Takes effect right away.
  app.post('/api/server/businesses/:slug/plan', requireRole('admin'), (req, res) => {
    if (!bizzes) return bad(res, 'Hosting other businesses isn’t turned on for this site.');
    const slug = String(req.params.slug);
    if (!bizzes.row(slug)) return bad(res, 'Business not found.', 404);
    const p = bizzes.setPlan(slug, req.body || {});
    console.log(new Date().toLocaleString(), `[businesses] ${slug}: features and limits changed by ${req.user.email}.`);
    res.json({ business: bizOut(req, bizzes.details(slug)), plan: p });
  });
  // Open a business as the owner: a one-time pass in as its hidden "Turas Lúbtha support" manager.
  app.post('/api/server/businesses/:slug/visit', requireRole('admin'), (req, res) => {
    if (!bizzes) return bad(res, 'Hosting other businesses isn’t turned on for this site.');
    const slug = String(req.params.slug);
    const b = bizzes.row(slug);
    if (!b) return bad(res, 'Business not found.', 404);
    if (!bizzes.details(slug).setup_done) return bad(res, 'This business hasn’t finished setup yet. Send its owner the setup link first.');
    const token = bizzes.visit(slug);
    console.log(new Date().toLocaleString(), `[businesses] ${req.user.email} opened ${slug} as Turas Lúbtha support.`);
    res.json({ url: `${bizUrl(req, slug)}/auth/handoff?t=${encodeURIComponent(token)}` });
  });
  app.get('/api/server/plan-options', requireRole('admin'), (req, res) => {
    const { FEATURES, LIMITS, PLAN_PRESETS, ADDONS, MAX_KIOSKS, CATEGORIES, DEPENDS } = require('./businesses');
    const pr = bizzes ? bizzes.pricing() : null;
    res.json({ features: FEATURES.filter(([key]) => !ADDONS.includes(key)).map(([key, label, note, category]) => ({ key, label, note, category, part_of: DEPENDS[key] || null })), categories: CATEGORIES.map(([key, label]) => ({ key, label })), limits: LIMITS.map(([key, label]) => ({ key, label })), max_kiosks: MAX_KIOSKS,
      presets: PLAN_PRESETS.map((p) => ({ key: p.key, name: p.name, blurb: p.blurb, price: pr ? pr.prices[p.key] : p.price, features: p.features, limits: p.limits, kiosks: p.kiosks || 0, parts: p.parts || 'off' })),
      pricing: pr });
  });
  // Plan prices shown on the website (owner only).
  app.put('/api/server/pricing', requireRole('admin'), (req, res) => {
    if (!req.user.owner) return bad(res, 'Only the owner can change prices.', 403);
    if (!bizzes) return bad(res, 'Hosting other businesses isn’t turned on for this site.');
    res.json({ pricing: bizzes.setPricing(req.body || {}) });
  });

  // ---------- payments (Stripe) and build-your-plan prices: the owner ----------
  app.get('/api/server/billing', requireRole('admin'), (req, res) => {
    if (!bizzes || !bizzes.billing) return res.json({ available: false });
    const { PAID, QUICK } = require('./pricing');
    res.json({ available: true, config: bizzes.billing.config(), prices: bizzes.billing.prices(), paid: PAID.map(([key, name]) => ({ key, name })), quick: QUICK,
      webhook_url: `${siteBase(req)}/api/stripe/webhook`, events: ['checkout.session.completed', 'customer.subscription.updated', 'customer.subscription.deleted', 'invoice.paid', 'invoice.payment_failed'] });
  });
  app.put('/api/server/billing', requireRole('admin'), (req, res) => {
    if (!req.user.owner) return bad(res, 'Only the owner can change payment settings.', 403);
    if (!bizzes || !bizzes.billing) return bad(res, 'Hosting other businesses isn’t turned on for this site.');
    const r = bizzes.billing.setConfig(req.body || {}); if (r.error) return bad(res, r.error);
    console.log(new Date().toLocaleString(), `[billing] Stripe keys changed by ${req.user.email}.`);
    res.json(r);
  });
  app.post('/api/server/billing/test', requireRole('admin'), async (req, res) => {
    if (!bizzes || !bizzes.billing) return bad(res, 'Hosting other businesses isn’t turned on for this site.');
    try { res.json(await bizzes.billing.test()); } catch (e) { bad(res, e.message); }
  });
  // Bill a business (e.g. a dealer group) by emailed invoice, net terms, instead of a card.
  app.post('/api/server/businesses/:slug/invoice', requireRole('admin'), async (req, res) => {
    if (!req.user.owner) return bad(res, 'Only the owner can change how a business pays.', 403);
    if (!bizzes || !bizzes.billing) return bad(res, 'Hosting other businesses isn’t turned on for this site.');
    const slug = String(req.params.slug); if (!bizzes.row(slug)) return bad(res, 'Business not found.', 404);
    try {
      const r = await bizzes.billing.billByInvoice(slug, req.body || {}); if (r.error) return bad(res, r.error);
      console.log(new Date().toLocaleString(), `[billing] ${slug} set to pay by invoice by ${req.user.email}.`);
      res.json({ ...r, business: bizOut(req, bizzes.details(slug)) });
    } catch (e) { bad(res, e.message); }
  });
  app.post('/api/server/billing/quote', requireRole('admin'), (req, res) => {
    if (!bizzes || !bizzes.billing) return bad(res, 'Hosting other businesses isn’t turned on for this site.');
    res.json({ quote: bizzes.billing.quote((req.body || {}).choice) });
  });

  app.post('/api/server/businesses/:slug/pause', requireRole('admin'), (req, res) => {
    if (!bizzes) return bad(res, 'Hosting other businesses isn’t turned on for this site.');
    const paused = !!(req.body && req.body.paused);
    if (!bizzes.setPaused(String(req.params.slug), paused)) return bad(res, 'Business not found.', 404);
    bus.publish('businesses-changed');
    console.log(new Date().toLocaleString(), `[businesses] ${req.params.slug} ${paused ? 'paused' : 'turned back on'} by ${req.user.email}.`);
    res.json({ business: bizOut(req, bizzes.details(String(req.params.slug))) });
  });

  // Delete a business: type its web name to confirm. Its files are kept 30 days in data/deleted.
  app.delete('/api/server/businesses/:slug', requireRole('admin'), (req, res) => {
    if (!bizzes) return bad(res, 'Hosting other businesses isn’t turned on for this site.');
    const slug = String(req.params.slug);
    if (!bizzes.row(slug)) return bad(res, 'Business not found.', 404);
    if (String((req.body && req.body.confirm) || '').trim().toLowerCase() !== slug) return bad(res, `Type ${slug} to confirm.`);
    const r = bizzes.remove(slug);
    if (r.error) return bad(res, r.error);
    bus.publish('businesses-changed');
    if (bizzes.finishDeletesSoon) bizzes.finishDeletesSoon(); else setTimeout(() => { try { bizzes.finishDeletes(); } catch { /* next start */ } }, 3000).unref();
    console.log(new Date().toLocaleString(), `[businesses] ${slug} deleted by ${req.user.email}. Kept 30 days in ${r.kept_as}.`);
    res.json({ ok: true, kept_as: r.kept_as });
  });

  app.get('/api/server/status', requireRole('admin'), async (req, res) => {
    const u = await updaterState();
    const b = opts.backups;
    const backups = b ? b.list() : [];
    const parts = await allStats();
    res.json({
      ...mergeSnapshots(parts),
      traffic_types: TRAFFIC_TYPES,
      // Names for the "By business" list ('' is this PC's own shuttle).
      business_names: Object.fromEntries([['', 'This shuttle'], ...(bizzes ? bizzes.list().map((b) => [b.slug, b.name]) : [])]),
      cores: await coresInfo(parts),
      supervised: !!opts.supervised,
      can_restart: !!opts.restart,
      version: { app: APP_VERSION, version: u.version || null, version_date: u.versionDate || null, auto_update: !!u.enabled, reason: u.reason || null, last_check: u.lastCheck || null, last_error: u.lastError || null, checking: !!u.checking },
      database: { size_mb: Math.round(((fileSize(opts.dbFile) + fileSize(`${opts.dbFile}-wal`)) / 1048576) * 10) / 10, file: opts.dbFile || null },
      disk: diskFree(),
      shuttle: {
        open_rides: q("SELECT COUNT(*) AS n FROM rides WHERE status IN ('requested','assigned','en_route','onboard')").get().n,
        drivers_on_duty: q('SELECT COUNT(*) AS n FROM users WHERE on_duty = 1').get().n,
        signed_in_devices: q('SELECT COUNT(*) AS n FROM sessions WHERE expires_at > ?').get(now()).n,
      },
      log_counts: await fromPrimary('logcounts', null, () => logbook.counts()),
      backups: b ? {
        count: backups.length, total_mb: Math.round((b.totalSize() / 1048576) * 10) / 10,
        last_daily: backups.find((x) => x.kind === 'daily')?.made_at || null, time: getSettings().backup_time || '', pending_restore: b.pendingRestore(),
      } : null,
      public_url: publicBase,
    });
  });

  // ---------- health emails: the owner hears when something on this PC needs a look (src/health.js) ----------
  if (!hosted) {
    const health = require('./health');
    const ownerEmails = () => {
      const o = q("SELECT email FROM users WHERE owner = 1 AND role = 'admin' AND active = 1 AND email LIKE '%@%'").all().map((u) => u.email);
      return o.length ? o : q("SELECT email FROM users WHERE role = 'admin' AND active = 1 AND COALESCE(support, 0) = 0 AND email LIKE '%@%'").all().map((u) => u.email);
    };
    const snapshot = () => {
      const s = getSettings(); const b = opts.backups; let lastDaily = null;
      try { lastDaily = b ? (b.list().find((x) => x.kind === 'daily') || {}).made_at || null : null; } catch { /* no backups folder */ }
      const errs = logbook.recent({ level: 'error', limit: 1 });
      return { tz: tz(), backupTime: b && /^\d{2}:\d{2}$/.test(String(s.backup_time || '').trim()) ? s.backup_time.trim() : '', lastDaily, backupCheck: lastCheck(),
        places: (() => { try { return placesList(); } catch { return []; } })(), disk: diskFree(),
        updater: opts.updater ? opts.updater.state : null, errorsLastHour: logbook.counts(3600000).error, lastError: errs.length ? errs[errs.length - 1].text : '' };
    };
    const healthLink = () => { const base = String(getSettings().link_base || opts.publicUrl || getSettings().site_url || publicBase || '').trim().replace(/\/+$/, ''); return base ? `${base}/admin#server` : ''; };
    let healthSent = null; // (kept in settings too, so a restart doesn't email again)
    function healthTick(at = Date.now()) {
      const s = getSettings(); const list = health.problems(snapshot(), at);
      if (healthSent == null) { try { healthSent = JSON.parse(s.health_sent || '{}') || {}; } catch { healthSent = {}; } }
      const d = health.due(list, healthSent, at);
      const changed = JSON.stringify(d.sent) !== JSON.stringify(healthSent);
      if (s.health_email === '0' || !mailer.configured) { // off: forget what was fixed, but don't count anything as sent
        const kept = Object.fromEntries(list.filter((p) => healthSent[p.key]).map((p) => [p.key, healthSent[p.key]]));
        if (JSON.stringify(kept) !== JSON.stringify(healthSent)) { healthSent = kept; setSetting('health_sent', JSON.stringify(kept)); }
        return { problems: list, sent: [] };
      }
      healthSent = d.sent; if (changed) setSetting('health_sent', JSON.stringify(d.sent));
      if (!d.now.length) return { problems: list, sent: [] };
      const m = health.email(d.now, { link: healthLink(), all: list }); const to = ownerEmails();
      for (const addr of to) {
        mailer.send({ to: addr, subject: m.subject, text: m.text })
          .then(() => { if (bizzes) try { bizzes.logEmail({ slug: '', kind: 'health', to: addr, subject: m.subject }); } catch { /* fine */ } })
          .catch((e) => console.error(new Date().toLocaleString(), `[health] Emailing ${addr} failed: ${e.message}`));
      }
      return { problems: list, sent: d.now.map((p) => p.key), to };
    }
    app.locals.healthTick = healthTick;
    app.get('/api/server/health-email', requireRole('admin'), (req, res) => {
      const s = getSettings(); res.json({ on: s.health_email !== '0', email_ready: !!mailer.configured, to: ownerEmails(), problems: health.problems(snapshot()) });
    });
    app.put('/api/server/health-email', requireRole('admin'), (req, res) => {
      const on = (req.body || {}).on; if (typeof on !== 'boolean') return bad(res, 'Say on: true or on: false.');
      setSetting('health_email', on ? '1' : '0'); res.json({ on });
    });
    if (jobsHere) setInterval(() => { if (gone()) return; try { healthTick(); } catch (e) { console.error('Health check failed:', e.message); } }, 600000).unref();
  }

  // Can the outside world reach us, and can we reach the services we use? (cached a minute)
  let checksCache = null;
  app.get('/api/server/checks', requireRole('admin'), async (req, res) => {
    if (checksCache && Date.now() - checksCache.at < 60000 && !req.query.fresh) return res.json(checksCache.data);
    const timed = async (fn) => {
      const t0 = Date.now();
      try { const note = await fn(); return { ok: true, ms: Date.now() - t0, note: note || null }; } catch (e) { return { ok: false, ms: Date.now() - t0, note: e.message }; }
    };
    const dealer = dealerOrigin();
    const [publicSite, routing] = await Promise.all([
      publicBase ? timed(async () => {
        const r = await fetch(`${publicBase}/healthz`, { signal: AbortSignal.timeout(8000) });
        if (!r.ok) throw new Error(`answered ${r.status}`);
        return publicBase;
      }) : Promise.resolve({ ok: null, note: 'Not known yet. It appears after the first visit through your web address, or set PUBLIC_URL in .env.' }),
      opts.router ? timed(async () => { await opts.router.path([dealer, { lat: dealer.lat + 0.01, lng: dealer.lng }]); return 'Real road times available'; })
        : Promise.resolve({ ok: null, note: 'Turned off (ROUTING=off). Routes use estimates.' }),
    ]);
    // cloudflared on this PC (it serves its own status on 127.0.0.1).
    const t = await (opts.tunnelProbe || tunnelKit.probe)();
    const tunnel = t.running
      ? { ok: t.ready, note: t.ready ? `${t.connections} connection${t.connections === 1 ? '' : 's'} to Cloudflare${t.locations.length ? ` through ${t.locations.join(', ')}` : ''}` : 'cloudflared is running but not connected yet', connections: t.connections, locations: t.locations }
      : { ok: null, note: "cloudflared's status isn't visible on this PC (an older version, or it isn't running). Open Shuttle Control on the server PC to check or connect." };
    const database = await timed(async () => {
      const r = q('PRAGMA quick_check').get();
      const v = Object.values(r)[0];
      if (v !== 'ok') throw new Error(String(v));
      return 'No problems found';
    });
    const data = { at: now(), public_site: publicSite, routing, database, tunnel, live_clients: (await allStats()).reduce((n, p) => n + p.live, 0) };
    checksCache = { at: Date.now(), data };
    res.json(data);
  });

  app.get('/api/server/logs', requireRole('admin'), async (req, res) => {
    const want = { after: Number(req.query.after) || 0, level: req.query.level, q: req.query.q, limit: req.query.limit };
    res.json({ lines: await fromPrimary('logs', want, () => logbook.recent(want)),
      files: (opts.logsDir ? createLogbook({ dir: opts.logsDir }).files() : []) });
  });
  app.get('/api/server/logs/file/:day', requireRole('admin'), (req, res) => {
    const p = opts.logsDir && createLogbook({ dir: opts.logsDir }).filePath(req.params.day);
    if (!p) return bad(res, 'No log for that day.', 404);
    res.download(p);
  });

  // Speed test: the page times a few of these. Cloudflare's data center code comes from the CF-Ray header.
  // ---------- page speed on real devices ----------
  // Every page reports how long it took to load (see the end of common.js). Only times,
  // the page (tracking links shortened to /t), the kind of device and network are kept.
  const PERF_PAGES = { '/': '/', '/admin': '/admin', '/advisor': '/advisor', '/desk': '/desk', '/driver': '/driver', '/login': '/login', '/request': '/request' };
  const PERF_PARTS = ['dns', 'connect', 'tls', 'wait', 'download', 'build', 'ready', 'data', 'tiles'];
  app.post('/api/perf', (req, res) => {
    res.status(204).end();
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const p = String(b.page || '');
    const page = PERF_PAGES[p] || (p.startsWith('/t/') ? '/t' : p.startsWith('/reset/') ? '/reset' : null);
    if (!page) return;
    const key = `perf|${clientIp(req)}`;
    if (limits.count(key, 3600000) >= 120) return; // one device can't flood it
    limits.hit(key, 3600000);
    const n = (v) => { const x = Math.round(Number(v)); return Number.isFinite(x) && x >= 0 ? Math.min(x, 600000) : 0; };
    const word = (v, ok) => (ok.includes(String(v)) ? String(v) : '');
    const vals = PERF_PARTS.map((k) => n(b[k]));
    if (!vals[PERF_PARTS.indexOf('ready')]) return;
    q(`INSERT INTO perf (at, page, role, device, net, proto, nav, ${PERF_PARTS.join(', ')}, tiles_n) VALUES (?, ?, ?, ?, ?, ?, ?, ${PERF_PARTS.map(() => '?').join(', ')}, ?)`)
      .run(now(), page, req.user ? req.user.role : 'customer', word(b.device, ['phone', 'computer']), word(b.net, ['slow-2g', '2g', '3g', '4g']),
        word(b.proto, ['h3', 'h2', 'http/1.1']), word(b.type, ['navigate', 'reload', 'back_forward', 'prerender']), ...vals, Math.min(n(b.tiles_n), 500));
  });
  app.get('/api/server/perf', requireRole('admin'), (req, res) => {
    const days = Math.min(Math.max(Number(req.query.days) || 7, 1), 14);
    const rows = q('SELECT * FROM perf WHERE at >= ? ORDER BY at DESC LIMIT 20000').all(new Date(Date.now() - days * 86400000).toISOString());
    const pct = (list, p) => { const v = list.filter((x) => x != null).sort((a, c) => a - c); return v.length ? v[Math.min(v.length - 1, Math.floor(p * v.length))] : null; };
    const sum = (list) => ({ median: pct(list, 0.5), p90: pct(list, 0.9), worst: list.length ? Math.max(...list) : null });
    const fresh = rows.filter((r) => r.dns > 0 || r.connect > 0); // had to look up the address / connect
    const parts = {
      dns: sum(fresh.map((r) => r.dns)), connect: sum(fresh.map((r) => r.connect)), wait: sum(rows.map((r) => r.wait)),
      download: sum(rows.map((r) => r.download)), build: sum(rows.map((r) => r.build)), ready: sum(rows.map((r) => r.ready)),
      data: sum(rows.filter((r) => r.data).map((r) => r.data)), tiles: sum(rows.filter((r) => r.tiles_n).map((r) => r.tiles)),
    };
    const LABEL = { dns: 'Finding the address (DNS)', connect: 'Connecting', wait: 'Waiting for the shuttle PC', download: 'Downloading', build: 'Building the page', data: 'Loading rides and data', tiles: 'Map images' };
    const biggest = (r) => {
      const cand = { dns: r.dns, connect: r.connect, wait: r.wait, download: r.download, build: r.build, data: r.data ? Math.max(0, r.data - r.ready) : 0, tiles: r.tiles_n ? r.tiles : 0 };
      const k = Object.keys(cand).sort((a, c) => cand[c] - cand[a])[0];
      return { part: k, label: LABEL[k], ms: cand[k] };
    };
    const SLOW = 5000;
    const slow = rows.filter((r) => Math.max(r.ready, r.data || 0) >= SLOW).slice(0, 25).map((r) => ({
      at: r.at, page: r.page, role: r.role, device: r.device, net: r.net, proto: r.proto,
      ready: r.ready, data: r.data, dns: r.dns, connect: r.connect, wait: r.wait, download: r.download, tiles: r.tiles, biggest: biggest(r),
    }));
    const blame = {}; for (const s of rows.filter((r) => Math.max(r.ready, r.data || 0) >= SLOW)) { const k = biggest(s).part; blame[k] = (blame[k] || 0) + 1; }
    const byPage = {};
    for (const r of rows) (byPage[r.page] = byPage[r.page] || []).push(r.ready);
    const byDevice = {};
    for (const r of rows) { const k = `${r.device || 'unknown'}${r.net ? ` · ${r.net}` : ''}`; (byDevice[k] = byDevice[k] || []).push(r.ready); }
    res.json({
      days, count: rows.length, slow_ms: SLOW, slow_count: rows.filter((r) => Math.max(r.ready, r.data || 0) >= SLOW).length,
      parts, labels: LABEL, slow, blame,
      pages: Object.entries(byPage).map(([page, v]) => ({ page, count: v.length, ...sum(v) })).sort((a, c) => c.count - a.count),
      devices: Object.entries(byDevice).map(([device, v]) => ({ device, count: v.length, ...sum(v) })).sort((a, c) => c.count - a.count),
    });
  });

  app.get('/api/server/ping', requireRole('admin'), (req, res) => {
    const ray = String(req.get('cf-ray') || '');
    res.set('Cache-Control', 'no-store').json({ t: Date.now(), colo: ray.includes('-') ? tunnelKit.placeOf(ray.split('-').pop()) : null, via_cloudflare: !!req.get('cf-connecting-ip') });
  });

  app.get('/api/server/updates', requireRole('admin'), async (req, res) => {
    res.json({ history: opts.updater?.history ? await opts.updater.history() : [] });
  });

  app.post('/api/server/restart', requireRole('admin'), (req, res) => {
    if (!opts.restart) return bad(res, 'Restart is not available here.');
    console.log(new Date().toLocaleString(), `[server] Restart requested by ${req.user.name}.`);
    res.json({ ok: true, message: 'Restarting. The site will be back in about 10 seconds.' });
    setTimeout(opts.restart, 300);
  });

  // Processor cores, memory and bandwidth (super admins). Cores and memory are used from the
  // next restart; the bandwidth limit right away.
  app.put('/api/server/resources', requireRole('admin'), async (req, res) => {
    const b = req.body || {};
    const avail = coresAvailable();
    const set = (k, v) => q('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);
    const before = { cores: serverSetting('server_cores') || 'auto', ram: Number(serverSetting('server_ram_mb')) || 0 };
    if (b.cores != null) {
      const v = String(b.cores).trim().toLowerCase();
      const n = Number(v);
      if (v !== 'auto' && !(Number.isInteger(n) && n >= 1 && n <= avail)) return bad(res, `Pick Auto or 1 to ${avail} cores.`);
      set('server_cores', v);
    }
    if (b.ram_mb != null) {
      const n = Number(b.ram_mb);
      if (!(Number.isInteger(n) && (n === 0 || (n >= 512 && n <= 1048576)))) return bad(res, 'Pick no limit, or at least 512 MB.');
      set('server_ram_mb', String(n));
    }
    if (b.bandwidth_mbps != null) {
      const n = Number(b.bandwidth_mbps);
      if (!(Number.isFinite(n) && (n === 0 || (n >= 1 && n <= 10000)))) return bad(res, 'Pick no limit, or 1 to 10000 Mbps.');
      set('server_bandwidth_mbps', String(n));
    }
    const after = { cores: serverSetting('server_cores') || 'auto', ram: Number(serverSetting('server_ram_mb')) || 0 };
    console.log(new Date().toLocaleString(), `[server] ${req.user.name} set cores ${after.cores}, memory ${after.ram ? `${after.ram} MB` : 'no limit'}, bandwidth ${Number(serverSetting('server_bandwidth_mbps')) ? `${serverSetting('server_bandwidth_mbps')} Mbps` : 'no limit'}.`);
    res.json({ cores: await coresInfo(await allStats()), restart_needed: before.cores !== after.cores || before.ram !== after.ram });
  });

  // Backups
  const needBackups = (res) => { if (!opts.backups) { bad(res, 'Backups are not set up on this server.'); return false; } return true; };
  app.get('/api/server/backups', requireRole('admin'), (req, res) => {
    if (!needBackups(res)) return;
    res.json({ backups: opts.backups.list(), pending_restore: opts.backups.pendingRestore(), time: getSettings().backup_time || '', check: lastCheck(), check_every_days: CHECK_EVERY_DAYS });
  });
  app.post('/api/server/backups/check', requireRole('admin'), (req, res) => {
    if (!needBackups(res)) return;
    const name = req.body && req.body.name ? String(req.body.name) : null;
    if (name && !opts.backups.path(name)) return bad(res, 'Backup not found.', 404);
    res.json({ check: runBackupCheck(name) });
  });
  // ---------- remove all staff except super admins ----------
  // Accounts are retired, not erased: they can't sign in again (email freed, password wiped,
  // signed out everywhere) and disappear from every list, but their names stay on past rides,
  // shifts, GPS miles and reports. Account requests waiting for approval are deleted.
  // A backup is made first. Super admins only (like the rest of /api/server).
  // Retire one account (inside a transaction): no sign-in, hidden everywhere, email freed;
  // its name stays on past rides, shifts and reports.
  function retireUser(id, at = now()) {
    q(`UPDATE users SET active = 0, removed_at = ?, email = ?, password_hash = '!', phone = NULL, photo = NULL, photo_v = NULL, on_duty = 0,
       vehicle_id = NULL, route_json = NULL, reset_requested_at = NULL, signup_at = NULL, signup_note = NULL, start_page = NULL, super_admin = 0, owner = 0 WHERE id = ?`)
      .run(at, `removed-${id}@removed.invalid`, id);
    for (const sql of ['DELETE FROM sessions WHERE user_id = ?', 'DELETE FROM push_subscriptions WHERE user_id = ?', 'DELETE FROM password_resets WHERE user_id = ?']) q(sql).run(id);
    q("UPDATE ride_offers SET status = 'expired', responded_at = ? WHERE driver_id = ? AND status = 'pending'").run(at, id);
    q('UPDATE spectate_links SET revoked_at = ? WHERE driver_id = ? AND revoked_at IS NULL').run(at, id);
    closeShifts('driver_id = ?', [id], 'removed');
    // Rides they hadn't started go back in line for the drivers who are left.
    q(`UPDATE rides SET driver_id = NULL, vehicle_id = NULL, arrived_at = NULL, status = 'requested', updated_at = ? WHERE driver_id = ? AND status IN ('assigned','en_route')`).run(at, id);
  }
  const wipeTargets = () => q("SELECT id, name, role, team, extra_roles, signup_at, active FROM users WHERE removed_at IS NULL AND NOT (role = 'admin' AND super_admin = 1) ORDER BY name").all();
  app.get('/api/server/staff-wipe', requireRole('admin'), (req, res) => {
    const t = wipeTargets();
    res.json({ remove: t.filter((u) => !u.signup_at || u.active).map((u) => ({ id: u.id, name: u.name, roles: rolesOf(u) })),
      requests: t.filter((u) => u.signup_at && !u.active).length,
      keep: q("SELECT name FROM users WHERE removed_at IS NULL AND role = 'admin' AND super_admin = 1 ORDER BY name").all().map((u) => u.name) });
  });
  app.post('/api/server/staff-wipe', requireRole('admin'), (req, res) => {
    if (String((req.body && req.body.confirm) || '').trim().toUpperCase() !== 'REMOVE STAFF') return bad(res, 'Type REMOVE STAFF to confirm.');
    let backup = null;
    if (opts.backups) { try { backup = opts.backups.make('manual'); } catch (e) { return bad(res, `The backup before removing staff failed, so nothing was changed: ${e.message}`, 500); } }
    const t = wipeTargets();
    const requests = t.filter((u) => u.signup_at && !u.active).map((u) => u.id);
    const staff = t.filter((u) => !requests.includes(u.id)).map((u) => u.id);
    const at = now();
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const id of requests) q('DELETE FROM users WHERE id = ?').run(id);
      for (const id of staff) retireUser(id, at);
      db.exec('COMMIT');
    } catch (e) { try { db.exec('ROLLBACK'); } catch { /* done */ } return bad(res, `Removing staff failed, so nothing was changed: ${e.message}`, 500); }
    ridesChanged(); live.soon('drivers', 300); live.soon('rides', 300);
    console.log(new Date().toLocaleString(), `[staff] ${req.user.name} removed all staff except super admins: ${staff.length} account(s) and ${requests.length} account request(s).${backup ? ` Backup first: ${backup.name}.` : ''}`);
    res.json({ removed: staff.length, requests: requests.length, backup: backup ? backup.name : null });
  });

  // ---------- delete one person (managers and super admins) ----------
  // Same as above for one account. Nobody can delete themselves, and only a super admin can
  // delete a super admin. An account request that was never approved is simply deleted.
  app.delete('/api/users/:id', requireRole('admin'), (req, res) => {
    const u = q('SELECT * FROM users WHERE id = ? AND removed_at IS NULL').get(Number(req.params.id));
    if (!u) return bad(res, 'That person was not found.', 404);
    if (u.id === req.user.id) return bad(res, 'You can\'t delete your own account.');
    if (u.super_admin && u.role === 'admin' && !isSuper(req.user)) return bad(res, 'Only a super admin can delete a super admin.', 403);
    if (u.owner && !isOwner(req.user)) return bad(res, 'Only the owner can delete the owner.', 403);
    if (u.support) return bad(res, 'That’s the Turas Lúbtha support login; it can’t be deleted here.', 403);
    db.exec('BEGIN IMMEDIATE');
    try {
      if (u.signup_at && !u.active) q('DELETE FROM users WHERE id = ?').run(u.id); else retireUser(u.id);
      db.exec('COMMIT');
    } catch (e) { try { db.exec('ROLLBACK'); } catch { /* done */ } return bad(res, `Deleting failed, so nothing was changed: ${e.message}`, 500); }
    ridesChanged(); live.soon('drivers', 300); live.soon('rides', 300);
    console.log(new Date().toLocaleString(), `[staff] ${req.user.name} deleted ${u.name}'s account.`);
    res.json({ ok: true });
  });

  app.post('/api/server/backups', requireRole('admin'), (req, res) => {
    if (!needBackups(res)) return;
    try { res.status(201).json({ backup: opts.backups.make('manual') }); } catch (e) { bad(res, `Backup failed: ${e.message}`, 500); }
  });
  app.get('/api/server/backups/:name', requireRole('admin'), (req, res) => {
    if (!needBackups(res)) return;
    const p = opts.backups.path(req.params.name);
    if (!p) return bad(res, 'Backup not found.', 404);
    res.download(p);
  });
  app.delete('/api/server/backups/:name', requireRole('admin'), (req, res) => {
    if (!needBackups(res)) return;
    if (!opts.backups.remove(req.params.name)) return bad(res, 'Backup not found.', 404);
    res.json({ ok: true });
  });
  app.post('/api/server/backups/:name/restore', requireRole('admin'), (req, res) => {
    if (!needBackups(res)) return;
    if (!opts.restart) return bad(res, 'Restoring needs the site started with start-shuttle.bat, so it can restart itself.');
    try { opts.backups.scheduleRestore(req.params.name); } catch (e) { return bad(res, e.message); }
    console.log(new Date().toLocaleString(), `[backups] ${req.user.name} asked to restore ${req.params.name}. Restarting to swap it in...`);
    res.json({ ok: true, message: 'Restoring. The site restarts and will be back in about 10 seconds.' });
    setTimeout(opts.restart, 300);
  });
  app.delete('/api/server/restore', requireRole('admin'), (req, res) => {
    if (!needBackups(res)) return;
    opts.backups.cancelRestore(); res.json({ ok: true });
  });

  // ---------- Help & suggestions (Discord) ----------
  // Staff send help requests, ideas and problems from any page. They're saved here and, if a
  // Discord webhook is set (Admin → Settings), posted to that Discord channel. The webhook
  // address is a secret: it's never sent to browsers.
  const KINDS = { help: ['🙋 Help request', 0x1a73e8], idea: ['💡 Suggestion', 0x0f8a3c], problem: ['🐞 Problem', 0xeb0a1e] };
  const WEBHOOK_RE = /^https:\/\/((ptb|canary)\.)?discord(app)?\.com\/api\/webhooks\/\d+\/[\w-]+$/;
  // One webhook for everything, or one per kind of message (each to its own channel; a kind
  // without its own falls back to the main one).
  const HOOK_KEYS = { all: 'discord_webhook', help: 'discord_webhook_help', idea: 'discord_webhook_idea', problem: 'discord_webhook_problem' };
  function hookFor(kind) {
    const s = getSettings();
    return (s.discord_mode === 'per_kind' && s[HOOK_KEYS[kind]]) || s.discord_webhook || '';
  }
  const hookHint = (h) => (h ? `…/${h.split('/').pop().slice(-4)}` : null);
  async function postToDiscord({ kind, message, from, page, hook: forced = null }) {
    const hook = forced || hookFor(kind);
    if (!hook) return { sent: false, error: null };
    const [title, color] = KINDS[kind] || KINDS.help;
    const body = {
      username: 'Turas Lúbtha', allowed_mentions: { parse: [] }, // never ping @everyone
      embeds: [{ title, description: message.slice(0, 3900), color, timestamp: new Date().toISOString(),
        fields: [{ name: 'From', value: from.slice(0, 200), inline: true }, ...(page ? [{ name: 'Page', value: page.slice(0, 200), inline: true }] : [])],
        footer: { text: getSettings().dealer_name || 'Turas Lúbtha' } }],
    };
    try {
      const r = await (opts.discordFetch || fetch)(hook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) });
      if (!r.ok) throw new Error(`Discord answered ${r.status}`);
      return { sent: true, error: null };
    } catch (e) { return { sent: false, error: e.message }; }
  }
  app.post('/api/feedback', requireRole(), async (req, res) => {
    const kind = KINDS[req.body.kind] ? req.body.kind : 'help';
    const message = str(req.body.message, 2000);
    if (!message || message.length < 3) return bad(res, 'Type a message first.');
    if (limits.count(`feedback|${req.user.id}`, 3600000) >= 10) return bad(res, 'That’s a lot of messages in an hour. Try again a bit later.', 429);
    limits.hit(`feedback|${req.user.id}`, 3600000);
    const page = str(req.body.page, 200);
    const from = `${req.user.name} (${req.user.role})`;
    const out = await postToDiscord({ kind, message, from, page });
    q('INSERT INTO feedback (user_id, kind, message, page, sent, error, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(req.user.id, kind, message, page, out.sent ? 1 : 0, out.error, now());
    if (out.error) console.error(new Date().toLocaleString(), '[feedback] Could not post to Discord:', out.error);
    res.status(201).json({ ok: true, sent_to_discord: out.sent });
  });
  // ---------- "Message Turas Lúbtha": anyone at any business reaches the owner ----------
  // Lands on the owner's Server page, and goes to their Discord (with a ping) and email.
  app.post('/api/support', requireRole(), (req, res) => {
    const box = ownerSupport(); if (!box) return bad(res, 'Messages to Turas Lúbtha aren’t available here.', 404);
    const kind = KINDS[req.body.kind] ? req.body.kind : 'help';
    const message = str(req.body.message, 2000);
    if (!message || message.length < 3) return bad(res, 'Type a message first.');
    if (limits.count(`support|${req.user.id}`, 3600000) >= 6) return bad(res, 'That’s a lot of messages in an hour. Try again a bit later.', 429);
    limits.hit(`support|${req.user.id}`, 3600000);
    const ROLE_WORD = { admin: 'Manager', advisor: req.user.team === 'bdc' ? 'BDC' : 'Front desk', driver: 'Driver' };
    box.add({ slug: opts.business || '', business: getSettings().dealer_name || opts.business || 'This shuttle', from_name: req.user.name, from_role: ROLE_WORD[req.user.role] || req.user.role,
      from_email: req.user.email, kind, message, page: str(req.body.page, 200) });
    res.status(201).json({ ok: true });
  });
  app.get('/api/feedback', requireRole('admin'), (req, res) => {
    const s = getSettings(); const hook = s.discord_webhook || '';
    const hooks = Object.fromEntries(Object.entries(HOOK_KEYS).map(([k, key]) => [k, hookHint(s[key])]));
    res.json({
      webhook_set: Object.values(hooks).some(Boolean), webhook_hint: hookHint(hook), invite: s.discord_invite || '',
      mode: s.discord_mode === 'per_kind' ? 'per_kind' : 'one', hooks,
      items: q(`SELECT f.*, u.name AS user_name, u.role AS user_role FROM feedback f LEFT JOIN users u ON u.id = f.user_id ORDER BY f.id DESC LIMIT 50`).all(),
    });
  });
  // Save the webhook(s). Older pages send { webhook }: the one for everything ('' removes it).
  // Newer: { mode: 'one'|'per_kind', hooks: { all, help, idea, problem } } where a blank keeps the
  // saved link, and { remove: ['help', ...] } or { remove: 'every' } takes links away.
  app.put('/api/feedback/webhook', requireRole('admin'), (req, res) => {
    const b = req.body || {};
    const set = (k, v) => (v ? q("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(k, v) : q('DELETE FROM settings WHERE key = ?').run(k));
    const BAD = 'Paste a Discord webhook link (it starts with https://discord.com/api/webhooks/).';
    if (b.webhook !== undefined && !b.hooks) {
      const hook = String(b.webhook || '').trim();
      if (hook && !WEBHOOK_RE.test(hook)) return bad(res, BAD);
      set('discord_webhook', hook);
      return res.json({ ok: true, webhook_set: !!hook });
    }
    const remove = b.remove === 'every' ? Object.keys(HOOK_KEYS) : [].concat(b.remove || []).filter((k) => HOOK_KEYS[k]);
    const hooks = b.hooks || {};
    for (const [k, v] of Object.entries(hooks)) {
      if (!HOOK_KEYS[k]) continue;
      const h = String(v || '').trim();
      if (h && !WEBHOOK_RE.test(h)) return bad(res, `${{ all: 'Everything', help: 'Help', idea: 'Ideas', problem: 'Problems' }[k]}: ${BAD}`);
    }
    if (b.mode !== undefined) set('discord_mode', b.mode === 'per_kind' ? 'per_kind' : '');
    for (const [k, v] of Object.entries(hooks)) { const h = String(v || '').trim(); if (HOOK_KEYS[k] && h) set(HOOK_KEYS[k], h); }
    for (const k of remove) set(HOOK_KEYS[k], '');
    const s = getSettings();
    const mode = s.discord_mode === 'per_kind' ? 'per_kind' : 'one';
    if (mode === 'one' && !s.discord_webhook && !remove.length) return bad(res, 'Paste the webhook link for your channel.');
    if (mode === 'per_kind' && !['help', 'idea', 'problem'].every((k) => s[HOOK_KEYS[k]] || s.discord_webhook) && !remove.length) {
      return bad(res, 'Paste a link for each kind (Help, Ideas and Problems), or one for everything.');
    }
    res.json({ ok: true, webhook_set: Object.values(HOOK_KEYS).some((key) => s[key]), mode });
  });
  // Test: one message to each channel in use (the same link only once), with a result for each.
  app.post('/api/feedback/test', requireRole('admin'), async (req, res) => {
    const kinds = ['help', 'idea', 'problem'];
    const targets = new Map(); // hook -> kinds it gets
    for (const k of kinds) { const h = hookFor(k); if (h) targets.set(h, [...(targets.get(h) || []), k]); }
    if (!targets.size) return bad(res, 'Add the Discord webhook link first.');
    const NAME = { help: 'Help', idea: 'Ideas', problem: 'Problems' };
    const results = [];
    for (const [hook, ks] of targets) {
      const out = await postToDiscord({ kind: ks[0], hook, message: `Test message from the shuttle website. ${ks.map((k) => NAME[k]).join(', ')} messages come to this channel. ✅`, from: `${req.user.name} (manager)`, page: 'Manager → Settings' });
      results.push({ kinds: ks, hint: hookHint(hook), sent: out.sent, error: out.error });
    }
    if (!results.some((r) => r.sent)) return bad(res, `Discord didn't accept it: ${results[0].error}`, 502);
    res.json({ ok: results.every((r) => r.sent), results });
  });

  // ---------- QR codes + share links ----------
  // First steps for a new business: a short list on the manager's Overview that ticks itself off
  // from what's set up. Gone once it's all done, once they hide it, or for a business that's
  // already busy (20 finished rides).
  const roleIs = (r) => `(role = '${r}' OR (',' || COALESCE(extra_roles, '') || ',') LIKE '%,${r},%')`;
  function firstSteps() {
    const st = getSettings(); const marked = String(st.first_steps_done || '').split(',');
    const count = (sql, ...a) => q(sql).get(...a).n;
    const steps = [
      { key: 'place', label: 'Put your place on the map', why: 'Rides start and end here, and drivers are sent here.', go: '#settings', done: !!(st.dealer_lat && st.dealer_lng && st.dealer_address) },
      { key: 'van', label: 'Add your van', why: 'Its name, seats and plate. Drivers pick it when they start a shift.', go: '#vehicles', done: count('SELECT COUNT(*) AS n FROM vehicles') > 0 },
      { key: 'driver', label: 'Add a driver', why: 'Give them a sign-in. You can be a driver too (People → your name → Driver).', go: '#users', done: count(`SELECT COUNT(*) AS n FROM users WHERE active = 1 AND ${roleIs('driver')}`) > 0 },
      { key: 'shift', label: 'A driver starts a shift', why: 'On the driver app or the Driver page: pick the van, tap Start shift. The van shows on your map.', go: null, done: count('SELECT COUNT(*) AS n FROM shifts') > 0 },
      { key: 'ride', label: 'Book a test ride', why: 'Use ＋ New ride, with your own name and phone, and watch the driver get it.', go: 'newride', done: count('SELECT COUNT(*) AS n FROM rides') > 0 },
      ...(featureOn('qr') ? [{ key: 'qr', label: 'Print your QR sign', why: 'Customers scan it to ask for a ride or see where the van is.', go: '#links', done: marked.includes('qr') }] : []),
      { key: 'desk', label: 'Add the people who book rides', why: 'Front desk or service advisors. Skip this if you book them yourself.', go: '#users', optional: true, done: marked.includes('desk') || count(`SELECT COUNT(*) AS n FROM users WHERE active = 1 AND ${roleIs('advisor')}`) > 0 },
    ];
    const need = steps.filter((x) => !x.optional);
    const busy = count("SELECT COUNT(*) AS n FROM rides WHERE status = 'completed'") >= 20;
    return { show: st.first_steps_hidden !== '1' && !busy && need.some((x) => !x.done), steps, done: need.filter((x) => x.done).length, of: need.length };
  }
  app.get('/api/admin/first-steps', requireRole('admin'), (req, res) => res.json(firstSteps()));
  app.post('/api/admin/first-steps', requireRole('admin'), (req, res) => {
    const b = req.body || {};
    if (b.hide === true) setSetting('first_steps_hidden', '1');
    else if (b.hide === false) setSetting('first_steps_hidden', '0');
    if (b.done !== undefined) {
      if (!['qr', 'desk'].includes(String(b.done))) return bad(res, 'That step ticks itself off.');
      const marked = new Set(String(getSettings().first_steps_done || '').split(',').filter(Boolean)); marked.add(String(b.done));
      setSetting('first_steps_done', [...marked].join(','));
    }
    res.json(firstSteps());
  });
  app.get('/api/links', requireRole(), (req, res) => {
    const base = baseUrl(req);
    res.json({ links: [
      { key: 'request', label: 'Customer: request a shuttle ride', url: `${base}/${getSettings().request_path || 'request'}` },
      { key: 'login', label: 'Staff sign-in', url: `${base}/login` },
      { key: 'driver', label: 'Driver app', url: `${base}/driver` },
      { key: 'advisor', label: 'Front desk', url: `${base}/advisor` },
    ] });
  });

  app.get('/api/qr', requireRole(), async (req, res) => {
    const text = String(req.query.text || '');
    // Only make QR codes for links to this site, so it can't be used as an open QR generator.
    if (!text.startsWith(baseUrl(req) + '/')) return bad(res, 'QR codes can only point to this site.');
    if (text.length > 500) return bad(res, 'That link is too long for a QR code.');
    const png = await QRCode.toBuffer(qrText(text), { width: Math.min(num(req.query.size) || 320, 1024), margin: 2, errorCorrectionLevel: 'M' });
    res.type('png').set('Cache-Control', 'private, max-age=3600').send(png);
  });

  // Track pages show their own QR so a customer can hand the link to someone else.
  app.get('/api/public/track/:token/qr', async (req, res) => {
    const ride = trackedRide(req, res); if (!ride) return;
    const png = await QRCode.toBuffer(qrText(`${baseUrl(req)}/t/${ride.track_token}`), { width: 320, margin: 2 });
    res.type('png').send(png);
  });

  app.get('/api/public/request-qr', async (req, res) => {
    const png = await QRCode.toBuffer(qrText(`${baseUrl(req)}/request`), { width: Math.min(num(req.query.size) || 320, 1024), margin: 2 });
    res.type('png').set('Cache-Control', 'public, max-age=3600').send(png);
  });

  // ---------- geocoding (address search) ----------
  // Address search uses OpenStreetMap's free Nominatim service, which allows about one
  // lookup a second and blocks sites that go over. Lookups are cached, shared when two
  // people type the same thing, paced to one at a time, and time out after 8 seconds.
  const geoCache = new Map(); const geoInFlight = new Map();
  app.get('/api/geocode', requireRole(), async (req, res) => geocode(req, res));
  app.get('/api/public/geocode', async (req, res) => {
    if (getSettings().public_requests !== '1') return bad(res, 'Disabled.', 403);
    const key = `geo|${clientIp(req)}`; // customer page: lookups per address per hour
    if (limits.count(key, 3600000) >= 60) return res.json({ results: [], error: 'Too many searches. Tap the map to drop a pin instead.' });
    limits.hit(key, 3600000);
    return geocode(req, res);
  });
  async function lookupAddress(text) {
    // The free address service allows about one lookup a second, from all copies together.
    const wait = limits.turn('geocoder', 1100, 5000);
    if (wait === null) throw new Error('busy'); // too many people searching at once
    if (wait) await new Promise((r) => setTimeout(r, wait));
    const o = dealerOrigin();
    const url = new URL('https://nominatim.openstreetmap.org/search');
    url.search = new URLSearchParams({
      q: text, format: 'jsonv2', limit: '5', countrycodes: 'us',
      viewbox: `${o.lng - 0.6},${o.lat + 0.4},${o.lng + 0.6},${o.lat - 0.4}`, bounded: '0',
    });
    const r = await fetch(url, { headers: { 'User-Agent': 'DealershipShuttleApp/1.0', 'Accept-Language': 'en' }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`geocoder ${r.status}`);
    const data = await r.json();
    return data.map((d) => ({ label: d.display_name, lat: Number(d.lat), lng: Number(d.lon) }));
  }
  async function geocode(req, res) {
    const text = str(req.query.q, 200);
    if (!text || text.length < 3) return res.json({ results: [] });
    const key = text.toLowerCase().replace(/\s+/g, ' ');
    if (geoCache.has(key)) return res.json({ results: geoCache.get(key) });
    try {
      let job = geoInFlight.get(key);
      if (!job) {
        job = (opts.geocoder ? Promise.resolve(opts.geocoder(text)) : lookupAddress(text)).finally(() => geoInFlight.delete(key));
        geoInFlight.set(key, job);
      }
      const results = await job;
      geoCache.set(key, results);
      if (geoCache.size > 500) geoCache.delete(geoCache.keys().next().value);
      res.json({ results });
    } catch (e) {
      const busy = e.message === 'busy';
      res.json({ results: [], error: busy ? 'Lots of people are searching right now. Keep typing, or tap the map to drop a pin.'
        : 'Address search is unavailable right now. Tap the map to drop a pin instead.' });
    }
  }

  // ---------- pages ----------
  const pub = path.join(__dirname, '..', 'public');
  // Pages are never cached. Every script/stylesheet link in them carries a stamp made
  // from the file's contents, so after an update browsers and Cloudflare fetch only the
  // files that really changed, and keep using their saved copies of the rest.
  const leafletDir = path.join(path.dirname(require.resolve('leaflet/package.json')), 'dist');
  const stamps = new Map();
  function stampOf(url) {
    if (!stamps.has(url)) {
      const file = url.startsWith('/vendor/leaflet/') ? path.join(leafletDir, url.slice('/vendor/leaflet/'.length)) : path.join(pub, url);
      let v = opts.assetVersion || 'x';
      try { v = crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex').slice(0, 10); } catch { /* missing: keep the fallback */ }
      stamps.set(url, v);
    }
    return stamps.get(url);
  }
  // Early hint on map pages: start connecting to the map image server while the page loads.
  const mapHint = (host) => `<link rel="preconnect" href="https://${host}" crossorigin><link rel="dns-prefetch" href="https://${host}">`;
  // One short id for everything the browser runs (pages, scripts, styles). Each page
  // carries it, and the live connection says the current one, so a page left open
  // through an update knows it's out of date.
  let build = null;
  function buildId() {
    if (build) return build;
    const h = crypto.createHash('sha1');
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const f = path.join(dir, e.name);
        if (e.isDirectory()) { if (!['vendor', 'icons'].includes(e.name)) walk(f); } else if (/\.(html|js|css|json)$/.test(e.name)) h.update(e.name).update(fs.readFileSync(f));
      }
    };
    try { walk(pub); } catch { /* keep what we have */ }
    build = h.update(APP_VERSION).digest('hex').slice(0, 10);
    return build;
  }
  const pageCache = new Map();
  const page = (file) => (req, res, next) => {
    let html = pageCache.get(file);
    if (!html) {
      try { html = fs.readFileSync(path.join(pub, file), 'utf8'); } catch (e) { return next(e); }
      html = html.replace(/((?:src|href)="(\/(?:js|css|vendor\/leaflet)\/[^"?]+\.(?:js|css)))"/g, (m, attr, url) => `${attr}?v=${stampOf(url)}"`);
      const hints = html.includes('/vendor/leaflet/') ? '<!--map-hint-->' : '';
      html = html.replace('<meta charset="utf-8">', `<meta charset="utf-8">${hints}<!--brand-head-->`);
      // Icons and the manifest come from the brand (below), so drop the fixed ones.
      html = html.replace(/<link rel="(?:manifest|apple-touch-icon|icon)"[^>]*>\s*/g, '').replace(/<meta name="theme-color"[^>]*>\s*/g, '');
      pageCache.set(file, html);
    }
    const s = getSettings();
    const color = /^#[0-9a-f]{6}$/i.test(s.brand_color || '') ? s.brand_color : DEFAULT_SETTINGS.brand_color;
    const dark = /^#[0-9a-f]{6}$/i.test(s.brand_dark || '') ? s.brand_dark : DEFAULT_SETTINGS.brand_dark;
    const look = s.look === 'classic' ? 'classic' : 'branded';
    const logo = s.brand_logo ? (s.brand_logo_v || '1') : '';
    const logoLight = s.brand_logo_light ? (s.brand_logo_light_v || '1') : '';
    const name = String(s.brand_name || s.dealer_name || '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
    const iv = s.brand_icon_512 ? `?v=${s.brand_icon_v || 1}` : '';
    const banner = s.brand_banner ? `;--banner:url(/brand/banner.jpg?v=${s.brand_banner_v || 1})` : '';
    // Which map pictures every page uses (a paid/keyed service only once its key is saved).
    const map = mapInUse(s);
    const mapAttrs = map.provider !== 'osm' ? `data-map="${map.provider}" data-map-key="${map.key}" ` : '';
    html = html.replace('<!--map-hint-->', mapHint(map.host));
    const head = `<link rel="icon" href="/brand/icon-192.png${iv}"><link rel="apple-touch-icon" href="/brand/icon-180.png${iv}"><link rel="manifest" href="/manifest.webmanifest${iv}"><meta name="theme-color" content="${dark}">`;
    res.set('Cache-Control', 'no-store').type('html')
      .send(html.replace('<!--brand-head-->', head)
        .replace(/<title>([^<]*)<\/title>/, (m, t) => `<title>${t}${name ? ` · ${name}` : ''}</title>`)
        .replace('<html lang="en">', `<html lang="en" data-look="${look}" data-site-look="${look}" data-logo="${logo}" data-logo-light="${logoLight}" data-brand-name="${name}" data-place="${placeWord().replace(/[&<>"']/g, '')}" ${mapAttrs}${banner ? 'data-banner="1" ' : ''}data-egg="${s.easter_egg === '0' ? '0' : '1'}" data-tz="${tz()}" data-build="${buildId()}" style="--brand:${color};--brand-dark:${dark}${banner}">`));
  };
  // ---------- first-run setup ----------
  // A new install opens on /setup: the owner makes the first admin account (with the setup
  // code printed on the server PC, so a stranger who finds the address can't) and fills in the
  // business: name, kind, phone, where it is, time zone and colors.
  const setupDone = () => getSettings().setup_done === '1';
  const noUsers = () => q('SELECT COUNT(*) AS n FROM users').get().n === 0;
  if (!setupDone() && !getSettings().setup_code) setSetting('setup_code', `${randomToken(6).replace(/[^A-Za-z0-9]/g, 'x').slice(0, 4)}-${randomToken(6).replace(/[^A-Za-z0-9]/g, 'x').slice(0, 4)}`.toUpperCase());
  if (jobsHere && !setupDone() && !hosted) {
    console.log(`\n  NEW INSTALL: open http://localhost:${process.env.PORT || 3000}/setup to set up your shuttle site.\n  Setup code: ${getSettings().setup_code}\n`);
  }
  app.get('/setup', (req, res, next) => (setupDone() ? res.redirect('/') : page('setup.html')(req, res, next)));
  app.get('/api/setup', (req, res) => {
    const s = getSettings();
    res.json({ done: setupDone(), need_admin: noUsers(), signed_in: !!(req.user && req.user.role === 'admin'),
      values: { business_type: s.business_type, dealer_name: s.dealer_name, dealer_phone: s.dealer_phone, place_word: s.place_word, dealer_address: s.dealer_address, timezone: s.timezone, brand_color: s.brand_color, brand_dark: s.brand_dark } });
  });
  app.post('/api/setup', async (req, res) => {
    if (setupDone()) return bad(res, 'This site is already set up. Sign in to change its settings.', 409);
    const b = req.body || {};
    const making = noUsers();
    if (making) {
      const key = `setup|${clientIp(req)}`;
      if (limits.count(key, 3600000) >= 10) return bad(res, 'Too many tries. Wait an hour, or restart the site to get a new setup code.', 429);
      if (String(b.code || '').trim().toUpperCase() !== getSettings().setup_code) { limits.hit(key, 3600000); return bad(res, 'That setup code isn’t right. It’s shown in the window on the computer running the site (and in its log).'); }
    } else if (!(req.user && req.user.role === 'admin')) return bad(res, 'Sign in as a manager to finish setting up.', 401);
    // The business.
    const name = str(b.dealer_name, 100);
    if (!name || name.length < 2) return bad(res, 'Enter your business name.');
    if (!['dealership', 'shuttle'].includes(b.business_type)) return bad(res, 'Pick a car dealership or a shuttle service.');
    const word = String(b.place_word || '').trim().toLowerCase();
    if (word && !/^[a-z][a-z '&-]{1,29}$/.test(word)) return bad(res, 'Use a short word for your base, like hotel, office or terminal.');
    const lat = num(b.dealer_lat); const lng = num(b.dealer_lng);
    if (lat == null || lng == null || Math.abs(lat) > 90 || Math.abs(lng) > 180) return bad(res, 'Pick your address from the list, or tap the map where your shuttle starts.');
    let zone = String(b.timezone || ''); try { new Intl.DateTimeFormat('en-US', { timeZone: zone }); } catch { zone = ''; }
    if (!zone) return bad(res, 'Pick your time zone.');
    const hex = (v, d) => (/^#[0-9a-f]{6}$/i.test(v || '') ? v : d);
    // The first admin (a super admin: they can also use the Server page).
    let admin = null;
    if (making) {
      const a = b.admin || {};
      const aname = fullName(a); const email = str(a.email, 200);
      if (!aname || !email || !ADDR_RE.test(email)) return bad(res, 'Enter your first and last name and your email for your manager account.');
      const err = validatePassword(a.password); if (err) return bad(res, err);
      admin = { aname, email, hash: await hashPasswordAsync(a.password) };
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      if (admin) {
        if (!noUsers()) throw Object.assign(new Error('Someone just set this site up. Sign in instead.'), { code: 409 });
        const id = Number(q("INSERT INTO users (name, email, role, password_hash, super_admin, owner) VALUES (?, ?, 'admin', ?, 1, ?)").run(admin.aname, admin.email, admin.hash, hosted ? 0 : 1).lastInsertRowid);
        admin.id = id;
      }
      for (const [k, v] of Object.entries({ dealer_name: name, business_type: b.business_type, place_word: word, dealer_phone: str(b.dealer_phone, 40) || '',
        dealer_address: str(b.dealer_address, 300) || '', dealer_lat: String(lat), dealer_lng: String(lng), timezone: zone,
        brand_color: hex(b.brand_color, DEFAULT_SETTINGS.brand_color), brand_dark: hex(b.brand_dark, DEFAULT_SETTINGS.brand_dark), setup_done: '1' })) setSetting(k, v);
      if (!getSettings().setup_at) setSetting('setup_at', now()); // the welcome emails count days from here
      q("DELETE FROM settings WHERE key = 'setup_code'").run();
      db.exec('COMMIT');
    } catch (e) { try { db.exec('ROLLBACK'); } catch { /* done */ } return bad(res, e.message, e.code === 409 ? 409 : 500); }
    if (admin) { // signed straight in
      const token = randomToken(32);
      q('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(token, admin.id, new Date(Date.now() + SESSION_DAYS * 86400000).toISOString());
      setSessionCookie(req, res, token, SESSION_DAYS * 86400);
    }
    console.log(new Date().toLocaleString(), `[setup] ${name} is set up${admin ? `; first admin ${admin.email}` : ''}.`);
    res.json({ ok: true, home: '/admin' });
  });

  app.get('/', (req, res) => {
    if (!setupDone() && (noUsers() || (req.user && req.user.role === 'admin'))) return res.redirect('/setup');
    if (!req.user) return res.redirect('/login');
    res.redirect(homeOf(req.user));
  });
  app.get('/login', (req, res, next) => (!setupDone() && noUsers() ? res.redirect('/setup') : next()), page('login.html'));
  app.get('/advisor', page('advisor.html'));
  app.get('/desk', page('desk.html')); // the simple front desk: book a ride, see today's rides (every plan)
  app.get('/bdc', page('bdc.html'));
  app.get('/driver', page('driver.html'));
  // Just the team map, for the driver app's Team tab (drivers only; the page asks the API who's signed in).
  app.get('/driver/map', page('team-map.html'));
  app.get('/admin', (req, res, next) => (!setupDone() && (noUsers() || (req.user && req.user.role === 'admin')) ? res.redirect('/setup') : next()), page('admin.html'));
  app.get('/request', page('request.html'));
  app.get('/how-to', page('how-to.html')); // one-page how-to sheets for new staff (English and Spanish, to print)
  // The short link for customers (Admin → Settings), e.g. yoursite.com/ride.
  app.get('/:slug', (req, res, next) => (getSettings().request_path && req.params.slug.toLowerCase() === getSettings().request_path ? page('request.html')(req, res, next) : next()));
  app.get('/t/:token', page('track.html'));
  // "Add to calendar": the ride as a calendar file (phones open it straight in their calendar).
  const icsText = (v) => String(v || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r\n|\r|\n/g, '\\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ');
  const icsFold = (line) => { const out = []; let cur = ''; for (const ch of line) { if (Buffer.byteLength(cur + ch) > 73) { out.push(cur); cur = ` ${ch}`; } else cur += ch; } out.push(cur); return out.join('\r\n'); };
  const icsTime = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  function rideCalendar(req, res) {
    const ride = trackedRide(req, res);
    if (!ride) return;
    const s = getSettings(); const es = ride.lang === 'es'; const start = new Date(ride.scheduled_at);
    if (Number.isNaN(start.getTime())) return bad(res, 'Ride not found. Check the link in your text message, or call us.', 404);
    const dealer = s.dealer_name || brandName(); const link = `${baseUrl(req)}/t/${ride.track_token}`;
    const title = ride.type === 'pickup' ? (es ? `Recogida en el shuttle de ${dealer}` : `${dealer} shuttle pick up`) : (es ? `Shuttle desde ${dealer}` : `${dealer} shuttle ride`);
    const where = ride.type === 'pickup' ? ride.address : (s.dealer_address || dealer);
    const desc = [es ? `Siga a su conductor: ${link}` : `Follow your driver: ${link}`, contactPhone() ? (es ? `¿Preguntas? Llame al ${contactPhone()}.` : `Questions? Call ${contactPhone()}.`) : ''].filter(Boolean).join('\n');
    const cancelled = ['cancelled', 'no_show'].includes(ride.status);
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Turas Lubtha//Shuttle//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'BEGIN:VEVENT',
      `UID:ride-${ride.track_token}@${String(req.hostname || 'shuttle').replace(/[^a-z0-9.-]/gi, '')}`, `DTSTAMP:${icsTime(new Date())}`,
      `DTSTART:${icsTime(start)}`, `DTEND:${icsTime(new Date(start.getTime() + 30 * 60000))}`,
      `SUMMARY:${icsText(title)}`, `LOCATION:${icsText(where)}`, `DESCRIPTION:${icsText(desc)}`, `URL:${icsText(link)}`,
      `STATUS:${cancelled ? 'CANCELLED' : 'CONFIRMED'}`,
      ...(cancelled ? [] : ['BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsText(title)}`, 'TRIGGER:-PT30M', 'END:VALARM']),
      'END:VEVENT', 'END:VCALENDAR'];
    res.set('Content-Type', 'text/calendar; charset=utf-8').set('Content-Disposition', 'inline; filename="shuttle-ride.ics"')
      .set('Cache-Control', 'no-store').set('X-Robots-Tag', 'noindex').set('Referrer-Policy', 'no-referrer');
    res.send(`${lines.map(icsFold).join('\r\n')}\r\n`);
  }
  app.get('/t/:token/calendar.ics', (req, res) => rideCalendar(req, res));
  // The map server needs to know which site is asking, so share the site's address only (never the private link).
  app.get('/s/:token', (req, res, next) => { res.set('Referrer-Policy', 'strict-origin').set('X-Robots-Tag', 'noindex'); next(); }, page('spectate.html'));
  app.get('/reset/:token', (req, res, next) => { res.set('Referrer-Policy', 'no-referrer'); next(); }, page('reset.html'));
  // The app manifest must always be fresh, so it's never cached (sw.js has its own route below).
  // The app manifest (phones' "Add to Home Screen"): your name, colors and icon.
  app.get('/manifest.webmanifest', (req, res) => {
    const s = getSettings(); const name = brandName();
    const dark = /^#[0-9a-f]{6}$/i.test(s.brand_dark || '') ? s.brand_dark : '#111111';
    const v = s.brand_icon_512 ? `?v=${s.brand_icon_v || 1}` : '';
    res.set('Cache-Control', 'no-cache').type('application/manifest+json').send(JSON.stringify({
      name: name === 'Turas Lúbtha' ? name : `${name} · Turas Lúbtha`, short_name: name.split(' ')[0].slice(0, 12) || 'Turas',
      description: `Shuttle rides, pick ups and drop offs for ${name}.`, start_url: '/driver', scope: '/', display: 'standalone',
      background_color: dark, theme_color: dark,
      icons: [{ src: `/brand/icon-192.png${v}`, sizes: '192x192', type: 'image/png' }, { src: `/brand/icon-512.png${v}`, sizes: '512x512', type: 'image/png' },
        ...(s.brand_icon_512 ? [] : [{ src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }])],
    }));
  });
  // Scripts and styles: their links are version-stamped, so they can be cached.
  // The background helper (sw.js) must never be stored by browsers or Cloudflare, or fixes
  // to it would take weeks to reach phones. Its version follows its contents.
  let swText = null;
  app.get('/sw.js', (req, res, next) => {
    if (!swText) {
      try {
        const raw = fs.readFileSync(path.join(pub, 'sw.js'), 'utf8');
        swText = raw.replace('__VERSION__', crypto.createHash('sha1').update(raw).digest('hex').slice(0, 10));
      } catch (e) { return next(e); }
    }
    res.set('Cache-Control', 'no-cache, no-store, must-revalidate').type('application/javascript').send(swText);
  });
  app.use(express.static(pub, {
    index: false, maxAge: '30d',
    setHeaders: (res, file) => { if (file.endsWith('.html')) res.setHeader('Cache-Control', 'no-store'); },
  }));
  app.use('/vendor/leaflet', express.static(path.join(path.dirname(require.resolve('leaflet/package.json')), 'dist'), { maxAge: '30d' }));

  app.use('/api', (req, res) => bad(res, 'Not found.', 404));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    // Requests that aren't readable (not JSON, or too big) are the sender's mistake, not ours.
    if (err && err.type === 'entity.parse.failed') return res.status(400).json({ error: "That request couldn't be read." });
    if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'That is too much to send at once.' });
    // Two people adding the same email at the same moment: the database refuses the second.
    if (/UNIQUE constraint failed: users\.email/.test(err && err.message)) return res.status(400).json({ error: 'That email already has an account.' });
    console.error(err);
    res.status(500).json({ error: 'Something went wrong.' });
  });

  // Forget old sign-in failures and request counts so these lists can't grow forever.
  if (jobsHere) {
    setInterval(() => {
      if (gone()) return;
      try { limits.prune(); } catch (e) { console.error('Clearing old limits failed:', e.message); }
      try { q('DELETE FROM perf WHERE at < ?').run(new Date(Date.now() - 14 * 86400000).toISOString()); } catch (e) { console.error('Clearing old page speeds failed:', e.message); }
    }, 10 * 60000).unref();
  }

  // ---------- emails to a hosted business's managers: welcome notes, room for more, trial ending (src/nudges.js) ----------
  if (hosted) require('./nudges').mountNudges(app, { q, getSettings, setSetting, mailer, tz, jobsHere, resting, planInfo, firstSteps,
    siteUrl: opts.siteUrl || null, billingInfo: opts.billing ? opts.billing.info : null, logEmail: opts.logEmail, emailsOff: opts.emailsOff, inviteNews: opts.inviteNews });

  return app;
}

// The first admin from ADMIN_EMAIL in .env, if given. Without it, the first admin is made on
// the Setup page (with the setup code shown on the server PC).
function ensureAdmin(db, { email, password, name } = {}) {
  const count = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  if (count > 0 || !email) return null;
  const pw = password || randomToken(9);
  const em = email;
  db.prepare("INSERT INTO users (name, email, role, password_hash) VALUES (?, ?, 'admin', ?)")
    .run(name || 'Shuttle Manager', em, hashPassword(pw));
  return { email: em, password: password ? null : pw };
}

module.exports = { createApp, ensureAdmin };
