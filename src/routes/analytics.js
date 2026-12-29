// Analytics (/analytics, the owner only): the shuttle website, the rentals website and the CRM on
// one page. The shuttle's numbers are counted here (src/sitevisits.js). The rentals site counts its
// own and shares a summary, without customer details, with whoever has its report key.
// The key stays on this PC: it's never sent to the page.
const DEFAULT_RENTALS = 'https://rentalsaroundtown.com';
const RANGES = [7, 30, 90];
const KEEP_MS = 10 * 60000; // the rentals site answers 30 times an hour at most

const SOURCES = { direct: 'Typed in, bookmark or app', google: 'Google', bing: 'Bing', facebook: 'Facebook', duckduckgo: 'DuckDuckGo' };
const TAPS = {
  demo: 'Book a demo', live: 'See it live', pricing: 'Pricing', signup: 'Start sign-up', signin: 'Sign in', email: 'Email', call: 'Call', 'driver-app': 'Driver app',
  help: 'Help & questions', language: 'Switch language', 'who-for': '“Who it’s for” pages',
};
const RENTAL_TAPS = {
  call: 'Call', start: 'Start your rental', email: 'Email', callback: 'Call me back', vehicles: 'See vehicles', compare: 'Compare', directions: 'Directions', brochure: 'Brochure',
  price: 'Get a price', question: 'Ask a question', 'brochure-qr': 'Brochure QR code', spanish: 'Spanish', print: 'Print', share: 'Share', text: 'Text', qr: 'QR code',
  lookup: 'Look up a request', 'all-prices': 'All prices', starter: 'Picked a starting option', 'text-us': 'Text us',
};

// The website's pages about one kind of business, English and Spanish together.
const BUSINESS_PAGES = {
  'dealership-shuttle': 'Car dealerships', 'hotel-shuttle': 'Hotels', 'body-shop-shuttle': 'Body shops', 'repair-shop-shuttle': 'Repair and tire shops',
  'airport-parking-shuttle': 'Airport parking', 'shuttle-service': 'Starting a shuttle service', 'courtesy-shuttle': 'Other businesses',
};

// A web address we may send the key to: https, or this same PC.
function cleanUrl(v) {
  let u; try { u = new URL(String(v || '').trim()); } catch { return null; }
  const local = ['localhost', '127.0.0.1'].includes(u.hostname);
  return (u.protocol === 'https:' || (u.protocol === 'http:' && local)) && !u.username ? u.origin : null;
}

