// Updates for businesses that run Turas Lúbtha on their own server, without access to the code.
//
// On the owner's server (the one installed with git): every version that runs here is packed into
// a release (a .tar.gz of the code, without the phone app, tests or GitHub files), and signed with
// an Ed25519 key kept in data/directory.db. Licensed servers ask for it:
//   GET /api/releases/key                     the public key (installers pin it)
//   GET /api/releases/latest                  newest release (Authorization: Bearer <license key>)
//   GET /api/releases/download/<commit>       the .tar.gz (same key)
// A license that's switched off gets nothing. Each check records when and which version it runs.
//
// On a licensed server, src/updater.js downloads, checks the hash and signature, and installs it.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');

const KEEP = 3; // releases kept on disk
const EXCLUDE = ['mobile', 'test', '.github', 'REDESIGN.md', 'render.yaml'];
const signedText = (r) => `turas-release|${r.commit}|${r.version}|${r.sha256}|${r.size}`;
const hashKey = (k) => crypto.createHash('sha256').update(String(k)).digest('hex');
const run = (cmd, args, cwd) => new Promise((resolve, reject) =>
  execFile(cmd, args, { cwd, windowsHide: true, timeout: 5 * 60000, maxBuffer: 4 * 1024 * 1024 }, (err, out, errOut) =>
    (err ? reject(new Error(`${cmd} ${args[0]} failed: ${String(errOut || err.message).trim()}`)) : resolve(String(out).trim()))));

// Ed25519 public key as plain base64 (32 bytes), and checking a signature with it.
function rawPublic(keyObject) { return crypto.createPublicKey(keyObject).export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64'); }
function verifyRelease(release, publicKeyB64) {
  try {
    const raw = Buffer.from(String(publicKeyB64 || '').trim(), 'base64'); if (raw.length !== 32) return false;
    const key = crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]), format: 'der', type: 'spki' });
    return crypto.verify(null, Buffer.from(signedText(release)), key, Buffer.from(String(release.signature || ''), 'base64'));
  } catch { return false; }
}

