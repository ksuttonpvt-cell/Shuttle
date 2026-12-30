// Trips beyond one-off rides (each a switch under Settings → Features, off until a manager turns it on):
//
//  - Repeating trips: a ride booked on its own on set days at a set time (an airline crew every
//    morning, a regular rider). Each is booked a day ahead, so drivers and the desk see it coming.
//  - Loop routes: fixed stops driven round and round. Riders open a live map from a QR sign at
//    the stop and see when the next van comes. Drivers (or the desk) put a van on a loop.
//  - Quick drive: front desk staff who also drive start a shift with one tap from their own page,
//    in the van they used last, and tap again when they're back at the desk.
//  - Accessible rides: the log of wheelchair-accessible requests and how each was filled, next
//    to every other ride's wait (proof of equal service).
//
// Mounted by app.js with what it needs (ctx).
const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LOOP_MPH = 18;      // average speed between stops, stops and lights included
const STOP_MIN = 1;       // time at each stop
const AT_STOP_M = 70;     // this close counts as at the stop

function setupTables(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS ride_repeats (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      label         TEXT,                 -- "United crew", shown on the list
      type          TEXT NOT NULL,
      customer_name TEXT NOT NULL,
      customer_phone TEXT,
      address       TEXT NOT NULL,
      lat           REAL,
      lng           REAL,
      time          TEXT NOT NULL,        -- HH:MM local
      days          TEXT NOT NULL,        -- 0-6 (Sunday = 0), comma-separated
      passengers    INTEGER NOT NULL DEFAULT 1,
      bags          INTEGER,
      flight        TEXT,
      notes         TEXT,
      lang          TEXT,
      accessible    INTEGER NOT NULL DEFAULT 0,
      from_day      TEXT,
      until_day     TEXT,
      active        INTEGER NOT NULL DEFAULT 1,
      created_by    INTEGER,
      created_at    TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ride_repeat_days (
      repeat_id     INTEGER NOT NULL REFERENCES ride_repeats(id) ON DELETE CASCADE,
      day           TEXT NOT NULL,
      ride_id       INTEGER,
      PRIMARY KEY (repeat_id, day)
    );
    CREATE TABLE IF NOT EXISTS loops (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      name          TEXT NOT NULL,
      stops         TEXT NOT NULL,        -- [{name, lat, lng}] in driving order
      color         TEXT,
      active        INTEGER NOT NULL DEFAULT 1,
      token         TEXT NOT NULL UNIQUE, -- the public map link
      created_at    TEXT NOT NULL
    );`);
  const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  if (!cols.includes('loop_id')) db.exec('ALTER TABLE users ADD COLUMN loop_id INTEGER');     // the loop this driver is on
  if (!cols.includes('loop_stop')) db.exec('ALTER TABLE users ADD COLUMN loop_stop INTEGER'); // the last stop they reached (index)
}

function mountTrips(app, ctx) {
  const { db, q, requireRole, featureOn, getSettings, bad, str, num, now, tz, localDate, atLocal, cleanRide, insertRide, pushNewRide, ridesChanged, scheduleOfferSweep,
    live, jobsHere, resting, atomic, IS_DRIVER, distanceKm, openShift, closeShifts, publicUser, baseUrl, randomToken, brandName, limits, clientIp, QRCode, pub, path } = ctx;
  setupTables(db);
  const today = () => localDate(now());
  const addDays = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
  const weekday = (day) => new Date(`${day}T12:00:00Z`).getUTCDay();
  const isDay = (v) => (DAY.test(String(v || '')) && !Number.isNaN(Date.parse(`${v}T12:00:00Z`)) ? String(v) : null);

  // =====================================================================================
  // Repeating trips
  // =====================================================================================
  const outRepeat = (r) => ({ ...r, days: String(r.days).split(',').filter(Boolean).map(Number), active: !!r.active, accessible: !!r.accessible,
    next: nextDayOf(r), made: q('SELECT COUNT(*) AS n FROM ride_repeat_days WHERE repeat_id = ?').get(r.id).n });
  function nextDayOf(r) {
    if (!r.active) return null;
    const days = String(r.days).split(',').map(Number); const t = today();
    for (let i = 0; i < 8; i++) {
      const d = addDays(t, i);
      if (!days.includes(weekday(d)) || (r.from_day && d < r.from_day) || (r.until_day && d > r.until_day)) continue;
      if (atLocal(d, r.time).getTime() < Date.now()) continue;
      return atLocal(d, r.time).toISOString();
    }
    return null;
  }
  function cleanRepeat(b, old = {}) {
    const pick = (k) => (b[k] !== undefined ? b[k] : old[k]);
    const type = pick('type') === 'dropoff' ? 'dropoff' : 'pickup';
    const name = str(pick('customer_name'), 120); if (!name) return { error: 'Add who it’s for (a name, or a crew like "United crew").' };
    const address = str(pick('address'), 300); if (!address) return { error: 'Add the address.' };
    const time = String(pick('time') || ''); if (!HM.test(time)) return { error: 'Pick the time.' };
    const days = [...new Set((Array.isArray(pick('days')) ? pick('days') : String(pick('days') || '').split(',')).map(Number).filter((x) => Number.isInteger(x) && x >= 0 && x <= 6))].sort();
    if (!days.length) return { error: 'Pick at least one day.' };
    const from = pick('from_day') ? isDay(pick('from_day')) : null; const until = pick('until_day') ? isDay(pick('until_day')) : null;
    if ((pick('from_day') && !from) || (pick('until_day') && !until)) return { error: 'Dates need to look like 2027-03-31.' };
    if (from && until && until < from) return { error: 'The last day is before the first day.' };
    let lat = num(pick('lat')); let lng = num(pick('lng'));
    if (lat == null || lng == null || Math.abs(lat) > 90 || Math.abs(lng) > 180) { lat = null; lng = null; }
    const people = Math.round(num(pick('passengers')) || 1); if (people < 1 || people > 15) return { error: 'Riders: 1 to 15.' };
    const bagsRaw = pick('bags'); const bags = bagsRaw === '' || bagsRaw == null ? null : Math.round(num(bagsRaw));
    if (bags != null && !(bags >= 0 && bags <= 60)) return { error: 'Bags: 0 to 60.' };
    return { r: { label: str(pick('label'), 60) || null, type, customer_name: name, customer_phone: str(pick('customer_phone'), 40) || null, address, lat, lng, time, days: days.join(','),
      passengers: people, bags, flight: (str(pick('flight'), 12) || '').toUpperCase().replace(/[^A-Z0-9 ]/g, '').trim() || null, notes: str(pick('notes'), 500) || null,
      lang: pick('lang') === 'es' ? 'es' : null, accessible: pick('accessible') ? 1 : 0, from_day: from, until_day: until, active: pick('active') === undefined ? 1 : (pick('active') ? 1 : 0) } };
  }
  const REPEAT_COLS = ['label', 'type', 'customer_name', 'customer_phone', 'address', 'lat', 'lng', 'time', 'days', 'passengers', 'bags', 'flight', 'notes', 'lang', 'accessible', 'from_day', 'until_day', 'active'];
  app.get('/api/repeats', requireRole('advisor'), (req, res) => res.json({ repeats: q('SELECT * FROM ride_repeats ORDER BY active DESC, time, id').all().map(outRepeat) }));
  app.post('/api/repeats', requireRole('advisor'), (req, res) => {
    if (q('SELECT COUNT(*) AS n FROM ride_repeats').get().n >= 100) return bad(res, 'Up to 100 repeating trips.');
    const { r, error } = cleanRepeat(req.body || {}); if (error) return bad(res, error);
    const id = Number(q(`INSERT INTO ride_repeats (${REPEAT_COLS.join(',')}, created_by, created_at) VALUES (${REPEAT_COLS.map(() => '?').join(',')}, ?, ?)`).run(...REPEAT_COLS.map((k) => r[k]), req.user.id, now()).lastInsertRowid);
    bookRepeats();
    res.status(201).json({ repeat: outRepeat(q('SELECT * FROM ride_repeats WHERE id = ?').get(id)) });
  });
  app.patch('/api/repeats/:id', requireRole('advisor'), (req, res) => {
    const old = q('SELECT * FROM ride_repeats WHERE id = ?').get(Number(req.params.id)); if (!old) return bad(res, 'Not found.', 404);
    const { r, error } = cleanRepeat(req.body || {}, old); if (error) return bad(res, error);
    q(`UPDATE ride_repeats SET ${REPEAT_COLS.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...REPEAT_COLS.map((k) => r[k]), old.id);
    bookRepeats();
    res.json({ repeat: outRepeat(q('SELECT * FROM ride_repeats WHERE id = ?').get(old.id)) });
  });
  app.delete('/api/repeats/:id', requireRole('advisor'), (req, res) => { q('DELETE FROM ride_repeats WHERE id = ?').run(Number(req.params.id)); res.json({ ok: true }); });
  // Book each repeating trip for today (if its time is still ahead) and tomorrow. Booked once per day:
  // a ride the desk cancels isn't booked again.
  function bookRepeats(at = Date.now()) {
    if (!featureOn('repeats') || resting()) return 0;
    let made = 0; const t = localDate(new Date(at).toISOString());
    for (const r of q('SELECT * FROM ride_repeats WHERE active = 1').all()) {
      const days = String(r.days).split(',').map(Number);
      for (const d of [t, addDays(t, 1)]) {
        if (!days.includes(weekday(d)) || (r.from_day && d < r.from_day) || (r.until_day && d > r.until_day)) continue;
        if (q('SELECT 1 FROM ride_repeat_days WHERE repeat_id = ? AND day = ?').get(r.id, d)) continue;
        const when = atLocal(d, r.time);
        if (when.getTime() < at - 5 * 60000) continue;
        const { r: ride, error } = cleanRide({ type: r.type, customer_name: r.customer_name, customer_phone: r.customer_phone, address: r.address, lat: r.lat, lng: r.lng,
          scheduled_at: when.toISOString(), passengers: r.passengers, bags: r.bags, flight: r.flight, notes: r.notes, lang: r.lang, accessible: !!r.accessible }, {}, { byAdmin: true });
        if (error) { q('INSERT OR IGNORE INTO ride_repeat_days (repeat_id, day, ride_id) VALUES (?, ?, NULL)').run(r.id, d); console.error(`Repeating trip ${r.id} not booked: ${error}`); continue; }
        ride.scheduled_at = when.toISOString(); // a drop off from a repeating trip keeps its own time
        const made1 = insertRide(ride, { source: 'repeat', advisor_id: r.created_by || null });
        q('UPDATE rides SET repeat_id = ? WHERE id = ?').run(r.id, made1.id);
        q('INSERT OR IGNORE INTO ride_repeat_days (repeat_id, day, ride_id) VALUES (?, ?, ?)').run(r.id, d, made1.id);
        if (d === t) pushNewRide(made1.id);
        made++;
      }
    }
    if (made) { ridesChanged(); live.soon('rides', 300); scheduleOfferSweep(); }
    return made;
  }
  app.locals.bookRepeats = bookRepeats;

  // =====================================================================================
  // Loop routes
  // =====================================================================================
  const stopsOf = (l) => { try { const s = JSON.parse(l.stops); return Array.isArray(s) ? s : []; } catch { return []; } };
  const outLoop = (l, req) => ({ id: l.id, name: l.name, stops: stopsOf(l), color: l.color || null, active: !!l.active, link: req ? `${baseUrl(req)}/loop/${l.token}` : null,
    drivers: q(`SELECT u.id, u.name, v.name AS van FROM users u LEFT JOIN vehicles v ON v.id = u.vehicle_id WHERE u.loop_id = ? AND u.on_duty = 1`).all(l.id) });
  function cleanLoop(b, old = {}) {
    const name = b.name !== undefined ? str(b.name, 60) : old.name; if (!name) return { error: 'Give the loop a name, like "Terminal loop".' };
    const raw = b.stops !== undefined ? b.stops : stopsOf(old);
    if (!Array.isArray(raw)) return { error: 'Add the stops.' };
    const stops = raw.slice(0, 30).map((x) => ({ name: str(x && x.name, 60), lat: num(x && x.lat), lng: num(x && x.lng) }))
      .filter((x) => x.name && x.lat != null && x.lng != null && Math.abs(x.lat) <= 90 && Math.abs(x.lng) <= 180);
    if (stops.length < 2) return { error: 'A loop needs at least 2 stops, each with a name and a spot on the map.' };
    const color = b.color !== undefined ? (/^#[0-9a-f]{6}$/i.test(String(b.color)) ? String(b.color) : null) : (old.color ?? null);
    return { l: { name, stops: JSON.stringify(stops), color, active: b.active !== undefined ? (b.active ? 1 : 0) : (old.active ?? 1) } };
  }
  app.get('/api/loops', requireRole(), (req, res) => res.json({ loops: q('SELECT * FROM loops ORDER BY active DESC, name').all().map((l) => outLoop(l, req)) }));
  app.post('/api/loops', requireRole('admin'), (req, res) => {
    if (q('SELECT COUNT(*) AS n FROM loops').get().n >= 20) return bad(res, 'Up to 20 loops.');
    const { l, error } = cleanLoop(req.body || {}); if (error) return bad(res, error);
    const id = Number(q('INSERT INTO loops (name, stops, color, active, token, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(l.name, l.stops, l.color, l.active, randomToken(12), now()).lastInsertRowid);
    res.status(201).json({ loop: outLoop(q('SELECT * FROM loops WHERE id = ?').get(id), req) });
  });
  app.patch('/api/loops/:id', requireRole('admin'), (req, res) => {
    const old = q('SELECT * FROM loops WHERE id = ?').get(Number(req.params.id)); if (!old) return bad(res, 'Not found.', 404);
    const { l, error } = cleanLoop(req.body || {}, old); if (error) return bad(res, error);
    q('UPDATE loops SET name = ?, stops = ?, color = ?, active = ? WHERE id = ?').run(l.name, l.stops, l.color, l.active, old.id);
    if (!l.active) q('UPDATE users SET loop_id = NULL, loop_stop = NULL WHERE loop_id = ?').run(old.id);
    res.json({ loop: outLoop(q('SELECT * FROM loops WHERE id = ?').get(old.id), req) });
  });
  app.post('/api/loops/:id/new-link', requireRole('admin'), (req, res) => {
    const l = q('SELECT * FROM loops WHERE id = ?').get(Number(req.params.id)); if (!l) return bad(res, 'Not found.', 404);
    q('UPDATE loops SET token = ? WHERE id = ?').run(randomToken(12), l.id);
    res.json({ loop: outLoop(q('SELECT * FROM loops WHERE id = ?').get(l.id), req) });
  });
  app.delete('/api/loops/:id', requireRole('admin'), (req, res) => {
    q('UPDATE users SET loop_id = NULL, loop_stop = NULL WHERE loop_id = ?').run(Number(req.params.id));
    q('DELETE FROM loops WHERE id = ?').run(Number(req.params.id)); res.json({ ok: true });
  });
  // Put a driver on a loop (or take them off): the driver themself, or the desk for them.
  app.post('/api/loops/assign', requireRole(), (req, res) => {
    const b = req.body || {};
    const who = b.driver_id != null && Number(b.driver_id) !== req.user.id ? Number(b.driver_id) : req.user.id;
    if (who !== req.user.id && !ctx.canAct(req.user, 'advisor')) return bad(res, 'Only the desk can move another driver.', 403);
    const u = q(`SELECT u.* FROM users u WHERE u.id = ? AND u.active = 1 AND ${IS_DRIVER('u')}`).get(who); if (!u) return bad(res, 'That driver was not found.');
    let loopId = null;
    if (b.loop_id != null && b.loop_id !== '') {
      const l = q('SELECT * FROM loops WHERE id = ? AND active = 1').get(Number(b.loop_id)); if (!l) return bad(res, 'That loop was not found.');
      if (!u.on_duty) return bad(res, who === req.user.id ? 'Start your shift first.' : `${u.name.split(' ')[0]} isn’t on shift.`);
      loopId = l.id;
    }
    q('UPDATE users SET loop_id = ?, loop_stop = NULL WHERE id = ?').run(loopId, u.id);
    ridesChanged(); live.soon('drivers', 300);
    res.json({ ok: true, loop_id: loopId, user: publicUser(q('SELECT * FROM users WHERE id = ?').get(u.id)) });
  });
  // Called with every location from a driver on a loop: which stop they just reached.
  ctx.loopPing = (u, spot) => {
    if (!u.loop_id || !featureOn('loops')) return;
    const l = q('SELECT stops FROM loops WHERE id = ?').get(u.loop_id); if (!l) return;
    const stops = stopsOf(l);
    const at = stops.findIndex((s) => distanceKm(s, spot) * 1000 <= AT_STOP_M);
    if (at >= 0 && at !== u.loop_stop) q('UPDATE users SET loop_stop = ? WHERE id = ?').run(at, u.id);
  };
  // Minutes from the van to every stop, going round in order.
  const legMin = (a, b) => ((distanceKm(a, b) * 0.621371 * 1.3) / LOOP_MPH) * 60;
  function vanEtas(stops, van) {
    const n = stops.length; const here = { lat: van.last_lat, lng: van.last_lng };
    // Heading for the stop after the last one reached; before any, the closest stop.
    let next;
    if (van.loop_stop != null && van.loop_stop < n) {
      const atIt = distanceKm(stops[van.loop_stop], here) * 1000 <= AT_STOP_M;
      next = atIt ? van.loop_stop : (van.loop_stop + 1) % n;
    } else next = stops.map((s, i) => [distanceKm(s, here), i]).sort((a, b) => a[0] - b[0])[0][1];
    const eta = new Array(n);
    let t = legMin(here, stops[next]);
    for (let k = 0; k < n; k++) {
      const i = (next + k) % n;
      if (k > 0) t += STOP_MIN + legMin(stops[(i - 1 + n) % n], stops[i]);
      eta[i] = Math.max(0, Math.round(t));
    }
    return { next, eta };
  }
  function loopState(l) {
    const stops = stopsOf(l);
    const vans = q(`SELECT u.id, u.last_lat, u.last_lng, u.last_loc_at, u.last_heading, u.loop_stop, v.name AS van FROM users u LEFT JOIN vehicles v ON v.id = u.vehicle_id
                    WHERE u.loop_id = ? AND u.on_duty = 1 AND u.last_lat IS NOT NULL AND u.last_loc_at >= ?`).all(l.id, new Date(Date.now() - 10 * 60000).toISOString());
    const etas = vans.map((v) => ({ v, ...vanEtas(stops, v) }));
    return {
      name: l.name, color: l.color || getSettings().brand_color || '#2563eb', business: brandName(),
      stops: stops.map((s, i) => ({ name: s.name, lat: s.lat, lng: s.lng, next_min: etas.length ? Math.min(...etas.map((e) => e.eta[i])) : null })),
      vans: etas.map((e) => ({ lat: e.v.last_lat, lng: e.v.last_lng, heading: e.v.last_heading, name: e.v.van || 'Shuttle', next_stop: e.next })),
      running: etas.length > 0,
    };
  }
  app.get('/api/public/loop/:token', (req, res) => {
    const key = `loop|${clientIp(req)}`;
    if (limits.count(key, 60000) >= 60) return bad(res, 'Too many refreshes. Try again in a minute.', 429);
    limits.hit(key, 60000);
    const l = q('SELECT * FROM loops WHERE token = ? AND active = 1').get(String(req.params.token));
    if (!l || !featureOn('loops')) return bad(res, 'This loop map isn’t running. Ask the front desk.', 404);
    res.set('Cache-Control', 'no-store').json(loopState(l));
  });
  app.get('/loop/:token', (req, res) => {
    res.set('Referrer-Policy', 'no-referrer');
    res.sendFile(path.join(pub, 'loop.html'));
  });
  // A sign to print for one stop: the stop's name and a QR code to the live map, in English and Spanish.
  app.get('/api/loops/:id/sign', requireRole('admin'), async (req, res) => {
    const l = q('SELECT * FROM loops WHERE id = ?').get(Number(req.params.id)); if (!l) return bad(res, 'Not found.', 404);
    const stops = stopsOf(l); const i = Math.max(0, Math.min(stops.length - 1, Math.floor(Number(req.query.stop) || 0)));
    const url = `${baseUrl(req)}/loop/${l.token}?stop=${i}`;
    const qr = await QRCode.toDataURL(url, { width: 520, margin: 1 });
    const color = l.color || getSettings().brand_color || '#2563eb';
    res.type('html').set('Cache-Control', 'no-store').send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escHtml(stops[i].name)} · ${escHtml(l.name)}</title>
<style>@page{size:letter;margin:.5in}body{font:18px/1.35 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#142d4e;margin:0;text-align:center}.top{background:${escHtml(color)};color:#fff;padding:22px;border-radius:18px}
.top h1{margin:0;font-size:44px}.top p{margin:6px 0 0;font-size:22px;opacity:.95}img{width:330px;height:330px;margin:24px auto 8px;display:block}.big{font-size:28px;font-weight:700;margin:4px 0}.es{color:#52606d}.small{font-size:14px;color:#7b8794;margin-top:18px}
.bar{margin:12px}.bar button{font:inherit;padding:8px 18px;border-radius:10px;border:0;background:#142d4e;color:#fff}@media print{.bar{display:none}}</style></head><body>
<div class="bar"><button onclick="print()">Print</button></div>
<div class="top"><h1>🚐 ${escHtml(stops[i].name)}</h1><p>${escHtml(l.name)} · ${escHtml(brandName())}</p></div>
<img src="${qr}" alt="QR code">
<div class="big">Scan to see when the next shuttle comes</div><div class="big es">Escanee para ver cuándo llega el próximo shuttle</div>
<div class="small">${escHtml(url)}</div></body></html>`);
  });

  // =====================================================================================
  // Quick drive (front desk staff who also drive)
  // =====================================================================================
  const canDrive = (u) => !!q(`SELECT 1 FROM users u WHERE u.id = ? AND u.active = 1 AND (u.role = 'driver' OR instr(',' || COALESCE(u.extra_roles, '') || ',', ',driver,') > 0 OR instr(',' || COALESCE(u.extra_roles, '') || ',', ',porter,') > 0)`).get(u.id);
  const freeVans = (me) => q(`SELECT v.id, v.name FROM vehicles v WHERE v.status = 'available' AND COALESCE(v.use, 'shuttle') = 'shuttle'
                              AND v.id NOT IN (SELECT vehicle_id FROM users WHERE on_duty = 1 AND vehicle_id IS NOT NULL AND id <> ?)
                              ${featureOn('crewcar') ? 'AND v.id NOT IN (SELECT vehicle_id FROM car_loans WHERE in_at IS NULL AND vehicle_id IS NOT NULL)' : ''} ORDER BY v.name`).all(me);
  // Desk people out driving right now (the desk page shows "Maria is out driving").
  const deskDriving = () => q(`SELECT u.id, u.name, v.name AS van FROM users u LEFT JOIN vehicles v ON v.id = u.vehicle_id WHERE u.on_duty = 1 AND u.active = 1 AND u.role IN ('advisor','admin')`).all()
    .map((u) => ({ id: u.id, name: u.name.split(' ')[0], van: u.van || null }));
  app.get('/api/quickdrive', requireRole('advisor'), (req, res) => {
    const me = q('SELECT * FROM users WHERE id = ?').get(req.user.id);
    const last = q('SELECT vehicle_id FROM shifts WHERE driver_id = ? AND vehicle_id IS NOT NULL ORDER BY started_at DESC LIMIT 1').get(me.id);
    const vans = freeVans(me.id);
    res.json({ can: canDrive(me), on_duty: !!me.on_duty, vehicle: me.vehicle_id ? (q('SELECT id, name FROM vehicles WHERE id = ?').get(me.vehicle_id) || null) : null,
      vans, suggested: vans.find((v) => last && v.id === last.vehicle_id)?.id || (vans[0] || {}).id || null, out_driving: deskDriving().filter((u) => u.id !== me.id),
      open_rides: q("SELECT COUNT(*) AS n FROM rides WHERE driver_id = ? AND status IN ('assigned','en_route','onboard')").get(me.id).n });
  });
  app.post('/api/quickdrive/start', requireRole('advisor'), atomic((req, res) => {
    const me = q('SELECT * FROM users WHERE id = ?').get(req.user.id);
    if (!canDrive(me)) return bad(res, 'Ask a manager to add Driver to your roles (People) first.', 403);
    const vans = freeVans(me.id);
    const want = num((req.body || {}).vehicle_id);
    const last = q('SELECT vehicle_id FROM shifts WHERE driver_id = ? AND vehicle_id IS NOT NULL ORDER BY started_at DESC LIMIT 1').get(me.id);
    const van = (want ? vans.find((v) => v.id === want) : vans.find((v) => last && v.id === last.vehicle_id)) || (!want ? vans[0] : null);
    if (!van) return bad(res, want ? 'That van isn’t free.' : 'No van is free right now.');
    q('UPDATE users SET on_duty = 1, vehicle_id = ? WHERE id = ?').run(van.id, me.id);
    if (!me.on_duty || me.vehicle_id !== van.id) openShift(me.id, van.id);
    ridesChanged(); live.soon('drivers', 300); scheduleOfferSweep();
    res.json({ ok: true, vehicle: van, user: publicUser(q('SELECT * FROM users WHERE id = ?').get(me.id)) });
  }));
  app.post('/api/quickdrive/stop', requireRole('advisor'), atomic((req, res) => {
    const me = q('SELECT * FROM users WHERE id = ?').get(req.user.id);
    if (!me.on_duty) return res.json({ ok: true, user: publicUser(me) });
    const open = q("SELECT COUNT(*) AS n FROM rides WHERE driver_id = ? AND status IN ('assigned','en_route','onboard')").get(me.id).n;
    if (open) return bad(res, `You still have ${open} ride${open === 1 ? '' : 's'}. Finish ${open === 1 ? 'it' : 'them'} on the driver page, or hand ${open === 1 ? 'it' : 'them'} back there.`, 409);
    q('UPDATE users SET on_duty = 0, vehicle_id = NULL, route_json = NULL, loop_id = NULL, loop_stop = NULL WHERE id = ?').run(me.id);
    closeShifts('driver_id = ?', [me.id], 'driver');
    q("UPDATE ride_offers SET status = 'expired', responded_at = ? WHERE driver_id = ? AND status = 'pending'").run(now(), me.id);
    ridesChanged(); live.soon('drivers', 300); scheduleOfferSweep();
    res.json({ ok: true, user: publicUser(q('SELECT * FROM users WHERE id = ?').get(me.id)) });
  }));
  // Shuttle time by people who aren't full-time drivers: how much of the desk's day went to driving.
  app.get('/api/reports/part-time', requireRole('admin'), (req, res) => {
    const days = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
    const since = new Date(Date.now() - days * 86400000).toISOString();
    const rows = q(`SELECT u.id, u.name, u.role, COUNT(s.id) AS shifts, SUM((julianday(COALESCE(s.ended_at, ?)) - julianday(s.started_at)) * 24) AS hours, SUM(s.miles) AS miles
                    FROM shifts s JOIN users u ON u.id = s.driver_id WHERE s.started_at >= ? AND u.role <> 'driver' GROUP BY u.id ORDER BY hours DESC`).all(now(), since);
    res.json({ days, people: rows.map((r) => ({ id: r.id, name: r.name, role: r.role, shifts: r.shifts, hours: Math.round((r.hours || 0) * 10) / 10, miles: Math.round((r.miles || 0) * 10) / 10,
      rides: q("SELECT COUNT(*) AS n FROM rides WHERE driver_id = ? AND status = 'completed' AND completed_at >= ?").get(r.id, since).n })) });
  });

  // =====================================================================================
  // Accessible rides: how each request was filled, next to every other ride
  // =====================================================================================
  app.get('/api/reports/accessible', requireRole('admin'), (req, res) => {
    const days = [30, 90, 365].includes(Number(req.query.days)) ? Number(req.query.days) : 90;
    const since = new Date(Date.now() - days * 86400000).toISOString();
    const rows = q(`SELECT r.id, r.type, r.status, r.accessible, r.scheduled_at, r.created_at, r.onboard_at, r.completed_at, r.cancel_reason, r.rideshare, v.name AS van, v.accessible AS van_accessible
                    FROM rides r LEFT JOIN vehicles v ON v.id = r.vehicle_id WHERE r.scheduled_at >= ?`).all(since);
    // Wait: from the later of booked and asked-for time, to on board.
    const wait = (r) => { if (!r.onboard_at) return null; const from = Math.max(Date.parse(r.scheduled_at), Date.parse(String(r.created_at).replace(' ', 'T') + (String(r.created_at).includes('Z') ? '' : 'Z'))); const m = (Date.parse(r.onboard_at) - from) / 60000; return m >= 0 && m < 600 ? m : 0; };
    const avg = (list) => { const w = list.map(wait).filter((x) => x != null); return w.length ? Math.round(w.reduce((a, b) => a + b, 0) / w.length) : null; };
    const acc = rows.filter((r) => r.accessible); const other = rows.filter((r) => !r.accessible);
    const how = (r) => (r.status === 'cancelled' ? 'cancelled' : r.rideshare ? 'rideshare' : !r.van ? 'not yet' : r.van_accessible ? 'accessible van' : 'other van');
    res.json({ days, accessible: { rides: acc.length, avg_wait_min: avg(acc), done: acc.filter((r) => r.status === 'completed').length, cancelled: acc.filter((r) => r.status === 'cancelled').length },
      others: { rides: other.length, avg_wait_min: avg(other), done: other.filter((r) => r.status === 'completed').length, cancelled: other.filter((r) => r.status === 'cancelled').length },
      vans: q("SELECT COUNT(*) AS n FROM vehicles WHERE accessible = 1 AND status <> 'retired'").get().n,
      log: acc.sort((a, b) => b.scheduled_at.localeCompare(a.scheduled_at)).slice(0, 60).map((r) => ({ id: r.id, type: r.type, scheduled_at: r.scheduled_at, status: r.status, van: r.van || null, how: how(r), wait_min: wait(r) != null ? Math.round(wait(r)) : null, cancel_reason: r.cancel_reason || null })) });
  });

  // Every 10 minutes: book repeating trips a day ahead.
  const run = () => { try { bookRepeats(); } catch (e) { console.error('Repeating trips failed:', e.message); } };
  if (jobsHere) { setTimeout(run, 20000).unref(); setInterval(run, 10 * 60000).unref(); }
  return {};
}

module.exports = { mountTrips };
