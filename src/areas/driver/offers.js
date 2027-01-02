// nearby ride offers, and the drivers list
// Part of the shuttle server: mounted from src/app.js with the helpers it uses.
const { KM_TO_MI, STOP_MINUTES, estimateMatrix, planTrip } = require('../../routing');
const { distanceKm } = require('../../priority');

function mountOffers(app, kit) {
  const {
    FRESH_MS, IS_DRIVER, OPEN_STATUSES, RIDE_SELECT, bad, brief, bus, cap, dealerOrigin, featureOn,
    freshSpot, getSettings, jobsHere, live, liveRoute, now, num, opts, placeWord, preferredOf,
    geocode, publicUser, push, q, quietly, requireRole, resting, ridesChanged, ridesVersion, roadRouter, withLinks
  } = kit; // ridesVersion: read through a function (it is set later or can change)

  // ---------- nearby ride offers ----------
  // A ride waiting for a driver is offered to the closest free driver (no rides, or just
  // finishing one) with a ding and a phone notification. They accept or pass; if they
  // pass or don't answer in time, it goes to the next closest driver.
  const OFFER_SECONDS = 90;
  // A driver who is moving shouldn't be reading the phone: the ding is read out loud to them,
  // and they get longer to answer, so they can wait until they've stopped.
  const MOVING_OFFER_SECONDS = 180;
  const MOVING_MPS = 3; // about 7 mph
  let sweepTimer = null;
  function scheduleOfferSweep() {
    if (!featureOn('offers') || resting()) return; // ride offers turned off, or the business is paused
    if (opts.noTimers || sweepTimer) return; // tests run app.locals.offerSweep themselves
    if (!bus.jobs) { bus.ask('jobs', 'sweep').catch(() => {}); return; } // one copy hands out offers
    sweepTimer = setTimeout(() => {
      sweepTimer = null;
      try { if (offerSweep().length) { ridesChanged(); live.soon('rides', 300); } } catch (e) { console.error('Ride offers failed:', e.message); }
    }, 1000);
    if (sweepTimer.unref) sweepTimer.unref();
  }
  function offerSweep(at = new Date()) {
    const nowIso = at.toISOString();
    // Close offers that ran out of time, or whose ride was taken or cancelled.
    q(`UPDATE ride_offers SET status = 'expired', responded_at = ? WHERE status = 'pending'
       AND (expires_at <= ? OR ride_id NOT IN (SELECT id FROM rides WHERE status = 'requested' AND driver_id IS NULL))`).run(nowIso, nowIso);
    if (resting() || getSettings().ride_offers !== '1') return []; // off, or the business is paused
    const soon = new Date(at.getTime() + 90 * 60000).toISOString(); // rides due in the next 90 minutes (or late)
    const rides = q(`SELECT * FROM rides WHERE status = 'requested' AND driver_id IS NULL AND scheduled_at <= ?
                     AND id NOT IN (SELECT ride_id FROM ride_offers WHERE status = 'pending')
                     ORDER BY priority = 'urgent' DESC, scheduled_at`).all(soon);
    if (!rides.length) return [];
    // A pick up with no map pin (its address wasn't found when it was booked): look it up once
    // more before offering it, so the distance on the ding is to the customer, not the dealership.
    const ready = rides.filter((r) => !(r.type === 'pickup' && r.lat == null && findPin(r)));
    if (!ready.length) return [];
    let drivers = q(`SELECT u.*, (SELECT COUNT(*) FROM rides r WHERE r.driver_id = u.id AND r.status IN ('assigned','en_route','onboard')) AS load,
                       (SELECT COALESCE(SUM(r.passengers), 0) FROM rides r WHERE r.driver_id = u.id AND r.status = 'onboard') AS riding,
                       (SELECT v.seats FROM vehicles v WHERE v.id = u.vehicle_id) AS seats,
                       (SELECT v.accessible FROM vehicles v WHERE v.id = u.vehicle_id) AS van_accessible
                     FROM users u WHERE ${IS_DRIVER()} AND u.active = 1 AND u.on_duty = 1 AND u.break_kind IS NULL AND u.last_lat IS NOT NULL AND u.last_loc_at >= ?
                     AND u.id NOT IN (SELECT driver_id FROM ride_offers WHERE status = 'pending')`)
      .all(new Date(at.getTime() - 10 * 60000).toISOString());
    const dealer = dealerOrigin();
    // Rotation: a busy driver heading back to the dealership (next stop is the dealership, or
    // within 3 miles of it) can take a ride waiting within 3 miles of where they are: drop
    // the customers off, then grab the next one. Their route updates when they take it.
    const ROTATION_KM = 3 / KM_TO_MI;
    drivers = drivers.map((d) => {
      if (d.load <= 1) return d; // free, or only finishing one ride
      if (!d.riding || d.load >= 4) return null; // rotation is for a van coming back with customers on board
      const here = { lat: d.last_lat, lng: d.last_lng };
      const next = d.route_json ? liveRoute(d)?.stops?.[0] : null;
      const back = (next && next.kind === 'dealer') || distanceKm(here, dealer) <= ROTATION_KM;
      return back ? { ...d, rotation: true } : null;
    }).filter(Boolean);
    const recent = new Date(at.getTime() - 30 * 60000).toISOString();
    const made = [];
    for (const r of ready) {
      if (!drivers.length) break;
      const passed = new Set(q(`SELECT driver_id FROM ride_offers WHERE ride_id = ? AND status IN ('declined','expired') AND created_at >= ?`)
        .all(r.id, recent).map((x) => x.driver_id));
      // Pick ups: go to the customer. Drop offs: the customer is at the dealership.
      // A pick up still without a pin is offered to the driver closest to the dealership (a
      // best guess), and the ding says the address isn't on the map instead of a distance.
      const noPin = r.type === 'pickup' && r.lat == null;
      const target = r.type === 'pickup' && !noPin ? { lat: r.lat, lng: r.lng } : dealer;
      const fav = preferredOf(r.customer_phone);
      const best = drivers.filter((d) => !passed.has(d.id)
        && (!r.accessible || d.van_accessible) // a wheelchair ride only goes to a van with a lift or ramp
        && (d.rotation ? (!d.seats || r.passengers <= d.seats) && distanceKm({ lat: d.last_lat, lng: d.last_lng }, target) <= ROTATION_KM // close by; seats free up at the dealership
          : (!d.seats || d.riding + r.passengers <= d.seats))) // room in the van
        .map((d) => ({ d, km: distanceKm({ lat: d.last_lat, lng: d.last_lng }, target) + d.load * 2.5 - (fav && fav.id === d.id && !d.load ? 1e6 : 0) })) // busy drivers count as a bit further away; a free preferred driver goes first
        .sort((a, b) => a.km - b.km)[0];
      if (!best) continue;
      // A quick straight-line guess first; announce() checks it on real roads before the ding.
      const here = { lat: best.d.last_lat, lng: best.d.last_lng };
      const trip = tripPoints(best.d, r, target, dealer);
      const guess = tripNumbers(estimateMatrix(trip.points), trip);
      const miles = noPin ? null : guess.miles; const minutes = noPin ? null : guess.minutes;
      const moving = Number(best.d.last_speed) >= MOVING_MPS ? 1 : 0;
      const id = Number(q('INSERT INTO ride_offers (ride_id, driver_id, miles, minutes, extra_minutes, moving, busy, ready, created_at, expires_at, rotation) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)')
        .run(r.id, best.d.id, miles, minutes, noPin ? null : guess.extra, moving, best.d.load && !best.d.rotation ? 1 : 0, nowIso, new Date(at.getTime() + (moving ? MOVING_OFFER_SECONDS : OFFER_SECONDS) * 1000).toISOString(), best.d.rotation ? 1 : 0).lastInsertRowid);
      drivers = drivers.filter((d) => d.id !== best.d.id);
      made.push({ id, ride_id: r.id, driver_id: best.d.id, miles, minutes, extra_minutes: noPin ? null : guess.extra });
      const job = announce({ id, ride: r, driver: best.d, trip, noPin, guess, here });
      if (opts.noTimers) announcing.push(job); // tests wait for the ding with app.locals.offersSent()
    }
    return made;
  }
  const announcing = [];

  // Where the driver really starts from for the extra-minutes sum: a driver finishing their
  // last ride goes to that ride's stop first; everyone else starts from where they are now.
  function startOf(d) {
    const here = { lat: d.last_lat, lng: d.last_lng };
    if (d.rotation || !d.load) return here;
    const r = q("SELECT type, status, lat, lng FROM rides WHERE driver_id = ? AND status IN ('assigned','en_route','onboard') ORDER BY scheduled_at LIMIT 1").get(d.id);
    if (!r || r.lat == null) return here;
    if (r.type === 'dropoff') return { lat: r.lat, lng: r.lng }; // drop this customer off first
    return r.status === 'onboard' ? here : { lat: r.lat, lng: r.lng }; // a pick up not made yet: that stop first
  }
  // The points for one drive-times lookup: 0 here, 1 start, 2 the customer (or dealership), 3 the
  // dealership, 4 a drop off's address. Extra minutes = the trip with this ride, minus going straight back.
  function tripPoints(d, r, target, dealer) {
    const points = [{ lat: d.last_lat, lng: d.last_lng }, startOf(d), target, dealer];
    const drop = r.type === 'dropoff' && r.lat != null;
    if (drop) points.push({ lat: r.lat, lng: r.lng });
    return { points, drop, pickup: r.type === 'pickup' };
  }
  function tripNumbers(m, trip) {
    const min = (i, j) => m.seconds[i][j] / 60;
    const miles = Math.round((m.meters[0][2] / 1609.344) * 10) / 10;
    const minutes = Math.max(1, Math.round(min(0, 2)));
    let extra = null;
    if (trip.pickup) extra = min(1, 2) + STOP_MINUTES + min(2, 3) - min(1, 3);
    else if (trip.drop) extra = min(3, 4) + STOP_MINUTES + min(4, 3); // out from the dealership and back
    return { miles, minutes, extra: extra == null ? null : Math.max(1, Math.round(extra)) };
  }
  const withinSeconds = (p, s) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('slow')), s * 1000))]);

  // The ding: real road distance and drive times when the map service answers within a few
  // seconds (the straight-line guess otherwise), then the phone notification and the pop-up.
  async function announce({ id, ride: r, driver: d, trip, noPin, guess }) {
    let n = guess;
    const router = noPin ? null : roadRouter();
    if (router) {
      try {
        n = tripNumbers(await withinSeconds(router.matrix(trip.points), 4), trip);
        q('UPDATE ride_offers SET miles = ?, minutes = ?, extra_minutes = ? WHERE id = ?').run(n.miles, n.minutes, n.extra, id);
      } catch { /* the guess stands */ }
    }
    const o = q('SELECT status FROM ride_offers WHERE id = ?').get(id);
    if (!o || o.status !== 'pending') return; // taken back while the roads were checked
    q('UPDATE ride_offers SET ready = 1 WHERE id = ?').run(id); // the driver's screen shows it from now on
    const back = n.extra ? ` · adds about ${n.extra} min before you're back` : '';
    const where = noPin ? `${r.address || 'address'} isn't on the map, so check it before you go`
      : r.type === 'pickup' ? `${n.miles} mi away (about ${n.minutes} min)${back}` : `customer is at the ${placeWord()}, ${n.miles} mi from you${back}`;
    quietly(push.notifyUsers([d.id], {
      title: d.rotation ? '🔄 On your way back: ride near you' : d.load ? '🚐 Ride near you when you finish' : "🚐 You're free: ride near you",
      body: `${r.type === 'pickup' ? 'Pick up' : 'Drop off'} ${r.customer_name} · ${where}. Want it?`,
      tag: `offer-${id}`, url: '/driver', offer_id: id, kind: 'offer',
    }));
    live.send('offer', { id }, { userId: d.id }); // pops up right away on that driver's phone
  }

  // Pick ups without a pin get one more address lookup (once each). true = still looking.
  const pinTried = new Map(); // ride id -> 'looking' | 'done'
  function findPin(r) {
    const state = pinTried.get(r.id);
    if (state === 'done') return false;
    if (state === 'looking') return true;
    if (!r.address || (opts.noTimers && !opts.geocoder)) { pinTried.set(r.id, 'done'); return false; } // tests: no real lookups
    pinTried.set(r.id, 'looking');
    if (pinTried.size > 500) pinTried.delete(pinTried.keys().next().value);
    Promise.resolve().then(() => geocode(r.address)).then((found) => {
      const f = Array.isArray(found) ? found[0] : found;
      if (f && Number.isFinite(Number(f.lat)) && Number.isFinite(Number(f.lng))) {
        q('UPDATE rides SET lat = ?, lng = ? WHERE id = ? AND lat IS NULL').run(Number(f.lat), Number(f.lng), r.id);
        live.soon('rides', 300);
      }
    }).catch(() => { /* offered without a pin */ }).finally(() => { pinTried.set(r.id, 'done'); scheduleOfferSweep(); });
    return true;
  }
  bus.answer('sweep', () => { scheduleOfferSweep(); return true; });
  app.locals.offersSent = () => Promise.all(announcing.splice(0));
  app.locals.offerSweep = (...a) => { const made = offerSweep(...a); if (made.length) { ridesChanged(); live.soon('rides', 300); } return made; };
  if (jobsHere) setInterval(() => { if (resting()) return; try { if (offerSweep().length) { ridesChanged(); live.soon('rides', 300); } } catch (e) { console.error('Ride offers failed:', e.message); } }, 15000).unref();

  app.get('/api/offers/mine', requireRole('driver'), (req, res) => {
    const o = q(`SELECT o.*, r.customer_name, r.type, r.address, r.lat, r.lng, r.scheduled_at, r.passengers, r.priority, r.notes
                 FROM ride_offers o JOIN rides r ON r.id = o.ride_id
                 WHERE o.driver_id = ? AND o.status = 'pending' AND o.ready = 1 AND o.expires_at > ? ORDER BY o.id DESC LIMIT 1`).get(req.user.id, now());
    res.json({ offer: o ? { ...o, seconds_left: Math.max(0, Math.round((new Date(o.expires_at) - Date.now()) / 1000)) } : null });
  });
  app.post('/api/offers/:id/:answer', requireRole('driver'), (req, res) => {
    const answer = req.params.answer;
    if (!['accept', 'decline'].includes(answer)) return bad(res, 'Not found.', 404);
    const o = q('SELECT * FROM ride_offers WHERE id = ? AND driver_id = ?').get(Number(req.params.id), req.user.id);
    if (!o) return bad(res, 'Offer not found.', 404);
    if (o.status !== 'pending' || o.expires_at <= now()) return bad(res, o.status === 'accepted' ? 'You already took this ride.' : 'This offer has ended.', 409);
    if (answer === 'decline') {
      q("UPDATE ride_offers SET status = 'declined', responded_at = ? WHERE id = ?").run(now(), o.id);
      scheduleOfferSweep(); // offer it to the next closest driver
      return res.json({ ok: true });
    }
    const took = q("UPDATE rides SET driver_id = ?, vehicle_id = ?, status = 'assigned', updated_at = ? WHERE id = ? AND driver_id IS NULL AND status = 'requested'")
      .run(req.user.id, req.user.vehicle_id, now(), o.ride_id).changes;
    q('UPDATE ride_offers SET status = ?, responded_at = ? WHERE id = ?').run(took ? 'accepted' : 'expired', now(), o.id);
    if (!took) return bad(res, 'Someone else just took this ride.', 409);
    scheduleOfferSweep();
    const ride = withLinks(req, q(`${RIDE_SELECT} WHERE r.id = ?`).get(o.ride_id));
    // A driver with a saved route gets the new ride worked into it (dealership stop, seats and all).
    const me = q('SELECT * FROM users WHERE id = ?').get(req.user.id);
    const current = liveRoute(me);
    if (!current) return res.json({ ok: true, ride });
    const ids = [...new Set([...current.stops.flatMap((x) => [x.ride_id, ...(x.drop_ids || []), ...(x.load_ids || [])]).filter(Boolean), o.ride_id])]
      .filter((id) => q("SELECT 1 FROM rides WHERE id = ? AND driver_id = ? AND status IN ('assigned','en_route','onboard')").get(id, me.id));
    buildRoute({ body: { ride_ids: ids }, user: me })
      .then((built) => { q('UPDATE users SET route_json = ? WHERE id = ?').run(JSON.stringify(built.route), me.id); live.soon('drivers', 300); res.json({ ok: true, ride, route: built.route }); })
      .catch((e) => { console.error(new Date().toLocaleString(), `[routes] Couldn't add the ride to ${me.name}'s route: ${e.message}`); res.json({ ok: true, ride, route_note: 'Plan your route again to fit this ride in.' }); });
  });

  const MAX_ROUTE_RIDES = 12;
  const keepOrderRequested = (req) => !!(req.body && req.body.keep_order); // saving a route already previewed: same start
  async function buildRoute(req) {
    const asked = (Array.isArray(req.body.ride_ids) ? req.body.ride_ids : []).map(Number).filter(Boolean);
    // Customers already in this driver's van are always part of the trip, whatever was checked.
    const riding = q("SELECT id FROM rides WHERE driver_id = ? AND status = 'onboard'").all(req.user.id).map((r) => r.id);
    const ids = [...new Set([...asked, ...(asked.length ? riding : [])])];
    if (!ids.length) throw new Error('Pick at least one ride for the route.');
    if (ids.length > MAX_ROUTE_RIDES) throw new Error(`A route can have up to ${MAX_ROUTE_RIDES} rides.`);
    const rides = q(`${RIDE_SELECT} WHERE r.id IN (${ids.map(() => '?').join(',')})`).all(...ids);
    for (const r of rides) {
      if (!OPEN_STATUSES.includes(r.status)) throw new Error(`${r.customer_name}'s ride is already ${r.status}.`);
      if (r.driver_id && r.driver_id !== req.user.id) throw new Error(`${r.customer_name}'s ride belongs to ${r.driver_name || 'another driver'}.`);
    }
    if (rides.length !== ids.length) throw new Error('One of those rides no longer exists. Refresh and try again.');
    const dealer = { ...dealerOrigin(), label: cap(placeWord()), kind: 'dealer' };
    const f = req.body.from || {};
    const fromLat = num(f.lat); const fromLng = num(f.lng);
    let start;
    // Start where the van is now. An old location (the phone stopped sharing) would send the
    // route somewhere the van isn't, so then the route starts at the dealership.
    const fresh = freshSpot(req.user);
    const sent = fromLat != null && fromLng != null && Math.abs(fromLat) <= 90 && Math.abs(fromLng) <= 180 ? { lat: fromLat, lng: fromLng } : null;
    if (sent && (keepOrderRequested(req) || !f.at || Date.now() - Number(f.at) < FRESH_MS)) start = { ...sent, label: 'You' };
    else if (fresh) start = { ...fresh, label: 'You' };
    else start = { ...dealer, label: cap(placeWord()) };

    const keepOrder = !!req.body.keep_order;
    // Drop offs need an address; picked-up customers already on board just ride back.
    const skipped = rides.filter((r) => r.lat == null && !(r.type === 'pickup' && r.status === 'onboard')).map((r) => r.customer_name);
    const van = req.user.vehicle_id ? q('SELECT name, seats FROM vehicles WHERE id = ?').get(req.user.vehicle_id) : null;
    const capacity = van && van.seats > 0 ? van.seats : null;
    const tripRides = rides.filter((r) => r.lat != null || (r.type === 'pickup' && r.status === 'onboard')).map((r) => ({
      id: r.id, type: r.type, lat: r.lat, lng: r.lng, people: r.passengers || 1, onboard: r.status === 'onboard',
      due: r.scheduled_at ? Date.parse(r.scheduled_at) : null, urgent: r.priority === 'urgent', name: r.customer_name, address: r.address,
    }));
    // keep_order: save exactly the trip the driver just previewed (and sent to Google Maps),
    // including any dealership stops along the way (0 in the sequence).
    let sequence = null;
    if (keepOrder) {
      const want = Array.isArray(req.body.sequence) ? req.body.sequence.map(Number) : ids;
      const need = tripRides.filter((r) => !(r.type === 'pickup' && r.onboard)).map((r) => r.id);
      const given = want.filter((x) => x !== 0);
      if (given.length !== need.length || !need.every((x) => given.includes(x))) throw new Error('The rides changed. Plan the route again.');
      sequence = want.filter((x, i) => x !== 0 || i === 0 || want[i - 1] !== 0); // no two dealership stops in a row
      if (!Array.isArray(req.body.sequence)) { // older pages: collect drop offs at the dealership before the first one
        const i = sequence.findIndex((x) => { const r = tripRides.find((y) => y.id === x); return r && r.type === 'dropoff' && !r.onboard; });
        if (i >= 0 && distanceKm(start, dealer) >= 0.25) sequence.splice(i, 0, 0);
      }
    }
    const plan = await planTrip({ start, dealer: { ...dealer }, rides: tripRides, router: roadRouter(), capacity, sequence,
      log: (m) => console.log(new Date().toLocaleString(), '[routes]', m) });
    if (capacity && plan.peak > capacity) {
      const e = new Error(keepOrder
        ? `In this order, ${plan.peak} people would be in ${van.name} at once, but it has ${capacity} seats. Plan the route again.`
        : `Too many people for ${van.name}: it has ${capacity} seats, but this trip needs room for ${plan.peak} at once in any order. Uncheck a ride or two and plan again.`);
      e.status = 400; throw e;
    }

    const t0 = Date.now(); let miles = 0; let mins = 0;
    const names = (list) => list.map((r) => r.name).join(', ');
    const out = plan.stops.map((x, i) => {
      miles += x.meters / 1000 * KM_TO_MI; mins += x.seconds / 60;
      let label; let address = x.point.address || getSettings().dealer_address;
      if (x.kind === 'dealer') {
        const bits = [x.off.length ? `drop off ${names(x.off)}` : '', x.on.length ? `pick up ${names(x.on)}` : ''].filter(Boolean).join(' · ');
        label = x.last ? `Back at the ${placeWord()}${x.off.length ? ` (drop off ${names(x.off)})` : ''}` : `${cap(placeWord())}${bits ? `: ${bits}` : ''}`;
        address = getSettings().dealer_address;
      } else label = `${x.kind === 'pickup' ? 'Pick up' : 'Drop off'} ${x.ride.name}`;
      return {
        kind: x.kind, ride_id: x.ride ? x.ride.id : null, label, address, lat: x.point.lat, lng: x.point.lng,
        leg_mi: Math.round(x.meters / 1000 * KM_TO_MI * 10) / 10, leg_min: i === 0 && x.startVisit ? 0 : Math.max(1, Math.round(x.seconds / 60)),
        on_board: x.load, // people in the van after this stop
        eta: new Date(t0 + x.arrive * 1000).toISOString(),
        ...(x.kind === 'dealer' ? { drop_ids: x.off.map((r) => r.id), load_ids: x.on.map((r) => r.id) } : {}),
        // Pick ups only: a drop off's time is when the customer leaves the dealership, not when they get home.
        ...(x.kind === 'pickup' && x.ride.due && x.arrive * 1000 + t0 > x.ride.due + 5 * 60000 ? { late_min: Math.round((x.arrive * 1000 + t0 - x.ride.due) / 60000) } : {}),
      };
    });
    const startLoad = tripRides.filter((r) => r.onboard).reduce((n, r) => n + r.people, 0);
    // Keep the saved path small: round and thin it out.
    let path = plan.path.map(([a, b]) => [Math.round(a * 1e5) / 1e5, Math.round(b * 1e5) / 1e5]);
    if (path.length > 1500) { const step = Math.ceil(path.length / 1500); path = path.filter((_, i) => i % step === 0 || i === path.length - 1); }
    return {
      route: { planned_at: now(), source: plan.source, start: { lat: start.lat, lng: start.lng }, seats: capacity, start_load: startLoad, peak: plan.peak, total_mi: Math.round(miles * 10) / 10,
        total_min: Math.round(plan.finish / 60), finish_at: out.length ? out[out.length - 1].eta : now(), stops: out, path, sequence: plan.sequence },
      skipped, rides,
    };
  }

  app.get('/api/route', requireRole('driver'), (req, res) => {
    res.json({ route: liveRoute(req.user) });
  });
  // Plan (preview) a route; with save: true it becomes the driver's route and any
  // unassigned rides on it are taken by this driver.
  app.post('/api/route', requireRole('driver'), async (req, res) => {
    let built;
    try { built = await buildRoute(req); } catch (e) { return bad(res, e.message); }
    if (req.body.save) {
      for (const r of built.rides) {
        if (r.driver_id) continue;
        const ok = q("UPDATE rides SET driver_id = ?, vehicle_id = ?, status = CASE WHEN status = 'requested' THEN 'assigned' ELSE status END, updated_at = ? WHERE id = ? AND driver_id IS NULL")
          .run(req.user.id, req.user.vehicle_id, now(), r.id).changes;
        if (!ok) return bad(res, `${r.customer_name}'s ride was just taken by someone else. Plan again.`);
      }
      q('UPDATE users SET route_json = ? WHERE id = ?').run(JSON.stringify(built.route), req.user.id);
    }
    res.json({ route: built.route, skipped: built.skipped, saved: !!req.body.save });
  });
  app.delete('/api/route', requireRole('driver'), (req, res) => {
    q('UPDATE users SET route_json = NULL WHERE id = ?').run(req.user.id);
    res.json({ ok: true });
  });

  app.get('/api/drivers', requireRole(), (req, res, next) => {
    const admin = req.user.role === 'admin';
    const key = `drivers|${admin}|${ridesVersion()}`;
    const hit = brief.get(key);
    if (hit && Date.now() - hit.at < 2000) return res.type('json').send(hit.body);
    const send = res.json.bind(res);
    res.json = (data) => { brief.set(key, { at: Date.now(), body: JSON.stringify(data) }); if (brief.size > 200) brief.delete(brief.keys().next().value); return send(data); };
    next();
  }, (req, res) => {
    const rows = q(`SELECT u.*, v.name AS vehicle_name,
                      (SELECT COUNT(*) FROM rides r WHERE r.driver_id = u.id AND r.status IN ('assigned','en_route','onboard')) AS open_rides
                    FROM users u LEFT JOIN vehicles v ON v.id = u.vehicle_id
                    WHERE ${IS_DRIVER()} AND u.active = 1 ORDER BY u.on_duty DESC, u.name`).all();
    // Advisors and drivers see a driver's name and phone (to call them), not their sign-in email.
    const admin = req.user.role === 'admin';
    res.json({ drivers: rows.map((u) => { const d = { ...publicUser(u), vehicle_name: u.vehicle_name, open_rides: u.open_rides }; if (!admin) delete d.email; return d; }) });
  });

  return { scheduleOfferSweep };
}

module.exports = { mountOffers };
