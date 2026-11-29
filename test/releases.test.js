process.removeAllListeners('warning');
// Licensed servers (a business running Turas Lúbtha on its own server) get signed releases from
// the owner's server: packed from git, signed with Ed25519, only for a license that's on. The
// licensed server checks the hash and signature, installs, and can put the old version back.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFileSync } = require('node:child_process');
const { openDb } = require('../src/db');
const { createBusinesses } = require('../src/businesses');
const { createReleaseServer, verifyRelease } = require('../src/releases');
const { createUpdater } = require('../src/updater');
const rollback = require('../src/rollback');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-rel-'));
after(() => { dir.close(); server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();

// The owner's code: a tiny git repository.
const owner = path.join(tmp, 'owner'); fs.mkdirSync(path.join(owner, 'src'), { recursive: true }); fs.mkdirSync(path.join(owner, 'mobile'));
fs.writeFileSync(path.join(owner, 'package.json'), JSON.stringify({ name: 'demo', version: '1.0.0' }));
fs.writeFileSync(path.join(owner, 'src', 'hello.js'), 'module.exports = "v1";\n');
fs.writeFileSync(path.join(owner, 'mobile', 'app.dart'), '// not shipped\n');
git(owner, 'init', '-q', '-b', 'main'); git(owner, '-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '.'); git(owner, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'v1');

const dir = createBusinesses({ dataDir: path.join(tmp, 'ownerdata'), openDb, makeApp: () => () => {} });
const rel = createReleaseServer({ root: owner, dir: path.join(tmp, 'ownerdata', 'releases'), getMeta: dir.getMeta, setMeta: dir.setMeta, licenses: dir.licenses });
const server = http.createServer((req, res) => (rel.handles(req) ? rel.handle(req, res) : (res.statusCode = 404, res.end())));
let base;
const ready = new Promise((r) => server.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; r(); }));
const get = (p, key) => fetch(base + p, { headers: key ? { Authorization: `Bearer ${key}` } : {} });

let key; let installed;
test('the owner packs and signs a release; only a license that is on can get it', async () => {
  await ready;
  const r = await rel.build();
  assert.equal(r.version, '1.0.0'); assert.equal(r.commit, git(owner, 'rev-parse', 'HEAD'));
  assert.ok(verifyRelease(r, rel.publicKey()), 'signed');
  assert.ok(!verifyRelease({ ...r, version: '9.9.9' }, rel.publicKey()), 'a changed release fails the check');
  const listed = execFileSync('tar', ['-tzf', path.join(tmp, 'ownerdata', 'releases', `${r.commit}.tar.gz`)], { encoding: 'utf8' });
  assert.match(listed, /src\/hello\.js/); assert.doesNotMatch(listed, /mobile/, 'the phone app isn’t shipped');

  assert.equal((await get('/api/releases/latest')).status, 401);
  assert.equal((await get('/api/releases/latest', 'tll_not-a-real-key')).status, 401);
  const made = dir.licenses.create('Harbor Hotel'); key = made.key;
  const latest = await (await get('/api/releases/latest', key)).json();
  assert.equal(latest.commit, r.commit); assert.equal(latest.licensed_to, 'Harbor Hotel');
  assert.equal((await get(latest.url, key)).status, 200);
  assert.ok(dir.licenses.list()[0].last_seen, 'check-ins are recorded');
  dir.licenses.setActive(made.license.id, false);
  assert.equal((await get('/api/releases/latest', key)).status, 403, 'switched off');
  dir.licenses.setActive(made.license.id, true);
  assert.equal((await (await get('/api/releases/key')).json()).key, rel.publicKey());
});

test('a licensed server installs the new version, then puts the old one back if it won’t run', async () => {
  // The business's server: installed from release 1.
  const cust = path.join(tmp, 'cust'); const data = path.join(cust, 'data'); fs.mkdirSync(data, { recursive: true });
  execFileSync('tar', ['-xzf', path.join(tmp, 'ownerdata', 'releases', `${rel.latest().commit}.tar.gz`), '-C', cust]);
  fs.writeFileSync(path.join(data, 'release.json'), JSON.stringify({ commit: rel.latest().commit, version: '1.0.0' }));
  fs.writeFileSync(path.join(cust, '.env'), 'PORT=1\n'); fs.writeFileSync(path.join(data, 'shuttle.db'), 'their data');
  let restarted = 0; let installs = 0;
  const make = (extra = {}) => createUpdater({ cwd: cust, dataDir: data, updateUrl: base, license: key, releaseKey: rel.publicKey(), restart: () => { restarted++; }, installPackages: async () => { installs++; }, log: () => {}, watched: true, ...extra });

  let u = make();
  assert.equal(u.state.mode, 'release'); assert.equal(u.state.enabled, true);
  assert.equal(await u.check(), 'up-to-date');

  // The owner ships 1.1.0.
  fs.writeFileSync(path.join(owner, 'src', 'hello.js'), 'module.exports = "v2";\n');
  fs.writeFileSync(path.join(owner, 'package.json'), JSON.stringify({ name: 'demo', version: '1.1.0' }));
  git(owner, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qam', 'v2');
  const r2 = await rel.build();

  // A wrong signing key: nothing is installed.
  assert.equal(await make({ releaseKey: Buffer.alloc(32, 7).toString('base64') }).check(), 'error');
  assert.equal(fs.readFileSync(path.join(cust, 'src', 'hello.js'), 'utf8'), 'module.exports = "v1";\n');

  u = make();
  assert.equal(await u.check(), 'updated');
  await new Promise((r) => setTimeout(r, 600));
  assert.equal(restarted, 1); assert.equal(installs, 1, 'package.json changed: packages installed');
  assert.equal(fs.readFileSync(path.join(cust, 'src', 'hello.js'), 'utf8'), 'module.exports = "v2";\n');
  assert.equal(JSON.parse(fs.readFileSync(path.join(data, 'release.json'), 'utf8')).version, '1.1.0');
  assert.equal(fs.readFileSync(path.join(data, 'shuttle.db'), 'utf8'), 'their data', 'data is never touched');
  assert.equal(fs.readFileSync(path.join(cust, '.env'), 'utf8'), 'PORT=1\n', '.env is never touched');
  await u.readVersion(); assert.equal(u.state.versionName, '1.1.0');
  assert.equal(rollback.pending(data).to, r2.commit);

  // 1.1.0 won't run: Shuttle Control puts 1.0.0 back.
  const rec = await rollback.undo({ root: cust, dataDir: data, reason: 'it kept stopping', installPackages: async () => {} });
  assert.equal(rec.bad, r2.commit);
  assert.equal(fs.readFileSync(path.join(cust, 'src', 'hello.js'), 'utf8'), 'module.exports = "v1";\n');
  assert.equal(JSON.parse(fs.readFileSync(path.join(data, 'release.json'), 'utf8')).version, '1.0.0');
  // ...and doesn't install the same broken version again.
  assert.equal(await make().check(), 'error');
});
