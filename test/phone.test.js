process.removeAllListeners('warning');
// More ways to call and text customers: Twilio, SignalWire and Telnyx for a business number, or
// free: the staff member's own phone with the number hidden, or Google Voice.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { seedTestSite } = require('./helpers');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');
const { createPhoneLine, validTelnyx } = require('../src/sms');

// A pretend phone company: records every request, answers like the real ones.
const sent = [];
const fakeFetch = async (url, o) => {
  const body = o.body instanceof URLSearchParams ? Object.fromEntries(o.body) : JSON.parse(o.body || '{}');
  sent.push({ url, headers: o.headers, body });
  return { ok: true, status: 200, json: async () => (url.includes('telnyx') ? { data: { id: 'tx-1' }, sid: 'call-1' } : { sid: 'SM1' }) };
};
const URLS = { twilio: 'https://twilio.test', signalwire: 'https://sw.test', telnyx: 'https://telnyx.test' };

test('each provider is called the way it expects', async () => {
  sent.length = 0;
  const sw = createPhoneLine(() => ({ provider: 'signalwire', sid: '1a2b3c4d-1111-2222-3333-444455556666', token: 'PTabc', from: '303-555-0100', space: 'demo.signalwire.com' }), { fetchImpl: fakeFetch, urls: URLS });
  await sw.send('+13035550142', 'Hi');
  assert.equal(sent[0].url, 'https://sw.test/api/laml/2010-04-01/Accounts/1a2b3c4d-1111-2222-3333-444455556666/Messages.json');
  assert.deepEqual(sent[0].body, { From: '+13035550100', To: '+13035550142', Body: 'Hi' });
  assert.match(sent[0].headers.Authorization, /^Basic /);
  assert.equal(sw.needsBridge, true);
  await sw.call('+17205550111', '<Response/>', 'https://shuttle.test/api/phone/bridge/abc');
  assert.equal(sent[1].body.Url, 'https://shuttle.test/api/phone/bridge/abc', 'SignalWire fetches the call steps from a link');

  const tx = createPhoneLine(() => ({ provider: 'telnyx', token: 'KEYabcdefghijklmnopqrstuvwxyz', from: '303-555-0100' }), { fetchImpl: fakeFetch, urls: URLS });
  assert.equal(tx.configured, true);
  assert.equal(tx.canCall, false, 'Telnyx calls need a TeXML app');
  await tx.send('+13035550142', 'Hi');
  assert.equal(sent[2].url, 'https://telnyx.test/v2/messages');
  assert.deepEqual(sent[2].body, { from: '+13035550100', to: '+13035550142', text: 'Hi' });
  assert.equal(sent[2].headers.Authorization, 'Bearer KEYabcdefghijklmnopqrstuvwxyz');
  await assert.rejects(tx.call('+17205550111', '<Response/>', 'x'), /TeXML/);
  const tx2 = createPhoneLine(() => ({ provider: 'telnyx', token: 'KEYabcdefghijklmnopqrstuvwxyz', from: '303-555-0100', app_id: '1234567890' }), { fetchImpl: fakeFetch, urls: URLS });
  await tx2.call('+17205550111', '<Response/>', 'https://shuttle.test/api/phone/bridge/xyz');
  assert.equal(sent[3].url, 'https://telnyx.test/v2/texml/calls/1234567890');
  assert.deepEqual(sent[3].body, { To: '+17205550111', From: '+13035550100', Url: 'https://shuttle.test/api/phone/bridge/xyz' });

  const tw = createPhoneLine(() => ({ provider: 'twilio', sid: 'ACx', token: 't', from: '303-555-0100' }), { fetchImpl: fakeFetch, urls: URLS });
  assert.equal(tw.needsBridge, false);
  await tw.call('+17205550111', '<Response><Say>Hi</Say></Response>');
  assert.equal(sent[4].body.Twiml, '<Response><Say>Hi</Say></Response>', 'Twilio takes the steps inline');
});

test('Telnyx replies are checked with its public key', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pub = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64');
  const body = Buffer.from('{"data":{}}'); const ts = String(Math.floor(Date.now() / 1000));
  const sig = crypto.sign(null, Buffer.concat([Buffer.from(`${ts}|`), body]), privateKey).toString('base64');
  assert.equal(validTelnyx(pub, body, sig, ts), true);
  assert.equal(validTelnyx(pub, Buffer.from('{"data":{"x":1}}'), sig, ts), false, 'changed body');
  assert.equal(validTelnyx(pub, body, sig, String(Number(ts) - 3600)), false, 'too old');
  assert.equal(validTelnyx('', body, sig, ts), false, 'no key: refused');
});

