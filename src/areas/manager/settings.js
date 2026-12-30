// settings and phone notification sign-up
// Part of the shuttle server: mounted from src/app.js with the helpers it uses.
const fs = require('node:fs');
const path = require('node:path');

const { cleanQrLink } = require('../front-desk/share');

function mountSettings(app, kit) {
  const {
    DEFAULT_SETTINGS, MAP_KEYS, RESERVED_PATHS, YES_NO_SETTINGS, bad, customerWipe, db, getSettings,
    nightlyBackup, push, q, requireRole, resetSignOutSchedule, shareableSettings
  } = kit; // customerWipe, nightlyBackup: read through a function (they are set later or can change)

  // ---------- settings ----------
  app.patch('/api/settings', requireRole('admin'), (req, res) => {
    // Every value is checked first and only then saved, all together: one bad field saves nothing
    // (before, the fields ahead of it were saved while the page showed an error).
    const pending = [];
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) return bad(res, 'Nothing to save.');
    for (const k of Object.keys(DEFAULT_SETTINGS)) {
      if (req.body[k] === undefined) continue;
      let v = String(req.body[k]).slice(0, 300);
      if (k === 'dealer_lat' || k === 'dealer_lng') {
        const n = Number(v); const lim = k === 'dealer_lat' ? 90 : 180;
        if (String(v).trim() === '' || !Number.isFinite(n) || Math.abs(n) > lim) return bad(res, 'That location isn’t a real place on the map. Search your address again, or tap the map.');
        v = String(n);
      }
      if (k === 'dealer_name' || k === 'brand_name') v = v.replace(/\s+/g, ' ').trim().slice(0, 80);
      if (k === 'dealer_name' && !v) return bad(res, 'Give your business a name.');
      if (k === 'qr_link') {
        v = cleanQrLink(v);
        if (v === null) return bad(res, 'Type your link like rentalsaroundtown.com/ride, or leave it empty.');
      }
      if (k === 'dealer_website') { // kept short for printing: no https://, no www., no trailing slash
        v = v.trim().replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/+$/, '');
        if (v && !/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/[\w\-./~%]*)?$/i.test(v)) return bad(res, 'Type your website like rentalsaroundtown.com, or leave it empty.');
        v = v.slice(0, 100);
      }
      if (YES_NO_SETTINGS.includes(k)) v = req.body[k] && req.body[k] !== '0' ? '1' : '0';
      if (k === 'look' && v === 'corwin') v = 'branded'; // its old name
      if (k === 'break_remind_hours') { v = v.trim(); if (v && !['2', '3', '4', '5', '6'].includes(v)) return bad(res, 'Pick 2 to 6 hours, or Off.'); }
      if (k === 'team_goal') { v = v.trim(); if (v && !(/^\d{1,6}$/.test(v) && Number(v) >= 1 && Number(v) <= 100000)) return bad(res, 'The team goal is a number of rides, like 300, or leave it empty.'); if (v) v = String(Number(v)); }
      if (k === 'fun_extras') v = [...new Set(v.split(',').map((x) => x.trim()).filter((x) => ['seasons', 'holidays', 'weather', 'surprises'].includes(x)))].join(',');
      if (k === 'look' && !['classic', 'branded'].includes(v)) return bad(res, 'Pick Classic or Branded.');
      if (k === 'business_type' && !['dealership', 'shuttle'].includes(v)) return bad(res, 'Pick a dealership or a shuttle service.');
      if (k === 'place_word') { v = v.trim().toLowerCase(); if (v && !/^[a-z][a-z '&-]{1,29}$/.test(v)) return bad(res, 'Use a short word for your base, like hotel, office or terminal.'); }
      if (k === 'request_path') {
        v = v.trim().toLowerCase().replace(/^\/+|\/+$/g, '');
        const taken = v !== getSettings().request_path && (RESERVED_PATHS.has(v) || fs.existsSync(path.join(__dirname, '..', '..', '..', 'public', v)) || fs.existsSync(path.join(__dirname, '..', '..', '..', 'public', `${v}.html`)));
        if (v && (!/^[a-z0-9][a-z0-9-]{1,29}$/.test(v) || taken)) return bad(res, 'Use 2–30 letters, numbers or dashes for the short link, and not a word the site already uses (like admin or driver).');
      }
      if (k === 'discord_invite' && v && !/^https:\/\/(discord\.gg|(www\.)?discord\.com\/invite)\/[\w-]+$/.test(v.trim())) return bad(res, 'Use a Discord invite link like https://discord.gg/abc123.');
      if ((k === 'brand_color' || k === 'brand_dark') && !/^#[0-9a-f]{6}$/i.test(v)) return bad(res, 'Colors must look like #475569.');
      if (k === 'gps_low_battery_pct' && !(Number.isInteger(Number(v)) && Number(v) >= 5 && Number(v) <= 50)) return bad(res, 'Pick a battery level from 5% to 50%.');
      if (k === 'gps_low_battery_mode' && !['slow', 'pause', 'normal'].includes(v)) return bad(res, 'Pick what happens on a low battery.');
      if (k === 'timezone') { try { new Intl.DateTimeFormat('en-US', { timeZone: v }); } catch { return bad(res, 'Unknown time zone.'); } }
      if (k === 'auto_end_shift' || k === 'auto_sign_out' || k === 'clear_customer_info' || k === 'backup_time') {
        v = v.trim();
        if (v && !/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) return bad(res, 'Pick a time, like 8:00 PM, or leave it empty to turn it off.');
      }
      if (k === 'map_provider' && !['osm', ...Object.keys(MAP_KEYS)].includes(v)) return bad(res, 'Pick one of the map services.');
      const mapKey = Object.values(MAP_KEYS).find((m) => m.setting === k);
      if (mapKey) {
        v = v.trim();
        if (k === 'mapbox_token' && /^sk\./.test(v)) return bad(res, 'That is a secret Mapbox token (it starts with sk.). Use a public token instead: it starts with pk.');
        if (v && !mapKey.re.test(v)) return bad(res, mapKey.bad);
      }
      if (k === 'keep_customer_days') {
        const n = Number(v);
        if (v === '' || !Number.isInteger(n) || n < 0 || n > 365) return bad(res, 'Keep customer info for 0 to 365 days.');
        v = String(n);
      }
      if (k === 'features_off' || k === 'features_on') {
        const { FEATURE_KEYS } = require('../../businesses');
        const list = Array.isArray(req.body[k]) ? req.body[k] : String(req.body[k]).split(',');
        v = [...new Set(list.map((x) => String(x).trim()).filter((x) => FEATURE_KEYS.includes(x)))].join(',');
      }
      if (['busy_at_min', 'very_busy_at_min', 'busy_full_min'].includes(k)) {
        const n = Number(v);
        if (!Number.isInteger(n) || n < 5 || n > 240) return bad(res, 'Busy meter times must be 5 to 240 minutes.');
        v = String(n);
      }
      if (k === 'speed_flag_mph') {
        const n = Number(v);
        if (!Number.isInteger(n) || n < 40 || n > 100) return bad(res, 'The speed for safe-driving flags must be 40 to 100 mph.');
        v = String(n);
      }
      if (k === 'arrive_wait_min') {
        const n = Number(v);
        if (!Number.isInteger(n) || n < 1 || n > 30) return bad(res, 'The waiting time at a pick up must be 1 to 30 minutes.');
        v = String(n);
      }
      if (k === 'dropoff_wait_min') {
        const n = Number(v);
        if (v === '' || !Number.isInteger(n) || n < 0 || n > 240) return bad(res, 'The drop-off waiting time must be 0 to 240 minutes.');
        v = String(n);
      }
      if (k === 'service_radius_mi') {
        const n = Number(v);
        if (v === '' || Number.isNaN(n) || n < 0 || n > 500) return bad(res, 'The service distance must be a number of miles (0 means no limit).');
        v = String(Math.round(n * 10) / 10);
      }
      pending.push([k, v]);
    }
    // The busy meter's three times go up in order: busy, then very busy, then full.
    const after = { ...getSettings(), ...Object.fromEntries(pending) };
    if (pending.some(([k]) => k.includes('busy')) && !(Number(after.busy_at_min) <= Number(after.very_busy_at_min) && Number(after.very_busy_at_min) <= Number(after.busy_full_min))) {
      return bad(res, 'Busy meter times go up in order: busy, then very busy, then full.');
    }
    const before = getSettings();
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const [k, v] of pending) q('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    for (const [k, v] of pending) {
      const changed = before[k] !== v;
      if (k === 'auto_sign_out' && changed) resetSignOutSchedule(v);
      if (k === 'clear_customer_info' && changed) customerWipe().reset(v);
      if (k === 'backup_time' && changed) nightlyBackup().reset(v);
    }
    res.json({ settings: shareableSettings() });
  });

  // ---------- phone notifications (sign up / test) ----------
  app.get('/api/push', requireRole('driver'), (req, res) => {
    res.json({ key: push.publicKey, devices: push.countFor(req.user.id) });
  });
  app.post('/api/push/subscribe', requireRole('driver'), (req, res) => {
    try { push.subscribe(req.user.id, req.body.subscription, req.get('user-agent')); }
    catch (e) { return bad(res, e.message); }
    res.json({ ok: true, devices: push.countFor(req.user.id) });
  });
  app.post('/api/push/unsubscribe', requireRole('driver'), (req, res) => {
    push.unsubscribe(req.body.endpoint);
    res.json({ ok: true, devices: push.countFor(req.user.id) });
  });
  app.post('/api/push/test', requireRole('driver'), async (req, res) => {
    const r = await push.notifyUsers([req.user.id], { title: '🔔 Test notification', body: 'Notifications are working on this phone.', tag: 'test' });
    if (!r.sent) return bad(res, r.failed ? 'The phone\'s notification service refused it. Try turning notifications off and on again.' : 'Notifications aren\'t turned on for any of your phones yet.');
    res.json({ ok: true, sent: r.sent });
  });

}

module.exports = { mountSettings };
