// Many businesses on one PC, each in its own separate space.
//
// The PC's own shuttle (the "home" business, data/shuttle.db) runs exactly as before at its own
// address. Every other business gets its own database file (data/businesses/<name>/shuttle.db)
// and its own address, <name>.turaslubtha.com. Nothing is shared between them: staff, rides,
// customers, settings and backups all live in that business's own file.
//
// The directory (data/directory.db) only lists the businesses and holds the one-time sign-in
// hand-offs from the shared sign-in page. No staff or customer details are kept in it.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const NAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;
// Names that are other parts of the system (or easy to mistake for them).
const RESERVED = new Set(['app', 'www', 'website', 'mail', 'email', 'smtp', 'api', 'admin', 'home', 'login', 'signin', 'sign-in',
  'help', 'support', 'status', 'docs', 'blog', 'static', 'cdn', 'assets', 'ftp', 'ns1', 'ns2', 'turaslubtha', 'turas', 'demo', 'test', 'pc', 'backup', // takeover: each machine's own address
  // pages and folders of the website itself (turaslubtha.com/<name> is a business)
  'index', 'privacy', 'terms', '404', 'es', 'en', 'css', 'js', 'img', 'icons', 'brand', 'vendor', 'auth', 'setup', 'reset', 'logout', 'healthz', 'pricing', 'features', 'about', 'contact',
  'driver', 'drivers', 'get', 'download', 'downloads', 'manifest', 'well-known']);
const HANDOFF_SECONDS = 60;

// What a business can use: everything optional, set per business by the owner (Server →
// Businesses) from a plan, then switched off by the business itself where they don't need it
// (Settings → Features). Core dispatch (rides, drivers, vans, the driver page) is never optional.
// [key, label, what it is, category]
const FEATURES = [
  ['advisor', 'Front desk', 'A page for service advisors or front desk staff to book rides and follow their customers', 'booking'],
  ['bdc', 'Customer calls desk (BDC)', 'A page for a phone team: find a customer, tell them where the shuttle is, book for an advisor', 'booking'],
  ['request', 'Customers book their own rides', 'The ride request page, its link and QR code', 'booking'],
  ['move', 'Customers move their own ride', 'A new time from the tracking link, inside your shuttle hours; the desk and driver are told', 'booking'],
  ['kiosk', 'Lobby kiosk', 'A tablet where customers book their own ride', 'booking'],
  ['texting', 'Texts and calls through the business number', 'Twilio, SignalWire or Telnyx: texts, bridged calls, replies on the ride', 'booking'],
  ['offers', 'Ride offers', 'New rides are offered to the closest driver first', 'dispatch'],
  ['livemap', 'Live maps on the desks', 'Vans and rides on a map on Overview, the advisor desk and Customer calls', 'dispatch'],
  ['busy', 'Busy meter and wait times', 'How long a new ride would wait, on the desks and the request page', 'dispatch'],
  ['spectate', 'Watch-only map links', 'Live map links managers can share', 'dispatch'],
  ['breaks', 'Breaks and lunch', 'Drivers tap On break: no rides are offered, and the desks see when they’re back', 'dispatch'],
  ['schedule', 'Driver schedule', 'A week of shifts, My shifts for drivers, and who’s on today at the front desk', 'team'],
  ['timeoff', 'Time off requests', 'Drivers ask for days off; a manager approves with one tap', 'team'],
  ['swaps', 'Shift swaps', 'Drivers offer a shift they can’t make; someone else takes it', 'team'],
  ['staffing', 'Staffing suggestions', 'Hours that usually need more drivers than you’ve planned', 'team'],
  ['timesheets', 'Timesheets', 'Hours each driver worked next to their schedule, breaks taken out, with a CSV for payroll', 'team'],
  ['backup', 'Backup drivers (porters)', 'The Porter role, and Call in a backup when you’re short', 'team'],
  ['incidents', 'Problem reports', 'Drivers report damage, accidents and breakdowns with photos', 'fleet'],
  ['care', 'Van care', 'Miles per van and service due reminders', 'fleet'],
  ['checklist', 'Pre-shift checklist', 'Drivers check the van before a shift', 'fleet'],
  ['fuel', 'Fuel and charging log', 'Drivers log fill-ups and charges; cost and miles per gallon per van', 'fleet'],
  ['ratings', 'Customer ratings', 'Customers rate their ride; low ratings alert managers. Drivers never see them', 'customers'],
  ['tips', 'Driver tips', 'Drivers add their own Venmo, Cash App, PayPal, Zelle and more. Customers see it after the ride, and tips go straight to the driver', 'customers'],
  ['reports', 'Reports', 'Ride, driver and van reports, and CSV downloads', 'reports'],
  ['costs', 'Cost per ride', 'Your cost per mile and drivers’ pay give a cost per ride, by week or month', 'reports'],
  ['monthly', 'Monthly one-pager', 'A one-page PDF of the month: rides, on time, ratings, drivers, cost per ride. Emailed on the 1st', 'reports'],
  ['summary', 'Daily email', 'The day’s rides, ratings and anything that needs a look, every evening or morning', 'reports'],
  ['parts', 'Parts runs', 'The parts counter: deliveries to shops on timed runs, photo proof, and a link for each shop', 'extras'],
  ['qr', 'QR codes & links page', 'Printable QR codes for customers and staff', 'extras'],
  ['branding', 'Your own logo, icon and banner', 'Colors can always be changed', 'extras'],
  ['help', 'Help & suggestions button', 'Staff can send a question, idea or problem', 'extras'],
  // Small-operator tools (src/areas/manager/more.js, src/areas/manager/trips.js): each starts off.
  ['hours', 'Shuttle hours and pause', 'Your hours and who the shuttle is for, on the booking page; pause the shuttle with a note when it can’t run', 'booking'],
  ['returns', 'Ride back on a later day', 'Book the ride back (a flight home, a car ready tomorrow) with the first ride', 'booking'],
  ['flights', 'Flight pickups', 'A flight number on the ride; riders tap Landed, At baggage claim or At the curb from their tracking link', 'booking'],
  ['accessible', 'Accessible rides', 'Riders can ask for a wheelchair-accessible van; a log shows how each request was filled', 'customers'],
  ['repeats', 'Repeating and group trips', 'Rides booked on their own every week (crew pickups), with riders and bags', 'dispatch'],
  ['loops', 'Loop routes', 'Fixed stops driven in a loop, with a live map and next-van times for riders', 'dispatch'],
  ['quickdrive', 'Quick drive for desk staff', 'Front desk staff who also drive start and end a shift with one tap from their own page', 'team'],
  ['records', 'Driver and van papers', 'License, insurance, registration and permit dates, reminders before they run out, and a packet for your insurer', 'fleet'],
  ['expenses', 'Repairs and van costs', 'Repairs, tires and other bills per van; they add to the cost per ride', 'fleet'],
  ['safedriving', 'Safe-driving flags', 'Speeding and hard stops from drivers’ phones while on shift', 'fleet'],
  ['crewcar', 'Crew car log', 'Lend a car to a flight crew or guest: who, when, miles and fuel, and when it came back', 'fleet'],
  ['achievements', 'Driver achievements', 'Drivers see their own rides, miles and people helped, and earn badges for milestones. Just for fun; only they see theirs', 'team'],
  ['lostfound', 'Lost and found', 'Drivers note something left in the van, with a photo; the customer gets a text and the desk keeps the list', 'customers'],
  ['again', 'Book this again', 'After a finished ride, the customer’s tracking page offers the same ride on a new day, already filled in', 'booking'],
  ['places', 'Airport trip count', 'Counts each van’s trips into an airport or other fee place, to check the bill', 'reports'],
];
// How the switches are grouped on Settings → Features, the plan editor and the website.
const CATEGORIES = [['booking', 'Booking'], ['dispatch', 'Dispatch'], ['team', 'Team'], ['fleet', 'Fleet'], ['customers', 'Customers'], ['reports', 'Reports'], ['extras', 'Extras']];
// Parts of a bigger feature: off when the feature they belong to is off.
const DEPENDS = { timeoff: 'schedule', swaps: 'schedule', staffing: 'schedule', timesheets: 'schedule', fuel: 'care', costs: 'reports', move: 'request', monthly: 'reports', again: 'request' };
const LIMITS = [['max_drivers', 'Most drivers'], ['max_vans', 'Most vans']];
const FEATURE_KEYS = FEATURES.map(([k]) => k);
// Features that start off: a manager turns them on under Settings → Features (stored in features_on).
const OPT_IN = ['tips', 'hours', 'returns', 'flights', 'accessible', 'repeats', 'loops', 'quickdrive', 'records', 'expenses', 'safedriving', 'crewcar', 'places', 'lostfound', 'again', 'achievements'];
// Add-ons: not part of any plan's feature list. Paid for one at a time (each lobby kiosk is a monthly
// add-on); a plan can include some. A business's plan says how many it has (plan.kiosks).
const ADDONS = ['kiosk', 'parts'];
// Parts runs: off, an add-on next to the shuttle, or the Shuttle + Parts bundle (which adds
// "Ask a shuttle driver": parts can ask a shuttle driver to carry a part).
const PARTS_MODES = ['off', 'addon', 'bundle'];
const MAX_KIOSKS = 20;
const kioskCount = (v, d = 0) => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n >= 0 ? Math.min(n, MAX_KIOSKS) : d; };

