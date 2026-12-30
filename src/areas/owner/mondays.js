// the owner's Monday email of every business
// Part of the shuttle server: mounted from src/app.js with the helpers it uses.
function mountMondays(app, kit) {
  const {
    bad, bizDomain, bizzes, getSettings, gone, hosted, jobsHere, localDate, mailer, opts, publicBase, q,
    requireRole, setSetting, tz
  } = kit; // publicBase: a function, since it can change while the server runs

  // ---------- the owner's Monday email: every business, busy, quiet or out of room (src/nudges.js) ----------
  if (bizzes && !hosted) {
    const { weeklyOwner } = require('../../nudges');
    const owners = () => q("SELECT email FROM users WHERE owner = 1 AND role = 'admin' AND active = 1 AND email LIKE '%@%'").all().map((u) => u.email);
    const ownerBase = () => String(getSettings().link_base || opts.publicUrl || getSettings().site_url || process.env.PUBLIC_URL || publicBase() || '').trim().replace(/\/+$/, '');
    const weekly = () => weeklyOwner(bizzes.list().map((b) => bizzes.details(b.slug)).filter(Boolean),
      { link: (slug) => `https://${bizDomain}/${slug}`, serverUrl: ownerBase() ? `${ownerBase()}/admin#server/businesses` : '' });
    function weeklyTick(at = new Date()) {
      const st = getSettings(); if (st.owner_weekly === '0' || !mailer.configured || !bizzes.list().length) return null;
      const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz(), weekday: 'short', hour: '2-digit', hourCycle: 'h23' }).formatToParts(at).map((x) => [x.type, x.value]));
      if (parts.weekday !== 'Mon' || Number(parts.hour) < 7) return null;
      const today = localDate(at.toISOString()); if (st.owner_weekly_last === today) return null;
      setSetting('owner_weekly_last', today);
      const m = weekly(); const to = owners();
      for (const addr of to) mailer.send({ to: addr, subject: m.subject, text: m.text }).then(() => bizzes.logEmail({ slug: '', kind: 'weekly', to: addr, subject: m.subject })).catch((e) => console.error(new Date().toLocaleString(), `[weekly] Emailing ${addr} failed: ${e.message}`));
      return { ...m, to };
    }
    app.locals.ownerWeeklyTick = weeklyTick;
    // ---------- the owner's notes on each business, and a reminder on the follow-up date ----------
    const DAY_RE2 = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
    const okDay = (v) => v === '' || v == null || (typeof v === 'string' && DAY_RE2.test(v) && new Date(`${v}T12:00:00Z`).toISOString().slice(0, 10) === v);
    app.get('/api/server/businesses/:slug/notes', requireRole('admin'), (req, res) => {
      if (!bizzes.row(String(req.params.slug))) return bad(res, 'Business not found.', 404);
      res.json({ notes: bizzes.notes.get(String(req.params.slug)) || { notes: '', last_spoke: null, follow_up: null } });
    });
    app.put('/api/server/businesses/:slug/notes', requireRole('admin'), (req, res) => {
      const slug = String(req.params.slug); if (!bizzes.row(slug)) return bad(res, 'Business not found.', 404);
      const b = req.body || {};
      if (b.notes != null && typeof b.notes !== 'string') return bad(res, 'Notes are text.');
      if (!okDay(b.last_spoke) || !okDay(b.follow_up)) return bad(res, 'Pick the dates from the calendar.');
      const text = String(b.notes || '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, ' ').slice(0, 5000);
      bizzes.notes.set(slug, { notes: text, last_spoke: b.last_spoke || null, follow_up: b.follow_up || null });
      res.json({ notes: bizzes.notes.get(slug) });
    });
    function followTick(at = new Date()) {
      if (!mailer.configured) return [];
      const h = Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz(), hour: '2-digit', hourCycle: 'h23' }).format(at)); if (h < 8) return [];
      const due = bizzes.notes.due(localDate(at.toISOString())).filter((n) => bizzes.row(n.slug));
      if (!due.length) return [];
      for (const n of due) bizzes.notes.markReminded(n.slug);
      const name = (slug) => (bizzes.details(slug) || { name: slug }).name;
      const subject = due.length === 1 ? `Follow up today: ${name(due[0].slug)}` : `Follow up today: ${due.length} businesses`;
      const text = ['You asked to be reminded to follow up with:', '',
        ...due.flatMap((n) => [`• ${name(n.slug)} (/${n.slug})${n.last_spoke ? ` · last spoke ${n.last_spoke}` : ''}`, ...(n.notes ? [`  ${String(n.notes).split('\n').filter(Boolean).slice(-2).join(' / ').slice(0, 300)}`] : []), '']),
        ...(ownerBase() ? [`Your notes: ${ownerBase()}/admin#server/businesses`, ''] : []), 'Turas Lúbtha'].join('\n');
      for (const addr of owners()) mailer.send({ to: addr, subject, text }).then(() => bizzes.logEmail({ slug: '', kind: 'follow_up', to: addr, subject })).catch((e) => console.error(new Date().toLocaleString(), `[email] Follow-up reminder failed: ${e.message}`));
      return due.map((n) => n.slug);
    }
    app.locals.followTick = followTick;
    // ---------- the monthly money summary: on the 1st, last month's money (Server → Payments) ----------
    const usd = (n) => `$${Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: Number(n) % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;
    const monthName = (m) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    function moneyText(sum) {
      const list = (rows, what) => rows.map((r) => `  • ${r.name} (/${r.slug})${r.amount ? ` · ${usd(r.amount)}${what}` : ''}`);
      const base = ownerBase();
      return {
        subject: `${monthName(sum.month)}: ${usd(sum.earned)} in, ${sum.new.length} new, ${sum.ended.length} cancelled`,
        text: [`Your money for ${monthName(sum.month)}`, '',
          `Earned: ${usd(sum.earned)} (${sum.payments === 1 ? '1 payment' : `${sum.payments} payments`})`,
          `New paying businesses: ${sum.new.length}`, ...list(sum.new, ' first payment'),
          `Cancelled: ${sum.ended.length}`, ...list(sum.ended, '/month'),
          `Free months given (invites): ${sum.free_months.length}${sum.free_given ? ` · ${usd(sum.free_given)}` : ''}`, ...list(sum.free_months, ''), '',
          `Right now: ${usd(sum.monthly_now)} a month from ${sum.paying_now === 1 ? '1 business' : `${sum.paying_now} businesses`}${sum.cancelling_now ? ` (${sum.cancelling_now} cancelling at the end of their month)` : ''}.`, '',
          ...(base ? [`More on Server → Payments: ${base}/admin#server/payments`, ''] : []),
          'Turn this email off on Server → Payments.', 'Turas Lúbtha'].join('\n'),
      };
    }
    const lastMonth = (at) => { const d = new Date(at); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 15)).toISOString().slice(0, 7); };
    function moneyTick(at = new Date()) {
      const st = getSettings(); if (st.money_email === '0' || !mailer.configured || !bizzes.billing || !bizzes.billing.config().configured) return null;
      const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz(), day: 'numeric', hour: '2-digit', hourCycle: 'h23' }).formatToParts(at).map((x) => [x.type, x.value]));
      if (Number(parts.day) > 3 || Number(parts.hour) < 8) return null; // the 1st (or soon after, if the PC was off)
      const month = lastMonth(at); if (st.money_last === month) return null;
      setSetting('money_last', month);
      const m = moneyText(bizzes.billing.moneyMonth(month)); const to = owners();
      for (const addr of to) mailer.send({ to: addr, subject: m.subject, text: m.text }).then(() => bizzes.logEmail({ slug: '', kind: 'money', to: addr, subject: m.subject })).catch((e) => console.error(new Date().toLocaleString(), `[email] Money summary failed: ${e.message}`));
      return { ...m, to, month };
    }
    app.locals.moneyTick = moneyTick;
    app.get('/api/server/money', requireRole('admin'), (req, res) => {
      if (!bizzes.billing) return res.json({ available: false });
      const months = bizzes.billing.moneyMonths(); const month = req.query.month == null ? months[0] : String(req.query.month);
      const sum = bizzes.billing.moneyMonth(month); if (!sum) return bad(res, 'Pick a month like 2026-12.');
      const st = getSettings();
      res.json({ available: true, months, years: [...new Set(months.map((m) => m.slice(0, 4)))], summary: sum, behind: bizzes.billing.behind(), email: { on: st.money_email !== '0', email_ready: !!mailer.configured, last_sent: st.money_last || null, preview: moneyText(sum) } });
    });
    app.get('/api/server/money.csv', requireRole('admin'), (req, res) => {
      if (!bizzes.billing) return bad(res, 'Payments aren’t set up on this server.', 404);
      const year = /^\d{4}$/.test(String(req.query.year)) ? Number(req.query.year) : NaN; const rows = bizzes.billing.moneyYear(year);
      if (!rows) return bad(res, 'Pick a year like 2026.');
      const cell = (v) => `"${String(v ?? '').replace(/"/g, '""').replace(/^([=+\-@\t\r])/, "'$1")}"`;
      const WHAT = { paid: 'Payment', ended: 'Cancelled (monthly amount lost)', free_month: 'Free month given (invite credit)' };
      const day = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: tz() });
      const total = (k) => rows.filter((r) => r.kind === k).reduce((n, r) => n + r.amount, 0).toFixed(2);
      const out = [['Date', 'Business', 'Web address', 'What', 'Amount (USD)', 'First payment', 'Stripe invoice'],
        ...rows.map((r) => [day(r.at), r.name, `/${r.slug}`, WHAT[r.kind] || r.kind, r.amount.toFixed(2), r.first ? 'Yes' : '', r.stripe]),
        [], ['', '', '', 'Total payments', total('paid')], ['', '', '', 'Total free months given', total('free_month')]];
      res.type('text/csv').set('Content-Disposition', `attachment; filename="turas-lubtha-money-${year}.csv"`).send('\ufeff' + out.map((r) => r.map(cell).join(',')).join('\r\n'));
    });
    app.put('/api/server/money-email', requireRole('admin'), (req, res) => {
      const on = (req.body || {}).on; if (typeof on !== 'boolean') return bad(res, 'Say on: true or on: false.');
      setSetting('money_email', on ? '1' : '0'); res.json({ on });
    });
    app.get('/api/server/weekly-email', requireRole('admin'), (req, res) => {
      const st = getSettings(); res.json({ on: st.owner_weekly !== '0', email_ready: !!mailer.configured, last_sent: st.owner_weekly_last || null, to: owners(), preview: weekly() });
    });
    app.put('/api/server/weekly-email', requireRole('admin'), (req, res) => { setSetting('owner_weekly', (req.body || {}).on === false ? '0' : '1'); res.json({ on: getSettings().owner_weekly !== '0' }); });
    app.post('/api/server/weekly-email/send', requireRole('admin'), async (req, res) => {
      if (!mailer.configured) return bad(res, 'Email isn’t set up yet (Settings → Phone & email).');
      const m = weekly();
      try { await mailer.send({ to: req.user.email, subject: `[Test] ${m.subject}`, text: m.text }, { timeoutMs: 15000 }); } catch (e) { return bad(res, `Sending failed: ${e.message}`, 502); }
      res.json({ ok: true, to: req.user.email });
    });
    // What went out on its own, newest first (a business's, or all), and a business's switch to stop its managers' emails.
    // Invite a business: who came in through whom, and the free months (given, or still owed).
    // "Why are you leaving?": what businesses said when they cancelled or dropped to Free.
    app.get('/api/server/leaving', requireRole('admin'), (req, res) => {
      if (!bizzes.billing) return res.json({ items: [] });
      res.json({ items: bizzes.billing.allLeaving() });
    });
    app.get('/api/server/invites', requireRole('admin'), (req, res) => {
      if (!bizzes.billing) return res.json({ items: [], payments_on: false });
      res.json({ items: bizzes.billing.allInvites(), payments_on: !!bizzes.billing.config().configured });
    });
    app.get('/api/server/email-log', requireRole('admin'), (req, res) => {
      const slug = req.query.slug == null || req.query.slug === 'all' ? null : String(req.query.slug);
      const names = Object.fromEntries(bizzes.list().map((b) => [b.slug, (bizzes.details(b.slug) || b).name]));
      res.json({ items: bizzes.emailLog({ slug, limit: req.query.limit }).map((e) => ({ ...e, business: e.slug ? names[e.slug] || e.slug : 'You (Monday email)' })) });
    });
    app.put('/api/server/businesses/:slug/emails', requireRole('admin'), (req, res) => {
      if (!bizzes.row(req.params.slug)) return bad(res, 'There is no business with that name.', 404);
      const on = (req.body || {}).on; if (typeof on !== 'boolean') return bad(res, 'Say on: true or on: false.');
      bizzes.setEmailsOff(req.params.slug, !on);
      res.json({ on: !bizzes.emailsOff(req.params.slug) });
    });
    if (jobsHere) setInterval(() => { if (gone()) return; try { weeklyTick(); } catch (e) { console.error('Weekly email failed:', e.message); } try { moneyTick(); } catch (e) { console.error('Money summary failed:', e.message); } try { followTick(); } catch (e) { console.error('Follow-up reminder failed:', e.message); } }, 600000).unref();
  }
}

module.exports = { mountMondays };
