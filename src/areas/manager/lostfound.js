// Lost and found: something left in the van. A driver (or the desk) notes what it is, on which ride,
// with a photo if they like; the customer can get a text in their language; the desk keeps a short
// list until it's picked up. Switched on under Settings → Features (it starts off).
function setupTables(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS lost_items (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    ride_id     INTEGER REFERENCES rides(id) ON DELETE SET NULL,
    what        TEXT NOT NULL,
    photo       TEXT,
    found_by    INTEGER,
    found_at    TEXT NOT NULL,
    texted      INTEGER NOT NULL DEFAULT 0,
    status      TEXT NOT NULL DEFAULT 'waiting',  -- waiting | returned | let_go (given away or thrown out after a long wait)
    returned_at TEXT,
    returned_by INTEGER
  )`);
  const cols = db.prepare('PRAGMA table_info(lost_items)').all().map((c) => c.name);
  if (!cols.includes('nudged_at')) db.exec('ALTER TABLE lost_items ADD COLUMN nudged_at TEXT'); // when the desk was reminded it's still waiting
}
const NUDGE_DAYS = 14;

const PHOTO = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;

function mountLost(app, ctx) {
  const { db, q, requireRole, bad, now, getSettings, sms, toE164, smsLog, contactPhone, canAct, live } = ctx;
  setupTables(db);
  const staff = (u) => canAct(u, 'advisor') || canAct(u, 'admin');
  const first = (n) => String(n || '').split(' ')[0];
  const clean = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, max) : '');
  const SELECT = `SELECT l.*, r.customer_name, r.customer_phone, r.scheduled_at, r.type, r.lang, r.cleared_at, f.name AS found_name, b.name AS returned_name
    FROM lost_items l LEFT JOIN rides r ON r.id = l.ride_id LEFT JOIN users f ON f.id = l.found_by LEFT JOIN users b ON b.id = l.returned_by`;
  const out = (l, u) => ({
    id: l.id, what: l.what, has_photo: !!l.photo, found_at: l.found_at, found_by: l.found_name || '', texted: !!l.texted,
    status: l.status, returned_at: l.returned_at, returned_by: l.returned_name || '',
    days: Math.floor((Date.now() - new Date(l.found_at)) / 86400000),
    ride: l.ride_id ? { id: l.ride_id, at: l.scheduled_at, type: l.type,
      customer: l.cleared_at ? '' : staff(u) ? l.customer_name : first(l.customer_name),
      phone: !l.cleared_at && staff(u) ? l.customer_phone || '' : '' } : null,
  });
  const textFor = (what, es) => {
    const s = getSettings(); const dealer = s.dealer_name || 'The shuttle'; const phone = contactPhone();
    return es
      ? `${dealer}: encontramos algo que se quedó en el shuttle después de su viaje: ${what}. Se lo guardamos. Responda a este mensaje${phone ? ` o llame al ${phone}` : ''} para recuperarlo.`
      : `${dealer}: we found something left in the shuttle after your ride: ${what}. We're keeping it safe for you. Reply to this text${phone ? ` or call ${phone}` : ''} to get it back.`;
  };

  // The rides it could be from: finished in the last day (a driver sees their own).
  app.get('/api/lost/rides', requireRole('driver', 'advisor'), (req, res) => {
    const mine = !staff(req.user);
    const rows = q(`SELECT id, customer_name, type, scheduled_at, completed_at, driver_id FROM rides
      WHERE status = 'completed' AND cleared_at IS NULL AND completed_at >= ? ${mine ? 'AND driver_id = ?' : ''} ORDER BY completed_at DESC LIMIT 40`)
      .all(...[new Date(Date.now() - 36 * 3600000).toISOString(), ...(mine ? [req.user.id] : [])]);
    res.json({ rides: rows.map((r) => ({ id: r.id, customer: mine ? first(r.customer_name) : r.customer_name, type: r.type, at: r.completed_at || r.scheduled_at })), texting: !!sms.configured });
  });
  app.get('/api/lost', requireRole('driver', 'advisor'), (req, res) => {
    const all = req.query.show === 'all';
    const mine = !staff(req.user);
    const rows = q(`${SELECT} WHERE ${all ? "(l.status = 'waiting' OR l.returned_at >= ?)" : "l.status = 'waiting'"} ${mine ? 'AND l.found_by = ?' : ''} ORDER BY l.id DESC LIMIT 100`)
      .all(...[...(all ? [new Date(Date.now() - 60 * 86400000).toISOString()] : []), ...(mine ? [req.user.id] : [])]);
    res.json({ items: rows.map((l) => out(l, req.user)) });
  });
  app.post('/api/lost', requireRole('driver', 'advisor'), (req, res) => {
    const b = req.body || {};
    const what = clean(b.what, 120);
    if (what.length < 2) return bad(res, 'Say what was left behind (a phone, an umbrella…).');
    let ride = null;
    if (b.ride_id != null && b.ride_id !== '') {
      ride = q('SELECT id, driver_id, customer_phone, lang, cleared_at FROM rides WHERE id = ?').get(Number(b.ride_id));
      if (!ride || ride.cleared_at) return bad(res, 'Ride not found.', 404);
      if (!staff(req.user) && ride.driver_id !== req.user.id) return bad(res, 'Pick one of your own rides.', 403);
    }
    const photo = b.photo || null;
    if (photo && (typeof photo !== 'string' || !PHOTO.test(photo) || photo.length > 2_800_000)) return bad(res, 'That photo didn’t come through. Try again.');
    const id = Number(q('INSERT INTO lost_items (ride_id, what, photo, found_by, found_at) VALUES (?, ?, ?, ?, ?)').run(ride ? ride.id : null, what, photo, req.user.id, now()).lastInsertRowid);
    // Text the customer (in their language), if asked and we can.
    let texted = false;
    const to = ride && b.text_customer && sms.configured ? toE164(ride.customer_phone || '') : null;
    if (to) {
      const body = textFor(what, ride.lang === 'es'); texted = true;
      q('UPDATE lost_items SET texted = 1 WHERE id = ?').run(id);
      Promise.resolve().then(() => sms.send(to, body)).then(() => smsLog(ride.id, 'lost_item', to, body, 'sent'))
        .catch((e) => { smsLog(ride.id, 'lost_item', to, body, 'failed', e.message); console.error('Text failed:', e.message); });
    }
    live.soon('lost', 300);
    res.status(201).json({ item: out(q(`${SELECT} WHERE l.id = ?`).get(id), req.user), texted });
  });
  app.patch('/api/lost/:id', requireRole('advisor'), (req, res) => {
    const l = q('SELECT * FROM lost_items WHERE id = ?').get(Number(req.params.id));
    if (!l) return bad(res, 'Not found.', 404);
    const st = (req.body || {}).status;
    if (!['returned', 'waiting', 'let_go'].includes(st)) return bad(res, 'Mark it picked up, let go, or waiting.');
    if (st !== 'waiting') q('UPDATE lost_items SET status = ?, returned_at = ?, returned_by = ? WHERE id = ?').run(st, now(), req.user.id, l.id);
    else q("UPDATE lost_items SET status = 'waiting', returned_at = NULL, returned_by = NULL WHERE id = ?").run(l.id);
    live.soon('lost', 300);
    res.json({ item: out(q(`${SELECT} WHERE l.id = ?`).get(l.id), req.user) });
  });
  app.get('/api/lost/:id/photo', requireRole('driver', 'advisor'), (req, res) => {
    const l = q('SELECT photo, found_by FROM lost_items WHERE id = ?').get(Number(req.params.id));
    if (!l || !l.photo) return res.status(404).end();
    if (!staff(req.user) && l.found_by !== req.user.id) return res.status(403).end();
    const m = /^data:([^;]+);base64,(.*)$/s.exec(l.photo);
    res.type(m[1]).set('Cache-Control', 'private, max-age=86400').send(Buffer.from(m[2], 'base64'));
  });
  // Still waiting after two weeks: remind the desk once to call the customer again, or let it go.
  const nudge = (at = new Date()) => {
    const old = q(`${SELECT} WHERE l.status = 'waiting' AND l.nudged_at IS NULL AND l.found_at < ? ORDER BY l.id`).all(new Date(at.getTime() - NUDGE_DAYS * 86400000).toISOString());
    if (!old.length) return 0;
    const mark = q('UPDATE lost_items SET nudged_at = ? WHERE id = ?'); for (const l of old) mark.run(at.toISOString(), l.id);
    const ids = q("SELECT id FROM users WHERE active = 1 AND role IN ('admin', 'advisor') AND COALESCE(support, 0) = 0").all().map((u) => u.id);
    const title = old.length === 1 ? `🧳 Still waiting: ${old[0].what}` : `🧳 ${old.length} things in lost and found are still waiting`;
    if (ids.length && ctx.push) Promise.resolve(ctx.push.notifyUsers(ids, { title, body: `Found over ${NUDGE_DAYS} days ago. Call the customer once more, or mark it “Let it go”.`, tag: 'lost-nudge', url: '/advisor' })).catch((e) => console.error('Notification failed:', e.message));
    live.soon('lost', 300);
    return old.length;
  };
  // Photos of things picked up over 30 days ago aren't needed any more.
  return { nudge, tidy: () => { q("UPDATE lost_items SET photo = NULL WHERE status <> 'waiting' AND photo IS NOT NULL AND returned_at < ?").run(new Date(Date.now() - 30 * 86400000).toISOString()); nudge(); } };
}

module.exports = { mountLost };