// Plans the owner sells. Prices are defaults; the owner changes them on the Server page.
// features: what's included (anything not listed is off). limits: 0 = no limit.
const PLAN_PRESETS = [
  // Free always has reports, the busy meter and your own logo; everything else is paid.
  { key: 'free', name: 'Free', price: 0, blurb: 'One van, the basics. Try it for as long as you like.',
    features: ['reports', 'costs', 'busy', 'branding', 'incidents', 'breaks'], limits: { max_vans: 1, max_drivers: 2 }, kiosks: 0 },
  { key: 'starter', name: 'Starter', price: 49, blurb: 'A small shop or hotel with a van or two.',
    features: ['reports', 'costs', 'busy', 'branding', 'advisor', 'request', 'move', 'texting', 'livemap', 'qr', 'help', 'incidents', 'breaks', 'schedule', 'timeoff', 'swaps', 'staffing', 'timesheets', 'backup', 'care', 'checklist', 'fuel', 'ratings', 'tips', 'summary', 'monthly', 'hours', 'returns', 'accessible', 'quickdrive', 'records', 'expenses', 'lostfound', 'again', 'achievements'], limits: { max_vans: 2, max_drivers: 5 }, kiosks: 0 },
  { key: 'dealer', name: 'Dealer', price: 129, blurb: 'A busy store: phone team, reports, your own look.',
    features: ['advisor', 'bdc', 'request', 'move', 'texting', 'offers', 'livemap', 'busy', 'spectate', 'reports', 'costs', 'qr', 'branding', 'help', 'incidents', 'breaks', 'schedule', 'timeoff', 'swaps', 'staffing', 'timesheets', 'backup', 'care', 'checklist', 'fuel', 'ratings', 'tips', 'summary', 'monthly', 'hours', 'returns', 'flights', 'accessible', 'repeats', 'loops', 'quickdrive', 'records', 'expenses', 'safedriving', 'crewcar', 'places', 'lostfound', 'again', 'achievements'], limits: { max_vans: 6, max_drivers: 15 }, kiosks: 0 },
  { key: 'group', name: 'Group', price: 249, blurb: 'Several rooftops or a big fleet. Everything, and room to grow.',
    features: FEATURE_KEYS.filter((k) => !ADDONS.includes(k)), limits: { max_vans: 15, max_drivers: 0 }, kiosks: 1, parts: 'bundle' },
];
// The plans as shipped. The owner can rename them and change what each includes (Server page);
// those edits are kept in the directory and laid over these (see applyPlanEdits).
const DEFAULT_PLANS = JSON.parse(JSON.stringify(PLAN_PRESETS));
// Free trials are for the smaller plans; Group (enterprise) is set up with us instead.
// The owner can switch the trial off for either one.
const TRIAL_CAN = ['starter', 'dealer'];
const TRIAL_TIERS = [...TRIAL_CAN];
// Another copy of the site (a second core) may have changed the plans: look again now and then.
let refreshPlans = () => {}; let refreshedAt = 0;
function freshPlans() { if (Date.now() - refreshedAt > 3000) { refreshedAt = Date.now(); try { refreshPlans(); } catch { /* keep what we have */ } } return PLAN_PRESETS; }
const presetOf = (key) => freshPlans().find((p) => p.key === key) || null;
const oneLine = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
// One plan's edits, cleaned: name, blurb, features, limits, trial.
function cleanPlanEdit(key, e = {}) {
  const d = DEFAULT_PLANS.find((x) => x.key === key); if (!d || !e || typeof e !== 'object') return null;
  const out = {};
  const name = oneLine(e.name, 24); if (name) out.name = name;
  if (e.blurb !== undefined) out.blurb = oneLine(e.blurb, 160);
  if (Array.isArray(e.features)) out.features = FEATURE_KEYS.filter((k) => !ADDONS.includes(k) && e.features.includes(k));
  if (e.limits && typeof e.limits === 'object') {
    out.limits = {};
    for (const [k] of LIMITS) { const n = Math.floor(Number(e.limits[k])); out.limits[k] = Number.isFinite(n) && n > 0 ? Math.min(n, 9999) : 0; }
  }
  if (e.kiosks !== undefined) out.kiosks = kioskCount(e.kiosks, d.kiosks);
  if (PARTS_MODES.includes(e.parts)) out.parts = e.parts;
  if (TRIAL_CAN.includes(key) && e.trial !== undefined) out.trial = !!e.trial;
  return out;
}
// Lay the owner's edits over the shipped plans (in place, so everything that holds PLAN_PRESETS sees them).
function applyPlanEdits(edits = {}) {
  for (const p of PLAN_PRESETS) {
    const d = DEFAULT_PLANS.find((x) => x.key === p.key); const e = cleanPlanEdit(p.key, edits[p.key]) || {};
    p.name = e.name || d.name; p.blurb = e.blurb ?? d.blurb;
    p.features = e.features ? [...e.features] : [...d.features];
    p.limits = { ...d.limits, ...(e.limits || {}) };
    p.kiosks = e.kiosks ?? d.kiosks;
    p.parts = e.parts || d.parts || 'off';
  }
  TRIAL_TIERS.length = 0;
  for (const k of TRIAL_CAN) if (!(edits[k] && edits[k].trial === false)) TRIAL_TIERS.push(k);
}
const isDate = (v) => typeof v === 'string' && !Number.isNaN(Date.parse(v));
// A plan from a preset ("starter"), ready to save.
function planFromPreset(key) {
  const p = presetOf(key); if (!p) return null;
  const features = {}; for (const k of FEATURE_KEYS) features[k] = p.features.includes(k);
  return cleanPlan({ tier: p.key, features, limits: p.limits, kiosks: p.kiosks || 0, parts: p.parts || 'off' });
}
function cleanPlan(p = {}) {
  const features = {};
  for (const [k] of FEATURES) features[k] = !(p.features && p.features[k] === false);
  const limits = {};
  for (const [k] of LIMITS) { const n = Math.floor(Number(p.limits && p.limits[k])); limits[k] = Number.isFinite(n) && n > 0 ? Math.min(n, 9999) : 0; }
  const tier = presetOf(p.tier) ? p.tier : 'custom';
  // Kiosks: how many this business has. Plans saved before kiosks were an add-on kept theirs (1).
  const kiosks = p.kiosks === undefined ? (features.kiosk ? 1 : 0) : kioskCount(p.kiosks);
  features.kiosk = kiosks > 0;
  const parts = PARTS_MODES.includes(p.parts) ? p.parts : 'off';
  features.parts = parts !== 'off';
  const out = { tier, features, limits, kiosks, parts };
  // A free trial: the plan above until trial_ends, then Free. trial_ended/trial_was remember a finished one.
  if (isDate(p.trial_ends) && tier !== 'group') out.trial_ends = new Date(p.trial_ends).toISOString();
  if (isDate(p.trial_ended)) { out.trial_ended = new Date(p.trial_ended).toISOString(); out.trial_was = presetOf(p.trial_was) ? p.trial_was : 'custom'; }
  return out;
}
const hash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

