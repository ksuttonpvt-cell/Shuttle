process.removeAllListeners('warning');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { signV4, createOffsite, cleanConfig, cleanPlace, publicPlace } = require('../src/offsite');

const KEY = { access_key_id: 'AKIDEXAMPLE12345', secret_access_key: 'not-a-real-secret-0123456789' };

// A pretend S3/R2: checks each request's signature the way the real one does, and keeps the files.
function fakeStorage({ secret = KEY.secret_access_key, refuse = null } = {}) {
  const files = new Map();
  const srv = http.createServer((req, res) => {
    const chunks = []; req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      if (refuse) { res.writeHead(403); return res.end(`<Error><Code>${refuse}</Code></Error>`); }
      const auth = req.headers.authorization || '';
      const signed = /SignedHeaders=([^,]+)/.exec(auth)[1].split(';');
      const scope = /Credential=[^/]+\/\d{8}\/([^/]+)\//.exec(auth)[1];
      const headers = Object.fromEntries(signed.map((h) => [h, req.headers[h]]));
      const hash = crypto.createHash('sha256').update(body).digest('hex');
      const expected = signV4({ method: req.method, path: req.url, headers, payloadHash: hash, accessKeyId: KEY.access_key_id, secretAccessKey: secret, region: scope, date: req.headers['x-amz-date'] });
      if (expected !== auth || req.headers['x-amz-content-sha256'] !== hash) { res.writeHead(403); return res.end('<Error><Code>SignatureDoesNotMatch</Code></Error>'); }
      files.set(decodeURIComponent(req.url), body); res.writeHead(200); res.end();
    });
  });
  return new Promise((r) => srv.listen(0, () => r({ srv, files, endpoint: `http://127.0.0.1:${srv.address().port}` })));
}

