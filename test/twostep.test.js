process.removeAllListeners('warning');
// Two-step sign-in (a 6-digit authenticator code on top of the password) and the email for a
// sign-in from a new phone or computer (src/areas/sign-in/twostep.js).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { seedTestSite } = require('./helpers');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');
const { createBus } = require('../src/cluster');
const { createSite } = require('../src/frontdoor');
const { hashPassword } = require('../src/auth');
const totp = require('../src/totp');

let server; let port; let dataDir; let homeDb; const mails = [];
before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'twostep-'));
  homeDb = seedTestSite(openDb(path.join(dataDir, 'shuttle.db')));
  ensureAdmin(homeDb, { email: 'boss@home.test', password: 'home-pass-1', name: 'Pat Boss' });
  homeDb.prepare("INSERT INTO users (name, email, role, password_hash, active) VALUES ('Sam Desk', 'sam@home.test', 'advisor', ?, 1)").run(hashPassword('desk-pass-1'));
  const mailer = { configured: true, send: async (m) => { mails.push(m); } };
  const site = createSite({ db: homeDb, dataDir, domain: 'turaslubtha.com', bus: createBus(), openDb, createApp,
    homeOpts: { noTimers: true, superEmail: 'boss@home.test', publicUrl: 'https://shuttle.test', mailer }, businessOpts: () => ({ noTimers: true }), homeUrl: () => 'https://shuttle.test' });
  await new Promise((r) => { server = http.createServer(site.handler).listen(0, r); });
  port = server.address().port;
});
after(() => { server.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

// A browser: keeps its own cookies.
function browser(ua = 'Mozilla/5.0 (Windows NT 10.0) Chrome/130') {
  const jar = {};
  const call = (method, p, body, host = 'shuttle.test') => new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request({ port, path: p, method, headers: { host, 'user-agent': ua, 'content-type': 'application/json', cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') } }, (res) => {
      for (const c of [].concat(res.headers['set-cookie'] || [])) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); }
      let t = ''; res.on('data', (d) => { t += d; }); res.on('end', () => { let j = {}; try { j = JSON.parse(t); } catch { /* not json */ } resolve({ status: res.statusCode, body: j, headers: res.headers }); });
    });
    req.on('error', reject); if (data) req.write(data); req.end();
  });
  return { call, jar };
}
const codeNow = (secret, offset = 0) => totp.codeAt(secret, totp.stepOf() + offset);

test('turning it on needs the password, then a code from the phone', async () => {
  const b = browser();
  assert.equal((await b.call('POST', '/api/login', { email: 'sam@home.test', password: 'desk-pass-1' })).status, 200);
  assert.equal((await b.call('POST', '/api/me/twostep/start', { password: 'wrong' })).status, 400);
  const s = await b.call('POST', '/api/me/twostep/start', { password: 'desk-pass-1' });
  assert.equal(s.status, 200); assert.match(s.body.qr, /^data:image\/png/);
  const secret = s.body.secret.replace(/ /g, '');
  assert.equal((await b.call('POST', '/api/me/twostep/confirm', { code: '000000' === codeNow(secret) ? '111111' : '000000' })).status, 400);
  assert.equal((await b.call('GET', '/api/me/twostep')).body.on, false);
  const c = await b.call('POST', '/api/me/twostep/confirm', { code: codeNow(secret) });
  assert.equal(c.status, 200);
  assert.equal((await b.call('GET', '/api/me')).body.user.two_step, true);
  // The secret is never sent to pages.
  assert.equal(JSON.stringify((await b.call('GET', '/api/me')).body).includes(secret), false);

  // Signing in now asks for the code; a wrong one is refused; a code works once.
  const b2 = browser();
  const r1 = await b2.call('POST', '/api/login', { email: 'sam@home.test', password: 'desk-pass-1' });
  assert.equal(r1.status, 401); assert.equal(r1.body.need_code, true);
  const r2 = await b2.call('POST', '/api/login', { email: 'sam@home.test', password: 'desk-pass-1', code: '12345x' });
  assert.equal(r2.status, 401);
  // Pretend the code used to turn it on was a minute ago, so this one is fresh.
  const rewind = () => homeDb.prepare('UPDATE users SET totp_last = ? WHERE email = ?').run(totp.stepOf() - 2, 'sam@home.test');
  rewind();
  const fresh = codeNow(secret);
  const r3 = await b2.call('POST', '/api/login', { email: 'sam@home.test', password: 'desk-pass-1', code: fresh });
  assert.equal(r3.status, 200);
  const r4 = await browser().call('POST', '/api/login', { email: 'sam@home.test', password: 'desk-pass-1', code: fresh });
  assert.equal(r4.status, 401, 'the same code can\'t be used twice');

  // The shared sign-in asks too.
  const f1 = await browser().call('POST', '/api/frontdoor/signin', { email: 'sam@home.test', password: 'desk-pass-1' }, 'app.turaslubtha.com');
  assert.equal(f1.status, 401); assert.equal(f1.body.need_code, true);
  rewind();
  const f2 = await browser().call('POST', '/api/frontdoor/signin', { email: 'sam@home.test', password: 'desk-pass-1', code: codeNow(secret) }, 'app.turaslubtha.com');
  assert.notEqual(f2.status, 401);
});

