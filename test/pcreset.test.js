process.removeAllListeners('warning');
// Shuttle Control's "Reset a manager's password": for a locked-out owner with no email or texting
// set up. It writes the new password straight into the shuttle's database on the PC.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { seedTestSite } = require('./helpers');
const { openDb } = require('../src/db');
const { ensureAdmin } = require('../src/app');
const { verifyPassword } = require('../src/auth');
const { listManagers, resetPassword } = require('../src/pcreset');

test('a manager locked out of the PC is let back in from Shuttle Control', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-pcreset-'));
  const file = path.join(dir, 'shuttle.db');
  try {
    const db = seedTestSite(openDb(file));
    ensureAdmin(db, { email: 'boss@home.test', password: 'old-pass-123', name: 'Home Boss' });
    const boss = db.prepare('SELECT id FROM users WHERE email = ?').get('boss@home.test').id;
    db.prepare('UPDATE users SET owner = 1 WHERE id = ?').run(boss);
    db.prepare("INSERT INTO users (name, email, role, password_hash) VALUES ('Dee Driver', 'dee@home.test', 'driver', 'x')").run();
    db.prepare("INSERT INTO users (name, email, role, password_hash, support) VALUES ('Support', 'support@home.test', 'admin', 'x', 1)").run();
    db.prepare("INSERT INTO sessions (token, user_id, expires_at) VALUES ('tok1', ?, '2999-01-01')").run(boss);
    db.exec("CREATE TABLE IF NOT EXISTS limits (key TEXT PRIMARY KEY, count INTEGER NOT NULL, first INTEGER NOT NULL)");
    db.prepare("INSERT INTO limits (key, count, first) VALUES ('login|1.2.3.4', 12, ?)").run(Date.now());

    const list = listManagers(file);
    assert.deepEqual(list.map((m) => [m.email, m.owner]), [['boss@home.test', true]], 'managers only: not drivers or the hidden support login');
    assert.match(resetPassword(file, boss, 'short').error, /8 characters/);
    const driver = db.prepare('SELECT id FROM users WHERE email = ?').get('dee@home.test').id;
    assert.ok(resetPassword(file, driver, 'long-enough-1').error, 'a driver can’t be reset here');

    const r = resetPassword(file, boss, 'new-pass-456');
    assert.deepEqual([r.ok, r.email], [true, 'boss@home.test']);
    const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(boss);
    assert.equal(verifyPassword('new-pass-456', row.password_hash), true);
    assert.equal(verifyPassword('old-pass-123', row.password_hash), false);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').get(boss).n, 0, 'signed out everywhere');
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM limits WHERE key LIKE 'login|%'").get().n, 0, 'sign-in lockouts lifted');
    db.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
