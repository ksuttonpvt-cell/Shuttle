// "Reset a manager's password" in Shuttle Control: for when the owner (or every manager) is
// locked out and no email or texting is set up to send a reset link. Only someone at this PC
// can use it (Shuttle Control only answers on 127.0.0.1). It writes straight to the shuttle's
// database, so it works even while the website is stopped.
const { DatabaseSync } = require('node:sqlite');
const { hashPassword, validatePassword } = require('./auth');

function open(dbFile) {
  const db = new DatabaseSync(dbFile);
  db.exec('PRAGMA busy_timeout = 8000;'); // the website may be writing at the same moment
  return db;
}
const cols = (db) => new Set(db.prepare('PRAGMA table_info(users)').all().map((c) => c.name));

// The managers who can be reset (not the hidden support logins, not removed accounts).
function listManagers(dbFile) {
  const db = open(dbFile);
  try {
    const c = cols(db);
    const where = ["role = 'admin'", 'active = 1', ...(c.has('support') ? ['COALESCE(support, 0) = 0'] : []), ...(c.has('removed_at') ? ['removed_at IS NULL'] : [])];
    const extra = ['owner', 'super_admin'].filter((k) => c.has(k)).map((k) => `, ${k}`).join('');
    return db.prepare(`SELECT id, name, email${extra} FROM users WHERE ${where.join(' AND ')} ORDER BY ${c.has('owner') ? 'owner DESC, ' : ''}name`).all()
      .map((u) => ({ id: u.id, name: u.name, email: u.email, owner: !!u.owner, top: !!u.super_admin }));
  } finally { db.close(); }
}

// Sets a new password, signs the person out everywhere, cancels any reset links and lifts
// sign-in lockouts.
function resetPassword(dbFile, id, password) {
  const bad = validatePassword(password); if (bad) return { error: bad };
  const db = open(dbFile);
  try {
    const user = listManagers(dbFile).find((u) => u.id === Number(id));
    if (!user) return { error: 'Pick a manager from the list.' };
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(password), user.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
    try { db.prepare('DELETE FROM password_resets WHERE user_id = ?').run(user.id); } catch { /* older database */ }
    // Clear the shuttle's "too many attempts" sign-in locks, so they can sign in right away.
    try { db.prepare("DELETE FROM limits WHERE key LIKE 'login|%'").run(); } catch { /* none yet */ }
    if (cols(db).has('reset_requested_at')) db.prepare('UPDATE users SET reset_requested_at = NULL WHERE id = ?').run(user.id);
    return { ok: true, name: user.name, email: user.email };
  } finally { db.close(); }
}

module.exports = { listManagers, resetPassword };
