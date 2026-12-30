// reports
// Part of the shuttle server: mounted from src/app.js with the helpers it uses.
const { MAX_REPORT_DAYS, daysBetween, realDay } = require('../../days');

function mountReports(app, kit) {
  const {
    OPEN_STATUSES, RIDE_SELECT, bad, localDate, now, q, requireRole, tz
  } = kit;

  // ---------- reports ----------
  app.get('/api/reports', requireRole('admin'), (req, res) => {
    const isDay = (d) => !!realDay(d);
    const today = localDate(now());
    const to = isDay(req.query.to) ? req.query.to : today;
    const from = isDay(req.query.from) ? req.query.from : localDate(new Date(Date.now() - 6 * 86400000).toISOString());
    if (from > to) return bad(res, 'The start date is after the end date.');
    if (daysBetween(from, to) > MAX_REPORT_DAYS) return bad(res, 'Pick up to a year at a time.');
    // Look a day either side in UTC, then keep rides whose local date is in range.
    const lo = new Date(new Date(from + 'T00:00:00Z').getTime() - 86400000).toISOString();
    const hi = new Date(new Date(to + 'T00:00:00Z').getTime() + 2 * 86400000).toISOString();
    const inRange = q(`${RIDE_SELECT} WHERE r.scheduled_at >= ? AND r.scheduled_at < ?`).all(lo, hi)
      .map((r) => ({ ...r, day: localDate(r.scheduled_at) }))
      .filter((r) => r.day >= from && r.day <= to);
    // Optional pick up / drop off filter; the counts for each are sent for the filter buttons.
    const type = ['pickup', 'dropoff'].includes(req.query.type) ? req.query.type : 'all';
    const typeCounts = { all: inRange.length, pickup: inRange.filter((r) => r.type === 'pickup').length, dropoff: inRange.filter((r) => r.type === 'dropoff').length };
    const rides = type === 'all' ? inRange : inRange.filter((r) => r.type === type);

    const mins = (a, b) => (new Date(b) - new Date(a)) / 60000;
    const isNoShow = (r) => r.status === 'cancelled' && /no-show/i.test(r.cancel_reason || '');
    const avg = (xs) => (xs.length ? Math.round((xs.reduce((s, x) => s + x, 0) / xs.length) * 10) / 10 : null);
    function summarize(list) {
      const done = list.filter((r) => r.status === 'completed');
      const timed = done.filter((r) => r.onboard_at);
      const waits = timed.map((r) => Math.max(0, mins(r.scheduled_at, r.onboard_at)));
      return {
        rides: list.length,
        pickups: list.filter((r) => r.type === 'pickup').length,
        dropoffs: list.filter((r) => r.type === 'dropoff').length,
        completed: done.length,
        cancelled: list.filter((r) => r.status === 'cancelled').length,
        no_shows: list.filter(isNoShow).length,
        open: list.filter((r) => OPEN_STATUSES.includes(r.status)).length,
        avg_wait_min: avg(waits),
        on_time_pct: timed.length ? Math.round((waits.filter((w) => w <= 10).length / timed.length) * 100) : null,
        avg_ride_min: avg(timed.filter((r) => r.completed_at).map((r) => mins(r.onboard_at, r.completed_at))),
        passengers: done.reduce((n, r) => n + (r.passengers || 1), 0),
        // Pick ups: driving to the customer ("on my way" to "I'm here", or to on board), and waiting there.
        avg_to_pickup_min: avg(done.filter((r) => r.type === 'pickup' && r.en_route_at && (r.arrived_at || r.onboard_at)).map((r) => Math.max(0, mins(r.en_route_at, r.arrived_at || r.onboard_at)))),
        avg_at_pickup_min: avg(done.filter((r) => r.arrived_at && r.onboard_at).map((r) => Math.max(0, mins(r.arrived_at, r.onboard_at)))),
        // Estimated miles (dealership <-> customer round trip) for completed rides.
        est_miles: Math.round(done.reduce((n, r) => n + (r.est_miles || 0), 0) * 10) / 10,
        // Time on rides: from "on my way" (or customer in) until the ride was complete.
        ride_time_min: Math.round(done.filter((r) => r.completed_at && (r.en_route_at || r.onboard_at))
          .reduce((n, r) => n + Math.max(0, mins(r.en_route_at || r.onboard_at, r.completed_at)), 0)),
      };
    }
    const days = [];
    for (let d = new Date(from + 'T12:00:00Z'); localDate(d.toISOString()) <= to && days.length < 400; d = new Date(d.getTime() + 86400000)) {
      const day = d.toISOString().slice(0, 10);
      days.push({ day, ...summarize(rides.filter((r) => r.day === day)) });
    }
    const group = (keyFn) => {
      const m = new Map();
      for (const r of rides) { const k = keyFn(r); if (k) m.set(k, [...(m.get(k) || []), r]); }
      return [...m.entries()].map(([name, list]) => ({ name, ...summarize(list) })).sort((a, b) => b.rides - a.rides);
    };
    // GPS miles and moving time per driver per day (from the drivers' phones while on shift).
    const gps = q(`SELECT g.*, u.name FROM driver_days g JOIN users u ON u.id = g.driver_id WHERE g.day >= ? AND g.day <= ?`).all(from, to);
    const gpsBy = (key) => { const m = new Map(); for (const g of gps) { const k = key(g); const o = m.get(k) || { miles: 0, moving_s: 0 }; o.miles += g.miles; o.moving_s += g.moving_s; m.set(k, o); } return m; };
    const gpsDriver = gpsBy((g) => g.name); const gpsDay = gpsBy((g) => g.day);
    const r1 = (n) => Math.round(n * 10) / 10;
    for (const d of days) { const g = gpsDay.get(d.day); d.gps_miles = g ? r1(g.miles) : 0; d.moving_min = g ? Math.round(g.moving_s / 60) : 0; }
    const drivers = group((r) => r.driver_name);
    for (const [name] of gpsDriver) if (!drivers.some((d) => d.name === name)) drivers.push({ name, ...summarize([]) });
    for (const d of drivers) { const g = gpsDriver.get(d.name); d.gps_miles = g ? r1(g.miles) : 0; d.moving_min = g ? Math.round(g.moving_s / 60) : 0; }
    // Shifts in range: hours on shift per driver and per van, and the van's GPS miles.
    const shiftRows = q(`SELECT s.*, u.name FROM shifts s JOIN users u ON u.id = s.driver_id WHERE s.started_at < ? AND COALESCE(s.ended_at, ?) >= ?`).all(hi, now(), lo)
      .filter((s) => localDate(s.started_at) >= from && localDate(s.started_at) <= to);
    const shiftMin = (s) => Math.max(0, mins(s.started_at, s.ended_at || now()));
    const shiftsBy = (key) => { const m = new Map(); for (const s of shiftRows) { const k = key(s); if (!k) continue; const o = m.get(k) || { shifts: 0, min: 0, miles: 0, gaps: 0 }; o.shifts++; o.min += shiftMin(s); o.miles += s.miles; o.gaps += s.gps_gaps; m.set(k, o); } return m; };
    const byDriverShift = shiftsBy((s) => s.name);
    for (const d of drivers) {
      const sh = byDriverShift.get(d.name);
      d.shifts = sh ? sh.shifts : 0; d.on_shift_min = sh ? Math.round(sh.min) : 0; d.gps_gaps = sh ? sh.gaps : 0;
      d.rides_per_hour = sh && sh.min >= 30 ? Math.round((d.completed / (sh.min / 60)) * 10) / 10 : null;
    }
    if (type === 'all') for (const [name] of byDriverShift) if (!drivers.some((d) => d.name === name)) { const sh = byDriverShift.get(name); drivers.push({ name, ...summarize([]), gps_miles: 0, moving_min: 0, shifts: sh.shifts, on_shift_min: Math.round(sh.min), gps_gaps: sh.gaps, rides_per_hour: null }); }
    const vehicles = group((r) => r.vehicle_name);
    const byVanShift = shiftsBy((s) => s.vehicle_name);
    if (type === 'all') for (const [name] of byVanShift) if (!vehicles.some((v) => v.name === name)) vehicles.push({ name, ...summarize([]) }); // pick up / drop off filter: only vans with those rides
    for (const v of vehicles) { const sh = byVanShift.get(v.name); v.shifts = sh ? sh.shifts : 0; v.on_shift_min = sh ? Math.round(sh.min) : 0; v.gps_miles = sh ? r1(sh.miles) : 0; }
    // Busiest hours (local time the ride was for).
    const hourOf = (iso) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz(), hour: '2-digit', hourCycle: 'h23' }).format(new Date(iso)));
    const hours = Array.from({ length: 24 }, (_, h) => ({ hour: h, pickups: 0, dropoffs: 0 }));
    for (const r of rides) hours[hourOf(r.scheduled_at)][r.type === 'pickup' ? 'pickups' : 'dropoffs']++;
    // Customers who get their texts in Spanish: how many, each week (weeks start Monday), and when they ride.
    const isEs = (r) => r.lang === 'es' && r.status !== 'cancelled';
    const weekOf = (day) => { const d = new Date(`${day}T12:00:00Z`); return new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * 86400000).toISOString().slice(0, 10); };
    const wk = new Map();
    for (const r of rides.filter((x) => x.status !== 'cancelled')) { const k = weekOf(r.day); const o = wk.get(k) || { week: k, rides: 0, spanish: 0 }; o.rides++; if (isEs(r)) o.spanish++; wk.set(k, o); }
    const esHours = Array.from({ length: 24 }, () => 0);
    for (const r of rides.filter(isEs)) esHours[hourOf(r.scheduled_at)]++;
    const kept = rides.filter((x) => x.status !== 'cancelled');
    const spanish = { rides: kept.length, spanish: kept.filter(isEs).length, weeks: [...wk.values()].sort((a, b) => b.week.localeCompare(a.week)),
      busiest_hours: esHours.map((n, h) => ({ hour: h, rides: n })).filter((x) => x.rides).sort((a, b) => b.rides - a.rides || a.hour - b.hour).slice(0, 3) };
    // Cities.
    const cities = group((r) => r.city || 'Unknown');
    // Advisor scheduling: what each advisor booked and how much notice they gave.
    const advisors = group((r) => r.advisor_name || (r.source === 'customer' ? 'Customer (online request)' : null));
    for (const a of advisors) {
      const mine = rides.filter((r) => (r.advisor_name || (r.source === 'customer' ? 'Customer (online request)' : null)) === a.name);
      const notice = mine.map((r) => Math.max(0, mins(r.created_at.replace(' ', 'T') + (r.created_at.includes('T') ? '' : 'Z'), r.scheduled_at)));
      a.avg_notice_min = notice.length ? Math.round(notice.reduce((n, x) => n + x, 0) / notice.length) : null;
      a.ahead_pct = notice.length ? Math.round((notice.filter((x) => x >= 30).length / notice.length) * 100) : null;
      a.customer_ready = mine.filter((r) => r.return_of).length;
    }
    const allGps = [...gpsDriver.values()].reduce((t, g) => ({ miles: t.miles + g.miles, s: t.s + g.moving_s }), { miles: 0, s: 0 });
    const reasons = new Map();
    for (const r of rides.filter((x) => x.status === 'cancelled')) {
      const k = (r.cancel_reason || 'No reason given').split(':')[0].trim();
      reasons.set(k, (reasons.get(k) || 0) + 1);
    }
    res.json({
      from, to, timezone: tz(), type, type_counts: typeCounts,
      totals: { ...summarize(rides), gps_miles: r1(allGps.miles), moving_min: Math.round(allGps.s / 60) },
      days,
      drivers: drivers.sort((a, b) => b.rides - a.rides || b.gps_miles - a.gps_miles),
      vehicles: vehicles.sort((a, b) => b.rides - a.rides || b.gps_miles - a.gps_miles), hours, spanish,
      totals_shifts: { shifts: shiftRows.length, on_shift_min: Math.round(shiftRows.reduce((n, s) => n + shiftMin(s), 0)) },
      advisors,
      cities: cities.sort((a, b) => b.rides - a.rides),
      cancel_reasons: [...reasons.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count),
    });
  });

}

module.exports = { mountReports };