function mountAnalytics(app, kit) {
  const { bad, bizzes, db, localDate, opts, requireRole, siteVisits } = kit;
  if (opts.business || !siteVisits) return;
  const fetchIt = opts.fetch || fetch;
  db.exec(`CREATE TABLE IF NOT EXISTS analytics_store (key TEXT PRIMARY KEY, at INTEGER NOT NULL DEFAULT 0, value TEXT NOT NULL)`);
  const read = (k) => db.prepare('SELECT at, value FROM analytics_store WHERE key = ?').get(k) || null;
  const write = (k, v) => db.prepare('INSERT INTO analytics_store (key, at, value) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET at = excluded.at, value = excluded.value').run(k, Date.now(), v);
  const rentalsUrl = () => (read('rentals_url') || {}).value || DEFAULT_RENTALS;
  const rentalsKey = () => (read('rentals_key') || {}).value || '';

  const today = () => localDate(new Date().toISOString());
  const back = (n, from = today()) => { const d = new Date(`${from}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
  const sum = (list, k = 'n') => list.reduce((t, x) => t + (Number(x[k]) || 0), 0);
  // The days before, for "up or down", only when they were all being counted.
  const before = (days, since, countIn) => (since && since <= back(days * 2 - 1) ? countIn(back(days * 2 - 1), back(days)) : null);

  const businesses = (pages) => {
    const by = {};
    for (const p of pages) { const k = BUSINESS_PAGES[p.page.replace(/^\/(es\/)?/, '')]; if (k) by[k] = (by[k] || 0) + p.n; }
    return Object.entries(by).map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n);
  };

  function shuttle(days) {
    const to = today(); const from = back(days - 1);
    const v = siteVisits.between(from, to);
    const demos = bizzes && bizzes.demos ? bizzes.demos.list().filter((d) => { const day = localDate(d.created_at); return day >= from && day <= to; }).length : 0;
    const pageName = (p) => {
      const es = /^\/es(\/|$)/.test(p); const k = p.replace(/^\/(es(\/|$))?/, '');
      const name = { '': 'Home page', live: 'Live demo', demo: 'Book a demo', signin: 'Sign in', driver: 'Driver app' }[k] || (k[0].toUpperCase() + k.slice(1)).replace(/-/g, ' ');
      return es ? `${name} (Spanish)` : name;
    };
    return {
      name: 'Shuttle website', url: 'https://turaslubtha.com', ok: true, since: v.since,
      views: sum(v.byDay, 'views'), before: before(days, v.since, (a, b) => sum(siteVisits.between(a, b).byDay, 'views')),
      leads: demos, leads_name: 'Demo requests',
      byDay: v.byDay.map((d) => ({ day: d.day, views: d.views })),
      sources: v.sources.map((s) => ({ name: SOURCES[s.source] || s.source, n: s.n })),
      pages: v.pages.map((p) => ({ name: pageName(p.page), n: p.n })),
      taps: v.taps.map((t) => ({ name: TAPS[t.tap] || t.tap, on: pageName(t.page), n: t.n })),
      steps: [['Visited', v.steps.visit], ['Went to see it live', v.steps.live], ['Looked at pricing', v.steps.pricing], ['Opened the demo page', v.steps.demo], ['Started a form', v.steps.form], ['Sent it', v.steps.sent]].map(([name, n]) => ({ name, n })),
      interest: { title: 'Which businesses are looking', empty: 'Nobody has opened a page for one kind of business yet.', list: businesses(v.pages) },
      steps_since: v.stepsSince && v.stepsSince > from ? v.stepsSince : null,
      devices: v.devices.map((d) => ({ name: d.device, n: d.n })),
    };
  }

  // One summary from the rentals site, kept 10 minutes (shared by every copy of this program).
  async function summary(days) {
    const k = `rentals_${days}`; const kept = read(k);
    if (kept && Date.now() - kept.at < KEEP_MS) return { data: JSON.parse(kept.value), at: kept.at };
    let error;
    try {
      const r = await fetchIt(`${rentalsUrl()}/api/usage-summary?days=${days}`, { headers: { 'X-Report-Token': rentalsKey() }, redirect: 'error', signal: AbortSignal.timeout(10000) });
      if (r.status === 401) error = 'The rentals site didn’t accept the report key. Copy it again from its Staff → Server page.';
      else if (r.status === 429) error = 'The rentals site was asked too often. It answers again within the hour.';
      else if (!r.ok) error = `The rentals site answered with an error (${r.status}).`;
      else {
        const data = await r.json();
        if (!data || !data.views || !Array.isArray(data.views.byDay)) throw new Error('not a summary');
        write(k, JSON.stringify(data));
        return { data, at: Date.now() };
      }
      if (r.status === 401) return { error };
    } catch { error = error || 'The rentals site couldn’t be reached.'; }
    return kept ? { data: JSON.parse(kept.value), at: kept.at, error } : { error };
  }
  async function rentals(days) {
    const base = { name: 'Rentals website', url: rentalsUrl() };
    if (!rentalsKey()) return { ...base, ok: false, needs_key: true };
    const now = await summary(days); if (!now.data) return { ...base, ok: false, error: now.error };
    const long = days < 90 ? await summary(120) : { data: null }; // for the days before
    const s = now.data; const L = (x) => (Array.isArray(x) ? x : []);
    const older = long.data ? L(long.data.views.byDay) : [];
    const first = (older.length ? older : s.views.byDay).find((d) => d.views > 0);
    const st = (s.funnel && s.funnel.steps) || {};
    const page = (p) => String(p || '').replace(/^Website page: /, '');
    return {
      ...base, ok: true, error: now.error || null, at: new Date(now.at).toISOString(), since: first ? first.date : null,
      views: s.views.total, before: older.length ? before(days, first && first.date, (a, b) => sum(older.filter((d) => d.date >= a && d.date <= b), 'views')) : null,
      leads: (s.requests || {}).total || 0, leads_name: 'Rental requests',
      byDay: s.views.byDay.map((d) => ({ day: d.date, views: d.views })),
      sources: L((s.arrivals || {}).list).map((x) => ({ name: String(x.source).replace(/^Other website: /, ''), n: x.visits })),
      pages: L(s.views.pages).map((x) => ({ name: page(x.page), n: x.views })),
      taps: L((s.taps || {}).list).map((t) => ({ name: RENTAL_TAPS[t.button] || t.button, on: page(t.page), n: t.taps })),
      steps: [['Visited', st.landed], ['Looked at prices', st.prices], ['Priced a rental', st.priced], ['Started the form', st.form], ['Sent it', st.sent], ['Called, texted or emailed', st.contact]].map(([name, n]) => ({ name, n: n || 0 })),
      interest: { title: 'Vehicles asked for', empty: 'No rental requests in these days.', list: Object.entries((s.requests || {}).vehiclesAskedFor || {}).map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n) },
      steps_since: days > 7 && back(days - 1) < '2026-12-23' ? '2026-12-23' : null, // when that site began counting steps
      devices: Object.entries(s.views.devices || {}).map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n),
    };
  }

  // The CRM (Server → Prospects), once this version has it: how many are at each stage. No names.
  function crm(days) {
    const P = bizzes && bizzes.prospects; if (!P || !P.list) return null;
    try {
      const from = back(days - 1); const all = P.list();
      const by = {}; for (const p of all) { const k = p.source || 'Not said'; by[k] = (by[k] || 0) + 1; }
      return {
        total: all.length, added: all.filter((p) => localDate(p.created_at) >= from).length, due: P.countDue ? P.countDue(today()) : 0,
        stages: P.STAGES.map((s) => ({ name: P.STAGE_NAME[s] || s, n: all.filter((p) => p.stage === s).length })),
        sources: Object.entries(by).map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n),
      };
    } catch { return null; }
  }

  app.get('/api/server/analytics', requireRole('admin'), async (req, res) => {
    const days = RANGES.includes(Number(req.query.days)) ? Number(req.query.days) : 30;
    const list = Array.from({ length: days }, (_, i) => back(days - 1 - i));
    res.set('Cache-Control', 'no-store').json({ days, list, at: new Date().toISOString(), sites: { rentals: await rentals(days), shuttle: shuttle(days) }, crm: crm(days) });
  });
  // Connect the rentals site: the key is tried before it's saved.
  app.put('/api/server/analytics/rentals', requireRole('admin'), async (req, res) => {
    const b = req.body || {};
    const url = cleanUrl(b.url || rentalsUrl()); if (!url) return bad(res, 'The address should start with https://');
    const key = String(b.key || '').trim(); if (!/^[\w-]{16,200}$/.test(key)) return bad(res, 'Paste the report key from the rentals site: Staff → Server.');
    let r; try { r = await fetchIt(`${url}/api/usage-summary?days=7`, { headers: { 'X-Report-Token': key }, redirect: 'error', signal: AbortSignal.timeout(10000) }); } catch { return bad(res, 'That address couldn’t be reached.', 502); }
    if (r.status === 401) return bad(res, 'The rentals site didn’t accept that key. Copy it again.');
    if (!r.ok) return bad(res, `The rentals site answered with an error (${r.status}). Try again later.`, 502);
    db.prepare("DELETE FROM analytics_store WHERE key GLOB 'rentals_[0-9]*'").run();
    write('rentals_url', url); write('rentals_key', key);
    res.json({ ok: true });
  });
}

module.exports = { mountAnalytics, cleanUrl };
