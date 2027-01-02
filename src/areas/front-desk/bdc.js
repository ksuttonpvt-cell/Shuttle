// returning customers, a customer's preferred driver, the BDC call list and numbers
// Part of the shuttle server: mounted from src/app.js with the helpers it uses.
const { MAX_REPORT_DAYS, daysBetween, realDay } = require('../../days');

function mountBdc(app, kit) {
  const {
    RIDE_SELECT, bad, db, getSettings, localDate, localMidnight, nextDay, now, push, q, quietly,
    requireRole, ridesChanged, tz, withLinks
  } = kit;

  // ---------- returning customers (faster booking) ----------
  // Type part of a phone number or name: past customers, their usual places and their last ride.
  // ---------- a customer's preferred driver (Settings → Drivers; off to start) ----------
  // Kept by the last 10 digits of their phone. When that driver is on shift and free, the
  // customer's rides are offered to them first.
  db.exec(`CREATE TABLE IF NOT EXISTS preferred_drivers (
    phone_tail TEXT PRIMARY KEY, driver_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, set_by TEXT, set_at TEXT NOT NULL)`);
  const prefTail = (p) => String(p || '').replace(/\D/g, '').slice(-10);
  const preferOn = () => getSettings().preferred_drivers === '1';
  function preferredOf(phone) {
    const t = prefTail(phone); if (!preferOn() || t.length < 7) return null;
    return q(`SELECT u.id, u.name FROM preferred_drivers p JOIN users u ON u.id = p.driver_id WHERE p.phone_tail = ? AND u.active = 1`).get(t) || null;
  }
  app.put('/api/customers/preferred', requireRole('advisor'), (req, res) => {
    if (!preferOn()) return bad(res, 'Preferred drivers are switched off (Settings → Drivers).');
    const t = prefTail((req.body || {}).phone);
    if (t.length < 7) return bad(res, 'This customer needs a phone number first.');
    const id = Number((req.body || {}).driver_id) || null;
    if (!id) { q('DELETE FROM preferred_drivers WHERE phone_tail = ?').run(t); return res.json({ prefers: null }); }
    const d = q(`SELECT u.id, u.name FROM users u WHERE u.id = ? AND u.active = 1 AND (u.role = 'driver' OR instr(',' || COALESCE(u.extra_roles, '') || ',', ',driver,') > 0)`).get(id);
    if (!d) return bad(res, 'Pick one of your drivers.');
    q('INSERT INTO preferred_drivers (phone_tail, driver_id, set_by, set_at) VALUES (?, ?, ?, ?) ON CONFLICT(phone_tail) DO UPDATE SET driver_id = excluded.driver_id, set_by = excluded.set_by, set_at = excluded.set_at').run(t, d.id, req.user.name, now());
    res.json({ prefers: { id: d.id, name: d.name } });
  });
  // Booked twice? Open rides of the same kind for the same phone within 2 hours of this time.
  app.get('/api/customers/clash', requireRole('advisor'), (req, res) => {
    const tail = String(req.query.phone || '').replace(/\D/g, '').slice(-10);
    const at = Date.parse(String(req.query.at || ''));
    const type = ['pickup', 'dropoff'].includes(req.query.type) ? req.query.type : null;
    if (tail.length < 7 || !Number.isFinite(at)) return res.json({ rides: [] });
    const rows = q(`SELECT id, type, customer_name, scheduled_at, status, customer_phone FROM rides WHERE status IN ('requested','assigned','en_route','onboard')
                    AND scheduled_at >= ? AND scheduled_at <= ? ${type ? 'AND type = ?' : ''}`)
      .all(new Date(at - 2 * 3600000).toISOString(), new Date(at + 2 * 3600000).toISOString(), ...(type ? [type] : []))
      .filter((r) => String(r.customer_phone || '').replace(/\D/g, '').slice(-10) === tail && r.id !== Number(req.query.id));
    res.json({ rides: rows.map((r) => ({ id: r.id, type: r.type, customer_name: r.customer_name, scheduled_at: r.scheduled_at, status: r.status })) });
  });

  app.get('/api/customers/lookup', requireRole('advisor'), (req, res) => {
    const raw = String(req.query.q || '').trim().slice(0, 60);
    const digits = raw.replace(/\D/g, '');
    const since = new Date(Date.now() - 2 * 365 * 86400000).toISOString();
    let rows;
    if (digits.length >= 4 && digits.length >= raw.replace(/[\s()+.-]/g, '').length - 1) {
      rows = q("SELECT * FROM rides WHERE created_at >= ? AND customer_phone IS NOT NULL AND customer_phone <> '' ORDER BY created_at DESC, id DESC LIMIT 4000").all(since)
        .filter((r) => String(r.customer_phone).replace(/\D/g, '').includes(digits));
    } else if (raw.length >= 2) {
      rows = q("SELECT * FROM rides WHERE created_at >= ? AND customer_name LIKE ? ESCAPE '\\' ORDER BY created_at DESC, id DESC LIMIT 400").all(since, `%${raw.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    } else return res.json({ customers: [] });
    const tail = (p) => String(p || '').replace(/\D/g, '').slice(-10);
    const groups = new Map();
    for (const r of rows) {
      const key = tail(r.customer_phone) || `name:${String(r.customer_name).toLowerCase().trim()}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    }
    const customers = [...groups.values()].slice(0, 8).map((list) => {
      const last = list[0]; // newest first
      const places = new Map();
      for (const r of list) {
        const k = String(r.address || '').toLowerCase().trim(); if (!k) continue;
        const p = places.get(k) || { address: r.address, lat: r.lat, lng: r.lng, n: 0 };
        p.n++; if (p.lat == null && r.lat != null) { p.lat = r.lat; p.lng = r.lng; }
        places.set(k, p);
      }
      const people = list.map((r) => r.passengers || 1).sort((a, b) => list.filter((x) => x.passengers === b).length - list.filter((x) => x.passengers === a).length)[0] || 1;
      return {
        name: last.customer_name, phone: last.customer_phone || '', email: last.customer_email || '', rides: list.length, last_at: last.scheduled_at,
        passengers: people, places: [...places.values()].sort((a, b) => b.n - a.n).slice(0, 3),
        lang: last.lang === 'es' ? 'es' : 'en', // the language of their last ride's texts: a new booking starts with it
        no_shows: list.filter((r) => r.status === 'cancelled' && /no-show/i.test(r.cancel_reason || '') && Date.parse(r.cancelled_at || r.scheduled_at) >= Date.now() - 60 * 86400000).length,
        prefers: preferredOf(last.customer_phone),
        reach_by: list.map((r) => r.reach_by).find(Boolean) || null,
        // "This will be their 10th ride!" (setting, off to start): the desk can say thanks.
        milestone: (() => { if (getSettings().customer_milestones !== '1') return null; const n = list.filter((r) => r.status === 'completed').length + 1; return [10, 25, 50, 100, 250, 500].includes(n) ? n : null; })(),
        last: { type: last.type, address: last.address, lat: last.lat, lng: last.lng, passengers: last.passengers || 1, notes: last.notes && !/^\[/.test(last.notes) ? last.notes : '' },
      };
    });
    res.json({ customers });
  });

  // ---------- BDC: the call list and the call helper ----------
  // Mark how the confirm call went: confirmed, left a message, no answer (or clear it).
  app.post('/api/rides/:id/confirm', requireRole('advisor'), (req, res) => {
    const ride = q('SELECT * FROM rides WHERE id = ?').get(Number(req.params.id)); if (!ride) return bad(res, 'Ride not found.', 404);
    const state = String((req.body || {}).state || '');
    if (!['confirmed', 'left_message', 'no_answer', 'clear'].includes(state)) return bad(res, 'Pick Confirmed, Left message or No answer.');
    if (state === 'clear') q('UPDATE rides SET confirm = NULL, confirm_at = NULL, confirm_by = NULL, updated_at = ? WHERE id = ?').run(now(), ride.id);
    else q('UPDATE rides SET confirm = ?, confirm_at = ?, confirm_by = ?, updated_at = ? WHERE id = ?').run(state, now(), req.user.id, now(), ride.id);
    ridesChanged();
    res.json({ ride: withLinks(req, q(`${RIDE_SELECT} WHERE r.id = ?`).get(ride.id)) });
  });
  // On the phone with a customer the driver is waiting for: "they're coming out" / "5 more minutes".
  app.post('/api/rides/:id/reply', requireRole('advisor'), (req, res) => {
    const ride = q('SELECT * FROM rides WHERE id = ?').get(Number(req.params.id)); if (!ride) return bad(res, 'Ride not found.', 404);
    const reply = String((req.body || {}).reply || '');
    if (!['coming', 'five_minutes'].includes(reply)) return bad(res, 'Pick coming or five minutes.');
    if (!ride.arrived_at || !['assigned', 'en_route'].includes(ride.status)) return bad(res, 'The driver isn’t there yet.', 409);
    q('UPDATE rides SET customer_reply = ?, customer_reply_at = ?, updated_at = ? WHERE id = ?').run(reply, now(), now(), ride.id);
    if (ride.driver_id) quietly(push.notifyUsers([ride.driver_id], { title: `${ride.customer_name.split(' ')[0]}: ${reply === 'coming' ? 'coming out now' : 'needs 5 more minutes'}`, body: `Told the ${req.user.team === 'bdc' ? 'BDC' : 'desk'} on the phone`, tag: `reply-${ride.id}`, url: '/driver', kind: 'customer' }));
    ridesChanged();
    res.json({ ok: true });
  });

  // ---------- BDC numbers ----------
  // Per BDC person and per day: rides booked, confirm calls made and confirmed, and how confirmed
  // rides went (no-shows) next to unconfirmed ones.
  app.get('/api/bdc/stats', requireRole('advisor'), (req, res) => {
    const isDay = (d) => !!realDay(d);
    const to = isDay(req.query.to) ? req.query.to : localDate(now());
    let from = isDay(req.query.from) ? req.query.from : localDate(new Date(Date.now() - 13 * 86400000).toISOString());
    if (from > to) from = to;
    if (daysBetween(from, to) > MAX_REPORT_DAYS) return bad(res, 'Pick up to a year at a time.');
    const lo = localMidnight(from, tz()).toISOString(); const hi = localMidnight(nextDay(to), tz()).toISOString();
    const people = q("SELECT id, name, team, role FROM users WHERE active = 1 AND (team = 'bdc' OR role = 'admin' OR role = 'advisor')").all();
    const name = new Map(people.map((p) => [p.id, p.name]));
    const booked = q('SELECT id, booked_by, advisor_id, created_at FROM rides WHERE created_at >= ? AND created_at < ? AND source = \'advisor\'').all(lo, hi);
    const calls = q('SELECT id, confirm, confirm_by, confirm_at, status, cancel_reason, scheduled_at FROM rides WHERE confirm_at >= ? AND confirm_at < ?').all(lo, hi);
    const ran = q("SELECT confirm, status, cancel_reason FROM rides WHERE scheduled_at >= ? AND scheduled_at < ? AND status IN ('completed','cancelled')").all(lo, hi);
    const noShow = (r) => r.status === 'cancelled' && /no-show/i.test(r.cancel_reason || '');
    const dayOf = (iso) => localDate(iso);
    const byPerson = new Map(); const byDay = new Map();
    const P = (id) => { if (!byPerson.has(id)) byPerson.set(id, { id, name: id ? (name.get(id) || 'Former staff') : 'Customer (texted YES)', booked: 0, calls: 0, confirmed: 0, left_message: 0, no_answer: 0 }); return byPerson.get(id); };
    const D = (d) => { if (!byDay.has(d)) byDay.set(d, { day: d, booked: 0, calls: 0, confirmed: 0 }); return byDay.get(d); };
    for (const r of booked) { const who = r.booked_by || r.advisor_id; P(who).booked++; D(dayOf(r.created_at)).booked++; }
    for (const r of calls) { const p = P(r.confirm_by || 0); p.calls++; p[r.confirm]++; const d = D(dayOf(r.confirm_at)); d.calls++; if (r.confirm === 'confirmed') d.confirmed++; }
    const conf = ran.filter((r) => r.confirm === 'confirmed'); const unconf = ran.filter((r) => r.confirm !== 'confirmed');
    const people_ = [...byPerson.values()].filter((p) => p.booked || p.calls).sort((a, b) => (b.booked + b.calls) - (a.booked + a.calls));
    const days = []; for (let d = from; d <= to; d = nextDay(d)) days.push(byDay.get(d) || { day: d, booked: 0, calls: 0, confirmed: 0 });
    const out = {
      from, to, people: people_, days,
      totals: { booked: booked.length, calls: calls.length, confirmed: calls.filter((r) => r.confirm === 'confirmed').length,
        confirmed_rides: conf.length, confirmed_no_shows: conf.filter(noShow).length, other_rides: unconf.length, other_no_shows: unconf.filter(noShow).length },
    };
    if (req.query.csv) {
      const cell = (v) => `"${String(v ?? '').replace(/"/g, '""').replace(/^([=+\-@])/, "'$1")}"`;
      const rows = req.query.csv === 'days' ? [['Day', 'Rides booked', 'Confirm calls', 'Confirmed'], ...days.map((d) => [d.day, d.booked, d.calls, d.confirmed])]
        : [['Person', 'Rides booked', 'Confirm calls', 'Confirmed', 'Left message', 'No answer'], ...people_.map((p) => [p.name, p.booked, p.calls, p.confirmed, p.left_message, p.no_answer])];
      return res.type('text/csv').set('Content-Disposition', `attachment; filename="bdc-${req.query.csv === 'days' ? 'days' : 'people'}-${from}-to-${to}.csv"`).send(rows.map((r) => r.map(cell).join(',')).join('\r\n'));
    }
    res.json(out);
  });

  return { preferredOf };
}

module.exports = { mountBdc };
