// owner tools: demo requests, own-server licenses, takeover, messages from businesses
// Part of the shuttle server: mounted from src/app.js with the helpers it uses.
const { KINDS } = require('./messages');

const crypto = require('node:crypto');

const fs = require('node:fs');
const path = require('node:path');
const takeover = require('../../takeover');

function mountOwner(app, kit) {
  const {
    bad, bizDomain, bizzes, dataDir, getSettings, gone, hosted, jobsHere, mailer, opts, publicBase, push,
    q, quietly, requireRole, setSetting, siteBase, str, tz
  } = kit; // publicBase: a function, since it can change while the server runs

  // ---------- "Book a demo" requests from the website (Server → Demo requests) ----------
  if (bizzes && bizzes.demos && !hosted) {
    const KIND = { dealership: 'car dealership', hotel: 'hotel', parking: 'airport parking', other: 'business' };
    bizzes.demos.onNew((d) => {
      const supers = q("SELECT * FROM users WHERE owner = 1 AND role = 'admin' AND active = 1").all();
      quietly(push.notifyUsers(supers.map((u) => u.id), { title: '📅 New demo request', body: `${d.name} at ${d.business}${d.vans ? ` (${d.vans} vans)` : ''}`, tag: `demo-${d.id}`, url: '/admin#server' }));
      if (mailer.configured) {
        for (const u of supers) {
          mailer.send({ to: u.email, subject: `Demo request: ${d.business}`,
            text: `${d.name} at ${d.business} (${KIND[d.kind] || 'business'}${d.vans ? `, ${d.vans} vans` : ''}) asked for a demo.\n\nEmail: ${d.email}\n${d.phone ? `Phone: ${d.phone}\n` : ''}${d.best_time ? `Best time: ${d.best_time}\n` : ''}${d.message ? `\n${d.message}\n` : ''}\nSee all requests on the Server page.` })
            .catch((e) => console.error(new Date().toLocaleString(), `[email] Demo request email failed: ${e.message}`));
        }
      }
      // A friendly reply to the person who asked, in the website's language (once a day per email address).
      try { demoReply(d); } catch (e) { console.error('Demo reply failed:', e.message); }
    });
    const site = `https://${bizDomain}/`;
    // Words typed on the website go back out in our email: anything that looks like a link or an address is left out,
    // so nobody can use the form to send their own message through us.
    const plainWords = (v, max) => { const t = String(v || '').trim(); return !t || t.length > max || /https?:|www\.|@|[a-z0-9-]\.(com|net|org|io|ru|cn|xyz|info|biz|co|us|me|top|link|click|site|online)\b|[<>{}\[\]]/i.test(t) ? '' : t; };
    function demoReplyText(d) {
      const es = d.lang === 'es'; d = { ...d, name: plainWords(d.name, 60), business: plainWords(d.business, 80) || (es ? 'su negocio' : 'your business'), best_time: plainWords(d.best_time, 60) };
      const first = String(d.name || '').trim().split(/\s+/)[0] || (es ? 'hola' : 'there');
      return es ? {
        subject: 'Gracias por su interés en Turas Lúbtha',
        text: [`Hola, ${first}:`, '', `Gracias por pedir una demo para ${d.business}. Le escribiremos en un día hábil para encontrar un horario${d.best_time ? ` (nos dijo que le conviene: ${d.best_time})` : ''}.`, '',
          'Mientras tanto, puede verlo funcionando ahora mismo con un negocio de ejemplo:', `${site}es/live.html`, '', 'Nuestras guías cortas:', `${site}es/help.html`, '',
          'Si quiere probarlo usted mismo, es gratis con una camioneta:', `${site}es/#pricing`, '', 'Puede responder a este correo cuando quiera.', '', 'Turas Lúbtha'].join('\n'),
      } : {
        subject: 'Thanks for asking about Turas Lúbtha',
        text: [`Hi ${first},`, '', `Thanks for asking for a demo for ${d.business}. We'll be in touch within one business day to find a time${d.best_time ? ` (you said ${d.best_time} works best)` : ''}.`, '',
          'While you wait, you can see it running right now with a made-up business:', `${site}live.html`, '', 'Our short how-to guides:', `${site}help.html`, '',
          'If you’d like to try it yourself, it’s free with one van:', `${site}#pricing`, '', 'Reply to this email any time.', '', 'Turas Lúbtha'].join('\n'),
      };
    }
    app.locals.demoReplyText = demoReplyText;
    function demoReply(d) {
      if (getSettings().demo_autoreply === '0' || !mailer.configured) return false;
      if (bizzes.demos.repliedSince(d.email, new Date(Date.now() - 86400000).toISOString())) return false;
      bizzes.demos.markReplied(d.id); const m = demoReplyText(d);
      mailer.send({ to: d.email, subject: m.subject, text: m.text })
        .then(() => { try { bizzes.logEmail({ slug: '', kind: 'demo_reply', to: d.email, subject: m.subject }); } catch { /* fine */ } })
        .catch((e) => console.error(new Date().toLocaleString(), `[email] Demo reply failed: ${e.message}`));
      return true;
    }
    // Still not marked contacted a day later: one reminder to the owner.
    function demoWaitTick(at = Date.now()) {
      if (!mailer.configured) return [];
      const list = bizzes.demos.waiting(new Date(at - 86400000).toISOString(), new Date(at - 7 * 86400000).toISOString());
      if (!list.length) return [];
      bizzes.demos.markReminded(list.map((d) => d.id));
      const base = String(getSettings().link_base || opts.publicUrl || getSettings().site_url || publicBase() || '').trim().replace(/\/+$/, '');
      const subject = list.length === 1 ? `Still waiting: ${list[0].business} asked for a demo` : `${list.length} demo requests are still waiting`;
      const text = [list.length === 1 ? 'This demo request hasn’t been marked contacted yet:' : 'These demo requests haven’t been marked contacted yet:', '',
        ...list.flatMap((d) => [`• ${d.name} at ${d.business}${d.vans ? ` (${d.vans} vans)` : ''}`, `  ${d.email}${d.phone ? ` · ${d.phone}` : ''}${d.best_time ? ` · best time: ${d.best_time}` : ''}`, `  Asked ${new Date(d.created_at).toLocaleString('en-US', { timeZone: tz(), weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`, '']),
        ...(base ? [`Mark them contacted on Server → Messages & demos: ${base}/admin#server`, ''] : []), 'You get this once per request.', 'Turas Lúbtha'].join('\n');
      const to = q("SELECT email FROM users WHERE owner = 1 AND role = 'admin' AND active = 1 AND email LIKE '%@%'").all().map((u) => u.email);
      for (const addr of to) mailer.send({ to: addr, subject, text }).then(() => { try { bizzes.logEmail({ slug: '', kind: 'demo_wait', to: addr, subject }); } catch { /* fine */ } }).catch((e) => console.error(new Date().toLocaleString(), `[email] Demo reminder failed: ${e.message}`));
      return list.map((d) => d.id);
    }
    app.locals.demoWaitTick = demoWaitTick;
    // One click: email the person a sign-up link with their business, email and vans filled in (and mark them contacted).
    function demoStartLink(d) {
      const p = new URLSearchParams({ start: '1', biz: d.business, email: d.email, ...(d.vans ? { vans: d.vans } : {}) });
      return `https://${bizDomain}/${d.lang === 'es' ? 'es/' : ''}?${p}#pricing`;
    }
    function demoStartText(d, link) {
      const es = d.lang === 'es'; const first = String(d.name || '').trim().split(/\s+/)[0] || (es ? 'hola' : 'there');
      return es ? { subject: `Su shuttle de ${d.business}, listo para empezar`,
        text: [`Hola, ${first}:`, '', `Le dejamos todo listo para ${d.business}. Este enlace abre el registro con su negocio y su correo ya escritos:`, link, '',
          'Elija lo que necesita (puede cambiarlo cuando quiera) y en unos minutos tendrá su shuttle funcionando. Con una camioneta es gratis.', '', 'Si tiene preguntas, responda a este correo.', '', 'Turas Lúbtha'].join('\n') }
        : { subject: `Your shuttle for ${d.business}, ready to start`,
          text: [`Hi ${first},`, '', `We've set things up for ${d.business}. This link opens sign-up with your business and email already filled in:`, link, '',
            'Pick what you need (you can change it any time) and your shuttle will be running in a few minutes. One van is free.', '', 'Questions? Just reply to this email.', '', 'Turas Lúbtha'].join('\n') };
    }
    app.post('/api/server/demos/:id/start', requireRole('admin'), async (req, res) => {
      const d = bizzes.demos.get(Number(req.params.id)); if (!d) return bad(res, 'Request not found.', 404);
      const link = demoStartLink(d);
      if (!mailer.configured) return bad(res, 'Email isn’t set up yet (Settings → Phone & email).');
      const m = demoStartText(d, link);
      try { await mailer.send({ to: d.email, subject: m.subject, text: m.text }, { timeoutMs: 15000 }); } catch (e) { return bad(res, `Sending failed: ${e.message}`, 502); }
      try { bizzes.logEmail({ slug: '', kind: 'demo_start', to: d.email, subject: m.subject }); } catch { /* fine */ }
      bizzes.demos.markStarted(d.id); bizzes.demos.setStatus(d.id, 'contacted');
      res.json({ ok: true, to: d.email, link });
    });
    app.put('/api/server/demos/autoreply', requireRole('admin'), (req, res) => {
      const on = (req.body || {}).on; if (typeof on !== 'boolean') return bad(res, 'Say on: true or on: false.');
      setSetting('demo_autoreply', on ? '1' : '0'); res.json({ on });
    });
    if (jobsHere) setInterval(() => { if (gone()) return; try { demoWaitTick(); } catch (e) { console.error('Demo reminder failed:', e.message); } }, 600000).unref();
  }
  // ---------- Licenses: businesses on their own server (Server → Own-server licenses) ----------
  const rel = opts.releases || null;
  const relAvailable = () => !!(rel && bizzes && bizzes.licenses && rel.isGit());
  const installCommand = (req, key) => `curl -fsSL ${siteBase(req)}/api/releases/install.sh | sudo bash -s -- --license ${key} --from ${siteBase(req)}`;
  const relOut = (r) => (r ? { commit: r.commit, version: r.version, date: r.date, size: r.size, built_at: r.built_at } : null);
  app.get('/api/server/licenses', requireRole('admin'), (req, res) => {
    if (!relAvailable()) return res.json({ available: false, licenses: [] });
    res.json({ available: true, latest: relOut(rel.latest()), public_key: rel.publicKey(), licenses: bizzes.licenses.list(), site: siteBase(req) });
  });
  app.post('/api/server/licenses', requireRole('admin'), (req, res) => {
    if (!relAvailable()) return bad(res, 'Licenses need this site to be the one installed with git (the owner’s).');
    const name = str(req.body.name, 120); if (!name) return bad(res, 'Type the business’s name.');
    const made = bizzes.licenses.create(name, str(req.body.note, 300));
    res.status(201).json({ ...made, install: installCommand(req, made.key) });
  });
  app.post('/api/server/licenses/:id', requireRole('admin'), (req, res) => {
    if (!relAvailable()) return bad(res, 'Licenses aren’t available here.');
    if (!bizzes.licenses.setActive(Number(req.params.id), !!req.body.active)) return bad(res, 'Not found.', 404);
    res.json({ license: bizzes.licenses.get(Number(req.params.id)) });
  });
  app.delete('/api/server/licenses/:id', requireRole('admin'), (req, res) => {
    if (!relAvailable()) return bad(res, 'Licenses aren’t available here.');
    if (!bizzes.licenses.remove(Number(req.params.id))) return bad(res, 'Not found.', 404);
    res.json({ ok: true });
  });
  // ---------- Takeover: a free backup server that runs the shuttle when this PC can't ----------
  // See src/takeover.js. Set up here: a Cloudflare key makes the backup's tunnel and addresses,
  // then a one-line command (with a license and a one-time code) installs the backup server.
  const tkDir = opts.takeoverDir || dataDir;
  const tkFetch = opts.takeoverFetch || fetch;
  const tkRaw = () => (tkDir && (() => { try { return JSON.parse(fs.readFileSync(path.join(tkDir, takeover.CONFIG), 'utf8')); } catch { return null; } })()) || null;
  const tkSave = (raw) => takeover.saveConfig(tkDir, raw);
  async function tkStatus() {
    const raw = tkRaw(); const c = tkDir ? takeover.loadConfig(tkDir) : null;
    const out = { available: !!tkDir && relAvailable(), set_up: !!(c && takeover.ready({ ...c, on: true })), on: !!(c && c.on), auto_handback: c ? c.auto_handback : true,
      home: c && c.home.name, cloud: c && c.cloud.name, domain: bizDomain, warnings: (raw && raw.warnings) || [], backup: null,
      join: raw && raw.join ? { expires: raw.join.expires, used: raw.join.used || null } : null };
    if (out.set_up && c.cloud.url) {
      try {
        const r = await tkFetch(`${c.cloud.url}/_takeover/status`, { signal: AbortSignal.timeout(5000) });
        out.backup = r.ok ? await r.json() : { error: `It answered ${r.status}${r.status === 530 || r.status === 502 ? ' (not installed or not running yet)' : ''}.` };
      } catch (e) { out.backup = { error: `Couldn't reach it (${e.message}).` }; }
    }
    return out;
  }
  const needTk = (res) => { if (!tkDir || !relAvailable()) { bad(res, 'The backup server is set up from the owner’s shuttle PC (the one installed with git).'); return false; } return true; };
  app.get('/api/server/takeover', requireRole('admin'), async (req, res) => { if (!needTk(res)) return; res.json(await tkStatus()); });
  app.post('/api/server/takeover/setup', requireRole('admin'), async (req, res) => {
    if (!needTk(res)) return;
    const token = str(req.body.token, 200).trim();
    if (!/^[A-Za-z0-9_-]{30,200}$/.test(token)) return bad(res, 'Paste the Cloudflare API token (a long code of letters and numbers).');
    let made;
    try { made = await takeover.setupCloudflare({ token, domain: bizDomain, fetchImpl: tkFetch }); }
    catch (e) { return bad(res, e.message, 502); }
    const old = tkRaw() || {};
    tkSave({ ...old, on: true, me: 'home', key: old.key || crypto.randomBytes(24).toString('hex'), cf_token: token,
      zone: made.zone, zone_id: made.zone_id, public_name: made.public_name, home: made.home, cloud: made.cloud,
      cloud_tunnel_token: made.cloud_tunnel_token, warnings: made.warnings, auto_handback: old.auto_handback !== false,
      down_after_min: old.down_after_min || 3, back_after_min: old.back_after_min || 10 });
    res.json(await tkStatus());
  });
  // The command for the backup server: a license (for its updates) and a code good for an hour.
  app.post('/api/server/takeover/install', requireRole('admin'), (req, res) => {
    if (!needTk(res)) return;
    const raw = tkRaw();
    if (!raw || !raw.cloud_tunnel_token) return bad(res, 'Connect Cloudflare first (step 1).');
    if (raw.license_id) bizzes.licenses.remove(raw.license_id); // one license for the backup, the newest
    const lic = bizzes.licenses.create('Backup server (takeover)', 'Made by the takeover setup on the Server page.');
    const code = crypto.randomBytes(9).toString('base64url');
    tkSave({ ...raw, license_id: lic.license.id, join: { hash: crypto.createHash('sha256').update(code).digest('hex'), expires: new Date(Date.now() + 3600000).toISOString() } });
    res.json({ command: `curl -fsSL ${siteBase(req)}/api/releases/install.sh | sudo bash -s -- --license ${lic.key} --from ${siteBase(req)} --takeover ${code}`, expires_in_min: 60 });
  });
  app.put('/api/server/takeover', requireRole('admin'), async (req, res) => {
    if (!needTk(res)) return;
    const raw = tkRaw(); if (!raw) return bad(res, 'Set it up first.');
    if (req.body.on != null) raw.on = !!req.body.on;
    if (req.body.auto_handback != null) raw.auto_handback = !!req.body.auto_handback;
    tkSave(raw); res.json(await tkStatus());
  });

  app.post('/api/server/releases/build', requireRole('admin'), async (req, res) => {
    if (!relAvailable()) return bad(res, 'Releases are made on the git install only.');
    try { res.json({ latest: relOut(await rel.build()) }); } catch (e) { bad(res, `Couldn't make the release: ${e.message}`); }
  });

  // ---------- Messages to Turas Lúbtha (Server → Messages from businesses) ----------
  const SUPPORT_HOOK_RE = /^https:\/\/((ptb|canary)\.)?discord(app)?\.com\/api\/webhooks\/\d+\/[\w-]+$/;
  // ping: a Discord user ID (digits), "role:<id>", "here" or "everyone".
  function pingOf(ping) {
    const p = String(ping || '').trim();
    if (/^\d{15,22}$/.test(p)) return { content: `<@${p}>`, allowed: { users: [p] } };
    const r = /^role:(\d{15,22})$/.exec(p); if (r) return { content: `<@&${r[1]}>`, allowed: { roles: [r[1]] } };
    if (p === 'here' || p === 'everyone') return { content: `@${p}`, allowed: { parse: ['everyone'] } };
    return { content: '', allowed: { parse: [] } };
  }
  async function supportToDiscord(m, cfg) {
    const ping = pingOf(cfg.ping);
    const [title, color] = KINDS[m.kind] || KINDS.help;
    const body = {
      username: 'Turas Lúbtha', content: ping.content ? `${ping.content} New message from ${m.business}` : `New message from ${m.business}`, allowed_mentions: ping.allowed,
      embeds: [{ title: `${title} · ${m.business}`.slice(0, 250), description: String(m.message).slice(0, 3900), color, timestamp: new Date().toISOString(),
        fields: [{ name: 'From', value: `${m.from_name} (${m.from_role})`.slice(0, 200), inline: true }, { name: 'Email', value: m.from_email || '—', inline: true },
          ...(m.slug ? [{ name: 'Business', value: `/${m.slug}`, inline: true }] : []), ...(m.page ? [{ name: 'Page', value: m.page.slice(0, 200), inline: true }] : [])],
        footer: { text: 'Reply by email, or open the business from Server → Businesses' } }],
    };
    const r = await (opts.discordFetch || fetch)(cfg.webhook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`Discord answered ${r.status}`);
  }
  if (bizzes && bizzes.support && !hosted) {
    bizzes.support.onNew((m) => {
      const cfg = bizzes.support.config(); const went = [];
      const owners = q("SELECT * FROM users WHERE owner = 1 AND role = 'admin' AND active = 1").all();
      quietly(push.notifyUsers(owners.map((u) => u.id), { title: `💬 ${m.business}`, body: `${m.from_name}: ${String(m.message).slice(0, 120)}`, tag: `support-${m.id}`, url: '/admin#server' }));
      const jobs = [];
      if (cfg.webhook) jobs.push(supportToDiscord(m, cfg).then(() => went.push('Discord')).catch((e) => went.push(`Discord failed: ${e.message}`)));
      if (cfg.email && mailer.configured) {
        for (const u of owners) {
          jobs.push(mailer.send({ to: u.email, subject: `${m.business}: ${(KINDS[m.kind] || KINDS.help)[0].replace(/^\S+\s/, '')}`,
            text: `${m.from_name} (${m.from_role}) at ${m.business} wrote:\n\n${m.message}\n\n${m.from_email ? `Reply to this email to answer them (${m.from_email}).\n` : ''}See every message on the Server page.` })
            .then(() => { if (!went.includes('email')) went.push('email'); }).catch((e) => went.push(`email failed: ${e.message}`)));
        }
      }
      Promise.all(jobs).then(() => bizzes.support.markSent(m.id, went.join(', ') || 'Server page only')).catch(() => {});
    });
  }

  return { SUPPORT_HOOK_RE, relAvailable, supportToDiscord };
}

module.exports = { mountOwner };
