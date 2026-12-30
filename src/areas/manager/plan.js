// Settings → Billing: a hosted business pays for what it uses
// Part of the shuttle server: mounted from src/app.js with the helpers it uses.
function mountPlan(app, kit) {
  const {
    bad, baseUrl, opts, requireRole
  } = kit;

  // ---------- Settings → Billing: a hosted business pays for what it uses ----------
  const noBilling = (res) => bad(res, 'Billing is handled by Turas Lúbtha for this shuttle.', 404);
  app.get('/api/billing', requireRole('admin'), (req, res) => { if (!opts.billing) return noBilling(res); res.json(opts.billing.info()); });
  app.post('/api/billing/quote', requireRole('admin'), (req, res) => { if (!opts.billing) return noBilling(res); res.json({ quote: opts.billing.quote((req.body || {}).choice) }); });
  app.post('/api/billing/leaving', requireRole('admin'), (req, res) => {
    if (!opts.billing || !opts.billing.leaving) return noBilling(res);
    const b = req.body || {};
    if (b.reasons != null && !Array.isArray(b.reasons)) return bad(res, 'Pick a reason or write a few words.');
    const r = opts.billing.leaving({ reasons: b.reasons, comment: typeof b.comment === 'string' ? b.comment : '', by: req.user.email });
    if (r.error) return bad(res, r.error);
    res.json({ ok: true });
  });
  app.post('/api/billing/change', requireRole('admin'), async (req, res) => {
    if (!opts.billing) return noBilling(res);
    try {
      const r = await opts.billing.change((req.body || {}).choice, { origin: baseUrl(req), returnUrl: `${baseUrl(req)}/admin#settings/billing`, email: req.user.email });
      if (r.error) return bad(res, r.error);
      console.log(new Date().toLocaleString(), `[billing] plan changed by ${req.user.email}.`);
      res.json(r);
    } catch (e) { bad(res, `Stripe: ${e.message}`, 502); }
  });
  // Invite a business: this business's link, and who joined with it (a month free for both once they pay).
  app.get('/api/billing/invite', requireRole('admin'), (req, res) => {
    if (!opts.billing || !opts.billing.invite) return noBilling(res);
    try { res.json(opts.billing.invite()); } catch (e) { bad(res, e.message); }
  });
  app.post('/api/billing/portal', requireRole('admin'), async (req, res) => {
    if (!opts.billing) return noBilling(res);
    try { const r = await opts.billing.portal(`${baseUrl(req)}/admin#settings/billing`); if (r.error) return bad(res, r.error); res.json(r); }
    catch (e) { bad(res, `Stripe: ${e.message}`, 502); }
  });
}

module.exports = { mountPlan };
