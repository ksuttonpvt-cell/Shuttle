// the customer's side: today's message to riders, spectator links, actions from the tracking page
// Part of the shuttle server: mounted from src/app.js with the helpers it uses.
const { randomToken } = require('../../auth');
const { toE164 } = require('../../sms');

function mountTracking(app, kit) {
  const {
    IS_DRIVER, atomic, bad, baseUrl, cleanRide, clientIp, closedDays, contactPhone, featureOn, fmtWhen,
    fmtWhenEs, forecastNote, getSettings, hashToken, kioskConfig, limits, live, liveRoute, localDate,
    managerKit, now, phonePolicy, pickSlots, push, q, quietly, requireRole, rideCalendar, rideLine,
    rideProgress, ridesChanged, scheduleOfferSweep, sendPhoto, setSetting, sms, smsLog, stats, str,
    tipList, trackedRide
  } = kit;

  // ---------- today's message to riders (snow, a breakdown, running late) ----------
  // One button: every customer with a ride still to come today gets a text in their language, and
  // the same note shows on their tracking page. "No shuttle today" also closes today for new bookings.
  function dayNotice() {
    let n = null; try { n = JSON.parse(getSettings().day_notice || 'null'); } catch { n = null; }
    return n && n.day === localDate(new Date().toISOString()) ? n : null;
  }
  function dayNoticeText(n, es, { link = '' } = {}) {
    const dealer = getSettings().dealer_name || 'The shuttle'; const phone = contactPhone();
    const note = es ? (n.note_es || n.note) : n.note;
    if (n.kind === 'late') return es ? `${dealer}: hoy el shuttle va unos ${n.minutes} minutos tarde.${note ? ` ${note}` : ''} Disculpe la espera.${link ? ` Siga su viaje: ${link}` : ''}`
      : `${dealer}: the shuttle is running about ${n.minutes} minutes late today.${note ? ` ${note}` : ''} Sorry for the wait.${link ? ` Track your ride: ${link}` : ''}`;
    if (n.kind === 'closed') return es ? `${dealer}: hoy no hay shuttle.${note ? ` ${note}` : ''}${phone ? ` Llámenos al ${phone} para arreglar su viaje.` : ''}`
      : `${dealer}: there's no shuttle today.${note ? ` ${note}` : ''}${phone ? ` Please call us at ${phone} to sort out your ride.` : ''}`;
    return `${dealer}: ${note}${link ? ` ${es ? 'Su viaje' : 'Your ride'}: ${link}` : ''}`;
  }
  const todaysOpenRides = () => {
    const today = localDate(new Date().toISOString());
    return q("SELECT * FROM rides WHERE status IN ('requested','assigned','en_route') AND scheduled_at >= ? AND scheduled_at <= ? ORDER BY scheduled_at")
      .all(new Date(Date.now() - 36 * 3600000).toISOString(), new Date(Date.now() + 36 * 3600000).toISOString()).filter((r) => localDate(r.scheduled_at) === today);
  };
  app.get('/api/reports/days', requireRole('admin'), (req, res) => {
    const days = [30, 90, 365].includes(Number(req.query.days)) ? Number(req.query.days) : 90;
    const today = localDate(new Date().toISOString());
    const from = new Date(Date.parse(`${today}T12:00:00Z`) - days * 86400000).toISOString().slice(0, 10);
    const rows = q('SELECT day, kind, minutes, note, by_name, texted, rides, at, cleared_at FROM day_log WHERE day >= ? AND day <= ? ORDER BY day DESC, at DESC').all(from, today);
    const count = (k) => new Set(rows.filter((r) => k.includes(r.kind)).map((r) => r.day)).size;
    res.json({ days, rows, summary: { late: count(['late']), no_shuttle: count(['closed']), closed: count(['closed_day']), other: count(['other']), texted: rows.reduce((a, r) => a + (r.texted || 0), 0) } });
  });
  app.get('/api/day-notice', requireRole('admin', 'advisor'), (req, res) => {
    const rides = todaysOpenRides();
    res.json({ forecast: forecastNote(), notice: dayNotice(), rides: rides.length, with_phone: new Set(rides.map((r) => toE164(r.customer_phone || '')).filter(Boolean)).size, texting: !!sms.configured });
  });
  // Drivers see today's message too (what customers were told), and the snow forecast.
  app.get('/api/driver/today-note', requireRole('driver'), (req, res) => {
    const n = dayNotice();
    res.json({ notice: n ? { kind: n.kind, minutes: n.minutes || null, note: n.note || '', note_es: n.note_es || '' } : null, forecast: forecastNote() });
  });
  app.post('/api/day-notice', requireRole('admin', 'advisor'), (req, res) => {
    const b = req.body || {}; const clean = (v) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, 160) : '');
    if (!['late', 'closed', 'other'].includes(b.kind)) return bad(res, 'Pick running late, no shuttle today, or your own message.');
    const n = { kind: b.kind, note: clean(b.note), note_es: clean(b.note_es), day: localDate(new Date().toISOString()), at: new Date().toISOString(), by: req.user.name || req.user.email };
    if (b.kind === 'late') { n.minutes = Math.round(Number(b.minutes)); if (!Number.isInteger(n.minutes) || n.minutes < 5 || n.minutes > 240) return bad(res, 'Say how late, from 5 to 240 minutes.'); }
    if (b.kind === 'other' && !n.note) return bad(res, 'Write the message for riders.');
    // Texts: one per phone number, in that customer's language, with their tracking link.
    const rides = todaysOpenRides(); const seen = new Set(); let sent = 0; let skipped = 0;
    const wantText = b.text !== false && sms.configured;
    if (wantText) {
      for (const r of rides) {
        const to = toE164(r.customer_phone || ''); if (!to) { skipped++; continue; } if (seen.has(to)) continue; seen.add(to);
        const body = dayNoticeText(n, r.lang === 'es', { link: n.kind === 'closed' ? '' : `${baseUrl(req)}/t/${r.track_token}` });
        sent++;
        Promise.resolve().then(() => sms.send(to, body)).then(() => smsLog(r.id, 'day_notice', to, body, 'sent'))
          .catch((e) => { smsLog(r.id, 'day_notice', to, body, 'failed', e.message); console.error('Text failed:', e.message); });
      }
    }
    n.texted = sent; setSetting('day_notice', JSON.stringify(n));
    q('INSERT INTO day_log (day, kind, minutes, note, by_name, texted, rides, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(n.day, n.kind, n.minutes || null, n.note || '', n.by || '', sent, rides.length, n.at);
    // No shuttle today: also stop new bookings for today (a closed day, with the same note).
    if (n.kind === 'closed' && !closedDays().some((x) => x.date === n.day && !x.open)) {
      let list = []; try { list = JSON.parse(getSettings().closed_days || '[]'); } catch { list = []; }
      setSetting('closed_days', JSON.stringify([...(Array.isArray(list) ? list : []), { date: n.day, note: n.note, note_es: n.note_es }].sort((x, y) => (x.date < y.date ? -1 : 1))));
    }

    console.log(new Date().toLocaleString(), `[day notice] ${n.kind} by ${n.by}: ${sent} text${sent === 1 ? '' : 's'}.`);
    res.json({ notice: n, rides: rides.length, sent, skipped, texting: !!sms.configured });
  });
  app.delete('/api/day-notice', requireRole('admin', 'advisor'), (req, res) => {
    const n = dayNotice(); setSetting('day_notice', '');
    if (n) q('UPDATE day_log SET cleared_at = ? WHERE day = ? AND kind = ? AND at = ?').run(now(), n.day, n.kind, n.at);
    // Lift the closed day it added (only if it's the same day and nobody changed the note).
    if (n && n.kind === 'closed') {
      let list = []; try { list = JSON.parse(getSettings().closed_days || '[]'); } catch { list = []; }
      setSetting('closed_days', JSON.stringify((Array.isArray(list) ? list : []).filter((d) => !(d.date === n.day && (d.note || '') === n.note))));
    }
    res.json({ ok: true });
  });
  // "Book this again": what the booking page fills in (never the whole phone number).
  const canBookAgain = (ride) => featureOn('again') && getSettings().public_requests === '1' && ride.status === 'completed' && !ride.cleared_at;
  app.get('/api/public/track/:token/again', (req, res) => {
    const ride = trackedRide(req, res); if (!ride) return;
    if (!canBookAgain(ride)) return bad(res, 'This ride can’t be booked again from here. Please call us.', 404);
    const digits = String(ride.customer_phone || '').replace(/\D/g, '');
    res.json({ type: ride.type, customer_name: ride.customer_name, address: ride.address, lat: ride.lat, lng: ride.lng, lang: ride.lang === 'es' ? 'es' : 'en', phone_end: digits.length >= 4 ? digits.slice(-2) : '' });
  });
  app.get('/api/public/track/:token', (req, res) => {
    const ride = trackedRide(req, res);
    if (!ride) return;
    stats.sawTracker(ride.track_token);
    // The customer has their link open (staff signed in on this browser don't count): the driver sees it.
    if (!req.user && ['requested', 'assigned', 'en_route', 'onboard'].includes(ride.status)) {
      const at = now(); const last = ride.link_last_seen_at ? new Date(ride.link_last_seen_at).getTime() : 0;
      if (Date.now() - last > 60000) {
        q('UPDATE rides SET link_seen_at = COALESCE(link_seen_at, ?), link_last_seen_at = ? WHERE id = ?').run(at, at, ride.id);
        if (!ride.link_seen_at || ride.arrived_at) ridesChanged(); // first look, or the driver is waiting: show it now
      }
    }
    const { driverLoc, eta, etaEstimated, position, driverPhoto, stopsBefore } = rideProgress(ride);
    const s = getSettings();
    res.json({
      ride: {
        type: ride.type, status: ride.status, customer_first_name: ride.customer_name.split(' ')[0],
        address: ride.address, lat: ride.lat, lng: ride.lng, scheduled_at: ride.scheduled_at,
        driver_name: ride.driver_name ? ride.driver_name.split(' ')[0] : null,
        vehicle: ride.vehicle_name ? { name: ride.vehicle_name, color: ride.vehicle_color, make_model: ride.vehicle_make_model, plate: ride.vehicle_plate } : null,
        updated_at: /^\d{4}-\d\d-\d\d \d/.test(String(ride.updated_at)) ? `${String(ride.updated_at).replace(' ', 'T')}Z` : ride.updated_at, lang: ride.lang === 'es' ? 'es' : 'en',
        // When it really happened (the scheduled time can be later, e.g. the drop-off wait).
        onboard_at: ride.onboard_at || null, completed_at: ride.status === 'completed' ? ride.completed_at : null,
      },
      driver_location: driverLoc,
      eta, eta_estimated: etaEstimated,
      queue_position: position,
      driver_photo: driverPhoto, stops_before: stopsBefore,
      // Another location in the group took this ride: its tracking page has the van.
      handed: ride.handed_url ? { name: ride.handed_to, url: ride.handed_url } : null,
      // A drop off starts at the business: where to wait for the shuttle there (note and photo, if set).
      wait_here: ride.type === 'dropoff' && ['requested', 'assigned', 'en_route'].includes(ride.status) && (s.wait_note || s.wait_photo)
        ? { note: (ride.lang === 'es' && s.wait_note_es) || s.wait_note || '', photo: s.wait_photo ? `/brand/wait.jpg?v=${s.wait_photo_v || 1}` : null } : null,
      arrived_at: ['assigned', 'en_route'].includes(ride.status) ? ride.arrived_at : null,
      arrive_wait_min: Number(s.arrive_wait_min) || 5,
      customer_reply: ride.arrived_at ? ride.customer_reply : null,
      // The buttons under the ride: each can be switched off (Settings → Rides & customers → Customers).
      can_late: canLate(ride), can_cancel: canCancel(ride),
      can_change: canLate(ride) || canCancel(ride) || canMove(ride),
      can_share: s.track_share !== '0', can_calendar: s.track_calendar !== '0',
      can_move: canMove(ride),
      // Flight pickups: the flight, and where the rider says they are (Landed, At baggage claim, At the curb).
      flight: featureOn('flights') ? ride.flight || null : null,
      rider_status: featureOn('flights') && ride.rider_status ? { status: ride.rider_status, door: ride.rider_door || '', at: ride.rider_status_at } : null,
      can_status: canSayWhere(ride),
      accessible: !!ride.accessible,
      book_again: canBookAgain(ride),
      // Today's message to riders (snow, running late), on rides still to come today.
      day_notice: (() => { const n = dayNotice(); return n && ['requested', 'assigned', 'en_route'].includes(ride.status) && localDate(ride.scheduled_at) === n.day ? { kind: n.kind, text: dayNoticeText(n, ride.lang === 'es') } : null; })(),
      return_ride: featureOn('returns') ? returnInfo(ride) : null,
      ...managerKit.rateState(ride),
      // Tip the driver: their own link, after the ride (for a week). Tips go straight to them.
      tips: featureOn('tips') && ride.status === 'completed' && ride.driver_id && ride.completed_at && Date.now() - Date.parse(ride.completed_at) < 7 * 86400000
        ? (() => { const u = q('SELECT tips, tips_off FROM users WHERE id = ?').get(ride.driver_id); return u && !u.tips_off ? tipList(u) : []; })() : [],
      dealer: { name: s.dealer_name, address: s.dealer_address, phone: contactPhone(), can_text: phonePolicy().customer_sees !== 'desk' && s.text_button !== '0', lat: Number(s.dealer_lat), lng: Number(s.dealer_lng) },
    });
  });

  // ---------- spectator links ----------
  // Admins share a read-only live map of one driver (or every driver on shift) that runs
  // out after a few hours. It shows vans, speed, battery and the planned route line, but no
  // customer names, phones or addresses. Only a hash of the link is stored.
  const SPECTATE_HOURS = [1, 4, 12, 24];
  const specRow = (l) => {
    const d = l.driver_id ? q('SELECT name FROM users WHERE id = ?').get(l.driver_id) : null;
    return { id: l.id, label: l.label, driver_id: l.driver_id, driver_name: d ? d.name : null, created_at: l.created_at, expires_at: l.expires_at,
      revoked: !!l.revoked_at, active: !l.revoked_at && l.expires_at > now(), views: l.views,
      created_by: l.created_by ? (q('SELECT name FROM users WHERE id = ?').get(l.created_by) || {}).name || null : null };
  };
  app.get('/api/spectate-links', requireRole('admin'), (req, res) => {
    q('DELETE FROM spectate_links WHERE expires_at < ?').run(new Date(Date.now() - 7 * 86400000).toISOString());
    res.json({ links: q('SELECT * FROM spectate_links ORDER BY id DESC LIMIT 50').all().map(specRow) });
  });
  app.post('/api/spectate-links', requireRole('admin'), (req, res) => {
    const b = req.body || {};
    const hours = Number(b.hours);
    if (!SPECTATE_HOURS.includes(hours)) return bad(res, 'Pick how long the link works: 1, 4, 12 or 24 hours.');
    let driverId = null;
    if (b.driver_id) {
      const d = q(`SELECT id FROM users WHERE id = ? AND ${IS_DRIVER('users')} AND active = 1`).get(Number(b.driver_id));
      if (!d) return bad(res, 'Driver not found.');
      driverId = d.id;
    }
    const token = randomToken(18);
    const expires = new Date(Date.now() + hours * 3600000).toISOString();
    const id = Number(q('INSERT INTO spectate_links (token_hash, driver_id, label, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(hashToken(token), driverId, str(b.label, 80), req.user.id, now(), expires).lastInsertRowid);
    console.log(new Date().toLocaleString(), `[spectate] ${req.user.name} made a ${hours}-hour spectator link${driverId ? '' : ' for all drivers'}.`);
    res.status(201).json({ url: `${baseUrl(req)}/s/${token}`, link: specRow(q('SELECT * FROM spectate_links WHERE id = ?').get(id)) });
  });
  app.post('/api/spectate-links/:id/revoke', requireRole('admin'), (req, res) => {
    const done = q('UPDATE spectate_links SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(now(), Number(req.params.id)).changes;
    if (!done) return bad(res, 'Link not found.', 404);
    res.json({ ok: true });
  });
  // The live view (public, by link). Wrong links are limited like tracking codes.
  app.get('/api/spectate/:token', (req, res) => {
    const key = `specmiss|${clientIp(req)}`;
    if (limits.count(key, 3600000) >= 40) return bad(res, 'Too many tries.', 429);
    const l = q('SELECT * FROM spectate_links WHERE token_hash = ?').get(hashToken(String(req.params.token).slice(0, 100)));
    if (!l) { limits.hit(key, 3600000); return bad(res, 'This link doesn’t work. Ask us for a new one.', 404); }
    if (l.revoked_at || l.expires_at <= now()) return bad(res, 'This link has ended. Ask us for a new one.', 410);
    if (!req.query.again) q('UPDATE spectate_links SET views = views + 1 WHERE id = ?').run(l.id);
    const rows = q(`SELECT u.*, v.name AS vehicle_name, v.make_model, v.color FROM users u LEFT JOIN vehicles v ON v.id = u.vehicle_id
                    WHERE ${IS_DRIVER()} AND u.active = 1 ${l.driver_id ? 'AND u.id = ?' : 'AND u.on_duty = 1'}`).all(...(l.driver_id ? [l.driver_id] : []));
    const s = getSettings();
    res.set('Cache-Control', 'no-store').json({
      label: l.label, expires_at: l.expires_at, one_driver: !!l.driver_id,
      dealer: { name: s.dealer_name, lat: Number(s.dealer_lat), lng: Number(s.dealer_lng) },
      drivers: rows.map((u) => {
        const rt = liveRoute(u);
        const fresh = u.last_loc_at && Date.now() - new Date(u.last_loc_at) < 6 * 3600000; // nothing older than 6 hours
        return {
          id: u.id, name: u.name.split(' ')[0], on_duty: !!u.on_duty,
          vehicle: u.vehicle_name ? [u.color, u.make_model].filter(Boolean).join(' ') || u.vehicle_name : null, vehicle_name: u.vehicle_name,
          lat: fresh ? u.last_lat : null, lng: fresh ? u.last_lng : null, at: fresh ? u.last_loc_at : null,
          heading: u.last_heading, speed: u.last_speed, battery: u.last_battery || null,
          // The route line and stop order only: no customer names or addresses.
          route: rt ? { path: rt.path, finish_at: rt.finish_at, stops: rt.stops.map((x) => ({ kind: x.kind, lat: x.lat, lng: x.lng, eta: x.eta })) } : null,
        };
      }),
    });
  });

  // ---------- customer actions from the tracking page ----------
  // "Running late" adds a dated note to the ride; "Cancel" cancels it with a reason. The driver
  // (and the advisor) get a phone notification, and every open screen updates right away.
  const tellStaff = (ride, title, body) => {
    const ids = [ride.driver_id, ride.advisor_id].filter(Boolean);
    if (ids.length) quietly(push.notifyUsers([...new Set(ids)], { title, body, tag: `ride-${ride.id}`, url: '/driver', kind: 'customer' }));
    live.soon('rides', 300);
  };
  // Flight pickups: the rider says where they are. Any pick up can use it once flights are on
  // (a hotel guest at the bus stop, a crew at door 3), but it's shown first for rides with a flight.
  const canSayWhere = (ride) => featureOn('flights') && ride.type === 'pickup' && ['requested', 'assigned', 'en_route'].includes(ride.status);
  const RIDER_STATUS = { landed: ['🛬 Landed', '🛬 Aterrizó'], bags: ['🧳 At baggage claim', '🧳 En el reclamo de equipaje'], curb: ['🚏 At the curb', '🚏 En la acera'] };
  app.post('/api/public/track/:token/where', atomic((req, res) => {
    const ride = trackedRide(req, res); if (!ride) return;
    const es = ride.lang === 'es'; const b = req.body || {};
    if (!canSayWhere(ride)) return bad(res, es ? 'Esto ya no se puede cambiar.' : 'This can’t be changed now.', 409);
    if (!Object.hasOwn(RIDER_STATUS, b.status)) return bad(res, es ? 'Elija dónde está.' : 'Pick where you are.');
    const key = `where|${ride.id}`;
    if (limits.count(key, 3600000) >= 12) return bad(res, es ? 'Ya recibimos sus avisos. Llámenos si algo cambia.' : 'We have your updates. Please call us if anything else changes.', 429);
    limits.hit(key, 3600000);
    const door = b.status === 'curb' ? (str(b.door, 30) || null) : null;
    q('UPDATE rides SET rider_status = ?, rider_door = ?, rider_status_at = ?, updated_at = ? WHERE id = ?').run(b.status, door, now(), now(), ride.id);
    const label = RIDER_STATUS[b.status][0];
    tellStaff(ride, `${label}: ${ride.customer_name.split(' ')[0]}${door ? ` · ${door}` : ''}`, `${ride.flight ? `${ride.flight} · ` : ''}${rideLine(ride)}`);
    ridesChanged();
    res.json({ ok: true, rider_status: { status: b.status, door: door || '', at: now() }, message: es ? '¡Gracias! Le avisamos a su conductor.' : 'Thanks! We told your driver.' });
  }));
  // The ride back booked with this one (or the one this ride is the way back from).
  function returnInfo(ride) {
    const other = q("SELECT type, scheduled_at, track_token, status FROM rides WHERE ((return_of = ? AND status <> 'cancelled') OR id = ?) AND id <> ? LIMIT 1").get(ride.id, ride.return_of || -1, ride.id);
    return other ? { type: other.type, scheduled_at: other.scheduled_at, track_token: other.track_token, status: other.status, is_first: ride.return_of != null } : null;
  }
  // "I'm coming out" / "I need 5 more minutes", after the driver says they're here.
  app.post('/api/public/track/:token/reply', atomic((req, res) => {
    const ride = trackedRide(req, res); if (!ride) return;
    const answer = String((req.body && req.body.answer) || '');
    if (!['coming', 'need5'].includes(answer)) return bad(res, 'Pick an answer.');
    if (!ride.arrived_at || !['assigned', 'en_route'].includes(ride.status)) return bad(res, 'Your driver isn’t there yet. We’ll let you know when they are.', 409);
    const key = `reply|${ride.id}`;
    if (limits.count(key, 3600000) >= 4) return bad(res, 'Your driver already knows. Please call us if anything changes.', 429);
    limits.hit(key, 3600000);
    q('UPDATE rides SET customer_reply = ?, customer_reply_at = ?, updated_at = ? WHERE id = ?').run(answer, now(), now(), ride.id);
    const first = ride.customer_name.split(' ')[0];
    tellStaff(ride, answer === 'coming' ? `👋 ${first} is coming out` : `⏳ ${first} needs 5 more minutes`, rideLine(ride));
    const es = ride.lang === 'es';
    res.json({ ok: true, message: answer === 'coming' ? (es ? '¡Gracias! Su conductor sabe que ya sale.' : 'Thanks! Your driver knows you’re on your way out.') : (es ? '¡Gracias! Le dijimos a su conductor que necesita 5 minutos más.' : 'Thanks! We told your driver you need 5 more minutes.') });
  }));
  // English or Español on the tracking page: texts after this follow it too.
  app.post('/api/public/track/:token/lang', (req, res) => {
    const ride = trackedRide(req, res); if (!ride) return;
    const lang = req.body && req.body.lang === 'es' ? 'es' : null;
    q('UPDATE rides SET lang = ? WHERE id = ?').run(lang, ride.id);
    res.json({ ok: true, lang: lang || 'en' });
  });
  // The driver's photo for the customer, only while the ride is open.
  app.get('/api/public/track/:token/photo', (req, res) => {
    const ride = trackedRide(req, res); if (!ride) return;
    const d = ride.driver_id && ['assigned', 'en_route', 'onboard'].includes(ride.status) ? q('SELECT photo FROM users WHERE id = ?').get(ride.driver_id) : null;
    sendPhoto(res, d && d.photo);
  });

  const LATE = { 5: 'about 5 minutes', 10: 'about 10 minutes', 15: 'about 15 minutes', 20: '20 minutes or more' };
  app.post('/api/public/track/:token/late', atomic((req, res) => {
    const ride = trackedRide(req, res); if (!ride) return;
    if (getSettings().customer_actions === '0' || getSettings().track_late === '0') return bad(res, 'Please call us.', 403);
    if (!['requested', 'assigned', 'en_route'].includes(ride.status)) return bad(res, 'This ride can’t be changed now.', 409);
    const mins = Number(req.body && req.body.minutes);
    if (!LATE[mins]) return bad(res, 'Pick how late you’ll be.');
    const key = `late|${ride.id}`;
    if (limits.count(key, 3600000) >= 3) return bad(res, 'We already have your update. Please call us if anything else changes.', 429);
    limits.hit(key, 3600000);
    const line = `[${fmtWhen(now())}] Customer: running ${LATE[mins]} late.`;
    q('UPDATE rides SET notes = ?, updated_at = ? WHERE id = ?').run(ride.notes ? `${ride.notes}\n${line}` : line, now(), ride.id);
    tellStaff(ride, `⏰ ${ride.customer_name.split(' ')[0]} is running late`, `Running ${LATE[mins]} late · ${rideLine(ride)}`);
    res.json({ ok: true, message: ride.lang === 'es' ? '¡Gracias! Le avisamos a su conductor.' : 'Thanks! We told your driver.' });
  }));
  // "Move my ride": the customer picks a new time inside the shuttle hours (the same hours the lobby
  // kiosk offers), before the driver has set off. If the driver had it and the time moves more than
  // half an hour, it goes back in line so it can be offered again. The desk and driver are told.
  function canMove(ride) {
    const s = getSettings();
    return featureOn('move') && s.customer_actions !== '0' && s.track_move !== '0' && ['requested', 'assigned'].includes(ride.status) && !ride.arrived_at;
  }
  const changing = (ride) => getSettings().customer_actions !== '0' && ['requested', 'assigned', 'en_route'].includes(ride.status);
  function canLate(ride) { return changing(ride) && getSettings().track_late !== '0'; }
  function canCancel(ride) { return changing(ride) && getSettings().track_cancel !== '0'; }
  app.get('/api/public/track/:token/move', (req, res) => {
    const ride = trackedRide(req, res); if (!ride) return;
    if (!canMove(ride)) return bad(res, 'This ride can’t be moved now. Please call us.', 409);
    res.json({ days: pickSlots(kioskConfig(), Date.now(), 4), current: ride.scheduled_at });
  });
  app.post('/api/public/track/:token/move', atomic((req, res) => {
    const ride = trackedRide(req, res); if (!ride) return;
    const es = ride.lang === 'es';
    if (!canMove(ride)) return bad(res, es ? 'Este viaje ya no se puede cambiar. Llámenos, por favor.' : 'This ride can’t be moved now. Please call us.', 409);
    const at = new Date(String((req.body && req.body.scheduled_at) || ''));
    const ok = !Number.isNaN(at.getTime()) && pickSlots(kioskConfig(), Date.now(), 4).some((d) => d.slots.includes(at.toISOString()));
    if (!ok) return bad(res, es ? 'Elija una de las horas de la lista.' : 'Pick one of the times on the list.');
    if (at.toISOString() === new Date(ride.scheduled_at).toISOString()) return bad(res, es ? 'Esa ya es la hora de su viaje.' : 'That’s already your ride’s time.');
    const key = `move|${ride.id}`;
    if (limits.count(key, 86400000) >= 3) return bad(res, es ? 'Ya cambió este viaje varias veces. Llámenos, por favor.' : 'You’ve moved this ride a few times already. Please call us.', 429);
    limits.hit(key, 86400000);
    const { r, error } = cleanRide({ scheduled_at: at.toISOString() }, ride, { forCustomer: true });
    if (error) return bad(res, error);
    const from = fmtWhen(ride.scheduled_at);
    const bigMove = Math.abs(new Date(r.scheduled_at) - new Date(ride.scheduled_at)) > 30 * 60000;
    const release = ride.driver_id && bigMove;
    const line = `[${fmtWhen(now())}] Customer moved the ride from ${from} to ${fmtWhen(r.scheduled_at)}.`;
    q(`UPDATE rides SET scheduled_at = ?, notes = ?, updated_at = ?${release ? ", driver_id = NULL, vehicle_id = NULL, status = 'requested'" : ''} WHERE id = ?`)
      .run(r.scheduled_at, ride.notes ? `${ride.notes}\n${line}` : line, now(), ride.id);
    if (release) q("UPDATE ride_offers SET status = 'expired', responded_at = ? WHERE ride_id = ? AND status = 'pending'").run(now(), ride.id);
    tellStaff(ride, `🕒 ${ride.customer_name.split(' ')[0]} moved their ride`, `Now ${fmtWhen(r.scheduled_at)} (was ${from})${release ? ' · back in line for a driver' : ''} · ${ride.address}`);
    ridesChanged(); scheduleOfferSweep();
    const when = es ? fmtWhenEs(r.scheduled_at) : fmtWhen(r.scheduled_at);
    res.json({ ok: true, scheduled_at: r.scheduled_at, message: es ? `Listo. Su viaje ahora es el ${when}.` : `Done. Your ride is now ${when}.` });
  }));
  const CUSTOMER_CANCEL = ['My plans changed', 'I found another ride', 'I don’t need the shuttle anymore', 'Other'];
  app.post('/api/public/track/:token/cancel', atomic((req, res) => {
    const ride = trackedRide(req, res); if (!ride) return;
    if (getSettings().customer_actions === '0' || getSettings().track_cancel === '0') return bad(res, 'Please call us to cancel.', 403);
    const reason = String((req.body && req.body.reason) || '');
    if (!CUSTOMER_CANCEL.includes(reason)) return bad(res, 'Pick a reason.');
    const details = str(req.body.details, 200);
    if (reason === 'Other' && (!details || details.length < 3)) return bad(res, 'Please tell us a little more.');
    const text = `Customer cancelled: ${reason === 'Other' ? details : reason}${reason !== 'Other' && details ? ` (${details})` : ''}`;
    const done = q(`UPDATE rides SET status = 'cancelled', cancel_reason = ?, cancelled_by = NULL, cancelled_at = ?, updated_at = ?
                    WHERE id = ? AND status IN ('requested','assigned','en_route')`).run(text, now(), now(), ride.id).changes;
    if (!done) return bad(res, 'This ride can’t be cancelled now. Please call us.', 409);
    q("UPDATE ride_offers SET status = 'expired', responded_at = ? WHERE ride_id = ? AND status = 'pending'").run(now(), ride.id);
    tellStaff(ride, `❌ ${ride.customer_name.split(' ')[0]} cancelled their ride`, `${text} · ${rideLine(ride)}`);
    res.json({ ok: true, message: ride.lang === 'es' ? 'Su viaje fue cancelado. Gracias por avisarnos.' : 'Your ride is cancelled. Thanks for letting us know.' });
  }));
  // "Add to calendar": a one-event calendar file for the ride.
  // (The tracking page's Add to calendar button; texts and emails use the shorter /t/<code>/calendar.ics.)
  app.get('/api/public/track/:token/calendar', (req, res) => (getSettings().track_calendar === '0' ? res.status(404).end() : rideCalendar(req, res)));

  return { tellStaff };
}

module.exports = { mountTracking };
