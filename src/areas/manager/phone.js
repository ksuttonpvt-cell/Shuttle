// the business phone number: texts and calls in and out
// Part of the shuttle server: mounted from src/app.js with the helpers it uses.
const crypto = require('node:crypto');

const { PROVIDERS: PHONE_PROVIDERS, toE164, xml } = require('../../sms');

function mountPhone(app, kit) {
  const {
    IS_DRIVER, RIDE_SELECT, bad, baseUrl, bookFromReady, contactPhone, fmtWhen, fmtWhenEs, getSettings,
    limits, live, now, phonePolicy, prettyPhone, push, q, quietly, requireRole, ridesChanged, sms,
    smsLog, str, tellStaff, waitingForReady
  } = kit;

  // ---------- the dealership phone number ----------
  // Admin → Phone & email. Each dealership picks:
  //  - calls: staff call customers from their own phones, or through the dealership number
  //    (the site rings the staff member's phone, then connects them; the customer sees the
  //    dealership number and nobody's own number);
  //  - texts: from staff's own phones, or from the dealership number (sent from the site);
  //  - which number customers are given (the service desk, or the shuttle number);
  //  - where calls and texts to the shuttle number go.
  const phoneHooks = (req) => ({ voice: `${baseUrl(req)}/api/phone/incoming/voice`, sms: `${baseUrl(req)}/api/phone/incoming/sms` });
  function phoneInfo(req) {
    const c = sms.config ? sms.config() : null; const p = phonePolicy(); const s = getSettings();
    return {
      configured: p.ready, from_env: !!(c && c.source === 'env'), number: p.line ? prettyPhone(p.line) : (s.phone_number || ''),
      provider: (c && c.provider) || s.phone_provider || 'twilio', providers: PHONE_PROVIDERS, can_call: !!sms.canCall,
      space: s.phone_space || '', app_id: s.phone_app_id || '',
      sid_hint: c && c.sid ? `…${String(c.sid).slice(-4)}` : '', has_token: !!(c && c.token) || !!s.phone_token,
      has_public_key: !!s.phone_public_key, has_signing_key: !!s.phone_signing_key,
      calls: ['dealership', 'hidden', 'gvoice', 'zoom'].includes(s.phone_calls) ? s.phone_calls : 'personal',
      texts: ['dealership', 'gvoice', 'zoom'].includes(s.phone_texts) ? s.phone_texts : 'personal',
      customer_sees: ['line', 'gvoice', 'zoom'].includes(s.phone_customer_sees) ? s.phone_customer_sees : 'desk',
      gvoice: p.gvoice ? prettyPhone(p.gvoice) : '', zoom: p.zoom ? prettyPhone(p.zoom) : '',
      inbound: p.inbound, desk: s.phone_desk || '', desk_number: s.dealer_phone || '',
      in_effect: { calls: p.calls, texts: p.texts, customer_sees: p.customer_sees }, hooks: phoneHooks(req),
    };
  }
  app.get('/api/phone', requireRole('admin'), (req, res) => res.json(phoneInfo(req)));
  app.put('/api/phone', requireRole('admin'), (req, res) => {
    const b = req.body || {};
    const set = (k, v) => (v ? q('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v) : q('DELETE FROM settings WHERE key = ?').run(k));
    const PHONE_KEYS = ['phone_sid', 'phone_token', 'phone_number', 'phone_space', 'phone_app_id', 'phone_public_key', 'phone_signing_key'];
    if (b.clear) { for (const k of PHONE_KEYS) set(k, ''); console.log(new Date().toLocaleString(), `[phone] ${req.user.name} removed the business number.`); return res.json(phoneInfo(req)); }
    if (b.account) { // the phone service and number (secrets left blank keep the saved ones)
      const cur = getSettings();
      const provider = PHONE_PROVIDERS[b.provider] ? b.provider : 'twilio';
      const switched = provider !== (cur.phone_provider || 'twilio');
      const keep = (k, v) => (v ? String(v).trim() : switched ? '' : cur[k] || '');
      const number = toE164(b.number || '');
      const token = keep('phone_token', b.token);
      if (!number) return bad(res, `Enter the business phone number from ${PHONE_PROVIDERS[provider].name}, like (303) 555-0100.`);
      const vals = { phone_provider: provider, phone_number: number, phone_token: token, phone_sid: '', phone_space: '', phone_app_id: '', phone_public_key: '', phone_signing_key: '' };
      if (provider === 'twilio') {
        const sid = str(b.sid, 64) || (switched ? '' : cur.phone_sid);
        if (!sid || !/^AC[0-9a-f]{32}$/i.test(sid)) return bad(res, 'The Account SID starts with AC and has 34 letters and numbers. Find it on your Twilio console home page.');
        if (!/^[0-9a-f]{32}$/i.test(token)) return bad(res, token ? 'The Auth Token has 32 letters and numbers. Find it next to the Account SID.' : 'Enter the Auth Token.');
        vals.phone_sid = sid;
      } else if (provider === 'signalwire') {
        const space = String(b.space || cur.phone_space || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
        if (!/^[a-z0-9-]+\.signalwire\.com$/.test(space)) return bad(res, 'The Space URL looks like yourname.signalwire.com. Find it on your SignalWire dashboard.');
        const sid = str(b.sid, 64) || (switched ? '' : cur.phone_sid);
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sid || '')) return bad(res, 'The Project ID looks like 1a2b3c4d-…-…-…-… (from SignalWire → API).');
        if (!/^PT[0-9a-zA-Z]{20,80}$/.test(token)) return bad(res, token ? 'The API token starts with PT (SignalWire → API → API Tokens).' : 'Enter the API token.');
        Object.assign(vals, { phone_sid: sid, phone_space: space, phone_signing_key: keep('phone_signing_key', b.signing_key) });
      } else {
        if (!/^KEY[0-9A-Za-z_-]{20,120}$/.test(token)) return bad(res, token ? 'The Telnyx API key starts with KEY (Mission Control → Account settings → Keys & Credentials).' : 'Enter the API key.');
        const appId = String(b.app_id ?? cur.phone_app_id ?? '').trim();
        if (appId && !/^\d{6,30}$/.test(appId)) return bad(res, 'The TeXML app ID is a long number (Voice → TeXML Applications). Leave it empty if you only want texts.');
        const pub = keep('phone_public_key', b.public_key);
        if (pub && Buffer.from(pub, 'base64').length !== 32) return bad(res, 'The public key is a short line ending in = (Keys & Credentials → Public Key).');
        Object.assign(vals, { phone_app_id: appId, phone_public_key: pub });
      }
      for (const [k, v] of Object.entries(vals)) set(k, v);
      console.log(new Date().toLocaleString(), `[phone] ${req.user.name} set up the business number ${prettyPhone(number)} with ${PHONE_PROVIDERS[provider].name}.`);
      return res.json(phoneInfo(req));
    }
    // How calls and texts work.
    const pick = (v, ok, dflt) => (ok.includes(v) ? v : dflt);
    const desk = String(b.desk || '').trim();
    if (desk && !toE164(desk)) return bad(res, 'Enter the desk phone as a 10-digit number, or leave it empty.');
    if (b.inbound === 'desk' && !desk) return bad(res, 'Enter the desk phone that calls should ring.');
    const gv = String(b.gvoice || '').trim();
    if (gv && !toE164(gv)) return bad(res, 'Enter the Google Voice number as a 10-digit number, or leave it empty.');
    if (b.customer_sees === 'gvoice' && !gv) return bad(res, 'Enter the Google Voice number customers should see.');
    const zm = String(b.zoom || '').trim();
    if (zm && !toE164(zm)) return bad(res, 'Enter the Zoom Phone number as a 10-digit number, or leave it empty.');
    if (b.customer_sees === 'zoom' && !zm) return bad(res, 'Enter the Zoom Phone number customers should see.');
    set('phone_calls', pick(b.calls, ['personal', 'hidden', 'gvoice', 'zoom', 'dealership'], 'personal'));
    set('phone_texts', pick(b.texts, ['personal', 'gvoice', 'zoom', 'dealership'], 'personal'));
    set('phone_customer_sees', pick(b.customer_sees, ['desk', 'line', 'gvoice', 'zoom'], 'desk'));
    set('phone_gvoice', gv ? toE164(gv) : '');
    set('phone_zoom', zm ? toE164(zm) : '');
    set('phone_inbound', pick(b.inbound, ['ride_driver', 'on_shift', 'desk'], 'ride_driver'));
    set('phone_desk', desk ? toE164(desk) : '');
    live.soon('drivers', 300); // staff pages pick up the change
    res.json(phoneInfo(req));
  });
  // SignalWire and Telnyx fetch a call's instructions from a link: kept 10 minutes, unguessable.
  function bridgeUrl(req, twiml) {
    if (!sms.needsBridge) return null;
    const tok = crypto.randomBytes(18).toString('base64url');
    const nowMs = Date.now();
    for (const r of q("SELECT key, value FROM settings WHERE key LIKE 'call_bridge:%'").all()) { try { if (JSON.parse(r.value).until < nowMs) q('DELETE FROM settings WHERE key = ?').run(r.key); } catch { q('DELETE FROM settings WHERE key = ?').run(r.key); } }
    q('INSERT INTO settings (key, value) VALUES (?, ?)').run(`call_bridge:${tok}`, JSON.stringify({ twiml, until: nowMs + 10 * 60000 }));
    return `${baseUrl(req)}/api/phone/bridge/${tok}`;
  }
  app.all('/api/phone/bridge/:tok', (req, res) => {
    const row = /^[\w-]{20,40}$/.test(req.params.tok) && q('SELECT value FROM settings WHERE key = ?').get(`call_bridge:${req.params.tok}`);
    let b = null; try { b = row && JSON.parse(row.value); } catch { /* gone */ }
    if (!b || b.until < Date.now()) return res.status(404).type('text/plain').send('Not found.');
    res.type('text/xml').send(`<?xml version="1.0" encoding="UTF-8"?>${b.twiml}`);
  });
  app.post('/api/phone/test-call', requireRole('admin'), async (req, res) => {
    if (!sms.configured) return bad(res, 'Set up the business number first.');
    if (!sms.canCall) return bad(res, 'Calls through Telnyx need a TeXML app ID (see the steps).');
    const to = toE164(req.body && req.body.to) || toE164(req.user.phone || '');
    if (!to) return bad(res, 'Enter your mobile number.');
    try {
      const twiml = `<Response><Say>This is a test call from the ${xml(getSettings().dealer_name || '')} shuttle. Calls through the business number are working. Goodbye.</Say></Response>`;
      await sms.call(to, twiml, bridgeUrl(req, twiml));
      smsLog(null, 'test-call', to, 'Test call', 'sent');
      res.json({ ok: true, message: 'Calling you now.' });
    } catch (e) { smsLog(null, 'test-call', to, 'Test call', 'failed', e.message); bad(res, `The phone service said: ${e.message}`, 502); }
  });

  // Staff call a customer through the dealership number: their own phone rings first.
  const rideForContact = (req, res) => {
    const ride = q(`${RIDE_SELECT} WHERE r.id = ?`).get(Number(req.params.id));
    if (!ride) { bad(res, 'Ride not found.', 404); return null; }
    if (!toE164(ride.customer_phone || '')) { bad(res, 'This ride has no customer phone number.'); return null; }
    return ride;
  };
  app.post('/api/rides/:id/call', requireRole('driver', 'advisor'), async (req, res) => {
    const p = phonePolicy();
    if (p.calls !== 'dealership') return bad(res, 'Calls go from your own phone at this dealership.', 409);
    const ride = rideForContact(req, res); if (!ride) return;
    const mine = toE164(req.user.phone || '');
    if (!mine) return bad(res, 'Your mobile number isn’t on file. Ask a manager to add it under Staff & logins, so the call can ring you.');
    const key = `call|${req.user.id}`;
    if (limits.count(key, 3600000) >= 30) return bad(res, 'That’s a lot of calls this hour. Try again later.', 429);
    limits.hit(key, 3600000);
    const first = ride.customer_name.split(' ')[0];
    const twiml = `<Response><Say>Connecting you to ${xml(first)}. They will see the dealership number.</Say><Dial callerId="${xml(p.line)}" timeout="30"><Number>${xml(toE164(ride.customer_phone))}</Number></Dial><Say>The customer did not answer. Goodbye.</Say></Response>`;
    try {
      await sms.call(mine, twiml, bridgeUrl(req, twiml));
      smsLog(ride.id, 'call', toE164(ride.customer_phone), `Call from ${req.user.name} through the dealership number`, 'sent');
      res.json({ ok: true, message: `Your phone will ring in a moment. Answer it and you'll be connected to ${first}. They'll see the dealership number.` });
    } catch (e) {
      smsLog(ride.id, 'call', toE164(ride.customer_phone), `Call from ${req.user.name}`, 'failed', e.message);
      bad(res, `The call didn't go through: ${e.message}`, 502);
    }
  });
  // Staff text a customer from the dealership number; it's kept on the ride.
  app.post('/api/rides/:id/text', requireRole('driver', 'advisor'), async (req, res) => {
    const p = phonePolicy();
    if (p.texts !== 'dealership') return bad(res, 'Texts go from your own phone at this dealership.', 409);
    const ride = rideForContact(req, res); if (!ride) return;
    const body = str(req.body && req.body.body, 480);
    if (!body || body.length < 2) return bad(res, 'Type a message.');
    const key = `stafftext|${req.user.id}`;
    if (limits.count(key, 3600000) >= 40) return bad(res, 'That’s a lot of texts this hour. Try again later.', 429);
    limits.hit(key, 3600000);
    const to = toE164(ride.customer_phone);
    const msg = `${body}\n– ${req.user.name.split(' ')[0]}, ${getSettings().dealer_name}`;
    try {
      await sms.send(to, msg);
      smsLog(ride.id, 'staff', to, msg, 'sent');
      const line = `[${fmtWhen(now())}] Text to customer from ${req.user.name.split(' ')[0]}: ${body}`;
      q('UPDATE rides SET notes = ?, updated_at = ? WHERE id = ?').run(ride.notes ? `${ride.notes}\n${line}` : line, now(), ride.id);
      res.json({ ok: true, message: 'Sent from the dealership number.' });
    } catch (e) { smsLog(ride.id, 'staff', to, msg, 'failed', e.message); bad(res, `The text didn't send: ${e.message}`, 502); }
  });

  // Calls and texts TO the dealership number (Twilio sends them here; signed, or refused).
  function twilioOk(req, res) {
    const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k.toLowerCase(), v]));
    const params = req.is('json') ? {} : (req.body || {});
    const ok = sms.checkInbound ? sms.checkInbound({ url: `${baseUrl(req)}${req.originalUrl}`, params, headers, rawBody: req.rawBody })
      : (sms.checkSignature && sms.checkSignature(`${baseUrl(req)}${req.originalUrl}`, params, req.get('X-Twilio-Signature')));
    if (!ok) { res.status(403).type('text/plain').send('Not allowed.'); return false; }
    // Telnyx sends texts as JSON events: use the same names as the others.
    if (req.is('json')) {
      const d = (req.body && req.body.data) || {};
      if (d.event_type !== 'message.received') { res.json({ ok: true }); return false; } // delivery receipts etc.
      req.body = { From: d.payload && d.payload.from && d.payload.from.phone_number, Body: (d.payload && d.payload.text) || '' };
    }
    return true;
  }
  const digits10 = (p) => String(p || '').replace(/\D/g, '').slice(-10);
  function openRideFor(phone) {
    const d = digits10(phone); if (d.length < 10) return null;
    return q(`${RIDE_SELECT} WHERE r.status IN ('requested','assigned','en_route','onboard') AND r.customer_phone IS NOT NULL ORDER BY
              CASE r.status WHEN 'onboard' THEN 0 WHEN 'en_route' THEN 1 WHEN 'assigned' THEN 2 ELSE 3 END, r.scheduled_at`).all()
      .find((r) => digits10(r.customer_phone) === d) || null;
  }
  app.post('/api/phone/incoming/voice', (req, res) => {
    if (!twilioOk(req, res)) return;
    const p = phonePolicy(); const s = getSettings(); const caller = req.body.From;
    const ride = openRideFor(caller);
    const onShift = () => q(`SELECT phone FROM users u WHERE ${IS_DRIVER()} AND u.active = 1 AND u.on_duty = 1`).all().map((u) => toE164(u.phone)).filter(Boolean).slice(0, 5);
    const driverPhone = ride && ride.driver_phone ? toE164(ride.driver_phone) : null;
    let first = []; let then = [];
    if (p.inbound === 'ride_driver') { first = driverPhone ? [driverPhone] : (p.desk ? [p.desk] : onShift()); then = driverPhone && p.desk ? [p.desk] : []; }
    else if (p.inbound === 'on_shift') { first = onShift(); then = p.desk ? [p.desk] : []; if (!first.length) { first = then; then = []; } }
    else { first = p.desk ? [p.desk] : onShift(); }
    const dial = (nums) => (nums.length ? `<Dial timeout="20">${nums.map((n) => `<Number>${xml(n)}</Number>`).join('')}</Dial>` : '');
    const sorry = `<Say>Sorry, nobody from the ${xml(s.dealer_name || '')} shuttle could answer right now.${s.dealer_phone ? ` Please call the service department at ${xml(s.dealer_phone)}.` : ''} Goodbye.</Say>`;
    smsLog(ride ? ride.id : null, 'incoming-call', toE164(caller) || String(caller || '').slice(0, 20), `Call to the dealership number${ride ? ` (${ride.customer_name})` : ''}`, first.length ? 'sent' : 'skipped', first.length ? null : 'Nobody to ring');
    res.type('text/xml').send(`<?xml version="1.0" encoding="UTF-8"?><Response>${first.length ? `<Say>Connecting you to the ${xml(s.dealer_name || '')} shuttle.</Say>` : ''}${dial(first)}${dial(then)}${sorry}</Response>`);
  });
  app.post('/api/phone/incoming/sms', (req, res) => {
    if (!twilioOk(req, res)) return;
    const from = req.body.From; const body = String(req.body.Body || '').slice(0, 600);
    // "READY" / "LISTO" to the car-ready text: book the pick up back.
    const asked = /^\s*(ready|listo|lista)\b/i.test(body) ? waitingForReady(from) : null;
    if (asked) {
      const booked = bookFromReady(asked, baseUrl(req));
      smsLog(booked.id, 'incoming-text', toE164(from) || String(from || '').slice(0, 20), body, 'sent');
      return res.type('text/xml').send('<?xml version="1.0" encoding="UTF-8"?><Response></Response>');
    }
    const ride = openRideFor(from);
    // Answered on their own (Settings → Phone & email): "where's my shuttle?" or "pick up" from someone with
    // a ride gets its tracking link; "pick up" from someone without one gets the booking link.
    const reply = autoReply(ride, from, body, baseUrl(req));
    if (ride) {
      const line = `[${fmtWhen(now())}] Customer texted: ${body}`;
      q('UPDATE rides SET notes = ?, updated_at = ? WHERE id = ?').run(ride.notes ? `${ride.notes}\n${line}` : line, now(), ride.id);
      // "YES" to the BDC's confirm text: the ride is confirmed.
      if (/^\s*(yes|y|yep|yeah|ok|okay|confirm(ed)?|s[ií])(?![\p{L}\d])/iu.test(body) && ride.confirm !== 'confirmed') {
        q("UPDATE rides SET confirm = 'confirmed', confirm_at = ?, confirm_by = NULL WHERE id = ?").run(now(), ride.id);
      }
      ridesChanged(); live.soon('rides', 300);
      tellStaff(ride, `💬 ${ride.customer_name.split(' ')[0]} texted`, body.slice(0, 140));
    } else {
      const admins = q("SELECT id FROM users WHERE role = 'admin' AND active = 1").all().map((a) => a.id);
      quietly(push.notifyUsers(admins, { title: `💬 Text to the shuttle number from ${prettyPhone(from)}`, body: body.slice(0, 140), tag: 'shuttle-line', url: '/admin#comms' }));
    }
    smsLog(ride ? ride.id : null, 'incoming-text', toE164(from) || String(from || '').slice(0, 20), body, 'sent');
    if (reply && sms.configured && toE164(from)) {
      const to = toE164(from); const rid = ride ? ride.id : null;
      Promise.resolve().then(() => sms.send(to, reply)).then(() => smsLog(rid, 'auto-reply', to, reply, 'sent'))
        .catch((e) => { smsLog(rid, 'auto-reply', to, reply, 'failed', e.message); console.error('Text failed:', e.message); });
    }
    res.type('text/xml').send('<?xml version="1.0" encoding="UTF-8"?><Response></Response>');
  });
  const WHERE_RE = /^[\s¿¡"'“]*(where|where's|wheres|eta|status|d[oó]nde)(?![\p{L}\d])/iu;
  const PICKUP_RE = /^[\s¿¡"'“]*(pick\s*-?\s*up|ride|shuttle|landed|i\s*(have|'ve|’ve)?\s*landed|recoger|recogida|recójanme|recojanme|aterric\p{L}*|ya\s+aterric\p{L}*|viaje)(?![\p{L}\d])/iu;
  const ES_RE = /^[\s¿¡"'“]*(d[oó]nde|recog|rec[oó]jan|aterric|ya\s+aterric|viaje)/iu;
  // A number gets at most one answer a minute and 6 an hour, so nobody can run up the texting bill.
  const replied = new Map();
  function mayReply(num) {
    const t = Date.now(); const list = (replied.get(num) || []).filter((x) => t - x < 3600000);
    if (replied.size > 5000) replied.clear();
    if (list.length >= 6 || (list.length && t - list[list.length - 1] < 60000)) { replied.set(num, list); return false; }
    list.push(t); replied.set(num, list); return true;
  }
  function autoReply(ride, from, body, base) {
    const s = getSettings();
    if (s.sms_auto_reply === '0') return null;
    const where = WHERE_RE.test(body); const pickup = PICKUP_RE.test(body);
    if (!where && !pickup) return null;
    if (!mayReply(toE164(from) || String(from || ''))) return null;
    const es = ride ? ride.lang === 'es' || ES_RE.test(body) : ES_RE.test(body);
    const dealer = s.dealer_name || '';
    if (ride) {
      const url = `${base}/t/${ride.track_token}`;
      const drv = ride.driver_name ? ride.driver_name.split(' ')[0] : null;
      if (es) {
        const st = ride.status === 'onboard' ? 'Su viaje está en camino.' : ride.status === 'en_route' ? `${drv || 'Su conductor'} va en camino.` : `Su viaje es ${fmtWhenEs(ride.scheduled_at)}${drv ? `, con ${drv}` : ''}.`;
        return `${dealer}: ${st} Sígalo aquí: ${url}`;
      }
      const st = ride.status === 'onboard' ? 'Your ride is under way.' : ride.status === 'en_route' ? `${drv || 'Your driver'} is on the way.` : `Your ride is set for ${fmtWhen(ride.scheduled_at)}${drv ? `, with ${drv}` : ''}.`;
      return `${dealer}: ${st} Track it here: ${url}`;
    }
    if (!pickup || s.public_requests !== '1') return null;
    const phone = toE164(from);
    const link = `${base}/request?type=pickup${phone ? `&phone=${encodeURIComponent(phone)}` : ''}${es ? '&lang=es' : ''}`;
    const call = contactPhone();
    return es ? `${dealer}: para pedir el shuttle, use este enlace: ${link}${call ? ` ¿Preguntas? Llame al ${call}.` : ''}`
      : `${dealer}: book your shuttle pick up here: ${link}${call ? ` Questions? Call ${call}.` : ''}`;
  }

  return { digits10 };
}

module.exports = { mountPhone };
