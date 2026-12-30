// driver photos and tips, "I'm here", and how long the wait is
// Part of the shuttle server: mounted from src/app.js with the helpers it uses.
const { KM_TO_MI } = require('../../routing');
const { distanceKm } = require('../../priority');

function mountDriverBits(app, kit) {
  const {
    IS_DRIVER, MAX_TIPS, RIDE_SELECT, TIP_SERVICES, atomic, bad, baseUrl, briefly, dealerOrigin,
    freshSpot, getSettings, liveRoute, notifyCustomer, now, publicUser, q, requireRole, ridesVersion,
    tipHandle, tipList
  } = kit; // ridesVersion: read through a function (it is set later or can change)

  // ---------- driver photos ----------
  // A small JPEG the phone makes from the camera or a picture (the page shrinks it first).
  // Customers see it on their tracking page; staff see it in the staff list.
  function sendPhoto(res, photo) {
    const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(photo || '');
    if (!m) return bad(res, 'No photo.', 404);
    res.type('image/jpeg').set('Cache-Control', 'private, max-age=86400').send(Buffer.from(m[1], 'base64'));
  }
  function savePhoto(userId, image, res) {
    if (image === null) { q('UPDATE users SET photo = NULL, photo_v = NULL WHERE id = ?').run(userId); return true; }
    const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(image || ''));
    if (!m) { bad(res, 'Pick a photo.'); return false; }
    const bytes = Buffer.from(m[1], 'base64');
    if (bytes.length > 150 * 1024) { bad(res, 'That photo is too big. Try another one.'); return false; }
    if (!(bytes[0] === 0xff && bytes[1] === 0xd8)) { bad(res, 'Pick a photo.'); return false; }
    q('UPDATE users SET photo = ?, photo_v = COALESCE(photo_v, 0) + 1 WHERE id = ?').run(`data:image/jpeg;base64,${bytes.toString('base64')}`, userId);
    return true;
  }
  app.get('/api/users/:id/photo', requireRole(), (req, res) => sendPhoto(res, (q('SELECT photo FROM users WHERE id = ?').get(Number(req.params.id)) || {}).photo));
  app.post('/api/me/photo', requireRole('driver'), (req, res) => {
    if (!savePhoto(req.user.id, req.body && req.body.image, res)) return;
    res.json({ user: publicUser(q('SELECT * FROM users WHERE id = ?').get(req.user.id)) });
  });
  // The driver's own tip links: add one (or change the one on that service), or take one off.
  const saveTips = (id, list) => q('UPDATE users SET tips = ? WHERE id = ?').run(list.length ? JSON.stringify(list.map(({ service, handle }) => ({ service, handle }))) : null, id);
  const meNow = (id) => publicUser(q('SELECT * FROM users WHERE id = ?').get(id));
  app.post('/api/me/tips', requireRole('driver'), (req, res) => {
    const b = req.body || {}; const service = String(b.service || '');
    if (q('SELECT tips_off FROM users WHERE id = ?').get(req.user.id).tips_off) return bad(res, 'A manager has turned off tips for you.', 403);
    if (!Object.hasOwn(TIP_SERVICES, service)) return bad(res, 'Pick where customers can tip you.');
    const h = tipHandle(service, b.handle);
    if (!h) return bad(res, TIP_SERVICES[service].ask);
    const list = tipList(q('SELECT tips FROM users WHERE id = ?').get(req.user.id)).filter((x) => x.service !== service);
    if (list.length >= MAX_TIPS) return bad(res, `You can add up to ${MAX_TIPS}. Remove one first.`);
    saveTips(req.user.id, [...list, { service, handle: h }]);
    res.json({ user: meNow(req.user.id) });
  });
  app.delete('/api/me/tips/:service', requireRole('driver'), (req, res) => {
    saveTips(req.user.id, tipList(q('SELECT tips FROM users WHERE id = ?').get(req.user.id)).filter((x) => x.service !== req.params.service));
    res.json({ user: meNow(req.user.id) });
  });
  app.delete('/api/me/photo', requireRole(), (req, res) => { savePhoto(req.user.id, null); res.json({ user: publicUser(q('SELECT * FROM users WHERE id = ?').get(req.user.id)) }); });
  app.post('/api/users/:id/photo', requireRole('admin'), (req, res) => {
    const u = q('SELECT id FROM users WHERE id = ?').get(Number(req.params.id));
    if (!u) return bad(res, 'User not found.', 404);
    if (!savePhoto(u.id, req.body && req.body.image === null ? null : req.body && req.body.image, res)) return;
    res.json({ user: publicUser(q('SELECT * FROM users WHERE id = ?').get(u.id)) });
  });

  // ---------- "I'm here" ----------
  // The driver taps it at the pick-up spot (the customer's address, or the dealership for a
  // drop off). The customer gets a text (if texting is on) and their tracking page shows
  // "Your shuttle is here" with a wait timer. Tapping it again undoes it.
  app.post('/api/rides/:id/arrived', requireRole('driver'), atomic((req, res) => {
    const ride = q('SELECT * FROM rides WHERE id = ?').get(Number(req.params.id));
    if (!ride) return bad(res, 'Ride not found.', 404);
    if (ride.driver_id !== req.user.id && req.user.role !== 'admin') return bad(res, 'Take this ride first.', 403);
    if (!['assigned', 'en_route'].includes(ride.status)) return bad(res, 'This ride isn’t waiting for a pick up.', 409);
    if (req.body && req.body.undo) {
      q('UPDATE rides SET arrived_at = NULL, customer_reply = NULL, customer_reply_at = NULL, updated_at = ? WHERE id = ?').run(now(), ride.id);
    } else {
      if (ride.arrived_at) return res.json({ ride: q(`${RIDE_SELECT} WHERE r.id = ?`).get(ride.id) });
      q(`UPDATE rides SET arrived_at = ?, customer_reply = NULL, customer_reply_at = NULL, status = 'en_route',
         en_route_at = COALESCE(en_route_at, ?), updated_at = ? WHERE id = ?`).run(now(), now(), now(), ride.id);
      notifyCustomer(ride.id, 'arrived', baseUrl(req));
    }
    res.json({ ride: q(`${RIDE_SELECT} WHERE r.id = ?`).get(ride.id) });
  }));

  // ---------- how long is the wait right now? ----------
  // A rough "a shuttle can get to you in about N minutes", for the request page and the
  // advisor and BDC desks. Each van on shift is free when its planned route ends (or after
  // ~20 min per open ride without one); rides already waiting take the first free vans;
  // then it's the drive from the dealership (or the free van) to the customer.
  const AVG_RIDE_MS = 20 * 60000;
  const driveMin = (a, b) => (a && b ? Math.max(3, Math.round(((distanceKm(a, b) * KM_TO_MI * 1.35) / 28) * 60)) : 10);
  function estimateWait(point) {
    const vans = q(`SELECT u.* FROM users u WHERE ${IS_DRIVER()} AND u.active = 1 AND u.on_duty = 1`).all();
    if (!vans.length) return { on_duty: 0, out: 0, wait_min: null, level: 'closed' };
    const t0 = Date.now(); const dealer = dealerOrigin();
    const free = vans.map((d) => {
      const open = q("SELECT COUNT(*) AS n FROM rides WHERE driver_id = ? AND status IN ('assigned','en_route','onboard')").get(d.id).n;
      const rt = open ? liveRoute(d) : null;
      let t = rt && rt.finish_at ? Math.max(t0, new Date(rt.finish_at).getTime()) : t0 + open * AVG_RIDE_MS;
      if (d.break_kind) t = Math.max(t, d.break_back ? Date.parse(d.break_back) : t0 + 15 * 60000);
      // A free van counts from where it is, unless that's over an hour from the base: then it's
      // almost always a phone signed in somewhere else (testing, a wrong location), not a real van.
      const spot = open ? null : freshSpot(d);
      const from = open ? dealer : (spot && driveMin(spot, dealer) <= 60 ? spot : dealer);
      return { t, from, busy: open > 0 };
    });
    const waiting = q("SELECT COUNT(*) AS n FROM rides WHERE driver_id IS NULL AND status = 'requested' AND scheduled_at <= ?")
      .get(new Date(t0 + 30 * 60000).toISOString()).n;
    for (let i = 0; i < waiting; i++) { const f = free.reduce((a, b) => (b.t < a.t ? b : a)); f.t = Math.max(f.t, t0) + AVG_RIDE_MS; f.from = dealer; f.busy = true; }
    const target = point || dealer;
    const best = Math.min(...free.map((f) => (f.t - t0) / 60000 + driveMin(f.from, target)));
    const wait = Math.max(5, Math.ceil(best / 5) * 5);
    // Each business sets what counts as busy (Settings → Rides & customers); a city shuttle and a
    // rural dealership have very different normal waits.
    const { busyAt, veryBusyAt, fullAt } = busyLevels();
    return { on_duty: vans.length, out: free.filter((f) => f.busy).length, wait_min: wait,
      level: wait < busyAt ? 'quiet' : wait < veryBusyAt ? 'busy' : 'very_busy', full: wait >= fullAt,
      pct: Math.min(100, Math.round((wait / fullAt) * 100)), levels: { busy: busyAt, very_busy: veryBusyAt, full: fullAt } };
  }
  function busyLevels() {
    const s = getSettings(); const n = (k, d) => { const v = Number(s[k]); return Number.isFinite(v) && v > 0 ? v : d; };
    const busyAt = n('busy_at_min', 20); const veryBusyAt = Math.max(busyAt, n('very_busy_at_min', 45)); const fullAt = Math.max(veryBusyAt, n('busy_full_min', 60));
    return { busyAt, veryBusyAt, fullAt };
  }
  app.get('/api/wait', (req, res) => {
    const lat = Number(req.query.lat); const lng = Number(req.query.lng);
    const point = req.query.type !== 'dropoff' && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
      ? { lat: Math.round(lat * 100) / 100, lng: Math.round(lng * 100) / 100 } : null;
    res.type('json').set('Cache-Control', 'no-store')
      .send(briefly(`wait|${ridesVersion()}|${point ? `${point.lat},${point.lng}` : '-'}`, 15000, () => JSON.stringify(estimateWait(point))));
  });

  return { estimateWait, sendPhoto };
}

module.exports = { mountDriverBits };
