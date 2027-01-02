// the lobby kiosk: booking, pick-up-later times, the ride board, check-in, tablet health
// Part of the shuttle server: mounted from src/app.js with the helpers it uses.
const QRCode = require('qrcode');
const crypto = require('node:crypto');
const express = require('express');
const { parseCookies, randomToken } = require('../../auth');

function mountKiosk(app, kit) {
  const {
    IS_DRIVER, bad, baseUrl, brandName, canAct, cleanRide, clientIp, closedDays, closedMessage, closedOn,
    contactPhone, dataImage, estimateWait, featureOn, fmtWhen, geocode, getSettings, insertRide, isJpeg,
    jobsHere, kioskLimit, limits, live, lookupAddress, milesFromDealer, notifyCustomer, now, opts, page,
    pausedMessage, placeWord, plan, push, pushNewRide, q, qrText, quietly, requireRole, resting,
    ridesChanged, serviceRadius, setSetting, shuttlePaused, str, tz
  } = kit;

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
      quietly(push.notifyUsers(to, { title: `${first} is ready in the lobby`, body: `Checked in at the ${k.name} kiosk${ride.address ? ` · going to ${ride.address.split(',')[0]}` : ''}`, tag: `checkin-${ride.id}`, url: ride.driver_id ? '/driver' : '/advisor', kind: 'customer' }));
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

  return { atLocal, kioskConfig, pickSlots };
}

module.exports = { mountKiosk };
