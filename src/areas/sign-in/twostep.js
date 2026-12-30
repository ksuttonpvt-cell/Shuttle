// Two-step sign-in (a 6-digit code from an authenticator app, on top of the password) and the
// "new device" email (a sign-in from a phone or computer this person hasn't used before).
// Part of the shuttle server: mounted from src/areas/sign-in/accounts.js with the helpers it uses.
//
// Two-step is each person's own choice (menu → Two-step sign-in) and starts off. A manager can
// turn it off for someone who lost their phone (Team → the person → Sign-in & access). The
// owner can turn off their own on the PC: node scripts/twostep-off.js their@email
const crypto = require('node:crypto');
const QRCode = require('qrcode');
const totp = require('../../totp');
const { verifyPasswordAsync, parseCookies } = require('../../auth');

const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const twoStepOn = (u) => !!(u && u.totp_secret);

// Checks a code for this person (in this business's database). Returns true when it matches; a
// code is only good once.
function checkCode(db, user, code) {
  if (!twoStepOn(user)) return true;
  const st = totp.check(user.totp_secret, code, user.totp_last == null ? -1 : user.totp_last);
  if (st < 0) return false;
  db.prepare('UPDATE users SET totp_last = ? WHERE id = ?').run(st, user.id);
  return true;
}

