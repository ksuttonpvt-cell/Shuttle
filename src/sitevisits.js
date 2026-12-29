// Website visitors (Server → At a glance): how many people looked at the Turas Lúbtha website,
// which pages, and where they came from. Counted here on the PC, with no Google, no cookies and
// nothing kept about who a visitor is: numbers per day, and what each visit looked at and pressed. A "person" is one browser on one day
// (a scrambled stand-in, held in memory only, so a visitor isn't counted twice in a day).
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const BOTS = /bot|crawl|spider|slurp|preview|monitor|uptime|curl|wget|python|headless|lighthouse|facebookexternalhit|embedly|whatsapp|discord|telegram|skype/i;

const STEPS = ['visit', 'live', 'pricing', 'demo', 'form', 'sent'];
const TAPS = ['demo', 'live', 'pricing', 'signup', 'signin', 'email', 'call', 'driver-app', 'help', 'language', 'who-for'];

function createSiteVisits(db, { siteDir, today, ownHosts }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS site_views (
      day TEXT NOT NULL, page TEXT NOT NULL, views INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, page));
    CREATE TABLE IF NOT EXISTS site_people (day TEXT PRIMARY KEY, people INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS site_from (
      day TEXT NOT NULL, source TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, source));
    CREATE TABLE IF NOT EXISTS site_devices (
      day TEXT NOT NULL, device TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, device));
    CREATE TABLE IF NOT EXISTS site_taps ( -- what people pressed, per page
      day TEXT NOT NULL, page TEXT NOT NULL, tap TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, page, tap));
    CREATE TABLE IF NOT EXISTS site_steps ( -- how far visits got; each visit counts a step once
      day TEXT NOT NULL, step TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, step));
    CREATE TABLE IF NOT EXISTS site_journeys ( -- one visit from start to finish; the id is random and forgotten with the tab
      id TEXT PRIMARY KEY, at TEXT NOT NULL, last_at TEXT NOT NULL, source TEXT NOT NULL, device TEXT NOT NULL, lang TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS site_journeys_at ON site_journeys(at);
    CREATE TABLE IF NOT EXISTS site_journey_steps (
      id INTEGER PRIMARY KEY AUTOINCREMENT, visit TEXT NOT NULL, at TEXT NOT NULL, kind TEXT NOT NULL, what TEXT NOT NULL, page TEXT); -- kind: view | tap | step
    CREATE INDEX IF NOT EXISTS site_journey_steps_visit ON site_journey_steps(visit);
  `);
  const addView = db.prepare('INSERT INTO site_views (day, page, views) VALUES (?, ?, 1) ON CONFLICT(day, page) DO UPDATE SET views = views + 1');
  const addPerson = db.prepare('INSERT INTO site_people (day, people) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET people = people + 1');
  const addFrom = db.prepare('INSERT INTO site_from (day, source, n) VALUES (?, ?, 1) ON CONFLICT(day, source) DO UPDATE SET n = n + 1');
  const addDevice = db.prepare('INSERT INTO site_devices (day, device, n) VALUES (?, ?, 1) ON CONFLICT(day, device) DO UPDATE SET n = n + 1');
  const addTap = db.prepare('INSERT INTO site_taps (day, page, tap, n) VALUES (?, ?, ?, 1) ON CONFLICT(day, page, tap) DO UPDATE SET n = n + 1');
  const addStep = db.prepare('INSERT INTO site_steps (day, step, n) VALUES (?, ?, 1) ON CONFLICT(day, step) DO UPDATE SET n = n + 1');
  const deviceOf = (ua) => (/iPad|Tablet/i.test(ua) ? 'tablet' : /Mobi|Android|iPhone/i.test(ua) ? 'phone' : 'computer');
  const salt = crypto.randomBytes(16).toString('hex'); // new each start: the stand-ins can't be matched later
  let seenDay = ''; let seen = new Set();
  const pages = new Map(); // "/pricing" → is it a real page? (so typos and robots' guesses aren't counted)
  function pageOf(p) {
    let page = decodeURIComponent(String(p || '/')).replace(/\/+$/, '').replace(/\.html$/i, '') || '/';
    if (/\/index$/i.test(page)) page = page.slice(0, -6) || '/';
    if (page.length > 80 || /[^\w\-/]/.test(page)) return null;
    if (!pages.has(page)) {
      const f = page === '/' ? 'index.html' : `${page.slice(1)}.html`;
      const dir = page === '/' ? '' : path.join(page.slice(1), 'index.html');
      pages.set(page, fs.existsSync(path.join(siteDir, f)) || (!!dir && fs.existsSync(path.join(siteDir, dir))));
      if (pages.size > 500) pages.clear();
    }
    return pages.get(page) ? page : null;
  }
  function sourceOf(req) {
    const tag = String(req.query.src || req.query.utm_source || '').toLowerCase().replace(/[^\w.-]/g, '').slice(0, 40);
    if (tag) return tag;
    let ref = ''; try { ref = new URL(String(req.get('referer') || '')).hostname.toLowerCase().replace(/^www\./, ''); } catch { return 'direct'; }
    if (!ref) return 'direct';
    if (ownHosts.has(ref) || ownHosts.has(`www.${ref}`)) return null; // moving between our own pages
    if (/(^|\.)google\./.test(ref)) return 'google';
    if (/(^|\.)bing\.com$/.test(ref)) return 'bing';
    if (/(^|\.)(facebook|fb)\.com$|(^|\.)l\.facebook\.com$/.test(ref)) return 'facebook';
    if (/(^|\.)duckduckgo\.com$/.test(ref)) return 'duckduckgo';
    return ref.slice(0, 60);
  }
  // Called for every website request; counts page visits from people's browsers only.
  function hit(req) {
    try {
      if (req.method !== 'GET') return;
      const ua = String(req.get('user-agent') || '');
      if (!ua || BOTS.test(ua)) return;
      if (/prefetch|prerender/i.test(String(req.get('purpose') || req.get('sec-purpose') || ''))) return;
      if (/\.[a-z0-9]+$/i.test(req.path) && !/\.html$/i.test(req.path)) return; // pictures, styles, scripts
      const page = pageOf(req.path); if (!page) return;
      const day = today();
      if (day !== seenDay) { seenDay = day; seen = new Set(); }
      addView.run(day, page);
      addDevice.run(day, deviceOf(ua));
      const who = crypto.createHash('sha256').update(`${salt}|${req.ip}|${ua}|${day}`).digest('hex').slice(0, 16);
      if (!seen.has(who)) {
        seen.add(who); addPerson.run(day);
        const from = sourceOf(req); if (from) addFrom.run(day, from);
      }
    } catch { /* counting never gets in the way of the page */ }
  }
  // One visit from start to finish: where it came from, the pages, the presses. No name, no address, no
  // cookie, and it isn't linked to a demo request. Kept 90 days.
  const DAILY = 5000; const STEPS_EACH = 80;
  function journey(req, ua, b) {
    if (typeof b.v !== 'string' || !/^[a-f0-9]{16}$/.test(b.v)) return;
    const at = new Date().toISOString(); let what = null; let page = null;
    if (typeof b.view === 'string') { page = pageOf(b.view); if (!page) return; what = ['view', page]; }
    else if (['pricing', 'form', 'sent'].includes(b.step)) what = ['step', b.step];
    else if (TAPS.includes(b.tap) && typeof b.page === 'string' && (page = pageOf(b.page))) what = ['tap', b.tap];
    const old = db.prepare('SELECT n FROM site_journeys WHERE id = ?').get(b.v);
    if (!old) {
      if (!what || what[0] !== 'view' || db.prepare('SELECT COUNT(*) AS n FROM site_journeys WHERE at > ?').get(new Date(Date.now() - 86400000).toISOString()).n >= DAILY) return;
      const ref = typeof b.ref === 'string' && /^[a-z0-9.-]{1,100}$/i.test(b.ref) ? `https://${b.ref}/` : '';
      const source = sourceOf({ query: { src: typeof b.src === 'string' ? b.src : '' }, get: () => ref }) || 'direct';
      db.prepare('INSERT OR IGNORE INTO site_journeys (id, at, last_at, source, device, lang) VALUES (?, ?, ?, ?, ?, ?)').run(b.v, at, at, source, deviceOf(ua), /^\/es(\/|$)/.test(page) ? 'es' : 'en');
    }
    const add = what && (!old || old.n < STEPS_EACH);
    if (add) db.prepare('INSERT INTO site_journey_steps (visit, at, kind, what, page) VALUES (?, ?, ?, ?, ?)').run(b.v, at, what[0], what[1], page);
    db.prepare('UPDATE site_journeys SET last_at = ?, n = n + ? WHERE id = ?').run(at, add ? 1 : 0, b.v);
  }
  // A press or a step, sent by the website's own script (site/js/site.js). Only names on these lists count.
  function note(req, b) {
    try {
      const ua = String(req.get('user-agent') || '');
      if (!ua || BOTS.test(ua) || !b) return false;
      try { journey(req, ua, b); } catch { /* the counts below still happen */ }
      if (STEPS.includes(b.step)) { addStep.run(today(), b.step); return true; }
      if (!TAPS.includes(b.tap) || typeof b.page !== 'string') return false;
      const page = pageOf(b.page); if (!page) return false;
      addTap.run(today(), page, b.tap); return true;
    } catch { return false; }
  }
  // Numbers for the Server page: today, the last 7 and 30 days, a day-by-day line, top pages and sources.
  function summary() {
    const day = today(); const back = (n) => { const d = new Date(`${day}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
    const since7 = back(6); const since30 = back(29);
    const people = (since) => db.prepare('SELECT COALESCE(SUM(people), 0) AS n FROM site_people WHERE day >= ?').get(since).n;
    const views = (since) => db.prepare('SELECT COALESCE(SUM(views), 0) AS n FROM site_views WHERE day >= ?').get(since).n;
    const byDay = db.prepare('SELECT day, people FROM site_people WHERE day >= ? ORDER BY day').all(since30);
    const days = []; for (let i = 29; i >= 0; i--) { const d = back(i); const r = byDay.find((x) => x.day === d); days.push({ day: d, people: r ? r.people : 0 }); }
    return {
      today: { people: people(day), views: views(day) },
      week: { people: people(since7), views: views(since7) },
      month: { people: people(since30), views: views(since30) },
      days,
      pages: db.prepare('SELECT page, SUM(views) AS views FROM site_views WHERE day >= ? GROUP BY page ORDER BY views DESC LIMIT 10').all(since30),
      sources: db.prepare('SELECT source, SUM(n) AS people FROM site_from WHERE day >= ? GROUP BY source ORDER BY people DESC LIMIT 10').all(since30),
    };
  }
  // Older than a year is dropped (called by the nightly clean-up).
  function trim() { const cut = new Date(Date.now() - 366 * 86400000).toISOString().slice(0, 10); for (const t of ['site_views', 'site_people', 'site_from', 'site_devices', 'site_taps', 'site_steps']) db.prepare(`DELETE FROM ${t} WHERE day < ?`).run(cut);
    const old = new Date(Date.now() - 90 * 86400000).toISOString(); db.prepare('DELETE FROM site_journey_steps WHERE visit IN (SELECT id FROM site_journeys WHERE at < ?)').run(old); db.prepare('DELETE FROM site_journeys WHERE at < ?').run(old); }
  return { hit, note, summary, trim };
}

module.exports = { createSiteVisits, STEPS, TAPS };