let server; let base; let keys;
before(async () => {
  const db = seedTestSite(openDb(':memory:'));
  ensureAdmin(db, { email: 'boss@phone.test', password: 'adminpass1', name: 'Boss' });
  const app = createApp(db, { publicUrl: 'https://shuttle.test', noTimers: true, phoneFetch: fakeFetch, phoneUrls: URLS, superEmail: 'boss@phone.test' });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
  keys = crypto.generateKeyPairSync('ed25519');
});
after(() => server.close());
function client() {
  let cookie = '';
  return async (path, { method, body, headers = {}, raw } = {}) => {
    const res = await fetch(base + path, { method: method || (body || raw ? 'POST' : 'GET'),
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers }, body: raw || (body ? JSON.stringify(body) : undefined) });
    const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const text = await res.text(); let data = null; try { data = JSON.parse(text); } catch { /* xml */ }
    return { status: res.status, data, text };
  };
}

test('free ways: hidden number and Google Voice, no phone service needed', async () => {
  const a = client(); await a('/api/login', { body: { email: 'boss@phone.test', password: 'adminpass1' } });
  // Nothing set up yet: no Call / Text buttons anywhere, and no "Text us" for customers.
  const fresh = (await a('/api/me')).data.settings;
  assert.deepEqual([fresh.can_call, fresh.can_text], [false, false]);
  const r0 = (await a('/api/rides', { body: { type: 'pickup', customer_name: 'New Nia', customer_phone: '(303) 555-0101', address: '1 Main St', lat: 40.01, lng: -105.27, scheduled_at: new Date(Date.now() + 3600000).toISOString(), passengers: 1 } })).data.ride;
  assert.equal((await client()(`/api/public/track/${r0.track_token}`)).data.dealer.can_text, false, 'a desk number is for calls only');
  const pol = { calls: 'hidden', texts: 'gvoice', customer_sees: 'gvoice', inbound: 'ride_driver', gvoice: '' };
  assert.equal((await a('/api/phone', { method: 'PUT', body: pol })).status, 400, 'customers can only see a Google Voice number that is entered');
  const r = await a('/api/phone', { method: 'PUT', body: { ...pol, gvoice: '(720) 555-0177' } });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.data.in_effect, { calls: 'hidden', texts: 'gvoice', customer_sees: 'gvoice' });
  const me = (await a('/api/me')).data.settings;
  assert.equal(me.phone_calls, 'hidden'); assert.equal(me.phone_texts, 'gvoice');
  assert.deepEqual([me.can_call, me.can_text], [true, true], 'set up: the buttons show');
  const ride = (await a('/api/rides', { body: { type: 'pickup', customer_name: 'Pat Rider', customer_phone: '(303) 555-0142', address: '1 Main St', lat: 40.01, lng: -105.27, scheduled_at: new Date(Date.now() + 3600000).toISOString(), passengers: 1 } })).data.ride;
  const t = (await client()(`/api/public/track/${ride.track_token}`)).data;
  assert.equal(t.dealer.phone, '(720) 555-0177', 'customers are given the Google Voice number');
  assert.equal(t.dealer.can_text, true, 'a Google Voice number can take texts');
  assert.equal((await a(`/api/rides/${ride.id}/call`, { body: {} })).status, 409, 'no business number: calls go from the phone itself');
});

