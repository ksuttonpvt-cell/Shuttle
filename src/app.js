const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const QRCode = require('qrcode');
const { hashPassword, randomToken, parseCookies } = require('./auth');
const { distanceKm } = require('./priority');
const { toE164, createPhoneLine } = require('./sms');
const { createPush } = require('./push');
const { KM_TO_MI, STOP_MINUTES } = require('./routing');
const fs = require('node:fs');
const { createStats } = require('./serverstats');
const { createLive } = require('./live');
const { createLogbook } = require('./logbook');
const { createLimits } = require('./limits');
const { createBus } = require('./cluster');
const { createThrottle } = require('./throttle');
const roads = require('./roads');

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
  dealer_website: '',
  qr_link: '',             // the business's own link for the QR code and sign ("https://rentalsaroundtown.com/ride"), forwarded by their website to the request page      // the business's own website, printed on the QR sign ("rentalsaroundtown.com")
  dealer_lat: '39.8283',   // the middle of the US until Setup puts the real spot here
  dealer_lng: '-98.5795',
  public_requests: '1',
  ask_airport: '1',        // the customer request page asks: airport ride? (needs the flights tool)
  ask_accessible: '1',     // ...wheelchair-accessible van? (needs the accessible tool)
  ask_return: '1',
  text_button: '1',
  track_calendar: '1',     // tracking page buttons, each one on or off: Add to calendar,
  track_share: '1',        // ...Share,
  track_late: '1',         // ...I'm running late, (these three also need customer_actions on)
  track_move: '1',         // ...Change time (needs the move tool),
  track_cancel: '1',       // ...Cancel ride
  driver_alerts_off: '0',  // drivers may turn off their own new-ride alerts (beep, buzz, banner); otherwise the manager keeps them on        // a "Text us" button on the customer's tracking page (only when the number customers see takes texts)         // ...a ride back on another day? (needs the return-trip tool)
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
  courtesy_note: '1',       // the ride request page reminds customers the shuttle is a free courtesy, so pickup can take a while ('0': off)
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
const YES_NO_SETTINGS = ['track_calendar', 'track_share', 'track_late', 'track_move', 'track_cancel', 'driver_alerts_off', 'text_button', 'ask_airport', 'ask_accessible', 'ask_return', 'customer_milestones', 'group_help', 'preferred_drivers', 'snow_warn', 'public_requests', 'customer_actions', 'staff_signup', 'driver_gps_toggle', 'ride_offers', 'easter_egg', 'sms_booked', 'sms_en_route', 'sms_cancelled', 'sms_arrived', 'sms_reminder', 'sms_auto_reply', 'ro_numbers', 'auto_close_stale', 'shuttle_paused', 'qualify_ask'];

