// The business's own phone number: automatic customer texts, texts staff send from the shuttle
// site or app, calls that show the business number instead of anyone's own phone, and calls and
// texts *to* that number. Three providers, picked in Manager → Phone & email:
//
//   twilio      https://www.twilio.com      Account SID + Auth Token
//   signalwire  https://signalwire.com      Space URL + Project ID + API token (Twilio-style API)
//   telnyx      https://telnyx.com          API key (+ TeXML app for calls, public key for replies)
//
// TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_FROM in .env still win (Twilio).
// Without any of it nothing is sent and staff use their own phones.
const crypto = require('node:crypto');

// US numbers: "303-555-1234" -> "+13035551234". Returns null if it can't be a phone number.
function toE164(phone) {
  if (!phone) return null;
  const raw = String(phone).trim();
  const digits = raw.replace(/\D/g, '');
  if (raw.startsWith('+') && digits.length >= 10 && digits.length <= 15) return '+' + digits;
  if (digits.length === 10) return '+1' + digits;
  if (digits.length === 11 && digits.startsWith('1')) return '+' + digits;
  return null;
}

const xml = (s) => String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));

// Twilio (and SignalWire) sign every request they send us: HMAC-SHA1 of the full URL plus the
// sorted form fields, with the account's auth token (SignalWire: its signing key).
function validSignature(token, url, params, signature) {
  if (!token || !signature) return false;
  const data = url + Object.keys(params || {}).sort().map((k) => k + params[k]).join('');
  const want = crypto.createHmac('sha1', token).update(Buffer.from(data, 'utf-8')).digest('base64');
  const a = Buffer.from(want); const b = Buffer.from(String(signature));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Telnyx signs with Ed25519: signature of "<timestamp>|<raw body>", with the account's public key
// (Mission Control → Keys & Credentials → Public Key). Older than 5 minutes is refused.
function validTelnyx(publicKey, rawBody, signature, timestamp, nowSec = Math.floor(Date.now() / 1000)) {
  try {
    if (!publicKey || !signature || !timestamp || !rawBody) return false;
    if (Math.abs(nowSec - Number(timestamp)) > 300) return false;
    const raw = Buffer.from(String(publicKey).trim(), 'base64');
    if (raw.length !== 32) return false;
    const key = crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]), format: 'der', type: 'spki' });
    return crypto.verify(null, Buffer.concat([Buffer.from(`${timestamp}|`), Buffer.from(rawBody)]), key, Buffer.from(String(signature), 'base64'));
  } catch { return false; }
}

const PROVIDERS = {
  twilio: { name: 'Twilio', price: 'Number about $1.15/mo · texts about 0.8¢ · calls about 1.4¢/min' },
  signalwire: { name: 'SignalWire', price: 'Number about $0.60/mo · texts about 0.4¢ · calls about 0.7¢/min' },
  telnyx: { name: 'Telnyx', price: 'Number about $1/mo · texts about 0.4¢ · calls about 0.5¢/min' },
};

