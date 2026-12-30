// the desk board (BDC and advisors) and the late and closed days record
// Part of the shuttle server: mounted from src/app.js with the helpers it uses.
function mountDesk(app, kit) {
  const {
    IS_DRIVER, RIDE_SELECT, breakOf, db, liveRoute, localDate, now, q, requireRole, rideProgress
  } = kit;

  // ---------- desk board (BDC and advisors) ----------
  // Everything a person answering a customer's call needs at a glance: every driver on shift and
  // what they're doing, rides that need attention (no driver yet, running late, customer replied),
  // and how far along each open ride is (arrival time, stops before it, place in line).
  // Who has what: every driver on shift (or still holding rides) with all their open rides in the
  // order they'll do them, and the rides nobody has yet. Drivers see a short version (teamLine).
  function lanes() {
    const nowMs = Date.now();
    const open = q(`${RIDE_SELECT} WHERE r.status IN ('requested','assigned','en_route','onboard') ORDER BY r.scheduled_at`).all();
    const ORDER = { onboard: 0, en_route: 1, assigned: 2, requested: 3 };
    const card = (r) => {
      const p = rideProgress(r);
      return { id: r.id, type: r.type, status: r.status, customer: r.customer_name, passengers: r.passengers || 1, address: r.address || '',
        scheduled_at: r.scheduled_at, eta: p.eta || null, urgent: r.priority === 'urgent', arrived: !!r.arrived_at, accessible: !!r.accessible,
        late_min: r.status !== 'onboard' && nowMs - Date.parse(r.scheduled_at) > 5 * 60000 ? Math.round((nowMs - Date.parse(r.scheduled_at)) / 60000) : null,
        booked_by: r.booked_by_name || r.advisor_name || (r.source === 'customer' ? 'Online request' : r.source === 'kiosk' ? 'Kiosk' : r.source === 'repeat' ? 'Repeating trip' : ''),
        offered_to: r.offered_to || null };
    };
    const holders = new Set(open.map((r) => r.driver_id).filter(Boolean));
    const people = q(`SELECT u.*, v.name AS vehicle_name, v.seats AS vehicle_seats FROM users u LEFT JOIN vehicles v ON v.id = u.vehicle_id
                      WHERE u.active = 1 AND (( ${IS_DRIVER()} AND u.on_duty = 1) OR u.id IN (${[...holders].map(() => '?').join(',') || 'NULL'})) ORDER BY u.name`).all(...holders);
    const drivers = people.map((u) => {
      const route = liveRoute(u); const stops = route ? route.stops : [];
      const rank = new Map(); stops.forEach((x, i) => [x.ride_id, ...(x.load_ids || []), ...(x.drop_ids || [])].filter(Boolean).forEach((id) => { if (!rank.has(id)) rank.set(id, i); }));
      const mine = open.filter((r) => r.driver_id === u.id)
        .sort((a, b) => ORDER[a.status] - ORDER[b.status] || (rank.get(a.id) ?? 99) - (rank.get(b.id) ?? 99) || Date.parse(a.scheduled_at) - Date.parse(b.scheduled_at));
      return { id: u.id, name: u.name, on_duty: !!u.on_duty, on_break: breakOf(u), van: u.vehicle_name || null, seats: u.vehicle_seats || null,
        on_board: mine.filter((r) => r.status === 'onboard').reduce((n, r) => n + (r.passengers || 1), 0),
        free_at: stops.length ? stops[stops.length - 1].eta : null, rides: mine.map(card) };
    });
    const waiting = open.filter((r) => !r.driver_id).map(card).sort((a, b) => (b.urgent - a.urgent) || Date.parse(a.scheduled_at) - Date.parse(b.scheduled_at));
    return { drivers, waiting, at: new Date(nowMs).toISOString() };
  }
  app.get('/api/desk/lanes', requireRole('advisor'), (req, res) => res.json(lanes()));
  // For drivers: the rest of the team in one line each ("Maria: 3 rides, free about 2:40").
  app.get('/api/driver/team-line', requireRole('driver'), (req, res) => {
    const l = lanes();
    // Who has who: each teammate's customers (first name and last initial), so a driver can tell at a glance.
    const short = (n) => { const w = String(n || '').trim().split(/\s+/); return w.length > 1 ? `${w[0]} ${w[w.length - 1][0]}.` : w[0] || ''; };
    res.json({ team: l.drivers.filter((d) => d.id !== req.user.id && d.on_duty).map((d) => ({ name: d.name.split(' ')[0], rides: d.rides.length, on_break: !!d.on_break, free_at: d.free_at, van: d.van,
      who: d.rides.map((c) => ({ customer: short(c.customer), type: c.type, status: c.status, at: c.scheduled_at, arrived: !!c.arrived })) })),
      waiting: l.waiting.length });
  });
  app.get('/api/desk/board', requireRole('advisor'), (req, res) => {
    const nowMs = Date.now();
    const open = q(`${RIDE_SELECT} WHERE r.status IN ('requested','assigned','en_route','onboard') ORDER BY r.scheduled_at`).all();
    const progress = {};
    for (const r of open) {
      const p = rideProgress(r);
      progress[r.id] = { eta: p.eta, eta_estimated: p.etaEstimated, stops_before: p.stopsBefore, place_in_line: p.position };
    }
    const first = (n) => String(n || '').split(' ')[0];
    const ORDER = { onboard: 0, en_route: 1, assigned: 2 };
    const drivers = q(`SELECT u.*, v.name AS vehicle_name, v.color AS vehicle_color, v.make_model AS vehicle_make_model, v.plate AS vehicle_plate
                       FROM users u LEFT JOIN vehicles v ON v.id = u.vehicle_id WHERE ${IS_DRIVER()} AND u.active = 1 AND u.on_duty = 1 ORDER BY u.name`).all().map((u) => {
      const mine = open.filter((r) => r.driver_id === u.id).sort((a, b) => ORDER[a.status] - ORDER[b.status] || new Date(a.scheduled_at) - new Date(b.scheduled_at));
      const now1 = mine[0] || null;
      const route = liveRoute(u);
      const stops = route ? route.stops : [];
      const onboard = mine.filter((r) => r.status === 'onboard');
      return {
        id: u.id, name: u.name, first: first(u.name), phone: u.phone || '', on_break: breakOf(u),
        vehicle: u.vehicle_name ? { name: u.vehicle_name, color: u.vehicle_color, make_model: u.vehicle_make_model, plate: u.vehicle_plate } : null,
        location_age_min: u.last_loc_at ? Math.round((nowMs - new Date(u.last_loc_at)) / 60000) : null,
        doing: now1 ? { status: now1.status, ride_id: now1.id, customer: first(now1.customer_name), type: now1.type, arrived: !!now1.arrived_at } : null,
        on_board: onboard.map((r) => first(r.customer_name)),
        rides: mine.length,
        next_stop: stops[0] ? { label: stops[0].label, eta: stops[0].eta } : null,
        free_at: stops.length ? stops[stops.length - 1].eta : null,
      };
    });
    // Needs attention.
    const late = open.filter((r) => r.status !== 'onboard' && nowMs - new Date(r.scheduled_at) > 5 * 60000)
      .map((r) => ({ ride_id: r.id, customer: r.customer_name, type: r.type, late_min: Math.round((nowMs - new Date(r.scheduled_at)) / 60000), driver: first(r.driver_name) || null }));
    const lateIds = new Set(late.map((x) => x.ride_id));
    const waiting = open.filter((r) => !r.driver_id && new Date(r.scheduled_at) - nowMs < 60 * 60000 && !lateIds.has(r.id))
      .map((r) => ({ ride_id: r.id, customer: r.customer_name, type: r.type, in_min: Math.max(0, Math.round((new Date(r.scheduled_at) - nowMs) / 60000)) }));
    const REPLY = { coming: 'is coming out', need5: 'needs 5 more minutes' };
    const said = [];
    for (const r of open) {
      if (r.customer_reply && r.customer_reply_at && nowMs - new Date(r.customer_reply_at) < 60 * 60000) said.push({ ride_id: r.id, customer: r.customer_name, what: REPLY[r.customer_reply] || r.customer_reply, at: r.customer_reply_at });
      const lastLine = String(r.notes || '').split('\n').filter(Boolean).pop() || '';
      const m = /^\[(.+?)\] (Customer texted: |Customer: )(.+)$/.exec(lastLine);
      if (m && r.updated_at && nowMs - new Date(r.updated_at) < 60 * 60000) said.push({ ride_id: r.id, customer: r.customer_name, what: m[2].startsWith('Customer texted') ? `texted: “${m[3].slice(0, 120)}”` : m[3].replace(/\.$/, ''), at: r.updated_at });
    }
    res.json({ at: new Date(nowMs).toISOString(), drivers, attention: { late, waiting, said }, progress });
  });

  // ---------- the record of late and closed days (Reports → Late and closed days) ----------
  db.exec(`CREATE TABLE IF NOT EXISTS day_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT, day TEXT NOT NULL, kind TEXT NOT NULL, minutes INTEGER, note TEXT,
    by_name TEXT, texted INTEGER NOT NULL DEFAULT 0, rides INTEGER, at TEXT NOT NULL, cleared_at TEXT)`);
  db.exec('CREATE INDEX IF NOT EXISTS day_log_day ON day_log(day)');
  // Closed days: one row each, kept in step with the list (a future day taken off the list goes too).
  function logClosedDays(list, by) {
    const today = localDate(new Date().toISOString());
    const had = q("SELECT id, day FROM day_log WHERE kind = 'closed_day' AND day >= ?").all(today);
    for (const r of had) if (!list.some((d) => d.date === r.day)) q('DELETE FROM day_log WHERE id = ?').run(r.id);
    for (const d of list) {
      const row = q("SELECT id FROM day_log WHERE kind = 'closed_day' AND day = ?").get(d.date);
      const note = `${d.open ? `Short hours ${d.open}–${d.close}. ` : ''}${d.note || ''}`.trim();
      if (row) q('UPDATE day_log SET note = ? WHERE id = ?').run(note, row.id);
      else q("INSERT INTO day_log (day, kind, note, by_name, at) VALUES (?, 'closed_day', ?, ?, ?)").run(d.date, note, by, now());
    }
  }

  return { logClosedDays };
}

module.exports = { mountDesk };