test('signing matches the example in the AWS documentation', () => {
  const empty = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
  const auth = signV4({ method: 'GET', path: '/test.txt', headers: { host: 'examplebucket.s3.amazonaws.com', range: 'bytes=0-9', 'x-amz-content-sha256': empty, 'x-amz-date': '20130524T000000Z' },
    payloadHash: empty, accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', region: 'us-east-1', date: '20130524T000000Z' });
  assert.match(auth, /Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41$/);
});

test('settings are checked before they are saved', () => {
  const ok = cleanConfig({ endpoint: 'https://abc123.r2.cloudflarestorage.com/', bucket: 'turas-backups', ...KEY, prefix: 'pc1' });
  assert.equal(ok.endpoint, 'https://abc123.r2.cloudflarestorage.com');
  assert.equal(ok.region, 'auto');
  assert.equal(ok.prefix, 'pc1/');
  for (const bad of [{ endpoint: 'http://example.com' }, { endpoint: 'https://x.r2.cloudflarestorage.com/bucket' }, { bucket: 'No Caps' }, { access_key_id: 'a b' }, { secret_access_key: 'short' }]) {
    assert.throws(() => cleanConfig({ endpoint: 'https://abc.r2.cloudflarestorage.com', bucket: 'turas-backups', ...KEY, ...bad }), Error, JSON.stringify(bad));
  }
});

function setupDbs() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-off-'));
  const mk = (name, rows) => { const f = path.join(dir, name); const db = new DatabaseSync(f); db.exec('CREATE TABLE t (x)'); for (let i = 0; i < rows; i++) db.prepare('INSERT INTO t VALUES (?)').run(i); db.close(); return f; };
  const sources = [{ name: 'shuttle', file: mk('a.db', 3) }, { name: 'businesses/pinevalley', file: mk('b.db', 5) }, { name: 'gone', file: path.join(dir, 'missing.db') }];
  return { dir, sources };
}
const rowsIn = (buf, dir) => { const f = path.join(dir, `check-${Math.random()}.db`); fs.writeFileSync(f, buf); const db = new DatabaseSync(f); const n = db.prepare('SELECT COUNT(*) n FROM t').get().n; db.close(); return n; };

test('cloud buckets: every database is copied and sent, signed; problems are reported plainly', async () => {
  const { dir, sources } = setupDbs();
  const store = await fakeStorage();
  const place = { id: 'b1', ...cleanPlace({ kind: 's3', label: 'R2', endpoint: store.endpoint, bucket: 'turas-backups', ...KEY, prefix: 'pc1' }) };
  let list = [place];
  const off = createOffsite({ places: () => list, savePlace: (p) => { list = list.map((x) => (x.id === p.id ? p : x)); }, sources: () => sources, tmpDir: path.join(dir, 'tmp'), now: () => new Date('2026-11-29T07:00:00Z') });
  assert.equal(await off.test(place), true);
  assert.ok(store.files.has('/turas-backups/pc1/connection-test.txt'));
  const [r] = await off.run();
  assert.equal(r.ok, true);
  assert.deepEqual(r.sent.map((x) => x.name), ['shuttle', 'businesses/pinevalley'], 'missing files are skipped');
  assert.equal(list[0].status.ok, true, 'the result is kept on the place');
  const copy = store.files.get('/turas-backups/pc1/2026-11-29/businesses/pinevalley.db');
  assert.equal(rowsIn(copy, dir), 5);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'tmp')), [], 'temporary copies are removed');
  assert.ok(!JSON.stringify(publicPlace(list[0])).includes(KEY.secret_access_key), 'the secret never goes to the page');
  store.srv.close();

  const wrong = await fakeStorage({ secret: 'something-else-entirely-000' });
  await assert.rejects(off.test({ ...place, endpoint: wrong.endpoint }), /secret access key is wrong/);
  wrong.srv.close();
  const no = await fakeStorage({ refuse: 'AccessDenied' });
  await assert.rejects(off.test({ ...place, endpoint: no.endpoint }), /isn't allowed to write/);
  no.srv.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('another drive or folder: copies by date, keeps only the days asked for, and says when the drive is missing', async () => {
  const { dir, sources } = setupDbs();
  const drive = path.join(dir, 'usb'); fs.mkdirSync(drive);
  assert.throws(() => cleanPlace({ kind: 'folder', path: 'relative/path' }), /whole folder path/);
  assert.equal(cleanPlace({ kind: 'folder', path: 'D:\\Backups' }).path, 'D:\\Backups', 'Windows paths are fine');
  let day = new Date('2026-11-01T07:00:00Z');
  let list = [{ id: 'f1', ...cleanPlace({ kind: 'folder', label: 'USB drive', path: drive, keep_days: 3 }) }];
  const off = createOffsite({ places: () => list, savePlace: (p) => { list = list.map((x) => (x.id === p.id ? p : x)); }, sources: () => sources, tmpDir: path.join(dir, 'tmp'), now: () => day });
  await off.test(list[0]);
  const root = path.join(drive, 'Turas Lubtha backups');
  assert.ok(fs.existsSync(path.join(root, 'connection-test.txt')));
  fs.writeFileSync(path.join(root, 'my-notes.txt'), 'not ours');
  for (let d = 1; d <= 6; d++) { day = new Date(`2026-11-0${d}T07:00:00Z`); await off.run(); }
  const days = fs.readdirSync(root).filter((x) => /^\d{4}/.test(x)).sort();
  assert.deepEqual(days, ['2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06'], 'older days are removed');
  assert.ok(fs.existsSync(path.join(root, 'my-notes.txt')), 'other files are left alone');
  assert.equal(rowsIn(fs.readFileSync(path.join(root, '2026-11-06', 'businesses', 'pinevalley.db')), dir), 5);
  list = [{ ...list[0], path: path.join(dir, 'unplugged') }];
  const [r] = await off.run();
  assert.equal(r.ok, false);
  assert.match(r.failed[0].error, /Is the drive plugged in/);
  fs.rmSync(dir, { recursive: true, force: true });
});

// A pretend Dropbox, Google and Microsoft: sign-in (code → tokens), refresh, and uploads.
function fakeClouds() {
  const got = []; const tokens = [];
  const srv = http.createServer((req, res) => {
    const c = []; req.on('data', (d) => c.push(d));
    req.on('end', () => {
      const body = Buffer.concat(c); const u = new URL(req.url, 'http://x');
      const json = (o, s = 200) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (u.pathname.endsWith('/token')) {
        const f = new URLSearchParams(body.toString()); tokens.push(Object.fromEntries(f));
        if (f.get('client_secret') !== 'app-secret-123') return json({ error: 'invalid_client', error_description: 'bad secret' }, 401);
        if (f.get('grant_type') === 'authorization_code') return json({ access_token: 'acc-1', refresh_token: 'ref-1', expires_in: 3600 });
        return json({ access_token: 'acc-2', refresh_token: u.pathname.includes('onedrive') ? 'ref-2' : undefined, expires_in: 3600 });
      }
      if (!/^Bearer acc-/.test(req.headers.authorization || '')) return json({ error: 'no token' }, 401);
      if (u.pathname === '/gdrive/drive/v3/files') return json({ id: 'folder-9' });
      got.push({ path: u.pathname + u.search, headers: req.headers, body });
      json({ ok: true });
    });
  });
  return new Promise((r) => srv.listen(0, () => {
    const b = `http://127.0.0.1:${srv.address().port}`;
    r({ srv, got, tokens, urls: { dropbox_token: `${b}/dropbox/token`, dropbox_upload: `${b}/dropbox/upload`, gdrive_token: `${b}/gdrive/token`, gdrive_api: `${b}/gdrive`, onedrive_token: `${b}/onedrive/token`, onedrive_api: `${b}/onedrive` } });
  }));
}

test('Dropbox, Google Drive and OneDrive: sign in once, then every copy uploads with a fresh token', async () => {
  const { dir, sources } = setupDbs();
  const cloud = await fakeClouds();
  assert.throws(() => cleanPlace({ kind: 'dropbox', client_id: 'abc123', client_secret: '' }), /client secret/);
  let list = ['dropbox', 'gdrive', 'onedrive'].map((kind) => ({ id: kind, ...cleanPlace({ kind, client_id: `${kind}-app-id`, client_secret: 'app-secret-123' }) }));
  const save = (p) => { list = list.map((x) => (x.id === p.id ? p : x)); };
  const off = createOffsite({ places: () => list, savePlace: save, sources: () => sources, tmpDir: path.join(dir, 'tmp'), urls: cloud.urls, now: () => new Date('2026-11-29T07:00:00Z') });

  // Not connected yet: a plain message, nothing sent.
  const before = await off.run();
  assert.ok(before.every((r) => !r.ok && /press Connect/.test(r.failed[0].error)));

  for (const p of list) {
    const url = new URL(off.authUrl(p, { redirectUri: 'https://turaslubtha.com/shuttle/api/server/backup-places/oauth/callback', state: 'st8' }));
    assert.equal(url.searchParams.get('client_id'), `${p.kind}-app-id`);
    assert.equal(url.searchParams.get('state'), 'st8');
    save(await off.finishSignIn(p, { code: 'one-time', redirectUri: 'https://x/cb' }));
  }
  assert.ok(list.every((p) => p.refresh_token === 'ref-1'));
  assert.ok(list.every((p) => publicPlace(p).connected && !JSON.stringify(publicPlace(p)).includes('ref-1')), 'tokens never go to the page');

  list = list.map(({ access, ...p }) => p); // as after a restart: only the refresh token is kept
  const results = await off.run();
  assert.ok(results.every((r) => r.ok), JSON.stringify(results.filter((r) => !r.ok)));
  const dbx = cloud.got.find((g) => g.path === '/dropbox/upload' && /pinevalley/.test(g.headers['dropbox-api-arg']));
  assert.deepEqual(JSON.parse(dbx.headers['dropbox-api-arg']).path, '/2026-11-29/businesses/pinevalley.db');
  assert.equal(rowsIn(dbx.body, dir), 5);
  assert.ok(cloud.got.some((g) => g.path === '/onedrive/me/drive/root:/Turas%20Lubtha%20backups/2026-11-29/businesses/pinevalley.db:/content'));
  const gd = cloud.got.find((g) => g.path.startsWith('/gdrive/upload') && g.body.includes('pinevalley'));
  assert.match(gd.body.toString('latin1'), /"name":"2026-11-29 businesses-pinevalley.db","parents":\["folder-9"\]/);
  assert.equal(list.find((p) => p.kind === 'gdrive').folder_id, 'folder-9', 'the Drive folder is made once and remembered');
  assert.equal(list.find((p) => p.kind === 'onedrive').refresh_token, 'ref-2', 'a new refresh token from Microsoft is kept');

  // A wrong app secret: a plain message.
  list = list.map((p) => ({ ...p, client_secret: 'wrong-secret', access: undefined }));
  const bad = await off.run();
  assert.ok(bad.every((r) => !r.ok && /said no \(401\)/.test(r.failed[0].error)));
  cloud.srv.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
