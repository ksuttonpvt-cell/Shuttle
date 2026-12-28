// QR codes and share links
// Part of the shuttle server: mounted from src/app.js with the helpers it uses.
const QRCode = require('qrcode');

// The business's own link for the QR code and the printed sign, like rentalsaroundtown.com/ride.
// Their website forwards it to the ride request page. Saved as https://host/path, or null if
// it isn't a web address.
function cleanQrLink(v) {
  let u = String(v || '').trim(); if (!u) return '';
  if (!/^https?:\/\//i.test(u)) u = `https://${u}`;
  let url; try { url = new URL(u); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(url.hostname)) return null;
  const out = `https://${url.host.toLowerCase()}${url.pathname === '/' ? '' : url.pathname.replace(/\/+$/, '')}${url.search}`;
  return out.length > 200 ? null : out;
}

function mountShare(app, kit) {
  const {
    bad, baseUrl, featureOn, getSettings, num, q, qrText, requireRole, setSetting, trackedRide
  } = kit;

  // ---------- QR codes + share links ----------
  // First steps for a new business: a short list on the manager's Overview that ticks itself off
  // from what's set up. Gone once it's all done, once they hide it, or for a business that's
  // already busy (20 finished rides).
  const roleIs = (r) => `(role = '${r}' OR (',' || COALESCE(extra_roles, '') || ',') LIKE '%,${r},%')`;
  function firstSteps() {
    const st = getSettings(); const marked = String(st.first_steps_done || '').split(',');
    const count = (sql, ...a) => q(sql).get(...a).n;
    const steps = [
      { key: 'place', label: 'Put your place on the map', why: 'Rides start and end here, and drivers are sent here.', go: '#settings', done: !!(st.dealer_lat && st.dealer_lng && st.dealer_address) },
      { key: 'van', label: 'Add your van', why: 'Its name, seats and plate. Drivers pick it when they start a shift.', go: '#vehicles', done: count('SELECT COUNT(*) AS n FROM vehicles') > 0 },
      { key: 'driver', label: 'Add a driver', why: 'Give them a sign-in. You can be a driver too (People → your name → Driver).', go: '#users', done: count(`SELECT COUNT(*) AS n FROM users WHERE active = 1 AND ${roleIs('driver')}`) > 0 },
      { key: 'shift', label: 'A driver starts a shift', why: 'On the driver app or the Driver page: pick the van, tap Start shift. The van shows on your map.', go: null, done: count('SELECT COUNT(*) AS n FROM shifts') > 0 },
      { key: 'ride', label: 'Book a test ride', why: 'Use ＋ New ride, with your own name and phone, and watch the driver get it.', go: 'newride', done: count('SELECT COUNT(*) AS n FROM rides') > 0 },
      ...(featureOn('qr') ? [{ key: 'qr', label: 'Print your QR sign', why: 'Customers scan it to ask for a ride or see where the van is.', go: '#links', done: marked.includes('qr') }] : []),
      { key: 'desk', label: 'Add the people who book rides', why: 'Front desk or service advisors. Skip this if you book them yourself.', go: '#users', optional: true, done: marked.includes('desk') || count(`SELECT COUNT(*) AS n FROM users WHERE active = 1 AND ${roleIs('advisor')}`) > 0 },
    ];
    const need = steps.filter((x) => !x.optional);
    const busy = count("SELECT COUNT(*) AS n FROM rides WHERE status = 'completed'") >= 20;
    return { show: st.first_steps_hidden !== '1' && !busy && need.some((x) => !x.done), steps, done: need.filter((x) => x.done).length, of: need.length };
  }
  app.get('/api/admin/first-steps', requireRole('admin'), (req, res) => res.json(firstSteps()));
  app.post('/api/admin/first-steps', requireRole('admin'), (req, res) => {
    const b = req.body || {};
    if (b.hide === true) setSetting('first_steps_hidden', '1');
    else if (b.hide === false) setSetting('first_steps_hidden', '0');
    if (b.done !== undefined) {
      if (!['qr', 'desk'].includes(String(b.done))) return bad(res, 'That step ticks itself off.');
      const marked = new Set(String(getSettings().first_steps_done || '').split(',').filter(Boolean)); marked.add(String(b.done));
      setSetting('first_steps_done', [...marked].join(','));
    }
    res.json(firstSteps());
  });
  app.get('/api/links', requireRole(), (req, res) => {
    const base = baseUrl(req);
    res.json({ links: [
      { key: 'request', label: 'Customer: request a shuttle ride', url: `${base}/${getSettings().request_path || 'request'}`, own: getSettings().qr_link || '' },
      { key: 'login', label: 'Staff sign-in', url: `${base}/login` },
      { key: 'driver', label: 'Driver app', url: `${base}/driver` },
      { key: 'advisor', label: 'Front desk', url: `${base}/advisor` },
    ] });
  });

  app.get('/api/qr', requireRole(), async (req, res) => {
    const text = String(req.query.text || '');
    // Only make QR codes for links to this site, so it can't be used as an open QR generator.
    const own = getSettings().qr_link; // ...or the business's own link to it (checked below)
    if (!text.startsWith(baseUrl(req) + '/') && !(own && text === own)) return bad(res, 'QR codes can only point to this site.');
    if (text.length > 500) return bad(res, 'That link is too long for a QR code.');
    const png = await QRCode.toBuffer(qrText(text), { width: Math.min(num(req.query.size) || 320, 1024), margin: 2, errorCorrectionLevel: 'M' });
    res.type('png').set('Cache-Control', 'private, max-age=3600').send(png);
  });

  // "Check": does the business's own link really land on this shuttle's request page?
  app.post('/api/qr-link/check', requireRole('admin'), async (req, res) => {
    const link = cleanQrLink(req.body && req.body.url);
    if (!link) return bad(res, 'Type your link like rentalsaroundtown.com/ride.');
    const base = baseUrl(req); const path = getSettings().request_path || 'request';
    const ours = (u) => [`${base}/${path}`, `${base}/request`].some((p) => u === p || u.startsWith(`${p}?`) || u.startsWith(`${p}/`));
    try {
      const r = await fetch(link, { signal: AbortSignal.timeout(8000), redirect: 'follow' });
      if (ours(r.url)) return res.json({ ok: true, message: `✅ ${link} opens your ride request page.` });
      res.json({ ok: false, message: `${link} opens ${r.url}, not your ride request page. On your website, forward it to ${base}/${path}.` });
    } catch (e) {
      res.json({ ok: false, message: `${link} didn't answer (${e.name === 'TimeoutError' ? 'timed out' : e.message}). Check the address, and that your website forwards it to ${base}/${path}.` });
    }
  });

  // Track pages show their own QR so a customer can hand the link to someone else.
  app.get('/api/public/track/:token/qr', async (req, res) => {
    const ride = trackedRide(req, res); if (!ride) return;
    const png = await QRCode.toBuffer(qrText(`${baseUrl(req)}/t/${ride.track_token}`), { width: 320, margin: 2 });
    res.type('png').send(png);
  });

  app.get('/api/public/request-qr', async (req, res) => {
    const png = await QRCode.toBuffer(qrText(`${baseUrl(req)}/request`), { width: Math.min(num(req.query.size) || 320, 1024), margin: 2 });
    res.type('png').set('Cache-Control', 'public, max-age=3600').send(png);
  });

  return { firstSteps };
}

module.exports = { mountShare, cleanQrLink };
