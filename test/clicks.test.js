process.removeAllListeners('warning');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http'); const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { seedTestSite } = require('./helpers');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const { createSite } = require('../src/frontdoor');
const { createBus } = require('../src/cluster');

test('the website counts presses, steps and devices, and nothing it doesn’t know', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clicks-')); const db = seedTestSite(openDb(':memory:'));
  const site = createSite({ db, dataDir: dir, domain: 'turaslubtha.com', bus: createBus(), openDb, createApp, homeOpts: { noTimers: true } });
  const server = http.createServer(site.handler); await new Promise((r) => { server.listen(0, r); });
  const ask = (p, body, ua = 'Mozilla/5.0 (iPhone) Mobile') => new Promise((ok, no) => {
    const r = http.request({ port: server.address().port, path: p, method: body === undefined ? 'GET' : 'POST', headers: { Host: 'turaslubtha.com', 'User-Agent': ua, 'Content-Type': 'application/json' } }, (res) => { res.resume(); res.on('end', () => ok(res.statusCode)); });
    r.on('error', no); r.end(body === undefined ? undefined : JSON.stringify(body));
  });
  const count = (body, ua) => ask('/api/frontdoor/count', body, ua);
  try {
    assert.equal(await ask('/'), 200);
    assert.equal(await count({ step: 'visit' }), 204);
    await count({ step: 'live' }); await count({ tap: 'demo', page: '/' }); await count({ tap: 'demo', page: '/es/demo.html' });
    for (const b of [{ tap: 'made-up', page: '/' }, { tap: 'demo', page: '/no-such-page' }, { tap: 'demo', page: { x: 1 } }, { step: 'other' }, {}, []]) assert.equal(await count(b), 204);
    await count({ tap: 'demo', page: '/' }, 'Googlebot/2.1');
    const all = (sql) => db.prepare(sql).all().map((r) => Object.values(r).join(' '));
    assert.deepEqual(all('SELECT page, tap, n FROM site_taps ORDER BY page'), ['/ demo 1', '/es/demo demo 1']);
    assert.deepEqual(all('SELECT step, n FROM site_steps ORDER BY step'), ['live 1', 'visit 1']);
    assert.deepEqual(all('SELECT device, n FROM site_devices'), ['phone 1']);
    // One visit from start to finish.
    const v = 'a1b2c3d4e5f60718'; await count({ v, view: '/es/hotel-shuttle.html', ref: 'www.google.com', src: '' }); await count({ v, tap: 'demo', page: '/es/hotel-shuttle' }); await count({ v, view: '/es/demo', ref: 'turaslubtha.com' }); await count({ v, step: 'sent' }); await count({ v, left: 1 });
    await count({ v: 'b1b2c3d4e5f60718', view: '/', src: 'Flyer' }); await count({ v: 'c1b2c3d4e5f60718', view: '/', ref: 'turaslubtha.com' });
    for (const b of [{ v: 'not-an-id', view: '/' }, { v: 'd1b2c3d4e5f60718', view: '/nope' }, { v: 'd1b2c3d4e5f60718', step: 'sent' }, { v: 7, view: '/' }]) await count(b);
    assert.deepEqual(all('SELECT source, device, lang, n FROM site_journeys ORDER BY id'), ['google phone es 4', 'flyer phone en 1', 'direct phone en 1']);
    assert.deepEqual(all(`SELECT kind, what FROM site_journey_steps WHERE visit = '${v}' ORDER BY id`), ['view /es/hotel-shuttle', 'tap demo', 'view /es/demo', 'step sent']);
    for (let i = 0; i < 90; i++) await count({ v, tap: 'live', page: '/' }); assert.equal(db.prepare('SELECT n FROM site_journeys WHERE id = ?').get(v).n, 80);
    for (let i = 0; i < 210; i++) await count({ tap: 'live', page: '/' }); // one address can't run the numbers up
    assert.ok(db.prepare("SELECT n FROM site_taps WHERE tap = 'live'").get().n < 200);
  } finally { server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
