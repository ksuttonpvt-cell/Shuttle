// warranty claims, the ride log, and customer texting (admin)
// Part of the shuttle server: mounted from src/app.js with the helpers it uses.
const { MAX_REPORT_DAYS, daysBetween, realDay } = require('../../days');
const { toE164 } = require('../../sms');

function mountExports(app, kit) {
  const {
    RIDE_SELECT, bad, getSettings, localDate, now, placeWord, q, requireRole, sms, smsLog, tz
  } = kit;

  // ---------- warranty shuttle claims: finished rides with an RO number, one line each way ----------
  // Some automakers pay back shuttle or rideshare rides on warranty repairs; this is the list to file from.
  app.get('/api/reports/warranty.csv', requireRole('admin'), (req, res) => {
    const isDay = (d) => !!realDay(d);
    const to = isDay(req.query.to) ? req.query.to : localDate(now());
    const from = isDay(req.query.from) ? req.query.from : `${to.slice(0, 7)}-01`;
    if (from > to) return bad(res, 'The start date is after the end date.');
    if (daysBetween(from, to) > MAX_REPORT_DAYS) return bad(res, 'Pick up to a year at a time.');
    const lo = new Date(new Date(from + 'T00:00:00Z').getTime() - 86400000).toISOString();
    const hi = new Date(new Date(to + 'T00:00:00Z').getTime() + 2 * 86400000).toISOString();
    const rows = q(`${RIDE_SELECT} WHERE r.status = 'completed' AND r.ro_number IS NOT NULL AND r.ro_number <> '' AND r.scheduled_at >= ? AND r.scheduled_at < ? ORDER BY r.ro_number, r.scheduled_at`).all(lo, hi)
      .filter((r) => { const d = localDate(r.scheduled_at); return d >= from && d <= to; });
    const cell = (v) => `"${String(v ?? '').replace(/"/g, '""').replace(/^([=+\-@\t\r])/, "'$1")}"`;
    const time = (iso) => new Date(iso).toLocaleTimeString('en-US', { timeZone: tz(), hour: 'numeric', minute: '2-digit' });
    const out = [['RO number', 'Date', 'Time', 'Trip', 'Customer', 'How', 'Driver', 'Vehicle', 'Miles one way (est.)', 'Rideshare fare'],
      ...rows.map((r) => [r.ro_number, localDate(r.scheduled_at), time(r.scheduled_at), r.type === 'pickup' ? 'To the ' + placeWord() : 'From the ' + placeWord(), r.customer_name,
        r.rideshare ? ({ uber: 'Uber', lyft: 'Lyft', taxi: 'Taxi' }[r.rideshare] || 'Rideshare') : 'Shuttle', r.driver_name || '', r.vehicle_name || '',
        r.est_miles != null ? Math.round(r.est_miles / 2 * 10) / 10 : '', r.rideshare_cost != null ? r.rideshare_cost.toFixed(2) : ''])];
    res.type('text/csv').set('Content-Disposition', `attachment; filename="warranty-shuttle-${from}-to-${to}.csv"`).send(out.map((r) => r.map(cell).join(',')).join('\r\n'));
  });

  // ---------- ride log: every ride, with its times (Reports → Ride log, and CSV) ----------
  app.get('/api/reports/rides', requireRole('admin'), (req, res) => {
    const isDay = (d) => !!realDay(d);
    const to = isDay(req.query.to) ? req.query.to : localDate(now());
    const from = isDay(req.query.from) ? req.query.from : to;
    if (from > to) return bad(res, 'The start date is after the end date.');
    if (daysBetween(from, to) > MAX_REPORT_DAYS) return bad(res, 'Pick up to a year at a time.');
    const lo = new Date(new Date(from + 'T00:00:00Z').getTime() - 86400000).toISOString();
    const hi = new Date(new Date(to + 'T00:00:00Z').getTime() + 2 * 86400000).toISOString();
    const type = ['pickup', 'dropoff'].includes(req.query.type) ? req.query.type : null;
    const m = (a, b) => (a && b ? Math.round(((new Date(b) - new Date(a)) / 60000) * 10) / 10 : null);
    const at = (iso) => (iso ? new Date(iso).toLocaleString('en-US', { timeZone: tz(), hour: 'numeric', minute: '2-digit' }) : '');
    const created = (r) => (r.created_at ? r.created_at.replace(' ', 'T') + (r.created_at.includes('T') ? '' : 'Z') : null);
    const rows = q(`${RIDE_SELECT} WHERE r.scheduled_at >= ? AND r.scheduled_at < ? ORDER BY r.scheduled_at`).all(lo, hi)
      .filter((r) => { const d = localDate(r.scheduled_at); return d >= from && d <= to && (!type || r.type === type); })
      .map((r) => ({
        id: r.id, day: localDate(r.scheduled_at), scheduled: at(r.scheduled_at), type: r.type === 'pickup' ? 'Pick up' : 'Drop off', status: r.status,
        customer: r.customer_name, city: r.city || '', passengers: r.passengers, driver: r.driver_name || '', vehicle: r.vehicle_name || '',
        advisor: r.advisor_name || (r.source === 'customer' ? 'Online request' : ''), booked_by: r.booked_by_name || '',
        booked: at(created(r)), on_the_way: at(r.en_route_at), arrived: at(r.arrived_at), on_board: at(r.onboard_at), done: at(r.completed_at),
        notice_min: m(created(r), r.scheduled_at), to_pickup_min: r.type === 'pickup' ? m(r.en_route_at, r.arrived_at || r.onboard_at) : null,
        waited_at_pickup_min: m(r.arrived_at, r.onboard_at), ride_min: m(r.onboard_at, r.completed_at),
        late_min: r.onboard_at ? Math.max(0, m(r.scheduled_at, r.onboard_at)) : null, est_miles: r.est_miles != null ? Math.round(r.est_miles * 10) / 10 : null,
        customer_reply: r.customer_reply || '', cancel_reason: r.cancel_reason || '', urgent: r.priority === 'urgent' ? 'yes' : '',
      }));
    if (req.query.format === 'csv') {
      const cols = [['day', 'Day'], ['scheduled', 'Time'], ['type', 'Type'], ['status', 'Status'], ['urgent', 'Urgent'], ['customer', 'Customer'], ['city', 'City'], ['passengers', 'People'],
        ['driver', 'Driver'], ['vehicle', 'Vehicle'], ['advisor', 'Front desk'], ['booked_by', 'Booked by'], ['booked', 'Booked at'], ['on_the_way', 'On the way'], ['arrived', 'Driver arrived'],
        ['on_board', 'On board'], ['done', 'Done'], ['notice_min', 'Notice (min)'], ['to_pickup_min', 'Drive to pick up (min)'], ['waited_at_pickup_min', 'Wait at pick up (min)'],
        ['ride_min', 'Ride (min)'], ['late_min', 'Late (min)'], ['est_miles', 'Ride miles (est.)'], ['customer_reply', 'Customer answer'], ['cancel_reason', 'Cancel reason']];
      // Names and notes come from customers too: text starting with = + - @ is kept as text, not
      // run as a spreadsheet formula. (Numbers, like minutes early, stay numbers.)
      const cell = (v) => (typeof v === 'number' ? String(v) : `"${String(v ?? '').replace(/"/g, '""').replace(/^([=+\-@\t\r])/, "'$1")}"`);
      const csv = [cols.map(([, l]) => cell(l)).join(','), ...rows.map((r) => cols.map(([k]) => cell(r[k])).join(','))].join('\r\n');
      return res.type('text/csv').set('Content-Disposition', `attachment; filename="shuttle-ride-log-${from}-to-${to}.csv"`).send(csv);
    }
    res.json({ from, to, rides: rows });
  });

  // ---------- customer texting (admin) ----------
  app.get('/api/sms', requireRole('admin'), (req, res) => {
    res.json({
      configured: sms.configured, from: sms.from || null,
      log: q(`SELECT l.*, r.customer_name FROM sms_log l LEFT JOIN rides r ON r.id = l.ride_id ORDER BY l.id DESC LIMIT 25`).all(),
    });
  });
  app.post('/api/sms/test', requireRole('admin'), async (req, res) => {
    if (!sms.configured) return bad(res, 'Set up the dealership number first (Manager → Phone & email).');
    const to = toE164(req.body.to);
    if (!to) return bad(res, 'Enter a valid mobile number.');
    const body = `Test message from the ${getSettings().dealer_name} shuttle website. Customer texts are working.`;
    try { await sms.send(to, body); smsLog(null, 'test', to, body, 'sent'); res.json({ ok: true }); }
    catch (e) { smsLog(null, 'test', to, body, 'failed', e.message); bad(res, `The phone service said: ${e.message}`, 502); }
  });

}

module.exports = { mountExports };
