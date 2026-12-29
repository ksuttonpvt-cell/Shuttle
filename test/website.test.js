process.removeAllListeners('warning');
const { seedTestSite } = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');

let server; let base;
before(async () => {
  const db = seedTestSite(openDb(':memory:'));
  ensureAdmin(db, { email: 'admin@test.local', password: 'adminpass1', name: 'Admin' });
  const app = createApp(db, { publicUrl: 'https://shuttle.test', noTimers: true });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
// fetch() won't send a made-up Host header, so ask with http.request.
const http = require('node:http');
function get(path, host, opts = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(base + path);
    const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: opts.method || 'GET', headers: { Host: host, ...(opts.headers || {}) } }, (res) => {
      let body = ''; res.setEncoding('utf8'); res.on('data', (d) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode, headers: { get: (k) => res.headers[k.toLowerCase()] }, text: async () => body }));
    });
    req.on('error', reject); if (opts.body) req.write(opts.body); req.end();
  });
}

test('the Turas Lúbtha website is served by its own name, and only the website', async () => {
  for (const host of ['turaslubtha.com', 'www.turaslubtha.com', 'website.localhost:3000']) {
    const r = await get('/', host);
    assert.equal(r.status, 200, host);
    assert.match(await r.text(), /Run your customer shuttle from/, host);
  }
  // The outside site watch checks the shuttle itself at the website's address.
  const hz = await get('/healthz', 'turaslubtha.com');
  assert.equal(hz.status, 200); assert.match(await hz.text(), /"ok":true/);
  let r = await get('/css/site.css', 'turaslubtha.com');
  assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), /text\/css/);
  assert.equal(r.headers.get('cache-control'), 'no-cache', 'styles are checked for a newer copy every visit');
  assert.equal((await get('/demo', 'turaslubtha.com')).headers.get('cache-control'), 'no-cache');
  assert.match((await get('/img/logo.svg', 'turaslubtha.com')).headers.get('cache-control'), /max-age=604800/, 'pictures are kept for a week');
  for (const p of ['/README.md', '/i18n/es.json']) assert.equal((await get(p, 'turaslubtha.com')).status, 404, `${p} is not for visitors`);
  // The driver app: its install page, the app manifest, and the file Android checks.
  const dp = await get('/driver', 'turaslubtha.com');
  assert.equal(dp.status, 200); assert.match(await dp.text(), /The driver app/);
  const mf = await get('/manifest.webmanifest', 'turaslubtha.com');
  assert.equal(mf.status, 200); assert.equal(JSON.parse(await mf.text()).start_url, '/signin?app=driver');
  const al = await get('/.well-known/assetlinks.json', 'turaslubtha.com');
  assert.equal(al.status, 200); assert.ok(Array.isArray(JSON.parse(await al.text())));
  r = await get('/signin', 'turaslubtha.com'); // works without ".html" too
  assert.equal(r.status, 200);
  { const html = await r.text(); assert.match(html, /turaslubtha sign in/); assert.match(html, /autocomplete="current-password"/); assert.match(html, /\/api\/frontdoor\/signin/); }
  // Shuttle app pages and its API are not reachable by the website's name.
  for (const path of ['/admin', '/api/me', '/login', '/advisor']) { // (/driver is the website's driver-app page)
    r = await get(path, 'turaslubtha.com');
    assert.equal(r.status, 404, path);
    assert.match(await r.text(), /page not found/i, path);
  }
  r = await get('/api/login', 'turaslubtha.com', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 405);
  // The shuttle address works exactly as before.
  r = await get('/login', 'shuttle.test');
  assert.equal(r.status, 200); assert.match(await r.text(), /Sign in/);
  r = await get('/api/me', 'shuttle.test');
  assert.equal(r.status, 200);
});

test('the website can be previewed at /website/ on the shuttle address', async () => {
  let r = await get('/website', 'shuttle.test');
  assert.equal(r.status, 301); assert.equal(r.headers.get('location'), '/website/');
  r = await get('/website/', 'shuttle.test');
  assert.equal(r.status, 200); assert.match(await r.text(), /Run your customer shuttle from/);
  r = await get('/website/css/site.css', 'shuttle.test'); assert.equal(r.status, 200);
  r = await get('/website/signin', 'shuttle.test'); assert.equal(r.status, 200);
  r = await get('/website/nope', 'shuttle.test'); assert.equal(r.status, 404);
  r = await get('/login', 'shuttle.test'); assert.equal(r.status, 200, 'the shuttle still works');
});