// root: the git checkout. getMeta/setMeta: directory.db. licenses: the license store.
function createReleaseServer({ root, dir, getMeta, setMeta, licenses, log = () => {}, git = (args) => run('git', args, root) }) {
  function signingKey() {
    let saved = null; try { saved = JSON.parse(getMeta('release_signing') || 'null'); } catch { saved = null; }
    if (!saved || !saved.private) {
      const { privateKey } = crypto.generateKeyPairSync('ed25519');
      saved = { private: privateKey.export({ format: 'pem', type: 'pkcs8' }), created_at: new Date().toISOString() };
      setMeta('release_signing', JSON.stringify(saved));
      log('Made the key that signs releases for licensed servers.');
    }
    return crypto.createPrivateKey(saved.private);
  }
  const publicKey = () => rawPublic(signingKey());
  const isGit = () => fs.existsSync(path.join(root, '.git'));
  const manifests = () => {
    try {
      return fs.readdirSync(dir).filter((f) => /^[0-9a-f]{40}\.json$/.test(f))
        .map((f) => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { return null; } })
        .filter((r) => r && fs.existsSync(path.join(dir, `${r.commit}.tar.gz`)))
        .sort((a, b) => String(b.built_at).localeCompare(String(a.built_at)));
    } catch { return []; }
  };
  const latest = () => manifests()[0] || null;
  let building = null;
  // Pack and sign the version that's running here (once per version).
  function build() {
    if (building) return building;
    building = (async () => {
      if (!isGit()) return null;
      const commit = await git(['rev-parse', 'HEAD']);
      if (fs.existsSync(path.join(dir, `${commit}.json`)) && fs.existsSync(path.join(dir, `${commit}.tar.gz`))) return JSON.parse(fs.readFileSync(path.join(dir, `${commit}.json`), 'utf8'));
      fs.mkdirSync(dir, { recursive: true });
      const tmp = path.join(dir, `${commit}.tar.gz.tmp`);
      await git(['archive', '--format=tar.gz', '-o', tmp, 'HEAD', '--', '.', ...EXCLUDE.map((e) => `:(exclude)${e}`)]);
      const buf = fs.readFileSync(tmp);
      let version = '0.0.0'; try { version = JSON.parse(await git(['show', 'HEAD:package.json'])).version || version; } catch { /* keep */ }
      const date = await git(['log', '-1', '--format=%cI']).catch(() => new Date().toISOString());
      const r = { commit, version, date, size: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex'), built_at: new Date().toISOString() };
      r.signature = crypto.sign(null, Buffer.from(signedText(r)), signingKey()).toString('base64');
      fs.renameSync(tmp, path.join(dir, `${commit}.tar.gz`));
      fs.writeFileSync(path.join(dir, `${commit}.json`), JSON.stringify(r, null, 2));
      for (const old of manifests().slice(KEEP)) for (const ext of ['json', 'tar.gz']) fs.rm(path.join(dir, `${old.commit}.${ext}`), { force: true }, () => {});
      log(`Release ${version} (${commit.slice(0, 7)}, ${Math.round(r.size / 1024)} KB) is ready for licensed servers.`);
      return r;
    })().finally(() => { building = null; });
    return building;
  }

  const send = (res, status, body) => { res.statusCode = status; res.setHeader('Content-Type', 'application/json'); res.setHeader('Cache-Control', 'no-store'); res.end(JSON.stringify(body)); };
  const clientIp = (req) => String(req.headers['cf-connecting-ip'] || req.socket.remoteAddress || '').slice(0, 60);
  function licenseOf(req) {
    const m = /^Bearer\s+(\S{10,200})$/i.exec(String(req.headers.authorization || ''));
    return m ? licenses.check(m[1], { ip: clientIp(req), version: String(req.headers['x-turas-version'] || '').slice(0, 60) }) : { error: 'missing' };
  }
  const OURS = /^\/api\/releases\/(key|latest|install\.sh|download\/([0-9a-f]{40}))$/;
  const handles = (req) => OURS.test(String(req.url || '').split('?')[0]);
  function handle(req, res) {
    const m = OURS.exec(String(req.url || '').split('?')[0]);
    if (!['GET', 'HEAD'].includes(req.method)) return send(res, 405, { error: 'Use GET.' });
    if (m[1] === 'key') return send(res, 200, { key: publicKey() });
    if (m[1] === 'install.sh') { // the Linux installer (no secrets in it)
      res.statusCode = 200; res.setHeader('Content-Type', 'text/x-shellscript; charset=utf-8'); res.setHeader('Cache-Control', 'no-cache');
      return fs.createReadStream(path.join(__dirname, '..', 'deploy', 'linux', 'install.sh')).on('error', () => { res.statusCode = 404; res.end('echo "Installer not found."\n'); }).pipe(res);
    }
    const lic = licenseOf(req);
    if (lic.error === 'off') return send(res, 403, { error: 'This license is switched off. Contact Turas Lúbtha.' });
    if (lic.error) return send(res, 401, { error: 'Unknown license key.' });
    const r = latest();
    if (m[1] === 'latest') return send(res, 200, r ? { ...r, url: `/api/releases/download/${r.commit}`, licensed_to: lic.name } : { commit: null });
    const file = path.join(dir, `${m[2]}.tar.gz`);
    if (!fs.existsSync(file)) return send(res, 404, { error: 'That release isn’t here any more. Check for the latest one.' });
    res.statusCode = 200; res.setHeader('Content-Type', 'application/gzip'); res.setHeader('Content-Length', fs.statSync(file).size); res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
  }
  return { build, latest, publicKey, handles, handle, isGit };
}

module.exports = { createReleaseServer, verifyRelease, signedText, hashKey, rawPublic, EXCLUDE };
