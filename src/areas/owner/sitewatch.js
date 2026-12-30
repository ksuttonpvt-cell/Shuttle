// site-down watch: own-server businesses that stop checking in
// Part of the shuttle server: mounted from src/app.js with the helpers it uses.
const { toE164 } = require('../../sms');

function mountSiteWatch(app, kit) {
  const {
    SUPPORT_HOOK_RE, bad, bizDomain, bizOut, bizUrl, bizzes, db, getSettings, hosted, jobsHere, mailer,
    opts, push, q, quietly, relAvailable, requireRole, setSetting, siteVisits, sms, str, supportToDiscord, tz
  } = kit;

  // ---------- Site-down watch: own-server businesses that stop checking in ----------
  // Licensed servers check for updates every 5 minutes. If one is quiet for 20, the owner hears about
  // it (phone notice, email, Discord) and so does the business's contact (email and text), once;
  // and again when it's back. Runs on the owner's server only.
  const DOWN_AFTER_MIN = 20;
  async function licenseAlert(l, up) {
    const when = new Date(l.last_seen).toLocaleString('en-US', { timeZone: tz(), month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const title = up ? `✅ ${l.name}'s shuttle site is back` : `🔴 ${l.name}'s shuttle site looks down`;
    const body = up ? `It checked in again at ${when}.` : `Its server hasn't checked in since ${when}. It may be off, asleep or offline.`;
    const owners = q("SELECT * FROM users WHERE owner = 1 AND role = 'admin' AND active = 1").all();
    const went = [];
    quietly(push.notifyUsers(owners.map((u) => u.id), { title, body, tag: `license-${l.id}`, url: '/admin#server' }));
    const jobs = [];
    if (mailer.configured) {
      const to = [...new Set([...owners.map((u) => u.email), l.alert_email].filter(Boolean))];
      const advice = up ? '' : '\n\nWorth checking: is the computer on and awake, is it online, and is the Turas Lúbtha service running? Restarting the computer fixes most of these.';
      for (const addr of to) jobs.push(mailer.send({ to: addr, subject: title.replace(/^\S+\s/, ''), text: `${body}${advice}\n\nTuras Lúbtha` }).then(() => went.push(`email ${addr}`)).catch((e) => went.push(`email failed: ${e.message}`)));
    }
    const phone = toE164(l.alert_phone || '');
    if (phone && sms.configured) jobs.push(Promise.resolve().then(() => sms.send(phone, `Turas Lúbtha: ${title.replace(/^\S+\s/, '')}. ${body}`)).then(() => went.push('text')).catch((e) => went.push(`text failed: ${e.message}`)));
    const cfg = bizzes.support && bizzes.support.config();
    if (cfg && cfg.webhook) {
      jobs.push((opts.discordFetch || fetch)(cfg.webhook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(8000),
        body: JSON.stringify({ content: cfg.ping && !up ? (/^\d+$/.test(cfg.ping) ? `<@${cfg.ping}>` : cfg.ping.startsWith('role:') ? `<@&${cfg.ping.slice(5)}>` : `@${cfg.ping}`) : '', embeds: [{ title, description: body, color: up ? 0x15803d : 0xb91c1c, timestamp: new Date().toISOString() }] }) })
        .then((r) => { if (!r.ok) throw new Error(`Discord answered ${r.status}`); went.push('Discord'); }).catch((e) => went.push(`Discord failed: ${e.message}`)));
    }
    await Promise.all(jobs);
    return went;
  }
  async function licenseWatch(at = Date.now()) {
    if (!relAvailable()) return { down: [], back: [] };
    const out = { down: [], back: [] };
    for (const l of bizzes.licenses.back()) { bizzes.licenses.setDown(l.id, null); out.back.push({ id: l.id, name: l.name, sent: await licenseAlert(l, true) }); }
    for (const l of bizzes.licenses.quiet(new Date(at - DOWN_AFTER_MIN * 60000).toISOString())) {
      bizzes.licenses.setDown(l.id, l.last_seen); // quiet since: any check-in after this means it's back
      out.down.push({ id: l.id, name: l.name, sent: await licenseAlert(l, false) });
    }
    return out;
  }
  app.locals.licenseWatch = licenseWatch;
  if (jobsHere && !hosted && bizzes && bizzes.licenses) {
    setInterval(() => { licenseWatch().catch((e) => console.error('Site-down watch failed:', e.message)); }, 5 * 60000).unref();
  }
  app.put('/api/server/licenses/:id/contact', requireRole('admin'), (req, res) => {
    if (!relAvailable()) return bad(res, 'Licenses aren’t available on this server.');
    const email = str(req.body.email, 200) || null; const phone = str(req.body.phone, 40) || null;
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return bad(res, 'That email address doesn’t look right.');
    if (phone && !toE164(phone)) return bad(res, 'That phone number doesn’t look right.');
    if (!bizzes.licenses.setContact(Number(req.params.id), { email, phone })) return bad(res, 'Not found.', 404);
    res.json({ license: bizzes.licenses.get(Number(req.params.id)) });
  });
  const needSupport = (res) => { if (!bizzes || !bizzes.support) { bad(res, 'Messages aren’t available on this site.'); return false; } return true; };
  const supportCfgOut = () => { const c = bizzes.support.config(); return { webhook_set: !!c.webhook, webhook_hint: c.webhook ? `…/${c.webhook.split('/').pop().slice(-4)}` : null, ping: c.ping, invite: c.invite, email: c.email !== false, email_ready: !!mailer.configured }; };
  app.get('/api/server/support', requireRole('admin'), (req, res) => {
    if (!bizzes || !bizzes.support) return res.json({ available: false, messages: [], new: 0 });
    res.json({ available: true, config: supportCfgOut(), messages: bizzes.support.list(), new: bizzes.support.countNew() });
  });
  app.put('/api/server/support/config', requireRole('admin'), (req, res) => {
    if (!needSupport(res)) return;
    const b = req.body || {}; const next = {};
    if (b.remove_webhook) next.webhook = '';
    else if (b.webhook !== undefined && String(b.webhook).trim()) {
      const h = String(b.webhook).trim(); if (!SUPPORT_HOOK_RE.test(h)) return bad(res, 'Paste a Discord webhook link (it starts with https://discord.com/api/webhooks/).');
      next.webhook = h;
    }
    if (b.ping !== undefined) {
      const p = String(b.ping || '').trim();
      if (p && !/^(\d{15,22}|role:\d{15,22}|here|everyone)$/.test(p)) return bad(res, 'Ping: your Discord user ID (a long number), role:<role ID>, here, everyone, or leave it empty.');
      next.ping = p;
    }
    if (b.invite !== undefined) {
      const v = String(b.invite || '').trim();
      if (v && !/^https:\/\/(discord\.gg|(www\.)?discord\.com\/invite)\/[\w-]+$/.test(v)) return bad(res, 'Use a Discord invite link like https://discord.gg/abc123.');
      next.invite = v;
    }
    if (b.email !== undefined) next.email = !!b.email;
    bizzes.support.setConfig(next);
    res.json({ config: supportCfgOut() });
  });
  app.post('/api/server/support/test', requireRole('admin'), async (req, res) => {
    if (!needSupport(res)) return;
    const cfg = bizzes.support.config(); if (!cfg.webhook) return bad(res, 'Add your Discord webhook first.');
    try { await supportToDiscord({ business: 'Turas Lúbtha (test)', from_name: req.user.name, from_role: 'Owner', from_email: '', kind: 'help', message: 'Test message: messages from businesses will show up here.' }, cfg); res.json({ ok: true }); }
    catch (e) { bad(res, `Couldn't post to Discord: ${e.message}`); }
  });
  app.post('/api/server/support/:id', requireRole('admin'), (req, res) => {
    if (!needSupport(res)) return;
    const status = req.body && req.body.status === 'done' ? 'done' : 'new';
    if (!bizzes.support.setStatus(Number(req.params.id), status)) return bad(res, 'Not found.', 404);
    res.json({ ok: true });
  });
  app.delete('/api/server/support/:id', requireRole('admin'), (req, res) => {
    if (!needSupport(res)) return;
    if (!bizzes.support.remove(Number(req.params.id))) return bad(res, 'Not found.', 404);
    res.json({ ok: true });
  });
  // Website visitors (src/sitevisits.js): counts only, for Server → At a glance.
  app.get('/api/server/site-visits', requireRole('admin'), (req, res) => {
    if (!siteVisits) return res.json({ available: false });
    res.json({ available: true, ...siteVisits.summary() });
  });
  if (siteVisits) { siteVisits.trim(); setInterval(() => siteVisits.trim(), 86400000).unref(); }
  const needDemos = (res) => { if (!bizzes || !bizzes.demos) { bad(res, 'Demo requests aren’t available on this site.'); return false; } return true; };
  // Who hears about a new request: the owner accounts, by email (when email is set up) and on
  // the phones where they turned on notifications.
  const demoAlerts = () => {
    const owners = q("SELECT id, name, email FROM users WHERE owner = 1 AND role = 'admin' AND active = 1").all();
    return { email_ready: !!mailer.configured, owners: owners.map((u) => ({ name: u.name, email: u.email, phones: push.countFor(u.id) })) };
  };
  app.post('/api/server/demos/test-alert', requireRole('admin'), async (req, res) => {
    if (!needDemos(res)) return;
    const a = demoAlerts(); const ids = q("SELECT id FROM users WHERE owner = 1 AND role = 'admin' AND active = 1").all().map((u) => u.id);
    if (!ids.length) return bad(res, 'No owner account to alert. Tick “Owner” on your account in People.');
    quietly(push.notifyUsers(ids, { title: '📅 Test: demo request alert', body: 'This is how a new demo request reaches you.', tag: 'demo-test', url: '/admin#server' }));
    let emailed = []; const failed = [];
    if (mailer.configured) {
      for (const o of a.owners) {
        try { await mailer.send({ to: o.email, subject: 'Test: demo request alert', text: 'This is how a new demo request from the website reaches you.\n\nThe requests themselves are on Server → Messages & demos.\n\nTuras Lúbtha' }); emailed.push(o.email); }
        catch (e) { failed.push(`${o.email}: ${e.message}`); }
      }
    }
    res.json({ ok: true, phones: a.owners.reduce((n, o) => n + o.phones, 0), emailed, failed, email_ready: a.email_ready });
  });
  app.get('/api/server/demos', requireRole('admin'), (req, res) => {
    if (!bizzes || !bizzes.demos) return res.json({ available: false, demos: [], new: 0 });
    res.json({ available: true, alerts: demoAlerts(), demos: bizzes.demos.list(), new: bizzes.demos.countNew(), autoreply: getSettings().demo_autoreply !== '0', email_ready: !!mailer.configured, reply_preview: app.locals.demoReplyText ? app.locals.demoReplyText({ name: 'Sam Lee', business: 'Your business', best_time: '' }) : null });
  });
  app.post('/api/server/demos/:id', requireRole('admin'), (req, res) => {
    if (!needDemos(res)) return;
    const status = req.body && req.body.status === 'new' ? 'new' : 'contacted';
    if (!bizzes.demos.setStatus(Number(req.params.id), status)) return bad(res, 'Request not found.', 404);
    res.json({ ok: true });
  });
  app.delete('/api/server/demos/:id', requireRole('admin'), (req, res) => {
    if (!needDemos(res)) return;
    if (!bizzes.demos.remove(Number(req.params.id))) return bad(res, 'Request not found.', 404);
    res.json({ ok: true });
  });

  // This shuttle's own Turas Lúbtha name (yourname.turaslubtha.com). Its old address keeps working.
  const homeInfo = () => {
    const slug = bizzes.getMeta('home_slug');
    const url = slug ? `https://${bizDomain}/${slug}` : '';
    const siteUrl = (getSettings().site_url || '').replace(/\/+$/, '');
    const oldHost = bizzes.getMeta('home_host');
    const { peopleIn } = require('../../businesses');
    return { slug, url, links_use_it: !!url && siteUrl === url, old_url: oldHost ? `https://${oldHost}` : '', people: peopleIn(db) };
  };
  app.post('/api/server/businesses/home', requireRole('admin'), (req, res) => {
    if (!bizzes) return bad(res, 'Hosting other businesses isn’t turned on for this site.');
    const { checkName } = require('../../businesses');
    const c = checkName(req.body && req.body.slug);
    if (c.error) return bad(res, c.error);
    if (bizzes.row(c.slug)) return bad(res, `${c.slug} is already a business on this PC. Choose another.`);
    const before = homeInfo();
    bizzes.setMeta('home_slug', c.slug);
    // New links were using the old name: move them to the new one.
    if (before.links_use_it) setSetting('site_url', `https://${bizDomain}/${c.slug}`);
    console.log(new Date().toLocaleString(), `[businesses] This shuttle is now also at ${bizDomain}/${c.slug} (set by ${req.user.email}).`);
    res.json({ home: homeInfo() });
  });
  app.post('/api/server/businesses/home/links', requireRole('admin'), (req, res) => {
    if (!bizzes) return bad(res, 'Hosting other businesses isn’t turned on for this site.');
    const h = homeInfo();
    if (req.body && req.body.use) {
      if (!h.url) return bad(res, 'Choose this shuttle’s Turas Lúbtha name first.');
      setSetting('site_url', h.url);
    } else if (h.old_url) setSetting('site_url', h.old_url);
    else q("DELETE FROM settings WHERE key = 'site_url'").run();
    console.log(new Date().toLocaleString(), `[businesses] New links and QR codes now use ${getSettings().site_url || 'the address they are opened from'} (set by ${req.user.email}).`);
    res.json({ home: homeInfo() });
  });

  // Features and limits for one business (the owner's plan for it). Takes effect right away.
  app.post('/api/server/businesses/:slug/plan', requireRole('admin'), (req, res) => {
    if (!bizzes) return bad(res, 'Hosting other businesses isn’t turned on for this site.');
    const slug = String(req.params.slug);
    if (!bizzes.row(slug)) return bad(res, 'Business not found.', 404);
    const p = bizzes.setPlan(slug, req.body || {});
    console.log(new Date().toLocaleString(), `[businesses] ${slug}: features and limits changed by ${req.user.email}.`);
    res.json({ business: bizOut(req, bizzes.details(slug)), plan: p });
  });
  // Open a business as the owner: a one-time pass in as its hidden "Turas Lúbtha support" manager.
  app.post('/api/server/businesses/:slug/visit', requireRole('admin'), (req, res) => {
    if (!bizzes) return bad(res, 'Hosting other businesses isn’t turned on for this site.');
    const slug = String(req.params.slug);
    const b = bizzes.row(slug);
    if (!b) return bad(res, 'Business not found.', 404);
    if (!bizzes.details(slug).setup_done) return bad(res, 'This business hasn’t finished setup yet. Send its owner the setup link first.');
    const token = bizzes.visit(slug);
    console.log(new Date().toLocaleString(), `[businesses] ${req.user.email} opened ${slug} as Turas Lúbtha support.`);
    res.json({ url: `${bizUrl(req, slug)}/auth/handoff?t=${encodeURIComponent(token)}` });
  });
  app.get('/api/server/plan-options', requireRole('admin'), (req, res) => {
    const { FEATURES, LIMITS, PLAN_PRESETS, ADDONS, MAX_KIOSKS, CATEGORIES, DEPENDS } = require('../../businesses');
    const pr = bizzes ? bizzes.pricing() : null;
    res.json({ features: FEATURES.filter(([key]) => !ADDONS.includes(key)).map(([key, label, note, category]) => ({ key, label, note, category, part_of: DEPENDS[key] || null })), categories: CATEGORIES.map(([key, label]) => ({ key, label })), limits: LIMITS.map(([key, label]) => ({ key, label })), max_kiosks: MAX_KIOSKS,
      presets: PLAN_PRESETS.map((p) => ({ key: p.key, name: p.name, blurb: p.blurb, price: pr ? pr.prices[p.key] : p.price, features: p.features, limits: p.limits, kiosks: p.kiosks || 0, parts: p.parts || 'off' })),
      pricing: pr });
  });
  // Plan prices shown on the website (owner only).
  app.put('/api/server/pricing', requireRole('admin'), (req, res) => {
    if (!req.user.owner) return bad(res, 'Only the owner can change prices.', 403);
    if (!bizzes) return bad(res, 'Hosting other businesses isn’t turned on for this site.');
    res.json({ pricing: bizzes.setPricing(req.body || {}) });
  });

  return { homeInfo };
}

module.exports = { mountSiteWatch };