test('each page links its style and script files with a fingerprint, so a cache can never mix old and new', async () => {
  const crypto = require('node:crypto'); const fs = require('node:fs'); const path = require('node:path');
  const fp = (f) => crypto.createHash('sha1').update(fs.readFileSync(path.join(__dirname, '..', 'site', f))).digest('hex').slice(0, 8);
  for (const p of ['/', '/demo', '/index.html']) {
    const html = await (await get(p, 'turaslubtha.com')).text();
    assert.ok(html.includes(`href="css/site.css?v=${fp('css/site.css')}"`), p);
  }
  const home = await (await get('/', 'turaslubtha.com')).text();
  assert.ok(home.includes(`src="js/site.js?v=${fp('js/site.js')}"`));
  // The fingerprinted address still serves the file.
  const css = await get(`/css/site.css?v=${fp('css/site.css')}`, 'turaslubtha.com');
  assert.equal(css.status, 200);
  // The preview under /website/ too.
  assert.match(await (await get('/website/', 'localhost')).text(), /css\/site\.css\?v=[a-f0-9]{8}/);
  assert.equal((await get('/..%2Fpackage.json', 'turaslubtha.com')).status, 404);
});

test('fast pages: smaller WebP pictures, a font that does not hold the page up, and long caching for fingerprinted files', async () => {
  const fs = require('node:fs'); const path = require('node:path');
  const home = await (await get('/', 'turaslubtha.com')).text();
  // Every screenshot is sent as WebP, with an 800-wide copy for phones; the .jpg names stay in the page files.
  const imgs = home.match(/<img\b[^>]*>/g).filter((t) => /img\/shots\//.test(t));
  assert.ok(imgs.length > 5);
  for (const t of imgs) {
    const src = t.match(/src="([^"]+)"/)[1];
    assert.match(src, /\.webp$/, t);
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'site', src)), src);
    if (/width="2560"/.test(t)) assert.match(t, /srcset="img\/shots\/[\w-]+-800\.webp 800w, img\/shots\/[\w-]+\.webp 1600w"/);
  }
  assert.ok(fs.readFileSync(path.join(__dirname, '..', 'site', 'index.html'), 'utf8').includes('img/shots/mapmode-light.jpg'));
  // Every picture a page shows has its WebP copies.
  for (const f of fs.readdirSync(path.join(__dirname, '..', 'site', 'img', 'shots')).filter((x) => /\.jpg$/.test(x))) {
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'site', 'img', 'shots', f.replace(/\.jpg$/, '.webp'))), `${f}: run node scripts/site-webp.js`);
  }
  // The web font loads alongside the page.
  assert.match(home, /<link rel="stylesheet" href="https:\/\/fonts\.googleapis\.com\/[^"]+" media="print" onload="this\.media='all'">/);
  // Fingerprinted style and script: kept a year. Plain address and pages: always checked. Pictures: a week.
  const v = home.match(/css\/site\.css\?v=([a-f0-9]{8})/)[1];
  assert.match((await get(`/css/site.css?v=${v}`, 'turaslubtha.com')).headers.get('cache-control'), /max-age=31536000, immutable/);
  assert.equal((await get('/css/site.css', 'turaslubtha.com')).headers.get('cache-control'), 'no-cache');
  assert.equal((await get('/', 'turaslubtha.com')).headers.get('cache-control'), 'no-cache');
  assert.match((await get('/img/shots/desk-light-800.webp', 'turaslubtha.com')).headers.get('cache-control'), /max-age=604800/);
});

