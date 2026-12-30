// rides: the list, booking, changes, and the shared ride lists
// Part of the shuttle server: mounted from src/app.js with the helpers it uses.
const { cityOf, estimatedRideMiles } = require('../../places');
const { rankRides } = require('../../priority');
const { realDay } = require('../../days');
const { toE164 } = require('../../sms');

function mountRides(app, kit) {
  const {
    IS_ADVISOR, OPEN_STATUSES, RIDE_SELECT, atomic, bad, baseUrl, bookReturn, canAct, contactPhone,
    dealerOrigin, digits10, dropoffWait, featureOn, fmtWhen, getSettings, keepDays, live, localDate,
    localMidnight, milesFromDealer, newTrackCode, nextDay, notifyCustomer, now, num, phonePolicy,
    placeWord, push, pushNewRide, q, quietly, requireRole, rideLine, ridesChanged, ridesVersion,
    scheduleOfferSweep, serviceRadius, sms, smsLog, smsMessage, str, tz, withLinks, withReach
  } = kit; // ridesVersion: read through a function (it is set later or can change)

  // ---------- rides ----------
  // byAdmin: admins may book outside the service area.
  function cleanRide(b, existing = {}, { byAdmin = false, forCustomer = false } = {}) {
    const r = { ...existing };
    const set = (k, v) => { if (b[k] !== undefined) r[k] = v; };
    set('type', b.type);
    set('customer_name', str(b.customer_name, 120));
    set('customer_phone', str(b.customer_phone, 40));
    set('customer_email', str(b.customer_email, 200));
    set('address', str(b.address, 300));
    set('lat', num(b.lat));
    set('lng', num(b.lng));
    set('priority', b.priority);
    set('passengers', num(b.passengers));
    set('customer_vehicle', str(b.customer_vehicle, 120));
    set('notes', str(b.notes, 1000));
    if (!forCustomer && getSettings().ro_numbers === '1') set('ro_number', str(b.ro_number, 30) || null);
    // Accessible van, flight number and bags: only when those parts are switched on.
    if (featureOn('accessible')) set('accessible', b.accessible === true || b.accessible === 1 || b.accessible === '1' || b.accessible === 'on' ? 1 : 0);
    if (featureOn('flights')) set('flight', (str(b.flight, 12) || '').toUpperCase().replace(/[^A-Z0-9 ]/g, '').replace(/\s+/g, ' ').trim() || null);
    if (featureOn('repeats') || featureOn('flights')) { if (b.bags !== undefined) { const n = Math.round(num(b.bags) ?? -1); r.bags = n >= 0 ? Math.min(n, 60) : null; } }
    if (b.lang !== undefined) r.lang = b.lang === 'es' ? 'es' : null;
    // How the customer would like to be reached: by text or by a call (empty: either).
    if (b.reach_by !== undefined) r.reach_by = ['text', 'call'].includes(b.reach_by) ? b.reach_by : null;
    // What a customer sees comes back in their language (the desks always get English).
    const T = (en, es) => (forCustomer && b.lang === 'es' ? es : en);
    const placeEs = () => (placeWord() === 'dealership' ? 'concesionario' : placeWord());
    // Customers type their own number and email: make sure the driver can really reach them.
    if (forCustomer) {
      const es = b.lang === 'es';
      if (b.customer_phone !== undefined && r.customer_phone && !toE164(r.customer_phone)) return { error: es ? 'Escriba su número de celular completo, con código de área.' : 'Please enter your full mobile number, with area code.' };
      if (b.customer_email !== undefined && r.customer_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.customer_email)) return { error: es ? 'Ese correo no parece correcto. Revíselo o déjelo en blanco.' : 'That email doesn’t look right. Check it, or leave it blank.' };
    }
    set('urgent_reason', str(b.urgent_reason, 300));
    if (b.scheduled_at !== undefined) {
      const d = new Date(b.scheduled_at);
      if (Number.isNaN(d.getTime())) return { error: T('Pick a valid date and time.', 'Elija una fecha y hora válidas.') };
      // A new time has to be a real one: not long gone (a typo like 1970), not years away.
      // Managers can log a ride after the fact (up to a year back); the desks, up to a day.
      if (d.toISOString() !== existing.scheduled_at) {
        // A customer books from now on (a few minutes back is "as soon as possible").
        if (forCustomer && d < Date.now() - 15 * 60000) return { error: b.lang === 'es' ? 'Esa hora ya pasó. Elija una hora a partir de ahora.' : 'That time has already passed. Pick a time from now on.' };
        if (!byAdmin && d < Date.now() - 24 * 3600e3) return { error: 'That time is more than a day ago. Pick today or later.' };
        if (d < Date.now() - 400 * 24 * 3600e3) return { error: 'That time is more than a year ago. Check the date.' };
        if (d > Date.now() + 400 * 24 * 3600e3) return { error: 'That time is more than a year away. Check the date.' };
      }
      r.scheduled_at = d.toISOString();
    }
    // A place on the map needs both numbers, and real ones (a bad one hides every van on the map).
    if ((r.lat == null) !== (r.lng == null)) { r.lat = null; r.lng = null; }
    if (r.lat != null && !(Number.isFinite(r.lat) && Number.isFinite(r.lng) && Math.abs(r.lat) <= 90 && Math.abs(r.lng) <= 180)) {
      return { error: T('That location isn’t a real place on the map. Pick the address again.', 'Esa ubicación no es un lugar real en el mapa. Elija la dirección otra vez.') };
    }
    if (!['pickup', 'dropoff'].includes(r.type)) return { error: T('Choose pick up or drop off.', 'Elija si lo recogemos o lo llevamos.') };
    if (!r.customer_name) return { error: T('Customer name is required.', 'Escriba su nombre.') };
    if (!r.address) return { error: T('Address is required.', 'Escriba su dirección.') };
    if (!r.scheduled_at) return { error: T('Pick a date and time.', 'Elija una fecha y hora.') };
    r.priority = r.priority === 'urgent' ? 'urgent' : 'normal';
    // Urgent needs a reason, so everyone knows why it jumped the line.
    if (r.priority === 'urgent' && !r.urgent_reason) return { error: 'Give a reason for making this ride urgent.' };
    if (r.priority !== 'urgent') r.urgent_reason = null;
    r.passengers = Math.min(Math.max(r.passengers || 1, 1), 15);
    r.accessible = r.accessible ? 1 : 0;
    // Drop offs wait a set time after booking (unless urgent). Only checked when the time,
    // type or urgency is being set, so editing notes on an older ride doesn't move it.
    let adjusted = null;
    const wait = dropoffWait();
    const timing = !existing.id || r.scheduled_at !== existing.scheduled_at || r.type !== existing.type || r.priority !== existing.priority;
    if (timing && wait > 0 && r.type === 'dropoff' && r.priority !== 'urgent') {
      const earliest = new Date(Date.now() + wait * 60000);
      if (new Date(r.scheduled_at) < new Date(earliest.getTime() - 60000)) {
        earliest.setSeconds(0, 0);
        r.scheduled_at = earliest.toISOString(); adjusted = r.scheduled_at;
      }
    }
    // Service area: refuse a new or moved location that's too far from the dealership.
    const moved = r.lat != null && r.lng != null && (r.lat !== existing.lat || r.lng !== existing.lng);
    const radius = serviceRadius();
    if (moved && radius > 0 && !byAdmin) {
      const mi = milesFromDealer(r.lat, r.lng);
      if (mi > radius) {
        const phone = contactPhone();
        return { error: T(`That address is ${mi.toFixed(1)} miles from the ${placeWord()}. The shuttle only goes up to ${radius} miles. ${
          forCustomer ? `Please call the service department${phone ? ` at ${phone}` : ''} and we'll help you make other arrangements.` : '(A manager can book it if needed.)'}`,
        `Esa dirección está a ${mi.toFixed(1)} millas del ${placeEs()}. El shuttle llega hasta ${radius} millas. Llame al departamento de servicio${phone ? ` al ${phone}` : ''} y le ayudaremos con otra opción.`) };
      }
    }
    return { r, adjusted };
  }

  const RIDE_FIELDS = ['type', 'customer_name', 'customer_phone', 'customer_email', 'address', 'lat', 'lng',
    'scheduled_at', 'priority', 'urgent_reason', 'passengers', 'customer_vehicle', 'notes', 'lang', 'ro_number', 'accessible', 'flight', 'bags', 'reach_by'];

  // City and estimated miles for reports (kept when customer details are cleared).
  function stampPlace(id) {
    const r = q('SELECT id, address, lat, lng FROM rides WHERE id = ?').get(id);
    if (!r || r.address === '(cleared)') return;
    q('UPDATE rides SET city = ?, est_miles = ? WHERE id = ?').run(cityOf(r.address, r.lat, r.lng), estimatedRideMiles(dealerOrigin(), r.lat, r.lng), r.id);
  }
  // Rides from before this update get theirs now.
  for (const r of q("SELECT id FROM rides WHERE city IS NULL AND est_miles IS NULL AND address <> '(cleared)'").all()) stampPlace(r.id);

  function insertRide(r, extra) {
    const cols = [...RIDE_FIELDS, 'status', 'source', 'advisor_id', 'booked_by', 'track_token', 'return_of'];
    const vals = [...RIDE_FIELDS.map((f) => r[f] ?? null), extra.status || 'requested', extra.source, extra.advisor_id ?? null, extra.booked_by ?? null, newTrackCode(), extra.return_of ?? null];
    const res = q(`INSERT INTO rides (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...vals);
    stampPlace(res.lastInsertRowid);
    return q(`${RIDE_SELECT} WHERE r.id = ?`).get(res.lastInsertRowid);
  }

  // Many screens ask for the same ride list. Build it once per change and share it:
  // anything that changes rides bumps ridesVersion (see the update middleware), and a
  // copy is never more than 5 seconds old.
  const shared = new Map();
  function sharedRows(key, build) {
    const hit = shared.get(key);
    if (hit && hit.version === ridesVersion() && Date.now() - hit.at < 5000) return hit.rows;
    const rows = build();
    shared.set(key, { version: ridesVersion(), at: Date.now(), rows });
    if (shared.size > 50) shared.delete(shared.keys().next().value);
    return rows;
  }
  // Queue positions for customers' tracking pages, from the shared open list.
  function queuePositions() {
    return sharedRows('positions', () => {
      const open = q(`${RIDE_SELECT} WHERE r.status IN ('requested','assigned','en_route','onboard') ORDER BY r.scheduled_at LIMIT 500`).all();
      return new Map(rankRides(open, dealerOrigin()).map((r) => [r.id, r.rank]));
    });
  }

  // Notes drivers were given at the same address before ("Gate code 4411, use the back door"):
  // up to two, newest first, on rides still to do. Notes the system wrote ([Repeat]...) are left out.
  const placeKey = (a) => String(a || '').toLowerCase().replace(/\s+/g, ' ').trim();
  function withPlaceNotes(rides) {
    const todo = rides.filter((r) => OPEN_STATUSES.includes(r.status) && placeKey(r.address));
    if (!todo.length) return rides;
    const keys = [...new Set(todo.map((r) => placeKey(r.address)))].slice(0, 200);
    const past = q(`SELECT id, address, notes FROM rides WHERE lower(trim(address)) IN (${keys.map(() => '?').join(',')})
                    AND notes IS NOT NULL AND trim(notes) <> '' AND notes NOT LIKE '[%' ORDER BY scheduled_at DESC LIMIT 400`).all(...keys);
    const byKey = new Map();
    for (const x of past) { const k = placeKey(x.address); if (!byKey.has(k)) byKey.set(k, []); byKey.get(k).push(x); }
    return rides.map((r) => {
      if (!OPEN_STATUSES.includes(r.status)) return r;
      const mine = String(r.notes || '').trim().toLowerCase(); const seen = new Set([mine]); const out = [];
      for (const x of byKey.get(placeKey(r.address)) || []) {
        const t = String(x.notes).trim(); const k = t.toLowerCase();
        if (x.id === r.id || seen.has(k) || mine.includes(k)) continue;
        seen.add(k); out.push(t.slice(0, 200)); if (out.length >= 2) break;
      }
      return out.length ? { ...r, place_notes: out } : r;
    });
  }
  app.get('/api/rides', requireRole(), (req, res) => {
    const where = []; const args = [];
    const scope = req.query.scope || 'open';
    if (scope === 'open') where.push(`r.status IN (${OPEN_STATUSES.map(() => '?').join(',')})`), args.push(...OPEN_STATUSES);
    else if (scope === 'today') {
      const start = localMidnight(localDate(now()), tz());
      where.push('(r.scheduled_at >= ? OR r.cancelled_at >= ? OR r.completed_at >= ? OR r.status IN (\'requested\',\'assigned\',\'en_route\',\'onboard\'))');
      args.push(start.toISOString(), start.toISOString(), start.toISOString());
    }
    else if (scope === 'upcoming') { // booked for after today
      const end = localMidnight(nextDay(localDate(now())), tz());
      where.push(`r.status IN (${OPEN_STATUSES.map(() => '?').join(',')}) AND r.scheduled_at >= ?`); args.push(...OPEN_STATUSES, end.toISOString());
    } else if (scope === 'day') { // one day's rides (the BDC call list), every status
      const day = realDay(req.query.date) || nextDay(localDate(now()));
      where.push('r.scheduled_at >= ? AND r.scheduled_at < ?'); args.push(localMidnight(day, tz()).toISOString(), localMidnight(nextDay(day), tz()).toISOString());
    } else if (scope === 'recent') { // finished in the last 3 days
      where.push("r.status IN ('completed','cancelled') AND COALESCE(r.completed_at, r.cancelled_at, r.updated_at) >= ?");
      args.push(new Date(Date.now() - 3 * 86400000).toISOString());
    } else if (scope === 'search') { // a customer on the phone: name or phone (last 30 days, or as long as customer info is kept, and ahead)
      const text = String(req.query.q || '').trim().slice(0, 60);
      if (text.length < 2) return res.json({ rides: [], queue: [] });
      const digits = text.replace(/\D/g, '');
      const like = `%${text.replace(/[%_]/g, '')}%`;
      where.push(`(r.customer_name LIKE ?${digits.length >= 3 ? " OR REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(r.customer_phone,'-',''),' ',''),'(',''),')',''),'.',''),'+','') LIKE ?" : ''}) AND r.scheduled_at >= ? AND r.cleared_at IS NULL`);
      args.push(like, ...(digits.length >= 3 ? [`%${digits}%`] : []), new Date(Date.now() - Math.max(30, keepDays()) * 86400000).toISOString());
    }
    if ((req.query.mine === '1' && req.user.role === 'advisor') || req.query.mine === 'advisor') { where.push('r.advisor_id = ?'); args.push(req.user.id); }
    if ((req.query.mine === '1' && req.user.role === 'driver') || req.query.mine === 'driver') { where.push('r.driver_id = ?'); args.push(req.user.id); }
    const sql = `${RIDE_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY r.scheduled_at LIMIT 500`;
    const key = `${sql}|${args.join('|')}`;
    const base = baseUrl(req);
    // Rank from the driver's live position if we have it, else from the dealership.
    let origin = null;
    if ((req.user.role === 'driver' || (canAct(req.user, 'driver') && req.user.on_duty)) && req.user.last_lat != null) origin = { lat: req.user.last_lat, lng: req.user.last_lng };
    const build = () => {
      const rides = withPlaceNotes(sharedRows(key, () => q(sql).all(...args)).map((r) => withReach({ ...r, track_url: `${base}/t/${r.track_token}` })));
      const ranked = rankRides(rides, origin || dealerOrigin());
      const rankById = new Map(ranked.map((r) => [r.id, r]));
      return JSON.stringify({ rides: rides.map((r) => rankById.get(r.id) || r), queue: ranked.map((r) => r.id) });
    };
    // Everyone ranked from the dealership gets the very same answer: send one finished copy.
    const body = origin ? build() : sharedRows(`json|${base}|${key}`, build);
    res.type('json').send(body);
  });

  app.get('/api/rides/:id', requireRole(), (req, res) => {
    const ride = q(`${RIDE_SELECT} WHERE r.id = ?`).get(Number(req.params.id));
    if (!ride) return bad(res, 'Ride not found.', 404);
    res.json({ ride: withLinks(req, ride) });
  });

  // Service advisors a ride can belong to (not the BDC team), for the BDC booking form.
  const serviceAdvisor = (id) => (id ? q(`SELECT id, name FROM users WHERE id = ? AND active = 1 AND (${IS_ADVISOR()} OR role = 'admin')`).get(id) : null);
  app.get('/api/advisors', requireRole('advisor'), (req, res) => {
    res.json({ advisors: q(`SELECT id, name FROM users WHERE active = 1 AND ${IS_ADVISOR()} ORDER BY name`).all() });
  });
  // Tell an advisor a ride was booked for them (or moved to them) by someone else: a phone
  // notification and, if their page is open, a pop-up.
  function tellAdvisor(advisorId, ride, by, how) {
    const what = `${ride.customer_name} · ${fmtWhen(ride.scheduled_at)}`;
    const who = `${by.name.split(' ')[0]}${by.team === 'bdc' ? ' (BDC)' : ''}`;
    const title = how === 'moved' ? `📋 ${who} gave you a ${ride.type === 'pickup' ? 'pick up' : 'drop off'}` : `📞 ${who} booked a ${ride.type === 'pickup' ? 'pick up' : 'drop off'} for you`;
    quietly(push.notifyUsers([advisorId], { title, body: `${ride.customer_name} · ${fmtWhen(ride.scheduled_at)}`, tag: `ride-${ride.id}`, url: '/advisor' }));
    live.send('foryou', { ride_id: ride.id, title, what }, { userId: advisorId });
  }

  app.post('/api/rides', requireRole('advisor'), atomic((req, res) => {
    const { r, error, adjusted } = cleanRide(req.body, {}, { byAdmin: req.user.role === 'admin' });
    if (error) return bad(res, error);
    // The ride back remembers the ride it returns from: "Customer ready" (a drop off home after a
    // pick up) and "Car ready" (a pick up to bring them back after a drop off).
    let returnOf = null;
    if (req.body.return_of != null) {
      const from = q('SELECT id, type, lang FROM rides WHERE id = ?').get(num(req.body.return_of));
      if (!from) return bad(res, 'That ride was not found.');
      if (req.body.lang === undefined) r.lang = from.lang || null; // the ride back speaks the same language
      if (from.type === r.type) return bad(res, from.type === 'pickup' ? 'The ride back from a pick up is a drop off.' : 'The ride back from a drop off is a pick up.');
      const existing = q("SELECT id FROM rides WHERE return_of = ? AND status <> 'cancelled'").get(from.id);
      if (existing) return bad(res, from.type === 'pickup' ? 'A drop off is already booked for this customer.' : 'A pick up is already booked to bring this customer back.');
      returnOf = from.id;
    }
    // Whose customer it is: the person booking, or (BDC) the advisor they picked.
    let advisorId = req.user.id;
    if (req.body.advisor_id != null && req.body.advisor_id !== '') {
      const a = serviceAdvisor(num(req.body.advisor_id));
      if (!a) return bad(res, 'Pick a service advisor from the list.');
      advisorId = a.id;
    } else if (req.user.team === 'bdc') return bad(res, 'Pick the service advisor this customer is with.');
    if (featureOn('returns') && req.body.return_at && returnOf == null) {
      const at = new Date(String(req.body.return_at));
      if (Number.isNaN(at.getTime()) || at <= new Date(r.scheduled_at)) return bad(res, 'The ride back has to be after the first ride.');
      if (at > Date.now() + 400 * 86400000) return bad(res, 'That ride back is more than a year away. Check the date.');
    }
    const ride = insertRide(r, { source: 'advisor', advisor_id: advisorId, booked_by: advisorId === req.user.id ? null : req.user.id, return_of: returnOf });
    const back = returnOf == null ? bookReturn(ride, req.body, { source: 'advisor', advisor_id: advisorId, booked_by: advisorId === req.user.id ? null : req.user.id }) : { ride: null };
    if (back.ride) pushNewRide(back.ride.id);
    // "Car ready": text them that their car is done and the shuttle is coming (instead of the usual booking text).
    let carReady = null;
    if (req.body.car_ready_text && returnOf && r.type === 'pickup') carReady = textCarReady(ride.id, baseUrl(req));
    else notifyCustomer(ride.id, 'booked', baseUrl(req));
    pushNewRide(ride.id);
    if (advisorId !== req.user.id) tellAdvisor(advisorId, ride, req.user, 'booked');
    res.status(201).json({ ride: withLinks(req, ride), adjusted_to: adjusted, wait_min: adjusted ? dropoffWait() : 0, car_ready_text: carReady, return_ride: back.ride ? withLinks(req, back.ride) : null, ...(back.error ? { return_error: back.error } : {}) });
  }));

  // "Your car is ready" text, sent by the front desk on purpose (not one of the automatic texts).
  // Returns sent | no_phone | no_texting (then the desk sends it from their own phone).
  function textCarReady(rideId, base) {
    const ride = q(`${RIDE_SELECT} WHERE r.id = ?`).get(rideId);
    const to = toE164(ride.customer_phone || '');
    if (!to) return 'no_phone';
    if (!sms.configured || phonePolicy().texts !== 'dealership') return 'no_texting';
    const body = smsMessage('car_ready', ride, `${base}/t/${ride.track_token}`);
    Promise.resolve().then(() => sms.send(to, body)).then(() => smsLog(ride.id, 'car_ready', to, body, 'sent'))
      .catch((e) => { smsLog(ride.id, 'car_ready', to, body, 'failed', e.message); console.error('Text failed:', e.message); });
    return 'sent';
  }

  // "Car ready, reply READY": text a customer we dropped off that their car is done, and book the
  // pick up back only when they answer READY (or LISTO). Nothing is booked until they do.
  app.post('/api/rides/:id/ready-ask', requireRole('advisor'), (req, res) => {
    const ride = q(`${RIDE_SELECT} WHERE r.id = ?`).get(Number(req.params.id));
    if (!ride) return bad(res, 'Ride not found.', 404);
    if (ride.type !== 'dropoff' || ride.status !== 'completed') return bad(res, 'This works for customers we dropped off.');
    if (q("SELECT id FROM rides WHERE return_of = ? AND status <> 'cancelled'").get(ride.id)) return bad(res, 'A pick up is already booked to bring this customer back.');
    const to = toE164(ride.customer_phone || '');
    if (!to) return res.json({ status: 'no_phone' });
    if (!sms.configured || phonePolicy().texts !== 'dealership') return res.json({ status: 'no_texting', message: smsMessage('ready_ask', ride).replace(/Reply READY when/, 'Text us when').replace(/Responda LISTO cuando/, 'Envíenos un texto cuando') });
    const body = smsMessage('ready_ask', ride);
    // A double tap (or two people on the desk at once) asks once: no second text within 2 minutes.
    if (ride.ready_asked_at && Date.now() - new Date(ride.ready_asked_at).getTime() < 2 * 60000) return res.json({ status: 'sent', message: body, already: true });
    q('UPDATE rides SET ready_asked_at = ?, updated_at = ? WHERE id = ?').run(now(), now(), ride.id);
    Promise.resolve().then(() => sms.send(to, body)).then(() => smsLog(ride.id, 'ready_ask', to, body, 'sent'))
      .catch((e) => { smsLog(ride.id, 'ready_ask', to, body, 'failed', e.message); console.error('Text failed:', e.message); });
    ridesChanged(); live.soon('rides', 300);
    res.json({ status: 'sent', message: body });
  });
  // The drop off waiting on a READY from this phone (asked in the last day, nobody booked yet).
  function waitingForReady(phone) {
    const d = digits10(phone); if (d.length < 10) return null;
    const since = new Date(Date.now() - 24 * 3600000).toISOString();
    return q(`${RIDE_SELECT} WHERE r.ready_asked_at >= ? AND r.type = 'dropoff' AND r.customer_phone IS NOT NULL ORDER BY r.ready_asked_at DESC`).all(since)
      .find((r) => digits10(r.customer_phone) === d && !q("SELECT id FROM rides WHERE return_of = ? AND status <> 'cancelled'").get(r.id)) || null;
  }
  function bookFromReady(from, base) {
    const r = {}; for (const f of RIDE_FIELDS) r[f] = from[f] ?? null;
    Object.assign(r, { type: 'pickup', priority: 'normal', urgent_reason: null, notes: null, scheduled_at: new Date(Date.now() + 15 * 60000).toISOString() });
    const ride = insertRide(r, { source: 'customer', advisor_id: from.advisor_id, return_of: from.id });
    const to = toE164(ride.customer_phone || '');
    const body = smsMessage('ready_booked', ride, `${base}/t/${ride.track_token}`);
    if (to) Promise.resolve().then(() => sms.send(to, body)).then(() => smsLog(ride.id, 'ready_booked', to, body, 'sent'))
      .catch((e) => { smsLog(ride.id, 'ready_booked', to, body, 'failed', e.message); });
    pushNewRide(ride.id);
    if (from.advisor_id) quietly(push.notifyUsers([from.advisor_id], { title: `🚐 ${ride.customer_name.split(' ')[0]} is ready for the shuttle`, body: `They replied to "car ready". Pick up booked · ${rideLine(ride)}`, tag: `ride-${ride.id}`, url: '/advisor' }));
    ridesChanged(); scheduleOfferSweep();
    return ride;
  }

  return { RIDE_FIELDS, bookFromReady, cleanRide, insertRide, queuePositions, serviceAdvisor, stampPlace, tellAdvisor, waitingForReady };
}

module.exports = { mountRides };
