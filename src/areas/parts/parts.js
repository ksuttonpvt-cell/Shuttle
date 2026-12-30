// Parts runs: the parts counter's deliveries to shops.
//
//  - The counter writes a ticket (shop, invoice number or just boxes, cores to bring back),
//    pulls and packs it, then puts it on a timed run ("10:30 North run"), sends it as a hot shot,
//    or leaves it for the shop to pick up (will-call).
//  - A run has a driver for the day. When it leaves, its tickets are "out" with that driver,
//    who delivers stop by stop: tick the parts, take a photo, who took them (and a signature).
//  - "Ask a shuttle driver" (the Shuttle + Parts bundle): the counter offers a small part to
//    shuttle drivers whose route passes near the shop (or who are free), closest first. Never to
//    someone with a customer on board.
//  - Each shop has its own link (/p/...) to follow its parts and see 30 days of deliveries.
//  - Shops can be told by text and/or email when their parts leave (with an arrival time) and
//    when they're delivered. The counter follows a run live on a map, stop by stop.
//  - Reports: deliveries by day, shop, driver and run; cores still owed; CSV downloads.
//
// Mounted by app.js with what it needs (ctx). Everything here is refused while the business
// doesn't have parts runs (FEATURE_PATHS in app.js).
const { distanceKm } = require('../../priority');

const KM_TO_MI = 0.621371;
const HELP_SECONDS = 180; // an unanswered "Ask a shuttle driver" goes back to the counter
const NEAR_MI = 2.5; // "passing nearby": the shop is this close to the driver or their next stop
const STATUSES = ['requested', 'pulling', 'packed', 'loaded', 'out', 'delivered', 'picked_up', 'cancelled'];
const OPEN = ['requested', 'pulling', 'packed', 'loaded', 'out'];
const DEFAULTS = { entry: 'type', shop_requests: false, help: 'nearby', signature: 'off', photo: true };
// Arrival times: straight-line miles × a road factor, at town speed, plus a few minutes at each stop.
const ROAD = 1.35; const MPH = 28; const DWELL_MIN = 5;
const EMAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/;
const { realDay } = require('../../days');

