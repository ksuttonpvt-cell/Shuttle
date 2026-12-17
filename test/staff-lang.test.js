process.removeAllListeners('warning');
// Staff pages in Spanish: each person's choice is saved on their account (so it follows them to
// any computer), and the shared word list stays well-formed.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { seedTestSite } = require('./helpers');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');

let server; let base;
before(async () => {
  const db = seedTestSite(openDb(':memory:'));
  ensureAdmin(db, { email: 'boss@lang.test', password: 'adminpass1', name: 'Boss' });
  const app = createApp(db, { publicUrl: 'https://shuttle.test', noTimers: true });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
function client() {
  let c = '';
  return async (p, body) => {
    const r = await fetch(base + p, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', ...(c ? { Cookie: c } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const s = r.headers.get('set-cookie'); if (s) c = s.split(';')[0];
    return { status: r.status, data: await r.json().catch(() => null) };
  };
}

test('each person\'s language is saved on their account', async () => {
  const anon = client();
  assert.equal((await anon('/api/me/lang', { lang: 'es' })).status, 401);
  const a = client();
  const me = (await a('/api/login', { email: 'boss@lang.test', password: 'adminpass1' })).data.user;
  assert.equal(me.lang, null, 'nobody has picked yet');
  assert.equal((await a('/api/me/lang', { lang: 'es' })).data.lang, 'es');
  const b = client(); // another computer
  assert.equal((await b('/api/login', { email: 'boss@lang.test', password: 'adminpass1' })).data.user.lang, 'es');
  assert.equal((await a('/api/me/lang', { lang: 'klingon' })).data.lang, 'en', 'anything else is English');
  assert.equal((await b('/api/me')).data.user.lang, 'en');
});

test('the Spanish word list is well-formed and loads before the pages that use it', () => {
  const pub = path.join(__dirname, '..', 'public');
  const box = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(pub, 'js', 'es-text.js'), 'utf8'), box);
  const text = box.window.ES_TEXT;
  assert.ok(Object.keys(text).length > 300);
  for (const [en, es] of Object.entries(text)) {
    assert.equal(typeof es, 'string', en);
    assert.ok(es.trim(), `empty Spanish for "${en}"`);
    const holes = (s) => (s.match(/\{\d+\}/g) || []).sort().join();
    assert.equal(holes(es), holes(en), `"${en}" and its Spanish should have the same {0}… places`);
  }
  for (const page of ['login.html', 'reset.html', 'setup.html', 'advisor.html', 'bdc.html', 'driver.html', 'team-map.html', 'spectate.html', 'parts.html', 'parts-driver.html', 'parts-reports.html', 'parts-shop.html']) {
    const html = fs.readFileSync(path.join(pub, page), 'utf8');
    const at = (s) => html.indexOf(s);
    assert.ok(at('/js/es-text.js') > 0 && at('/js/es-text.js') < at('/js/es.js') && at('/js/es.js') < at('/js/common.js'), `${page}: es-text.js, es.js, then common.js`);
  }
});
