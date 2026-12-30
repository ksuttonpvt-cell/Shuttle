// removing staff: everyone at once, or one person
// Part of the shuttle server: mounted from src/app.js with the helpers it uses.
function mountPeople(app, kit) {
  const {
    bad, closeShifts, db, isOwner, isSuper, live, needBackups, now, opts, q, requireRole, ridesChanged,
    rolesOf
  } = kit;

  // ---------- remove all staff except super admins ----------
  // Accounts are retired, not erased: they can't sign in again (email freed, password wiped,
  // signed out everywhere) and disappear from every list, but their names stay on past rides,
  // shifts, GPS miles and reports. Account requests waiting for approval are deleted.
  // A backup is made first. Super admins only (like the rest of /api/server).
  // Retire one account (inside a transaction): no sign-in, hidden everywhere, email freed;
  // its name stays on past rides, shifts and reports.
  function retireUser(id, at = now()) {
    q(`UPDATE users SET active = 0, removed_at = ?, email = ?, password_hash = '!', phone = NULL, photo = NULL, photo_v = NULL, on_duty = 0,
       vehicle_id = NULL, route_json = NULL, reset_requested_at = NULL, signup_at = NULL, signup_note = NULL, start_page = NULL, super_admin = 0, owner = 0 WHERE id = ?`)
      .run(at, `removed-${id}@removed.invalid`, id);
    for (const sql of ['DELETE FROM sessions WHERE user_id = ?', 'DELETE FROM push_subscriptions WHERE user_id = ?', 'DELETE FROM password_resets WHERE user_id = ?']) q(sql).run(id);
    q("UPDATE ride_offers SET status = 'expired', responded_at = ? WHERE driver_id = ? AND status = 'pending'").run(at, id);
    q('UPDATE spectate_links SET revoked_at = ? WHERE driver_id = ? AND revoked_at IS NULL').run(at, id);
    closeShifts('driver_id = ?', [id], 'removed');
    // Rides they hadn't started go back in line for the drivers who are left.
    q(`UPDATE rides SET driver_id = NULL, vehicle_id = NULL, arrived_at = NULL, status = 'requested', updated_at = ? WHERE driver_id = ? AND status IN ('assigned','en_route')`).run(at, id);
  }
  const wipeTargets = () => q("SELECT id, name, role, team, extra_roles, signup_at, active FROM users WHERE removed_at IS NULL AND NOT (role = 'admin' AND super_admin = 1) ORDER BY name").all();
  app.get('/api/server/staff-wipe', requireRole('admin'), (req, res) => {
    const t = wipeTargets();
    res.json({ remove: t.filter((u) => !u.signup_at || u.active).map((u) => ({ id: u.id, name: u.name, roles: rolesOf(u) })),
      requests: t.filter((u) => u.signup_at && !u.active).length,
      keep: q("SELECT name FROM users WHERE removed_at IS NULL AND role = 'admin' AND super_admin = 1 ORDER BY name").all().map((u) => u.name) });
  });
  app.post('/api/server/staff-wipe', requireRole('admin'), (req, res) => {
    if (String((req.body && req.body.confirm) || '').trim().toUpperCase() !== 'REMOVE STAFF') return bad(res, 'Type REMOVE STAFF to confirm.');
    let backup = null;
    if (opts.backups) { try { backup = opts.backups.make('manual'); } catch (e) { return bad(res, `The backup before removing staff failed, so nothing was changed: ${e.message}`, 500); } }
    const t = wipeTargets();
    const requests = t.filter((u) => u.signup_at && !u.active).map((u) => u.id);
    const staff = t.filter((u) => !requests.includes(u.id)).map((u) => u.id);
    const at = now();
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const id of requests) q('DELETE FROM users WHERE id = ?').run(id);
      for (const id of staff) retireUser(id, at);
      db.exec('COMMIT');
    } catch (e) { try { db.exec('ROLLBACK'); } catch { /* done */ } return bad(res, `Removing staff failed, so nothing was changed: ${e.message}`, 500); }
    ridesChanged(); live.soon('drivers', 300); live.soon('rides', 300);
    console.log(new Date().toLocaleString(), `[staff] ${req.user.name} removed all staff except super admins: ${staff.length} account(s) and ${requests.length} account request(s).${backup ? ` Backup first: ${backup.name}.` : ''}`);
    res.json({ removed: staff.length, requests: requests.length, backup: backup ? backup.name : null });
  });

  // ---------- delete one person (managers and super admins) ----------
  // Same as above for one account. Nobody can delete themselves, and only a super admin can
  // delete a super admin. An account request that was never approved is simply deleted.
  app.delete('/api/users/:id', requireRole('admin'), (req, res) => {
    const u = q('SELECT * FROM users WHERE id = ? AND removed_at IS NULL').get(Number(req.params.id));
    if (!u) return bad(res, 'That person was not found.', 404);
    if (u.id === req.user.id) return bad(res, 'You can\'t delete your own account.');
    if (u.super_admin && u.role === 'admin' && !isSuper(req.user)) return bad(res, 'Only a super admin can delete a super admin.', 403);
    if (u.owner && !isOwner(req.user)) return bad(res, 'Only the owner can delete the owner.', 403);
    if (u.support) return bad(res, 'That’s the Turas Lúbtha support login; it can’t be deleted here.', 403);
    db.exec('BEGIN IMMEDIATE');
    try {
      if (u.signup_at && !u.active) q('DELETE FROM users WHERE id = ?').run(u.id); else retireUser(u.id);
      db.exec('COMMIT');
    } catch (e) { try { db.exec('ROLLBACK'); } catch { /* done */ } return bad(res, `Deleting failed, so nothing was changed: ${e.message}`, 500); }
    ridesChanged(); live.soon('drivers', 300); live.soon('rides', 300);
    console.log(new Date().toLocaleString(), `[staff] ${req.user.name} deleted ${u.name}'s account.`);
    res.json({ ok: true });
  });

  app.post('/api/server/backups', requireRole('admin'), (req, res) => {
    if (!needBackups(res)) return;
    try { res.status(201).json({ backup: opts.backups.make('manual') }); } catch (e) { bad(res, `Backup failed: ${e.message}`, 500); }
  });
  app.get('/api/server/backups/:name', requireRole('admin'), (req, res) => {
    if (!needBackups(res)) return;
    const p = opts.backups.path(req.params.name);
    if (!p) return bad(res, 'Backup not found.', 404);
    res.download(p);
  });
  app.delete('/api/server/backups/:name', requireRole('admin'), (req, res) => {
    if (!needBackups(res)) return;
    if (!opts.backups.remove(req.params.name)) return bad(res, 'Backup not found.', 404);
    res.json({ ok: true });
  });
  app.post('/api/server/backups/:name/restore', requireRole('admin'), (req, res) => {
    if (!needBackups(res)) return;
    if (!opts.restart) return bad(res, 'Restoring needs the site started with start-shuttle.bat, so it can restart itself.');
    try { opts.backups.scheduleRestore(req.params.name); } catch (e) { return bad(res, e.message); }
    console.log(new Date().toLocaleString(), `[backups] ${req.user.name} asked to restore ${req.params.name}. Restarting to swap it in...`);
    res.json({ ok: true, message: 'Restoring. The site restarts and will be back in about 10 seconds.' });
    setTimeout(opts.restart, 300);
  });
  app.delete('/api/server/restore', requireRole('admin'), (req, res) => {
    if (!needBackups(res)) return;
    opts.backups.cancelRestore(); res.json({ ok: true });
  });

}

module.exports = { mountPeople };
