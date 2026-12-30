// the logo (branded look) and the business's own web address
// Part of the shuttle server: mounted from src/app.js with the helpers it uses.
const express = require('express');
const path = require('node:path');
const { randomToken } = require('../../auth');

function mountBrand(app, kit) {
  const {
    bad, baseUrl, bookReturn, cleanRide, clientIp, closedMessage, closedOn, featureOn, getSettings,
    insertRide, limits, notifyCustomer, onlyIf, pausedMessage, pub, pushNewRide, q, requireRole,
    serviceRadius, setSetting, shareableSettings, shuttlePaused, str, trackCode
  } = kit;

  // ---------- logo (Branded look) ----------
  // Stored in the database so it's included in backups. SVGs are served so they can't run
  // scripts even if opened directly.
  const LOGO_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/svg+xml': 'svg' };
  // Two logos: one for the dark header and banners, and (optional) one for light backgrounds
  // such as the sign-in card. Without the light one, the main logo is used there too.
  const LOGO_SLOTS = { logo: 'brand_logo', 'logo-light': 'brand_logo_light' };
  app.get('/brand/logo-light', (req, res) => {
    const logo = q("SELECT value FROM settings WHERE key = 'brand_logo_light'").get()?.value || '';
    const m = /^data:([a-z/+]+);base64,(.+)$/.exec(logo);
    if (!m || !LOGO_TYPES[m[1]]) return res.status(404).end();
    res.set({ 'Content-Type': m[1], 'Cache-Control': 'public, max-age=31536000, immutable',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox", 'X-Content-Type-Options': 'nosniff' });
    res.send(Buffer.from(m[2], 'base64'));
  });
  app.get('/brand/logo', (req, res) => {
    const logo = q("SELECT value FROM settings WHERE key = 'brand_logo'").get()?.value || '';
    const m = /^data:([a-z/+]+);base64,(.+)$/.exec(logo);
    if (!m || !LOGO_TYPES[m[1]]) return res.status(404).end();
    res.set({ 'Content-Type': m[1], 'Cache-Control': 'public, max-age=31536000, immutable',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox", 'X-Content-Type-Options': 'nosniff' });
    res.send(Buffer.from(m[2], 'base64'));
  });
  app.post('/api/brand/:slot', onlyIf('slot', ['logo', 'logo-light']), requireRole('admin'), express.json({ limit: '900kb' }), (req, res) => {
    const key = LOGO_SLOTS[req.params.slot];
    const m = /^data:([a-z/+]+);base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body.data || ''));
    if (!m || !LOGO_TYPES[m[1]]) return bad(res, 'Upload a PNG, JPG, WebP or SVG image.');
    const bytes = Buffer.from(m[2], 'base64');
    if (bytes.length > 600 * 1024) return bad(res, 'That image is too big. Keep the logo under 600 KB.');
    if (m[1] === 'image/svg+xml' && !/<svg[\s>]/i.test(bytes.toString('utf8'))) return bad(res, "That file isn't an SVG image.");
    setSetting(key, `data:${m[1]};base64,${m[2]}`);
    setSetting(`${key}_v`, Date.now().toString(36));
    res.json({ settings: shareableSettings() });
  });
  app.delete('/api/brand/:slot', onlyIf('slot', ['logo', 'logo-light']), requireRole('admin'), (req, res) => {
    const key = LOGO_SLOTS[req.params.slot];
    q('DELETE FROM settings WHERE key IN (?, ?)').run(key, `${key}_v`);
    res.json({ settings: shareableSettings() });
  });
  // App icon: the browser tab, phones' home screens and notifications. The admin page makes
  // square PNGs at each size from any picture; without one, the shuttle icon is used.
  const ICON_SIZES = { 512: 'icon-512.png', 192: 'icon-192.png', 180: 'apple-touch-icon.png' };
  const dataImage = (v, types) => { const m = /^data:([a-z/+]+);base64,([A-Za-z0-9+/=]+)$/.exec(String(v || '')); return m && types.includes(m[1]) ? { type: m[1], bytes: Buffer.from(m[2], 'base64') } : null; };
  const isPng = (b) => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
  const isJpeg = (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8;
  app.get('/brand/icon-:size.png', (req, res) => {
    const size = Number(req.params.size); if (!ICON_SIZES[size]) return res.status(404).end();
    const img = dataImage(getSettings()[`brand_icon_${size}`], ['image/png']);
    if (!img) return res.set('Cache-Control', 'public, max-age=3600').sendFile(path.join(pub, 'icons', ICON_SIZES[size]));
    res.set({ 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' }).send(img.bytes);
  });
  app.post('/api/brand/icon', requireRole('admin'), express.json({ limit: '1500kb' }), (req, res) => {
    const imgs = {};
    for (const size of Object.keys(ICON_SIZES)) {
      const img = dataImage(req.body && req.body[`i${size}`], ['image/png']);
      if (!img || !isPng(img.bytes)) return bad(res, 'Pick a picture for the icon (PNG, JPG or WebP).');
      if (img.bytes.length > 500 * 1024) return bad(res, 'That picture is too detailed for an icon. Try a simpler one.');
      imgs[size] = img;
    }
    for (const [size, img] of Object.entries(imgs)) setSetting(`brand_icon_${size}`, `data:image/png;base64,${img.bytes.toString('base64')}`);
    setSetting('brand_icon_v', Date.now().toString(36));
    res.json({ settings: shareableSettings() });
  });
  app.delete('/api/brand/icon', requireRole('admin'), (req, res) => {
    q("DELETE FROM settings WHERE key IN ('brand_icon_512', 'brand_icon_192', 'brand_icon_180', 'brand_icon_v')").run();
    res.json({ settings: shareableSettings() });
  });
  // Banner picture: behind the name on the sign-in page and the customer pages.
  app.get('/brand/banner.jpg', (req, res) => {
    const img = dataImage(getSettings().brand_banner, ['image/jpeg']);
    if (!img) return res.status(404).end();
    res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' }).send(img.bytes);
  });
  // Where to wait: a photo of the spot where customers wait for the shuttle at the business.
  app.get('/brand/wait.jpg', (req, res) => {
    const img = dataImage(getSettings().wait_photo, ['image/jpeg']);
    if (!img) return res.status(404).end();
    res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' }).send(img.bytes);
  });
  app.post('/api/brand/wait-photo', requireRole('admin'), express.json({ limit: '1500kb' }), (req, res) => {
    const img = dataImage(req.body && req.body.data, ['image/jpeg']);
    if (!img || !isJpeg(img.bytes)) return bad(res, 'Pick a photo (JPG, PNG or WebP).');
    if (img.bytes.length > 900 * 1024) return bad(res, 'That photo is too big. Try a smaller one.');
    setSetting('wait_photo', `data:image/jpeg;base64,${img.bytes.toString('base64')}`);
    setSetting('wait_photo_v', Date.now().toString(36));
    res.json({ settings: shareableSettings() });
  });
  app.delete('/api/brand/wait-photo', requireRole('admin'), (req, res) => {
    q("DELETE FROM settings WHERE key IN ('wait_photo', 'wait_photo_v')").run();
    res.json({ settings: shareableSettings() });
  });
  app.post('/api/brand/banner', requireRole('admin'), express.json({ limit: '1500kb' }), (req, res) => {
    const img = dataImage(req.body && req.body.data, ['image/jpeg']);
    if (!img || !isJpeg(img.bytes)) return bad(res, 'Pick a photo for the banner (JPG, PNG or WebP).');
    if (img.bytes.length > 900 * 1024) return bad(res, 'That photo is too big. Try a smaller one.');
    setSetting('brand_banner', `data:image/jpeg;base64,${img.bytes.toString('base64')}`);
    setSetting('brand_banner_v', Date.now().toString(36));
    res.json({ settings: shareableSettings() });
  });
  app.delete('/api/brand/banner', requireRole('admin'), (req, res) => {
    q("DELETE FROM settings WHERE key IN ('brand_banner', 'brand_banner_v')").run();
    res.json({ settings: shareableSettings() });
  });

  // ---------- your own web address ----------
  // The address in links, texts, emails and QR codes. Set here it wins over PUBLIC_URL in .env.
  // "Check" asks that address for this site's id, to prove it reaches this shuttle PC.
  let siteId = getSettings().site_id;
  if (!siteId) { siteId = randomToken(12); setSetting('site_id', siteId); }
  app.get('/api/site-id', (req, res) => res.set('Cache-Control', 'no-store').json({ id: siteId }));
  const siteUrlInfo = (req) => ({ url: getSettings().site_url || '', env_url: process.env.PUBLIC_URL || '', in_use: baseUrl(req), request_path: getSettings().request_path || '' });
  app.get('/api/site-url', requireRole('admin'), (req, res) => res.json(siteUrlInfo(req)));
  function cleanSiteUrl(v) {
    let u = String(v || '').trim(); if (!u) return '';
    if (!/^https?:\/\//i.test(u)) u = `https://${u}`;
    let url; try { url = new URL(u); } catch { return null; }
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || (url.pathname && url.pathname !== '/') || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname)) return null;
    return `https://${url.host.toLowerCase()}`;
  }
  app.put('/api/site-url', requireRole('admin'), (req, res) => {
    const url = cleanSiteUrl(req.body && req.body.url);
    if (url === null) return bad(res, 'Enter a web address like shuttle.yourdealership.com (https, no page or path).');
    if (url) setSetting('site_url', url); else q("DELETE FROM settings WHERE key = 'site_url'").run();
    console.log(new Date().toLocaleString(), `[server] ${req.user.name} set the site's web address to ${url || '(automatic)'}.`);
    res.json(siteUrlInfo(req));
  });
  app.post('/api/site-url/check', requireRole('admin'), async (req, res) => {
    const url = cleanSiteUrl(req.body && req.body.url) || getSettings().site_url;
    if (!url) return bad(res, 'Enter the web address to check.');
    try {
      const r = await fetch(`${url}/api/site-id`, { signal: AbortSignal.timeout(8000), redirect: 'follow' });
      const d = await r.json().catch(() => ({}));
      if (d.id === siteId) return res.json({ ok: true, message: `✅ ${url} reaches this shuttle site.` });
      res.json({ ok: false, message: `${url} answered, but it isn't this shuttle site. Point it at this PC (in Cloudflare: Zero Trust → Networks → Tunnels → your tunnel → Public hostnames).` });
    } catch (e) {
      res.json({ ok: false, message: `${url} didn't answer (${e.name === 'TimeoutError' ? 'timed out' : e.message}). Check its DNS and the Cloudflare tunnel's public hostname.` });
    }
  });

  app.post('/api/public/rides', (req, res) => {
    const T = (en, es) => (req.body && req.body.lang === 'es' ? es : en);
    if (getSettings().public_requests !== '1') return bad(res, T('Online ride requests are turned off. Please call us.', 'Las solicitudes en línea están apagadas. Llámenos, por favor.'), 403);
    const key = `public|${clientIp(req)}`;
    if (limits.count(key, 3600000) >= 10) return bad(res, T('Too many requests. Please call us.', 'Demasiadas solicitudes. Llámenos, por favor.'), 429);
    limits.hit(key, 3600000);
    // "Book this again" from a finished ride's tracking link: the same number as last time, unless they typed a new one.
    if (!str(req.body.customer_phone) && featureOn('again') && typeof req.body.again === 'string') {
      const was = q("SELECT customer_phone FROM rides WHERE track_token = ? AND status = 'completed' AND cleared_at IS NULL").get(trackCode(req.body.again));
      if (was && was.customer_phone) req.body.customer_phone = was.customer_phone;
    }
    if (!str(req.body.customer_phone)) return bad(res, T('A phone number is required so the driver can reach you.', 'Necesitamos un número de teléfono para que el conductor pueda comunicarse con usted.'));
    if (shuttlePaused()) return bad(res, pausedMessage(req.body.lang === 'es'), 409);
    if (featureOn('hours') && getSettings().qualify_ask === '1' && getSettings().who_rides && !req.body.qualifies) {
      return bad(res, T('Please tick the box to say the shuttle is for you.', 'Marque la casilla para confirmar que el shuttle es para usted.'));
    }
    const body = { ...req.body, priority: 'normal', urgent_reason: null };
    const { r, error } = cleanRide(body, {}, { forCustomer: true });
    if (error) return bad(res, error);
    { const shut = closedOn(r.scheduled_at); if (shut) return bad(res, closedMessage(shut, req.body.lang === 'es'), 409); }
    if (featureOn('returns') && getSettings().ask_return !== '0' && req.body.return_at) { const shut = closedOn(String(req.body.return_at)); if (shut) return bad(res, closedMessage(shut, req.body.lang === 'es'), 409); }
    if (featureOn('returns') && getSettings().ask_return !== '0' && req.body.return_at) { // check the ride back before booking anything
      const at = new Date(String(req.body.return_at));
      if (Number.isNaN(at.getTime()) || at <= new Date(r.scheduled_at)) return bad(res, T('The ride back has to be after the first ride.', 'El regreso tiene que ser después del primer viaje.'));
      if (at > Date.now() + 400 * 86400000) return bad(res, T('That ride back is more than a year away. Check the date.', 'Ese regreso es en más de un año. Revise la fecha.'));
    }
    if (serviceRadius() > 0 && (r.lat == null || r.lng == null)) {
      return bad(res, T(`Please choose your address from the suggestions, or tap the map, so we can check it's within our ${serviceRadius()}-mile shuttle area.`,
        `Elija su dirección de la lista, o toque el mapa, para confirmar que está dentro de nuestra área de ${serviceRadius()} millas.`));
    }
    const ride = insertRide(r, { source: 'customer' });
    notifyCustomer(ride.id, 'booked', baseUrl(req));
    pushNewRide(ride.id);
    const back = bookReturn(ride, req.body, { source: 'customer' });
    if (back.ride) pushNewRide(back.ride.id);
    res.status(201).json({ track_url: `${baseUrl(req)}/t/${ride.track_token}`, token: ride.track_token,
      ...(back.ride ? { return_track_url: `${baseUrl(req)}/t/${back.ride.track_token}`, return_at: back.ride.scheduled_at } : {}), ...(back.error ? { return_error: back.error } : {}) });
  });

  return { dataImage, isJpeg };
}

module.exports = { mountBrand };
