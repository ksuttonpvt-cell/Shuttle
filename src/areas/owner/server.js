// the Server page: version and updates, businesses on this PC, backup places, driver app updates
// Part of the shuttle server: mounted from src/app.js with the helpers it uses.
const crypto = require('node:crypto');

const { OAUTH, S3_PRESETS, cleanPlace, createOffsite, publicPlace } = require('../../offsite');
const { coresAvailable, coresWanted } = require('../../cluster');
const fs = require('node:fs');
const path = require('node:path');

function mountServer(app, kit) {
  const {
    APP_VERSION, CHANGELOG, bad, baseUrl, bus, homeInfo, localDate, now, opts, q, rawLive, requireRole,
    stats, str
  } = kit;

  // ---------- version + updates ----------
  // The copy running background jobs also runs the automatic updates: ask it.
  async function updaterState() {
    if (!opts.updater) return {};
    if (bus.jobs) return opts.updater.state;
    try { return await bus.ask('jobs', 'updater-state', null, 3000); } catch { return opts.updater.state; }
  }
  bus.answer('updater-state', () => (opts.updater ? opts.updater.state : {}));
  bus.answer('update-check', async () => ({ result: await opts.updater.check(), state: opts.updater.state }));
  // Each copy's live numbers (Admin → Server adds them up).
  bus.answer('stats', () => ({ snapshot: stats.snapshot(), active: stats.active(), live: rawLive.count, worker: bus.worker, pid: process.pid }));
  async function allStats() {
    try { return await bus.gather('stats'); } catch { return [{ snapshot: stats.snapshot(), active: stats.active(), live: rawLive.count, worker: bus.worker, pid: process.pid }]; }
  }
  // With several cores the main process keeps the log: ask it.
  const fromPrimary = async (kind, data, fallback) => {
    if (!bus.clustered) return fallback();
    try { return await bus.ask('primary', kind, data, 3000); } catch { return fallback(); }
  };
  const serverSetting = (k) => q('SELECT value FROM settings WHERE key = ?').get(k)?.value || '';
  async function coresInfo(parts) {
    const setting = serverSetting('server_cores') || 'auto';
    const ram = Number(serverSetting('server_ram_mb')) || 0;
    const primary = bus.clustered ? await fromPrimary('info', null, () => null) : null;
    return {
      setting, available: coresAvailable(), wanted: coresWanted(setting), running: parts.length,
      ram_mb: ram, bandwidth_mbps: Number(serverSetting('server_bandwidth_mbps')) || 0,
      fixed_by_env: { cores: process.env.CORES || null, ram_mb: process.env.RAM_MB || null }, // .env wins over these settings
      rss_mb: primary ? primary.rss_mb : null, pc_total_mb: Math.round(require('node:os').totalmem() / 1048576),
      used_by_ram: primary ? primary.count : parts.length, ram_restarts: primary ? primary.ram_restarts : 0,
      copies: parts.map((p) => ({ worker: p.worker, pid: p.pid, site_mb: p.snapshot.memory.site_mb, cpu: p.snapshot.cpu.process, live: p.live })).sort((a, b) => a.worker - b.worker),
    };
  }

  app.get('/api/version', requireRole('admin'), async (req, res) => {
    const u = await updaterState();
    res.json({ version: u.version || null, version_date: u.versionDate || null, auto_update: !!u.enabled,
      reason: u.reason || null, last_check: u.lastCheck || null, last_error: u.lastError || null, undone: u.undone || null });
  });
  app.post('/api/updates/check', requireRole('admin'), async (req, res) => {
    if (!opts.updater) return bad(res, 'Updates are not available here.');
    const { result, state } = bus.jobs ? { result: await opts.updater.check(), state: opts.updater.state } : await bus.ask('jobs', 'update-check', null, 600000);
    const msg = { 'up-to-date': 'You already have the latest version.', updated: 'Update installed. The site is restarting — reload in a few seconds.',
      busy: 'Already checking — try again in a moment.', skipped: state.reason || 'Automatic updates are off.',
      error: state.lastError || 'The update check failed.' }[result];
    res.status(result === 'error' ? 502 : 200).json({ result, message: msg });
  });

  // ---------- server (Admin → Server) ----------
  const dataDir = opts.dbFile && opts.dbFile !== ':memory:' ? path.dirname(opts.dbFile) : null;
  const fileSize = (f) => { try { return fs.statSync(f).size; } catch { return 0; } };
  function diskFree() {
    if (!dataDir || !fs.statfsSync) return null;
    try { const s = fs.statfsSync(dataDir); return { free_mb: Math.round((s.bavail * s.bsize) / 1048576), total_mb: Math.round((s.blocks * s.bsize) / 1048576) }; } catch { return null; }
  }
  // Version and "What's new", for admins.
  app.get('/api/about', requireRole('admin'), (req, res) => {
    const u = opts.updater?.state || {};
    res.json({ version: APP_VERSION, build: { hash: u.version || null, date: u.versionDate || null }, changelog: CHANGELOG });
  });

  // ---------- other businesses on this PC (Server → Businesses) ----------
  // Each one gets its own separate database and its own address; its owner finishes setting it
  // up with a one-time setup link. Super admins only (the /api/server gate above).
  const bizzes = opts.businesses || null;
  const bizDomain = opts.businessDomain || 'turaslubtha.com';
  // Each business lives at turaslubtha.com/<name> (http://website.localhost:3000/<name> on this PC).
  const siteBase = (req) => {
    const host = String(req.get('host') || '').toLowerCase();
    return /(^|\.)localhost(:\d+)?$/.test(host) ? `http://website.localhost${(host.match(/:\d+$/) || [''])[0]}` : `https://${bizDomain}`;
  };
  const bizUrl = (req, slug) => `${siteBase(req)}/${slug}`;

  // ---------- backup copies in other places (owner only) ----------
  // Another drive or folder, cloud buckets, Dropbox, Google Drive, OneDrive. Kept in the businesses
  // directory (not any business's settings); secrets and sign-in tokens never leave the server.
  const PLACES = 'backup_places'; const OAUTH_STATE = 'backup_oauth_state';
  const readMeta = (k) => { try { return JSON.parse(bizzes.getMeta(k) || 'null'); } catch { return null; } };
  const placesList = () => {
    if (!bizzes) return [];
    let list = readMeta(PLACES);
    if (!Array.isArray(list)) {
      // The one bucket from before (Off-PC copy) becomes the first place.
      const oldCfg = readMeta('offsite_config');
      list = oldCfg ? [{ id: crypto.randomBytes(6).toString('hex'), kind: 's3', preset: /r2\.cloudflarestorage/.test(oldCfg.endpoint) ? 'r2' : 'other',
        label: /r2\.cloudflarestorage/.test(oldCfg.endpoint) ? 'Cloudflare R2' : 'Cloud bucket', enabled: true, ...oldCfg, status: readMeta('offsite_status') }] : [];
      bizzes.setMeta(PLACES, JSON.stringify(list));
    }
    return list;
  };
  const savePlaces = (list) => bizzes.setMeta(PLACES, JSON.stringify(list.map(({ access, ...p }) => p))); // short-lived access tokens aren't kept
  const savePlace = (p) => { const list = placesList(); const i = list.findIndex((x) => x.id === p.id); if (i >= 0) { list[i] = { ...list[i], ...p }; savePlaces(list); } };
  const offsite = bizzes ? createOffsite({
    places: placesList, savePlace,
    sources: () => {
      const dir = path.dirname(bizzes.dirFile);
      return [{ name: 'shuttle', file: opts.dbFile && opts.dbFile !== ':memory:' ? opts.dbFile : path.join(dir, 'shuttle.db') },
        { name: 'directory', file: bizzes.dirFile },
        ...bizzes.list().map((b) => ({ name: `businesses/${b.slug}`, file: bizzes.fileOf(b.slug) }))];
    },
    tmpDir: path.join(path.dirname(bizzes.dirFile), 'backups'),
    log: (m, level) => (level === 'error' ? console.error : console.log)(new Date().toLocaleString(), '[backups]', m),
    urls: opts.backupUrls || {},
  }) : null;
  const anyPlaceOn = () => placesList().some((p) => p.enabled !== false);
  const oauthRedirect = (req) => `${baseUrl(req)}/api/server/backup-places/oauth/callback`;
  const placesOut = (req) => ({ available: !!offsite, busy: !!(offsite && offsite.busy), places: placesList().map(publicPlace),
    presets: S3_PRESETS, clouds: Object.entries(OAUTH).map(([kind, o]) => ({ kind, name: o.name, price: o.price, how: o.how })),
    redirect_uri: oauthRedirect(req) });
  const findPlace = (req, res) => {
    const p = placesList().find((x) => x.id === req.params.id);
    if (!p) { res.status(404).json({ error: 'That place is gone. Reload the page.' }); return null; }
    return p;
  };
  const sayBackup = (m) => console.log(new Date().toLocaleString(), '[backups]', m);
  // ---------- driver app updates (owner only) ----------
  // GitHub uploads each new Android app with this key; phones then update from this PC.
  const releases = opts.appReleases || null;
  const appOut = () => ({ available: !!releases, has_key: !!(releases && releases.hasKey()), latest: releases ? releases.latest() : null, download: releases ? releases.DOWNLOAD_PATH : null });
  app.get('/api/server/app-updates', requireRole('admin'), (req, res) => res.json(appOut()));
  app.post('/api/server/app-updates/key', requireRole('admin'), (req, res) => {
    if (!releases) return bad(res, 'App updates are not available here.');
    const key = releases.newKey();
    console.log(new Date().toLocaleString(), `[app] ${req.user.name} made a new app upload key (the old one no longer works).`);
    res.json({ ...appOut(), key });
  });
  app.get('/api/server/backup-places', requireRole('admin'), (req, res) => res.json(placesOut(req)));
  // Add a place. Drives, folders and buckets are tested first; sign-in clouds then need Connect.
  app.post('/api/server/backup-places', requireRole('admin'), async (req, res) => {
    if (!offsite) return bad(res, 'Backup copies are not available here.');
    let p;
    try { p = { id: crypto.randomBytes(6).toString('hex'), ...cleanPlace(req.body || {}) }; } catch (e) { return bad(res, e.message); }
    if (placesList().length >= 12) return bad(res, 'That\'s plenty of places (12). Remove one first.');
    if (!OAUTH[p.kind]) { try { await offsite.test(p); } catch (e) { return bad(res, `Not saved: the test copy didn't work. ${e.message}`); } }
    savePlaces([...placesList(), p]);
    sayBackup(`${req.user.name} added a backup place: ${p.label} (${publicPlace(p).where}).`);
    res.status(201).json({ ...placesOut(req), added: publicPlace(p) });
  });
  app.put('/api/server/backup-places/:id', requireRole('admin'), async (req, res) => {
    const old = findPlace(req, res); if (!old) return;
    let p;
    try { p = { ...old, ...cleanPlace({ ...req.body, kind: old.kind }, old) }; } catch (e) { return bad(res, e.message); }
    const onlyToggle = Object.keys(req.body || {}).every((k) => k === 'enabled' || k === 'label');
    if (!OAUTH[p.kind] && !onlyToggle) { try { await offsite.test(p); } catch (e) { return bad(res, `Not saved: the test copy didn't work. ${e.message}`); } }
    savePlace(p);
    res.json(placesOut(req));
  });
  app.delete('/api/server/backup-places/:id', requireRole('admin'), (req, res) => {
    const p = findPlace(req, res); if (!p) return;
    savePlaces(placesList().filter((x) => x.id !== p.id));
    sayBackup(`${req.user.name} removed the backup place ${p.label}. Copies already there are kept.`);
    res.json(placesOut(req));
  });
  app.post('/api/server/backup-places/:id/test', requireRole('admin'), async (req, res) => {
    const p = findPlace(req, res); if (!p) return;
    try { await offsite.test(p); res.json({ ok: true }); } catch (e) { bad(res, e.message); }
  });
  // Sign-in clouds: send the owner to sign in; they come back to /oauth/callback.
  app.post('/api/server/backup-places/:id/connect', requireRole('admin'), (req, res) => {
    const p = findPlace(req, res); if (!p) return;
    if (!OAUTH[p.kind]) return bad(res, 'Only Dropbox, Google Drive and OneDrive need connecting.');
    const state = crypto.randomBytes(18).toString('base64url');
    const redirectUri = oauthRedirect(req);
    bizzes.setMeta(OAUTH_STATE, JSON.stringify({ state, id: p.id, redirectUri, until: Date.now() + 15 * 60000 }));
    res.json({ url: offsite.authUrl(p, { redirectUri, state }) });
  });
  app.get('/api/server/backup-places/oauth/callback', requireRole('admin'), async (req, res) => {
    const back = (msg, ok) => res.redirect(`/admin?backup_${ok ? 'ok' : 'err'}=${encodeURIComponent(msg)}#server`);
    const st = readMeta(OAUTH_STATE);
    if (!st || st.state !== req.query.state || st.until < Date.now()) return back('That sign-in link is old or wasn\'t started here. Press Connect again.');
    bizzes.setMeta(OAUTH_STATE, '');
    const p = placesList().find((x) => x.id === st.id);
    if (!p) return back('That place was removed. Add it again.');
    if (req.query.error) return back(`Sign-in was cancelled (${String(req.query.error_description || req.query.error).slice(0, 120)}).`);
    try {
      const done = await offsite.finishSignIn(p, { code: String(req.query.code || ''), redirectUri: st.redirectUri });
      savePlace(done);
      await offsite.test(done);
      sayBackup(`${req.user.name} connected ${OAUTH[p.kind].name} for backups.`);
      back(`${p.label} is connected. A test copy was saved there.`, true);
    } catch (e) { back(e.message); }
  });
  // Send a copy now: to every place, or one (?id=).
  app.post('/api/server/backup-places/run', requireRole('admin'), async (req, res) => {
    if (!offsite) return bad(res, 'Backup copies are not available here.');
    const only = req.body && req.body.id ? String(req.body.id) : null;
    if (!only && !anyPlaceOn()) return bad(res, 'Add a place first.');
    try { const results = await offsite.run({ only }); res.json({ ...placesOut(req), results }); } catch (e) { bad(res, e.message, 500); }
  });
  // Each business's billing: what it pays (from its vans, drivers and features) and its Stripe status.
  const billingOf = (slug, plan) => {
    if (!bizzes || !bizzes.billing) return null;
    const { choiceFromPlan } = require('../../pricing');
    return { ...(bizzes.billing.statusOf(slug) || {}), price: bizzes.billing.quote(choiceFromPlan(plan || {})).month };
  };
  const noteOf = (slug) => { const n = bizzes && bizzes.notes ? bizzes.notes.get(slug) : null; return n ? { has: !!n.notes, last_spoke: n.last_spoke, follow_up: n.follow_up } : null; };
  const bizOut = (req, d) => ({ ...d, my_notes: noteOf(d.slug), billing: billingOf(d.slug, d.plan),
    check: require('../../nudges').checkUp(d, { billing: billingOf(d.slug, d.plan), note: noteOf(d.slug), today: localDate(now()) }), url: bizUrl(req, d.slug), also_url: '', setup_url: d.setup_code ? `${bizUrl(req, d.slug)}/setup?code=${encodeURIComponent(d.setup_code)}` : '' });
  app.get('/api/server/businesses', requireRole('admin'), (req, res) => {
    if (!bizzes) return res.json({ available: false, businesses: [] });
    // Opened at the shuttle's own address: businesses can be tried under that address too.
    if (opts.rememberHome) opts.rememberHome(req.get('host'));
    const { suggestName } = require('../../businesses');
    res.json({ available: true, domain: bizDomain, site: siteBase(req), signin_url: `${siteBase(req)}/signin`,
      suggest: req.query.name ? suggestName(req.query.name) : undefined,
      home: homeInfo(), main_domain: bizDomain,
      businesses: bizzes.list().map((b) => bizzes.details(b.slug)).filter(Boolean).map((d) => bizOut(req, d)) });
  });
  app.post('/api/server/businesses', requireRole('admin'), (req, res) => {
    if (!bizzes) return bad(res, 'Hosting other businesses isn’t turned on for this site.');
    const b = req.body || {};
    const made = bizzes.create({ slug: b.slug, name: str(b.name, 120), by: req.user.email, plan: b.plan, settings: b.settings });
    if (made.error) return bad(res, made.error);
    bus.publish('businesses-changed');
    res.status(201).json({ business: bizOut(req, bizzes.details(made.business.slug)) });
  });

  return { allStats, anyPlaceOn, bizDomain, bizOut, bizUrl, bizzes, coresInfo, dataDir, diskFree, fileSize, fromPrimary, offsite, placesList, serverSetting, siteBase, updaterState };
}

module.exports = { mountServer };
