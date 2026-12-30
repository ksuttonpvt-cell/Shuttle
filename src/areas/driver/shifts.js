// drivers on shift: shifts, breaks, location, the live map, planned routes, the team
// Part of the shuttle server: mounted from src/app.js with the helpers it uses.
const { distanceKm } = require('../../priority');

function mountShifts(app, kit) {
  const {
    IS_DRIVER, atomic, bad, featureOn, getSettings, live, localDate, more, now, num, placeWord,
    publicUser, q, requireRole, ridesChanged, ridesVersion, scheduleOfferSweep, stampPlace
  } = kit; // ridesVersion: read through a function (it is set later or can change)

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
    res.type('json').send(briefly(`live|${ridesVersion()}`, 2000, () => { // rebuilt at once when rides/routes/shifts change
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

  return { FRESH_MS, brief, briefly, closeShifts, freshSpot, liveRoute, openShift };
}

module.exports = { mountShifts };