function mountParts(app, ctx) {
  const { q, express, requireRole, canAct, featureOn, plan, getSettings, setSetting, bad, str, num, now, tz, placeWord, brandName,
    baseUrl, live, push, quietly, geocode, IS_DRIVER, atomic, randomToken, sms = null, mailer = null, toE164 = (p) => p } = ctx;

  // ---------- settings (each business picks how it works) ----------
  function settings() {
    let c = {}; try { c = JSON.parse(getSettings().parts_config || '{}') || {}; } catch { c = {}; }
    return {
      entry: ['type', 'scan', 'boxes'].includes(c.entry) ? c.entry : DEFAULTS.entry,
      shop_requests: c.shop_requests === true,
      help: ['off', 'nearby', 'free'].includes(c.help) ? c.help : DEFAULTS.help,
      signature: ['off', 'ask', 'require'].includes(c.signature) ? c.signature : DEFAULTS.signature,
      photo: c.photo !== false,
    };
  }
  // Ask a shuttle driver comes with the Shuttle + Parts bundle (the PC's own shuttle has everything).
  const bundle = () => { const p = plan(); return !p || p.parts === 'bundle'; };
  const helpMode = () => (bundle() ? settings().help : 'off');

  const today = () => new Date().toLocaleDateString('en-CA', { timeZone: tz() });
  const weekday = () => new Date(new Date().toLocaleString('en-US', { timeZone: tz() })).getDay();
  const nowHM = () => new Date().toLocaleTimeString('en-GB', { timeZone: tz(), hour: '2-digit', minute: '2-digit', hour12: false });
  const changed = () => live.send('parts');
  const isCounter = (u) => canAct(u, 'parts');
  const counter = (req, res, next) => (req.user && isCounter(req.user) ? next() : bad(res, req.user ? 'Only the parts counter and managers can do that.' : 'Please sign in.', req.user ? 403 : 401));
  const managerOnly = requireRole('admin');

  // ---------- shops ----------
  const shopOut = (s) => ({ id: s.id, name: s.name, address: s.address, lat: s.lat, lng: s.lng, phone: s.phone, contact: s.contact, hours: s.hours, notes: s.notes,
    run_id: s.run_id, signature: s.signature || '', active: !!s.active, email: s.email || '', notify: s.notify || '' });
  async function cleanShop(b, old = {}) {
    const s = { ...old };
    for (const k of ['name', 'address', 'phone', 'contact', 'hours', 'notes']) if (b[k] !== undefined) s[k] = str(b[k], k === 'notes' ? 300 : 120);
    if (!s.name) return { error: 'Give the shop a name.' };
    if (b.run_id !== undefined) s.run_id = num(b.run_id) && q('SELECT 1 FROM parts_runs WHERE id = ?').get(num(b.run_id)) ? num(b.run_id) : null;
    if (b.signature !== undefined) s.signature = ['', 'off', 'ask', 'require'].includes(b.signature) ? b.signature : '';
    if (b.email !== undefined) { s.email = str(b.email, 120).toLowerCase(); if (s.email && !EMAIL.test(s.email)) return { error: 'That email address doesn’t look right.' }; }
    if (b.notify !== undefined) s.notify = ['', 'text', 'email', 'both'].includes(b.notify) ? b.notify : '';
    if (['text', 'both'].includes(s.notify) && !toE164(s.phone || '')) return { error: 'Add the shop’s mobile number to send them texts.' };
    if (['email', 'both'].includes(s.notify) && !s.email) return { error: 'Add the shop’s email to send them emails.' };
    if (b.active !== undefined) s.active = b.active ? 1 : 0;
    // Where it is: looked up once here, so drivers and the map never wait on it.
    const okLat = (v) => v != null && v !== '' && Number.isFinite(Number(v)) && Math.abs(Number(v)) <= 90;
    const okLng = (v) => v != null && v !== '' && Number.isFinite(Number(v)) && Math.abs(Number(v)) <= 180;
    if (okLat(b.lat) && okLng(b.lng)) { s.lat = Number(b.lat); s.lng = Number(b.lng); }
    else if (s.address && s.address !== old.address) {
      s.lat = null; s.lng = null;
      try { const f = await geocode(s.address); if (f && f[0]) { s.lat = f[0].lat; s.lng = f[0].lng; } } catch { /* shown without a map pin */ }
    }
    return { s };
  }
  app.get('/api/parts/shops', counter, (req, res) => res.json({ shops: q('SELECT * FROM parts_shops ORDER BY active DESC, name').all().map(shopOut) }));
  app.post('/api/parts/shops', counter, async (req, res) => {
    const { s, error } = await cleanShop(req.body || {}); if (error) return bad(res, error);
    const r = q(`INSERT INTO parts_shops (name, address, lat, lng, phone, contact, hours, notes, run_id, signature, email, notify, token, active, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`).run(s.name, s.address || null, s.lat ?? null, s.lng ?? null, s.phone || null, s.contact || null,
      s.hours || null, s.notes || null, s.run_id || null, s.signature || '', s.email || null, s.notify || '', randomToken(16), now());
    changed();
    res.status(201).json({ shop: shopOut(q('SELECT * FROM parts_shops WHERE id = ?').get(Number(r.lastInsertRowid))) });
  });
  app.patch('/api/parts/shops/:id', counter, async (req, res) => {
    const old = q('SELECT * FROM parts_shops WHERE id = ?').get(Number(req.params.id)); if (!old) return bad(res, 'Shop not found.', 404);
    const { s, error } = await cleanShop(req.body || {}, old); if (error) return bad(res, error);
    q('UPDATE parts_shops SET name=?, address=?, lat=?, lng=?, phone=?, contact=?, hours=?, notes=?, run_id=?, signature=?, email=?, notify=?, active=? WHERE id=?')
      .run(s.name, s.address || null, s.lat ?? null, s.lng ?? null, s.phone || null, s.contact || null, s.hours || null, s.notes || null, s.run_id || null, s.signature || '',
        s.email || null, s.notify || '', s.active ? 1 : 0, old.id);
    changed();
    res.json({ shop: shopOut(q('SELECT * FROM parts_shops WHERE id = ?').get(old.id)) });
  });
  // The shop's link, for the counter to text or print.
  app.get('/api/parts/shops/:id/link', counter, (req, res) => {
    const s = q('SELECT token FROM parts_shops WHERE id = ?').get(Number(req.params.id)); if (!s) return bad(res, 'Shop not found.', 404);
    res.json({ url: `${baseUrl(req)}/p/${s.token}` });
  });

  // ---------- telling shops (text and/or email) ----------
  const canText = () => !!(sms && sms.configured) && featureOn('texting');
  const canEmail = () => !!(mailer && mailer.configured);
  const clockAt = (iso) => new Date(iso).toLocaleTimeString('en-US', { timeZone: tz(), hour: 'numeric', minute: '2-digit' });
  const invoices = (ts) => { const n = ts.map((t) => t.invoice).filter(Boolean); return n.length ? ` (invoice${n.length === 1 ? '' : 's'} ${n.slice(0, 6).join(', ')}${n.length > 6 ? '…' : ''})` : ''; };
  const many = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  // Sends to the shop the way it asked; quietly, so a phone or email hiccup never blocks the counter.
  function tellShop(shop, subject, text) {
    const how = shop.notify || ''; const sent = [];
    if ((how === 'text' || how === 'both') && canText()) {
      const to = toE164(shop.phone || '');
      if (to) { quietly(sms.send(to, text)); sent.push('text'); }
    }
    if ((how === 'email' || how === 'both') && canEmail() && EMAIL.test(shop.email || '')) {
      quietly(mailer.send({ to: shop.email, subject, text })); sent.push('email');
    }
    if (sent.length) console.log(new Date().toLocaleString(), `[parts] Told ${shop.name} by ${sent.join(' and ')}: ${subject}`);
    return sent;
  }
  // A driver's stops in order, each with an arrival time.
  function withEtas(driverId) {
    const stops = myStops({ id: driverId });
    const me = q('SELECT id, name, last_lat, last_lng, last_heading, last_loc_at FROM users WHERE id = ?').get(driverId) || {};
    const s = getSettings();
    let at = me.last_lat != null ? { lat: me.last_lat, lng: me.last_lng } : { lat: Number(s.dealer_lat), lng: Number(s.dealer_lng) };
    let t = Date.now();
    for (const st of stops) {
      if (st.shop.lat != null && Number.isFinite(at.lat)) { t += distanceKm(at, st.shop) * KM_TO_MI * ROAD / MPH * 3600000; at = st.shop; }
      st.eta = new Date(t).toISOString();
      t += DWELL_MIN * 60000;
    }
    return { stops, me };
  }
  // Parts just left with a driver: tell each shop, with when to expect them.
  function tellOnTheWay(ticketIds, driverId, base, how) {
    if (!ticketIds.length || !driverId) return;
    const { stops } = withEtas(driverId);
    const byShop = new Map();
    for (const id of ticketIds) { const t = q('SELECT * FROM parts_tickets WHERE id = ?').get(id); if (t) byShop.set(t.shop_id, [...(byShop.get(t.shop_id) || []), t]); }
    for (const [shopId, ts] of byShop) {
      const shop = q('SELECT * FROM parts_shops WHERE id = ?').get(shopId); if (!shop || !shop.notify) continue;
      const st = stops.find((x) => x.shop.id === shopId);
      const when = st ? `around ${clockAt(st.eta)}` : 'soon';
      tellShop(shop, `Your parts from ${brandName()} are on the way`,
        `${brandName()}: ${many(ts.length, 'ticket')}${invoices(ts)} ${ts.length === 1 ? 'is' : 'are'} on the way ${how}, arriving ${when}. Follow them: ${base}/p/${shop.token}`);
    }
  }

  // ---------- runs ----------
  const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
  function cleanRun(b, old = {}) {
    const r = { ...old };
    if (b.name !== undefined) r.name = str(b.name, 60);
    if (b.leave_at !== undefined) r.leave_at = String(b.leave_at || '');
    if (b.area !== undefined) r.area = str(b.area, 120);
    if (b.cutoff_min !== undefined) { const n = Math.round(Number(b.cutoff_min)); r.cutoff_min = Number.isFinite(n) && n >= 0 && n <= 240 ? n : 30; }
    if (b.days !== undefined) r.days = (Array.isArray(b.days) ? b.days : String(b.days).split(',')).map(Number).filter((d) => d >= 0 && d <= 6).sort().join(',');
    if (b.active !== undefined) r.active = b.active ? 1 : 0;
    if (!r.name) return { error: 'Give the run a name, like North run.' };
    if (!HM.test(r.leave_at || '')) return { error: 'When does it leave? Like 10:30.' };
    if (!r.days) return { error: 'Pick at least one day.' };
    return { r };
  }
  app.post('/api/parts/runs', managerOnly, (req, res) => {
    const { r, error } = cleanRun({ cutoff_min: 30, days: '1,2,3,4,5', ...req.body }); if (error) return bad(res, error);
    const id = Number(q('INSERT INTO parts_runs (name, leave_at, area, cutoff_min, days, active) VALUES (?, ?, ?, ?, ?, 1)').run(r.name, r.leave_at, r.area || null, r.cutoff_min, r.days).lastInsertRowid);
    changed(); res.status(201).json({ run: q('SELECT * FROM parts_runs WHERE id = ?').get(id) });
  });
  app.patch('/api/parts/runs/:id', managerOnly, (req, res) => {
    const old = q('SELECT * FROM parts_runs WHERE id = ?').get(Number(req.params.id)); if (!old) return bad(res, 'Run not found.', 404);
    const { r, error } = cleanRun(req.body || {}, old); if (error) return bad(res, error);
    q('UPDATE parts_runs SET name=?, leave_at=?, area=?, cutoff_min=?, days=?, active=? WHERE id=?').run(r.name, r.leave_at, r.area || null, r.cutoff_min, r.days, r.active ? 1 : 0, old.id);
    changed(); res.json({ run: q('SELECT * FROM parts_runs WHERE id = ?').get(old.id) });
  });
  const runDay = (runId, day = today()) => q('SELECT * FROM parts_run_days WHERE run_id = ? AND day = ?').get(runId, day) || null;
  const ensureRunDay = (runId, day = today()) => { q('INSERT OR IGNORE INTO parts_run_days (run_id, day) VALUES (?, ?)').run(runId, day); return runDay(runId, day); };
  // Who drives this run today.
  app.post('/api/parts/runs/:id/driver', counter, (req, res) => {
    const run = q('SELECT * FROM parts_runs WHERE id = ?').get(Number(req.params.id)); if (!run) return bad(res, 'Run not found.', 404);
    const driverId = num(req.body.driver_id);
    if (driverId && !q(`SELECT 1 FROM users u WHERE u.id = ? AND u.active = 1 AND (${IS_DRIVER('u')} OR u.role = 'admin')`).get(driverId)) return bad(res, 'Pick one of your drivers.');
    ensureRunDay(run.id);
    q('UPDATE parts_run_days SET driver_id = ? WHERE run_id = ? AND day = ?').run(driverId || null, run.id, today());
    // Tickets already out on this run go with the new driver.
    q("UPDATE parts_tickets SET driver_id = ?, updated_at = ? WHERE run_id = ? AND run_day = ? AND status = 'out'").run(driverId || null, now(), run.id, today());
    if (driverId) quietly(push.notifyUsers([driverId], { title: `You're on the ${run.leave_at} ${run.name}`, body: 'Parts deliveries. Open Parts run in the app when it leaves.', tag: `parts-run-${run.id}`, url: '/driver/parts' }));
    changed(); res.json({ ok: true });
  });
  // The run leaves: everything loaded on it is out with its driver.
  function startRun(run, byDriver, base) {
    const d = ensureRunDay(run.id);
    const driverId = byDriver || d.driver_id;
    if (!driverId) return 'Pick who drives this run first.';
    q('UPDATE parts_run_days SET driver_id = ?, started_at = COALESCE(started_at, ?), finished_at = NULL WHERE run_id = ? AND day = ?').run(driverId, now(), run.id, today());
    const leaving = q("SELECT id FROM parts_tickets WHERE run_id = ? AND run_day = ? AND status = 'loaded'").all(run.id, today()).map((r) => r.id);
    q("UPDATE parts_tickets SET status = 'out', driver_id = ?, out_at = ?, updated_at = ? WHERE run_id = ? AND run_day = ? AND status = 'loaded'").run(driverId, now(), now(), run.id, today());
    tellOnTheWay(leaving, driverId, base, `on the ${hm12(run.leave_at)} ${run.name}`);
    changed();
    return null;
  }
  const hm12 = (s) => { const [h, m] = s.split(':').map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')}${h < 12 ? ' AM' : ' PM'}`; };
  app.post('/api/parts/runs/:id/start', counter, (req, res) => {
    const run = q('SELECT * FROM parts_runs WHERE id = ?').get(Number(req.params.id)); if (!run) return bad(res, 'Run not found.', 404);
    const err = startRun(run, null, baseUrl(req)); if (err) return bad(res, err);
    res.json({ ok: true });
  });

  // ---------- tickets ----------
  const ticketRow = (t) => ({
    id: t.id, shop_id: t.shop_id, shop_name: t.shop_name, invoice: t.invoice, boxes: t.boxes, note: t.note, hot: !!t.hot, will_call: !!t.will_call, cores: t.cores,
    small: !!t.small, status: t.status, run_id: t.run_id, run_day: t.run_day, driver_id: t.driver_id, driver_name: t.driver_name || null, help: t.help, help_at: t.help_at,
    from_shop: !!t.from_shop, delivered_at: t.delivered_at, received_by: t.received_by, has_signature: !!t.signature, photo_id: t.photo_id, cores_back: t.cores_back,
    fail_reason: t.fail_reason, created_at: t.created_at, updated_at: t.updated_at,
  });
  const TICKET_SQL = 'SELECT t.*, s.name AS shop_name, u.name AS driver_name FROM parts_tickets t JOIN parts_shops s ON s.id = t.shop_id LEFT JOIN users u ON u.id = t.driver_id';
  const ticket = (id) => q(`${TICKET_SQL} WHERE t.id = ?`).get(id);
  // Which run a ticket for this shop would catch: the shop's usual run if it hasn't hit its cut-off,
  // else the next run today that hasn't.
  function nextRunFor(shop) {
    const day = String(weekday()); const hm = nowHM();
    const runs = q('SELECT * FROM parts_runs WHERE active = 1 ORDER BY leave_at').all().filter((r) => r.days.split(',').includes(day));
    const open = runs.filter((r) => { const [h, m] = r.leave_at.split(':').map(Number); const cut = h * 60 + m - r.cutoff_min; const [nh, nm] = hm.split(':').map(Number); return nh * 60 + nm <= cut && !(runDay(r.id) || {}).started_at; });
    return open.find((r) => r.id === shop.run_id) || open[0] || null;
  }
  app.post('/api/parts/tickets', counter, (req, res) => {
    const b = req.body || {};
    const shop = q('SELECT * FROM parts_shops WHERE id = ? AND active = 1').get(num(b.shop_id)); if (!shop) return bad(res, 'Pick the shop.');
    const boxes = Math.max(1, Math.min(99, Math.round(Number(b.boxes) || 1)));
    const invoice = str(b.invoice, 40);
    if (settings().entry !== 'boxes' && !invoice && !b.no_invoice) return bad(res, 'Type or scan the invoice number.');
    const status = b.status === 'packed' ? 'packed' : 'pulling';
    const t = now();
    const id = Number(q(`INSERT INTO parts_tickets (shop_id, invoice, boxes, note, hot, will_call, cores, small, status, created_by, created_at, updated_at)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(shop.id, invoice, boxes, str(b.note, 200), b.hot ? 1 : 0, b.will_call ? 1 : 0,
      Math.max(0, Math.min(99, Math.round(Number(b.cores) || 0))), b.small ? 1 : 0, status, req.user.id, t, t).lastInsertRowid);
    changed();
    res.status(201).json({ ticket: ticketRow(ticket(id)), suggested_run: b.hot || b.will_call ? null : nextRunFor(shop) });
  });
  app.patch('/api/parts/tickets/:id', counter, (req, res) => {
    const t = q('SELECT * FROM parts_tickets WHERE id = ?').get(Number(req.params.id)); if (!t) return bad(res, 'Ticket not found.', 404);
    const b = req.body || {};
    // Everything is checked before anything is saved: one bad field changes nothing.
    if (b.status !== undefined && !STATUSES.includes(b.status)) return bad(res, 'Bad status.');
    if (b.status !== undefined && ['out', 'loaded', 'delivered'].includes(b.status)) return bad(res, 'Put it on a run or give it to a driver instead.');
    if (b.run_id && !q('SELECT 1 FROM parts_runs WHERE id = ?').get(num(b.run_id))) return bad(res, 'Run not found.');
    if (b.driver_id !== undefined && num(b.driver_id) && !q(`SELECT 1 FROM users u WHERE u.id = ? AND u.active = 1 AND (${IS_DRIVER('u')} OR u.role = 'admin')`).get(num(b.driver_id))) return bad(res, 'Pick one of your drivers.');
    // A finished ticket stays finished (its details, like the note, can still be fixed).
    const DONE = { delivered: 'delivered', picked_up: 'picked up', cancelled: 'cancelled' };
    const moves = b.run_id !== undefined || b.driver_id !== undefined || (b.status !== undefined && b.status !== t.status);
    if (DONE[t.status] && moves) return bad(res, `This ticket is already ${DONE[t.status]}.`, 409);
    const set = (col, v) => q(`UPDATE parts_tickets SET ${col} = ?, updated_at = ? WHERE id = ?`).run(v, now(), t.id);
    if (b.invoice !== undefined) set('invoice', str(b.invoice, 40));
    if (b.boxes !== undefined) set('boxes', Math.max(1, Math.min(99, Math.round(Number(b.boxes) || 1))));
    if (b.note !== undefined) set('note', str(b.note, 200));
    if (b.cores !== undefined) set('cores', Math.max(0, Math.min(99, Math.round(Number(b.cores) || 0))));
    for (const k of ['hot', 'will_call', 'small']) if (b[k] !== undefined) set(k, b[k] ? 1 : 0);
    if (b.run_id !== undefined) {
      // Put it on a run (loaded), or take it off (back to packed).
      const run = b.run_id ? q('SELECT * FROM parts_runs WHERE id = ?').get(num(b.run_id)) : null;
      if (b.run_id && !run) return bad(res, 'Run not found.');
      if (run) {
        const d = runDay(run.id);
        const out = d && d.started_at && !d.finished_at; // already gone: goes out with it (the driver gets a new stop)
        q('UPDATE parts_tickets SET run_id = ?, run_day = ?, status = ?, driver_id = ?, out_at = ?, hot = 0, will_call = 0, help = NULL, updated_at = ? WHERE id = ?')
          .run(run.id, today(), out ? 'out' : 'loaded', out ? d.driver_id : null, out ? now() : null, now(), t.id);
        if (out) tellOnTheWay([t.id], d.driver_id, baseUrl(req), `on the ${run.name}`);
      } else q("UPDATE parts_tickets SET run_id = NULL, run_day = NULL, status = 'packed', driver_id = NULL, updated_at = ? WHERE id = ?").run(now(), t.id);
    }
    if (b.driver_id !== undefined) {
      // A hot shot (or anything) handed straight to a driver: it's out with them now.
      const d = num(b.driver_id);
      if (d && !q(`SELECT 1 FROM users u WHERE u.id = ? AND u.active = 1 AND (${IS_DRIVER('u')} OR u.role = 'admin')`).get(d)) return bad(res, 'Pick one of your drivers.');
      if (d) {
        q("UPDATE parts_tickets SET driver_id = ?, status = 'out', out_at = ?, run_id = NULL, run_day = NULL, help = NULL, updated_at = ? WHERE id = ?").run(d, now(), now(), t.id);
        tellOnTheWay([t.id], d, baseUrl(req), t.hot || b.hot ? 'as a hot shot' : 'with a driver');
        quietly(push.notifyUsers([d], { title: 'Parts to deliver', body: `${q('SELECT name FROM parts_shops WHERE id = ?').get(t.shop_id).name}${t.hot || b.hot ? ' · hot shot' : ''}`, tag: `parts-${t.id}`, url: '/driver/parts' }));
      } else q("UPDATE parts_tickets SET driver_id = NULL, status = 'packed', help = NULL, updated_at = ? WHERE id = ?").run(now(), t.id);
    }
    if (b.status !== undefined && b.status !== t.status) { // the same again (a double tap) changes nothing
      if (!STATUSES.includes(b.status)) return bad(res, 'Bad status.');
      if (['out', 'loaded', 'delivered'].includes(b.status)) return bad(res, 'Put it on a run or give it to a driver instead.');
      if (b.status === 'picked_up') q("UPDATE parts_tickets SET status = 'picked_up', delivered_at = ?, received_by = ?, updated_at = ? WHERE id = ?").run(now(), str(b.received_by, 80), now(), t.id);
      else q('UPDATE parts_tickets SET status = ?, help = CASE WHEN ? IN (\'cancelled\') THEN NULL ELSE help END, updated_at = ? WHERE id = ?').run(b.status, b.status, now(), t.id);
    }
    changed();
    res.json({ ticket: ticketRow(ticket(t.id)) });
  });

  // ---------- Ask a shuttle driver ----------
  // Shuttle drivers who could take this part now: on shift, nobody on board, and (nearby) the shop
  // close to them or to their next stop; (free) also anyone with no rides lined up. Closest first.
  function helpers(t) {
    const mode = helpMode(); if (mode === 'off') return [];
    const shop = q('SELECT * FROM parts_shops WHERE id = ?').get(t.shop_id); if (!shop || shop.lat == null) return [];
    const passed = String(t.help_passed || '');
    const drivers = q(`SELECT u.id, u.name, u.last_lat, u.last_lng, u.last_loc_at FROM users u WHERE ${IS_DRIVER('u')} AND u.active = 1 AND u.on_duty = 1 AND u.removed_at IS NULL`).all();
    const out = [];
    for (const d of drivers) {
      if (passed.includes(`,${d.id},`)) continue;
      const rides = q("SELECT status, lat, lng, scheduled_at FROM rides WHERE driver_id = ? AND status IN ('assigned','en_route','onboard') ORDER BY CASE status WHEN 'onboard' THEN 0 WHEN 'en_route' THEN 1 ELSE 2 END, scheduled_at").all(d.id);
      if (rides.some((r) => r.status === 'onboard')) continue; // customers first
      const at = d.last_lat != null ? { lat: d.last_lat, lng: d.last_lng } : null;
      const next = rides.find((r) => r.lat != null);
      const mi = (p) => (p ? distanceKm(p, { lat: shop.lat, lng: shop.lng }) * KM_TO_MI : Infinity);
      const near = Math.min(mi(at), mi(next ? { lat: next.lat, lng: next.lng } : null));
      const ok = near <= NEAR_MI || (mode === 'free' && !rides.length);
      if (!ok) continue;
      // Not if the next customer is due soon (they'd be late).
      if (next && next.scheduled_at && Date.parse(next.scheduled_at) - Date.now() < 20 * 60000 && near > 0.5) continue;
      out.push({ id: d.id, name: d.name, miles: Number.isFinite(near) ? Math.round(near * 10) / 10 : null, free: !rides.length });
    }
    return out.sort((a, b) => (a.miles ?? 99) - (b.miles ?? 99));
  }
  // Unanswered for too long: back to the counter.
  function expireHelp() {
    const cut = new Date(Date.now() - HELP_SECONDS * 1000).toISOString();
    const r = q("UPDATE parts_tickets SET help = 'expired', updated_at = ? WHERE help = 'asking' AND help_at < ?").run(now(), cut);
    if (r.changes) changed();
  }
  app.post('/api/parts/tickets/:id/ask', counter, (req, res) => {
    if (helpMode() === 'off') return bad(res, bundle() ? 'Ask a shuttle driver is switched off (Settings → Parts).' : 'Ask a shuttle driver comes with the Shuttle + Parts bundle.');
    const t = q('SELECT * FROM parts_tickets WHERE id = ?').get(Number(req.params.id)); if (!t) return bad(res, 'Ticket not found.', 404);
    if (!['pulling', 'packed', 'loaded'].includes(t.status)) return bad(res, 'Only a ticket still at the counter can go with a shuttle driver.');
    if (!t.small) return bad(res, 'Mark it “fits in a shuttle” first. Shuttle drivers only carry small parts.');
    q("UPDATE parts_tickets SET help = 'asking', help_at = ?, help_passed = '', status = CASE WHEN status = 'pulling' THEN 'packed' ELSE status END, updated_at = ? WHERE id = ?").run(now(), now(), t.id);
    const who = helpers({ ...t, help_passed: '' });
    const shop = q('SELECT name FROM parts_shops WHERE id = ?').get(t.shop_id);
    if (who.length) quietly(push.notifyUsers(who.map((w) => w.id), { title: 'Parts needs a hand', body: `Drop a part at ${shop.name}${who[0].miles != null ? ` · about ${who[0].miles} mi away` : ''}`, tag: `parts-help-${t.id}`, url: '/driver/parts' }));
    changed();
    res.json({ ok: true, drivers: who.length });
  });
  app.post('/api/parts/help/:id/:answer', (req, res, next) => (['take', 'pass'].includes(req.params.answer) ? next() : next('route')), requireRole('driver'), atomic((req, res) => {
    expireHelp();
    const t = q('SELECT * FROM parts_tickets WHERE id = ?').get(Number(req.params.id)); if (!t) return bad(res, 'Not found.', 404);
    if (t.help !== 'asking') return bad(res, t.help === 'taken' ? 'Someone else took it.' : 'That one went back to the parts counter.', 409);
    if (req.params.answer === 'pass') {
      q('UPDATE parts_tickets SET help_passed = ?, updated_at = ? WHERE id = ?').run(`${t.help_passed || ','}${req.user.id},`.replace(/^,?/, ','), now(), t.id);
      changed(); return res.json({ ok: true });
    }
    if (!helpers(t).some((h) => h.id === req.user.id)) return bad(res, 'This one isn’t on your way any more.', 409);
    q("UPDATE parts_tickets SET help = 'taken', driver_id = ?, status = 'out', out_at = ?, run_id = NULL, run_day = NULL, updated_at = ? WHERE id = ?").run(req.user.id, now(), now(), t.id);
    changed();
    res.json({ ok: true });
  }));

  // ---------- the counter's board ----------
  app.get('/api/parts/board', counter, (req, res) => {
    expireHelp();
    const day = today(); const wd = String(weekday());
    const since = new Date(Date.now() - 18 * 3600000).toISOString();
    const tickets = q(`${TICKET_SQL} WHERE t.status IN ('requested','pulling','packed','loaded','out') OR (t.status IN ('delivered','picked_up') AND t.updated_at >= ?) ORDER BY t.hot DESC, t.created_at`).all(since).map(ticketRow);
    const runs = q('SELECT * FROM parts_runs WHERE active = 1 ORDER BY leave_at').all().filter((r) => r.days.split(',').includes(wd)).map((r) => {
      const d = runDay(r.id, day) || {};
      const mine = tickets.filter((t) => t.run_id === r.id && t.run_day === day);
      return { id: r.id, name: r.name, leave_at: r.leave_at, area: r.area, cutoff_min: r.cutoff_min, driver_id: d.driver_id || null,
        driver_name: d.driver_id ? (q('SELECT name FROM users WHERE id = ?').get(d.driver_id) || {}).name || null : null,
        started_at: d.started_at || null, finished_at: d.finished_at || null, tickets: mine.length, stops: new Set(mine.map((t) => t.shop_id)).size,
        delivered: mine.filter((t) => t.status === 'delivered').length };
    });
    const drivers = q(`SELECT u.id, u.name, u.on_duty FROM users u WHERE u.active = 1 AND u.removed_at IS NULL AND (${IS_DRIVER('u')} OR u.role = 'driver' OR instr(',' || COALESCE(u.extra_roles, '') || ',', ',driver,') > 0) ORDER BY u.on_duty DESC, u.name`).all()
      .map((d) => ({ id: d.id, name: d.name, on_duty: !!d.on_duty }));
    const shops = q('SELECT * FROM parts_shops WHERE active = 1 ORDER BY name').all().map(shopOut);
    res.json({ settings: settings(), help: helpMode(), bundle: bundle(), day, tickets, runs, drivers, shops, can_text: canText(), can_email: canEmail(),
      all_runs: q('SELECT * FROM parts_runs ORDER BY active DESC, leave_at').all() });
  });
  app.get('/api/parts/settings', counter, (req, res) => res.json({ settings: settings(), bundle: bundle(), on: featureOn('parts') }));
  app.put('/api/parts/settings', managerOnly, (req, res) => {
    const b = req.body || {}; const c = { ...settings() };
    if (['type', 'scan', 'boxes'].includes(b.entry)) c.entry = b.entry;
    if (b.shop_requests !== undefined) c.shop_requests = !!b.shop_requests;
    if (['off', 'nearby', 'free'].includes(b.help)) c.help = b.help;
    if (['off', 'ask', 'require'].includes(b.signature)) c.signature = b.signature;
    if (b.photo !== undefined) c.photo = !!b.photo;
    setSetting('parts_config', JSON.stringify(c));
    changed();
    res.json({ settings: settings() });
  });
  // Proof-of-delivery pictures: the counter, managers, and the driver who took them.
  app.get('/api/parts/photos/:id', requireRole(), (req, res) => {
    const id = Number(req.params.id);
    const t = q('SELECT driver_id FROM parts_tickets WHERE photo_id = ?').get(id);
    if (!t || !(isCounter(req.user) || t.driver_id === req.user.id)) return bad(res, 'Not found.', 404);
    sendPhoto(res, id);
  });
  function sendPhoto(res, id) {
    const p = q('SELECT data FROM parts_photos WHERE id = ?').get(id); if (!p) return res.status(404).end();
    const m = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(p.data); if (!m) return res.status(404).end();
    res.set('Content-Type', m[1]).set('Cache-Control', 'private, max-age=86400').send(Buffer.from(m[2], 'base64'));
  }

  // ---------- drivers ----------
  // Stops: everything out with me, one stop per shop, in a sensible order (nearest next).
  function myStops(user) {
    const tickets = q(`${TICKET_SQL} WHERE t.driver_id = ? AND t.status = 'out' ORDER BY t.hot DESC, t.created_at`).all(user.id);
    const byShop = new Map();
    for (const t of tickets) {
      if (!byShop.has(t.shop_id)) {
        const s = q('SELECT * FROM parts_shops WHERE id = ?').get(t.shop_id);
        byShop.set(t.shop_id, { shop: { id: s.id, name: s.name, address: s.address, lat: s.lat, lng: s.lng, phone: s.phone, contact: s.contact, hours: s.hours, notes: s.notes },
          signature: s.signature || settings().signature, tickets: [], cores: 0, hot: false, help: false });
      }
      const st = byShop.get(t.shop_id);
      st.tickets.push({ id: t.id, invoice: t.invoice, boxes: t.boxes, note: t.note, cores: t.cores });
      st.cores += t.cores; st.hot = st.hot || !!t.hot; st.help = st.help || t.help === 'taken';
    }
    const left = [...byShop.values()];
    const me = q('SELECT last_lat, last_lng FROM users WHERE id = ?').get(user.id);
    const s = getSettings();
    let at = me && me.last_lat != null ? { lat: me.last_lat, lng: me.last_lng } : { lat: Number(s.dealer_lat), lng: Number(s.dealer_lng) };
    const ordered = [];
    while (left.length) {
      left.sort((a, b) => (b.hot - a.hot) || ((a.shop.lat == null) - (b.shop.lat == null)) || (a.shop.lat == null ? 0 : distanceKm(at, a.shop) - distanceKm(at, b.shop)));
      const n = left.shift(); ordered.push(n); if (n.shop.lat != null) at = n.shop;
    }
    return ordered;
  }
  app.get('/api/parts/driver', requireRole('driver'), (req, res) => {
    expireHelp();
    const day = today();
    const runs = q('SELECT r.*, d.started_at, d.finished_at FROM parts_run_days d JOIN parts_runs r ON r.id = d.run_id WHERE d.day = ? AND d.driver_id = ? ORDER BY r.leave_at').all(day, req.user.id)
      .map((r) => ({ id: r.id, name: r.name, leave_at: r.leave_at, started_at: r.started_at, finished_at: r.finished_at,
        loaded: q("SELECT COUNT(*) AS n FROM parts_tickets WHERE run_id = ? AND run_day = ? AND status = 'loaded'").get(r.id, day).n }));
    // "Parts needs a hand": open asks this driver could take.
    const asks = helpMode() === 'off' ? [] : q(`${TICKET_SQL} WHERE t.help = 'asking'`).all()
      .map((t) => ({ t, me: helpers(t).find((h) => h.id === req.user.id) })).filter((x) => x.me)
      .map(({ t, me }) => ({ id: t.id, shop_name: t.shop_name, address: (q('SELECT address FROM parts_shops WHERE id = ?').get(t.shop_id) || {}).address, boxes: t.boxes,
        invoice: t.invoice, note: t.note, miles: me.miles, ends_at: new Date(Date.parse(t.help_at) + HELP_SECONDS * 1000).toISOString() }));
    const st = settings();
    res.json({ on: true, runs, stops: withEtas(req.user.id).stops, asks, photo: st.photo, signature: st.signature, place: placeWord(), business: brandName(),
      fail_reasons: ['Closed', 'Nobody there to take it', 'Wrong address', 'They refused it', 'Ran out of time'] });
  });
  app.post('/api/parts/driver/runs/:id/start', requireRole('driver'), (req, res) => {
    const run = q('SELECT * FROM parts_runs WHERE id = ?').get(Number(req.params.id)); if (!run) return bad(res, 'Run not found.', 404);
    const d = runDay(run.id); if (!d || d.driver_id !== req.user.id) return bad(res, 'This run isn’t yours today.', 403);
    const err = startRun(run, req.user.id, baseUrl(req)); if (err) return bad(res, err);
    res.json({ ok: true });
  });
  app.post('/api/parts/driver/runs/:id/finish', requireRole('driver'), (req, res) => {
    const d = runDay(Number(req.params.id)); if (!d || d.driver_id !== req.user.id) return bad(res, 'This run isn’t yours today.', 403);
    q('UPDATE parts_run_days SET finished_at = ? WHERE run_id = ? AND day = ?').run(now(), d.run_id, d.day);
    changed(); res.json({ ok: true });
  });
  // Delivered at a stop: these tickets, a photo, who took them, maybe a signature, cores picked up.
  app.post('/api/parts/driver/deliver', requireRole('driver'), express.json({ limit: '3mb' }), (req, res) => {
    const b = req.body || {};
    const ids = (Array.isArray(b.ticket_ids) ? b.ticket_ids : []).map(Number).filter(Boolean);
    const tickets = ids.map((id) => q("SELECT * FROM parts_tickets WHERE id = ? AND driver_id = ? AND status = 'out'").get(id, req.user.id)).filter(Boolean);
    if (!tickets.length || tickets.length !== ids.length) {
      // A second tap (or a delivery saved offline and sent again): already done by this driver just now.
      const since = new Date(Date.now() - 10 * 60000).toISOString();
      const done = ids.length && ids.every((id) => q("SELECT 1 FROM parts_tickets WHERE id = ? AND driver_id = ? AND status = 'delivered' AND delivered_at >= ?").get(id, req.user.id, since));
      if (done) return res.json({ ok: true, already: true, cores_short: 0 });
      return bad(res, 'Those parts aren’t out with you.');
    }
    const shop = q('SELECT * FROM parts_shops WHERE id = ?').get(tickets[0].shop_id);
    if (tickets.some((t) => t.shop_id !== shop.id)) return bad(res, 'One stop at a time.');
    const st = settings();
    const sigMode = shop.signature || st.signature;
    const receivedBy = str(b.received_by, 80);
    if (!receivedBy) return bad(res, 'Who took the parts?');
    const photo = typeof b.photo === 'string' && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(b.photo) && b.photo.length < 2_800_000 ? b.photo : null;
    if (st.photo && !photo) return bad(res, 'Take a photo of the parts first.');
    const sig = typeof b.signature === 'string' && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(b.signature) && b.signature.length < 400_000 ? b.signature : null;
    if (sigMode === 'require' && !sig) return bad(res, 'This shop needs a signature.');
    const coresDue = tickets.reduce((n, t) => n + t.cores, 0);
    const coresBack = b.cores_back == null ? coresDue : Math.max(0, Math.min(99, Math.round(Number(b.cores_back) || 0)));
    const photoId = photo ? Number(q('INSERT INTO parts_photos (data, created_at) VALUES (?, ?)').run(photo, now()).lastInsertRowid) : null;
    const t = now();
    for (const tk of tickets) {
      q("UPDATE parts_tickets SET status = 'delivered', delivered_at = ?, received_by = ?, signature = ?, photo_id = ?, cores_back = ?, help = CASE WHEN help = 'taken' THEN 'taken' ELSE help END, updated_at = ? WHERE id = ?")
        .run(t, receivedBy, sig, photoId, tk === tickets[0] ? coresBack : 0, t, tk.id);
    }
    if (shop.notify) {
      tellShop(shop, `Delivered: your parts from ${brandName()}`,
        `${brandName()}: delivered ${clockAt(t)}, ${many(tickets.length, 'ticket')}${invoices(tickets)}, received by ${receivedBy}.${coresDue ? ` ${coresBack} of ${many(coresDue, 'core')} picked up.` : ''} Details${photoId ? ' and photo' : ''}: ${baseUrl(req)}/p/${shop.token}`);
    }
    changed();
    res.json({ ok: true, cores_short: Math.max(0, coresDue - coresBack) });
  });
  // Couldn't deliver (closed, nobody there): back to the counter for the next run.
  app.post('/api/parts/driver/fail', requireRole('driver'), (req, res) => {
    const b = req.body || {};
    const ids = (Array.isArray(b.ticket_ids) ? b.ticket_ids : []).map(Number).filter(Boolean);
    const reason = str(b.reason, 120); if (!reason) return bad(res, 'Pick what happened.');
    let n = 0;
    for (const id of ids) n += q("UPDATE parts_tickets SET status = 'packed', driver_id = NULL, run_id = NULL, run_day = NULL, help = NULL, fail_reason = ?, updated_at = ? WHERE id = ? AND driver_id = ? AND status = 'out'").run(reason, now(), id, req.user.id).changes;
    if (!n) return bad(res, 'Those parts aren’t out with you.');
    changed(); res.json({ ok: true });
  });
  // Is there anything parts-related for this driver? (The driver page and app show a banner.)
  app.get('/api/parts/driver/summary', requireRole('driver'), (req, res) => {
    expireHelp();
    const stops = new Set(q("SELECT shop_id FROM parts_tickets WHERE driver_id = ? AND status = 'out'").all(req.user.id).map((r) => r.shop_id)).size;
    const runs = q('SELECT COUNT(*) AS n FROM parts_run_days WHERE day = ? AND driver_id = ? AND finished_at IS NULL').get(today(), req.user.id).n;
    const asks = helpMode() === 'off' ? 0 : q("SELECT * FROM parts_tickets WHERE help = 'asking'").all().filter((t) => helpers(t).some((h) => h.id === req.user.id)).length;
    res.json({ stops, runs, asks });
  });

  // ---------- following a driver live (the counter's run map) ----------
  app.get('/api/parts/live/:driverId', counter, (req, res) => {
    const id = Number(req.params.driverId);
    const u = q('SELECT id FROM users WHERE id = ? AND active = 1').get(id); if (!u) return bad(res, 'Driver not found.', 404);
    const { stops, me } = withEtas(id);
    const s = getSettings();
    const done = q(`SELECT t.shop_id, s.name, s.lat, s.lng, MAX(t.delivered_at) AS at, COUNT(*) AS n FROM parts_tickets t JOIN parts_shops s ON s.id = t.shop_id
                    WHERE t.driver_id = ? AND t.status = 'delivered' AND t.delivered_at >= ? GROUP BY t.shop_id ORDER BY at`).all(id, new Date(Date.now() - 14 * 3600000).toISOString())
      .map((r) => ({ shop: { id: r.shop_id, name: r.name, lat: r.lat, lng: r.lng }, at: r.at, tickets: r.n }));
    res.json({
      driver: { id: me.id, name: me.name, lat: me.last_lat, lng: me.last_lng, heading: me.last_heading, at: me.last_loc_at || null },
      base: { name: brandName(), lat: Number(s.dealer_lat) || null, lng: Number(s.dealer_lng) || null },
      stops: stops.map((st) => ({ shop: st.shop, eta: st.eta, tickets: st.tickets.length, boxes: st.tickets.reduce((n, t) => n + t.boxes, 0), cores: st.cores, hot: st.hot })),
      done,
    });
  });

  // ---------- reports and cores ----------
  const dayOf = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: tz() });
  const mins = (a, b) => (a && b ? Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 60000)) : null);
  const avg = (xs) => { const v = xs.filter((x) => x != null); return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null; };
  function range(qs) {
    const t = today();
    let to = realDay(qs.to) || t;
    let from = realDay(qs.from) || new Date(Date.parse(`${to}T12:00:00Z`) - 29 * 86400000).toISOString().slice(0, 10);
    if (from > to) [from, to] = [to, from];
    if (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`) > 366 * 86400000) from = new Date(Date.parse(`${to}T12:00:00Z`) - 366 * 86400000).toISOString().slice(0, 10);
    return { from, to };
  }
  function ticketsIn(from, to) {
    const lo = new Date(Date.parse(`${from}T00:00:00Z`) - 2 * 86400000).toISOString();
    const hi = new Date(Date.parse(`${to}T00:00:00Z`) + 3 * 86400000).toISOString();
    return q(`${TICKET_SQL} WHERE t.created_at >= ? AND t.created_at < ?`).all(lo, hi).filter((t) => { const d = dayOf(t.created_at); return d >= from && d <= to; });
  }
  // Cores still owed by each shop (all time): due on delivered tickets, less brought back by the
  // driver, less any the counter marked as received ("Got cores").
  function coresOwed() {
    const due = q("SELECT shop_id, SUM(cores) AS due, SUM(COALESCE(cores_back, 0)) AS back, MAX(CASE WHEN cores > 0 THEN delivered_at END) AS last_due FROM parts_tickets WHERE status = 'delivered' GROUP BY shop_id").all();
    const got = q('SELECT shop_id, SUM(count) AS got, MAX(at) AS last_got FROM parts_cores GROUP BY shop_id').all();
    const g = new Map(got.map((r) => [r.shop_id, r]));
    return q('SELECT id, name, active FROM parts_shops ORDER BY name').all().map((s) => {
      const d = due.find((r) => r.shop_id === s.id) || {}; const gg = g.get(s.id) || {};
      const owed = Math.max(0, (d.due || 0) - (d.back || 0) - (gg.got || 0));
      return { id: s.id, name: s.name, due: d.due || 0, back: d.back || 0, got: gg.got || 0, owed, last_due: d.last_due || null, last_got: gg.last_got || null };
    }).filter((r) => r.due || r.got);
  }
  function report(from, to) {
    const ts = ticketsIn(from, to);
    const delivered = ts.filter((t) => t.status === 'delivered');
    const days = [];
    for (let d = from; d <= to; d = new Date(Date.parse(`${d}T12:00:00Z`) + 86400000).toISOString().slice(0, 10)) {
      const x = ts.filter((t) => dayOf(t.created_at) === d);
      days.push({ day: d, tickets: x.length, delivered: x.filter((t) => t.status === 'delivered').length, will_call: x.filter((t) => t.status === 'picked_up').length, hot: x.filter((t) => t.hot).length,
        boxes: x.reduce((n, t) => n + t.boxes, 0) });
    }
    const shopsMap = new Map();
    for (const t of ts) {
      const r = shopsMap.get(t.shop_id) || { id: t.shop_id, name: t.shop_name, tickets: 0, delivered: 0, will_call: 0, hot: 0, boxes: 0, cores_due: 0, cores_back: 0, failed: 0, door: [] };
      r.tickets++; r.boxes += t.boxes; if (t.hot) r.hot++; if (t.fail_reason) r.failed++;
      if (t.status === 'delivered') { r.delivered++; r.cores_due += t.cores; r.cores_back += t.cores_back || 0; r.door.push(mins(t.created_at, t.delivered_at)); }
      if (t.status === 'picked_up') r.will_call++;
      shopsMap.set(t.shop_id, r);
    }
    const shops = [...shopsMap.values()].map(({ door, ...r }) => ({ ...r, avg_min: avg(door) })).sort((a, b) => b.tickets - a.tickets);
    const drvMap = new Map();
    for (const t of delivered) {
      if (!t.driver_id) continue;
      const r = drvMap.get(t.driver_id) || { id: t.driver_id, name: t.driver_name || 'Former driver', stops: new Set(), tickets: 0, boxes: 0, cores_back: 0, helped: 0, road: [] };
      r.stops.add(`${t.shop_id}|${t.delivered_at}`); r.tickets++; r.boxes += t.boxes; r.cores_back += t.cores_back || 0; if (t.help === 'taken') r.helped++;
      r.road.push(mins(t.out_at, t.delivered_at));
      drvMap.set(t.driver_id, r);
    }
    const drivers = [...drvMap.values()].map(({ stops, road, ...r }) => ({ ...r, stops: stops.size, avg_road_min: avg(road) })).sort((a, b) => b.tickets - a.tickets);
    const runDays = q('SELECT d.*, r.name, r.leave_at FROM parts_run_days d JOIN parts_runs r ON r.id = d.run_id WHERE d.day >= ? AND d.day <= ? AND d.started_at IS NOT NULL').all(from, to);
    const runsMap = new Map();
    for (const d of runDays) {
      const r = runsMap.get(d.run_id) || { id: d.run_id, name: d.name, leave_at: d.leave_at, times: 0, tickets: 0, late_starts: 0, out: [] };
      r.times++;
      r.tickets += ts.filter((t) => t.run_id === d.run_id && t.run_day === d.day).length;
      const [h, m] = d.leave_at.split(':').map(Number);
      const leftHm = new Date(d.started_at).toLocaleTimeString('en-GB', { timeZone: tz(), hour: '2-digit', minute: '2-digit', hour12: false }).split(':').map(Number);
      if (leftHm[0] * 60 + leftHm[1] - (h * 60 + m) > 10) r.late_starts++;
      r.out.push(mins(d.started_at, d.finished_at));
      runsMap.set(d.run_id, r);
    }
    const runs = [...runsMap.values()].map(({ out, ...r }) => ({ ...r, avg_out_min: avg(out) })).sort((a, b) => a.leave_at.localeCompare(b.leave_at));
    const sameDay = delivered.filter((t) => dayOf(t.delivered_at) === dayOf(t.created_at)).length;
    const hot = delivered.filter((t) => t.hot);
    return {
      from, to,
      totals: { tickets: ts.length, delivered: delivered.length, will_call: ts.filter((t) => t.status === 'picked_up').length, open: ts.filter((t) => OPEN.includes(t.status)).length,
        cancelled: ts.filter((t) => t.status === 'cancelled').length, hot: ts.filter((t) => t.hot).length, failed: ts.filter((t) => t.fail_reason).length,
        boxes: ts.reduce((n, t) => n + t.boxes, 0), from_shops: ts.filter((t) => t.from_shop).length, by_shuttle: delivered.filter((t) => t.help === 'taken').length,
        avg_door_min: avg(delivered.map((t) => mins(t.created_at, t.delivered_at))), avg_road_min: avg(delivered.map((t) => mins(t.out_at, t.delivered_at))),
        hot_avg_min: avg(hot.map((t) => mins(t.created_at, t.delivered_at))), same_day_pct: delivered.length ? Math.round((sameDay / delivered.length) * 100) : null,
        cores_due: delivered.reduce((n, t) => n + t.cores, 0), cores_back: delivered.reduce((n, t) => n + (t.cores_back || 0), 0) },
      days, shops, drivers, runs, cores: coresOwed(),
    };
  }
  const CSV = {
    tickets: [['day', 'Day'], ['created', 'Written'], ['shop', 'Shop'], ['invoice', 'Invoice'], ['boxes', 'Boxes'], ['status', 'Status'], ['how', 'How'], ['run', 'Run'], ['driver', 'Driver'],
      ['out', 'Left'], ['delivered', 'Delivered'], ['door_min', 'Written to delivered (min)'], ['road_min', 'On the road (min)'], ['received_by', 'Received by'], ['cores', 'Cores due'],
      ['cores_back', 'Cores back'], ['failed', 'Couldn’t deliver'], ['note', 'Note']],
    shops: [['name', 'Shop'], ['tickets', 'Tickets'], ['delivered', 'Delivered'], ['will_call', 'Will-call'], ['hot', 'Hot shots'], ['boxes', 'Boxes'], ['avg_min', 'Avg written to delivered (min)'],
      ['cores_due', 'Cores due'], ['cores_back', 'Cores back'], ['failed', 'Couldn’t deliver']],
    drivers: [['name', 'Driver'], ['stops', 'Stops'], ['tickets', 'Tickets'], ['boxes', 'Boxes'], ['cores_back', 'Cores back'], ['helped', 'As a shuttle helper'], ['avg_road_min', 'Avg on the road (min)']],
    cores: [['name', 'Shop'], ['due', 'Cores due (all time)'], ['back', 'Brought back by drivers'], ['got', 'Received other ways'], ['owed', 'Still owed'], ['last_due', 'Last delivery with cores'], ['last_got', 'Last received']],
  };
  app.get('/api/parts/reports', counter, (req, res) => {
    const { from, to } = range(req.query);
    const kind = String(req.query.csv || '');
    if (!kind) return res.json(report(from, to));
    if (!CSV[kind]) return bad(res, 'Pick tickets, shops, drivers or cores.');
    const local = (iso) => (iso ? new Date(iso).toLocaleString('en-US', { timeZone: tz(), month: 'numeric', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
    let rows;
    if (kind === 'tickets') {
      const runName = new Map(q('SELECT id, name, leave_at FROM parts_runs').all().map((r) => [r.id, `${hm12(r.leave_at)} ${r.name}`]));
      rows = ticketsIn(from, to).map((t) => ({ day: dayOf(t.created_at), created: local(t.created_at), shop: t.shop_name, invoice: t.invoice || '', boxes: t.boxes, status: t.status,
        how: t.hot ? 'Hot shot' : t.will_call ? 'Will-call' : t.help === 'taken' ? 'Shuttle driver' : t.run_id ? 'Run' : '', run: t.run_id ? runName.get(t.run_id) || '' : '', driver: t.driver_name || '',
        out: local(t.out_at), delivered: local(t.delivered_at), door_min: t.status === 'delivered' ? mins(t.created_at, t.delivered_at) : '', road_min: t.status === 'delivered' ? mins(t.out_at, t.delivered_at) ?? '' : '',
        received_by: t.received_by || '', cores: t.cores, cores_back: t.cores_back ?? '', failed: t.fail_reason || '', note: t.note || '' }));
    } else if (kind === 'cores') rows = coresOwed().map((r) => ({ ...r, last_due: local(r.last_due), last_got: local(r.last_got) }));
    else rows = report(from, to)[kind];
    const cell = (v) => `"${String(v ?? '').replace(/"/g, '""').replace(/^([=+\-@])/, "'$1")}"`;
    const cols = CSV[kind];
    const csv = [cols.map(([, l]) => cell(l)).join(','), ...rows.map((r) => cols.map(([k]) => cell(r[k])).join(','))].join('\r\n');
    res.type('text/csv').set('Content-Disposition', `attachment; filename="parts-${kind}-${from}-to-${to}.csv"`).send(csv);
  });
  // Cores that came back some other way (the shop dropped them off, the counter found them).
  app.post('/api/parts/shops/:id/cores', counter, (req, res) => {
    const shop = q('SELECT * FROM parts_shops WHERE id = ?').get(Number(req.params.id)); if (!shop) return bad(res, 'Shop not found.', 404);
    const n = Math.round(Number((req.body || {}).count));
    if (!Number.isFinite(n) || n === 0 || Math.abs(n) > 99) return bad(res, 'How many cores? (1 to 99)');
    q('INSERT INTO parts_cores (shop_id, count, note, by_id, at) VALUES (?, ?, ?, ?, ?)').run(shop.id, n, str((req.body || {}).note, 120), req.user.id, now());
    changed();
    res.json({ ok: true, cores: coresOwed().find((r) => r.id === shop.id) || null });
  });

  // ---------- the shop's own link ----------
  const shopByToken = (token) => (/^[A-Za-z0-9_-]{10,64}$/.test(String(token)) ? q('SELECT * FROM parts_shops WHERE token = ? AND active = 1').get(String(token)) : null);
  app.get('/api/parts/shop/:token', (req, res) => {
    const shop = shopByToken(req.params.token); if (!shop) return bad(res, 'This link isn’t working any more. Ask the parts counter for a new one.', 404);
    const since = new Date(Date.now() - 30 * 86400000).toISOString();
    const rows = q(`${TICKET_SQL} WHERE t.shop_id = ? AND (t.status IN ('requested','pulling','packed','loaded','out') OR (t.status IN ('delivered','picked_up') AND t.updated_at >= ?)) ORDER BY t.created_at DESC`).all(shop.id, since);
    // How many stops before this shop, for parts that are out.
    const routes = new Map();
    const stopOf = (t) => {
      if (t.status !== 'out' || !t.driver_id) return null;
      if (!routes.has(t.driver_id)) routes.set(t.driver_id, withEtas(t.driver_id).stops);
      const stops = routes.get(t.driver_id);
      const i = stops.findIndex((x) => x.shop.id === shop.id);
      return i < 0 ? null : { i, eta: stops[i].eta };
    };
    const ahead = (t) => { const x = stopOf(t); return x ? x.i : null; };
    const s = getSettings();
    res.set('Cache-Control', 'no-store');
    res.json({
      business: { name: brandName(), phone: s.dealer_phone || null, brand: s.brand_color || '#6d28d9' },
      shop: { name: shop.name },
      can_request: settings().shop_requests,
      now: rows.filter((t) => OPEN.includes(t.status) && t.status !== 'cancelled').map((t) => ({ id: t.id, invoice: t.invoice, boxes: t.boxes, note: t.note, cores: t.cores, status: t.status,
        hot: !!t.hot, will_call: !!t.will_call, driver: t.status === 'out' && t.driver_name ? String(t.driver_name).split(' ')[0] : null, stops_before: ahead(t), eta: (stopOf(t) || {}).eta || null })),
      history: rows.filter((t) => ['delivered', 'picked_up'].includes(t.status)).map((t) => ({ id: t.id, invoice: t.invoice, boxes: t.boxes, status: t.status, at: t.delivered_at || t.updated_at,
        received_by: t.received_by, photo: t.photo_id ? `/api/parts/shop/${shop.token}/photo/${t.photo_id}` : null })),
    });
  });
  app.get('/api/parts/shop/:token/photo/:id', (req, res) => {
    const shop = shopByToken(req.params.token); if (!shop) return res.status(404).end();
    if (!q('SELECT 1 FROM parts_tickets WHERE shop_id = ? AND photo_id = ?').get(shop.id, Number(req.params.id))) return res.status(404).end();
    sendPhoto(res, Number(req.params.id));
  });
  // A shop asks for a delivery (when the business allows it). The counter accepts it.
  const asked = new Map();
  app.post('/api/parts/shop/:token/request', (req, res) => {
    const shop = shopByToken(req.params.token); if (!shop) return bad(res, 'This link isn’t working any more.', 404);
    if (!settings().shop_requests) return bad(res, 'Ask the parts counter by phone for now.', 403);
    const note = str((req.body || {}).note, 200); if (!note) return bad(res, 'What do you need? (part, invoice or PO number)');
    const k = `${shop.id}`; const recent = (asked.get(k) || []).filter((t) => Date.now() - t < 3600000);
    if (recent.length >= 10) return bad(res, 'That’s a lot of requests in an hour. Call the parts counter.', 429);
    asked.set(k, [...recent, Date.now()]);
    const t = now();
    const id = Number(q("INSERT INTO parts_tickets (shop_id, note, boxes, status, from_shop, created_at, updated_at) VALUES (?, ?, 1, 'requested', 1, ?, ?)").run(shop.id, note, t, t).lastInsertRowid);
    const counterIds = q(`SELECT id FROM users WHERE active = 1 AND removed_at IS NULL AND (role = 'admin' OR (role = 'advisor' AND team = 'parts') OR instr(',' || COALESCE(extra_roles, '') || ',', ',parts,') > 0)`).all().map((u) => u.id);
    if (counterIds.length) quietly(push.notifyUsers(counterIds, { title: `${shop.name} asked for a delivery`, body: note, tag: `parts-req-${id}`, url: '/parts' }));
    changed();
    res.status(201).json({ ok: true });
  });

  return { settings, helpers };
}

module.exports = { mountParts, HELP_SECONDS, NEAR_MI };