test('search engines: the website can be listed; shuttle pages say "don\'t list"', async () => {
  // The website: robots.txt points at the sitemap; pages name their one true address and share card.
  let r = await get('/robots.txt', 'turaslubtha.com');
  assert.equal(r.status, 200);
  { const t = await r.text(); assert.match(t, /Allow: \//); assert.match(t, /Sitemap: https:\/\/turaslubtha\.com\/sitemap\.xml/); }
  r = await get('/sitemap.xml', 'turaslubtha.com');
  assert.equal(r.status, 200);
  { const x = await r.text(); for (const p of ['', 'live.html', 'demo.html', 'driver.html', 'privacy.html', 'terms.html']) assert.ok(x.includes(`<loc>https://turaslubtha.com/${p}</loc>`), p); }
  r = await get('/', 'turaslubtha.com');
  assert.equal(r.headers.get('x-robots-tag'), undefined, 'the home page can be listed');
  { const h = await r.text();
    assert.match(h, /<link rel="canonical" href="https:\/\/turaslubtha\.com\/">/);
    assert.match(h, /og:image" content="https:\/\/turaslubtha\.com\/img\/share\.png"/);
    const ld = JSON.parse(h.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)[1]);
    assert.equal(ld[1]['@type'], 'SoftwareApplication'); }
  assert.match(await (await get('/live', 'turaslubtha.com')).text(), /rel="canonical" href="https:\/\/turaslubtha\.com\/live\.html"/);
  assert.equal((await get('/img/share.png', 'turaslubtha.com')).status, 200);
  assert.match(await (await get('/signin', 'turaslubtha.com')).text(), /<meta name="robots" content="noindex">/, 'sign-in is not for listing');
  // The shuttle itself (its own address): every page says "don't list", and robots stay out.
  for (const path of ['/login', '/admin', '/request', '/api/me']) {
    assert.equal((await get(path, 'shuttle.test')).headers.get('x-robots-tag'), 'noindex, nofollow', path);
  }
  r = await get('/robots.txt', 'shuttle.test');
  assert.equal(await r.text(), 'User-agent: *\nDisallow: /\n');
});

test('"Who uses it" and "Who it\'s for" pages: each is listed, findable and shows the live demo', async () => {
  const { PAGES } = require('../scripts/site-pages');
  const map = await (await get('/sitemap.xml', 'turaslubtha.com')).text();
  const home = await (await get('/', 'turaslubtha.com')).text();
  assert.match(home, /<iframe class="live-frame" data-live src="live\.html\?embed=1#manager"/, 'the home page has the live demo running');
  assert.equal(PAGES.filter((p) => p.who === 'role').length, 6);
  assert.ok(PAGES.some((p) => p.file === 'shuttle-service.html'), 'a page for starting a shuttle service');
  const titles = new Set();
  for (const p of PAGES) {
    const r = await get(`/${p.file.replace(/\.html$/, '')}`, 'turaslubtha.com');
    assert.equal(r.status, 200, p.file);
    const h = await r.text();
    assert.ok(map.includes(`<loc>https://turaslubtha.com/${p.file}</loc>`), `${p.file} in the sitemap`);
    assert.ok(home.includes(`href="${p.file}"`), `${p.file} linked from the home page`);
    assert.ok(h.includes(`<link rel="canonical" href="https://turaslubtha.com/${p.file}">`), p.file);
    assert.match(h, /"@type":"FAQPage"/, p.file);
    assert.match(h, new RegExp(`live\\.html\\?embed=1${p.kind && p.kind !== 'dealership' ? `&kind=${p.kind}` : ''}#${p.seat}`), `${p.file} shows its own live demo`);
    const title = h.match(/<title>([^<]+)<\/title>/)[1];
    assert.ok(!titles.has(title), `${p.file}: every page has its own title`); titles.add(title);
  }
  // The built pages match the text in scripts/site-pages.js (run it after changing the text).
  const fs = require('node:fs'); const path = require('node:path');
  const { PAGES: again } = require('../scripts/site-pages');
  for (const p of again) assert.ok(fs.existsSync(path.join(__dirname, '..', 'site', p.file)), p.file);
});

test('the website in Spanish: every page has its Spanish twin, linked both ways for Google', async () => {
  const { build } = require('../scripts/site-es');
  const r = build({ check: true });
  assert.deepEqual(r.missing, [], 'every piece of text has Spanish in site/i18n/es.json (run node scripts/site-es.js --check)');
  const map = await (await get('/sitemap.xml', 'turaslubtha.com')).text();
  for (const f of r.pages.filter((x) => x !== '404.html')) {
    const p = f === 'index.html' ? '' : f;
    const en = await (await get(`/${p}`, 'turaslubtha.com')).text();
    const res = await get(`/es/${p}`, 'turaslubtha.com');
    assert.equal(res.status, 200, `/es/${p}`);
    const es = await res.text();
    assert.match(es, /<html lang="es"/, f);
    assert.ok(en.includes(`class="lang-switch" href="es/${p}"`), `${f}: a switch to Spanish`);
    assert.ok(es.includes(`class="lang-switch" href="../${p}"`), `${f}: a switch back to English`);
    // Pages kept out of Google (sign-in, welcome) need no addresses for it.
    if (/<meta name="robots" content="noindex">/.test(en)) { assert.match(es, /<meta name="robots" content="noindex">/, f); continue; }
    assert.ok(es.includes(`<link rel="canonical" href="https://turaslubtha.com/es/${p}">`), `${f}: its own address`);
    for (const h of [en, es]) {
      assert.ok(h.includes(`<link rel="alternate" hreflang="es" href="https://turaslubtha.com/es/${p}">`), `${f}: points to the Spanish`);
      assert.ok(h.includes(`<link rel="alternate" hreflang="en" href="https://turaslubtha.com/${p}">`), `${f}: points to the English`);
    }
    if (f !== 'live.html') assert.match(es, /href="\.\.\/css\/site\.css\?v=[0-9a-f]{8}"/, `${f}: the shared style, fingerprinted`); // (the live demo carries its own)
    assert.ok(map.includes(`<loc>https://turaslubtha.com/es/${p}</loc>`), `${f}: Spanish page in the sitemap`);
  }
  // The Spanish home page really is Spanish, and English-only pages are linked in English.
  const home = await (await get('/es/', 'turaslubtha.com')).text();
  assert.match(home, /Maneja el shuttle de tus clientes/);
  assert.ok(home.includes('href="live.html'), 'the Spanish live demo');
  // The live demo runs in Spanish on its own (its script has both languages), and finds its road file one folder up.
  const live = await (await get('/es/live.html', 'turaslubtha.com')).text();
  assert.match(live, /<script data-own-es>/); assert.match(live, /Hora pico de la mañana/); assert.match(live, /'\.\.\/js\/live-routes\.json'/);
  assert.ok(home.includes('href="privacy.html"'), 'the Spanish privacy page');
  assert.ok(home.includes('href="signin.html"'), 'the Spanish sign-in');
  assert.ok(home.includes('href="demo.html"'), 'the Spanish demo page');
});