test('a manager can turn it off for someone who lost their phone', async () => {
  const boss = browser();
  await boss.call('POST', '/api/login', { email: 'boss@home.test', password: 'home-pass-1' });
  const sam = homeDb.prepare('SELECT id FROM users WHERE email = ?').get('sam@home.test');
  const desk = browser(); await desk.call('POST', '/api/login', { email: 'sam@home.test', password: 'desk-pass-1' });
  assert.equal((await desk.call('POST', `/api/users/${sam.id}/twostep-off`, {})).status, 401); // not signed in (needs the code), so can't
  const r = await boss.call('POST', `/api/users/${sam.id}/twostep-off`, {});
  assert.equal(r.status, 200); assert.equal(r.body.user.two_step, false);
  assert.equal((await browser().call('POST', '/api/login', { email: 'sam@home.test', password: 'desk-pass-1' })).status, 200);
});

test('a sign-in from a new device emails the person; a known one doesn\'t', async () => {
  mails.length = 0;
  const pc = browser();
  await pc.call('POST', '/api/login', { email: 'boss@home.test', password: 'home-pass-1' });
  await new Promise((r) => setTimeout(r, 20));
  const before = mails.length; // the boss signed in earlier from another "browser", so this counts as new
  await pc.call('POST', '/api/logout', {});
  await pc.call('POST', '/api/login', { email: 'boss@home.test', password: 'home-pass-1' });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(mails.length, before, 'same browser again: no email');
  const phone = browser('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1');
  await phone.call('POST', '/api/login', { email: 'boss@home.test', password: 'home-pass-1' });
  await new Promise((r) => setTimeout(r, 20));
  const m = mails[mails.length - 1];
  assert.equal(mails.length, before + 1);
  assert.equal(m.to, 'boss@home.test');
  assert.match(m.subject, /New sign-in/);
  assert.match(m.text, /iPhone \(Safari\)/);
});

test('the owner can turn their own off on the PC', () => {
  homeDb.prepare("UPDATE users SET totp_secret = 'JBSWY3DPEHPK3PXP' WHERE email = 'boss@home.test'").run();
  const { execFileSync } = require('node:child_process');
  const out = execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'twostep-off.js'), 'BOSS@home.test'], { env: { ...process.env, DB_FILE: path.join(dataDir, 'shuttle.db') } }).toString();
  assert.match(out, /is off for/);
  assert.equal(homeDb.prepare("SELECT totp_secret FROM users WHERE email = 'boss@home.test'").get().totp_secret, null);
});
