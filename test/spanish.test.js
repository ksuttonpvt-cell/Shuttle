process.removeAllListeners('warning');
const { seedTestSite } = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');

// Customers who pick Español get their texts and tracking page in Spanish.
const texts = [];
const fakeSms = {
  configured: true, from: '+13035550123',
  config: () => ({ sid: 'made-up', token: 'made-up', from: '+13035550123', source: 'settings' }),
  send: async (to, body) => { texts.push({ to, body }); }, call: async () => {}, checkSignature: () => false,
};
let server; let base;
before(async () => {
  const db = seedTestSite(openDb(':memory:'));
  ensureAdmin(db, { email: 'boss@es.test', password: 'adminpass1', name: 'Ken' });
  const app = createApp(db, { publicUrl: 'https://shuttle.test', noTimers: true, sms: fakeSms, restart: () => {} });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
function client() {
  let cookie = '';
  return async (p, { method, body } = {}) => {
    const res = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'), headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    return { status: res.status, data: await res.json().catch(() => null) };
  };
}
const wait = () => new Promise((r) => setTimeout(r, 150));

test('Spanish: booking text, tracking page, switching language', async () => {
  const a = client(); await a('/api/login', { body: { email: 'boss@es.test', password: 'adminpass1' } });
  const book = (lang, name, phone) => a('/api/rides', { body: { type: 'pickup', customer_name: name, customer_phone: phone, address: '12 Elm St', lat: 40.01, lng: -105.27, scheduled_at: new Date(Date.now() + 3 * 3600000).toISOString(), passengers: 1, ...(lang ? { lang } : {}) } });

  const es = (await book('es', 'María López', '(303) 555-0171')).data.ride;
  assert.equal(es.lang, 'es');
  await wait();
  const sent = texts.find((t) => t.to === '+13035550171');
  assert.ok(sent, 'booking text sent');
  assert.match(sent.body, /^Hola María, su recogida en el shuttle/);
  assert.match(sent.body, /Siga a su conductor aquí/);

  const en = (await book(undefined, 'Pat Rider', '(303) 555-0172')).data.ride;
  assert.equal(en.lang, null, 'English is the default');
  await wait();
  assert.match(texts.find((t) => t.to === '+13035550172').body, /^Hi Pat/);

  // The tracking page tells the browser which language to show.
  const pub = client();
  assert.equal((await pub(`/api/public/track/${es.track_token}`)).data.ride.lang, 'es');
  assert.equal((await pub(`/api/public/track/${en.track_token}`)).data.ride.lang, 'en');

  // The customer flips it on the tracking page; later texts follow.
  assert.equal((await pub(`/api/public/track/${en.track_token}/lang`, { body: { lang: 'es' } })).data.lang, 'es');
  assert.equal((await pub(`/api/public/track/${en.track_token}`)).data.ride.lang, 'es');
  const late = await pub(`/api/public/track/${en.track_token}/late`, { body: { minutes: 10 } });
  if (late.status === 200) assert.match(late.data.message, /Gracias/);
  assert.equal((await pub(`/api/public/track/${en.track_token}/lang`, { body: { lang: 'xx' } })).data.lang, 'en', 'anything else means English');
  assert.equal((await pub('/api/public/track/not-a-real-token/lang', { body: { lang: 'es' } })).status, 404);

  // Cancelled in Spanish.
  texts.length = 0;
  const c = await pub(`/api/public/track/${es.track_token}/cancel`, { body: { reason: 'My plans changed' } });
  assert.equal(c.status, 200);
  assert.match(c.data.message, /Su viaje fue cancelado/);

  // Staff can change it on the ride too.
  const ed = await a(`/api/rides/${en.id}`, { method: 'PATCH', body: { lang: 'en' } });
  assert.ok([200, 204].includes(ed.status), JSON.stringify(ed.data));
  assert.equal((await pub(`/api/public/track/${en.track_token}`)).data.ride.lang, 'en');
});