// How the server is laid out:
//   this file      the core every part shares: the plan's limits, settings, ride helpers, customer
//                  links and texts, sign-in checks, and the pages. Then it mounts the parts below,
//                  in order (the order is the order routes are matched in).
//   src/areas/     one folder per part of the business (see src/areas/README.md): sign-in,
//                  front-desk, driver, customer, manager, parts, owner, nightly. Each file exports
//                  mount<Name>(app, kit) and gets the core helpers it uses in `kit`.
//   src/*.js       the building blocks every area shares (database, sign-in checks, texts, email,
//                  maps, billing, groups, backups, updates ...).
//   test/access.test.js  tries every address without signing in: a missing sign-in check fails it.
function createApp(db, opts = {}) {
  const app = express();
  app.disable('x-powered-by'); // don't tell strangers what the server runs on
  const more = {}; // src/areas/manager/more.js fills this in (it's mounted further down, after the routes that call it)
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
  // Website visitors, counted here with no Google and no cookies (Server → At a glance; src/sitevisits.js).
  const siteVisits = opts.business ? null : require('./sitevisits').createSiteVisits(db, { siteDir, today: () => localDate(new Date().toISOString()), ownHosts: websiteHosts });
  const sitePage = require('./sitepages').siteHtml(siteDir);
  // The website's own notes (README.md) and word lists (i18n/) are for working on it, not for visitors.
  const website = (req, res, next) => (/\.md$|^\/i18n(\/|$)/i.test(req.path) ? next() : sitePage(req, res, () => siteFiles(req, res, next)));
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
    if (siteVisits) siteVisits.hit(req);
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
  const pub = path.join(__dirname, '..', 'public'); // the staff and customer pages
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
  const setSetting = (k, v) => q('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);
  // The name was typed without its accent on the owner's PC: "Turas Lubtha" becomes "Turas Lúbtha" (once; any other name is left alone).
  for (const k of ['dealer_name', 'brand_name']) if (/^\s*turas lubtha\s*$/i.test(getSettings()[k] || '')) setSetting(k, 'Turas Lúbtha');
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
  // Drive times and address search: the business's own key if it set one (src/roads.js), then the
  // free servers. Every lookup is counted per day, by which service answered.
  const countMap = (kind, source) => {
    try {
      q('INSERT INTO map_calls (day, kind, source, n) VALUES (?, ?, ?, 1) ON CONFLICT(day, kind, source) DO UPDATE SET n = n + 1')
        .run(new Date(now()).toISOString().slice(0, 10), kind, source);
    } catch { /* a count is never worth failing a ride over */ }
  };
  function roadRouter() {
    const own = roads.roadService(getSettings());
    return roads.routerChain([
      own && { name: own.id, router: roads.createKeyedRouter(own, { fetchImpl: opts.roadFetch || fetch }) }, // roadFetch: tests only
      opts.router && { name: 'free', router: opts.router },
    ], { used: (src) => countMap('drive', src), log: (m) => console.log(new Date().toLocaleString(), '[routes]', m) });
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
    signup_at: u.signup_at || null, signup_note: u.signup_note || null, two_step: !!u.totp_secret,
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
    if (r) quietly(push.notifyOnDutyDrivers({ title: '🚐 New shuttle ride', body: rideLine(r), tag: `ride-${r.id}`, kind: 'waiting' }));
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
    res.append('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSec}${secure}`); // added to any other cookie (the device id)
  }

  // ---------- signing in, forgotten passwords, email, staff accounts, and asking for an account (src/areas/sign-in/accounts.js) ----------
  const { emailCustomer, hashToken, mailer, planInfo, vanLimitHit } = require('./areas/sign-in/accounts').mountAccounts(app, {
    APP_VERSION, RIDE_SELECT, SESSION_DAYS, asRole, bad, baseUrl, buildId, clientIp, contactPhone, db, emailOn,
    fmtWhen, fmtWhenEs, fullName, getSettings, hosted, isOwner, isSuper, limitOf, limits, live, mainOf, needsMore,
    now, opts, placeWord, plan, publicUser, push, q, quietly, recordFailure, requireRole, rolesFrom, rolesOf,
    setSessionCookie, shareableSettings, sms, str, throttled
  });
  // ---------- driver photos and tips, "I'm here", and how long the wait is (src/areas/driver/driverbits.js) ----------
  const { estimateWait, sendPhoto } = require('./areas/driver/driverbits').mountDriverBits(app, {
    IS_DRIVER, MAX_TIPS, RIDE_SELECT, TIP_SERVICES, atomic, bad, baseUrl, briefly: (...a) => briefly(...a),
    dealerOrigin, freshSpot: (...a) => freshSpot(...a), getSettings, liveRoute: (...a) => liveRoute(...a),
    notifyCustomer, now, publicUser, q, requireRole, ridesVersion: () => ridesVersion, tipHandle, tipList
  });
  // ---------- vehicles (src/areas/manager/vehicles.js) ----------
  require('./areas/manager/vehicles').mountVehicles(app, {
    bad, db, managerKit: () => managerKit, needsMore, now, num, q, requireRole, str, vanLimitHit
  });
  // ---------- drivers on shift: shifts, breaks, location, the live map, planned routes, the team (src/areas/driver/shifts.js) ----------
  const { FRESH_MS, brief, briefly, closeShifts, freshSpot, liveRoute, openShift } = require('./areas/driver/shifts').mountShifts(app, {
    IS_DRIVER, atomic, bad, featureOn, getSettings, live, localDate, more, now, num, placeWord, publicUser, q,
    requireRole, ridesChanged, ridesVersion: () => ridesVersion,
    scheduleOfferSweep: (...a) => scheduleOfferSweep(...a), stampPlace: (...a) => stampPlace(...a)
  });
  // ---------- nearby ride offers, and the drivers list (src/areas/driver/offers.js) ----------
  const { scheduleOfferSweep } = require('./areas/driver/offers').mountOffers(app, {
    FRESH_MS, IS_DRIVER, OPEN_STATUSES, RIDE_SELECT, bad, brief, bus, cap, dealerOrigin, featureOn, freshSpot,
    geocode: (text) => Promise.race([Promise.resolve(opts.geocoder ? opts.geocoder(text) : lookupAddress(text)), new Promise((_, no) => setTimeout(() => no(new Error('slow')), 6000))]),
    getSettings, jobsHere, live, liveRoute, now, num, opts, placeWord, preferredOf: (...a) => preferredOf(...a),
    publicUser, push, q, quietly, requireRole, resting, ridesChanged, ridesVersion: () => ridesVersion, roadRouter, withLinks
  });
  // ---------- rides: the list, booking, changes, and the shared ride lists (src/areas/front-desk/rides.js) ----------
  const { RIDE_FIELDS, bookFromReady, cleanRide, insertRide, queuePositions, serviceAdvisor, stampPlace, tellAdvisor, waitingForReady } = require('./areas/front-desk/rides').mountRides(app, {
    IS_ADVISOR, OPEN_STATUSES, RIDE_SELECT, atomic, bad, baseUrl, bookReturn: (...a) => bookReturn(...a), canAct,
    contactPhone, dealerOrigin, digits10: (...a) => digits10(...a), dropoffWait, featureOn, fmtWhen, getSettings,
    keepDays: (...a) => keepDays(...a), live, localDate, localMidnight, milesFromDealer, newTrackCode, nextDay,
    notifyCustomer, now, num, phonePolicy, placeWord, push, pushNewRide, q, quietly, requireRole, rideLine,
    ridesChanged, ridesVersion: () => ridesVersion, scheduleOfferSweep, serviceRadius, sms, smsLog, smsMessage,
    str, tz, withLinks, withReach
  });
  // ---------- returning customers, a customer's preferred driver, the BDC call list and numbers (src/areas/front-desk/bdc.js) ----------
  const { preferredOf } = require('./areas/front-desk/bdc').mountBdc(app, {
    RIDE_SELECT, bad, db, getSettings, localDate, localMidnight, nextDay, now, push, q, quietly, requireRole,
    ridesChanged, tz, withLinks
  });
  // ---------- quick texts, a ride's texts and photos, closing old rides, rideshare instead, reminder texts (src/areas/front-desk/ridetools.js) ----------
  const { rideReminders, staleNightly } = require('./areas/front-desk/ridetools').mountRideTools(app, {
    IS_DRIVER, RIDE_FIELDS, RIDE_SELECT, RIDE_STATUSES, atomic, bad, baseUrl, canAct, cleanRide, fmtWhen,
    getSettings, live, localDate, notifyCustomer, now, num, opts, phonePolicy, publicBase: () => publicBase, push,
    q, quietly, requireRole, rideLine, ridesChanged, scheduleOfferSweep, serviceAdvisor, setSetting, sms,
    stampPlace, str, tellAdvisor, tz, withLinks
  });

  // ---------- public ride requests, and closed days (holidays, inventory days) (src/areas/front-desk/closed.js) ----------
  const { bookReturn, closedDays, closedMessage, closedOn, pausedMessage, shuttlePaused } = require('./areas/front-desk/closed').mountClosed(app, {
    RIDE_FIELDS, bad, cleanRide, contactPhone, dropoffWait, featureOn, getSettings, insertRide,
    kioskConfig: (...a) => kioskConfig(...a), localDate, logClosedDays: (...a) => logClosedDays(...a), requireRole, serviceRadius,
    setSetting, tz
  });
  // ---------- the logo (branded look) and the business's own web address (src/areas/customer/brand.js) ----------
  const { dataImage, isJpeg } = require('./areas/customer/brand').mountBrand(app, {
    bad, baseUrl, bookReturn, cleanRide, clientIp, closedMessage, closedOn, featureOn, getSettings, insertRide,
    limits, notifyCustomer, onlyIf, pausedMessage, pub, pushNewRide, q, requireRole, serviceRadius, setSetting,
    shareableSettings, shuttlePaused, str, trackCode
  });
  // ---------- the lobby kiosk: booking, pick-up-later times, the ride board, check-in, tablet health (src/areas/customer/kiosk.js) ----------
  const { atLocal, kioskConfig, pickSlots } = require('./areas/customer/kiosk').mountKiosk(app, {
    IS_DRIVER, bad, baseUrl, brandName, canAct, cleanRide, clientIp, closedDays, closedMessage, closedOn,
    contactPhone, dataImage, estimateWait, featureOn, fmtWhen, geocode: (...a) => geocode(...a), getSettings,
    insertRide, isJpeg, jobsHere, kioskLimit, limits, live, lookupAddress: (...a) => lookupAddress(...a),
    milesFromDealer, notifyCustomer, now, opts, page: (...a) => page(...a), pausedMessage, placeWord, plan, push,
    pushNewRide, q, qrText, quietly, requireRole, resting, ridesChanged, serviceRadius, setSetting, shuttlePaused,
    str, tz
  });
  // ---------- parts runs (src/areas/parts/parts.js) ----------
  require('./areas/parts/parts').mountParts(app, {
    q, express, requireRole, canAct, featureOn, plan, getSettings, setSetting, bad, str, num, now, tz, placeWord, brandName, baseUrl, live, push, quietly, atomic, randomToken,
    IS_DRIVER, sms, mailer, toE164, geocode: (text) => Promise.race([Promise.resolve(opts.geocoder ? opts.geocoder(text) : lookupAddress(text)), new Promise((_, no) => setTimeout(() => no(new Error('slow')), 6000))]),
  });
  // ---------- the manager side: feedback, daily summary, schedule, vehicle care (src/areas/manager/manager.js) ----------
  const crew = require('./areas/manager/crew').mountCrew(app, {
    featureOn, q, express, requireRole, getSettings, setSetting, bad, str, num, now, tz, localDate, nextDay, localMidnight, push, quietly, atomic, IS_DRIVER, IS_PORTER, live,
  });
  const managerKit = require('./areas/manager/manager').mountManager(app, {
    featureOn, q, requireRole, getSettings, setSetting, bad, str, num, now, tz, localDate, nextDay, localMidnight, push, quietly, mailer, jobsHere, resting, atomic,
    trackedRide, limits, clientIp, IS_DRIVER, IS_PORTER, RIDE_SELECT, buildDailyReport: (...a) => buildDailyReport(...a), live, crew, more,
  });
  // ---------- small-operator tools: papers, van costs, fee places, safe driving, crew car (src/areas/manager/more.js) ----------
  require('./areas/manager/more').mountMore(app, Object.assign(more, {
    db, q, express, requireRole, featureOn, getSettings, bad, str, num, now, tz, localDate, push, quietly, jobsHere, resting, crew, IS_DRIVER, distanceKm,
  }));
  // ---------- repeating trips, loop routes, quick drive, accessible log (src/areas/manager/trips.js) ----------
  require('./areas/manager/trips').mountTrips(app, Object.assign(more, {
    atLocal, cleanRide, insertRide, pushNewRide, ridesChanged, scheduleOfferSweep, live, atomic, openShift, closeShifts, publicUser, baseUrl, randomToken, brandName,
    limits, clientIp, QRCode, canAct, pub: path.join(__dirname, '..', 'public'), path,
  }));
  // ---------- easter eggs (weather, ride milestones), the morning snow warning, and the team's weekly goal (src/areas/manager/extras.js) ----------
  const { afterRidesChanged, forecastNote } = require('./areas/manager/extras').mountExtras(app, {
    getSettings, jobsHere, live, localDate, localMidnight, opts, push, q, quietly, requireRole, resting,
    setSetting, tz
  });
  // ---------- paper run sheet (src/areas/front-desk/runsheet.js) ----------
  require('./areas/front-desk/runsheet').mountRunSheet(app, { q, requireRole, tz, localDate, brandName, contactPhone });
  // ---------- vans in the shop on set days (src/areas/manager/vanout.js) ----------
  const vanOut = require('./areas/manager/vanout').mountVanOut(app, { db, q, requireRole, bad, localDate, live, ridesChanged });
  app.locals.vanOutTick = vanOut.tick;
  if (jobsHere) { setTimeout(() => { try { vanOut.tick(); } catch (e) { console.error('Van dates failed:', e.message); } }, 5000).unref(); setInterval(() => { if (gone()) return; try { vanOut.tick(); } catch (e) { console.error('Van dates failed:', e.message); } }, 600000).unref(); }
  // ---------- messages to drivers, notes for the next driver, break reminders (src/areas/driver/teamnotes.js) ----------
  const teamNotes = require('./areas/driver/teamnotes').mountTeamNotes(app, { db, q, requireRole, bad, now, live, push, quietly, getSettings, featureOn, IS_DRIVER });
  app.locals.breakTick = teamNotes.breakTick;
  if (jobsHere) setInterval(() => { if (gone()) return; try { teamNotes.breakTick(); } catch (e) { console.error('Break reminders failed:', e.message); } }, 5 * 60000).unref();
  // ---------- driver achievements (src/areas/driver/achievements.js) ----------
  require('./areas/driver/achievements').mountAchievements(app, { db, q, requireRole, tz });
  // ---------- lost and found (src/areas/manager/lostfound.js) ----------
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
  const lostKit = require('./areas/manager/lostfound').mountLost(app, { db, q, requireRole, bad, now, getSettings, sms, toE164, smsLog, contactPhone, canAct, live, push });
  app.locals.lostNudge = lostKit.nudge;
  if (jobsHere) setInterval(() => { if (gone()) return; try { lostKit.tidy(); } catch (e) { console.error('Lost and found tidy failed:', e.message); } }, 6 * 3600000).unref();
  // ---------- Settings → Billing: a hosted business pays for what it uses (src/areas/manager/plan.js) ----------
  require('./areas/manager/plan').mountPlan(app, {
    bad, baseUrl, opts, requireRole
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
  // ---------- the desk board (BDC and advisors) and the late and closed days record (src/areas/front-desk/desk.js) ----------
  const { logClosedDays } = require('./areas/front-desk/desk').mountDesk(app, {
    IS_DRIVER, RIDE_SELECT, breakOf, db, liveRoute, localDate, now, q, requireRole, rideProgress
  });
  // ---------- the customer's side: today's message to riders, spectator links, actions from the tracking page (src/areas/customer/tracking.js) ----------
  const { tellStaff } = require('./areas/customer/tracking').mountTracking(app, {
    IS_DRIVER, atomic, bad, baseUrl, cleanRide, clientIp, closedDays, contactPhone, featureOn, fmtWhen, fmtWhenEs,
    forecastNote, getSettings, hashToken, kioskConfig, limits, live, liveRoute, localDate, managerKit, now,
    phonePolicy, pickSlots, push, q, quietly, requireRole, rideCalendar: (...a) => rideCalendar(...a), rideLine,
    rideProgress, ridesChanged, scheduleOfferSweep, sendPhoto, setSetting, sms, smsLog, stats, str, tipList,
    trackedRide
  });
  // ---------- settings and phone notification sign-up (src/areas/manager/settings.js) ----------
  require('./areas/manager/settings').mountSettings(app, {
    DEFAULT_SETTINGS, MAP_KEYS, RESERVED_PATHS, YES_NO_SETTINGS, bad, customerWipe: () => customerWipe, db,
    getSettings, nightlyBackup: () => nightlyBackup, push, q, requireRole,
    resetSignOutSchedule: (...a) => resetSignOutSchedule(...a), shareableSettings
  });
  // ---------- nightly and timed jobs: end of shift, sign-out, customer-info wipe, backups, server numbers, daily report, year in rides (src/areas/nightly/jobs.js) ----------
  const { CHECK_EVERY_DAYS, buildDailyReport, customerWipe, keepDays, lastCheck, nightlyBackup, resetSignOutSchedule, runBackupCheck } = require('./areas/nightly/jobs').mountJobs(app, {
    APP_VERSION, OPEN_STATUSES, RIDE_SELECT, anyPlaceOn: (...a) => anyPlaceOn(...a), bad, closeShifts, db,
    geoCache: () => geoCache, getSettings, gone, jobsHere, live, localDate, mailer, now, offsite: () => offsite,
    opts, publicBase: () => publicBase, push, q, quietly, requireRole, resting, rideReminders, ridesChanged,
    setSetting, staleNightly, stats, tz
  });
  // ---------- reports (src/areas/manager/reports.js) ----------
  require('./areas/manager/reports').mountReports(app, {
    OPEN_STATUSES, RIDE_SELECT, bad, localDate, now, q, requireRole, tz
  });
  // ---------- the business phone number: texts and calls in and out (src/areas/manager/phone.js) ----------
  const { digits10 } = require('./areas/manager/phone').mountPhone(app, {
    IS_DRIVER, RIDE_SELECT, bad, baseUrl, bookFromReady, contactPhone, fmtWhen, fmtWhenEs, getSettings, limits,
    live, now, phonePolicy, prettyPhone, push, q, quietly, requireRole, ridesChanged, sms, smsLog, str, tellStaff,
    waitingForReady
  });
  // ---------- warranty claims, the ride log, and customer texting (admin) (src/areas/manager/exports.js) ----------
  require('./areas/manager/exports').mountExports(app, {
    RIDE_SELECT, bad, getSettings, localDate, now, placeWord, q, requireRole, sms, smsLog, tz
  });
  // ---------- the Server page: version and updates, businesses on this PC, backup places, driver app updates (src/areas/owner/server.js) ----------
  const { allStats, anyPlaceOn, bizDomain, bizOut, bizUrl, bizzes, coresInfo, dataDir, diskFree, fileSize, fromPrimary, offsite, placesList, serverSetting, siteBase, updaterState } = require('./areas/owner/server').mountServer(app, {
    APP_VERSION, CHANGELOG, bad, baseUrl, bus, homeInfo: (...a) => homeInfo(...a), localDate, now, opts, q,
    rawLive, requireRole, stats, str
  });
  // ---------- the owner's Monday email of every business (src/areas/owner/mondays.js) ----------
  require('./areas/owner/mondays').mountMondays(app, {
    bad, bizDomain, bizzes, getSettings, gone, hosted, jobsHere, localDate, mailer, opts, publicBase: () => publicBase, q,
    requireRole, setSetting, tz
  });
  // ---------- Prospects: the owner's small CRM (src/areas/owner/prospects.js) ----------
  require('./areas/owner/prospects').mountProspects(app, {
    bad, bizzes, gone, hosted, jobsHere, localDate, mailer, q, requireRole, tz,
    ownerBase: () => String(getSettings().link_base || opts.publicUrl || getSettings().site_url || process.env.PUBLIC_URL || publicBase || '').trim().replace(/\/+$/, ''),
  });
  // ---------- owner tools: demo requests, own-server licenses, takeover, messages from businesses (src/areas/owner/owner.js) ----------
  const { SUPPORT_HOOK_RE, relAvailable, supportToDiscord } = require('./areas/owner/owner').mountOwner(app, {
    bad, bizDomain, bizzes, dataDir, getSettings, gone, hosted, jobsHere, mailer, opts,
    publicBase: () => publicBase, push, q, quietly, requireRole, setSetting, siteBase, str, tz
  });
  // ---------- site-down watch: own-server businesses that stop checking in (src/areas/owner/sitewatch.js) ----------
  const { homeInfo } = require('./areas/owner/sitewatch').mountSiteWatch(app, {
    SUPPORT_HOOK_RE, bad, bizDomain, bizOut, bizUrl, bizzes, db, getSettings, hosted, jobsHere, mailer, opts, push,
    q, quietly, relAvailable, requireRole, setSetting, siteVisits, sms, str, supportToDiscord, tz
  });
  // ---------- payments (Stripe) and build-your-plan prices: the owner (src/areas/owner/payments.js) ----------
  require('./areas/owner/payments').mountPayments(app, {
    APP_VERSION, allStats, bad, bizOut, bizzes, bus, coresInfo, diskFree, fileSize, fromPrimary, getSettings,
    logbook, now, opts, publicBase: () => publicBase, q, requireRole, siteBase, updaterState
  });
  // ---------- health emails to the owner (src/areas/owner/healthmail.js) ----------
  require('./areas/owner/healthmail').mountHealth(app, {
    allStats, bad, bizzes, dealerOrigin, diskFree, fromPrimary, getSettings, gone, hosted, jobsHere, lastCheck,
    logbook, mailer, now, opts, placesList, publicBase: () => publicBase, q, requireRole, setSetting, tz
  });
  // ---------- page speed on real devices (src/areas/owner/speed.js) ----------
  const { needBackups } = require('./areas/owner/speed').mountSpeed(app, {
    CHECK_EVERY_DAYS, allStats, bad, clientIp, coresInfo, getSettings, lastCheck, limits, now, opts, q,
    requireRole, runBackupCheck, serverSetting
  });
  // ---------- removing staff: everyone at once, or one person (src/areas/sign-in/people.js) ----------
  require('./areas/sign-in/people').mountPeople(app, {
    bad, closeShifts, db, isOwner, isSuper, live, needBackups, now, opts, q, requireRole, ridesChanged, rolesOf
  });
  // ---------- help, suggestions and messages to Turas Lúbtha (src/areas/owner/messages.js) ----------
  require('./areas/owner/messages').mountMessages(app, {
    bad, getSettings, limits, now, opts, ownerSupport, q, requireRole, str
  });
  // ---------- QR codes and share links (src/areas/front-desk/share.js) ----------
  const { firstSteps } = require('./areas/front-desk/share').mountShare(app, {
    bad, baseUrl, featureOn, getSettings, num, q, qrText, requireRole, setSetting, trackedRide
  });
  // ---------- geocoding (address search) (src/areas/customer/geocode.js) ----------
  const { geoCache, geocode, lookupAddress } = require('./areas/customer/geocode').mountGeocode(app, {
    bad, clientIp, countMap, dealerOrigin, getSettings, limits, opts, q, requireRole, setSetting, str
  });
  // ---------- pages ----------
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
  // ---------- first-run setup, and the customer's add-to-calendar file (src/areas/sign-in/setup.js) ----------
  const { rideCalendar } = require('./areas/sign-in/setup').mountSetup(app, {
    DEFAULT_SETTINGS, SESSION_DAYS, bad, baseUrl, brandName, clientIp, contactPhone, db, fullName, getSettings,
    gone, homeOf, hosted, jobsHere, limits, now, num, page, pub, q, setSessionCookie, setSetting, str, trackedRide
  });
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