// getConfig() returns the saved settings:
//   { provider, sid, token, from, space, app_id, public_key, signing_key }
// fetchImpl: for tests. urls: test overrides for the providers' addresses.
function createPhoneLine(getConfig = () => null, { fetchImpl, urls } = {}) {
  fetchImpl = fetchImpl || ((...a) => fetch(...a)); urls = urls || {};
  // Older callers passed the details directly.
  if (getConfig && typeof getConfig === 'object') { const fixed = getConfig; getConfig = () => fixed; }
  const cfg = () => {
    if (process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM) {
      return { provider: 'twilio', sid: process.env.TWILIO_ACCOUNT_SID, token: process.env.TWILIO_AUTH_TOKEN, from: toE164(process.env.TWILIO_FROM) || process.env.TWILIO_FROM, source: 'env' };
    }
    const c = getConfig() || {};
    const provider = PROVIDERS[c.provider] ? c.provider : 'twilio';
    const from = toE164(c.from) || c.from;
    if (!from || !c.token) return null;
    if (provider === 'twilio' && !c.sid) return null;
    if (provider === 'signalwire' && !(c.sid && c.space)) return null;
    return { ...c, provider, from, source: 'settings' };
  };
  const name = () => { const c = cfg(); return c ? PROVIDERS[c.provider].name : 'The phone service'; };

  async function request(url, { method = 'POST', headers = {}, body }) {
    let res;
    try { res = await fetchImpl(url, { method, headers, body, signal: AbortSignal.timeout(15000) }); } // never let a slow provider hold things up
    catch (e) { throw new Error(`Couldn't reach ${name()}: ${e.cause?.code || e.message}`); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = data.message || (data.errors && data.errors[0] && (data.errors[0].detail || data.errors[0].title)) || `error ${res.status}`;
      throw new Error(msg);
    }
    return data;
  }
  // Twilio and SignalWire share the same API (SignalWire's "LaML" is Twilio-compatible).
  function laml(c, path, fields) {
    const base = c.provider === 'signalwire'
      ? `${urls.signalwire || `https://${c.space}`}/api/laml/2010-04-01/Accounts/${encodeURIComponent(c.sid)}`
      : `${urls.twilio || 'https://api.twilio.com'}/2010-04-01/Accounts/${encodeURIComponent(c.sid)}`;
    return request(`${base}/${path}`, {
      headers: { Authorization: 'Basic ' + Buffer.from(`${c.sid}:${c.token}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ From: c.from, ...fields }),
    });
  }
  const telnyx = (c, path, json) => request(`${urls.telnyx || 'https://api.telnyx.com'}${path}`, {
    headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(json),
  });

  return {
    config: cfg,
    get configured() { return !!cfg(); },
    get from() { const c = cfg(); return c ? c.from : null; },
    get provider() { const c = cfg(); return c ? c.provider : null; },
    // Calls through the business number need: Twilio (always), SignalWire (always), Telnyx (a TeXML app).
    get canCall() { const c = cfg(); return !!c && (c.provider !== 'telnyx' || !!c.app_id); },
    // Twilio takes the call's instructions inline; the others fetch them from bridgeUrl.
    get needsBridge() { const c = cfg(); return !!c && c.provider !== 'twilio'; },
    async send(to, body) {
      const c = cfg(); if (!c) throw new Error('The business phone number is not set up.');
      if (c.provider === 'telnyx') return (await telnyx(c, '/v2/messages', { from: c.from, to, text: body })).data?.id;
      return (await laml(c, 'Messages.json', { To: to, Body: body })).sid;
    },
    // Ring `to`; when they answer, follow the call instructions (e.g. connect them to a customer).
    async call(to, twiml, bridgeUrl) {
      const c = cfg(); if (!c) throw new Error('The business phone number is not set up.');
      if (c.provider === 'telnyx') {
        if (!c.app_id) throw new Error('Calls through Telnyx need a TeXML app ID (Phone & email).');
        return (await telnyx(c, `/v2/texml/calls/${encodeURIComponent(c.app_id)}`, { To: to, From: c.from, Url: bridgeUrl })).sid;
      }
      return (await laml(c, 'Calls.json', c.provider === 'twilio' ? { To: to, Twiml: twiml } : { To: to, Url: bridgeUrl, Method: 'GET' })).sid;
    },
    // Is this request really from the provider? { url, params, headers, rawBody }
    checkInbound({ url, params, headers = {}, rawBody }) {
      const c = cfg(); if (!c) return false;
      if (c.provider === 'telnyx') return validTelnyx(c.public_key, rawBody, headers['telnyx-signature-ed25519'], headers['telnyx-timestamp']);
      const sig = headers['x-signalwire-signature'] || headers['x-twilio-signature'];
      return validSignature(c.provider === 'signalwire' ? (c.signing_key || c.token) : c.token, url, params, sig);
    },
    // Older name, kept for anything still calling it.
    checkSignature(url, params, signature) { const c = cfg(); return !!c && c.provider !== 'telnyx' && validSignature(c.signing_key || c.token, url, params, signature); },
  };
}
const createTwilioSender = createPhoneLine;

module.exports = { toE164, createPhoneLine, createTwilioSender, validSignature, validTelnyx, xml, PROVIDERS };