// A business's name → a suggested web address name ("Pine Valley Auto" → "pinevalleyauto").
function suggestName(name) {
  return String(name || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '').slice(0, 32);
}

function checkName(slug) {
  const s = String(slug || '').trim().toLowerCase();
  if (!s) return { error: 'Choose a web address name.' };
  if (!NAME_RE.test(s)) return { error: 'Use only letters, numbers and dashes (2–32), starting and ending with a letter or number.' };
  if (s.length < 2) return { error: 'Use at least 2 letters or numbers.' };
  if (RESERVED.has(s)) return { error: `“${s}” is kept for Turas Lúbtha itself. Choose another.` };
  return { slug: s };
}

// How many people a business has, and how busy it is (for the owner's Businesses list).
// Counts only: no names, emails or customer details.
// How a business is using its shuttle, for the owner's Server page: rides lately, the last ride
// and shift, vans in use, and the extra features it switched on.
function usageIn(db) {
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const ago = (days) => new Date(Date.now() - days * 86400000).toISOString();
  const set = Object.fromEntries(db.prepare("SELECT key, value FROM settings WHERE key IN ('features_on','features_off','road_provider')").all().map((x) => [x.key, x.value]));
  // Drive-time lookups and address searches (the free servers have limits; see src/roads.js).
  let maps = null;
  try {
    const day = (d) => new Date(Date.now() - d * 86400000).toISOString().slice(0, 10);
    const rows = db.prepare('SELECT day, source, SUM(n) AS n FROM map_calls WHERE day >= ? GROUP BY day, source').all(day(29));
    const add = (pick) => rows.filter(pick).reduce((t, r) => t + r.n, 0);
    maps = {
      today: add((r) => r.day === day(0)), month: add(() => true),
      free_month: add((r) => r.source === 'free' || r.source === 'estimate'),
      own: ['stadia', 'ors'].includes(set.road_provider) ? set.road_provider : null,
    };
  } catch { /* an older copy without the table */ }
  const list = (v) => String(v || '').split(',').filter(Boolean);
  return {
    // By when the ride was for (not booked), leaving out cancelled ones and rides still to come.
    rides_week: one("SELECT COUNT(*) AS n FROM rides WHERE status <> 'cancelled' AND scheduled_at >= ? AND scheduled_at <= ?", ago(7), ago(0)).n,
    rides_month: one("SELECT COUNT(*) AS n FROM rides WHERE status <> 'cancelled' AND scheduled_at >= ? AND scheduled_at <= ?", ago(30), ago(0)).n,
    rides_prev_week: one("SELECT COUNT(*) AS n FROM rides WHERE status <> 'cancelled' AND scheduled_at >= ? AND scheduled_at < ?", ago(14), ago(7)).n,
    rides_total: one("SELECT COUNT(*) AS n FROM rides WHERE status <> 'cancelled' AND scheduled_at <= ?", ago(0)).n,
    last_ride: one("SELECT MAX(scheduled_at) AS t FROM rides WHERE status <> 'cancelled' AND scheduled_at <= ?", ago(0)).t || null,
    last_shift: one('SELECT MAX(started_at) AS t FROM shifts').t || null,
    vans: one("SELECT COUNT(*) AS n FROM vehicles WHERE status <> 'retired' AND COALESCE(use, 'shuttle') <> 'loaner'").n,
    switched_on: list(set.features_on).filter((k) => OPT_IN.includes(k)),
    switched_off: list(set.features_off).length,
    maps,
  };
}
function peopleIn(db) {
  const one = (sql, ...a) => db.prepare(sql.replace('FROM users WHERE', 'FROM users WHERE COALESCE(support, 0) = 0 AND')).get(...a).n;
  const has = (role) => `(role = '${role}' OR (',' || COALESCE(extra_roles, '') || ',') LIKE '%,${role},%')`;
  const since = new Date(Date.now() - 30 * 86400000).toISOString();
  const last = db.prepare("SELECT MAX(x) AS t FROM (SELECT MAX(updated_at) AS x FROM rides UNION ALL SELECT MAX(last_loc_at) FROM users)").get().t;
  return {
    active: one('SELECT COUNT(*) AS n FROM users WHERE active = 1'),
    managers: one(`SELECT COUNT(*) AS n FROM users WHERE active = 1 AND ${has('admin')}`),
    desk: one(`SELECT COUNT(*) AS n FROM users WHERE active = 1 AND (${has('advisor')} OR ${has('bdc')})`),
    drivers: one(`SELECT COUNT(*) AS n FROM users WHERE active = 1 AND ${has('driver')}`),
    on_shift: one('SELECT COUNT(*) AS n FROM users WHERE active = 1 AND on_duty = 1'),
    waiting_approval: one('SELECT COUNT(*) AS n FROM users WHERE active = 0 AND signup_at IS NOT NULL AND removed_at IS NULL'),
    vans: one("SELECT COUNT(*) AS n FROM vehicles WHERE status <> 'retired'"),
    rides_30d: one('SELECT COUNT(*) AS n FROM rides WHERE created_at >= ?', since),
    last_activity: last || null,
  };
}

