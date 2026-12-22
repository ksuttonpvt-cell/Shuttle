// "Pay for what you use" pricing: a business's price is its vans, its drivers and the features it
// switches on, plus add-ons (lobby kiosks, parts runs). The owner sets every number on the Server
// page; these are the starting values. The website's calculator, Stripe checkout, a business's
// Settings → Billing and the owner's Businesses list all use quote() so they always agree.
//
// A "choice" is what a customer picks: { vans, drivers, features: [keys], kiosks, parts: bool }.
// A plan (businesses.js) is what the app enforces: { features: {key: bool}, limits, kiosks, parts }.

// Paid features, in the order the website lists them: [key, name, what it is, price a month].
// Some features come together (the request page and its QR codes).
const PAID = [
  ['advisor', 'Front desk page', 'Service advisors or the front desk book rides and follow their customers', 10],
  ['request', 'Customers book their own rides', 'The ride request page, its link and printable QR codes', 10],
  ['livemap', 'Live maps on the desks', 'Every van moving on the desks, with map mode', 10],
  ['texting', 'Texts & calls from your number', 'Texts, calls and replies through your business number, never a driver’s cell', 15],
  ['offers', 'Ride offers', 'New rides go to the closest free driver first', 10],
  ['bdc', 'Customer calls desk (BDC)', 'A page for a phone team: find a customer, tell them where the van is', 20],
  ['spectate', 'Watch-only map links', 'A live map for a TV in the service lane', 5],
  // No extra charge (the owner can still set a price on the Server page).
  ['schedule', 'Driver schedule', 'Plan the week’s shifts; drivers see theirs in the app', 0],
  ['backup', 'Backup drivers', 'Porters who can drive, and Call in a backup when you’re short', 0],
  ['care', 'Van care', 'Miles per van and service reminders', 0],
  ['ratings', 'Customer ratings', 'Customers rate their ride; you hear about the low ones', 0],
];
// What each feature comes with (included, and each can still be switched off on its own).
const COMES_WITH = { request: ['qr', 'move'], schedule: ['timeoff', 'swaps', 'staffing', 'timesheets'], care: ['checklist', 'fuel'], ratings: ['summary', 'monthly'] };
// Always on, on every plan (never charged). Problem reports are here so even the free plan can report damage.
const FREE = ['reports', 'costs', 'busy', 'branding', 'help', 'incidents', 'breaks'];

const DEFAULTS = {
  van: 15, free_vans: 1, driver: 5, free_drivers: 2,
  features: Object.fromEntries(PAID.map(([k, , , p]) => [k, p])),
  kiosk: 19, parts: 49,
  multi_at: 4, multi_off: 10, // 4 or more paid features: 10% off them (and Parts includes Ask a shuttle driver)
  year_months: 10, // pay for a year: 10 months' price (2 free)
  max_vans: 50, max_drivers: 200, max_kiosks: 20,
};

// Quick starts on the website (the customer changes anything after).
const QUICK = [
  { key: 'small', name: 'A small shop', vans: 2, drivers: 4, kiosks: 0, parts: false, features: ['advisor', 'request', 'schedule', 'care'] },
  { key: 'dealer', name: 'A busy dealership', vans: 4, drivers: 10, kiosks: 1, parts: false, features: ['advisor', 'request', 'livemap', 'texting', 'offers', 'bdc', 'schedule', 'backup', 'care', 'ratings'] },
  { key: 'group', name: 'A big group', vans: 12, drivers: 30, kiosks: 3, parts: true, features: PAID.map(([k]) => k) },
  { key: 'free', name: 'Just the basics', vans: 1, drivers: 2, kiosks: 0, parts: false, features: [] },
];

const money = (v, d, max = 99999) => { const n = Number(v); return Number.isFinite(n) && n >= 0 && n <= max ? Math.round(n * 100) / 100 : d; };
const whole = (v, d, lo, hi) => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n >= lo && n <= hi ? n : d; };

// The owner's numbers, cleaned (anything missing or wrong falls back to the starting value).
function cleanPrices(saved = {}) {
  const s = saved && typeof saved === 'object' ? saved : {};
  const f = s.features && typeof s.features === 'object' ? s.features : {};
  return {
    van: money(s.van, DEFAULTS.van), free_vans: whole(s.free_vans, DEFAULTS.free_vans, 0, 20),
    driver: money(s.driver, DEFAULTS.driver), free_drivers: whole(s.free_drivers, DEFAULTS.free_drivers, 0, 50),
    features: Object.fromEntries(PAID.map(([k, , , p]) => [k, money(f[k], p)])),
    kiosk: money(s.kiosk, DEFAULTS.kiosk), parts: money(s.parts, DEFAULTS.parts),
    multi_at: whole(s.multi_at, DEFAULTS.multi_at, 0, PAID.length), multi_off: whole(s.multi_off, DEFAULTS.multi_off, 0, 90),
    year_months: whole(s.year_months, DEFAULTS.year_months, 1, 12),
    max_vans: DEFAULTS.max_vans, max_drivers: DEFAULTS.max_drivers, max_kiosks: DEFAULTS.max_kiosks,
  };
}

