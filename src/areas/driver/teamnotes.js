// Three small things between managers and drivers:
//  1. Messages to all drivers: a manager writes one note, every driver sees it (drivers on shift get a
//     notification) and taps "Got it". The manager sees who has read it.
//  2. A note for the next driver of a van ("Low on gas", "Car seat in the back"). The next driver who
//     starts a shift in that van sees it and taps "Got it", which clears it.
//  3. A gentle break reminder: after a set number of hours on shift with no break, the driver gets
//     "Time for a break?" once. Off until a manager picks the hours.
const MSG_DAYS = 3;    // a message stays on drivers' screens this long, or until they tap Got it
const NOTE_DAYS = 7;   // a van note nobody picked up is forgotten after this

function mountTeamNotes(app, { db, q, requireRole, bad, now, live, push, quietly, getSettings, featureOn, IS_DRIVER }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS team_messages (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      body       TEXT NOT NULL,
      by_id      INTEGER,
      by_name    TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS team_message_to (   -- who it went to, and when they tapped Got it
      message_id INTEGER NOT NULL REFERENCES team_messages(id) ON DELETE CASCADE,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      read_at    TEXT,
      PRIMARY KEY (message_id, user_id)
    );`);
  const vcols = db.prepare('PRAGMA table_info(vehicles)').all().map((c) => c.name);
  for (const [c, t] of [['handoff_note', 'TEXT'], ['handoff_by', 'INTEGER'], ['handoff_by_name', 'TEXT'], ['handoff_at', 'TEXT']]) {
    if (!vcols.includes(c)) db.exec(`ALTER TABLE vehicles ADD COLUMN ${c} ${t}`);
  }
  const ucols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  if (!ucols.includes('break_nudged_at')) db.exec('ALTER TABLE users ADD COLUMN break_nudged_at TEXT');

  const ago = (days) => new Date(Date.now() - days * 86400000).toISOString();
  const clean = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);

  // ---------- 1. messages to all drivers ----------
  app.post('/api/team-messages', requireRole('admin'), (req, res) => {
    const body = clean((req.body || {}).body, 500);
    if (!body) return bad(res, 'Write the message first.');
    const drivers = q(`SELECT u.id, u.on_duty FROM users u WHERE u.active = 1 AND ${IS_DRIVER('u')} AND u.id <> ?`).all(req.user.id);
    if (!drivers.length) return bad(res, 'There are no drivers to send it to yet.');
    const id = Number(q('INSERT INTO team_messages (body, by_id, by_name, created_at) VALUES (?, ?, ?, ?)').run(body, req.user.id, req.user.name, now()).lastInsertRowid);
    const add = q('INSERT OR IGNORE INTO team_message_to (message_id, user_id) VALUES (?, ?)');
    for (const d of drivers) add.run(id, d.id);
    const first = String(req.user.name || '').split(/\s+/)[0] || 'Your manager';
    quietly(push.notifyUsers(drivers.filter((d) => d.on_duty).map((d) => d.id), { title: `📣 ${first}`, body: body.slice(0, 160), tag: `team-msg-${id}`, url: '/driver', kind: 'team' }));
    live.send('notes', { at: now() });
    res.status(201).json({ id, sent_to: drivers.length, on_shift: drivers.filter((d) => d.on_duty).length });
  });
  // The last few messages, with who has read each one.
  app.get('/api/team-messages', requireRole('admin'), (req, res) => {
    const msgs = q('SELECT * FROM team_messages ORDER BY id DESC LIMIT 8').all();
    const to = q('SELECT t.user_id, t.read_at, u.name FROM team_message_to t JOIN users u ON u.id = t.user_id WHERE t.message_id = ? ORDER BY t.read_at IS NULL, u.name');
    res.json({ messages: msgs.map((m) => {
      const list = to.all(m.id);
      return { id: m.id, body: m.body, by: m.by_name, at: m.created_at,
        read: list.filter((x) => x.read_at).map((x) => ({ name: x.name, at: x.read_at })), unread: list.filter((x) => !x.read_at).map((x) => x.name) };
    }) });
  });
  app.delete('/api/team-messages/:id', requireRole('admin'), (req, res) => {
    const n = q('DELETE FROM team_messages WHERE id = ?').run(Number(req.params.id)).changes;
    if (!n) return bad(res, 'Not found.', 404);
    q('DELETE FROM team_message_to WHERE message_id = ?').run(Number(req.params.id));
    live.send('notes', { at: now() });
    res.json({ ok: true });
  });

  // What a driver should see now: unread messages, a note left in their van, and a break nudge.
  function forDriver(me) {
    const messages = q(`SELECT m.id, m.body, m.by_name, m.created_at FROM team_messages m JOIN team_message_to t ON t.message_id = m.id
                        WHERE t.user_id = ? AND t.read_at IS NULL AND m.created_at >= ? ORDER BY m.id`).all(me.id, ago(MSG_DAYS))
      .map((m) => ({ id: m.id, body: m.body, by: m.by_name, at: m.created_at }));
    let handoff = null;
    if (me.on_duty && me.vehicle_id) {
      const v = q('SELECT id, name, handoff_note, handoff_by, handoff_by_name, handoff_at FROM vehicles WHERE id = ?').get(me.vehicle_id);
      if (v && v.handoff_note && v.handoff_by !== me.id && v.handoff_at >= ago(NOTE_DAYS)) handoff = { vehicle_id: v.id, vehicle: v.name, note: v.handoff_note, by: v.handoff_by_name, at: v.handoff_at };
    }
    const brk = breakDue(me);
    return { messages, handoff, break_due: brk ? { hours: brk } : null };
  }
  app.get('/api/driver/notes', requireRole('driver'), (req, res) => {
    res.json(forDriver(q('SELECT * FROM users WHERE id = ?').get(req.user.id)));
  });
  app.post('/api/driver/notes/:id/seen', requireRole('driver'), (req, res) => {
    const n = q('UPDATE team_message_to SET read_at = ? WHERE message_id = ? AND user_id = ? AND read_at IS NULL').run(now(), Number(req.params.id), req.user.id).changes;
    if (n) live.send('notes', { at: now() });
    res.json({ ok: true });
  });

  // ---------- 2. a note for the next driver of this van ----------
  app.post('/api/driver/handoff', requireRole('driver'), (req, res) => {
    const me = q('SELECT * FROM users WHERE id = ?').get(req.user.id);
    const vid = Number((req.body || {}).vehicle_id) || me.vehicle_id;
    if (!vid) return bad(res, 'Pick the van first.');
    const v = q('SELECT id FROM vehicles WHERE id = ?').get(vid); if (!v) return bad(res, 'Not found.', 404);
    const note = clean((req.body || {}).note, 300);
    if (note) q('UPDATE vehicles SET handoff_note = ?, handoff_by = ?, handoff_by_name = ?, handoff_at = ? WHERE id = ?').run(note, me.id, me.name, now(), vid);
    else q('UPDATE vehicles SET handoff_note = NULL, handoff_by = NULL, handoff_by_name = NULL, handoff_at = NULL WHERE id = ? AND handoff_by = ?').run(vid, me.id);
    live.soon('vehicles', 300);
    res.json({ ok: true, note: note || null });
  });
  // The next driver read it: clear it.
  app.post('/api/driver/handoff/seen', requireRole('driver'), (req, res) => {
    const me = q('SELECT * FROM users WHERE id = ?').get(req.user.id);
    const vid = Number((req.body || {}).vehicle_id) || me.vehicle_id;
    if (vid) q('UPDATE vehicles SET handoff_note = NULL, handoff_by = NULL, handoff_by_name = NULL, handoff_at = NULL WHERE id = ? AND COALESCE(handoff_by, 0) <> ?').run(vid, me.id);
    live.soon('vehicles', 300);
    res.json({ ok: true });
  });
  // A manager can clear one too.
  app.delete('/api/vehicles/:id/handoff', requireRole('admin'), (req, res) => {
    q('UPDATE vehicles SET handoff_note = NULL, handoff_by = NULL, handoff_by_name = NULL, handoff_at = NULL WHERE id = ?').run(Number(req.params.id));
    live.soon('vehicles', 300);
    res.json({ ok: true });
  });

  // ---------- 3. break reminder ----------
  const remindHours = () => { const n = Number(getSettings().break_remind_hours); return featureOn('breaks') && n >= 1 && n <= 12 ? n : 0; };
  // Hours since the shift started or the last break ended, if that's past the reminder; else null.
  function sinceRest(me) {
    const sh = q('SELECT started_at FROM shifts WHERE driver_id = ? AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1').get(me.id);
    if (!sh) return null;
    const b = q('SELECT MAX(ended_at) AS t FROM breaks WHERE driver_id = ? AND ended_at >= ?').get(me.id, sh.started_at);
    return b && b.t && b.t > sh.started_at ? b.t : sh.started_at;
  }
  function breakDue(me) {
    const h = remindHours(); if (!h || !me.on_duty || me.break_kind) return 0;
    const from = sinceRest(me); if (!from) return 0;
    const hrs = (Date.now() - Date.parse(from)) / 3600000;
    return hrs >= h ? Math.floor(hrs * 2) / 2 : 0;
  }
  function breakTick() {
    if (!remindHours()) return 0;
    let n = 0;
    for (const me of q('SELECT * FROM users WHERE active = 1 AND on_duty = 1 AND break_kind IS NULL').all()) {
      const hrs = breakDue(me); if (!hrs) continue;
      const from = sinceRest(me);
      if (me.break_nudged_at && me.break_nudged_at >= from) continue; // once per stretch
      q('UPDATE users SET break_nudged_at = ? WHERE id = ?').run(now(), me.id);
      const es = me.lang === 'es';
      quietly(push.notifyUsers([me.id], es
        ? { title: '☕ ¿Hora de un descanso?', body: `Llevas ${hrs} horas. Toca En descanso cuando pares y no te llegarán viajes nuevos.`, tag: 'break-nudge', url: '/driver', kind: 'team' }
        : { title: '☕ Time for a break?', body: `You've been going for ${hrs} hours. Tap On break when you stop, and no new rides will come to you.`, tag: 'break-nudge', url: '/driver', kind: 'team' }));
      n++;
    }
    if (n) live.send('notes', { at: now() });
    return n;
  }

  return { breakTick, forDriver };
}

module.exports = { mountTeamNotes };
