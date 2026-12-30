// help, suggestions and messages to Turas Lúbtha
// Part of the shuttle server: mounted from src/app.js with the helpers it uses.
// What staff can send: a help request, an idea or a problem (title, color on Discord).
const KINDS = { help: ['🙋 Help request', 0x1a73e8], idea: ['💡 Suggestion', 0x0f8a3c], problem: ['🐞 Problem', 0xeb0a1e] };

function mountMessages(app, kit) {
  const {
    bad, getSettings, limits, now, opts, ownerSupport, q, requireRole, str
  } = kit;

  // ---------- Help & suggestions (Discord) ----------
  // Staff send help requests, ideas and problems from any page. They're saved here and, if a
  // Discord webhook is set (Admin → Settings), posted to that Discord channel. The webhook
  // address is a secret: it's never sent to browsers.
  const WEBHOOK_RE = /^https:\/\/((ptb|canary)\.)?discord(app)?\.com\/api\/webhooks\/\d+\/[\w-]+$/;
  // One webhook for everything, or one per kind of message (each to its own channel; a kind
  // without its own falls back to the main one).
  const HOOK_KEYS = { all: 'discord_webhook', help: 'discord_webhook_help', idea: 'discord_webhook_idea', problem: 'discord_webhook_problem' };
  function hookFor(kind) {
    const s = getSettings();
    return (s.discord_mode === 'per_kind' && s[HOOK_KEYS[kind]]) || s.discord_webhook || '';
  }
  const hookHint = (h) => (h ? `…/${h.split('/').pop().slice(-4)}` : null);
  async function postToDiscord({ kind, message, from, page, hook: forced = null }) {
    const hook = forced || hookFor(kind);
    if (!hook) return { sent: false, error: null };
    const [title, color] = KINDS[kind] || KINDS.help;
    const body = {
      username: 'Turas Lúbtha', allowed_mentions: { parse: [] }, // never ping @everyone
      embeds: [{ title, description: message.slice(0, 3900), color, timestamp: new Date().toISOString(),
        fields: [{ name: 'From', value: from.slice(0, 200), inline: true }, ...(page ? [{ name: 'Page', value: page.slice(0, 200), inline: true }] : [])],
        footer: { text: getSettings().dealer_name || 'Turas Lúbtha' } }],
    };
    try {
      const r = await (opts.discordFetch || fetch)(hook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) });
      if (!r.ok) throw new Error(`Discord answered ${r.status}`);
      return { sent: true, error: null };
    } catch (e) { return { sent: false, error: e.message }; }
  }
  app.post('/api/feedback', requireRole(), async (req, res) => {
    const kind = KINDS[req.body.kind] ? req.body.kind : 'help';
    const message = str(req.body.message, 2000);
    if (!message || message.length < 3) return bad(res, 'Type a message first.');
    if (limits.count(`feedback|${req.user.id}`, 3600000) >= 10) return bad(res, 'That’s a lot of messages in an hour. Try again a bit later.', 429);
    limits.hit(`feedback|${req.user.id}`, 3600000);
    const page = str(req.body.page, 200);
    const from = `${req.user.name} (${req.user.role})`;
    const out = await postToDiscord({ kind, message, from, page });
    q('INSERT INTO feedback (user_id, kind, message, page, sent, error, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(req.user.id, kind, message, page, out.sent ? 1 : 0, out.error, now());
    if (out.error) console.error(new Date().toLocaleString(), '[feedback] Could not post to Discord:', out.error);
    res.status(201).json({ ok: true, sent_to_discord: out.sent });
  });
  // ---------- "Message Turas Lúbtha": anyone at any business reaches the owner ----------
  // Lands on the owner's Server page, and goes to their Discord (with a ping) and email.
  app.post('/api/support', requireRole(), (req, res) => {
    const box = ownerSupport(); if (!box) return bad(res, 'Messages to Turas Lúbtha aren’t available here.', 404);
    const kind = KINDS[req.body.kind] ? req.body.kind : 'help';
    const message = str(req.body.message, 2000);
    if (!message || message.length < 3) return bad(res, 'Type a message first.');
    if (limits.count(`support|${req.user.id}`, 3600000) >= 6) return bad(res, 'That’s a lot of messages in an hour. Try again a bit later.', 429);
    limits.hit(`support|${req.user.id}`, 3600000);
    const ROLE_WORD = { admin: 'Manager', advisor: req.user.team === 'bdc' ? 'BDC' : 'Front desk', driver: 'Driver' };
    box.add({ slug: opts.business || '', business: getSettings().dealer_name || opts.business || 'This shuttle', from_name: req.user.name, from_role: ROLE_WORD[req.user.role] || req.user.role,
      from_email: req.user.email, kind, message, page: str(req.body.page, 200) });
    res.status(201).json({ ok: true });
  });
  app.get('/api/feedback', requireRole('admin'), (req, res) => {
    const s = getSettings(); const hook = s.discord_webhook || '';
    const hooks = Object.fromEntries(Object.entries(HOOK_KEYS).map(([k, key]) => [k, hookHint(s[key])]));
    res.json({
      webhook_set: Object.values(hooks).some(Boolean), webhook_hint: hookHint(hook), invite: s.discord_invite || '',
      mode: s.discord_mode === 'per_kind' ? 'per_kind' : 'one', hooks,
      items: q(`SELECT f.*, u.name AS user_name, u.role AS user_role FROM feedback f LEFT JOIN users u ON u.id = f.user_id ORDER BY f.id DESC LIMIT 50`).all(),
    });
  });
  // Save the webhook(s). Older pages send { webhook }: the one for everything ('' removes it).
  // Newer: { mode: 'one'|'per_kind', hooks: { all, help, idea, problem } } where a blank keeps the
  // saved link, and { remove: ['help', ...] } or { remove: 'every' } takes links away.
  app.put('/api/feedback/webhook', requireRole('admin'), (req, res) => {
    const b = req.body || {};
    const set = (k, v) => (v ? q("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(k, v) : q('DELETE FROM settings WHERE key = ?').run(k));
    const BAD = 'Paste a Discord webhook link (it starts with https://discord.com/api/webhooks/).';
    if (b.webhook !== undefined && !b.hooks) {
      const hook = String(b.webhook || '').trim();
      if (hook && !WEBHOOK_RE.test(hook)) return bad(res, BAD);
      set('discord_webhook', hook);
      return res.json({ ok: true, webhook_set: !!hook });
    }
    const remove = b.remove === 'every' ? Object.keys(HOOK_KEYS) : [].concat(b.remove || []).filter((k) => HOOK_KEYS[k]);
    const hooks = b.hooks || {};
    for (const [k, v] of Object.entries(hooks)) {
      if (!HOOK_KEYS[k]) continue;
      const h = String(v || '').trim();
      if (h && !WEBHOOK_RE.test(h)) return bad(res, `${{ all: 'Everything', help: 'Help', idea: 'Ideas', problem: 'Problems' }[k]}: ${BAD}`);
    }
    if (b.mode !== undefined) set('discord_mode', b.mode === 'per_kind' ? 'per_kind' : '');
    for (const [k, v] of Object.entries(hooks)) { const h = String(v || '').trim(); if (HOOK_KEYS[k] && h) set(HOOK_KEYS[k], h); }
    for (const k of remove) set(HOOK_KEYS[k], '');
    const s = getSettings();
    const mode = s.discord_mode === 'per_kind' ? 'per_kind' : 'one';
    if (mode === 'one' && !s.discord_webhook && !remove.length) return bad(res, 'Paste the webhook link for your channel.');
    if (mode === 'per_kind' && !['help', 'idea', 'problem'].every((k) => s[HOOK_KEYS[k]] || s.discord_webhook) && !remove.length) {
      return bad(res, 'Paste a link for each kind (Help, Ideas and Problems), or one for everything.');
    }
    res.json({ ok: true, webhook_set: Object.values(HOOK_KEYS).some((key) => s[key]), mode });
  });
  // Test: one message to each channel in use (the same link only once), with a result for each.
  app.post('/api/feedback/test', requireRole('admin'), async (req, res) => {
    const kinds = ['help', 'idea', 'problem'];
    const targets = new Map(); // hook -> kinds it gets
    for (const k of kinds) { const h = hookFor(k); if (h) targets.set(h, [...(targets.get(h) || []), k]); }
    if (!targets.size) return bad(res, 'Add the Discord webhook link first.');
    const NAME = { help: 'Help', idea: 'Ideas', problem: 'Problems' };
    const results = [];
    for (const [hook, ks] of targets) {
      const out = await postToDiscord({ kind: ks[0], hook, message: `Test message from the shuttle website. ${ks.map((k) => NAME[k]).join(', ')} messages come to this channel. ✅`, from: `${req.user.name} (manager)`, page: 'Manager → Settings' });
      results.push({ kinds: ks, hint: hookHint(hook), sent: out.sent, error: out.error });
    }
    if (!results.some((r) => r.sent)) return bad(res, `Discord didn't accept it: ${results[0].error}`, 502);
    res.json({ ok: results.every((r) => r.sent), results });
  });


}

module.exports = { mountMessages, KINDS };