// openDb: opens (and brings up to date) a business database.
// makeApp(slug, db, file): builds that business's copy of the shuttle app.
function createBusinesses({ dataDir, openDb, makeApp, log = () => {}, clock = () => Date.now() }) {
  const dirFile = path.join(dataDir, 'directory.db');
  fs.mkdirSync(dataDir, { recursive: true });
  const dir = new DatabaseSync(dirFile);
  dir.exec(`
    PRAGMA busy_timeout = 8000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS businesses (
      slug       TEXT PRIMARY KEY,
      name       TEXT NOT NULL,
      created_at TEXT NOT NULL,
      created_by TEXT,
      paused     INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS plans (     -- features and limits per business (see FEATURES)
      slug  TEXT PRIMARY KEY,
      plan  TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS meta (      -- small facts about this PC, like the shuttle's own address
      key   TEXT PRIMARY KEY,
      value TEXT
    );
    CREATE TABLE IF NOT EXISTS licenses (      -- businesses running their own server: their update key (only its hash is kept)
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      name         TEXT NOT NULL,
      key_hash     TEXT NOT NULL UNIQUE,
      key_hint     TEXT NOT NULL,
      note         TEXT,
      active       INTEGER NOT NULL DEFAULT 1,
      created_at   TEXT NOT NULL,
      last_seen    TEXT,
      last_version TEXT,
      last_ip      TEXT
    );
    CREATE TABLE IF NOT EXISTS support_msgs (  -- "Message Turas Lúbtha" from anyone at any business (Server → Messages)
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL,
      slug       TEXT NOT NULL DEFAULT '',     -- '' = this PC's own shuttle
      business   TEXT NOT NULL DEFAULT '',
      from_name  TEXT NOT NULL DEFAULT '',
      from_role  TEXT NOT NULL DEFAULT '',
      from_email TEXT NOT NULL DEFAULT '',
      kind       TEXT NOT NULL DEFAULT 'help',
      message    TEXT NOT NULL,
      page       TEXT,
      status     TEXT NOT NULL DEFAULT 'new', -- new | done
      sent       TEXT                         -- where it went: "discord, email" (or the error)
    );
    CREATE TABLE IF NOT EXISTS demo_requests ( -- "Book a demo" on the website; kept until deleted on Server → Demo requests
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL,
      name       TEXT NOT NULL,
      business   TEXT NOT NULL,
      email      TEXT NOT NULL,
      phone      TEXT,
      kind       TEXT,
      vans       TEXT,
      best_time  TEXT,
      message    TEXT,
      status     TEXT NOT NULL DEFAULT 'new' -- new | contacted
    );
    CREATE TABLE IF NOT EXISTS email_log ( -- the emails Turas Lúbtha sent on its own (Server → Businesses → Emails sent)
      id       INTEGER PRIMARY KEY AUTOINCREMENT,
      at       TEXT NOT NULL,
      slug     TEXT NOT NULL,            -- '' is the owner's own (the Monday email)
      kind     TEXT NOT NULL,            -- weekly | welcome1 | welcome3 | welcome7 | vans | drivers | trial | invite
      to_addr  TEXT NOT NULL,
      subject  TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS groups (    -- one business with several locations; each location is still its own business
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      name       TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS handoffs (  -- one-time sign-ins from the shared sign-in page; last 60 seconds
      token_hash TEXT PRIMARY KEY,
      slug       TEXT NOT NULL,            -- '' is the home business
      user_id    INTEGER NOT NULL,
      expires_at TEXT NOT NULL
    );
  `);
  // Which group a business is in (none for most: a small shop is just itself).
  if (!dir.prepare('PRAGMA table_info(businesses)').all().some((c) => c.name === 'group_id')) dir.exec('ALTER TABLE businesses ADD COLUMN group_id INTEGER');
  const loaded = new Map(); // slug -> { db, app, file }
  const now = () => new Date().toISOString();
  const fileOf = (slug) => path.join(dataDir, 'businesses', slug, 'shuttle.db');

  const row = (slug) => dir.prepare('SELECT * FROM businesses WHERE slug = ?').get(slug) || null;
  function list() {
    return dir.prepare('SELECT * FROM businesses ORDER BY created_at').all().map((b) => ({ ...b, paused: !!b.paused }));
  }
  function load(slug) {
    if (loaded.has(slug)) return loaded.get(slug);
    if (!row(slug)) return null;
    const file = fileOf(slug);
    const db = openDb(file);
    const entry = { slug, db, file, app: null };
    loaded.set(slug, entry); // before makeApp, so anything it calls back finds it
    try { entry.app = makeApp(slug, db, file); } catch (e) { loaded.delete(slug); try { db.close(); } catch { /* closed */ } throw e; }
    return entry;
  }

  const savePlan = (slug, p) => dir.prepare('INSERT INTO plans (slug, plan) VALUES (?, ?) ON CONFLICT(slug) DO UPDATE SET plan = excluded.plan').run(slug, JSON.stringify(p));
  function getPlan(slug) {
    const r = dir.prepare('SELECT plan FROM plans WHERE slug = ?').get(slug);
    let p; try { p = cleanPlan(r ? JSON.parse(r.plan) : {}); } catch { p = cleanPlan({}); }
    // A free trial that's run out: the business moves to Free. Nothing of theirs is deleted.
    if (p.trial_ends && Date.parse(p.trial_ends) <= clock()) {
      const free = { ...planFromPreset('free'), trial_ended: p.trial_ends, trial_was: p.tier };
      savePlan(slug, free);
      log(`${slug}: free trial of ${(presetOf(p.tier) || { name: 'their plan' }).name} ended; now on Free.`);
      return free;
    }
    return p;
  }
  // plan: a plan name ("starter"), { preset: 'starter' }, or { tier, features, limits }.
  // trial_days: start (or restart) a free trial of that many days from now; 0 ends it; left out keeps
  // the trial that's running, if the plan stays the same.
  function setPlan(slug, plan, { at = clock() } = {}) {
    const preset = typeof plan === 'string' ? plan : plan && plan.preset;
    const p = (preset && planFromPreset(preset)) || cleanPlan(typeof plan === 'object' ? plan : {});
    const before = (() => { const r = dir.prepare('SELECT plan FROM plans WHERE slug = ?').get(slug); try { return r ? JSON.parse(r.plan) : null; } catch { return null; } })();
    const days = plan && typeof plan === 'object' && plan.trial_days !== undefined ? Math.floor(Number(plan.trial_days)) : undefined;
    if (TRIAL_TIERS.includes(p.tier) && Number.isFinite(days) && days > 0) p.trial_ends = new Date(at + Math.min(days, 365) * 86400000).toISOString();
    else if (days === undefined && before && isDate(before.trial_ends) && before.tier === p.tier && p.tier !== 'group') p.trial_ends = before.trial_ends;
    if (before && isDate(before.trial_ended) && !p.trial_ends) { p.trial_ended = before.trial_ended; p.trial_was = before.trial_was; }
    savePlan(slug, p);
    return p;
  }

  // The hidden "Turas Lúbtha support" manager the owner uses to open a business. It can't sign in
  // with a password and never shows in the business's staff lists or counts.
  const SUPPORT_EMAIL = 'support@turaslubtha.invalid';
  function supportUser(slug) {
    const { db } = load(slug);
    let u = db.prepare('SELECT id FROM users WHERE support = 1').get();
    if (!u) {
      const id = Number(db.prepare("INSERT INTO users (name, email, role, password_hash, super_admin, support) VALUES ('Turas Lúbtha support', ?, 'admin', ?, 1, 1)")
        .run(SUPPORT_EMAIL, `!${crypto.randomBytes(24).toString('hex')}`).lastInsertRowid);
      u = { id };
    }
    db.prepare('UPDATE users SET active = 1, role = \'admin\', super_admin = 1 WHERE id = ?').run(u.id);
    return u.id;
  }
  // A one-time pass for the owner into a business, as support.
  function visit(slug) { return makeHandoff(slug, supportUser(slug)); }

  function create({ slug, name, by, plan, settings, group_id: groupId = null }) {
    const checked = checkName(slug);
    if (checked.error) return checked;
    const nm = String(name || '').trim().slice(0, 120);
    if (!nm) return { error: 'Enter the business name.' };
    if (row(checked.slug) || getMeta('home_slug') === checked.slug) return { error: `${checked.slug} is already taken. Choose another.` };
    const file = fileOf(checked.slug);
    if (fs.existsSync(file)) return { error: `There is already a database for ${checked.slug} on this PC. Choose another name.` };
    if (groupId != null && !groupRow(groupId)) return { error: 'No such group.' };
    dir.prepare('INSERT INTO businesses (slug, name, created_at, created_by, group_id) VALUES (?, ?, ?, ?, ?)').run(checked.slug, nm, now(), by || null, groupId ?? null);
    let entry;
    try { entry = load(checked.slug); } catch (e) {
      dir.prepare('DELETE FROM businesses WHERE slug = ?').run(checked.slug);
      return { error: `Couldn't create it: ${e.message}` };
    }
    // The business's name goes in as a starting point; its owner can change it during setup.
    const put = entry.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    put.run('dealer_name', nm);
    // Starting settings chosen by the owner; the business's owner sees them filled in on Setup.
    const START = { business_type: /^(dealership|shuttle)$/, place_word: /^[\p{L} '&-]{1,30}$/u, timezone: /^[A-Za-z_]+(\/[A-Za-z_+-]+){0,2}$/, brand_color: /^#[0-9a-fA-F]{6}$/, brand_dark: /^#[0-9a-fA-F]{6}$/ };
    for (const [k, re] of Object.entries(START)) {
      const v = settings && settings[k] != null ? String(settings[k]).trim() : '';
      if (v && re.test(v)) put.run(k, v);
    }
    setPlan(checked.slug, plan || {});
    const code = (entry.db.prepare("SELECT value FROM settings WHERE key = 'setup_code'").get() || {}).value || '';
    log(`Created business ${checked.slug} (${nm})${by ? ` for ${by}` : ''}.`);
    return { business: { ...row(checked.slug), paused: false }, setup_code: code };
  }

  function setPaused(slug, paused) {
    const r = dir.prepare('UPDATE businesses SET paused = ? WHERE slug = ?').run(paused ? 1 : 0, slug);
    return r.changes > 0;
  }

  // Details for Admin → Server → Businesses, read from each business's own settings.
  function details(slug) {
    const b = row(slug); if (!b) return null;
    let setupDone = false, staff = 0, displayName = b.name, setupCode = '', people = null, usage = null;
    try {
      const { db } = load(slug);
      const s = Object.fromEntries(db.prepare("SELECT key, value FROM settings WHERE key IN ('setup_done','dealer_name','setup_code')").all().map((x) => [x.key, x.value]));
      setupDone = s.setup_done === '1'; displayName = s.dealer_name || b.name; setupCode = setupDone ? '' : (s.setup_code || '');
      staff = db.prepare('SELECT COUNT(*) AS n FROM users WHERE active = 1').get().n;
      people = peopleIn(db);
      try { usage = usageIn(db); } catch (e) { log(`Usage for ${slug} failed: ${e.message}`); }
    } catch (e) { log(`Reading ${slug} failed: ${e.message}`); }
    const g = b.group_id ? groupRow(b.group_id) : null;
    return { group: g ? { id: g.id, name: g.name } : null, slug: b.slug, name: displayName, created_at: b.created_at, paused: !!b.paused, setup_done: setupDone, setup_code: setupCode, staff, people, usage, plan: getPlan(slug), emails_off: emailsOff(slug) };
  }

  // ---------- one-time hand-offs from the shared sign-in page ----------
  function makeHandoff(slug, userId) {
    const token = crypto.randomBytes(24).toString('base64url');
    dir.prepare('DELETE FROM handoffs WHERE expires_at < ?').run(now());
    dir.prepare('INSERT INTO handoffs (token_hash, slug, user_id, expires_at) VALUES (?, ?, ?, ?)')
      .run(hash(token), slug, userId, new Date(Date.now() + HANDOFF_SECONDS * 1000).toISOString());
    return token;
  }
  // Used once, only at the business it was made for, within 60 seconds.
  function redeemHandoff(slug, token) {
    if (!token || String(token).length > 100) return null;
    const h = hash(token);
    const r = dir.prepare('SELECT * FROM handoffs WHERE token_hash = ?').get(h);
    if (!r) return null;
    dir.prepare('DELETE FROM handoffs WHERE token_hash = ?').run(h);
    if (r.slug !== slug || r.expires_at < now()) return null;
    return r.user_id;
  }

  // ---------- groups: one business with several locations ----------
  // Each location keeps its own database, staff, rides and settings. The group only says which
  // locations belong together, so their people can move between them and see them side by side.
  const groupRow = (id) => (id ? dir.prepare('SELECT * FROM groups WHERE id = ?').get(id) || null : null);
  function groupOf(slug) {
    const b = row(slug); return b && b.group_id ? groupRow(b.group_id) : null;
  }
  function groupMembers(id) {
    return dir.prepare('SELECT * FROM businesses WHERE group_id = ? ORDER BY created_at, slug').all(id).map((b) => ({ ...b, paused: !!b.paused }));
  }
  function makeGroup(name) {
    const nm = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!nm) return { error: 'Give the group a name.' };
    return { group: groupRow(Number(dir.prepare('INSERT INTO groups (name, created_at) VALUES (?, ?)').run(nm, now()).lastInsertRowid)) };
  }
  function renameGroup(id, name) {
    const nm = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!nm) return { error: 'Give the group a name.' };
    if (!groupRow(id)) return { error: 'No such group.' };
    dir.prepare('UPDATE groups SET name = ? WHERE id = ?').run(nm, id);
    return { group: groupRow(id) };
  }
  // Put a business in a group (or take it out with null). A group left with no locations is removed.
  function setGroup(slug, id) {
    if (!row(slug)) return { error: 'No such business.' };
    if (id != null && !groupRow(id)) return { error: 'No such group.' };
    const was = row(slug).group_id;
    dir.prepare('UPDATE businesses SET group_id = ? WHERE slug = ?').run(id ?? null, slug);
    if (was && was !== id && !dir.prepare('SELECT 1 FROM businesses WHERE group_id = ?').get(was)) dir.prepare('DELETE FROM groups WHERE id = ?').run(was);
    return { group: groupRow(id) };
  }
  const groups = () => dir.prepare('SELECT g.*, (SELECT COUNT(*) FROM businesses b WHERE b.group_id = g.id) AS locations FROM groups g ORDER BY g.name').all();

  const getMeta = (k) => (dir.prepare('SELECT value FROM meta WHERE key = ?').get(k) || {}).value || '';
  const setMeta = (k, v) => dir.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);

  // ---------- the emails sent on their own, and a business's switch to stop them ----------
  function logEmail({ slug = '', kind, to, subject }) {
    dir.prepare('INSERT INTO email_log (at, slug, kind, to_addr, subject) VALUES (?, ?, ?, ?, ?)').run(now(), String(slug || ''), String(kind).slice(0, 20), String(to).slice(0, 200), String(subject).slice(0, 300));
    dir.prepare('DELETE FROM email_log WHERE at < ?').run(new Date(Date.now() - 365 * 86400000).toISOString()); // a year is plenty
  }
  function emailLog({ slug = null, limit = 100 } = {}) {
    const n = Math.max(1, Math.min(500, Number(limit) || 100));
    return slug == null ? dir.prepare('SELECT * FROM email_log ORDER BY id DESC LIMIT ?').all(n) : dir.prepare('SELECT * FROM email_log WHERE slug = ? ORDER BY id DESC LIMIT ?').all(String(slug), n);
  }
  const emailsOff = (slug) => getMeta(`emails_off:${slug}`) === '1';
  const setEmailsOff = (slug, off) => setMeta(`emails_off:${slug}`, off ? '1' : '');

  // ---------- the owner's private notes on each business (Server → Businesses → Notes) ----------
  dir.exec(`CREATE TABLE IF NOT EXISTS biz_notes (
    slug TEXT PRIMARY KEY, notes TEXT, last_spoke TEXT, follow_up TEXT, reminded TEXT, updated_at TEXT NOT NULL)`);
  const notes = {
    get: (slug) => dir.prepare('SELECT * FROM biz_notes WHERE slug = ?').get(slug) || null,
    all: () => dir.prepare('SELECT * FROM biz_notes').all(),
    set: (slug, n) => dir.prepare(`INSERT INTO biz_notes (slug, notes, last_spoke, follow_up, reminded, updated_at) VALUES (?, ?, ?, ?, NULL, ?)
      ON CONFLICT(slug) DO UPDATE SET notes = excluded.notes, last_spoke = excluded.last_spoke,
      reminded = CASE WHEN biz_notes.follow_up IS excluded.follow_up THEN biz_notes.reminded ELSE NULL END, follow_up = excluded.follow_up, updated_at = excluded.updated_at`)
      .run(slug, n.notes || null, n.last_spoke || null, n.follow_up || null, now()),
    // Follow-ups due on or before this day that haven't been reminded for that date.
    due: (day) => dir.prepare('SELECT * FROM biz_notes WHERE follow_up IS NOT NULL AND follow_up <= ? AND (reminded IS NULL OR reminded <> follow_up) ORDER BY follow_up').all(day),
    markReminded: (slug) => dir.prepare('UPDATE biz_notes SET reminded = follow_up WHERE slug = ?').run(slug),
  };

  // ---------- "Book a demo" requests ----------
  // lang: the website page it came from (en | es); replied_at: the automatic reply went out; reminded_at: the owner was reminded it's waiting;
  // start_sent_at: the owner sent a ready-to-go sign-up link.
  for (const [c, t] of [['lang', 'TEXT'], ['replied_at', 'TEXT'], ['reminded_at', 'TEXT'], ['start_sent_at', 'TEXT']]) {
    if (!dir.prepare('PRAGMA table_info(demo_requests)').all().some((x) => x.name === c)) dir.exec(`ALTER TABLE demo_requests ADD COLUMN ${c} ${t}`);
  }
  const demoListeners = [];
  function addDemo(d) {
    const id = Number(dir.prepare(`INSERT INTO demo_requests (created_at, name, business, email, phone, kind, vans, best_time, message, lang)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(now(), d.name, d.business, d.email, d.phone || null, d.kind || null, d.vans || null, d.best_time || null, d.message || null, d.lang === 'es' ? 'es' : 'en').lastInsertRowid);
    const row = dir.prepare('SELECT * FROM demo_requests WHERE id = ?').get(id);
    for (const fn of demoListeners) { try { fn(row); } catch (e) { log(`Demo request notice failed: ${e.message}`); } }
    return row;
  }
  const demos = {
    add: addDemo,
    list: () => dir.prepare('SELECT * FROM demo_requests ORDER BY id DESC LIMIT 500').all(),
    countNew: () => dir.prepare("SELECT COUNT(*) AS n FROM demo_requests WHERE status = 'new'").get().n,
    countSince: (iso) => dir.prepare('SELECT COUNT(*) AS n FROM demo_requests WHERE created_at > ?').get(iso).n,
    setStatus: (id, status) => dir.prepare('UPDATE demo_requests SET status = ? WHERE id = ?').run(status, id).changes > 0,
    remove: (id) => dir.prepare('DELETE FROM demo_requests WHERE id = ?').run(id).changes > 0,
    onNew: (fn) => { demoListeners.push(fn); },
    get: (id) => dir.prepare('SELECT * FROM demo_requests WHERE id = ?').get(id) || null,
    markStarted: (id) => dir.prepare('UPDATE demo_requests SET start_sent_at = ? WHERE id = ?').run(now(), id),
    markReplied: (id) => dir.prepare('UPDATE demo_requests SET replied_at = ? WHERE id = ?').run(now(), id),
    // Has this email had an automatic reply in the last day? (One reply, however many times the form is sent.)
    repliedSince: (email, iso) => !!dir.prepare('SELECT 1 FROM demo_requests WHERE lower(email) = lower(?) AND replied_at > ?').get(email, iso),
    // Still new after a day (and less than a week old), and the owner hasn't been reminded.
    waiting: (beforeIso, afterIso) => dir.prepare("SELECT * FROM demo_requests WHERE status = 'new' AND reminded_at IS NULL AND created_at < ? AND created_at > ? ORDER BY id").all(beforeIso, afterIso),
    markReminded: (ids) => { const st = dir.prepare('UPDATE demo_requests SET reminded_at = ? WHERE id = ?'); for (const i of ids) st.run(now(), i); },
  };

  // ---------- Prospects: the owner's small CRM (src/prospects.js); demo requests land there too ----------
  const prospects = require('./prospects').createProspects(dir, now);
  try { prospects.backfill(); } catch (e) { log(`Prospects from demo requests failed: ${e.message}`); }
  demoListeners.push((d) => prospects.fromDemo(d));

  // ---------- Licenses: businesses on their own server get updates with a key ----------
  // Site-down watch: when a server stops checking in, down_at is set to its last check-in (cleared when it's back);
  // alert_email / alert_phone: who at that business hears about it, as well as the owner.
  for (const [c, t] of [['down_at', 'TEXT'], ['alert_email', 'TEXT'], ['alert_phone', 'TEXT']]) {
    if (!dir.prepare('PRAGMA table_info(licenses)').all().some((x) => x.name === c)) dir.exec(`ALTER TABLE licenses ADD COLUMN ${c} ${t}`);
  }
  const licHash = (k) => crypto.createHash('sha256').update(String(k)).digest('hex');
  const licenses = {
    create(name, note = '') {
      const key = `tll_${crypto.randomBytes(24).toString('base64url')}`;
      const id = Number(dir.prepare('INSERT INTO licenses (name, key_hash, key_hint, note, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(String(name).slice(0, 120), licHash(key), key.slice(-4), String(note || '').slice(0, 300) || null, now()).lastInsertRowid);
      log(`License made for ${name}.`);
      return { license: licenses.get(id), key }; // the key is shown once
    },
    get: (id) => dir.prepare('SELECT id, name, key_hint, note, active, created_at, last_seen, last_version, last_ip, down_at, alert_email, alert_phone FROM licenses WHERE id = ?').get(id) || null,
    list: () => dir.prepare('SELECT id, name, key_hint, note, active, created_at, last_seen, last_version, last_ip, down_at, alert_email, alert_phone FROM licenses ORDER BY id DESC').all(),
    setContact: (id, { email = null, phone = null }) => dir.prepare('UPDATE licenses SET alert_email = ?, alert_phone = ? WHERE id = ?').run(email, phone, id).changes > 0,
    // Servers that went quiet (switched-on licenses that have checked in before), and ones back after being down.
    quiet: (beforeIso) => dir.prepare('SELECT id, name, key_hint, note, active, created_at, last_seen, last_version, last_ip, down_at, alert_email, alert_phone FROM licenses WHERE active = 1 AND last_seen IS NOT NULL AND last_seen < ? AND down_at IS NULL').all(beforeIso),
    back: () => dir.prepare('SELECT id, name, key_hint, note, active, created_at, last_seen, last_version, last_ip, down_at, alert_email, alert_phone FROM licenses WHERE down_at IS NOT NULL AND last_seen > down_at').all(),
    setDown: (id, at) => dir.prepare('UPDATE licenses SET down_at = ? WHERE id = ?').run(at, id),
    setActive: (id, on) => dir.prepare('UPDATE licenses SET active = ? WHERE id = ?').run(on ? 1 : 0, id).changes > 0,
    remove: (id) => dir.prepare('DELETE FROM licenses WHERE id = ?').run(id).changes > 0,
    // A server checking in: { name } if the key is good and on; { error: 'missing' | 'off' } otherwise.
    check(key, { ip = '', version = '' } = {}) {
      const r = dir.prepare('SELECT * FROM licenses WHERE key_hash = ?').get(licHash(key));
      if (!r) return { error: 'missing' };
      dir.prepare('UPDATE licenses SET last_seen = ?, last_ip = ?, last_version = COALESCE(NULLIF(?, \'\'), last_version) WHERE id = ?').run(now(), ip || null, version, r.id);
      return r.active ? { id: r.id, name: r.name } : { error: 'off' };
    },
  };

  // ---------- "Message Turas Lúbtha": anyone at any business can reach the owner ----------
  // Kept here (Server → Messages); the home shuttle sends each one to the owner's Discord (with a
  // ping) and email, as set up on the Server page (supportConfig: webhook, ping, invite, email).
  const supportListeners = [];
  const SUPPORT_DEFAULTS = { webhook: '', ping: '', invite: '', email: true };
  function supportConfig() {
    let c = {}; try { c = JSON.parse(getMeta('support') || '{}') || {}; } catch { c = {}; }
    return { ...SUPPORT_DEFAULTS, ...c };
  }
  const setSupportConfig = (c) => { setMeta('support', JSON.stringify({ ...supportConfig(), ...c })); return supportConfig(); };
  const support = {
    config: supportConfig, setConfig: setSupportConfig,
    add(m) {
      const id = Number(dir.prepare(`INSERT INTO support_msgs (created_at, slug, business, from_name, from_role, from_email, kind, message, page)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(now(), m.slug || '', m.business || '', m.from_name || '', m.from_role || '', m.from_email || '', m.kind || 'help', m.message, m.page || null).lastInsertRowid);
      const row = dir.prepare('SELECT * FROM support_msgs WHERE id = ?').get(id);
      for (const fn of supportListeners) { try { fn(row); } catch (e) { log(`Support message notice failed: ${e.message}`); } }
      return row;
    },
    markSent: (id, sent) => dir.prepare('UPDATE support_msgs SET sent = ? WHERE id = ?').run(String(sent).slice(0, 300), id),
    list: () => dir.prepare('SELECT * FROM support_msgs ORDER BY id DESC LIMIT 300').all(),
    countNew: () => dir.prepare("SELECT COUNT(*) AS n FROM support_msgs WHERE status = 'new'").get().n,
    setStatus: (id, status) => dir.prepare('UPDATE support_msgs SET status = ? WHERE id = ?').run(status, id).changes > 0,
    remove: (id) => dir.prepare('DELETE FROM support_msgs WHERE id = ?').run(id).changes > 0,
    onNew: (fn) => { supportListeners.push(fn); },
  };

  // ---------- deleting a business ----------
  // Its folder (database and backups) is moved to data/deleted/<name>-<date>, not destroyed, and
  // kept 30 days so it can be put back by hand. Every copy of the site lets go of it first; if
  // Windows still has the file open, the move happens at the next start (finishDeletes).
  const deletedDir = path.join(dataDir, 'deleted');
  function unload(slug) {
    const e = loaded.get(slug); if (!e) return;
    loaded.delete(slug);
    try { e.db.close(); } catch { /* closed */ }
  }
  // Close anything that was deleted (another copy of the site did it).
  function syncLoaded() { for (const slug of [...loaded.keys()]) if (!row(slug)) unload(slug); }
  // Plans and prices (the owner's, Server page), shown on the website's pricing section.
  const savedPricing = () => { try { return JSON.parse(getMeta('pricing') || '{}') || {}; } catch { return {}; } };
  refreshPlans = () => applyPlanEdits(savedPricing().plans || {});
  refreshPlans(); refreshedAt = Date.now();
  // Which parts of a plan the owner changed from how it shipped (the website keeps its own wording otherwise).
  const changedOf = (p) => { const d = DEFAULT_PLANS.find((x) => x.key === p.key); return { name: p.name !== d.name, blurb: p.blurb !== d.blurb, features: [...p.features].sort().join() !== [...d.features].sort().join() }; };
  function pricing() {
    const saved = savedPricing();
    applyPlanEdits(saved.plans || {}); refreshedAt = Date.now();
    const money = (v, d) => { const n = Number(v); return Number.isFinite(n) && n >= 0 && n <= 99999 ? Math.round(n * 100) / 100 : d; };
    const prices = {}; for (const p of PLAN_PRESETS) prices[p.key] = money(saved.prices && saved.prices[p.key], p.price);
    const td = Math.floor(Number(saved.trial_days));
    const plans = PLAN_PRESETS.map((p) => ({ key: p.key, name: p.name, blurb: p.blurb, features: [...p.features], limits: { ...p.limits }, kiosks: p.kiosks, parts: p.parts || 'off', price: prices[p.key], trial: TRIAL_TIERS.includes(p.key), trial_can: TRIAL_CAN.includes(p.key), changed: changedOf(p) }));
    const pct = Math.floor(Number(saved.bundle_off));
    return { prices, extra_van: money(saved.extra_van, 12), kiosk_price: money(saved.kiosk_price, 19), parts_price: money(saved.parts_price, 49),
      bundle_off: Number.isFinite(pct) && pct >= 0 && pct <= 90 ? pct : 15, show: saved.show !== false, trial_days: Number.isFinite(td) && td >= 0 && td <= 90 ? td : 14, trial_tiers: [...TRIAL_TIERS], plans,
      alc: require('./pricing').cleanPrices(saved.alc) }; // build-your-plan prices (vans, drivers, features)
  }
  // b.plans: { starter: { name, blurb, features: [...], limits: {...}, trial }, ... } (any part; reset: true goes back
  // to how it shipped). Businesses on a plan whose features or limits changed get the change too (not Custom ones).
  function setPricing(b = {}) {
    const saved = savedPricing(); const now = pricing();
    const edits = { ...(saved.plans || {}) };
    const before = Object.fromEntries(PLAN_PRESETS.map((p) => [p.key, JSON.stringify([p.features, p.limits, p.kiosks, p.parts])]));
    const kiosksBefore = Object.fromEntries(PLAN_PRESETS.map((p) => [p.key, p.kiosks || 0]));
    for (const [key, e] of Object.entries(b.plans && typeof b.plans === 'object' ? b.plans : {})) {
      if (e && e.reset) { delete edits[key]; continue; }
      const c = cleanPlanEdit(key, e); if (c) edits[key] = { ...(edits[key] || {}), ...c };
    }
    const next = { prices: { ...now.prices, ...(b.prices || {}) }, extra_van: b.extra_van ?? now.extra_van, kiosk_price: b.kiosk_price ?? now.kiosk_price, parts_price: b.parts_price ?? now.parts_price, bundle_off: b.bundle_off ?? now.bundle_off, show: b.show === undefined ? now.show : !!b.show, trial_days: b.trial_days ?? now.trial_days, plans: edits,
      alc: b.alc && typeof b.alc === 'object' ? require('./pricing').cleanPrices({ ...now.alc, ...b.alc, features: { ...now.alc.features, ...(b.alc.features || {}) } }) : now.alc };
    setMeta('pricing', JSON.stringify(next));
    const out = pricing();
    let moved = 0;
    for (const p of PLAN_PRESETS) {
      if (JSON.stringify([p.features, p.limits, p.kiosks, p.parts]) === before[p.key]) continue;
      for (const r of dir.prepare('SELECT slug, plan FROM plans').all()) {
        let cur; try { cur = JSON.parse(r.plan); } catch { continue; }
        if (!cur || cur.tier !== p.key) continue;
        const features = {}; for (const k of FEATURE_KEYS) features[k] = p.features.includes(k);
        // Kiosks they bought on top of the plan stay theirs.
        const c = cleanPlan(cur); const extra = Math.max(0, c.kiosks - kiosksBefore[p.key]);
        const parts = p.parts && p.parts !== 'off' ? p.parts : c.parts; // parts they added stay theirs
        savePlan(r.slug, { ...c, features, limits: { ...p.limits }, kiosks: kioskCount((p.kiosks || 0) + extra), parts }); moved++;
      }
    }
    if (moved) log(`Plans changed: ${moved} business${moved === 1 ? '' : 'es'} updated to match.`);
    return { ...out, businesses_updated: moved };
  }
  const pendingDeletes = () => { try { return JSON.parse(getMeta('pending_deletes') || '[]'); } catch { return []; } };
  function finishDeletes() {
    const left = []; const moved = [];
    for (const p of pendingDeletes()) {
      const from = path.join(dataDir, 'businesses', p.slug);
      if (row(p.slug) || !fs.existsSync(from)) continue; // re-created since, or already gone
      try { fs.mkdirSync(deletedDir, { recursive: true }); fs.renameSync(from, path.join(deletedDir, p.to)); moved.push(p.slug); }
      catch { left.push(p); } // still open somewhere: next time
    }
    setMeta('pending_deletes', left.length ? JSON.stringify(left) : '');
    // Deleted more than 30 days ago: gone for good.
    try {
      const cutoff = Date.now() - 30 * 86400000;
      for (const d of fs.readdirSync(deletedDir)) {
        const full = path.join(deletedDir, d);
        if (fs.statSync(full).mtimeMs < cutoff) fs.rmSync(full, { recursive: true, force: true });
      }
    } catch { /* nothing deleted yet */ }
    return { moved, waiting: left.map((p) => p.slug) };
  }
  function remove(slug) {
    const b = row(slug); if (!b) return { error: 'There is no business with that name.' };
    unload(slug);
    const to = `${slug}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}`;
    dir.prepare('DELETE FROM businesses WHERE slug = ?').run(slug);
    if (b.group_id && !dir.prepare('SELECT 1 FROM businesses WHERE group_id = ?').get(b.group_id)) dir.prepare('DELETE FROM groups WHERE id = ?').run(b.group_id); // its group's last location
    dir.prepare('DELETE FROM plans WHERE slug = ?').run(slug);
    dir.prepare('DELETE FROM handoffs WHERE slug = ?').run(slug);
    dir.prepare('DELETE FROM biz_notes WHERE slug = ?').run(slug);
    setMeta(`emails_off:${slug}`, '');
    setMeta('pending_deletes', JSON.stringify([...pendingDeletes().filter((p) => p.slug !== slug), { slug, to, at: now() }]));
    log(`Deleted business ${slug} (${b.name}). Its files go to data/deleted/${to} (kept 30 days).`);
    return { ok: true, name: b.name, kept_as: `data/deleted/${to}` };
  }

  return {
    db: dir, dirFile, fileOf, list, getMeta, setMeta, notes, logEmail, emailLog, emailsOff, setEmailsOff, demos, prospects, support, licenses, getPlan, setPlan, pricing, setPricing, visit, row, load, create, setPaused, details, makeHandoff, redeemHandoff,
    remove, unload, syncLoaded, finishDeletes, groupOf, groupMembers, makeGroup, renameGroup, setGroup, groups,
    loaded: () => [...loaded.values()],
    // The copy of the site that runs background jobs keeps every business loaded, so each
    // one's timers (ride offers, nightly clearing, backups, daily reports) keep running.
    loadAll() { for (const b of list()) { try { load(b.slug); } catch (e) { log(`Starting ${b.slug} failed: ${e.message}`); } } },
    close() { for (const e of loaded.values()) { try { e.db.close(); } catch { /* closed */ } } loaded.clear(); try { dir.close(); } catch { /* closed */ } },
  };
}

// The cluster message bus, but private to one business: its instant updates and background
// job messages never reach another business's copy of the app.
function scopedBus(bus, slug) {
  const k = (kind) => `biz:${slug}:${kind}`;
  return {
    get clustered() { return bus.clustered; },
    get jobs() { return bus.jobs; },
    get worker() { return bus.worker; },
    publish: (kind, data) => bus.publish(k(kind), data),
    on: (kind, fn) => bus.on(k(kind), fn),
    answer: (kind, fn) => bus.answer(k(kind), fn),
    ask: (to, kind, data, ms) => bus.ask(to, to === 'primary' ? kind : k(kind), data, ms),
    gather: (kind, data, ms) => bus.gather(k(kind), data, ms),
  };
}

module.exports = { CATEGORIES, DEPENDS, createBusinesses, scopedBus, checkName, suggestName, peopleIn, usageIn, cleanPlan, planFromPreset, presetOf, freshPlans, TRIAL_TIERS, DEFAULT_PLANS, ADDONS, MAX_KIOSKS, PARTS_MODES, FEATURES, FEATURE_KEYS, OPT_IN, LIMITS, PLAN_PRESETS, NAME_RE, RESERVED, HANDOFF_SECONDS };
