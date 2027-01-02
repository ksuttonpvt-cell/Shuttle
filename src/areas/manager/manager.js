// The manager side:
//
//  - Customer feedback: after a ride, the customer's tracking link asks for 1–5 stars and a
//    comment. Managers see ratings by driver (Reports) and get a push when a score is low.
//  - Daily email summary: an evening (today) or morning (yesterday) email to managers with rides,
//    late and no-shows, the busiest hour, driver hours, ratings and anything that needs a look.
//  - Driver scheduling: a weekly shift plan. Drivers see their shifts; the desk sees who's on
//    today and who's coming on next.
//  - Vehicle care: each van's miles (its odometer plus GPS miles from shifts since), service every
//    X miles, and a pre-shift checklist drivers tick before they start (problems tell managers).
//
// Mounted by app.js with what it needs (ctx).
const { realDay, realMonth } = require('../../days');
const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
const EMAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/;
const DEFAULT_CHECKLIST = ['Tires look OK', 'Lights and signals work', 'Clean inside', 'Fuel or charge is OK', 'No new damage'];
const SOON_MI = 500; // "service soon" this many miles before it's due
const r1 = (n) => Math.round(n * 10) / 10;

function mountManager(app, ctx) {
  const { q, requireRole, getSettings, setSetting, bad, str, num, now, tz, localDate, nextDay, localMidnight, push, quietly, mailer,
    featureOn, jobsHere, resting, atomic, trackedRide, limits, clientIp, IS_DRIVER, IS_PORTER, RIDE_SELECT, buildDailyReport, live, crew, more } = ctx;
  const managers = () => q("SELECT id, name, email FROM users WHERE active = 1 AND role = 'admin' AND COALESCE(support, 0) = 0").all();
  const tellManagers = (msg) => quietly(push.notifyUsers(managers().map((u) => u.id), msg));
  const first = (name) => String(name || '').split(' ')[0];
  const isoDay = (d) => realDay(d);
  const addDays = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
  // Local hour and minute right now ("HH:MM") in the business's time zone.
  const localHM = (d = new Date()) => new Intl.DateTimeFormat('en-GB', { timeZone: tz(), hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
  const prettyDay = (day) => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' });
  const fmtHM = (hm) => { if (!hm) return ''; const [h, m] = hm.split(':').map(Number); return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''}${h < 12 ? 'am' : 'pm'}`; };
  const hmMin = (hm) => { const [h, m] = hm.split(':').map(Number); return h * 60 + m; };
  const planMin = (p) => { let d = hmMin(p.end) - hmMin(p.start); if (d <= 0) d += 1440; return d; }; // past midnight
  const dayBounds = (day) => [localMidnight(day, tz()).toISOString(), localMidnight(nextDay(day), tz()).toISOString()];

  // =====================================================================================
  // Customer feedback
  // =====================================================================================
  const feedbackOn = () => getSettings().feedback_on !== '0';
  // Thank-yous: kind comments (4 or 5 stars, with words) go to the driver. Off until a manager turns it on.
  const thanksOn = () => featureOn('ratings') && getSettings().thanks_to_drivers === '1';
  const kind = (r) => r.stars >= 4 && !!(r.comment && r.comment.trim()) && !r.hidden;
  // A Google (or other) review page: offered to customers who give 5 stars. Off until a manager adds it.
  // The business's review page: a real https:// web address (a name with a dot in it), or nothing.
  const cleanReviewUrl = (v) => {
    const u = String(v == null ? '' : v).trim(); if (!u || u.length > 490 || /[\s"'<>\\]/.test(u) || !/^https:\/\//i.test(u)) return '';
    try { const x = new URL(u); return x.protocol === 'https:' && x.hostname.includes('.') && !x.username && !x.password ? x.href : ''; } catch { return ''; }
  };
  const reviewUrl = () => (featureOn('ratings') ? cleanReviewUrl(getSettings().review_url) : '');
  const alertAt = () => { const n = Number(getSettings().feedback_alert); return n >= 1 && n <= 4 ? n : 2; };
  // For the tracking page: the rating already left, or whether it can be left now (finished
  // rides, for a week).
  ctx.rateState = (ride) => {
    const r = q('SELECT stars, comment FROM ride_ratings WHERE ride_id = ?').get(ride.id);
    if (r) return { rating: { stars: r.stars, comment: r.comment }, can_rate: false, review: r.stars >= 5 && !!reviewUrl() };
    const fresh = ride.completed_at && Date.now() - Date.parse(ride.completed_at) < 7 * 86400000;
    return { rating: null, can_rate: featureOn('ratings') && feedbackOn() && ride.status === 'completed' && !!fresh };
  };
  // "Leave a Google review": counted once per ride, then on to the review page.
  app.get('/api/public/track/:token/review', (req, res) => {
    const ride = trackedRide(req, res); if (!ride) return;
    const url = reviewUrl(); const r = q('SELECT stars FROM ride_ratings WHERE ride_id = ?').get(ride.id);
    if (!url || !r || r.stars < 5) return bad(res, 'There’s no review page for this ride.', 404);
    q('UPDATE ride_ratings SET review_at = ? WHERE ride_id = ? AND review_at IS NULL').run(now(), ride.id);
    res.set('Referrer-Policy', 'no-referrer').redirect(url);
  });
  app.post('/api/public/track/:token/rate', (req, res) => {
    const key = `rate|${clientIp(req)}`;
    if (limits.count(key, 3600000) >= 20) return bad(res, 'Too many tries. Please try again later.', 429);
    limits.hit(key, 3600000);
    const ride = trackedRide(req, res); if (!ride) return;
    const st = ctx.rateState(ride);
    if (st.rating) return bad(res, 'Thanks, we already have your rating.', 409);
    if (!st.can_rate) return bad(res, 'This ride can’t be rated.', 409);
    const stars = Math.floor(Number((req.body || {}).stars));
    if (!(stars >= 1 && stars <= 5)) return bad(res, 'Pick 1 to 5 stars.');
    const comment = str((req.body || {}).comment, 600) || null;
    q('INSERT INTO ride_ratings (ride_id, driver_id, stars, comment, created_at) VALUES (?, ?, ?, ?, ?)').run(ride.id, ride.driver_id || null, stars, comment, now());
    if (thanksOn() && ride.driver_id && kind({ stars, comment })) {
      quietly(push.notifyUsers([ride.driver_id], { title: `💬 ${first(ride.customer_name)} said thank you`, body: comment.slice(0, 140), tag: `thanks-${ride.id}`, url: '/driver#me', kind: 'customer' }));
    }
    if (stars <= alertAt()) {
      tellManagers({ title: `${'★'.repeat(stars)}${'☆'.repeat(5 - stars)} from ${first(ride.customer_name)}${ride.driver_name ? ` (driver ${first(ride.driver_name)})` : ''}`,
        body: comment ? comment.slice(0, 140) : 'No comment left. Tap to see the ride.', tag: `rating-${ride.id}`, url: '/admin#reports' });
    }
    res.status(201).json({ rating: { stars, comment } });
  });

  function feedback(from, to) {
    const [lo] = dayBounds(from); const [, hi] = dayBounds(to);
    const rows = q(`SELECT rr.*, r.customer_name, r.customer_phone, r.lang, r.type, r.scheduled_at, u.name AS driver_name FROM ride_ratings rr
                    JOIN rides r ON r.id = rr.ride_id LEFT JOIN users u ON u.id = rr.driver_id
                    WHERE rr.created_at >= ? AND rr.created_at < ? ORDER BY rr.created_at DESC`).all(lo, hi);
    const avg = (xs) => (xs.length ? r1(xs.reduce((n, r) => n + r.stars, 0) / xs.length) : null);
    const drivers = new Map();
    for (const r of rows) {
      const k = r.driver_name || 'No driver';
      const d = drivers.get(k) || { name: k, count: 0, list: [] }; d.count++; d.list.push(r); drivers.set(k, d);
    }
    return {
      from, to, count: rows.length, avg: avg(rows), alert_at: alertAt(), on: feedbackOn(), review_url: reviewUrl(), review_taps: rows.filter((r) => r.review_at).length,
      stars: [1, 2, 3, 4, 5].map((s) => rows.filter((r) => r.stars === s).length),
      drivers: [...drivers.values()].map((d) => ({ name: d.name, count: d.count, avg: avg(d.list), low: d.list.filter((r) => r.stars <= alertAt()).length }))
        .sort((a, b) => b.count - a.count),
      thanks: thanksOn(),
      recent: rows.slice(0, 40).map((r) => ({ ride_id: r.ride_id, stars: r.stars, comment: r.comment, customer: first(r.customer_name), driver: r.driver_name, type: r.type, at: r.created_at, hidden: !!r.hidden, to_driver: thanksOn() && !!r.driver_id && kind(r), phone: r.stars <= 3 && r.customer_phone ? r.customer_phone : null, first: r.stars <= 3 ? first(r.customer_name) : null, lang: r.lang === 'es' ? 'es' : 'en' })),
    };
  }
  app.get('/api/reports/feedback', requireRole('admin'), (req, res) => {
    const to = isoDay(req.query.to) || localDate(now());
    let from = isoDay(req.query.from) || addDays(to, -29); if (from > to) from = to;
    res.json(feedback(from, to));
  });
  app.put('/api/reports/feedback/settings', requireRole('admin'), (req, res) => {
    const b = req.body || {};
    if (b.on !== undefined) setSetting('feedback_on', b.on ? '1' : '0');
    if (b.review_url !== undefined) {
      if (b.review_url !== null && typeof b.review_url !== 'string') return bad(res, 'Paste the whole review link, starting with https://');
      const u = String(b.review_url || '').trim(); const clean = cleanReviewUrl(u);
      if (u && !clean) return bad(res, 'Paste the whole review link, starting with https://');
      setSetting('review_url', clean);
    }
    if (b.alert_at !== undefined) { const n = Math.floor(Number(b.alert_at)); if (!(n >= 1 && n <= 4)) return bad(res, 'Alert at 1 to 4 stars.'); setSetting('feedback_alert', String(n)); }
    if (b.thanks !== undefined) setSetting('thanks_to_drivers', b.thanks ? '1' : '0');
    res.json({ on: feedbackOn(), alert_at: alertAt(), review_url: reviewUrl(), thanks: thanksOn() });
  });
  // Keep one comment from its driver (or show it again).
  app.post('/api/reports/feedback/:ride/hide', requireRole('admin'), (req, res) => {
    const n = q('UPDATE ride_ratings SET hidden = ? WHERE ride_id = ?').run((req.body || {}).hidden === false ? 0 : 1, Number(req.params.ride)).changes;
    if (!n) return bad(res, 'Not found.', 404);
    res.json({ ok: true });
  });
  // The driver's own thank-yous from the last 90 days, newest first. New ones are marked once.
  app.get('/api/driver/thanks', requireRole('driver'), (req, res) => {
    if (!thanksOn()) return res.json({ on: false, thanks: [] });
    const rows = q(`SELECT rr.ride_id, rr.stars, rr.comment, rr.created_at, rr.driver_seen_at, rr.hidden, r.customer_name, r.lang FROM ride_ratings rr JOIN rides r ON r.id = rr.ride_id
                    WHERE rr.driver_id = ? AND rr.created_at >= ? ORDER BY rr.created_at DESC LIMIT 60`).all(req.user.id, new Date(Date.now() - 90 * 86400000).toISOString()).filter(kind);
    const out = rows.map((r) => ({ stars: r.stars, comment: r.comment, customer: r.customer_name ? first(r.customer_name) : '', at: r.created_at, lang: r.lang === 'es' ? 'es' : 'en', new: !r.driver_seen_at }));
    if (req.query.peek !== '1') { const mark = q('UPDATE ride_ratings SET driver_seen_at = ? WHERE ride_id = ? AND driver_seen_at IS NULL'); for (const r of rows) if (!r.driver_seen_at) mark.run(now(), r.ride_id); }
    res.json({ on: true, thanks: out });
  });

  // =====================================================================================
  // Vehicle care: miles, service due, pre-shift checklist
  // =====================================================================================
  const stamp = (t) => (t ? (t.includes('T') ? t : `${t.replace(' ', 'T')}.000Z`) : null);
  // Odometer as last typed in, plus the GPS miles driven on shifts since.
  function milesNow(v) {
    const since = stamp(v.mileage_at || v.created_at);
    const gps = q('SELECT COALESCE(SUM(miles), 0) AS m FROM shifts WHERE vehicle_id = ? AND started_at >= ?').get(v.id, since).m;
    return v.mileage == null && !gps ? null : Math.round((v.mileage || 0) + gps);
  }
  function care(v) {
    // Electric vans have no oil to change: their regular service is a tire rotation, about every 7,500 miles.
    const ev = v.fuel === 'electric';
    const miles = milesNow(v); const every = v.service_every > 0 ? v.service_every : ev ? 7500 : 5000;
    let due = null; let state = 'unknown';
    if (miles != null) {
      // Never marked serviced: due at the next multiple of X above the odometer as typed in.
      due = v.serviced_miles != null ? Math.round(v.serviced_miles + every) : Math.ceil(((v.mileage || 0) + 1) / every) * every;
      state = miles >= due ? 'due' : due - miles <= Math.min(SOON_MI, every / 4) ? 'soon' : 'ok';
    }
    const last = q(`SELECT c.*, u.name AS driver_name FROM vehicle_checks c LEFT JOIN users u ON u.id = c.driver_id
                    WHERE c.vehicle_id = ? ORDER BY c.at DESC LIMIT 1`).get(v.id);
    return { id: v.id, name: v.name, make_model: v.make_model, status: v.status, miles, service_every: every, service: ev ? 'tires' : 'oil', electric: ev, next_due: due, miles_left: due == null ? null : due - miles, state,
      open_problems: crew.openIncidents(v.id), fuel: featureOn('fuel') ? fuel30(v.id) : null,
      serviced_at: v.serviced_at, serviced_miles: v.serviced_miles,
      last_check: last ? { at: last.at, driver: last.driver_name, problems: last.problems, note: last.note, items: JSON.parse(last.items || '[]').filter((i) => !i.ok).map((i) => i.item) } : null };
  }
  // Fuel and charging in the last 30 days for a van, and miles per gallon (or per kWh) when two
  // fill-ups have odometer readings.
  function fuel30(vid) {
    const since = new Date(Date.now() - 30 * 86400000).toISOString();
    const rows = q('SELECT * FROM fuel_log WHERE vehicle_id = ? AND at >= ? ORDER BY at').all(vid, since);
    if (!rows.length) return null;
    const odo = rows.filter((r) => r.odometer != null);
    let per = null; let perMile = null;
    if (odo.length >= 2) {
      const used = odo.slice(1).reduce((n, r) => n + (r.amount || 0), 0);
      const spent = odo.slice(1).reduce((n, r) => n + (r.cost || 0), 0);
      const miles = odo[odo.length - 1].odometer - odo[0].odometer;
      if (used > 0 && miles > 0) per = Math.round((miles / used) * 10) / 10;
      // Fuel or charging cost per mile: the easy way to compare a gas van with an electric one.
      if (spent > 0 && miles > 0) perMile = Math.round((spent / miles) * 1000) / 1000;
    }
    const kind = rows[rows.length - 1].kind;
    return { count: rows.length, cost: Math.round(rows.reduce((n, r) => n + (r.cost || 0), 0) * 100) / 100,
      amount: Math.round(rows.reduce((n, r) => n + (r.amount || 0), 0) * 10) / 10, unit: kind === 'charge' ? 'kWh' : 'gal',
      per_unit: per, per_mile: perMile, last_at: rows[rows.length - 1].at };
  }
  const shuttles = () => q("SELECT * FROM vehicles WHERE status <> 'retired' AND COALESCE(use, 'shuttle') = 'shuttle' ORDER BY name").all();
  app.get('/api/vehicles/care', requireRole('admin'), (req, res) => {
    const checks = q(`SELECT c.id, c.vehicle_id, c.at, c.problems, c.note, c.items, c.odometer, u.name AS driver_name, v.name AS vehicle_name FROM vehicle_checks c
                      LEFT JOIN users u ON u.id = c.driver_id LEFT JOIN vehicles v ON v.id = c.vehicle_id ORDER BY c.at DESC LIMIT 30`).all()
      .map((c) => ({ ...c, items: JSON.parse(c.items || '[]') }));
    res.json({ vehicles: shuttles().map(care), checks, checklist: checklist(), checklist_on: checklistOn() });
  });
  // Serviced: resets the count from today's miles (or the odometer the manager typed).
  app.post('/api/vehicles/:id/serviced', requireRole('admin'), (req, res) => {
    const v = q('SELECT * FROM vehicles WHERE id = ?').get(Number(req.params.id)); if (!v) return bad(res, 'Vehicle not found.', 404);
    const odo = num((req.body || {}).miles);
    if (odo != null && (odo < 0 || odo > 2000000)) return bad(res, 'That mileage doesn’t look right.');
    if (odo != null) q('UPDATE vehicles SET mileage = ?, mileage_at = ? WHERE id = ?').run(Math.round(odo), now(), v.id);
    const miles = odo != null ? Math.round(odo) : milesNow(v);
    q('UPDATE vehicles SET serviced_miles = ?, serviced_at = ?, care_warned = NULL WHERE id = ?').run(miles, now(), v.id);
    res.json({ vehicle: care(q('SELECT * FROM vehicles WHERE id = ?').get(v.id)) });
  });
  app.patch('/api/vehicles/:id/care', requireRole('admin'), (req, res) => {
    const v = q('SELECT * FROM vehicles WHERE id = ?').get(Number(req.params.id)); if (!v) return bad(res, 'Vehicle not found.', 404);
    const every = Math.round(Number((req.body || {}).service_every));
    if (!(every >= 500 && every <= 50000)) return bad(res, 'Service every 500 to 50,000 miles.');
    q('UPDATE vehicles SET service_every = ?, care_warned = NULL WHERE id = ?').run(every, v.id);
    res.json({ vehicle: care(q('SELECT * FROM vehicles WHERE id = ?').get(v.id)) });
  });
  // Tell managers once when a van becomes due.
  function checkCare() {
    const out = [];
    if (!featureOn('care')) return out;
    for (const v of shuttles()) {
      const c = care(v);
      if (c.state !== 'due' || v.care_warned === c.next_due) continue;
      q('UPDATE vehicles SET care_warned = ? WHERE id = ?').run(c.next_due, v.id);
      tellManagers({ title: `🔧 ${v.name} is due for ${c.electric ? 'a tire rotation' : 'service'}`, body: `${c.miles.toLocaleString()} miles (due at ${c.next_due.toLocaleString()}).`, tag: `care-${v.id}`, url: '/admin#vehicles' });
      out.push(v.id);
    }
    return out;
  }
  app.locals.checkCare = checkCare;

  // The pre-shift checklist.
  function checklist() {
    try { const l = JSON.parse(getSettings().checklist || 'null'); if (Array.isArray(l)) return l.filter((x) => typeof x === 'string' && x.trim()).slice(0, 15); } catch { /* the default */ }
    return DEFAULT_CHECKLIST;
  }
  const checklistOn = () => getSettings().checklist_on !== '0' && checklist().length > 0;
  app.put('/api/checklist', requireRole('admin'), (req, res) => {
    const b = req.body || {};
    if (b.items !== undefined) {
      if (!Array.isArray(b.items)) return bad(res, 'List the checks, one per line.');
      const items = [...new Set(b.items.map((x) => String(x || '').trim().slice(0, 80)).filter(Boolean))];
      if (items.length > 15) return bad(res, 'Keep it to 15 checks or fewer.');
      setSetting('checklist', JSON.stringify(items));
    }
    if (b.on !== undefined) setSetting('checklist_on', b.on ? '1' : '0');
    res.json({ items: checklist(), on: checklistOn() });
  });
  // For drivers: the checks, and whether they already did them today for this van.
  app.get('/api/driver/checklist', requireRole('driver'), (req, res) => {
    const vid = num(req.query.vehicle_id);
    const [lo] = dayBounds(localDate(now()));
    const done = vid ? !!q('SELECT 1 FROM vehicle_checks WHERE vehicle_id = ? AND driver_id = ? AND at >= ?').get(vid, req.user.id, lo) : false;
    res.json({ on: checklistOn(), items: checklist(), done_today: done });
  });
  // Cost per ride: the van's cost per mile and drivers' pay per hour (managers only: kept out of
  // the settings everyone's page gets), then miles x rate + hours on shift x pay (+ fuel logged).
  const costRates = () => { const s = getSettings(); const n = (v) => (v === undefined || v === null || v === '' ? null : Number(v)); return { per_mile: n(s.cost_per_mile), hourly: n(s.cost_hourly) }; };
  // What the same rides would have cost by Uber or Lyft: a rough fare (base + per mile + per minute, with a
  // minimum). The defaults are close to a typical US fare; managers can change them to match their area.
  const RS_DEFAULT = { base: 6, per_mile: 2, per_min: 0.35, min: 10 };
  const RS_LIMIT = { base: 50, per_mile: 20, per_min: 5, min: 100 };
  const rsRates = () => { const s = getSettings(); const out = {}; for (const k of Object.keys(RS_DEFAULT)) { const v = s[`rs_${k}`]; out[k] = v === undefined || v === '' ? RS_DEFAULT[k] : Number(v); } return out; };
  // One way: the ride's estimated miles are the round trip, so half; about 2 minutes a mile plus 5 to get going.
  const rsFare = (roundMiles, r = rsRates()) => { const mi = Math.max(0, (roundMiles || 0) / 2); return Math.max(r.min, r.base + mi * r.per_mile + (mi * 2 + 5) * r.per_min); };
  app.put('/api/reports/costs/rates', requireRole('admin'), (req, res) => {
    const b = req.body || {};
    for (const [k, key, max] of [['per_mile', 'cost_per_mile', 20], ['hourly', 'cost_hourly', 500]]) {
      if (b[k] === undefined) continue;
      if (b[k] === '' || b[k] === null) { setSetting(key, ''); continue; }
      const v = Number(b[k]); if (!(v >= 0 && v <= max)) return bad(res, k === 'per_mile' ? 'Cost per mile is $0 to $20.' : 'Pay per hour is $0 to $500.');
      setSetting(key, String(Math.round(v * 100) / 100));
    }
    if (b.rideshare && typeof b.rideshare === 'object') {
      for (const k of Object.keys(RS_DEFAULT)) {
        const raw = b.rideshare[k]; if (raw === undefined) continue;
        if (raw === '' || raw === null) { setSetting(`rs_${k}`, ''); continue; }
        const v = Number(raw); if (!(v >= 0 && v <= RS_LIMIT[k])) return bad(res, 'Those rideshare prices don’t look right.');
        setSetting(`rs_${k}`, String(Math.round(v * 100) / 100));
      }
    }
    res.json({ rates: costRates(), rideshare: rsRates() });
  });
  app.get('/api/reports/costs', requireRole('admin'), (req, res) => {
    const to = isoDay(req.query.to) || localDate(now()); const from = isoDay(req.query.from) || addDays(to, -27);
    if (from > to) return bad(res, 'The start date is after the end date.');
    res.json(costReport(from, to));
  });
  function costReport(from, to) {
    const rates = costRates();
    const [lo] = dayBounds(from); const [, hi] = dayBounds(to);
    const nowIso = now();
    const shifts = q('SELECT started_at, ended_at, miles FROM shifts WHERE started_at >= ? AND started_at < ?').all(lo, hi);
    const breaks = q('SELECT started_at, ended_at FROM breaks WHERE started_at >= ? AND started_at < ?').all(lo, hi);
    const done = q("SELECT scheduled_at, est_miles, passengers, driver_id, en_route_at, onboard_at, completed_at, rideshare, rideshare_cost FROM rides WHERE status = 'completed' AND scheduled_at >= ? AND scheduled_at < ?").all(lo, hi);
    const rides = done.filter((r) => !r.rideshare);
    const sentOut = done.filter((r) => r.rideshare);
    const fuel = featureOn('fuel') ? q('SELECT at, cost FROM fuel_log WHERE at >= ? AND at < ?').all(lo, hi) : [];
    const long = (Date.parse(to) - Date.parse(from)) / 86400000 > 62;
    const periodOf = (iso) => { const d = localDate(iso); return long ? d.slice(0, 7) : monday(d); };
    const mins = (a, b) => Math.max(0, (Date.parse(b || nowIso) - Date.parse(a)) / 60000);
    const P = new Map();
    const get = (k) => { if (!P.has(k)) P.set(k, { period: k, rides: 0, miles: 0, hours: 0, fuel: 0, repairs: 0, rs: 0 }); return P.get(k); };
    const rs = rsRates();
    const known = rides.filter((r) => r.est_miles > 0); const avgMiles = known.length ? known.reduce((n, r) => n + r.est_miles, 0) / known.length : 10;
    for (const s of shifts) { const p = get(periodOf(s.started_at)); p.miles += s.miles || 0; p.hours += mins(s.started_at, s.ended_at) / 60; }
    for (const b of breaks) get(periodOf(b.started_at)).hours -= mins(b.started_at, b.ended_at) / 60;
    for (const r of rides) { const p = get(periodOf(r.scheduled_at)); p.rides++; p.rs += rsFare(r.est_miles > 0 ? r.est_miles : avgMiles, rs); }
    for (const f of fuel) get(periodOf(f.at)).fuel += f.cost || 0;
    // Repairs, tires and other van bills (Vehicles → Repairs & costs), on the day they were paid.
    const bills = more && more.expensesIn ? more.expensesIn(from, to) : [];
    for (const e of bills) get(periodOf(`${e.day}T12:00:00Z`)).repairs += e.cost || 0;
    const money = (n) => Math.round(n * 100) / 100;
    const cost = (p) => {
      const van = rates.per_mile != null ? p.miles * rates.per_mile : 0; const pay = rates.hourly != null ? Math.max(0, p.hours) * rates.hourly : 0;
      const total = van + pay + p.fuel + (p.repairs || 0);
      return { ...p, miles: Math.round(p.miles * 10) / 10, hours: Math.round(Math.max(0, p.hours) * 10) / 10, fuel: money(p.fuel), repairs: money(p.repairs || 0), van: money(van), pay: money(pay), total: money(total), per_ride: p.rides ? money(total / p.rides) : null,
        rideshare: money(p.rs), rideshare_per_ride: p.rides ? money(p.rs / p.rides) : null };
    };
    // Weeks (or months) with no shift time or fuel have nothing to divide: shown, but left out of the totals.
    const raw = [...P.values()].sort((a, b) => a.period.localeCompare(b.period)).map((p) => ({ ...p, tracked: p.hours > 0 || p.miles > 0 || p.fuel > 0 || p.repairs > 0 }));
    const periods = raw.map((p) => ({ ...cost(p), tracked: p.tracked }));
    const all = cost(raw.filter((p) => p.tracked).reduce((t, p) => ({ period: 'all', rides: t.rides + p.rides, miles: t.miles + p.miles, hours: t.hours + p.hours, fuel: t.fuel + p.fuel, repairs: t.repairs + p.repairs, rs: t.rs + p.rs }), { period: 'all', rides: 0, miles: 0, hours: 0, fuel: 0, repairs: 0, rs: 0 }));
    // How full each trip was, and how much of the time on shift drivers were out on rides. Rides a driver
    // had going at the same time count as one trip (picked up together, or dropped off on the way).
    const ms = (iso) => (iso ? Date.parse(iso) : NaN);
    const runs = [];
    const byDriver = new Map();
    for (const r of rides) { if (!r.driver_id || !r.completed_at) continue; if (!byDriver.has(r.driver_id)) byDriver.set(r.driver_id, []); byDriver.get(r.driver_id).push(r); }
    for (const list of byDriver.values()) {
      const spans = list.map((r) => { const end = ms(r.completed_at); let start = ms(r.en_route_at || r.onboard_at); if (!(start <= end)) start = end - 20 * 60000; return { start: Math.max(start, end - 3 * 3600000), end, people: Math.max(1, r.passengers || 1) }; })
        .sort((a, b) => a.start - b.start);
      let cur = null;
      for (const x of spans) {
        if (cur && x.start < cur.end) { cur.end = Math.max(cur.end, x.end); cur.people += x.people; cur.rides++; } else { cur = { ...x, rides: 1 }; runs.push(cur); }
      }
    }
    const busyHours = runs.reduce((n, x) => n + (x.end - x.start) / 3600000, 0);
    const shiftHours = Math.max(0, all.hours);
    const usage = runs.length ? {
      trips: runs.length,
      riders: runs.reduce((n, x) => n + x.people, 0),
      riders_per_trip: Math.round((runs.reduce((n, x) => n + x.people, 0) / runs.length) * 10) / 10,
      shared_trips: runs.filter((x) => x.rides > 1).length,
      busy_hours: Math.round(busyHours * 10) / 10,
      idle_pct: shiftHours > 0 ? Math.max(0, Math.min(100, Math.round((1 - busyHours / shiftHours) * 100))) : null,
    } : null;
    const rsSpent = sentOut.reduce((n, r) => n + (r.rideshare_cost || 0), 0);
    return { from, to, by: long ? 'month' : 'week', rates, rideshare_rates: rs, set: rates.per_mile != null || rates.hourly != null, fuel_logged: fuel.length > 0, repairs_logged: bills.length > 0, totals: all, periods, usage,
      sent_rideshare: { rides: sentOut.length, spent: money(rsSpent), priced: sentOut.filter((r) => r.rideshare_cost != null).length } };
  }

  // Fuel / charging log: drivers add a fill-up; managers see the list (and a CSV) on Vehicles.
  app.post('/api/driver/fuel', requireRole('driver'), (req, res) => {
    const b = req.body || {};
    const me = q('SELECT vehicle_id FROM users WHERE id = ?').get(req.user.id);
    const v = q('SELECT * FROM vehicles WHERE id = ?').get(num(b.vehicle_id) || me.vehicle_id); if (!v) return bad(res, 'Pick the vehicle.');
    const kind = b.kind === 'charge' ? 'charge' : 'fuel';
    const amount = num(b.amount); const cost = num(b.cost); const odo = num(b.odometer);
    if (amount == null && cost == null) return bad(res, kind === 'charge' ? 'Enter the kWh or what it cost.' : 'Enter the gallons or what it cost.');
    if (amount != null && (amount <= 0 || amount > 500)) return bad(res, 'That amount doesn’t look right.');
    if (cost != null && (cost < 0 || cost > 5000)) return bad(res, 'That cost doesn’t look right.');
    if (odo != null && (odo < 0 || odo > 2000000)) return bad(res, 'That odometer reading doesn’t look right.');
    const r = q('INSERT INTO fuel_log (vehicle_id, driver_id, at, kind, amount, cost, odometer, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(v.id, req.user.id, now(), kind, amount, cost, odo != null ? Math.round(odo) : null, str(b.note, 200) || null);
    if (odo != null) q('UPDATE vehicles SET mileage = ?, mileage_at = ? WHERE id = ?').run(Math.round(odo), now(), v.id);
    res.status(201).json({ entry: q('SELECT * FROM fuel_log WHERE id = ?').get(r.lastInsertRowid) });
  });
  app.get('/api/vehicles/fuel', requireRole('admin'), (req, res) => {
    const from = isoDay(req.query.from) || addDays(localDate(now()), -30); const to = isoDay(req.query.to) || localDate(now());
    const [lo] = dayBounds(from); const [, hi] = dayBounds(to);
    const rows = q(`SELECT f.*, v.name AS vehicle_name, u.name AS driver_name FROM fuel_log f LEFT JOIN vehicles v ON v.id = f.vehicle_id
                    LEFT JOIN users u ON u.id = f.driver_id WHERE f.at >= ? AND f.at < ? ORDER BY f.at DESC`).all(lo, hi);
    if (!req.query.csv) return res.json({ from, to, entries: rows.slice(0, 500), total_cost: Math.round(rows.reduce((n, r) => n + (r.cost || 0), 0) * 100) / 100 });
    const cell = (v) => `"${String(v ?? '').replace(/"/g, '""').replace(/^([=+\-@])/, "'$1")}"`;
    const out = [['Date', 'Vehicle', 'Driver', 'Type', 'Amount', 'Unit', 'Cost', 'Odometer', 'Note'],
      ...rows.map((r) => [localDate(r.at), r.vehicle_name, r.driver_name, r.kind, r.amount ?? '', r.kind === 'charge' ? 'kWh' : 'gal', r.cost ?? '', r.odometer ?? '', r.note || ''])];
    res.type('text/csv').set('Content-Disposition', `attachment; filename="fuel-${from}-to-${to}.csv"`).send(out.map((r) => r.map(cell).join(',')).join('\r\n'));
  });
  app.delete('/api/vehicles/fuel/:id', requireRole('admin'), (req, res) => {
    q('DELETE FROM fuel_log WHERE id = ?').run(Number(req.params.id));
    res.json({ ok: true });
  });

  app.post('/api/driver/checklist', requireRole('driver'), (req, res) => {
    const b = req.body || {};
    const v = q('SELECT * FROM vehicles WHERE id = ?').get(num(b.vehicle_id)); if (!v) return bad(res, 'Pick the vehicle you are driving.');
    const list = checklist();
    const given = new Map((Array.isArray(b.items) ? b.items : []).map((i) => [String(i && i.item), !!(i && i.ok)]));
    const items = list.map((item) => ({ item, ok: given.has(item) ? given.get(item) : false }));
    const note = str(b.note, 500) || null;
    const odo = num(b.odometer);
    if (odo != null && (odo < 0 || odo > 2000000)) return bad(res, 'That odometer reading doesn’t look right.');
    const problems = items.filter((i) => !i.ok).length;
    q('INSERT INTO vehicle_checks (vehicle_id, driver_id, at, items, problems, note, odometer) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(v.id, req.user.id, now(), JSON.stringify(items), problems, note, odo != null ? Math.round(odo) : null);
    if (odo != null) q('UPDATE vehicles SET mileage = ?, mileage_at = ? WHERE id = ?').run(Math.round(odo), now(), v.id);
    if (problems || note) {
      const bad_ = items.filter((i) => !i.ok).map((i) => i.item);
      tellManagers({ title: `${problems ? '⚠️' : '📝'} ${v.name}: ${problems ? `${problems} problem${problems === 1 ? '' : 's'}` : 'a note'} from ${first(req.user.name)}`,
        body: [bad_.join(', '), note].filter(Boolean).join(' · ').slice(0, 160), tag: `check-${v.id}`, url: '/admin#vehicles' });
    }
    res.status(201).json({ ok: true, problems });
  });

  // =====================================================================================
  // Driver scheduling
  // =====================================================================================
  const monday = (day) => { const dow = new Date(`${day}T12:00:00Z`).getUTCDay(); return addDays(day, -((dow + 6) % 7)); };
  // Drivers, then porters (backup drivers).
  const drivers = () => q(`SELECT u.id, u.name, u.phone, u.on_duty, ${IS_PORTER('u')} AS porter FROM users u WHERE u.active = 1 AND ${IS_DRIVER('u')} ORDER BY porter, u.name`).all();
  const planRows = (lo, hi) => q(`SELECT p.*, v.name AS vehicle_name FROM driver_plan p LEFT JOIN vehicles v ON v.id = p.vehicle_id
                                  WHERE p.day >= ? AND p.day < ? ORDER BY p.day, p.start`).all(lo, hi);
  const outPlan = (p) => ({ id: p.id, driver_id: p.driver_id, day: p.day, start: p.start, end: p.end, vehicle_id: p.vehicle_id, vehicle_name: p.vehicle_name || null, note: p.note || '', minutes: planMin(p) });
  function week(day) {
    const w = monday(day); const end = addDays(w, 7);
    const ds = drivers(); const rows = planRows(w, end).map(outPlan);
    const hours = Object.fromEntries(ds.map((d) => [d.id, r1(rows.filter((p) => p.driver_id === d.id).reduce((n, p) => n + p.minutes, 0) / 60)]));
    return { week: w, days: [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(w, i)), today: localDate(now()),
      drivers: ds.map((d) => ({ id: d.id, name: d.name, hours: hours[d.id], porter: !!d.porter })), shifts: rows, time_off: crew.timeOffIn(w, addDays(w, 6)),
      vehicles: shuttles().map((v) => ({ id: v.id, name: v.name })) };
  }
  app.get('/api/schedule', requireRole('admin'), (req, res) => res.json(week(isoDay(req.query.week) || localDate(now()))));

  // Timesheets: hours each driver actually worked (shift start to end, from the app or the
  // driver page) next to the hours planned, breaks taken out. A shift counts on the day it started.
  function timesheet(day) {
    const w = monday(day); const end = addDays(w, 7);
    const days = [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(w, i));
    const [lo] = dayBounds(w); const [hi] = dayBounds(end);
    const nowIso = now();
    const shifts = q(`SELECT s.*, u.name FROM shifts s JOIN users u ON u.id = s.driver_id WHERE s.started_at >= ? AND s.started_at < ? ORDER BY s.started_at`).all(lo, hi);
    const breaks = q('SELECT * FROM breaks WHERE started_at >= ? AND started_at < ?').all(lo, addDays(end, 1));
    const plan = planRows(w, end).map(outPlan);
    const people = new Map(drivers().map((d) => [d.id, { id: d.id, name: d.name, porter: !!d.porter }]));
    for (const s of shifts) if (!people.has(s.driver_id)) people.set(s.driver_id, { id: s.driver_id, name: s.name, porter: false });
    const mins = (a, b) => Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 60000));
    const hhmm = (iso) => new Intl.DateTimeFormat('en-GB', { timeZone: tz(), hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
    const out = [...people.values()].map((p) => {
      const perDay = days.map((d) => {
        const mine = shifts.filter((s) => s.driver_id === p.id && localDate(s.started_at) === d);
        const worked = mine.reduce((n, s) => n + mins(s.started_at, s.ended_at || nowIso), 0);
        const brk = mine.reduce((n, s) => n + breaks.filter((b) => b.driver_id === p.id && b.started_at >= s.started_at && b.started_at <= (s.ended_at || nowIso))
          .reduce((m, b) => m + mins(b.started_at, b.ended_at || s.ended_at || nowIso), 0), 0);
        const pl = plan.find((x) => x.driver_id === p.id && x.day === d);
        return {
          day: d, planned_min: pl ? pl.minutes : 0, planned: pl ? `${pl.start}–${pl.end}` : null,
          in: mine.length ? hhmm(mine[0].started_at) : null, out: mine.length ? (mine[mine.length - 1].ended_at ? hhmm(mine[mine.length - 1].ended_at) : 'still on') : null,
          worked_min: worked, break_min: Math.min(brk, worked), paid_min: Math.max(0, worked - brk), shifts: mine.length,
        };
      });
      const sum = (k) => perDay.reduce((n, x) => n + x[k], 0);
      return { ...p, days: perDay, totals: { planned_min: sum('planned_min'), worked_min: sum('worked_min'), break_min: sum('break_min'), paid_min: sum('paid_min') } };
    }).filter((p) => p.totals.planned_min || p.totals.worked_min);
    return { week: w, days, today: localDate(nowIso), drivers: out };
  }
  app.get('/api/schedule/timesheet', requireRole('admin'), (req, res) => {
    const t = timesheet(isoDay(req.query.week) || localDate(now()));
    if (!req.query.csv) return res.json(t);
    const cell = (v) => `"${String(v ?? '').replace(/"/g, '""').replace(/^([=+\-@])/, "'$1")}"`;
    const h = (m) => (m / 60).toFixed(2);
    const rows = [['Driver', 'Day', 'Scheduled', 'Scheduled hours', 'Clock in', 'Clock out', 'Hours on shift', 'Breaks (hours)', 'Paid hours']];
    for (const p of t.drivers) {
      for (const d of p.days) if (d.planned_min || d.worked_min) rows.push([p.name, d.day, d.planned || '', h(d.planned_min), d.in || '', d.out || '', h(d.worked_min), h(d.break_min), h(d.paid_min)]);
      rows.push([`${p.name} total`, '', '', h(p.totals.planned_min), '', '', h(p.totals.worked_min), h(p.totals.break_min), h(p.totals.paid_min)]);
    }
    res.type('text/csv').set('Content-Disposition', `attachment; filename="timesheet-week-of-${t.week}.csv"`).send(rows.map((r) => r.map(cell).join(',')).join('\r\n'));
  });
  // My hours (driver app, Me tab): this driver's own row of the timesheet, this week or another.
  app.get('/api/driver/hours', requireRole('driver'), (req, res) => {
    const t = timesheet(isoDay(req.query.week) || localDate(now()));
    const mine = t.drivers.find((p) => p.id === req.user.id);
    res.json({ week: t.week, today: t.today, prev: addDays(t.week, -7), next: addDays(t.week, 7),
      days: (mine ? mine.days : t.days.map((day) => ({ day, planned_min: 0, planned: null, in: null, out: null, worked_min: 0, break_min: 0, paid_min: 0, shifts: 0 }))),
      totals: mine ? mine.totals : { planned_min: 0, worked_min: 0, break_min: 0, paid_min: 0 } });
  });
  // Save a week: the whole plan for that week (what isn't sent is removed). Drivers whose shifts
  // changed get a push.
  app.put('/api/schedule', requireRole('admin'), atomic((req, res) => {
    const b = req.body || {};
    const w = monday(isoDay(b.week) || localDate(now())); const end = addDays(w, 7);
    if (!Array.isArray(b.shifts) || b.shifts.length > 500) return bad(res, 'Send the week’s shifts.');
    const ids = new Set(drivers().map((d) => d.id)); const vans = new Set(shuttles().map((v) => v.id));
    const clean = [];
    for (const s of b.shifts) {
      const day = isoDay(s && s.day); const did = Number(s && s.driver_id);
      if (!day || day < w || day >= end) return bad(res, 'A shift is outside this week.');
      if (!ids.has(did)) return bad(res, 'A shift is for someone who isn’t a driver.');
      if (!HM.test(s.start || '') || !HM.test(s.end || '')) return bad(res, 'Give each shift a start and end time.');
      if (s.start === s.end) return bad(res, 'A shift can’t start and end at the same time.');
      const vid = s.vehicle_id ? Number(s.vehicle_id) : null;
      if (vid && !vans.has(vid)) return bad(res, 'That vehicle isn’t a shuttle.');
      if (clean.some((c) => c.driver_id === did && c.day === day)) return bad(res, 'One shift per driver per day.');
      if (crew.offOn(did, day)) return bad(res, `${(q('SELECT name FROM users WHERE id = ?').get(did) || {}).name || 'They'} has time off that day.`);
      clean.push({ driver_id: did, day, start: s.start, end: s.end, vehicle_id: vid, note: str(s.note, 120) || null });
    }
    const sig = (p) => `${p.driver_id}|${p.day}|${p.start}|${p.end}|${p.vehicle_id || ''}|${p.note || ''}`;
    const before = new Set(planRows(w, end).map(sig)); const after = new Set(clean.map(sig));
    const touched = new Set([...before].filter((x) => !after.has(x)).concat([...after].filter((x) => !before.has(x))).map((x) => Number(x.split('|')[0])));
    q('DELETE FROM driver_plan WHERE day >= ? AND day < ?').run(w, end);
    const ins = q('INSERT INTO driver_plan (driver_id, day, start, end, vehicle_id, note, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (const p of clean) ins.run(p.driver_id, p.day, p.start, p.end, p.vehicle_id, p.note, now());
    if (touched.size && b.notify !== false && addDays(w, 6) >= localDate(now())) {
      quietly(push.notifyUsers([...touched], { title: '📅 Your shifts changed', body: `Week of ${new Date(`${w}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' })}. Tap to see them.`, tag: `plan-${w}`, url: '/driver#me', kind: 'team' }));
    }
    live.soon('rides', 300);
    res.json({ ...week(w), notified: b.notify !== false ? touched.size : 0 });
  }));
  // Copy last week (or any week) onto another week. Shifts already on that week are kept.
  app.post('/api/schedule/copy', requireRole('admin'), (req, res) => {
    const b = req.body || {};
    const to = monday(isoDay(b.to) || localDate(now())); const from = monday(isoDay(b.from) || addDays(to, -7));
    if (from === to) return bad(res, 'Pick a different week to copy.');
    const have = new Set(planRows(to, addDays(to, 7)).map((p) => `${p.driver_id}|${p.day}`));
    const ids = new Set(drivers().map((d) => d.id));
    let n = 0;
    const ins = q('INSERT INTO driver_plan (driver_id, day, start, end, vehicle_id, note, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (const p of planRows(from, addDays(from, 7))) {
      const day = addDays(to, Math.round((Date.parse(`${p.day}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86400000));
      if (!ids.has(p.driver_id) || have.has(`${p.driver_id}|${day}`) || crew.offOn(p.driver_id, day)) continue;
      ins.run(p.driver_id, day, p.start, p.end, p.vehicle_id, p.note, now()); n++;
    }
    res.json({ ...week(to), copied: n });
  });
  // A driver's own shifts: today and the next two weeks.
  app.get('/api/driver/schedule', requireRole('driver'), (req, res) => {
    const today = localDate(now());
    const rows = q(`SELECT p.*, v.name AS vehicle_name FROM driver_plan p LEFT JOIN vehicles v ON v.id = p.vehicle_id
                    WHERE p.driver_id = ? AND p.day >= ? AND p.day < ? ORDER BY p.day`).all(req.user.id, today, addDays(today, 15));
    res.json({ today, shifts: rows.map(outPlan) });
  });
  // The desk: who's scheduled today, who's on, who's late, and who's coming on next.
  function today() {
    const day = localDate(now()); const nowHM = localHM();
    const [lo] = dayBounds(day);
    const rows = q(`SELECT p.*, v.name AS vehicle_name, u.name, u.phone, u.on_duty FROM driver_plan p JOIN users u ON u.id = p.driver_id
                    LEFT JOIN vehicles v ON v.id = p.vehicle_id WHERE p.day = ? AND u.active = 1 ORDER BY p.start`).all(day);
    const list = rows.map((p) => {
      const started = !!q('SELECT 1 FROM shifts WHERE driver_id = ? AND started_at >= ?').get(p.driver_id, lo);
      const overnight = p.end <= p.start;
      const over = !overnight && nowHM >= p.end;
      const late = !p.on_duty && !started && !over && hmMin(nowHM) - hmMin(p.start) >= 10;
      const state = p.on_duty ? 'on' : over || (started && nowHM >= p.start) ? 'done' : late ? 'late' : nowHM < p.start ? 'later' : 'due';
      return { ...outPlan(p), name: p.name, phone: p.phone, on_duty: !!p.on_duty, state, starts: fmtHM(p.start), ends: fmtHM(p.end) };
    });
    const next = list.find((p) => p.state === 'later') || null;
    return { day, now: nowHM, shifts: list, next: next ? { name: next.name, start: next.start, starts: next.starts } : null };
  }
  app.get('/api/schedule/today', requireRole('advisor'), (req, res) => res.json(today()));
  app.locals.scheduleToday = today;

  // =====================================================================================
  // Daily email summary
  // =====================================================================================
  const summaryMode = () => (['evening', 'morning'].includes(getSettings().summary_email) ? getSettings().summary_email : 'off');
  const summaryTo = () => {
    const typed = String(getSettings().summary_to || '').split(/[\s,;]+/).filter((a) => EMAIL.test(a));
    return typed.length ? typed : managers().map((u) => u.email).filter((a) => EMAIL.test(a));
  };
  const SEND_AT = { evening: '19:00', morning: '07:00' };
  // The daily summary, in English or Spanish (each manager gets the language they picked for the staff pages).
  const KIND_ES = { damage: 'Daño', accident: 'Choque', breakdown: 'Descompostura', other: 'Problema' };
  function buildSummary(day, lang = 'en') {
    const es = lang === 'es'; const L = (en, sp) => (es ? sp : en);
    const d = buildDailyReport(day).shuttle;
    const [lo, hi] = dayBounds(day);
    const name = getSettings().dealer_name || 'Shuttle';
    const rides = q(`${RIDE_SELECT} WHERE r.scheduled_at >= ? AND r.scheduled_at < ?`).all(lo, hi);
    const pretty = (x) => (es ? new Date(`${x}T12:00:00Z`).toLocaleDateString('es-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' }) : prettyDay(x));
    const hm = (x) => (es ? fmtHM(x).replace(/am$/, ' a.m.').replace(/pm$/, ' p.m.') : fmtHM(x));
    const s_ = (n, sp) => (n === 1 ? '' : sp || 's');
    // Busiest hour by rides scheduled.
    const byHour = new Map();
    for (const r of rides.filter((x) => x.status !== 'cancelled')) { const h = localHM(new Date(r.scheduled_at)).slice(0, 2); byHour.set(h, (byHour.get(h) || 0) + 1); }
    const busiest = [...byHour.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
    const late = rides.filter((r) => r.status === 'completed' && r.onboard_at && (Date.parse(r.onboard_at) - Date.parse(r.scheduled_at)) / 60000 > 10);
    const noShows = rides.filter((r) => r.status === 'cancelled' && /no-show/i.test(r.cancel_reason || ''));
    const on = featureOn;
    const fb = on('ratings') ? feedback(day, day) : { recent: [], count: 0 };
    const care_ = on('care') ? shuttles().map(care) : [];
    const checks = q(`SELECT c.*, v.name AS vehicle_name, u.name AS driver_name FROM vehicle_checks c JOIN vehicles v ON v.id = c.vehicle_id
                      LEFT JOIN users u ON u.id = c.driver_id WHERE c.at >= ? AND c.at < ? AND (c.problems > 0 OR c.note IS NOT NULL)`).all(lo, hi).filter(() => on('checklist'));
    const planned = on('schedule') ? q('SELECT p.*, u.name FROM driver_plan p JOIN users u ON u.id = p.driver_id WHERE p.day = ?').all(day) : [];
    const isToday = day === localDate(now()); const nowHM = localHM();
    const missed = planned.filter((p) => !(isToday && nowHM < p.start) && !q('SELECT 1 FROM shifts WHERE driver_id = ? AND started_at >= ? AND started_at < ?').get(p.driver_id, lo, hi));
    const h = (m) => `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
    const look = [
      ...fb.recent.filter((r) => r.stars <= alertAt()).map((r) => `${'★'.repeat(r.stars)}${'☆'.repeat(5 - r.stars)} ${L('from', 'de')} ${r.customer}${r.driver ? ` (${L('driver', 'conductor')} ${first(r.driver)})` : ''}${r.comment ? `: "${r.comment}"` : ''}`),
      ...noShows.map((r) => `${L('No-show', 'No se presentó')}: ${r.customer_name} ${L('at', 'a las')} ${hm(localHM(new Date(r.scheduled_at)))}${r.driver_name ? ` (${first(r.driver_name)})` : ''}`),
      ...missed.map((p) => L(`${p.name} was scheduled ${fmtHM(p.start)}–${fmtHM(p.end)} but didn’t start a shift`, `${p.name} tenía turno de ${hm(p.start)} a ${hm(p.end)} pero no lo empezó`)),
      ...checks.map((c) => `${es ? `Revisión de ${c.vehicle_name}` : `${c.vehicle_name} checklist`} (${first(c.driver_name)}): ${[JSON.parse(c.items).filter((i) => !i.ok).map((i) => i.item).join(', '), c.note].filter(Boolean).join(' · ')}`),
      ...care_.filter((c) => c.state === 'due').map((c) => L(`${c.name} is due for ${c.electric ? 'a tire rotation' : 'service'} (${c.miles.toLocaleString()} mi)`, `A ${c.name} le toca ${c.electric ? 'rotación de llantas' : 'servicio'} (${c.miles.toLocaleString('en-US')} mi)`)),
      ...care_.filter((c) => c.state === 'soon').map((c) => L(`${c.name} needs service soon (${c.miles_left.toLocaleString()} mi left)`, `A ${c.name} pronto le toca servicio (faltan ${c.miles_left.toLocaleString('en-US')} mi)`)),
      ...(d.still_open ? [L(`${d.still_open} ride${d.still_open === 1 ? ' is' : 's are'} still open`, `${d.still_open} viaje${s_(d.still_open)} sigue${d.still_open === 1 ? '' : 'n'} abierto${s_(d.still_open)}`)] : []),
      ...(on('incidents') ? crew.incidentsOn(lo, hi) : []).map((i) => `${es ? KIND_ES[i.kind] || 'Problema' : i.kind_name}${i.vehicle_name ? ` · ${i.vehicle_name}` : ''} ${L('reported by', 'reportado por')} ${first(i.driver)}${i.cant_drive ? L(' (can’t be driven)', ' (no se puede manejar)') : ''}${i.note ? `: ${i.note.slice(0, 100)}` : ''}`),
      ...(() => { // the next day's schedule looks short
        if (!on('staffing')) return [];
        const next = addDays(day, 1); const st = crew.staffing(next);
        if (!st.enough) return [];
        const dd = st.days.find((x) => x.day === next);
        if (!dd || !dd.short.length) return [];
        const wd = new Date(`${next}T12:00:00Z`).toLocaleDateString(es ? 'es-US' : 'en-US', { timeZone: 'UTC', weekday: 'long' });
        const parts = dd.short.map((x) => (es ? `${hm(x.from)}–${hm(x.to)}: normalmente ${x.need} conductor${x.need === 1 ? '' : 'es'}, ${x.planned} planeado${s_(x.planned)}` : x.text));
        return [L(`${wd} looks short: ${parts.join('; ')}`, `El ${wd} parece corto: ${parts.join('; ')}`)];
      })(),
      ...(() => {
        const offs = on('timeoff') ? q("SELECT COUNT(*) AS n FROM time_off WHERE status = 'pending'").get().n : 0;
        const sw = on('swaps') ? q("SELECT COUNT(*) AS n FROM shift_swaps WHERE status = 'taken'").get().n : 0;
        if (!(offs + sw)) return [];
        return [es ? `Esperan tu respuesta: ${[offs ? `${offs} solicitud${offs === 1 ? '' : 'es'} de días libres` : '', sw ? `${sw} cambio${s_(sw)} de turno` : ''].filter(Boolean).join(' y ')} (página Horario)`
          : `Waiting for you: ${[offs ? `${offs} time off request${offs === 1 ? '' : 's'}` : '', sw ? `${sw} shift swap${sw === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ')} (Schedule page)`];
      })(),
    ];
    const lines = [
      `${name} · ${pretty(day)}`, '',
      L(`RIDES: ${d.completed} done of ${d.rides} (${d.pickups} pick ups, ${d.dropoffs} drop offs) · ${d.people} people`,
        `VIAJES: ${d.completed} terminados de ${d.rides} (${d.pickups} para recoger, ${d.dropoffs} para dejar) · ${d.people} personas`),
      L(`On time: ${d.on_time_pct == null ? '—' : `${d.on_time_pct}%`} · late (10+ min): ${late.length} · no-shows: ${d.no_shows} · cancelled: ${d.cancelled - d.no_shows}`,
        `A tiempo: ${d.on_time_pct == null ? '—' : `${d.on_time_pct}%`} · tarde (10+ min): ${late.length} · no se presentaron: ${d.no_shows} · cancelados: ${d.cancelled - d.no_shows}`),
      L(`Busiest hour: ${busiest ? `${fmtHM(`${busiest[0]}:00`)} (${busiest[1]} ride${busiest[1] === 1 ? '' : 's'})` : '—'}`,
        `Hora más ocupada: ${busiest ? `${hm(`${busiest[0]}:00`)} (${busiest[1]} viaje${s_(busiest[1])})` : '—'}`),
      ...(on('ratings') ? [L(`Ratings: ${fb.count ? `${fb.avg} ★ average from ${fb.count} customer${fb.count === 1 ? '' : 's'}` : 'none today'}`,
        `Calificaciones: ${fb.count ? `${fb.avg} ★ de promedio, de ${fb.count} cliente${s_(fb.count)}` : 'ninguna hoy'}`)] : []),
      '', L('DRIVERS', 'CONDUCTORES'),
      ...(d.drivers.length ? d.drivers.map((x) => (es ? `  ${x.name}: ${x.rides} viaje${s_(x.rides)}${x.shift_min != null ? `, ${h(x.shift_min)} en turno` : ''}${x.miles != null ? `, ${x.miles} mi` : ''}`
        : `  ${x.name}: ${x.rides} ride${x.rides === 1 ? '' : 's'}${x.shift_min != null ? `, ${h(x.shift_min)} on shift` : ''}${x.miles != null ? `, ${x.miles} mi` : ''}`)) : [L('  Nobody drove.', '  Nadie manejó.')]),
      '', L('NEEDS A LOOK', 'PARA REVISAR'),
      ...(look.length ? look.map((l) => `  • ${l}`) : [L('  Nothing. A good day.', '  Nada. Buen día.')]),
    ];
    const subject = es ? `${name} transporte · ${pretty(day)}: ${d.completed} viaje${s_(d.completed)}${look.length ? ` · ${look.length} para revisar` : ''}`
      : `${name} shuttle · ${prettyDay(day)}: ${d.completed} rides${look.length ? ` · ${look.length} to look at` : ''}`;
    return { day, lang: es ? 'es' : 'en', subject, text: lines.join('\n'), needs_look: look.length };
  }
  // Each address gets the summary in the language its staff account picked (English for anyone else).
  const langOf = (addr) => { const u = q('SELECT lang FROM users WHERE lower(email) = lower(?) AND active = 1').get(addr); return u && u.lang === 'es' ? 'es' : 'en'; };
  app.locals.buildSummary = buildSummary;
  const coveredDay = (mode, at = new Date()) => (mode === 'morning' ? addDays(localDate(at.toISOString()), -1) : localDate(at.toISOString()));
  // Every 10 minutes: once the time has come, send the day's summary (once).
  function summaryTick(at = new Date()) {
    const mode = summaryMode(); if (mode === 'off' || !mailer.configured || !featureOn('summary')) return null;
    if (localHM(at) < SEND_AT[mode]) return null;
    const day = coveredDay(mode, at);
    if (getSettings().summary_sent_day === day) return null;
    setSetting('summary_sent_day', day);
    const s = buildSummary(day); const to = summaryTo(); let sEs = null;
    for (const addr of to) {
      const m = langOf(addr) === 'es' ? (sEs ||= buildSummary(day, 'es')) : s;
      mailer.send({ to: addr, subject: m.subject, text: m.text }).catch((e) => console.error(new Date().toLocaleString(), `[summary] Emailing ${addr} failed: ${e.message}`));
    }
    return { ...s, to, spanish_to: to.filter((a) => langOf(a) === 'es') };
  }
  app.locals.summaryTick = summaryTick;
  app.get('/api/summary', requireRole('admin'), (req, res) => {
    const mode = summaryMode();
    const day = isoDay(req.query.day) || coveredDay(mode === 'off' ? 'evening' : mode);
    res.json({ mode, to: getSettings().summary_to || '', sends_to: summaryTo(), email_ready: !!mailer.configured, last_sent: getSettings().summary_sent_day || null, preview: buildSummary(day, req.user.lang) });
  });
  app.put('/api/summary', requireRole('admin'), (req, res) => {
    const b = req.body || {};
    if (b.mode !== undefined) { if (!['off', 'evening', 'morning'].includes(b.mode)) return bad(res, 'Pick off, evening or morning.'); setSetting('summary_email', b.mode); }
    if (b.to !== undefined) {
      const list = String(b.to || '').split(/[\s,;]+/).filter(Boolean);
      const wrong = list.find((a) => !EMAIL.test(a)); if (wrong) return bad(res, `“${wrong.slice(0, 60)}” isn’t an email address.`);
      setSetting('summary_to', list.join(', '));
    }
    // Turning it on doesn't send today's (or yesterday's) right away if that time has passed.
    if (b.mode && b.mode !== 'off' && localHM() >= SEND_AT[b.mode]) setSetting('summary_sent_day', coveredDay(b.mode));
    res.json({ mode: summaryMode(), to: getSettings().summary_to || '', sends_to: summaryTo() });
  });
  app.post('/api/summary/test', requireRole('admin'), async (req, res) => {
    if (!mailer.configured) return bad(res, 'Set up the email account first (Settings → Phone & email).');
    const mode = summaryMode(); const s = buildSummary(isoDay((req.body || {}).day) || coveredDay(mode === 'off' ? 'evening' : mode), req.user.lang);
    try { await mailer.send({ to: req.user.email, subject: `[Test] ${s.subject}`, text: s.text }, { timeoutMs: 15000 }); }
    catch (e) { return bad(res, `Sending failed: ${e.message}`, 502); }
    res.json({ ok: true, to: req.user.email });
  });

  // =====================================================================================
  // Monthly one-pager: the month on one page (PDF), to download any time and emailed on the 1st
  // =====================================================================================
  const isMonth = (m) => realMonth(m);
  const lastMonth = (at = new Date()) => { const d = localDate(at.toISOString()); const [y, m] = d.split('-').map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`; };
  const monthBefore = (ym) => { const [y, m] = ym.split('-').map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`; };
  const monthDays = (ym) => { const [y, m] = ym.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).getUTCDate(); };
  const monthName = (ym) => new Date(`${ym}-15T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', year: 'numeric' });
  function monthStats(ym) {
    const from = `${ym}-01`; const to = `${ym}-${String(monthDays(ym)).padStart(2, '0')}`;
    const [lo] = dayBounds(from); const [, hi] = dayBounds(to);
    const inMonth = (iso) => iso && localDate(iso).slice(0, 7) === ym;
    const mins = (a, b) => Math.max(0, (Date.parse(b || now()) - Date.parse(a)) / 60000);
    const rides = q(`${RIDE_SELECT} WHERE r.scheduled_at >= ? AND r.scheduled_at < ?`).all(lo, hi).filter((r) => inMonth(r.scheduled_at));
    const done = rides.filter((r) => r.status === 'completed');
    const timed = done.filter((r) => r.onboard_at);
    const onTime = timed.length ? Math.round((timed.filter((r) => mins(r.scheduled_at, r.onboard_at) <= 10).length / timed.length) * 100) : null;
    const perDay = Array.from({ length: monthDays(ym) }, () => 0);
    for (const r of done) perDay[Number(localDate(r.scheduled_at).slice(8, 10)) - 1]++;
    const byHour = new Map(); const byWeekday = Array(7).fill(0);
    for (const r of done) {
      const h = localHM(new Date(r.scheduled_at)).slice(0, 2); byHour.set(h, (byHour.get(h) || 0) + 1);
      byWeekday[new Date(`${localDate(r.scheduled_at)}T12:00:00Z`).getUTCDay()]++;
    }
    const busyHour = [...byHour.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
    const busyDay = byWeekday.indexOf(Math.max(...byWeekday));
    // Drivers: rides done, hours on shift less breaks, GPS miles, rating.
    const shifts = q('SELECT s.*, u.name FROM shifts s JOIN users u ON u.id = s.driver_id WHERE s.started_at >= ? AND s.started_at < ?').all(lo, hi).filter((s) => inMonth(s.started_at));
    const brk = q('SELECT b.*, u.name FROM breaks b JOIN users u ON u.id = b.driver_id WHERE b.started_at >= ? AND b.started_at < ?').all(lo, hi).filter((b) => inMonth(b.started_at));
    const D = new Map(); const get = (n) => { if (!D.has(n)) D.set(n, { name: n, rides: 0, min: 0, miles: 0, rating: null }); return D.get(n); };
    for (const r of done) if (r.driver_name) get(r.driver_name).rides++;
    for (const s of shifts) { const d = get(s.name); d.min += mins(s.started_at, s.ended_at); d.miles += s.miles || 0; }
    for (const b of brk) get(b.name).min -= mins(b.started_at, b.ended_at);
    const fb = featureOn('ratings') ? feedback(from, to) : null;
    if (fb) for (const x of fb.drivers) if (D.has(x.name)) D.get(x.name).rating = x.avg;
    const drivers = [...D.values()].map((d) => ({ ...d, hours: Math.round(Math.max(0, d.min) / 6) / 10, miles: Math.round(d.miles) })).sort((a, b) => b.rides - a.rides || a.name.localeCompare(b.name));
    const costs = featureOn('costs') ? costReport(from, to) : null;
    return {
      month: ym, name: monthName(ym), from, to,
      rides: rides.length, completed: done.length, people: done.reduce((n, r) => n + (r.passengers || 1), 0),
      pickups: done.filter((r) => r.type === 'pickup').length, dropoffs: done.filter((r) => r.type === 'dropoff').length,
      cancelled: rides.filter((r) => r.status === 'cancelled' && !/no-show/i.test(r.cancel_reason || '')).length,
      no_shows: rides.filter((r) => r.status === 'cancelled' && /no-show/i.test(r.cancel_reason || '')).length,
      online: rides.filter((r) => ['customer', 'kiosk'].includes(r.source)).length,
      on_time_pct: onTime, per_day: perDay,
      busiest_hour: busyHour ? { hour: fmtHM(`${busyHour[0]}:00`), rides: busyHour[1] } : null,
      busiest_day: done.length ? ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'][busyDay] : null,
      miles: Math.round(shifts.reduce((n, s) => n + (s.miles || 0), 0)),
      hours: Math.round(drivers.reduce((n, d) => n + d.hours, 0) * 10) / 10,
      rating: fb ? { avg: fb.avg, count: fb.count } : null,
      cost: costs && costs.set ? { per_ride: costs.totals.per_ride, total: costs.totals.total } : null,
      drivers,
      // Up to three kind comments (4 or 5 stars with words), not ones a manager hid.
      kind_words: fb ? fb.recent.filter((x, i, all) => x.stars >= 4 && x.comment && x.comment.trim() && !x.hidden && all.findIndex((y) => (y.comment || '').trim().toLowerCase() === x.comment.trim().toLowerCase()) === i).slice(0, 3).map((x) => ({ comment: x.comment.trim(), customer: x.customer || '', driver: x.driver || '' })) : [],
    };
  }
  function monthReport(ym) {
    const m = monthStats(ym); const prev = monthStats(monthBefore(ym));
    const change = (a, b) => (a == null || b == null || !b ? null : Math.round(((a - b) / b) * 100));
    return { ...m, dealer: getSettings().dealer_name || 'Shuttle', prev: { name: prev.name, completed: prev.completed, on_time_pct: prev.on_time_pct, per_ride: prev.cost && prev.cost.per_ride },
      change: { completed: change(m.completed, prev.completed), on_time_pts: m.on_time_pct != null && prev.on_time_pct != null ? m.on_time_pct - prev.on_time_pct : null } };
  }
  app.locals.monthReport = monthReport;
  function monthPdf(r) {
    const { createPdf } = require('../../pdf');
    const p = createPdf(); const L = 40; const Rt = 572; const full = Rt - L;
    const ink = '#111827'; const muted = '#6b7280'; const line = '#e5e7eb'; const brand = getSettings().brand_color && /^#[0-9a-f]{6}$/i.test(getSettings().brand_color) ? getSettings().brand_color : '#334e68';
    const money = (n) => (n == null ? '-' : `$${Number(n).toFixed(2)}`);
    // Header band.
    p.rect(0, 0, 612, 92, { fill: brand });
    p.text(L, 26, r.dealer, { size: 22, bold: true, color: '#ffffff' });
    p.text(L, 58, `Shuttle month: ${r.name}`, { size: 13, color: '#ffffff' });
    p.text(Rt, 62, `Made ${new Date().toLocaleDateString('en-US', { timeZone: tz(), month: 'short', day: 'numeric', year: 'numeric' })}`, { size: 9, color: '#ffffff', align: 'right' });
    // Tiles.
    const tile = (x, top, w, big, label, sub, subColor) => {
      p.rect(x, top, w, 74, { fill: '#f8fafc', stroke: line });
      p.text(x + 12, top + 12, big, { size: 22, bold: true, color: ink });
      p.text(x + 12, top + 42, label, { size: 9, color: muted });
      if (sub) p.text(x + 12, top + 56, p.fit(sub, w - 20, 8), { size: 8, bold: true, color: subColor || muted });
    };
    const arrow = (n, unit = '%') => (n == null ? '' : n === 0 ? `Same as ${r.prev.name.split(' ')[0]}` : `${n > 0 ? 'Up' : 'Down'} ${Math.abs(n)}${unit} from ${r.prev.name.split(' ')[0]}`);
    const tw = (full - 3 * 10) / 4; let top = 110;
    tile(L, top, tw, String(r.completed), 'rides done', arrow(r.change.completed), r.change.completed > 0 ? '#15803d' : r.change.completed < 0 ? '#b45309' : muted);
    tile(L + (tw + 10), top, tw, String(r.people), 'people carried', `${r.pickups} pick ups · ${r.dropoffs} drop offs`);
    tile(L + 2 * (tw + 10), top, tw, r.on_time_pct == null ? '-' : `${r.on_time_pct}%`, 'on time (within 10 min)', arrow(r.change.on_time_pts, ' pts'), r.change.on_time_pts > 0 ? '#15803d' : r.change.on_time_pts < 0 ? '#b45309' : muted);
    tile(L + 3 * (tw + 10), top, tw, r.rating && r.rating.avg != null ? `${r.rating.avg} / 5` : '-', 'customer rating', r.rating ? `${r.rating.count} rating${r.rating.count === 1 ? '' : 's'}` : 'Ratings are off');
    top += 84;
    tile(L, top, tw, r.cost ? money(r.cost.per_ride) : '-', 'cost per ride', r.cost ? (r.cost.per_ride == null ? 'No shift time recorded' : `${money(r.cost.total)} in all`) : 'Set rates under Reports');
    tile(L + (tw + 10), top, tw, r.miles.toLocaleString('en-US'), 'miles driven', 'GPS miles on shift');
    tile(L + 2 * (tw + 10), top, tw, String(r.hours), 'driver hours', 'On shift, breaks taken out');
    tile(L + 3 * (tw + 10), top, tw, String(r.no_shows + r.cancelled), 'no-shows and cancels', `${r.no_shows} no-show${r.no_shows === 1 ? '' : 's'} · ${r.cancelled} cancelled`);
    // Rides per day.
    top += 98;
    p.text(L, top, 'Rides each day', { size: 12, bold: true, color: ink }); top += 22;
    const ch = 110; const max = Math.max(1, ...r.per_day); const bw = full / r.per_day.length;
    p.line(L, top + ch, Rt, top + ch, { color: '#cbd5e1' });
    r.per_day.forEach((n, i) => {
      const h = (n / max) * (ch - 14);
      if (n) p.rect(L + i * bw + 1.5, top + ch - h, bw - 3, h, { fill: brand });
      if (n === max && n) p.text(L + i * bw + bw / 2, top + ch - h - 11, String(n), { size: 7, color: muted, align: 'center' });
      if (i === 0 || (i + 1) % 5 === 0) p.text(L + i * bw + bw / 2, top + ch + 4, String(i + 1), { size: 7, color: muted, align: 'center' });
    });
    top += ch + 22;
    const notes = [r.busiest_day ? `Busiest days: ${r.busiest_day}` : null, r.busiest_hour ? `busiest hour: ${r.busiest_hour.hour} (${r.busiest_hour.rides} rides)` : null,
      r.online ? `${r.online} booked by customers online or at the kiosk` : null].filter(Boolean).join(' · ');
    if (notes) { p.text(L, top, p.fit(notes, full, 9), { size: 9, color: muted }); top += 22; }
    // Drivers.
    p.text(L, top, 'Drivers', { size: 12, bold: true, color: ink }); top += 22;
    const cols = [[L, 'Driver', 'left'], [L + 260, 'Rides', 'right'], [L + 340, 'Hours', 'right'], [L + 420, 'Miles', 'right'], [Rt, 'Rating', 'right']];
    cols.forEach(([x, t, a]) => p.text(x, top, t, { size: 8, bold: true, color: muted, align: a }));
    top += 14; p.line(L, top, Rt, top);
    const rows = r.drivers.slice(0, 12);
    for (const d of rows) {
      top += 6;
      p.text(L, top, p.fit(d.name, 230, 10), { size: 10, color: ink });
      p.text(L + 260, top, String(d.rides), { size: 10, color: ink, align: 'right' });
      p.text(L + 340, top, String(d.hours), { size: 10, color: ink, align: 'right' });
      p.text(L + 420, top, d.miles.toLocaleString('en-US'), { size: 10, color: ink, align: 'right' });
      p.text(Rt, top, d.rating != null ? String(d.rating) : '-', { size: 10, color: ink, align: 'right' });
      top += 14; p.line(L, top, Rt, top);
    }
    if (!rows.length) { top += 6; p.text(L, top, 'Nobody drove this month.', { size: 10, color: muted }); top += 14; }
    if (r.drivers.length > rows.length) { top += 6; p.text(L, top, `and ${r.drivers.length - rows.length} more`, { size: 9, color: muted }); }
    if (r.kind_words && r.kind_words.length && top < 700) {
      top += 18; p.text(L, top, 'Kind words from customers', { size: 12, bold: true, color: ink }); top += 20;
      for (const k of r.kind_words) {
        if (top > 735) break;
        p.text(L, top, p.fit(`"${k.comment}"`, full, 10), { size: 10, color: ink }); top += 13;
        p.text(L + 10, top, p.fit(`- ${k.customer}${k.driver ? `, about ${k.driver}` : ''}`, full - 10, 8), { size: 8, color: muted }); top += 15;
      }
    }
    p.text(306, 760, `${r.dealer} · shuttle report for ${r.name} · Turas Lubtha`, { size: 8, color: muted, align: 'center' });
    return p.toBuffer({ title: `${r.dealer} shuttle, ${r.name}` });
  }
  app.locals.monthPdf = (ym) => monthPdf(monthReport(ym));
  const monthlyOn = () => getSettings().monthly_email !== '0';
  app.get('/api/reports/month', requireRole('admin'), (req, res) => {
    const ym = isMonth(req.query.month) || lastMonth();
    res.json({ ...monthReport(ym), email: monthlyOn(), email_ready: !!mailer.configured, sends_to: summaryTo() });
  });
  app.get('/api/reports/month.pdf', requireRole('admin'), (req, res) => {
    const ym = isMonth(req.query.month) || lastMonth();
    const r = monthReport(ym);
    res.set('Content-Type', 'application/pdf');
    res.set('Content-Disposition', `${req.query.view ? 'inline' : 'attachment'}; filename="shuttle-${ym}.pdf"`);
    res.send(monthPdf(r));
  });
  app.put('/api/reports/month/settings', requireRole('admin'), (req, res) => {
    const b = req.body || {};
    if (b.email !== undefined) setSetting('monthly_email', b.email ? '1' : '0');
    res.json({ email: monthlyOn() });
  });
  // On the 1st, from 7 AM: email last month's page (once) to whoever gets the daily email.
  function monthlyTick(at = new Date()) {
    if (!featureOn('monthly') || !monthlyOn() || !mailer.configured) return null;
    if (localDate(at.toISOString()).slice(8, 10) !== '01' || localHM(at) < '07:00') return null;
    const ym = lastMonth(at);
    if (getSettings().monthly_sent === ym) return null;
    setSetting('monthly_sent', ym);
    const r = monthReport(ym); const pdf = monthPdf(r); const to = summaryTo();
    const text = `${r.dealer} shuttle, ${r.name}\n\n${r.completed} rides done, ${r.people} people carried${r.on_time_pct != null ? `, ${r.on_time_pct}% on time` : ''}${r.rating && r.rating.avg != null ? `, ${r.rating.avg}/5 from customers` : ''}${r.cost ? `, ${`$${Number(r.cost.per_ride || 0).toFixed(2)}`} a ride` : ''}.\n\nThe one-page report is attached.`;
    for (const addr of to) mailer.send({ to: addr, subject: `${r.dealer} shuttle: ${r.name} on one page`, text, attachments: [{ filename: `shuttle-${ym}.pdf`, contentType: 'application/pdf', content: pdf }] })
      .catch((e) => console.error(new Date().toLocaleString(), `[monthly] Emailing ${addr} failed: ${e.message}`));
    return { month: ym, to };
  }
  app.locals.monthlyTick = monthlyTick;

  if (jobsHere) {
    setInterval(() => {
      if (resting()) return;
      try { summaryTick(); } catch (e) { console.error('Daily summary failed:', e.message); }
      try { monthlyTick(); } catch (e) { console.error('Monthly report failed:', e.message); }
      try { checkCare(); } catch (e) { console.error('Vehicle care check failed:', e.message); }
    }, 600000).unref();
  }
  return { care, milesNow, rateState: ctx.rateState };
}

module.exports = { mountManager, DEFAULT_CHECKLIST };
