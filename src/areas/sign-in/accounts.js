// signing in, forgotten passwords, email, staff accounts, and asking for an account
// Part of the shuttle server: mounted from src/app.js with the helpers it uses.
const { ADDR_RE, createMailer } = require('../../mailer');
const crypto = require('node:crypto');
const { hashPasswordAsync, randomToken, validatePassword, verifyPasswordAsync } = require('../../auth');
const { toE164 } = require('../../sms');

function mountAccounts(app, kit) {
  const {
    APP_VERSION, RIDE_SELECT, SESSION_DAYS, asRole, bad, baseUrl, buildId, clientIp, contactPhone, db,
    emailOn, fmtWhen, fmtWhenEs, fullName, getSettings, hosted, isOwner, isSuper, limitOf, limits, live,
    mainOf, needsMore, now, opts, placeWord, plan, publicUser, push, q, quietly, recordFailure,
    requireRole, rolesFrom, rolesOf, setSessionCookie, shareableSettings, sms, str, throttled
  } = kit;

  // ---------- auth routes ----------
  app.post('/api/login', async (req, res) => {
    const email = str(req.body.email, 200);
    const password = typeof req.body.password === 'string' ? req.body.password.slice(0, 200) : ''; // text only (a list or object is no password)
    if (!email || !password) return bad(res, 'Enter your email and password.');
    const key = `${clientIp(req)}|${email.toLowerCase()}`;
    const emailKey = `any|${email.toLowerCase()}`;
    if (throttled(key) || throttled(emailKey, 30)) return bad(res, 'Too many attempts. Try again in 15 minutes.', 429);
    const user = q('SELECT * FROM users WHERE email = ?').get(email);
    const ok = await verifyPasswordAsync(password, user && user.password_hash); // same time whether or not the email exists
    if (user && ok && !user.active && user.signup_at) {
      return bad(res, 'Your account is waiting for a shuttle manager to approve it. You can sign in as soon as they do.', 403);
    }
    if (!user || !user.active || !ok) {
      recordFailure(key); recordFailure(emailKey);
      return bad(res, 'Email or password is incorrect.', 401);
    }
    // Two-step sign-in: the password was right; now the 6-digit code from their phone.
    if (twoStep.twoStepOn(user)) {
      const code = str(req.body.code, 20);
      if (!code) return res.status(401).json({ error: 'Enter the 6-digit code from your authenticator app.', need_code: true });
      if (!twoStep.checkCode(user, code)) {
        recordFailure(key); recordFailure(emailKey);
        return res.status(401).json({ error: 'That code didn’t match. Type the newest code from your authenticator app.', need_code: true });
      }
    }
    limits.clear(`login|${key}`);
    const token = randomToken(32);
    const expires = new Date(Date.now() + SESSION_DAYS * 86400000).toISOString();
    q('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(token, user.id, expires);
    q('DELETE FROM sessions WHERE expires_at < ?').run(now());
    setSessionCookie(req, res, token, SESSION_DAYS * 86400);
    twoStep.noteDevice(req, res, user); // after the sign-in cookie, so that one stays first
    res.json({ user: publicUser(user) });
  });

  // Arriving from the shared Turas Lúbtha sign-in: a one-time pass (60 seconds, used once,
  // only good here) signs this device in, like the normal sign-in does.
  app.get('/auth/handoff', (req, res) => {
    const userId = opts.redeemHandoff ? opts.redeemHandoff(String(req.query.t || '')) : null;
    const user = userId && q('SELECT * FROM users WHERE id = ? AND active = 1').get(userId);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (!user) return res.redirect('/login?expired=1');
    const token = randomToken(32);
    q('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(token, user.id, new Date(Date.now() + SESSION_DAYS * 86400000).toISOString());
    q('DELETE FROM sessions WHERE expires_at < ?').run(now());
    setSessionCookie(req, res, token, SESSION_DAYS * 86400);
    twoStep.noteDevice(req, res, user);
    res.redirect('/');
  });

  app.post('/api/logout', (req, res) => {
    if (req.sessionToken) q('DELETE FROM sessions WHERE token = ?').run(req.sessionToken);
    setSessionCookie(req, res, '', 0);
    res.json({ ok: true });
  });

  app.get('/healthz', (req, res) => { q('SELECT 1').get(); res.json({ ok: true }); });
  app.get('/api/events', requireRole(), (req, res) => live.handler(req, res, req.user, { build: buildId() }));
  app.locals.live = live;

  // The business's current address (turaslubtha.com/pinevalley), when it's known for sure.
  const homeUrl = () => { const u = String((opts.siteUrl && opts.siteUrl()) || getSettings().site_url || '').trim().replace(/\/+$/, ''); return /^https:\/\//i.test(u) ? u : null; };
  app.get('/api/me', (req, res) => {
    const isAdmin = req.user?.role === 'admin';
    res.json({ user: publicUser(req.user) || null, settings: shareableSettings(), base_url: baseUrl(req), home_url: homeUrl(), group: req.user && opts.group ? opts.group.brief(req.user.support ? '' : req.user.email) : null, groups_on: !!(opts.group && opts.business), ...(isAdmin ? { version: APP_VERSION } : {}) });
  });

  // English or Spanish on the staff pages: saved on the person, so it follows them to any computer.
  app.post('/api/me/lang', requireRole(), (req, res) => {
    const lang = req.body && req.body.lang === 'es' ? 'es' : 'en';
    q('UPDATE users SET lang = ? WHERE id = ?').run(lang, req.user.id);
    res.json({ ok: true, lang });
  });

  app.post('/api/me/password', requireRole(), async (req, res) => {
    const { current, next: nextPw } = req.body;
    const key = `pw|${req.user.id}`;
    if (throttled(key)) return bad(res, 'Too many attempts. Try again in 15 minutes.', 429);
    if (!(await verifyPasswordAsync(typeof current === 'string' ? current.slice(0, 200) : '', req.user.password_hash))) {
      recordFailure(key);
      return bad(res, 'Current password is incorrect.');
    }
    const err = validatePassword(nextPw);
    if (err) return bad(res, err);
    q('UPDATE users SET password_hash = ?, reset_requested_at = NULL WHERE id = ?').run(await hashPasswordAsync(nextPw), req.user.id);
    q('DELETE FROM password_resets WHERE user_id = ?').run(req.user.id);
    q('DELETE FROM sessions WHERE user_id = ? AND token <> ?').run(req.user.id, req.sessionToken);
    res.json({ ok: true });
  });

  // ---------- forgot password ----------
  // There's no email server, so "Forgot password?" alerts the admins, and an admin sends the
  // person a one-time reset link (valid 24 hours) by text, QR code or however they like.
  const RESET_HOURS = 24;
  const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
  function validReset(token) {
    if (!token || String(token).length > 100) return null;
    return q(`SELECT u.*, r.token_hash FROM password_resets r JOIN users u ON u.id = r.user_id
              WHERE r.token_hash = ? AND r.expires_at > ? AND u.active = 1`).get(hashToken(token), now()) || null;
  }

  // ---------- email (for password reset links) ----------
  // The dealership's own email account. The password is kept on the server only.
  const mailer = opts.mailer || createMailer(() => {
    const s = getSettings();
    const names = { fromName: s.email_from_name || s.smtp_from_name || s.dealer_name, replyTo: s.email_reply_to || '' };
    return s.smtp_host ? { host: s.smtp_host, port: s.smtp_port, user: s.smtp_user, pass: s.smtp_pass, from: s.smtp_from || s.smtp_user, ...names } : names;
  });
  // Two-step sign-in and the new-device email (src/areas/sign-in/twostep.js).
  const twoStep = require('./twostep').mountTwoStep(app, { bad, db, getSettings, isOwner, isSuper, limits, mailer, now, publicUser, q, recordFailure, requireRole, str, throttled });
  // "Your ride is booked" email, for customers who gave an email address (if turned on).
  function emailCustomer(rideId, trackBase) {
    if (!mailer.configured || !emailOn('booked')) return;
    const ride = q(`${RIDE_SELECT} WHERE r.id = ?`).get(rideId);
    if (!ride || !ride.customer_email || !ADDR_RE.test(ride.customer_email)) return;
    const s = getSettings(); const first = ride.customer_name.split(' ')[0];
    const what = ride.type === 'pickup' ? 'shuttle pick up' : `shuttle ride from the ${placeWord()}`;
    if (ride.lang === 'es') {
      const place = placeWord() === 'dealership' ? 'concesionario' : placeWord();
      const que = ride.type === 'pickup' ? 'recogida en el shuttle' : `viaje en el shuttle desde el ${place}`;
      mailer.send({ to: ride.customer_email, subject: `Su ${que} con ${s.dealer_name} está reservado`,
        text: `Hola ${first},\n\nSu ${que} está reservado para ${fmtWhenEs(ride.scheduled_at)}.\n\nSiga a su conductor aquí:\n${trackBase}/t/${ride.track_token}\n\nAgréguelo a su calendario:\n${trackBase}/t/${ride.track_token}/calendar.ics\n\n${contactPhone() ? `¿Preguntas? Llame al ${contactPhone()}.\n\n` : ''}${s.dealer_name}` })
        .catch((e) => console.error(new Date().toLocaleString(), `[email] Booking email for ride ${ride.id} failed: ${e.message}`));
      return;
    }
    mailer.send({ to: ride.customer_email, subject: `Your ${s.dealer_name} ${what} is booked`,
      text: `Hi ${first},\n\nYour ${what} is booked for ${fmtWhen(ride.scheduled_at)}.\n\nFollow your driver here:\n${trackBase}/t/${ride.track_token}\n\nAdd it to your calendar:\n${trackBase}/t/${ride.track_token}/calendar.ics\n\n${contactPhone() ? `Questions? Call ${contactPhone()}.\n\n` : ''}${s.dealer_name}` })
      .then(() => console.log(new Date().toLocaleString(), `[email] Booking email sent for ride ${ride.id}.`))
      .catch((e) => console.error(new Date().toLocaleString(), `[email] Booking email for ride ${ride.id} failed: ${e.message}`));
  }
  const SELF_RESET_MIN = 60; // a link sent straight to the person works for an hour
  // "Forgot password": the reset link goes straight to the person by email (and by text if
  // texting is set up and they have a phone number). If neither can be sent, admins are
  // alerted to send one, as before. Same answer whether or not the email has an account.
  app.post('/api/password-reset/request', (req, res) => {
    const email = str(req.body.email, 200);
    if (!email) return bad(res, 'Enter your email.');
    const ipKey = `reset|${clientIp(req)}`;
    if (throttled(ipKey, 5)) return bad(res, 'Too many requests. Try again in 15 minutes.', 429);
    recordFailure(ipKey);
    const mailOk = mailer.configured && emailOn('reset');
    const auto = mailOk || sms.configured;
    res.json({ ok: true, auto });
    const user = q('SELECT * FROM users WHERE email = ? AND active = 1').get(email);
    if (!user) return;
    const base = baseUrl(req);
    (async () => {
      let sentBy = [];
      const key = `resetsend|${user.id}`;
      if (auto && limits.count(key, 3600000) < 4) { // at most 4 links an hour per person
        limits.hit(key, 3600000);
        const token = randomToken(24);
        q('DELETE FROM password_resets WHERE user_id = ? OR expires_at < ?').run(user.id, now()); // only the newest link works
        q('INSERT INTO password_resets (token_hash, user_id, expires_at, created_by) VALUES (?, ?, ?, NULL)')
          .run(hashToken(token), user.id, new Date(Date.now() + SELF_RESET_MIN * 60000).toISOString());
        const url = `${base}/reset/${token}`;
        const dealer = getSettings().dealer_name || 'Turas Lúbtha';
        const jobs = [];
        if (mailOk) {
          jobs.push(mailer.send({ to: user.email, subject: `Reset your ${dealer} shuttle password`,
            text: `Hi ${user.name.split(' ')[0]},\n\nSomeone (hopefully you) asked to reset your shuttle password. Tap this link to choose a new one:\n\n${url}\n\nIt works once, for the next hour.\n\nDidn't ask? You can ignore this email; your password stays the same.\n\n${dealer} shuttle` })
            .then(() => sentBy.push('email'), (e) => console.error(new Date().toLocaleString(), `[reset] Email to ${user.name} failed: ${e.message}`)));
        }
        const phone = toE164(user.phone || '');
        if (sms.configured && phone) {
          jobs.push(sms.send(phone, `${dealer} shuttle: reset your password here (works once, for 1 hour): ${url} Didn't ask? Ignore this.`)
            .then(() => sentBy.push('text'), (e) => console.error(new Date().toLocaleString(), `[reset] Text to ${user.name} failed: ${e.message}`)));
        }
        await Promise.all(jobs);
        sentBy = [...new Set(sentBy)];
        if (sentBy.length) { console.log(new Date().toLocaleString(), `[reset] Reset link sent to ${user.name} by ${sentBy.join(' and ')}.`); return; }
      }
      // Nothing could be sent: alert admins (once an hour per person, so it can't be used to spam them).
      if (!(user.reset_requested_at && Date.now() - new Date(user.reset_requested_at) < 3600000)) {
        q('UPDATE users SET reset_requested_at = ? WHERE id = ?').run(now(), user.id);
        const admins = q("SELECT id FROM users WHERE role = 'admin' AND active = 1").all().map((a) => a.id);
        quietly(push.notifyUsers(admins, { title: '🔑 Password reset requested', body: `${user.name} (${user.email}) forgot their password. Open Manager → Staff & logins to send a reset link.`, tag: `reset-${user.id}`, url: '/admin#users' }));
        live.soon('drivers', 300); // the staff list shows the request
      }
    })().catch((e) => console.error('Password reset failed:', e.message));
  });

  const personalEmail = (addr) => (q('SELECT name FROM users WHERE lower(email) = lower(?)').get(String(addr).trim()) || {}).name || null;
  // Admin → Phone & email → Email: set up, test, or remove the dealership's email account.
  const emailInfo = () => {
    const c = mailer.config();
    const s = getSettings();
    return { configured: mailer.configured, from_env: !!(c && c.source === 'env'), host: c?.host || '', port: Number(c?.port) || 587, user: c?.user || '', from: c?.from || '', has_password: !!(c && c.pass), texting: sms.configured,
      from_name: s.email_from_name || '', reply_to: s.email_reply_to || '', default_name: s.dealer_name || '',
      send_reset: emailOn('reset'), send_approved: emailOn('approved'), send_booked: emailOn('booked'), send_year: s.year_review === '1', report_to: s.report_email || '' };
  };
  app.get('/api/email', requireRole('admin'), (req, res) => res.json(emailInfo()));
  app.put('/api/email', requireRole('admin'), (req, res) => {
    const b = req.body || {};
    const set = (k, v) => (v ? q('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v) : q('DELETE FROM settings WHERE key = ?').run(k));
    if (b.clear) { for (const k of ['smtp_host', 'smtp_port', 'smtp_user', 'smtp_pass', 'smtp_from']) set(k, ''); return res.json(emailInfo()); }
    // Which emails go out, the name they come from, replies, and the daily report: saved on their own.
    if (b.options) {
      const name = str(b.from_name, 80); const reply = str(b.reply_to, 200);
      if (reply && !ADDR_RE.test(reply)) return bad(res, 'Enter a valid reply-to address, or leave it empty.');
      const who = reply && personalEmail(reply); if (who) return bad(res, `${reply} is ${who}'s sign-in email. Use a shared dealership mailbox for replies.`);
      const report = String(b.report_to || '').split(/[\s,;]+/).filter(Boolean);
      if (report.length > 5) return bad(res, 'Send the daily report to 5 addresses at most.');
      if (report.some((a) => !ADDR_RE.test(a))) return bad(res, 'Check the daily report addresses.');
      set('email_from_name', name || ''); set('email_reply_to', reply || ''); set('report_email', report.join(', '));
      set('email_reset', b.send_reset ? '' : '0'); set('email_approved', b.send_approved ? '' : '0'); set('email_booked', b.send_booked ? '1' : ''); set('year_review', b.send_year === true ? '1' : '');
      return res.json(emailInfo());
    }
    const host = str(b.host, 200); const user = str(b.user, 200); const from = str(b.from, 200) || user;
    const port = Number(b.port) || 587;
    if (!host || !/^[a-z0-9.-]+$/i.test(host)) return bad(res, 'Enter the email server, like smtp.office365.com.');
    if (![25, 465, 587, 2525].includes(port)) return bad(res, 'Use port 587 (most common) or 465.');
    if (user && !ADDR_RE.test(user) && user.length < 2) return bad(res, 'Enter the email account to sign in with.');
    if (!from || !ADDR_RE.test(from)) return bad(res, 'Enter the email address the links come from.');
    // A dealership mailbox (like shuttle@yourdealership.com), never a person's own email.
    for (const addr of [from, user]) { const who = addr && ADDR_RE.test(addr) && personalEmail(addr); if (who) return bad(res, `${addr} is ${who}'s sign-in email. Use a shared dealership mailbox, like shuttle@yourdealership.com, not a person's own email.`); }
    set('smtp_host', host); set('smtp_port', String(port)); set('smtp_user', user || ''); set('smtp_from', from);
    if (b.password) set('smtp_pass', String(b.password).slice(0, 300)); // blank keeps the saved one
    console.log(new Date().toLocaleString(), `[server] ${req.user.name} set up email for reset links (${host}).`);
    res.json(emailInfo());
  });
  app.post('/api/email/test', requireRole('admin'), async (req, res) => {
    if (!mailer.configured) return bad(res, 'Set up the email account first.');
    const to = str(req.body && req.body.to, 200) || req.user.email;
    try {
      await mailer.send({ to, subject: 'Shuttle test email', text: `This is a test from the ${getSettings().dealer_name || ''} shuttle site. Password reset links will be sent like this.` }, { timeoutMs: 15000 });
      res.json({ ok: true, message: `Sent to ${to}. Check that inbox (and spam).` });
    } catch (e) { bad(res, `Couldn't send: ${e.message}`, 502); }
  });

  app.post('/api/users/:id/reset-link', requireRole('admin'), (req, res) => {
    const user = q('SELECT * FROM users WHERE id = ?').get(Number(req.params.id));
    if (!user) return bad(res, 'User not found.', 404);
    if (!user.active) return bad(res, 'Enable this account first.');
    const token = randomToken(24);
    const expires = new Date(Date.now() + RESET_HOURS * 3600000).toISOString();
    q('DELETE FROM password_resets WHERE user_id = ? OR expires_at < ?').run(user.id, now()); // only the newest link works
    q('INSERT INTO password_resets (token_hash, user_id, expires_at, created_by) VALUES (?, ?, ?, ?)').run(hashToken(token), user.id, expires, req.user.id);
    q('UPDATE users SET reset_requested_at = NULL WHERE id = ?').run(user.id);
    res.json({ url: `${baseUrl(req)}/reset/${token}`, expires_at: expires, user: publicUser(q('SELECT * FROM users WHERE id = ?').get(user.id)) });
  });

  app.post('/api/users/:id/dismiss-reset', requireRole('admin'), (req, res) => {
    q('UPDATE users SET reset_requested_at = NULL WHERE id = ?').run(Number(req.params.id));
    res.json({ ok: true });
  });

  app.get('/api/password-reset/:token', (req, res) => {
    const user = validReset(req.params.token);
    if (!user) return bad(res, 'This reset link has expired or was already used. Ask a shuttle manager for a new one.', 404);
    res.json({ name: user.name, email: user.email });
  });

  app.post('/api/password-reset/:token', async (req, res) => {
    const ipKey = `resetuse|${clientIp(req)}`;
    if (throttled(ipKey, 20)) return bad(res, 'Too many attempts. Try again in 15 minutes.', 429);
    const user = validReset(req.params.token);
    if (!user) { recordFailure(ipKey); return bad(res, 'This reset link has expired or was already used. Ask a shuttle manager for a new one.', 404); }
    const err = validatePassword(req.body.password);
    if (err) return bad(res, err);
    const hash = await hashPasswordAsync(String(req.body.password));
    // Check again after the slow hash so two taps can't both use the link.
    if (!q('SELECT 1 FROM password_resets WHERE token_hash = ?').get(user.token_hash)) return bad(res, 'This reset link was already used.', 404);
    q('DELETE FROM password_resets WHERE user_id = ?').run(user.id);
    q('UPDATE users SET password_hash = ?, reset_requested_at = NULL WHERE id = ?').run(hash, user.id);
    q('DELETE FROM sessions WHERE user_id = ?').run(user.id); // sign out every old device
    const token = randomToken(32);
    q('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(token, user.id, new Date(Date.now() + SESSION_DAYS * 86400000).toISOString());
    setSessionCookie(req, res, token, SESSION_DAYS * 86400);
    res.json({ user: publicUser(q('SELECT * FROM users WHERE id = ?').get(user.id)) });
  });

  // ---------- users (admin) ----------
  // Staff list with emails and phone numbers: admins only.
  // The plan's limits (0 = none). Drivers are people with the driver role (managers who drive don't count).
  const DRIVER_ROLE = "((role = 'driver' AND COALESCE(team, '') <> 'porter') OR instr(',' || COALESCE(extra_roles, '') || ',', ',driver,') > 0)"; // porters (backups) don't count
  function driverLimitHit(exceptId = 0) {
    const max = limitOf('max_drivers');
    if (!max) return null;
    const n = q(`SELECT COUNT(*) AS n FROM users WHERE active = 1 AND removed_at IS NULL AND ${DRIVER_ROLE} AND id <> ?`).get(exceptId).n;
    return n >= max ? `Your plan has room for ${max} driver${max === 1 ? '' : 's'}. Add room for more under Settings → Billing.` : null;
  }
  const vansUsed = () => q("SELECT COUNT(*) AS n FROM vehicles WHERE status <> 'retired' AND COALESCE(use, 'shuttle') <> 'loaner'").get().n;
  const driversUsed = () => q(`SELECT COUNT(*) AS n FROM users WHERE active = 1 AND removed_at IS NULL AND ${DRIVER_ROLE}`).get().n;
  // What a hosted business sees about its own plan: name, free trial, and how much of it is in use.
  function planInfo() {
    const pl = plan(); if (!pl) return null;
    const { presetOf } = require('../../businesses');
    const name = (presetOf(pl.tier) || { name: 'Custom' }).name;
    const left = pl.trial_ends ? Math.max(0, Math.ceil((Date.parse(pl.trial_ends) - Date.now()) / 86400000)) : null;
    const endedRecently = pl.trial_ended && Date.now() - Date.parse(pl.trial_ended) < 30 * 86400000;
    return {
      tier: pl.tier, name, limits: pl.limits, used: { vans: vansUsed(), drivers: driversUsed(), kiosks: q('SELECT COUNT(*) AS n FROM kiosks WHERE active = 1').get().n },
      kiosks: pl.kiosks || 0, parts: pl.parts || 'off',
      trial_ends: pl.trial_ends || null, trial_days_left: left,
      trial_ended: endedRecently ? pl.trial_ended : null, trial_was: endedRecently ? (presetOf(pl.trial_was) || { name: 'your plan' }).name : null,
    };
  }
  function vanLimitHit(adding = 1) {
    const max = limitOf('max_vans');
    if (!max) return null;
    const n = q("SELECT COUNT(*) AS n FROM vehicles WHERE status <> 'retired' AND COALESCE(use, 'shuttle') <> 'loaner'").get().n;
    return n + adding > max ? `Your plan has room for ${max} van${max === 1 ? '' : 's'}. Add room for more under Settings → Billing.` : null;
  }

  app.get('/api/users', requireRole('admin'), (req, res) => {
    const rows = q('SELECT * FROM users WHERE removed_at IS NULL AND COALESCE(support, 0) = 0 ORDER BY role, name').all();
    res.json({ users: rows.map(publicUser) });
  });

  // ---------- asking for an account (sign-in page) ----------
  // New staff fill in their details and pick a password; the account stays off until an
  // admin approves it (and picks the role). Nobody can ask to be an admin. Same answer
  // whether or not the email already has an account.
  app.post('/api/signup', async (req, res) => {
    if (getSettings().staff_signup === '0') return bad(res, 'Ask a shuttle manager to make your account.', 403);
    const b = req.body || {};
    const name = fullName(b); const email = str(b.email, 200); const role = b.role;
    if (!name || name.length < 3) return bad(res, 'Enter your first and last name.');
    if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return bad(res, 'Enter a valid email.');
    if (!['advisor', 'driver', 'bdc'].includes(role)) return bad(res, 'Pick Advisor, BDC or Driver.');
    const err = validatePassword(b.password);
    if (err) return bad(res, err);
    const key = `signup|${clientIp(req)}`;
    if (limits.count(key, 3600000) >= 5) return bad(res, 'Too many requests from here. Try again later, or ask a shuttle manager.', 429);
    limits.hit(key, 3600000);
    const hash = await hashPasswordAsync(b.password);
    const done = { ok: true, message: 'Thanks! A shuttle manager will look at your request. Once they approve it, sign in with this email and password.' };
    if (q('SELECT id FROM users WHERE email = ?').get(email)) return res.json(done);
    let id;
    try {
      const r = asRole(role);
      id = Number(q('INSERT INTO users (name, email, phone, role, team, password_hash, active, signup_at, signup_note) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)')
        .run(name, email, str(b.phone, 40), r.role, r.team, hash, now(), str(b.note, 300)).lastInsertRowid);
    } catch { return res.json(done); } // the same email at the same moment
    const admins = q("SELECT id FROM users WHERE role = 'admin' AND active = 1").all().map((a) => a.id);
    quietly(push.notifyUsers(admins, { title: '🙋 New account request', body: `${name} (${email}) wants to be a ${role}. Open Manager → Staff & logins to approve.`, tag: `signup-${id}`, url: '/admin#users' }));
    console.log(new Date().toLocaleString(), `[staff] ${name} asked for a ${role} account.`);
    live.soon('drivers', 300);
    res.json(done);
  });
  app.post('/api/users/:id/approve', requireRole('admin'), (req, res) => {
    const u = q('SELECT * FROM users WHERE id = ? AND signup_at IS NOT NULL').get(Number(req.params.id));
    if (!u) return bad(res, 'Request not found.', 404);
    const rr = rolesFrom(req.body || {}) || rolesFrom({ role: mainOf(u) });
    if (rr.error) return bad(res, rr.error);
    const role = rr.list.join(' + ');
    q('UPDATE users SET active = 1, role = ?, team = ?, extra_roles = ?, start_page = ?, signup_at = NULL, signup_note = NULL WHERE id = ?').run(rr.role, rr.team, rr.extra_roles, rr.start_page, u.id);
    console.log(new Date().toLocaleString(), `[staff] ${req.user.name} approved ${u.name} as ${role}.`);
    const mailOk = mailer.configured && emailOn('approved');
    if (mailOk) {
      const dealer = getSettings().dealer_name || 'Turas Lúbtha';
      mailer.send({ to: u.email, subject: `Your ${dealer} shuttle account is ready`,
        text: `Hi ${u.name.split(' ')[0]},\n\nYour shuttle account has been approved. Sign in here with your email and the password you chose:\n\n${baseUrl(req)}/login\n\n${dealer} shuttle` })
        .catch((e) => console.error(new Date().toLocaleString(), `[staff] Approval email to ${u.name} failed: ${e.message}`));
    }
    res.json({ user: publicUser(q('SELECT * FROM users WHERE id = ?').get(u.id)), emailed: mailOk });
  });
  app.post('/api/users/:id/decline', requireRole('admin'), (req, res) => {
    const u = q('SELECT * FROM users WHERE id = ? AND signup_at IS NOT NULL AND active = 0').get(Number(req.params.id));
    if (!u) return bad(res, 'Request not found.', 404);
    q('DELETE FROM users WHERE id = ?').run(u.id);
    console.log(new Date().toLocaleString(), `[staff] ${req.user.name} declined ${u.name}'s account request.`);
    res.json({ ok: true });
  });

  app.post('/api/users', requireRole('admin'), async (req, res) => {
    const name = fullName(req.body);
    const email = str(req.body.email, 200);
    const rr = rolesFrom(req.body);
    if (!name) return bad(res, 'Enter their first and last name.');
    if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return bad(res, 'Enter a valid email.');
    if (!rr || rr.error) return bad(res, 'Pick a role.');
    const err = validatePassword(req.body.password);
    if (err) return bad(res, err);
    if (q('SELECT id FROM users WHERE email = ?').get(email)) return bad(res, 'That email already has an account.');
    if (rr.list.includes('driver')) { const full = driverLimitHit(); if (full) return needsMore(res, full, 'drivers'); }
    const r = q('INSERT INTO users (name, email, phone, role, team, extra_roles, start_page, password_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(name, email, str(req.body.phone, 40), rr.role, rr.team, rr.extra_roles, rr.start_page, await hashPasswordAsync(req.body.password));
    res.status(201).json({ user: publicUser(q('SELECT * FROM users WHERE id = ?').get(r.lastInsertRowid)) });
  });

  app.patch('/api/users/:id', requireRole('admin'), async (req, res) => {
    const user = q('SELECT * FROM users WHERE id = ?').get(Number(req.params.id));
    if (!user) return bad(res, 'User not found.', 404);
    const before = { ...user };
    const origEmail = String(user.email || '').toLowerCase();
    const b = req.body;
    // A new password is checked first: a short one used to fail only after the other changes were saved.
    if (b.password) { const err = validatePassword(b.password); if (err) return bad(res, err); }
    if (b.email != null) {
      const email = str(b.email, 200);
      if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return bad(res, 'Enter a valid email.');
      const clash = q('SELECT id FROM users WHERE email = ? AND id <> ?').get(email, user.id);
      if (clash) return bad(res, 'That email already has an account.');
      user.email = email;
    }
    if (b.first_name !== undefined || b.last_name !== undefined) { const n = fullName(b); if (!n) return bad(res, 'Enter their first and last name.'); user.name = n; }
    else if (b.name != null) user.name = str(b.name, 100) || user.name;
    if (b.phone !== undefined) user.phone = str(b.phone, 40);
    if (user.support && !req.user.support) return bad(res, 'That’s the Turas Lúbtha support login; it can’t be changed here.', 403);
    if (user.id !== req.user.id && user.super_admin && user.role === 'admin' && !isSuper(req.user)) return bad(res, 'Only a super admin can change a super admin.', 403);
    if (user.id !== req.user.id && user.owner && !isOwner(req.user)) return bad(res, 'Only the owner can change the owner.', 403);
    const rr = rolesFrom(b);
    if (rr) {
      if (rr.error) return bad(res, rr.error);
      if (user.id === req.user.id && rr.role !== 'admin') return bad(res, "You can't remove your own manager access.");
      if (rr.role !== 'admin' && user.super_admin && !isSuper(req.user)) return bad(res, 'Only a super admin can change a super admin.', 403);
      user.role = rr.role; user.team = rr.team; user.extra_roles = rr.extra_roles; user.start_page = rr.start_page;
      if (user.role !== 'admin') { user.super_admin = 0; user.owner = 0; }
    } else if (b.start_page !== undefined) { // only the page they open to
      user.start_page = b.start_page && rolesOf(user).includes(b.start_page) ? b.start_page : null;
    }
    if (b.super_admin != null) {
      if (!isSuper(req.user)) return bad(res, 'Only a super admin can give or remove super admin.', 403);
      if (user.id === req.user.id && !b.super_admin) return bad(res, "You can't remove your own super admin access.");
      if (b.super_admin && user.role !== 'admin') return bad(res, 'Only managers can be super admins.');
      user.super_admin = b.super_admin ? 1 : 0;
      if (!user.super_admin) user.owner = 0;
    }
    if (b.owner != null) {
      if (!isOwner(req.user)) return bad(res, 'Only the owner can give or remove owner access.', 403);
      if (user.id === req.user.id && !b.owner) return bad(res, "You can't remove your own owner access.");
      if (b.owner && user.role !== 'admin') return bad(res, 'Only managers can be owners.');
      user.owner = b.owner ? 1 : 0;
      if (user.owner) user.super_admin = 1;
    }
    const emailChanged = b.email != null && String(b.email).trim().toLowerCase() !== origEmail;
    if ((b.active != null || b.password || emailChanged) && user.super_admin && user.id !== req.user.id && !isSuper(req.user)) {
      return bad(res, "Only a super admin can change another super admin's sign-in.", 403);
    }
    if (b.active != null) {
      if (user.id === req.user.id && !b.active) return bad(res, "You can't deactivate yourself.");
      user.active = b.active ? 1 : 0;
    }
    const drives = (u) => !!u.active && ((u.role === 'driver' && u.team !== 'porter') || String(u.extra_roles || '').split(',').includes('driver'));
    if (drives(user) && !drives(before)) { const full = driverLimitHit(user.id); if (full) return needsMore(res, full, 'drivers'); }
    q('UPDATE users SET name=?, email=?, phone=?, role=?, team=?, extra_roles=?, start_page=?, active=?, super_admin=?, owner=? WHERE id=?')
      .run(user.name, user.email, user.phone, user.role, user.team || null, user.extra_roles || null, user.start_page || null, user.active, user.super_admin ? 1 : 0, !hosted && user.owner ? 1 : 0, user.id);
    if (user.active) q('UPDATE users SET signup_at = NULL, signup_note = NULL WHERE id = ?').run(user.id); // turned on = approved
    if (b.password) {
      const err = validatePassword(b.password);
      if (err) return bad(res, err);
      q('UPDATE users SET password_hash = ?, reset_requested_at = NULL WHERE id = ?').run(await hashPasswordAsync(b.password), user.id);
      q('DELETE FROM sessions WHERE user_id = ?').run(user.id);
      q('DELETE FROM password_resets WHERE user_id = ?').run(user.id);
    }
    if (!user.active) q('DELETE FROM sessions WHERE user_id = ?').run(user.id);
    if (b.tips_allowed != null) q('UPDATE users SET tips_off = ? WHERE id = ?').run(b.tips_allowed ? 0 : 1, user.id); // tips for this driver (Driver tips must be on too)
    res.json({ user: publicUser(q('SELECT * FROM users WHERE id = ?').get(user.id)) });
  });

  return { emailCustomer, hashToken, mailer, planInfo, vanLimitHit };
}

module.exports = { mountAccounts };