test('SignalWire and Telnyx: set up, calls bridged through a short-lived link, replies land on the ride', async () => {
  const a = client(); await a('/api/login', { body: { email: 'boss@phone.test', password: 'adminpass1' } });
  await a('/api/users/1', { method: 'PATCH', body: { phone: '720-555-0111' } });
  // SignalWire: checks, then saved; secrets never come back.
  assert.equal((await a('/api/phone', { method: 'PUT', body: { account: true, provider: 'signalwire', space: 'nope', sid: '1a2b3c4d-1111-2222-3333-444455556666', token: 'PTabcdefghijklmnopqrstuvwx', number: '303-555-0100' } })).status, 400);
  const sw = await a('/api/phone', { method: 'PUT', body: { account: true, provider: 'signalwire', space: 'https://demo.signalwire.com/', sid: '1a2b3c4d-1111-2222-3333-444455556666', token: 'PTabcdefghijklmnopqrstuvwx', number: '303-555-0100' } });
  assert.equal(sw.status, 200, sw.text);
  assert.equal(sw.data.provider, 'signalwire'); assert.equal(sw.data.space, 'demo.signalwire.com');
  assert.ok(!sw.text.includes('PTabcdefghijklmnopqrstuvwx'));
  await a('/api/phone', { method: 'PUT', body: { calls: 'dealership', texts: 'dealership', customer_sees: 'line', inbound: 'ride_driver' } });
  const ride = (await a('/api/rides', { body: { type: 'pickup', customer_name: 'Lee Caller', customer_phone: '(303) 555-0150', address: '2 Main St', lat: 40.01, lng: -105.27, scheduled_at: new Date(Date.now() + 3600000).toISOString(), passengers: 1 } })).data.ride;
  sent.length = 0;
  const call = await a(`/api/rides/${ride.id}/call`, { body: {} });
  assert.equal(call.status, 200, call.text);
  const link = new URL(sent[0].body.Url);
  const steps = await client()(link.pathname);
  assert.equal(steps.status, 200);
  assert.match(steps.text, /<Dial callerId="\+13035550100"[^>]*><Number>\+13035550150<\/Number><\/Dial>/, 'the link gives the call steps');
  assert.equal((await client()('/api/phone/bridge/not-a-real-link-at-all-000')).status, 404);

  // Telnyx: API key, TeXML app for calls, public key for replies.
  const pub = keys.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64');
  assert.equal((await a('/api/phone', { method: 'PUT', body: { account: true, provider: 'telnyx', token: 'sk-wrong', number: '303-555-0100' } })).status, 400);
  const tx = await a('/api/phone', { method: 'PUT', body: { account: true, provider: 'telnyx', token: 'KEYabcdefghijklmnopqrstuvwxyz', number: '303-555-0100', app_id: '1234567890', public_key: pub } });
  assert.equal(tx.status, 200, tx.text);
  assert.equal(tx.data.has_public_key, true); assert.equal(tx.data.can_call, true);
  sent.length = 0;
  assert.equal((await a(`/api/rides/${ride.id}/text`, { body: { body: 'On my way' } })).status, 200);
  assert.equal(sent[0].url, 'https://telnyx.test/v2/messages');
  // A customer texts back (Telnyx sends JSON, signed).
  const event = JSON.stringify({ data: { event_type: 'message.received', payload: { from: { phone_number: '+13035550150' }, text: 'Running 5 min late' } } });
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = crypto.sign(null, Buffer.from(`${ts}|${event}`), keys.privateKey).toString('base64');
  const anon = client();
  assert.equal((await anon('/api/phone/incoming/sms', { raw: event, headers: { 'Content-Type': 'application/json', 'telnyx-timestamp': ts, 'telnyx-signature-ed25519': 'bad' } })).status, 403, 'unsigned: refused');
  const ok = await anon('/api/phone/incoming/sms', { raw: event, headers: { 'Content-Type': 'application/json', 'telnyx-timestamp': ts, 'telnyx-signature-ed25519': sig } });
  assert.equal(ok.status, 200, ok.text);
  const notes = (await a('/api/rides')).data.rides.find((x) => x.id === ride.id).notes;
  assert.match(notes, /Customer texted: Running 5 min late/);
});

test('Zoom Phone: calls and texts open the Zoom app; customers can be shown the Zoom number', async () => {
  const a = client(); await a('/api/login', { body: { email: 'boss@phone.test', password: 'adminpass1' } });
  await a('/api/phone', { method: 'PUT', body: { clear: true } });
  const pol = { calls: 'zoom', texts: 'zoom', customer_sees: 'zoom', inbound: 'ride_driver' };
  assert.equal((await a('/api/phone', { method: 'PUT', body: pol })).status, 400, 'customers can only see a Zoom number that is entered');
  assert.equal((await a('/api/phone', { method: 'PUT', body: { ...pol, zoom: 'abc' } })).status, 400);
  const r = await a('/api/phone', { method: 'PUT', body: { ...pol, zoom: '(970) 555-0188' } });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.data.in_effect, { calls: 'zoom', texts: 'zoom', customer_sees: 'zoom' });
  assert.equal(r.data.zoom, '(970) 555-0188');
  const me = (await a('/api/me')).data.settings;
  assert.equal(me.phone_calls, 'zoom'); assert.equal(me.phone_texts, 'zoom');
  const ride = (await a('/api/rides', { body: { type: 'pickup', customer_name: 'Zed Zoom', customer_phone: '(303) 555-0160', address: '3 Main St', lat: 40.01, lng: -105.27, scheduled_at: new Date(Date.now() + 3600000).toISOString(), passengers: 1 } })).data.ride;
  assert.equal((await client()(`/api/public/track/${ride.track_token}`)).data.dealer.phone, '(970) 555-0188');
});