// "Windows computer (Chrome)" from the browser's description; the driver app says it's Dart.
function deviceName(ua) {
  ua = String(ua || '');
  if (/^Dart\//.test(ua)) return 'the driver app';
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android phone' : /Windows/.test(ua) ? 'Windows computer' : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /CrOS/.test(ua) ? 'Chromebook' : /Linux/.test(ua) ? 'Linux computer' : 'device';
  const br = /Edg\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Firefox|FxiOS/.test(ua) ? 'Firefox' : /Chrome|CriOS/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : '';
  return br ? `${os} (${br})` : os;
}

function mountTwoStep(app, kit) {
  const { bad, db, getSettings, isOwner, isSuper, limits, mailer, now, publicUser, q, recordFailure, requireRole, str, throttled } = kit;

  // ---------- the new-device email ----------
  // Each browser that signs in gets its own random id (a cookie, kept 2 years). A sign-in from one
  // this person hasn't used before emails them, so a stolen password gets noticed. Their very first
  // sign-in after this was added is just remembered (no email).
  const DEV_COOKIE = 'tl_dev';
  function noteDevice(req, res, user) {
    try {
      const ua = String(req.get('user-agent') || '');
      const fromApp = /^Dart\//.test(ua); // the driver app keeps no cookies: it counts as one device
      let dev = String(parseCookies(req.headers.cookie)[DEV_COOKIE] || '');
      if (!fromApp && !/^[A-Za-z0-9_-]{24,64}$/.test(dev)) {
        dev = crypto.randomBytes(24).toString('base64url');
        res.append('Set-Cookie', `${DEV_COOKIE}=${dev}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${2 * 365 * 86400}${req.secure ? '; Secure' : ''}`);
      }
      const hash = sha256(fromApp ? `app|${user.id}` : dev);
      const name = deviceName(ua); const at = now();
      const known = q('SELECT 1 FROM user_devices WHERE user_id = ? AND hash = ?').get(user.id, hash);
      if (known) { q('UPDATE user_devices SET last_at = ? WHERE user_id = ? AND hash = ?').run(at, user.id, hash); return; }
      const first = !q('SELECT 1 FROM user_devices WHERE user_id = ?').get(user.id);
      q('INSERT INTO user_devices (user_id, hash, name, first_at, last_at) VALUES (?, ?, ?, ?, ?)').run(user.id, hash, name, at, at);
      // Keep the 20 most recent per person.
      q(`DELETE FROM user_devices WHERE user_id = ? AND hash NOT IN (SELECT hash FROM user_devices WHERE user_id = ? ORDER BY last_at DESC LIMIT 20)`).run(user.id, user.id);
      if (first || !user.email || !mailer.configured) return;
      const where = ['cf-ipcity', 'cf-region', 'cf-ipcountry'].map((h) => req.get(h)).filter(Boolean).map((x) => String(x).slice(0, 40)).join(', ');
      const s = getSettings(); const tz = s.timezone || 'America/Denver';
      const es = user.lang === 'es';
      const when = new Date().toLocaleString(es ? 'es-US' : 'en-US', { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
      const biz = s.dealer_name || 'the shuttle';
      const nameEs = name === 'the driver app' ? 'la app del conductor' : name;
      const mail = es ? {
        subject: `Nuevo inicio de sesión en ${biz}`,
        text: [`Hola ${String(user.name || '').split(' ')[0]},`, '', `Alguien acaba de entrar a tu cuenta de ${biz} desde un dispositivo que no habías usado antes:`, '',
          `• Dispositivo: ${nameEs}`, `• Cuándo: ${when}`, where ? `• Dónde (aproximado): ${where}` : null, '',
          'Si fuiste tú, no tienes que hacer nada.', 'Si no fuiste tú: cambia tu contraseña ahora (menú de tu nombre → Cambiar contraseña) y avisa a tu gerente.'].filter((x) => x !== null).join('\n'),
      } : {
        subject: `New sign-in to ${biz}`,
        text: [`Hi ${String(user.name || '').split(' ')[0]},`, '', `Someone just signed in to your ${biz} account from a phone or computer you haven't used before:`, '',
          `• Device: ${name}`, `• When: ${when}`, where ? `• Where (roughly): ${where}` : null, '',
          'If this was you, there’s nothing to do.', 'If not: change your password right away (the menu under your name → Change password) and tell your manager.'].filter((x) => x !== null).join('\n'),
      };
      mailer.send({ to: user.email, ...mail })
        .then(() => console.log(new Date().toLocaleString(), `[email] New-device email sent to user ${user.id}.`))
        .catch((e) => console.error(new Date().toLocaleString(), `[email] New-device email failed: ${e.message}`));
    } catch (e) { console.error('New device check failed:', e.message); }
  }

  // ---------- turning two-step on and off (each person, for themselves) ----------
  const me = (req) => q('SELECT * FROM users WHERE id = ?').get(req.user.id);
  app.get('/api/me/twostep', requireRole(), (req, res) => res.json({ on: twoStepOn(me(req)) }));

  // Step 1: their password again (so someone at an unlocked computer can't do it), then a new secret
  // for the phone to scan. It isn't on until they type a code from the phone (step 2).
  app.post('/api/me/twostep/start', requireRole(), async (req, res) => {
    const u = me(req); const key = `pw|${u.id}`;
    if (twoStepOn(u)) return bad(res, 'Two-step sign-in is already on.');
    if (throttled(key)) return bad(res, 'Too many attempts. Try again in 15 minutes.', 429);
    if (!(await verifyPasswordAsync(typeof req.body.password === 'string' ? req.body.password.slice(0, 200) : '', u.password_hash))) {
      recordFailure(key); return bad(res, 'That password isn’t right.');
    }
    const secret = totp.newSecret();
    q('UPDATE users SET totp_pending = ?, totp_pending_at = ? WHERE id = ?').run(secret, now(), u.id);
    const issuer = `${getSettings().dealer_name || 'Shuttle'} (Turas Lúbtha)`.replace(/:/g, '');
    const uri = totp.uri(secret, u.email, issuer);
    res.json({ secret: secret.replace(/(.{4})/g, '$1 ').trim(), qr: await QRCode.toDataURL(uri, { width: 320, margin: 2 }) });
  });
  app.post('/api/me/twostep/confirm', requireRole(), (req, res) => {
    const u = me(req); const key = `pw|${u.id}`;
    if (!u.totp_pending || Date.now() - new Date(u.totp_pending_at).getTime() > 30 * 60000) return bad(res, 'That setup ran out. Start again.');
    if (throttled(key)) return bad(res, 'Too many attempts. Try again in 15 minutes.', 429);
    const st = totp.check(u.totp_pending, req.body && req.body.code);
    if (st < 0) { recordFailure(key); return bad(res, 'That code didn’t match. Check the phone’s clock is right, and type the newest code.'); }
    q('UPDATE users SET totp_secret = totp_pending, totp_last = ?, totp_since = ?, totp_pending = NULL, totp_pending_at = NULL WHERE id = ?').run(st, now(), u.id);
    // Other devices signed in with only the password are signed out.
    q('DELETE FROM sessions WHERE user_id = ? AND token <> ?').run(u.id, req.sessionToken);
    res.json({ on: true });
  });
  app.post('/api/me/twostep/off', requireRole(), async (req, res) => {
    const u = me(req); const key = `pw|${u.id}`;
    if (!twoStepOn(u)) return res.json({ on: false });
    if (throttled(key)) return bad(res, 'Too many attempts. Try again in 15 minutes.', 429);
    const pwOk = await verifyPasswordAsync(typeof req.body.password === 'string' ? req.body.password.slice(0, 200) : '', u.password_hash);
    if (!pwOk || !checkCode(db, u, req.body.code)) { recordFailure(key); return bad(res, 'The password or code isn’t right.'); }
    q('UPDATE users SET totp_secret = NULL, totp_last = NULL, totp_since = NULL WHERE id = ?').run(u.id);
    res.json({ on: false });
  });

  // A manager turns it off for someone who lost or replaced their phone. Same rules as changing
  // that person: only a super admin for a super admin, only an owner for an owner.
  app.post('/api/users/:id/twostep-off', requireRole('admin'), (req, res) => {
    const u = q('SELECT * FROM users WHERE id = ?').get(Number(req.params.id));
    if (!u) return bad(res, 'User not found.', 404);
    if (u.id === req.user.id) return bad(res, 'Turn your own off from the menu under your name.');
    if ((isSuper(u) && !isSuper(req.user)) || (isOwner(u) && !isOwner(req.user))) return bad(res, 'Only a super admin can change this person.', 403);
    q('UPDATE users SET totp_secret = NULL, totp_last = NULL, totp_since = NULL, totp_pending = NULL WHERE id = ?').run(u.id);
    console.log(new Date().toLocaleString(), `[two-step] Turned off for user ${u.id} by user ${req.user.id}.`);
    res.json({ user: publicUser(q('SELECT * FROM users WHERE id = ?').get(u.id)) });
  });

  return { noteDevice, checkCode: (user, code) => checkCode(db, user, code), twoStepOn };
}

module.exports = { mountTwoStep, checkCode, twoStepOn, deviceName };