// A customer's picks, cleaned.
function cleanChoice(c = {}, P = cleanPrices()) {
  const x = c && typeof c === 'object' ? c : {};
  const keys = new Set(PAID.map(([k]) => k));
  return {
    vans: whole(x.vans, 1, 1, P.max_vans),
    drivers: whole(x.drivers, 2, 1, P.max_drivers),
    features: [...new Set((Array.isArray(x.features) ? x.features : []).map(String).filter((k) => keys.has(k)))],
    kiosks: whole(x.kiosks, 0, 0, P.max_kiosks),
    parts: !!x.parts,
  };
}

// The price, line by line. Amounts are dollars a month; year = what a year costs paid at once.
function quote(choice, P = cleanPrices()) {
  const c = cleanChoice(choice, P);
  const lines = [];
  const paidVans = Math.max(0, c.vans - P.free_vans); const paidDrivers = Math.max(0, c.drivers - P.free_drivers);
  const s = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  lines.push({ key: 'vans', label: `${s(c.vans, 'van')}${paidVans ? ` (${paidVans} × $${P.van})` : ' (free)'}`, amount: paidVans * P.van });
  lines.push({ key: 'drivers', label: `${s(c.drivers, 'driver')}${paidDrivers ? ` (${paidDrivers} × $${P.driver})` : ' (free)'}`, amount: paidDrivers * P.driver });
  let featSum = 0;
  for (const [k, name] of PAID) if (c.features.includes(k)) { lines.push({ key: k, label: name, amount: P.features[k] }); featSum += P.features[k]; }
  const paidCount = c.features.filter((k) => P.features[k] > 0).length;
  const multi = P.multi_at > 0 && paidCount >= P.multi_at;
  if (multi && P.multi_off) lines.push({ key: 'multi', label: `${paidCount} features: ${P.multi_off}% off`, amount: -Math.round(featSum * P.multi_off) / 100 });
  if (c.kiosks) lines.push({ key: 'kiosks', label: s(c.kiosks, 'lobby kiosk'), amount: c.kiosks * P.kiosk });
  if (c.parts) lines.push({ key: 'parts', label: `Parts runs${multi ? ' + Ask a shuttle driver' : ''}`, amount: P.parts });
  const month = Math.round(lines.reduce((t, l) => t + l.amount, 0) * 100) / 100;
  return { choice: c, lines, month, year: Math.round(month * P.year_months * 100) / 100, multi };
}

// What the app enforces for a choice (the caller cleans it with businesses.cleanPlan).
function planFromChoice(choice, allKeys, P = cleanPrices()) {
  const q = quote(choice, P); const c = q.choice;
  const on = new Set([...FREE, ...c.features, ...c.features.flatMap((k) => COMES_WITH[k] || [])]);
  const features = Object.fromEntries(allKeys.map((k) => [k, on.has(k)]));
  return { tier: 'custom', features, limits: { max_vans: c.vans, max_drivers: c.drivers }, kiosks: c.kiosks, parts: c.parts ? (q.multi ? 'bundle' : 'addon') : 'off', choice: c };
}

// The choice that matches a plan the app already has (for a business changing its plan).
function choiceFromPlan(plan = {}) {
  const f = plan.features || {}; const l = plan.limits || {};
  return {
    vans: l.max_vans || 1, drivers: l.max_drivers || 2,
    features: PAID.map(([k]) => k).filter((k) => f[k] !== false),
    kiosks: plan.kiosks || 0, parts: !!plan.parts && plan.parts !== 'off',
  };
}

// The features to show a customer, each with its price and what it comes with (no extra charge),
// plus what every plan always has. Used by the website, Settings → Billing and the Server page.
function paidList(P = cleanPrices()) {
  const { FEATURES, CATEGORIES } = require('./businesses');
  const label = (k) => (FEATURES.find((f) => f[0] === k) || [k, k])[1];
  const cat = (k) => { const c = (FEATURES.find((f) => f[0] === k) || [])[3]; return (CATEGORIES.find(([x]) => x === c) || [c, ''])[1]; };
  return PAID.map(([key, name, about]) => ({ key, name, about, price: P.features[key], includes: (COMES_WITH[key] || []).map(label), include_keys: COMES_WITH[key] || [], category: cat(key) }));
}
const alwaysIncluded = () => FREE.map((k) => (require('./businesses').FEATURES.find((f) => f[0] === k) || [k, k])[1]);

module.exports = { paidList, alwaysIncluded, PAID, FREE, COMES_WITH, QUICK, DEFAULTS, cleanPrices, cleanChoice, quote, planFromChoice, choiceFromPlan };
