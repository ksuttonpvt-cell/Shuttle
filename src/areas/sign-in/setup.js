// first-run setup, and the customer's add-to-calendar file
// Part of the shuttle server: mounted from src/app.js with the helpers it uses.
const crypto = require('node:crypto');

const { ADDR_RE } = require('../../mailer');
const express = require('express');
const fs = require('node:fs');
const { hashPasswordAsync, randomToken, validatePassword } = require('../../auth');
const path = require('node:path');

function mountSetup(app, kit) {
  const {
    DEFAULT_SETTINGS, SESSION_DAYS, bad, baseUrl, brandName, clientIp, contactPhone, db, fullName,
    getSettings, gone, homeOf, hosted, jobsHere, limits, now, num, page, pub, q, setSessionCookie,
    setSetting, str, trackedRide
  } = kit;

  // ---------- first-run setup ----------
  // A new install opens on /setup: the owner makes the first admin account (with the setup
  // code printed on the server PC, so a stranger who finds the address can't) and fills in the
  // business: name, kind, phone, where it is, time zone and colors.
  const setupDone = () => getSettings().setup_done === '1';
  const noUsers = () => q('SELECT COUNT(*) AS n FROM users').get().n === 0;
  if (!setupDone() && !getSettings().setup_code) setSetting('setup_code', `${randomToken(6).replace(/[^A-Za-z0-9]/g, 'x').slice(0, 4)}-${randomToken(6).replace(/[^A-Za-z0-9]/g, 'x').slice(0, 4)}`.toUpperCase());
  if (jobsHere && !setupDone() && !hosted) {
    console.log(`\n  NEW INSTALL: open http://localhost:${process.env.PORT || 3000}/setup to set up your shuttle site.\n  Setup code: ${getSettings().setup_code}\n`);
  }
  app.get('/setup', (req, res, next) => (setupDone() ? res.redirect('/') : page('setup.html')(req, res, next)));
  app.get('/api/setup', (req, res) => {
    const s = getSettings();
    res.json({ done: setupDone(), need_admin: noUsers(), signed_in: !!(req.user && req.user.role === 'admin'),
      values: { business_type: s.business_type, dealer_name: s.dealer_name, dealer_phone: s.dealer_phone, place_word: s.place_word, dealer_address: s.dealer_address, timezone: s.timezone, brand_color: s.brand_color, brand_dark: s.brand_dark } });
  });
  app.post('/api/setup', async (req, res) => {
    if (setupDone()) return bad(res, 'This site is already set up. Sign in to change its settings.', 409);
    const b = req.body || {};
    const making = noUsers();
    if (making) {
      const key = `setup|${clientIp(req)}`;
      if (limits.count(key, 3600000) >= 10) return bad(res, 'Too many tries. Wait an hour, or restart the site to get a new setup code.', 429);
      if (String(b.code || '').trim().toUpperCase() !== getSettings().setup_code) { limits.hit(key, 3600000); return bad(res, 'That setup code isn’t right. It’s shown in the window on the computer running the site (and in its log).'); }
    } else if (!(req.user && req.user.role === 'admin')) return bad(res, 'Sign in as a manager to finish setting up.', 401);
    // The business.
    const name = str(b.dealer_name, 100);
    if (!name || name.length < 2) return bad(res, 'Enter your business name.');
    if (!['dealership', 'shuttle'].includes(b.business_type)) return bad(res, 'Pick a car dealership or a shuttle service.');
    const word = String(b.place_word || '').trim().toLowerCase();
    if (word && !/^[a-z][a-z '&-]{1,29}$/.test(word)) return bad(res, 'Use a short word for your base, like hotel, office or terminal.');
    const lat = num(b.dealer_lat); const lng = num(b.dealer_lng);
    if (lat == null || lng == null || Math.abs(lat) > 90 || Math.abs(lng) > 180) return bad(res, 'Pick your address from the list, or tap the map where your shuttle starts.');
    let zone = String(b.timezone || ''); try { new Intl.DateTimeFormat('en-US', { timeZone: zone }); } catch { zone = ''; }
    if (!zone) return bad(res, 'Pick your time zone.');
    const hex = (v, d) => (/^#[0-9a-f]{6}$/i.test(v || '') ? v : d);
    // The first admin (a super admin: they can also use the Server page).
    let admin = null;
    if (making) {
      const a = b.admin || {};
      const aname = fullName(a); const email = str(a.email, 200);
      if (!aname || !email || !ADDR_RE.test(email)) return bad(res, 'Enter your first and last name and your email for your manager account.');
      const err = validatePassword(a.password); if (err) return bad(res, err);
      admin = { aname, email, hash: await hashPasswordAsync(a.password) };
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      if (admin) {
        if (!noUsers()) throw Object.assign(new Error('Someone just set this site up. Sign in instead.'), { code: 409 });
        const id = Number(q("INSERT INTO users (name, email, role, password_hash, super_admin, owner) VALUES (?, ?, 'admin', ?, 1, ?)").run(admin.aname, admin.email, admin.hash, hosted ? 0 : 1).lastInsertRowid);
        admin.id = id;
      }
      for (const [k, v] of Object.entries({ dealer_name: name, business_type: b.business_type, place_word: word, dealer_phone: str(b.dealer_phone, 40) || '',
        dealer_address: str(b.dealer_address, 300) || '', dealer_lat: String(lat), dealer_lng: String(lng), timezone: zone,
        brand_color: hex(b.brand_color, DEFAULT_SETTINGS.brand_color), brand_dark: hex(b.brand_dark, DEFAULT_SETTINGS.brand_dark), setup_done: '1' })) setSetting(k, v);
      if (!getSettings().setup_at) setSetting('setup_at', now()); // the welcome emails count days from here
      q("DELETE FROM settings WHERE key = 'setup_code'").run();
      db.exec('COMMIT');
    } catch (e) { try { db.exec('ROLLBACK'); } catch { /* done */ } return bad(res, e.message, e.code === 409 ? 409 : 500); }
    if (admin) { // signed straight in
      const token = randomToken(32);
      q('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(token, admin.id, new Date(Date.now() + SESSION_DAYS * 86400000).toISOString());
      setSessionCookie(req, res, token, SESSION_DAYS * 86400);
    }
    console.log(new Date().toLocaleString(), `[setup] ${name} is set up${admin ? `; first admin ${admin.email}` : ''}.`);
    res.json({ ok: true, home: '/admin' });
  });

  app.get('/', (req, res) => {
    if (!setupDone() && (noUsers() || (req.user && req.user.role === 'admin'))) return res.redirect('/setup');
    if (!req.user) return res.redirect('/login');
    res.redirect(homeOf(req.user));
  });
  app.get('/login', (req, res, next) => (!setupDone() && noUsers() ? res.redirect('/setup') : next()), page('login.html'));
  app.get('/advisor', page('advisor.html'));
  app.get('/desk', page('desk.html')); // the simple front desk: book a ride, see today's rides (every plan)
  app.get('/bdc', page('bdc.html'));
  app.get('/driver', page('driver.html'));
  // Just the team map, for the driver app's Team tab (drivers only; the page asks the API who's signed in).
  app.get('/driver/map', page('team-map.html'));
  app.get('/admin', (req, res, next) => (!setupDone() && (noUsers() || (req.user && req.user.role === 'admin')) ? res.redirect('/setup') : next()), page('admin.html'));
  app.get('/request', page('request.html'));
  app.get('/how-to', page('how-to.html')); // one-page how-to sheets for new staff (English and Spanish, to print)
  // The short link for customers (Admin → Settings), e.g. yoursite.com/ride.
  app.get('/:slug', (req, res, next) => (getSettings().request_path && req.params.slug.toLowerCase() === getSettings().request_path ? page('request.html')(req, res, next) : next()));
  app.get('/t/:token', page('track.html'));
  // "Add to calendar": the ride as a calendar file (phones open it straight in their calendar).
  const icsText = (v) => String(v || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r\n|\r|\n/g, '\\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ');
  const icsFold = (line) => { const out = []; let cur = ''; for (const ch of line) { if (Buffer.byteLength(cur + ch) > 73) { out.push(cur); cur = ` ${ch}`; } else cur += ch; } out.push(cur); return out.join('\r\n'); };
  const icsTime = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  function rideCalendar(req, res) {
    const ride = trackedRide(req, res);
    if (!ride) return;
    const s = getSettings(); const es = ride.lang === 'es'; const start = new Date(ride.scheduled_at);
    if (Number.isNaN(start.getTime())) return bad(res, 'Ride not found. Check the link in your text message, or call us.', 404);
    const dealer = s.dealer_name || brandName(); const link = `${baseUrl(req)}/t/${ride.track_token}`;
    const title = ride.type === 'pickup' ? (es ? `Recogida en el shuttle de ${dealer}` : `${dealer} shuttle pick up`) : (es ? `Shuttle desde ${dealer}` : `${dealer} shuttle ride`);
    const where = ride.type === 'pickup' ? ride.address : (s.dealer_address || dealer);
    const desc = [es ? `Siga a su conductor: ${link}` : `Follow your driver: ${link}`, contactPhone() ? (es ? `¿Preguntas? Llame al ${contactPhone()}.` : `Questions? Call ${contactPhone()}.`) : ''].filter(Boolean).join('\n');
    const cancelled = ['cancelled', 'no_show'].includes(ride.status);
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Turas Lubtha//Shuttle//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'BEGIN:VEVENT',
      `UID:ride-${ride.track_token}@${String(req.hostname || 'shuttle').replace(/[^a-z0-9.-]/gi, '')}`, `DTSTAMP:${icsTime(new Date())}`,
      `DTSTART:${icsTime(start)}`, `DTEND:${icsTime(new Date(start.getTime() + 30 * 60000))}`,
      `SUMMARY:${icsText(title)}`, `LOCATION:${icsText(where)}`, `DESCRIPTION:${icsText(desc)}`, `URL:${icsText(link)}`,
      `STATUS:${cancelled ? 'CANCELLED' : 'CONFIRMED'}`,
      ...(cancelled ? [] : ['BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsText(title)}`, 'TRIGGER:-PT30M', 'END:VALARM']),
      'END:VEVENT', 'END:VCALENDAR'];
    res.set('Content-Type', 'text/calendar; charset=utf-8').set('Content-Disposition', 'inline; filename="shuttle-ride.ics"')
      .set('Cache-Control', 'no-store').set('X-Robots-Tag', 'noindex').set('Referrer-Policy', 'no-referrer');
    res.send(`${lines.map(icsFold).join('\r\n')}\r\n`);
  }
  app.get('/t/:token/calendar.ics', (req, res) => rideCalendar(req, res));
  // The map server needs to know which site is asking, so share the site's address only (never the private link).
  app.get('/s/:token', (req, res, next) => { res.set('Referrer-Policy', 'strict-origin').set('X-Robots-Tag', 'noindex'); next(); }, page('spectate.html'));
  app.get('/reset/:token', (req, res, next) => { res.set('Referrer-Policy', 'no-referrer'); next(); }, page('reset.html'));
  // The app manifest must always be fresh, so it's never cached (sw.js has its own route below).
  // The app manifest (phones' "Add to Home Screen"): your name, colors and icon.
  app.get('/manifest.webmanifest', (req, res) => {
    const s = getSettings(); const name = brandName();
    const dark = /^#[0-9a-f]{6}$/i.test(s.brand_dark || '') ? s.brand_dark : '#111111';
    const v = s.brand_icon_512 ? `?v=${s.brand_icon_v || 1}` : '';
    res.set('Cache-Control', 'no-cache').type('application/manifest+json').send(JSON.stringify({
      name: name === 'Turas Lúbtha' ? name : `${name} · Turas Lúbtha`, short_name: name.split(' ')[0].slice(0, 12) || 'Turas',
      description: `Shuttle rides, pick ups and drop offs for ${name}.`, start_url: '/driver', scope: '/', display: 'standalone',
      background_color: dark, theme_color: dark,
      icons: [{ src: `/brand/icon-192.png${v}`, sizes: '192x192', type: 'image/png' }, { src: `/brand/icon-512.png${v}`, sizes: '512x512', type: 'image/png' },
        ...(s.brand_icon_512 ? [] : [{ src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }])],
    }));
  });
  // Scripts and styles: their links are version-stamped, so they can be cached.
  // The background helper (sw.js) must never be stored by browsers or Cloudflare, or fixes
  // to it would take weeks to reach phones. Its version follows its contents.
  let swText = null;
  app.get('/sw.js', (req, res, next) => {
    if (!swText) {
      try {
        const raw = fs.readFileSync(path.join(pub, 'sw.js'), 'utf8');
        swText = raw.replace('__VERSION__', crypto.createHash('sha1').update(raw).digest('hex').slice(0, 10));
      } catch (e) { return next(e); }
    }
    res.set('Cache-Control', 'no-cache, no-store, must-revalidate').type('application/javascript').send(swText);
  });
  app.use(express.static(pub, {
    index: false, maxAge: '30d',
    setHeaders: (res, file) => { if (file.endsWith('.html')) res.setHeader('Cache-Control', 'no-store'); },
  }));
  app.use('/vendor/leaflet', express.static(path.join(path.dirname(require.resolve('leaflet/package.json')), 'dist'), { maxAge: '30d' }));

  app.use('/api', (req, res) => bad(res, 'Not found.', 404));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    // Requests that aren't readable (not JSON, or too big) are the sender's mistake, not ours.
    if (err && err.type === 'entity.parse.failed') return res.status(400).json({ error: "That request couldn't be read." });
    if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'That is too much to send at once.' });
    // Two people adding the same email at the same moment: the database refuses the second.
    if (/UNIQUE constraint failed: users\.email/.test(err && err.message)) return res.status(400).json({ error: 'That email already has an account.' });
    console.error(err);
    res.status(500).json({ error: 'Something went wrong.' });
  });

  // Forget old sign-in failures and request counts so these lists can't grow forever.
  if (jobsHere) {
    setInterval(() => {
      if (gone()) return;
      try { limits.prune(); } catch (e) { console.error('Clearing old limits failed:', e.message); }
      try { q('DELETE FROM perf WHERE at < ?').run(new Date(Date.now() - 14 * 86400000).toISOString()); } catch (e) { console.error('Clearing old page speeds failed:', e.message); }
    }, 10 * 60000).unref();
  }

  return { rideCalendar };
}

module.exports = { mountSetup };
