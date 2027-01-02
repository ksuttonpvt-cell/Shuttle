// quick texts, a ride's texts and photos, closing old rides, rideshare instead, reminder texts
// Part of the shuttle server: mounted from src/app.js with the helpers it uses.
function mountRideTools(app, kit) {
  const {
    IS_DRIVER, RIDE_FIELDS, RIDE_SELECT, RIDE_STATUSES, atomic, bad, baseUrl, canAct, cleanRide, fmtWhen,
    getSettings, live, localDate, notifyCustomer, now, num, opts, phonePolicy, publicBase, push, q,
    quietly, requireRole, rideLine, ridesChanged, scheduleOfferSweep, serviceAdvisor, setSetting, sms,
    stampPlace, str, tellAdvisor, tz, withLinks
  } = kit; // publicBase: read through a function (it is set later or can change)


  // ---------- quick texts and the text history on a ride ----------
  const QUICK_DEFAULT = ['I’m on my way.', 'I’m about 5 minutes away.', 'I’m here, out front.', 'Your car is ready! Let us know when you’d like a ride back.', 'Sorry, we’re running about 10 minutes late.'];
  // The same, for customers who get their texts in Spanish (usted, like the automatic texts).
  const QUICK_DEFAULT_ES = ['Voy en camino.', 'Llego en unos 5 minutos.', 'Ya llegué, estoy afuera.', '¡Su carro está listo! Avísenos cuando quiera su viaje de regreso.', 'Disculpe, vamos unos 10 minutos tarde.'];
  const savedList = (key, dflt) => { try { const v = JSON.parse(getSettings()[key] || 'null'); return Array.isArray(v) && v.length ? v : dflt; } catch { return dflt; } };
  const quickTexts = () => savedList('quick_texts', QUICK_DEFAULT);
  const quickTextsEs = () => savedList('quick_texts_es', QUICK_DEFAULT_ES);
  app.get('/api/quick-texts', requireRole('driver', 'advisor'), (req, res) => res.json({ texts: quickTexts(), texts_es: quickTextsEs() }));
  app.put('/api/quick-texts', requireRole('admin'), (req, res) => {
    const clean = (v) => (Array.isArray(v) ? v : []).filter((t) => typeof t === 'string').map((t) => str(t, 160)).filter(Boolean).slice(0, 10);
    const b = req.body || {};
    if (b.texts !== undefined || b.texts_es === undefined) { const list = clean(b.texts); setSetting('quick_texts', JSON.stringify(list.length ? list : QUICK_DEFAULT)); } // each list changes only when it's sent
    if (req.body && req.body.texts_es !== undefined) { const es = clean(req.body.texts_es); setSetting('quick_texts_es', JSON.stringify(es.length ? es : QUICK_DEFAULT_ES)); }
    res.json({ texts: quickTexts(), texts_es: quickTextsEs() });
  });
  // Every text on a ride, both ways: the automatic ones, the staff's, and the customer's replies.
  app.get('/api/rides/:id/texts', requireRole('driver', 'advisor'), (req, res) => {
    const ride = q('SELECT id, customer_name, customer_phone, driver_id FROM rides WHERE id = ?').get(Number(req.params.id));
    if (!ride) return bad(res, 'Ride not found.', 404);
    if (!canAct(req.user, 'advisor') && ride.driver_id !== req.user.id) return bad(res, 'That ride isn’t yours.', 403);
    const label = { booked: 'Booking text', en_route: 'On the way', arrived: 'Driver is here', cancelled: 'Cancelled', car_ready: 'Car ready', ready_ask: 'Car ready, reply READY', ready_booked: 'Booked from READY', staff: 'From staff', 'incoming-text': 'Customer' };
    const texts = q("SELECT event, body, status, error, created_at FROM sms_log WHERE ride_id = ? AND event NOT IN ('call', 'incoming-call', 'test', 'test-call') ORDER BY id").all(ride.id)
      .map((t) => ({ from: t.event === 'incoming-text' ? 'customer' : 'us', kind: label[t.event] || t.event, body: t.body, ok: t.status === 'sent', error: t.status === 'sent' ? null : (t.error || t.status), at: /Z$/.test(t.created_at) ? t.created_at : `${String(t.created_at).replace(' ', 'T')}Z` }));
    res.json({ texts, can_send: phonePolicy().texts === 'dealership' && sms.configured });
  });

  app.patch('/api/rides/:id', requireRole(), atomic((req, res) => {
    const ride = q('SELECT * FROM rides WHERE id = ?').get(Number(req.params.id));
    if (!ride) return bad(res, 'Ride not found.', 404);
    const b = req.body; const role = req.user.role;
    const updates = {}; let movedTo = null;

    // Details: advisors/admins can edit.
    if (role !== 'driver' && RIDE_FIELDS.some((f) => b[f] !== undefined)) {
      const { r, error } = cleanRide(b, ride, { byAdmin: role === 'admin' });
      if (error) return bad(res, error);
      for (const f of RIDE_FIELDS) updates[f] = r[f];
    }

    // Drivers move a ride forward only: on the way, on board, done (or cancel it as a no-show).
    // A finished ride stays finished: a tap saved offline and sent late can't reopen it.
    if (role === 'driver' && b.status !== undefined) {
      if (b.status === ride.status && b.driver_id === undefined) return res.json({ ride: withLinks(req, q(`${RIDE_SELECT} WHERE r.id = ?`).get(ride.id)) }); // already so
      if (['completed', 'cancelled'].includes(ride.status)) return bad(res, `This ride is already ${ride.status === 'completed' ? 'done' : 'cancelled'}. Ask the desk if it needs changing.`, 409);
      if (!['en_route', 'onboard', 'completed', 'cancelled'].includes(b.status)) return bad(res, 'Take the ride or give it back instead.');
    }
    if (role === 'driver' && b.driver_id === null && ride.status === 'onboard') {
      return bad(res, 'The customer is on board. Finish the ride first, or ask the desk to move it to another driver.', 409);
    }

    // Assignment.
    if (b.driver_id !== undefined) {
      if (role === 'driver') {
        // A driver can claim an unassigned ride, or release their own.
        if (b.driver_id === req.user.id && !ride.driver_id) updates.driver_id = req.user.id;
        else if (b.driver_id === null && ride.driver_id === req.user.id) updates.driver_id = null;
        else return bad(res, 'That ride belongs to another driver.', 403);
      } else {
        const id = num(b.driver_id) || null; // 0, false or blank means "no driver"
        if (id && !q(`SELECT id FROM users WHERE id = ? AND ${IS_DRIVER('users')} AND active = 1`).get(id)) return bad(res, 'Driver not found.');
        updates.driver_id = id;
      }
      if (updates.driver_id) {
        const d = q('SELECT vehicle_id FROM users WHERE id = ?').get(updates.driver_id);
        updates.vehicle_id = d.vehicle_id;
        if (ride.status === 'requested') updates.status = 'assigned';
      } else {
        updates.vehicle_id = null;
        if (['assigned', 'en_route'].includes(ride.status)) updates.status = 'requested';
      }
      if (updates.driver_id !== ride.driver_id) { updates.arrived_at = null; updates.customer_reply = null; updates.customer_reply_at = null; }
    }
    if (b.advisor_id !== undefined && b.advisor_id !== '' && role !== 'driver') { // move the customer to another advisor
      const a = serviceAdvisor(num(b.advisor_id));
      if (!a) return bad(res, 'Pick a service advisor from the list.');
      if (a.id !== ride.advisor_id) { updates.advisor_id = a.id; movedTo = a.id; }
    }
    if (b.vehicle_id !== undefined && role !== 'driver') {
      const vid = num(b.vehicle_id) || null;
      if (vid && !q('SELECT id FROM vehicles WHERE id = ?').get(vid)) return bad(res, 'Vehicle not found.');
      updates.vehicle_id = vid;
    }
    if (b.no_return !== undefined && role !== 'driver') updates.no_return = b.no_return ? 1 : 0;

    // Status.
    if (b.status !== undefined) {
      if (!RIDE_STATUSES.includes(b.status)) return bad(res, 'Bad status.');
      if (role === 'driver' && ride.driver_id !== req.user.id && updates.driver_id !== req.user.id) {
        return bad(res, 'Claim this ride before updating it.', 403);
      }
      if (b.status === 'cancelled') {
        if (['completed', 'cancelled'].includes(ride.status)) return bad(res, `This ride is already ${ride.status}.`);
        const reason = str(b.cancel_reason, 500);
        if (!reason || reason.length < 3) return bad(res, 'Please give a reason for cancelling.');
        updates.cancel_reason = reason;
        updates.cancelled_by = req.user.id;
        updates.cancelled_at = now();
      } else if (ride.status === 'cancelled') {
        // Re-opening a cancelled ride clears the cancellation.
        updates.cancel_reason = null; updates.cancelled_by = null; updates.cancelled_at = null;
      }
      updates.status = b.status;
      updates.completed_at = b.status === 'completed' ? now() : null;
      // Timestamps for the reports (kept from the first time each step happened).
      if (b.status === 'en_route' && !ride.en_route_at) updates.en_route_at = now();
      if (b.status === 'onboard' && !ride.onboard_at) updates.onboard_at = now();
      if (['en_route', 'onboard', 'completed'].includes(b.status) && !ride.driver_id && !updates.driver_id && (role === 'driver' || (canAct(req.user, 'driver') && req.user.on_duty))) {
        updates.driver_id = req.user.id;
      }
    }

    const keys = Object.keys(updates);
    if (!keys.length) return bad(res, 'Nothing to update.');
    q(`UPDATE rides SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
      .run(...keys.map((k) => updates[k] ?? null), now(), ride.id);
    if (updates.status && updates.status !== ride.status && ['en_route', 'cancelled'].includes(updates.status)) {
      notifyCustomer(ride.id, updates.status, baseUrl(req));
    }
    // Tell the driver when someone else gives them a ride, or cancels one of theirs.
    const after = q('SELECT * FROM rides WHERE id = ?').get(ride.id);
    if (after.driver_id && after.driver_id !== ride.driver_id && after.driver_id !== req.user.id) {
      quietly(push.notifyUsers([after.driver_id], { title: '🚐 Ride assigned to you', body: rideLine(after), tag: `ride-${after.id}`, kind: 'assigned' }));
    }
    if (updates.status === 'cancelled' && ride.status !== 'cancelled' && ride.driver_id && ride.driver_id !== req.user.id) {
      quietly(push.notifyUsers([ride.driver_id], { title: '❌ Ride cancelled', body: `${rideLine(after)}${after.cancel_reason ? ` — ${after.cancel_reason}` : ''}`, tag: `ride-${after.id}`, kind: 'cancelled' }));
    }
    if (movedTo && movedTo !== req.user.id) tellAdvisor(movedTo, after, req.user, 'moved');
    scheduleOfferSweep(); // a driver may be free now, or a ride may need someone again
    stampPlace(ride.id);
    res.json({ ride: withLinks(req, q(`${RIDE_SELECT} WHERE r.id = ?`).get(ride.id)) });
  }));

  // Rides left open more than a day past their time (nobody tapped Done or Cancel). A manager closes them in one go:
  // rides that got going (on the way or on board) are marked done, with no finish time so they don't skew ride times;
  // rides that never started are cancelled. Customers aren't texted: these are old.
  const STALE_MS = 24 * 3600000;
  // ids: the rides a manager ticked, or null for every stale ride (the nightly clean-up).
  function closeStale(ids, byUserId, reason) {
    const cutoff = new Date(Date.now() - STALE_MS).toISOString();
    const rows = (ids ? q(`SELECT id, status, scheduled_at FROM rides WHERE id IN (${ids.map(() => '?').join(',')})
      AND status IN ('requested','assigned','en_route','onboard')`).all(...ids)
      : q("SELECT id, status, scheduled_at FROM rides WHERE status IN ('requested','assigned','en_route','onboard') AND scheduled_at < ?").all(cutoff))
      .filter((r) => r.scheduled_at < cutoff);
    const at = now(); let done = 0; let cancelled = 0;
    for (const r of rows) {
      if (['en_route', 'onboard'].includes(r.status)) {
        q("UPDATE rides SET status = 'completed', completed_at = NULL, updated_at = ? WHERE id = ?").run(at, r.id); done++;
      } else {
        q("UPDATE rides SET status = 'cancelled', cancel_reason = ?, cancelled_by = ?, cancelled_at = ?, updated_at = ? WHERE id = ?").run(reason, byUserId || null, at, at, r.id); cancelled++;
      }
    }
    if (rows.length) scheduleOfferSweep();
    return { closed: rows.length, done, cancelled };
  }
  app.post('/api/rides/close-stale', requireRole('admin'), (req, res) => {
    const ids = (Array.isArray(req.body && req.body.ids) ? req.body.ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 500);
    if (!ids.length) return bad(res, 'Pick the rides to close.');
    res.json({ ok: true, ...closeStale(ids, req.user.id, 'Left open: closed by a manager') }); // open pages hear about it on their own (see the live updates above)
  });

  // "Sent a rideshare instead": the van was full, or it was after hours, so the desk booked an Uber, Lyft
  // or taxi. The ride is done (the customer got their ride), no driver, with what it cost for Reports.
  const RIDESHARE = { uber: 'Uber', lyft: 'Lyft', taxi: 'Taxi', other: 'Other' };
  const fare = (v) => { if (v === undefined || v === null || v === '') return { cost: null }; const n = Number(v); return n >= 0 && n <= 1000 ? { cost: Math.round(n * 100) / 100 } : { error: 'That fare doesn’t look right ($0 to $1,000).' }; };
  app.post('/api/rides/:id/rideshare', requireRole('advisor'), atomic((req, res) => {
    const ride = q('SELECT * FROM rides WHERE id = ?').get(Number(req.params.id));
    if (!ride) return bad(res, 'Ride not found.', 404);
    if (!['requested', 'assigned', 'en_route'].includes(ride.status)) return bad(res, ride.status === 'onboard' ? 'The customer is already in the shuttle.' : 'This ride is already finished.', 409);
    const b = req.body || {};
    const service = Object.hasOwn(RIDESHARE, b.service) ? b.service : null;
    if (!service) return bad(res, 'Pick Uber, Lyft, taxi or other.');
    const { cost, error } = fare(b.cost); if (error) return bad(res, error);
    const note = str(b.note, 200);
    const at = now();
    const line = `[${fmtWhen(at)}] Sent by ${RIDESHARE[service]}${cost != null ? ` ($${cost.toFixed(2)})` : ''}${note ? `: ${note}` : ''}`;
    q(`UPDATE rides SET status = 'completed', completed_at = ?, driver_id = NULL, rideshare = ?, rideshare_cost = ?, rideshare_by = ?,
       notes = CASE WHEN notes IS NULL OR notes = '' THEN ? ELSE notes || char(10) || ? END, updated_at = ? WHERE id = ?`)
      .run(at, service, cost, req.user.id, line, line, at, ride.id);
    q("UPDATE ride_offers SET status = 'expired' WHERE ride_id = ? AND status = 'pending'").run(ride.id);
    if (ride.driver_id && ride.driver_id !== req.user.id) quietly(push.notifyUsers([ride.driver_id], { title: `🚗 ${String(ride.customer_name).split(' ')[0]} is going by ${RIDESHARE[service]}`, body: 'The desk took this ride off your list.', tag: `ride-${ride.id}`, kind: 'cancelled' }));
    scheduleOfferSweep();
    res.json({ ride: withLinks(req, q(`${RIDE_SELECT} WHERE r.id = ?`).get(ride.id)) });
  }));
  // Fix the fare later (the receipt came in after).
  app.patch('/api/rides/:id/rideshare', requireRole('advisor'), (req, res) => {
    const ride = q('SELECT * FROM rides WHERE id = ? AND rideshare IS NOT NULL').get(Number(req.params.id));
    if (!ride) return bad(res, 'Ride not found.', 404);
    const { cost, error } = fare((req.body || {}).cost); if (error) return bad(res, error);
    q('UPDATE rides SET rideshare_cost = ?, updated_at = ? WHERE id = ?').run(cost, now(), ride.id);
    res.json({ ride: withLinks(req, q(`${RIDE_SELECT} WHERE r.id = ?`).get(ride.id)) });
  });

  // Photos on a ride (the driver's): damage a rider caused, a lost item, the customer's car if they drive it.
  // Up to 6 a ride; staff see them on the ride, and they go with the customer's details overnight.
  const RIDE_PHOTO = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;
  app.post('/api/driver/rides/:id/photos', requireRole('driver'), (req, res) => {
    const ride = q('SELECT id, driver_id, cleared_at FROM rides WHERE id = ?').get(Number(req.params.id));
    if (!ride || ride.cleared_at) return bad(res, 'Ride not found.', 404);
    if (ride.driver_id !== req.user.id && req.user.role !== 'admin') return bad(res, 'Only the ride’s driver can add photos.', 403);
    const photo = (req.body || {}).photo;
    if (typeof photo !== 'string' || !RIDE_PHOTO.test(photo) || photo.length > 2_800_000) return bad(res, 'That photo didn’t come through. Try again.');
    if (q('SELECT COUNT(*) AS n FROM ride_photos WHERE ride_id = ?').get(ride.id).n >= 6) return bad(res, 'Up to 6 photos a ride.');
    q('INSERT INTO ride_photos (ride_id, driver_id, data, created_at) VALUES (?, ?, ?, ?)').run(ride.id, req.user.id, photo, now());
    ridesChanged(); live.soon('rides', 300);
    res.status(201).json({ photos: q('SELECT id, created_at FROM ride_photos WHERE ride_id = ? ORDER BY id').all(ride.id) });
  });
  app.get('/api/rides/:id/photos', requireRole(), (req, res) => {
    const ride = q('SELECT id, driver_id FROM rides WHERE id = ?').get(Number(req.params.id));
    if (!ride) return bad(res, 'Ride not found.', 404);
    if (req.user.role === 'driver' && ride.driver_id !== req.user.id) return bad(res, 'Not allowed.', 403);
    res.json({ photos: q('SELECT id, created_at FROM ride_photos WHERE ride_id = ? ORDER BY id').all(ride.id) });
  });
  app.get('/api/ride-photos/:id', requireRole(), (req, res) => {
    const p = q('SELECT p.data, r.driver_id FROM ride_photos p JOIN rides r ON r.id = p.ride_id WHERE p.id = ?').get(Number(req.params.id));
    if (!p) return res.status(404).end();
    if (req.user.role === 'driver' && p.driver_id !== req.user.id) return res.status(403).end();
    const m = /^data:([^;]+);base64,(.*)$/s.exec(p.data);
    res.type(m[1]).set('Cache-Control', 'private, max-age=86400').send(Buffer.from(m[2], 'base64'));
  });
  // The nightly clean-up (a manager turns it on): once a night, in the first minutes after midnight (or the first
  // minute the server is up before 6am). Turning it on during the day waits for that night.
  const staleNightly = (() => {
    const LAST = 'auto_close_last';
    return { tick(at = new Date()) {
      const s = getSettings();
      if (s.auto_close_stale !== '1') return null;
      const today = localDate(at.toISOString());
      const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz(), hour: '2-digit', hourCycle: 'h23' }).format(at));
      if (s[LAST] === today || hour >= 6) return null;
      q("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(LAST, today);
      const r = closeStale(null, null, 'Left open: closed automatically overnight');
      if (r.closed) { ridesChanged(); live.soon('rides', 300); console.log(new Date().toLocaleString(), `[rides] Closed ${r.closed} ride(s) left open (${r.done} done, ${r.cancelled} cancelled).`); }
      return r;
    } };
  })();
  app.locals.closeStaleNightly = staleNightly.tick;

  // Reminder text about an hour before a ride (Settings → Automatic customer texts). Only for rides
  // booked at least 3 hours ahead (a ride booked this morning doesn't need one), and not when the BDC
  // already called about it. Replying YES confirms it, like the BDC's own confirm text.
  function rideReminders(at = new Date()) {
    const s = getSettings();
    if (s.sms_reminder !== '1' || !sms.configured) return 0;
    const base = String(s.link_base || opts.publicUrl || s.site_url || process.env.PUBLIC_URL || publicBase() || '').trim().replace(/\/+$/, '');
    if (!base) return 0;
    const t = at.getTime(); const iso = (ms) => new Date(ms).toISOString();
    const due = q(`SELECT id, created_at, scheduled_at FROM rides WHERE status IN ('requested','assigned') AND reminded_at IS NULL AND confirm IS NULL
                   AND customer_phone IS NOT NULL AND customer_phone != '' AND scheduled_at >= ? AND scheduled_at <= ?`).all(iso(t + 45 * 60000), iso(t + 65 * 60000))
      .filter((r) => new Date(String(r.created_at).replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(r.created_at) ? '' : 'Z')).getTime() <= new Date(r.scheduled_at).getTime() - 3 * 3600000);
    for (const r of due) {
      q('UPDATE rides SET reminded_at = ? WHERE id = ?').run(now(), r.id); // marked first: never twice, even if the text fails
      notifyCustomer(r.id, 'reminder', base);
    }
    return due.length;
  }
  app.locals.rideReminders = rideReminders;

  app.delete('/api/rides/:id', requireRole('admin'), (req, res) => {
    q('DELETE FROM rides WHERE id = ?').run(Number(req.params.id));
    res.json({ ok: true });
  });

  return { rideReminders, staleNightly };
}

module.exports = { mountRideTools };
