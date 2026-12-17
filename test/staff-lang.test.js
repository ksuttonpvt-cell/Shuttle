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

test('the Spanish word list is well-formed, and every staff page loads the translator', () => {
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
  for (const page of ['login.html', 'reset.html', 'setup.html', 'advisor.html', 'bdc.html', 'driver.html', 'team-map.html', 'spectate.html', 'parts.html', 'parts-driver.html', 'parts-reports.html', 'parts-shop.html', 'admin.html']) {
    const html = fs.readFileSync(path.join(pub, page), 'utf8');
    const at = (s) => html.indexOf(s);
    assert.ok(at('/js/es.js') > 0 && at('/js/es.js') < at('/js/common.js'), `${page}: es.js before common.js`);
    assert.equal(at('/js/es-text.js'), -1, `${page}: the word list loads only in Spanish (es.js brings it)`);
  }
});

// The translator itself, run outside a browser with a pretend window set to Spanish.
function spanishT() {
  const store = { 'shuttle.staffLang': 'es' };
  const win = { localStorage: { getItem: (k) => store[k], setItem() {} }, alert() {}, confirm() {}, prompt() {} };
  const doc = { readyState: 'loading', addEventListener() {}, documentElement: { lang: '' }, querySelectorAll: () => [] };
  const ctx = { window: win, localStorage: win.localStorage, document: doc, MutationObserver: class { observe() {} }, NodeFilter: {} };
  win.window = win; vm.createContext(ctx);
  const js = path.join(__dirname, '..', 'public', 'js');
  vm.runInContext(fs.readFileSync(path.join(js, 'es-text.js'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(path.join(js, 'es.js'), 'utf8'), ctx);
  return win.StaffLang.t;
}

test('the translator: whole lines, {0} places, pieces between dots, and the most specific match', () => {
  const t = spanishT();
  assert.equal(t('Saved.'), 'Guardado.');
  assert.equal(t('  Saved.  '), '  Guardado.  ', 'spaces around the text stay');
  assert.equal(t('3 rides'), '3 viajes');
  assert.equal(t('#1 in line · Pick up'), '#1 en la fila · Recoger');
  assert.equal(t('⬆ Pat · late · no driver'), '⬆ Pat · tarde · sin conductor');
  assert.equal(t(' · next service at 30,000 (1,190 to go)'), ' · siguiente servicio al llegar a 30,000 mi (faltan 1,190)');
  assert.equal(t('99 cores to send back'), '99 cascos por devolver', 'the longer pattern wins over "{0} back"');
  assert.equal(t('1 passenger · 0.9 mi from you'), '1 pasajero · a 0.9 mi de ti', 'a {0} never swallows two pieces');
  assert.equal(t('Pat Rider'), 'Pat Rider', 'names and anything not in the list stay as they are');
  assert.equal(t('Staff pages in Spanish, part 1: sign-in and front desk'), 'Staff pages in Spanish, part 1: sign-in and front desk', 'no loose pattern rewrites a sentence it was not written for');
});
