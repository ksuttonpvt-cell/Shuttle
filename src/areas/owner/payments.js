// payments (Stripe) and build-your-plan prices: the owner
// Part of the shuttle server: mounted from src/app.js with the helpers it uses.
const { TRAFFIC_TYPES, mergeSnapshots } = require('../../serverstats');

function mountPayments(app, kit) {
  const {
    APP_VERSION, allStats, bad, bizOut, bizzes, bus, coresInfo, diskFree, fileSize, fromPrimary,
    getSettings, logbook, now, opts, publicBase, q, requireRole, siteBase, updaterState
  } = kit; // publicBase: a function, since it can change while the server runs

  // ---------- payments (Stripe) and build-your-plan prices: the owner ----------
  app.get('/api/server/billing', requireRole('admin'), (req, res) => {
    if (!bizzes || !bizzes.billing) return res.json({ available: false });
    const { PAID, QUICK } = require('../../pricing');
    res.json({ available: true, config: bizzes.billing.config(), prices: bizzes.billing.prices(), paid: PAID.map(([key, name]) => ({ key, name })), quick: QUICK,
      webhook_url: `${siteBase(req)}/api/stripe/webhook`, events: ['checkout.session.completed', 'customer.subscription.updated', 'customer.subscription.deleted', 'invoice.paid', 'invoice.payment_failed'] });
  });
  app.put('/api/server/billing', requireRole('admin'), (req, res) => {
    if (!req.user.owner) return bad(res, 'Only the owner can change payment settings.', 403);
    if (!bizzes || !bizzes.billing) return bad(res, 'Hosting other businesses isn’t turned on for this site.');
    const r = bizzes.billing.setConfig(req.body || {}); if (r.error) return bad(res, r.error);
    console.log(new Date().toLocaleString(), `[billing] Stripe keys changed by ${req.user.email}.`);
    res.json(r);
  });
  app.post('/api/server/billing/test', requireRole('admin'), async (req, res) => {
    if (!bizzes || !bizzes.billing) return bad(res, 'Hosting other businesses isn’t turned on for this site.');
    try { res.json(await bizzes.billing.test()); } catch (e) { bad(res, e.message); }
  });
  // Bill a business (e.g. a dealer group) by emailed invoice, net terms, instead of a card.
  app.post('/api/server/businesses/:slug/invoice', requireRole('admin'), async (req, res) => {
    if (!req.user.owner) return bad(res, 'Only the owner can change how a business pays.', 403);
    if (!bizzes || !bizzes.billing) return bad(res, 'Hosting other businesses isn’t turned on for this site.');
    const slug = String(req.params.slug); if (!bizzes.row(slug)) return bad(res, 'Business not found.', 404);
    try {
      const r = await bizzes.billing.billByInvoice(slug, req.body || {}); if (r.error) return bad(res, r.error);
      console.log(new Date().toLocaleString(), `[billing] ${slug} set to pay by invoice by ${req.user.email}.`);
      res.json({ ...r, business: bizOut(req, bizzes.details(slug)) });
    } catch (e) { bad(res, e.message); }
  });
  app.post('/api/server/billing/quote', requireRole('admin'), (req, res) => {
    if (!bizzes || !bizzes.billing) return bad(res, 'Hosting other businesses isn’t turned on for this site.');
    res.json({ quote: bizzes.billing.quote((req.body || {}).choice) });
  });

  app.post('/api/server/businesses/:slug/pause', requireRole('admin'), (req, res) => {
    if (!bizzes) return bad(res, 'Hosting other businesses isn’t turned on for this site.');
    const paused = !!(req.body && req.body.paused);
    if (!bizzes.setPaused(String(req.params.slug), paused)) return bad(res, 'Business not found.', 404);
    bus.publish('businesses-changed');
    console.log(new Date().toLocaleString(), `[businesses] ${req.params.slug} ${paused ? 'paused' : 'turned back on'} by ${req.user.email}.`);
    res.json({ business: bizOut(req, bizzes.details(String(req.params.slug))) });
  });

  // Delete a business: type its web name to confirm. Its files are kept 30 days in data/deleted.
  app.delete('/api/server/businesses/:slug', requireRole('admin'), (req, res) => {
    if (!bizzes) return bad(res, 'Hosting other businesses isn’t turned on for this site.');
    const slug = String(req.params.slug);
    if (!bizzes.row(slug)) return bad(res, 'Business not found.', 404);
    if (String((req.body && req.body.confirm) || '').trim().toLowerCase() !== slug) return bad(res, `Type ${slug} to confirm.`);
    const r = bizzes.remove(slug);
    if (r.error) return bad(res, r.error);
    bus.publish('businesses-changed');
    if (bizzes.finishDeletesSoon) bizzes.finishDeletesSoon(); else setTimeout(() => { try { bizzes.finishDeletes(); } catch { /* next start */ } }, 3000).unref();
    console.log(new Date().toLocaleString(), `[businesses] ${slug} deleted by ${req.user.email}. Kept 30 days in ${r.kept_as}.`);
    res.json({ ok: true, kept_as: r.kept_as });
  });

  app.get('/api/server/status', requireRole('admin'), async (req, res) => {
    const u = await updaterState();
    const b = opts.backups;
    const backups = b ? b.list() : [];
    const parts = await allStats();
    res.json({
      ...mergeSnapshots(parts),
      traffic_types: TRAFFIC_TYPES,
      // Names for the "By business" list ('' is this PC's own shuttle).
      business_names: Object.fromEntries([['', 'This shuttle'], ...(bizzes ? bizzes.list().map((b) => [b.slug, b.name]) : [])]),
      cores: await coresInfo(parts),
      supervised: !!opts.supervised,
      can_restart: !!opts.restart,
      version: { app: APP_VERSION, version: u.version || null, version_date: u.versionDate || null, auto_update: !!u.enabled, reason: u.reason || null, last_check: u.lastCheck || null, last_error: u.lastError || null, checking: !!u.checking },
      database: { size_mb: Math.round(((fileSize(opts.dbFile) + fileSize(`${opts.dbFile}-wal`)) / 1048576) * 10) / 10, file: opts.dbFile || null },
      disk: diskFree(),
      shuttle: {
        open_rides: q("SELECT COUNT(*) AS n FROM rides WHERE status IN ('requested','assigned','en_route','onboard')").get().n,
        drivers_on_duty: q('SELECT COUNT(*) AS n FROM users WHERE on_duty = 1').get().n,
        signed_in_devices: q('SELECT COUNT(*) AS n FROM sessions WHERE expires_at > ?').get(now()).n,
      },
      log_counts: await fromPrimary('logcounts', null, () => logbook.counts()),
      backups: b ? {
        count: backups.length, total_mb: Math.round((b.totalSize() / 1048576) * 10) / 10,
        last_daily: backups.find((x) => x.kind === 'daily')?.made_at || null, time: getSettings().backup_time || '', pending_restore: b.pendingRestore(),
      } : null,
      public_url: publicBase(),
    });
  });

}

module.exports = { mountPayments };
