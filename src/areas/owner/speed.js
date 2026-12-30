// page speed on real devices
// Part of the shuttle server: mounted from src/app.js with the helpers it uses.
const { coresAvailable } = require('../../cluster');
const tunnelKit = require('../../tunnel');

function mountSpeed(app, kit) {
  const {
    CHECK_EVERY_DAYS, allStats, bad, clientIp, coresInfo, getSettings, lastCheck, limits, now, opts, q,
    requireRole, runBackupCheck, serverSetting
  } = kit;

  // ---------- page speed on real devices ----------
  // Every page reports how long it took to load (see the end of common.js). Only times,
  // the page (tracking links shortened to /t), the kind of device and network are kept.
  const PERF_PAGES = { '/': '/', '/admin': '/admin', '/advisor': '/advisor', '/desk': '/desk', '/driver': '/driver', '/login': '/login', '/request': '/request' };
  const PERF_PARTS = ['dns', 'connect', 'tls', 'wait', 'download', 'build', 'ready', 'data', 'tiles'];
  app.post('/api/perf', (req, res) => {
    res.status(204).end();
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const p = String(b.page || '');
    const page = PERF_PAGES[p] || (p.startsWith('/t/') ? '/t' : p.startsWith('/reset/') ? '/reset' : null);
    if (!page) return;
    const key = `perf|${clientIp(req)}`;
    if (limits.count(key, 3600000) >= 120) return; // one device can't flood it
    limits.hit(key, 3600000);
    const n = (v) => { const x = Math.round(Number(v)); return Number.isFinite(x) && x >= 0 ? Math.min(x, 600000) : 0; };
    const word = (v, ok) => (ok.includes(String(v)) ? String(v) : '');
    const vals = PERF_PARTS.map((k) => n(b[k]));
    if (!vals[PERF_PARTS.indexOf('ready')]) return;
    q(`INSERT INTO perf (at, page, role, device, net, proto, nav, ${PERF_PARTS.join(', ')}, tiles_n) VALUES (?, ?, ?, ?, ?, ?, ?, ${PERF_PARTS.map(() => '?').join(', ')}, ?)`)
      .run(now(), page, req.user ? req.user.role : 'customer', word(b.device, ['phone', 'computer']), word(b.net, ['slow-2g', '2g', '3g', '4g']),
        word(b.proto, ['h3', 'h2', 'http/1.1']), word(b.type, ['navigate', 'reload', 'back_forward', 'prerender']), ...vals, Math.min(n(b.tiles_n), 500));
  });
  app.get('/api/server/perf', requireRole('admin'), (req, res) => {
    const days = Math.min(Math.max(Number(req.query.days) || 7, 1), 14);
    const rows = q('SELECT * FROM perf WHERE at >= ? ORDER BY at DESC LIMIT 20000').all(new Date(Date.now() - days * 86400000).toISOString());
    const pct = (list, p) => { const v = list.filter((x) => x != null).sort((a, c) => a - c); return v.length ? v[Math.min(v.length - 1, Math.floor(p * v.length))] : null; };
    const sum = (list) => ({ median: pct(list, 0.5), p90: pct(list, 0.9), worst: list.length ? Math.max(...list) : null });
    const fresh = rows.filter((r) => r.dns > 0 || r.connect > 0); // had to look up the address / connect
    const parts = {
      dns: sum(fresh.map((r) => r.dns)), connect: sum(fresh.map((r) => r.connect)), wait: sum(rows.map((r) => r.wait)),
      download: sum(rows.map((r) => r.download)), build: sum(rows.map((r) => r.build)), ready: sum(rows.map((r) => r.ready)),
      data: sum(rows.filter((r) => r.data).map((r) => r.data)), tiles: sum(rows.filter((r) => r.tiles_n).map((r) => r.tiles)),
    };
    const LABEL = { dns: 'Finding the address (DNS)', connect: 'Connecting', wait: 'Waiting for the shuttle PC', download: 'Downloading', build: 'Building the page', data: 'Loading rides and data', tiles: 'Map images' };
    const biggest = (r) => {
      const cand = { dns: r.dns, connect: r.connect, wait: r.wait, download: r.download, build: r.build, data: r.data ? Math.max(0, r.data - r.ready) : 0, tiles: r.tiles_n ? r.tiles : 0 };
      const k = Object.keys(cand).sort((a, c) => cand[c] - cand[a])[0];
      return { part: k, label: LABEL[k], ms: cand[k] };
    };
    const SLOW = 5000;
    const slow = rows.filter((r) => Math.max(r.ready, r.data || 0) >= SLOW).slice(0, 25).map((r) => ({
      at: r.at, page: r.page, role: r.role, device: r.device, net: r.net, proto: r.proto,
      ready: r.ready, data: r.data, dns: r.dns, connect: r.connect, wait: r.wait, download: r.download, tiles: r.tiles, biggest: biggest(r),
    }));
    const blame = {}; for (const s of rows.filter((r) => Math.max(r.ready, r.data || 0) >= SLOW)) { const k = biggest(s).part; blame[k] = (blame[k] || 0) + 1; }
    const byPage = {};
    for (const r of rows) (byPage[r.page] = byPage[r.page] || []).push(r.ready);
    const byDevice = {};
    for (const r of rows) { const k = `${r.device || 'unknown'}${r.net ? ` · ${r.net}` : ''}`; (byDevice[k] = byDevice[k] || []).push(r.ready); }
    res.json({
      days, count: rows.length, slow_ms: SLOW, slow_count: rows.filter((r) => Math.max(r.ready, r.data || 0) >= SLOW).length,
      parts, labels: LABEL, slow, blame,
      pages: Object.entries(byPage).map(([page, v]) => ({ page, count: v.length, ...sum(v) })).sort((a, c) => c.count - a.count),
      devices: Object.entries(byDevice).map(([device, v]) => ({ device, count: v.length, ...sum(v) })).sort((a, c) => c.count - a.count),
    });
  });

  app.get('/api/server/ping', requireRole('admin'), (req, res) => {
    const ray = String(req.get('cf-ray') || '');
    res.set('Cache-Control', 'no-store').json({ t: Date.now(), colo: ray.includes('-') ? tunnelKit.placeOf(ray.split('-').pop()) : null, via_cloudflare: !!req.get('cf-connecting-ip') });
  });

  app.get('/api/server/updates', requireRole('admin'), async (req, res) => {
    res.json({ history: opts.updater?.history ? await opts.updater.history() : [] });
  });

  app.post('/api/server/restart', requireRole('admin'), (req, res) => {
    if (!opts.restart) return bad(res, 'Restart is not available here.');
    console.log(new Date().toLocaleString(), `[server] Restart requested by ${req.user.name}.`);
    res.json({ ok: true, message: 'Restarting. The site will be back in about 10 seconds.' });
    setTimeout(opts.restart, 300);
  });

  // Processor cores, memory and bandwidth (super admins). Cores and memory are used from the
  // next restart; the bandwidth limit right away.
  app.put('/api/server/resources', requireRole('admin'), async (req, res) => {
    const b = req.body || {};
    const avail = coresAvailable();
    const set = (k, v) => q('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);
    const before = { cores: serverSetting('server_cores') || 'auto', ram: Number(serverSetting('server_ram_mb')) || 0 };
    if (b.cores != null) {
      const v = String(b.cores).trim().toLowerCase();
      const n = Number(v);
      if (v !== 'auto' && !(Number.isInteger(n) && n >= 1 && n <= avail)) return bad(res, `Pick Auto or 1 to ${avail} cores.`);
      set('server_cores', v);
    }
    if (b.ram_mb != null) {
      const n = Number(b.ram_mb);
      if (!(Number.isInteger(n) && (n === 0 || (n >= 512 && n <= 1048576)))) return bad(res, 'Pick no limit, or at least 512 MB.');
      set('server_ram_mb', String(n));
    }
    if (b.bandwidth_mbps != null) {
      const n = Number(b.bandwidth_mbps);
      if (!(Number.isFinite(n) && (n === 0 || (n >= 1 && n <= 10000)))) return bad(res, 'Pick no limit, or 1 to 10000 Mbps.');
      set('server_bandwidth_mbps', String(n));
    }
    const after = { cores: serverSetting('server_cores') || 'auto', ram: Number(serverSetting('server_ram_mb')) || 0 };
    console.log(new Date().toLocaleString(), `[server] ${req.user.name} set cores ${after.cores}, memory ${after.ram ? `${after.ram} MB` : 'no limit'}, bandwidth ${Number(serverSetting('server_bandwidth_mbps')) ? `${serverSetting('server_bandwidth_mbps')} Mbps` : 'no limit'}.`);
    res.json({ cores: await coresInfo(await allStats()), restart_needed: before.cores !== after.cores || before.ram !== after.ram });
  });

  // Backups
  const needBackups = (res) => { if (!opts.backups) { bad(res, 'Backups are not set up on this server.'); return false; } return true; };
  app.get('/api/server/backups', requireRole('admin'), (req, res) => {
    if (!needBackups(res)) return;
    res.json({ backups: opts.backups.list(), pending_restore: opts.backups.pendingRestore(), time: getSettings().backup_time || '', check: lastCheck(), check_every_days: CHECK_EVERY_DAYS });
  });
  app.post('/api/server/backups/check', requireRole('admin'), (req, res) => {
    if (!needBackups(res)) return;
    const name = req.body && req.body.name ? String(req.body.name) : null;
    if (name && !opts.backups.path(name)) return bad(res, 'Backup not found.', 404);
    res.json({ check: runBackupCheck(name) });
  });

  return { needBackups };
}

module.exports = { mountSpeed };
