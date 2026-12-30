// health emails to the owner
// Part of the shuttle server: mounted from src/app.js with the helpers it uses.
const { createLogbook } = require('../../logbook');
const tunnelKit = require('../../tunnel');

function mountHealth(app, kit) {
  const {
    allStats, bad, bizzes, dealerOrigin, diskFree, fromPrimary, getSettings, gone, hosted, jobsHere,
    lastCheck, logbook, mailer, now, opts, placesList, publicBase, q, requireRole, setSetting, tz
  } = kit; // publicBase: a function, since the address can be learned while running

  // ---------- health emails: the owner hears when something on this PC needs a look (src/health.js) ----------
  if (!hosted) {
    const health = require('../../health');
    const ownerEmails = () => {
      const o = q("SELECT email FROM users WHERE owner = 1 AND role = 'admin' AND active = 1 AND email LIKE '%@%'").all().map((u) => u.email);
      return o.length ? o : q("SELECT email FROM users WHERE role = 'admin' AND active = 1 AND COALESCE(support, 0) = 0 AND email LIKE '%@%'").all().map((u) => u.email);
    };
    const snapshot = () => {
      const s = getSettings(); const b = opts.backups; let lastDaily = null;
      try { lastDaily = b ? (b.list().find((x) => x.kind === 'daily') || {}).made_at || null : null; } catch { /* no backups folder */ }
      const errs = logbook.recent({ level: 'error', limit: 1 });
      return { tz: tz(), backupTime: b && /^\d{2}:\d{2}$/.test(String(s.backup_time || '').trim()) ? s.backup_time.trim() : '', lastDaily, backupCheck: lastCheck(),
        places: (() => { try { return placesList(); } catch { return []; } })(), disk: diskFree(),
        updater: opts.updater ? opts.updater.state : null, errorsLastHour: logbook.counts(3600000).error, lastError: errs.length ? errs[errs.length - 1].text : '' };
    };
    const healthLink = () => { const base = String(getSettings().link_base || opts.publicUrl || getSettings().site_url || publicBase() || '').trim().replace(/\/+$/, ''); return base ? `${base}/admin#server` : ''; };
    let healthSent = null; // (kept in settings too, so a restart doesn't email again)
    function healthTick(at = Date.now()) {
      const s = getSettings(); const list = health.problems(snapshot(), at);
      if (healthSent == null) { try { healthSent = JSON.parse(s.health_sent || '{}') || {}; } catch { healthSent = {}; } }
      const d = health.due(list, healthSent, at);
      const changed = JSON.stringify(d.sent) !== JSON.stringify(healthSent);
      if (s.health_email === '0' || !mailer.configured) { // off: forget what was fixed, but don't count anything as sent
        const kept = Object.fromEntries(list.filter((p) => healthSent[p.key]).map((p) => [p.key, healthSent[p.key]]));
        if (JSON.stringify(kept) !== JSON.stringify(healthSent)) { healthSent = kept; setSetting('health_sent', JSON.stringify(kept)); }
        return { problems: list, sent: [] };
      }
      healthSent = d.sent; if (changed) setSetting('health_sent', JSON.stringify(d.sent));
      if (!d.now.length) return { problems: list, sent: [] };
      const m = health.email(d.now, { link: healthLink(), all: list }); const to = ownerEmails();
      for (const addr of to) {
        mailer.send({ to: addr, subject: m.subject, text: m.text })
          .then(() => { if (bizzes) try { bizzes.logEmail({ slug: '', kind: 'health', to: addr, subject: m.subject }); } catch { /* fine */ } })
          .catch((e) => console.error(new Date().toLocaleString(), `[health] Emailing ${addr} failed: ${e.message}`));
      }
      return { problems: list, sent: d.now.map((p) => p.key), to };
    }
    app.locals.healthTick = healthTick;
    app.get('/api/server/health-email', requireRole('admin'), (req, res) => {
      const s = getSettings(); res.json({ on: s.health_email !== '0', email_ready: !!mailer.configured, to: ownerEmails(), problems: health.problems(snapshot()) });
    });
    app.put('/api/server/health-email', requireRole('admin'), (req, res) => {
      const on = (req.body || {}).on; if (typeof on !== 'boolean') return bad(res, 'Say on: true or on: false.');
      setSetting('health_email', on ? '1' : '0'); res.json({ on });
    });
    if (jobsHere) setInterval(() => { if (gone()) return; try { healthTick(); } catch (e) { console.error('Health check failed:', e.message); } }, 600000).unref();
  }

  // Can the outside world reach us, and can we reach the services we use? (cached a minute)
  let checksCache = null;
  app.get('/api/server/checks', requireRole('admin'), async (req, res) => {
    if (checksCache && Date.now() - checksCache.at < 60000 && !req.query.fresh) return res.json(checksCache.data);
    const timed = async (fn) => {
      const t0 = Date.now();
      try { const note = await fn(); return { ok: true, ms: Date.now() - t0, note: note || null }; } catch (e) { return { ok: false, ms: Date.now() - t0, note: e.message }; }
    };
    const dealer = dealerOrigin();
    const [publicSite, routing] = await Promise.all([
      publicBase() ? timed(async () => {
        const r = await fetch(`${publicBase()}/healthz`, { signal: AbortSignal.timeout(8000) });
        if (!r.ok) throw new Error(`answered ${r.status}`);
        return publicBase();
      }) : Promise.resolve({ ok: null, note: 'Not known yet. It appears after the first visit through your web address, or set PUBLIC_URL in .env.' }),
      opts.router ? timed(async () => { await opts.router.path([dealer, { lat: dealer.lat + 0.01, lng: dealer.lng }]); return 'Real road times available'; })
        : Promise.resolve({ ok: null, note: 'Turned off (ROUTING=off). Routes use estimates.' }),
    ]);
    // cloudflared on this PC (it serves its own status on 127.0.0.1).
    const t = await (opts.tunnelProbe || tunnelKit.probe)();
    const tunnel = t.running
      ? { ok: t.ready, note: t.ready ? `${t.connections} connection${t.connections === 1 ? '' : 's'} to Cloudflare${t.locations.length ? ` through ${t.locations.join(', ')}` : ''}` : 'cloudflared is running but not connected yet', connections: t.connections, locations: t.locations }
      : { ok: null, note: "cloudflared's status isn't visible on this PC (an older version, or it isn't running). Open Shuttle Control on the server PC to check or connect." };
    const database = await timed(async () => {
      const r = q('PRAGMA quick_check').get();
      const v = Object.values(r)[0];
      if (v !== 'ok') throw new Error(String(v));
      return 'No problems found';
    });
    const data = { at: now(), public_site: publicSite, routing, database, tunnel, live_clients: (await allStats()).reduce((n, p) => n + p.live, 0) };
    checksCache = { at: Date.now(), data };
    res.json(data);
  });

  app.get('/api/server/logs', requireRole('admin'), async (req, res) => {
    const want = { after: Number(req.query.after) || 0, level: req.query.level, q: req.query.q, limit: req.query.limit };
    res.json({ lines: await fromPrimary('logs', want, () => logbook.recent(want)),
      files: (opts.logsDir ? createLogbook({ dir: opts.logsDir }).files() : []) });
  });
  app.get('/api/server/logs/file/:day', requireRole('admin'), (req, res) => {
    const p = opts.logsDir && createLogbook({ dir: opts.logsDir }).filePath(req.params.day);
    if (!p) return bad(res, 'No log for that day.', 404);
    res.download(p);
  });

  // Speed test: the page times a few of these. Cloudflare's data center code comes from the CF-Ray header.
}

module.exports = { mountHealth };
