// Server → Prospects: the owner's small CRM (src/prospects.js holds the data).
// Part of the shuttle server: mounted from src/app.js with the helpers it uses.
function mountProspects(app, kit) {
  const { bad, bizzes, gone, hosted, jobsHere, localDate, mailer, ownerBase, q, requireRole, tz } = kit;
  if (!bizzes || !bizzes.prospects || hosted) return {};
  const P = bizzes.prospects;
  const DAY_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
  const okDay = (v) => v === '' || v == null || (typeof v === 'string' && DAY_RE.test(v) && new Date(`${v}T12:00:00Z`).toISOString().slice(0, 10) === v);
  const clean = (v, max) => (v == null ? undefined : String(v).replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, ' ').trim().slice(0, max));
  const today = () => localDate(new Date().toISOString());
  // What a form may set, tidied; a string error when something's wrong.
  function fieldsOf(b, creating) {
    const out = {
      business: clean(b.business, 120), contact: clean(b.contact, 100), role: clean(b.role, 80), phone: clean(b.phone, 40), email: clean(b.email, 200),
      city: clean(b.city, 80), vans: clean(b.vans, 20), source: clean(b.source, 60), about: b.about == null ? undefined : String(b.about).replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, ' ').slice(0, 5000),
    };
    if (b.kind !== undefined) out.kind = P.KINDS.includes(b.kind) ? b.kind : 'other';
    if (b.stage !== undefined) { if (!P.STAGES.includes(b.stage)) return 'Pick a stage from the list.'; out.stage = b.stage; }
    if (b.follow_up !== undefined) { if (!okDay(b.follow_up)) return 'Pick the follow-up date from the calendar.'; out.follow_up = b.follow_up || ''; }
    if (b.slug !== undefined) { const s = clean(b.slug, 40) || ''; if (s && !bizzes.row(s)) return 'That shuttle isn’t on this server.'; out.slug = s; }
    if (out.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.email)) return 'That email doesn’t look right.';
    if ((creating || out.business !== undefined) && !out.business) return 'Give the business a name.';
    for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
    return out;
  }
  const who = (req) => (req.user && (req.user.name || req.user.email)) || '';
  const shuttles = () => bizzes.list().map((b) => ({ slug: b.slug, name: (bizzes.details(b.slug) || { name: b.slug }).name }));

  app.get('/api/server/prospects', requireRole('admin'), (req, res) => {
    const day = today();
    res.json({ prospects: P.list(), today: day, due: P.countDue(day), stages: P.STAGES, stage_names: P.STAGE_NAME, kinds: P.KINDS, touches: P.TOUCHES, shuttles: shuttles(), email_ready: !!mailer.configured });
  });
  app.post('/api/server/prospects', requireRole('admin'), (req, res) => {
    const f = fieldsOf(req.body || {}, true); if (typeof f === 'string') return bad(res, f);
    if (P.list().length >= 2000) return bad(res, 'That’s the most prospects this list holds. Delete some old ones first.');
    const p = P.add({ ...f, source: f.source || 'Added by hand' }, who(req));
    res.json({ prospect: p, log: P.log(p.id) });
  });
  app.get('/api/server/prospects/:id', requireRole('admin'), (req, res) => {
    const p = P.get(Number(req.params.id)); if (!p) return bad(res, 'Not found.', 404);
    res.json({ prospect: p, log: P.log(p.id), demo: p.demo_id && bizzes.demos ? bizzes.demos.get(p.demo_id) : null });
  });
  app.put('/api/server/prospects/:id', requireRole('admin'), (req, res) => {
    const f = fieldsOf(req.body || {}, false); if (typeof f === 'string') return bad(res, f);
    const p = P.update(Number(req.params.id), f, who(req)); if (!p) return bad(res, 'Not found.', 404);
    res.json({ prospect: p, log: P.log(p.id) });
  });
  app.delete('/api/server/prospects/:id', requireRole('admin'), (req, res) => {
    if (!P.remove(Number(req.params.id))) return bad(res, 'Not found.', 404);
    res.json({ ok: true });
  });
  // Log a call, email, text, visit, meeting or note (and, in the same tap, the next follow-up date).
  app.post('/api/server/prospects/:id/log', requireRole('admin'), (req, res) => {
    const b = req.body || {}; const id = Number(req.params.id);
    const text = String(b.text || '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]+/g, ' ').trim().slice(0, 3000);
    if (!P.TOUCHES.includes(b.kind)) return bad(res, 'Pick what happened: a call, email, text, visit, meeting or note.');
    if (!text && b.kind === 'note') return bad(res, 'Type the note first.');
    if (b.follow_up !== undefined && !okDay(b.follow_up)) return bad(res, 'Pick the follow-up date from the calendar.');
    if (!P.touch(id, b.kind, text, who(req))) return bad(res, 'Not found.', 404);
    const p = P.get(id);
    const ch = {};
    if (b.follow_up !== undefined) ch.follow_up = b.follow_up || '';
    if (p.stage === 'new' && b.kind !== 'note') ch.stage = 'contacted'; // a first call or email moves a new one along
    const after = Object.keys(ch).length ? P.update(id, ch, who(req)) : p;
    res.json({ prospect: after, log: P.log(id) });
  });
  app.delete('/api/server/prospects/:id/log/:logId', requireRole('admin'), (req, res) => {
    if (!P.removeLog(Number(req.params.id), Number(req.params.logId))) return bad(res, 'Not found.', 404);
    res.json({ log: P.log(Number(req.params.id)) });
  });
  // Everything as a spreadsheet file.
  app.get('/api/server/prospects.csv', requireRole('admin'), (req, res) => {
    const cell = (v) => { const s = String(v == null ? '' : v); const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe; };
    const cols = ['business', 'contact', 'role', 'phone', 'email', 'kind', 'city', 'vans', 'stage', 'source', 'slug', 'follow_up', 'last_touch', 'created_at', 'about'];
    const rows = P.list().map((p) => cols.map((c) => cell(c === 'stage' ? P.STAGE_NAME[p.stage] : p[c])).join(','));
    res.set('Content-Disposition', `attachment; filename="prospects-${today()}.csv"`).type('text/csv').send(`${cols.join(',')}\n${rows.join('\n')}\n`);
  });

  // ---------- the follow-up reminder: one email in the morning listing who's due ----------
  const owners = () => q("SELECT email FROM users WHERE owner = 1 AND role = 'admin' AND active = 1 AND email LIKE '%@%'").all().map((u) => u.email);
  function prospectTick(at = new Date()) {
    if (!mailer.configured) return [];
    const h = Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz(), hour: '2-digit', hourCycle: 'h23' }).format(at)); if (h < 8) return [];
    const due = P.due(localDate(at.toISOString())); if (!due.length) return [];
    for (const p of due) P.markReminded(p.id);
    const base = ownerBase();
    const subject = due.length === 1 ? `Follow up today: ${due[0].business}` : `Follow up today: ${due.length} prospects`;
    const text = ['Prospects to get back to:', '',
      ...due.flatMap((p) => {
        const last = P.log(p.id).find((l) => l.kind !== 'stage');
        return [`• ${p.business}${p.contact ? ` · ${p.contact}` : ''}${p.phone ? ` · ${p.phone}` : ''} (${P.STAGE_NAME[p.stage]})`,
          ...(last && last.text ? [`  Last: ${String(last.text).replace(/\s+/g, ' ').slice(0, 200)}`] : []), ''];
      }),
      ...(base ? [`Your prospects: ${base}/admin#server/prospects`, ''] : []), 'Turas Lúbtha'].join('\n');
    for (const addr of owners()) {
      mailer.send({ to: addr, subject, text }).then(() => bizzes.logEmail({ slug: '', kind: 'prospect_follow_up', to: addr, subject }))
        .catch((e) => console.error(new Date().toLocaleString(), `[email] Prospect follow-up failed: ${e.message}`));
    }
    return due.map((p) => p.id);
  }
  app.locals.prospectTick = prospectTick;
  if (jobsHere) setInterval(() => { if (gone()) return; try { prospectTick(); } catch (e) { console.error('Prospect follow-up failed:', e.message); } }, 15 * 60000).unref();
  return { prospectTick };
}

module.exports = { mountProspects };
