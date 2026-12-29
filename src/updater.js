// Automatic updates: every few minutes, check for a new version, install it and restart.
// start-shuttle.bat (or the Linux service) starts the app again right away.
//  - Installed with git (the owner's server): new changes on GitHub's `main` (git pull).
//  - Installed with a license (a business's own server, no access to the code): the newest signed
//    release from Turas Lúbtha (TURAS_UPDATE_URL, TURAS_LICENSE_KEY, TURAS_RELEASE_KEY in .env).
//    The download's hash and Ed25519 signature are checked, the current code is saved to
//    data/update-backup.tar.gz (put back automatically if the new version won't run), then the
//    new files are copied in. data/, .env and node_modules are never touched.
const fs = require('node:fs');
const path = require('node:path');
const { exec, execFile } = require('node:child_process');
const crypto = require('node:crypto');
const rollback = require('./rollback');
const { verifyRelease } = require('./releases');
const tar = (args) => new Promise((resolve, reject) => execFile('tar', args, { windowsHide: true, timeout: 5 * 60000 }, done('tar', resolve, reject)));
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const fileHash = (f) => { try { return crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex'); } catch { return ''; } };

const RESTART_CODE = 75;

function done(label, resolve, reject) {
  return (err, stdout, stderr) => {
    if (err) {
      const why = err.killed ? 'it took too long and was stopped' : String(stderr || err.message).trim();
      err.message = `${label} failed: ${why}`;
      if (/could not read (Username|Password)|terminal prompts disabled|Authentication failed|Permission denied \(publickey|Cannot prompt because user interactivity has been disabled/i.test(why)) err.message = 'GitHub wants a sign-in before it hands over the update. The project is private and this copy has no working key.';
      reject(err);
    }
    else resolve(String(stdout).trim());
  };
}
// git is run directly (no shell), so nothing in its arguments is treated as shell syntax.
// It never waits for someone to sign in: nobody is there to do it, so it fails and says why.
const git = (cwd, ...args) => new Promise((resolve, reject) =>
  execFile('git', args, { cwd, windowsHide: true, timeout: 2 * 60000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' } }, done(`git ${args[0]}`, resolve, reject)));
// npm is a .cmd script on Windows, so it needs a shell.
const npm = (cwd, cmd) => new Promise((resolve, reject) =>
  exec(`npm ${cmd}`, { cwd, windowsHide: true, timeout: 5 * 60000 }, done('npm install', resolve, reject)));

function createUpdater({
  cwd = path.join(__dirname, '..'),
  branch = 'main',
  enabled = process.env.AUTO_UPDATE !== '0',
  minutes = Number(process.env.UPDATE_CHECK_MINUTES) || 5,
  restart = () => process.exit(RESTART_CODE),
  installPackages = (dir) => npm(dir, 'install --omit=dev --no-audit --no-fund'),
  log = (...a) => console.log(new Date().toLocaleString(), '[updates]', ...a),
  dataDir = path.join(cwd, 'data'),
  // Shuttle Control is watching: it undoes an update that keeps the website from running.
  watched = process.env.SHUTTLE_SUPERVISED === '1',
  // Licensed installs (no git): where releases come from, the license key, and the key releases are signed with.
  updateUrl = process.env.TURAS_UPDATE_URL || '', license = process.env.TURAS_LICENSE_KEY || '', releaseKey = process.env.TURAS_RELEASE_KEY || '',
  fetchImpl = (...a) => fetch(...a),
} = {}) {
  const isGit = fs.existsSync(path.join(cwd, '.git'));
  const mode = isGit ? 'git' : (updateUrl && license ? 'release' : null);
  const releaseFile = path.join(dataDir, 'release.json');
  const state = {
    enabled: enabled && !!mode, mode,
    reason: !mode ? 'Not installed with git or a Turas Lúbtha license, so updates must be done by hand.' : !enabled ? 'Turned off (AUTO_UPDATE=0).' : null,
    version: null, versionDate: null, lastCheck: null, lastError: null, checking: false,
    undone: rollback.lastUndo(dataDir), // the last update that was undone automatically
  };
  let failedTarget = null; let timer = null;

  async function readVersion() {
    if (mode === 'release') { const r = readJson(releaseFile); if (r) { state.version = String(r.commit || '').slice(0, 7); state.versionDate = r.date || r.installed_at; state.versionName = r.version; } return; }
    if (!isGit) return;
    try {
      const [hash, date] = (await git(cwd, 'log', '-1', '--format=%h|%cI')).split('|');
      state.version = hash; state.versionDate = date;
    } catch { /* ignore */ }
  }

  // A licensed install: the newest signed release from Turas Lúbtha.
  async function checkRelease() {
    const base = updateUrl.replace(/\/+$/, '');
    const headers = { Authorization: `Bearer ${license}`, 'X-Turas-Version': (readJson(releaseFile) || {}).version || '' };
    const res = await fetchImpl(`${base}/api/releases/latest`, { headers, signal: AbortSignal.timeout(30000) });
    const info = await res.json().catch(() => ({}));
    state.lastCheck = new Date().toISOString();
    if (!res.ok) throw new Error(info.error || `Turas Lúbtha answered ${res.status}`);
    const local = (readJson(releaseFile) || {}).commit || null;
    if (!info.commit || info.commit === local) { state.lastError = null; return 'up-to-date'; }
    if (info.commit === failedTarget) return 'error';
    state.undone = rollback.lastUndo(dataDir);
    if (state.undone && state.undone.bad === info.commit) {
      state.lastError = `The newest update (${info.version}) was undone automatically because ${state.undone.reason}. The next update will install as usual.`;
      return 'error';
    }
    if (!releaseKey) throw new Error('TURAS_RELEASE_KEY is missing from .env, so updates can’t be checked. Run the installer again or ask Turas Lúbtha.');
    if (!verifyRelease(info, releaseKey)) { failedTarget = info.commit; throw new Error('The new version’s signature doesn’t match Turas Lúbtha’s key, so it wasn’t installed.'); }
    log(`New version found (${info.version}). Downloading...`);
    const dl = await fetchImpl(`${base}${info.url}`, { headers, signal: AbortSignal.timeout(10 * 60000) });
    if (!dl.ok) throw new Error(`Download failed (${dl.status}).`);
    const buf = Buffer.from(await dl.arrayBuffer());
    if (buf.length !== info.size || crypto.createHash('sha256').update(buf).digest('hex') !== info.sha256) { failedTarget = info.commit; throw new Error('The download was damaged (its hash doesn’t match), so it wasn’t installed.'); }
    const work = path.join(dataDir, 'release-work'); fs.rmSync(work, { recursive: true, force: true }); fs.mkdirSync(path.join(work, 'new'), { recursive: true });
    const pack = path.join(work, `${info.commit}.tar.gz`); fs.writeFileSync(pack, buf);
    await tar(['-xzf', pack, '-C', path.join(work, 'new')]);
    if (!fs.existsSync(path.join(work, 'new', 'package.json'))) throw new Error('The download doesn’t look like Turas Lúbtha.');
    // Save the code as it is now (put back if the new version won't run), then copy the new files in.
    const dataRel = path.relative(cwd, dataDir);
    const skip = ['./node_modules', './.env', './.git', ...(dataRel && !dataRel.startsWith('..') ? [`./${dataRel.split(path.sep).join('/')}`] : [])];
    await tar(['-czf', path.join(dataDir, 'update-backup.tar.gz'), ...skip.map((x) => `--exclude=${x}`), '-C', cwd, '.']);
    const pkgBefore = fileHash(path.join(cwd, 'package.json')) + fileHash(path.join(cwd, 'package-lock.json'));
    const prev = readJson(releaseFile);
    if (watched) rollback.markPending(dataDir, { from: (prev && prev.commit) || '0'.repeat(40), to: info.commit, mode: 'release', prev });
    fs.cpSync(path.join(work, 'new'), cwd, { recursive: true, force: true });
    fs.writeFileSync(releaseFile, JSON.stringify({ commit: info.commit, version: info.version, date: info.date, installed_at: new Date().toISOString() }, null, 2));
    fs.rmSync(work, { recursive: true, force: true });
    if (fileHash(path.join(cwd, 'package.json')) + fileHash(path.join(cwd, 'package-lock.json')) !== pkgBefore) { log('Installing new packages...'); await installPackages(cwd); }
    state.lastError = null;
    log(`Version ${info.version} installed. Restarting...`);
    setTimeout(restart, 500);
    return 'updated';
  }

  // Returns 'up-to-date', 'updated' (and restarts), 'skipped' or 'error'.
  async function check() {
    if (!state.enabled || state.checking) return state.checking ? 'busy' : 'skipped';
    state.checking = true;
    if (mode === 'release') {
      try { return await checkRelease(); } catch (e) { state.lastError = e.message; log('Update check failed:', e.message); return 'error'; } finally { state.checking = false; await readVersion(); }
    }
    try {
      await git(cwd, 'fetch', '--quiet', 'origin', branch);
      const local = await git(cwd, 'rev-parse', 'HEAD');
      const remote = await git(cwd, 'rev-parse', `origin/${branch}`);
      state.lastCheck = new Date().toISOString();
      if (local === remote) { state.lastError = null; return 'up-to-date'; }
      if (remote === failedTarget) return 'error'; // Don't retry the same broken update every few minutes.
      // An update that was undone because it broke the website: wait for a newer one.
      state.undone = rollback.lastUndo(dataDir);
      if (state.undone && state.undone.bad === remote) {
        state.lastError = `The newest update (${remote.slice(0, 7)}) was undone automatically because ${state.undone.reason}. The next update will install as usual.`;
        return 'error';
      }
      try { await git(cwd, 'merge-base', '--is-ancestor', 'HEAD', `origin/${branch}`); } catch {
        failedTarget = remote;
        state.lastError = 'This copy has its own changes, so it can\'t update automatically. Run "git status" in the app folder.';
        log(state.lastError); return 'error';
      }
      log(`New version found (${remote.slice(0, 7)}). Downloading...`);
      const changed = await git(cwd, 'diff', '--name-only', 'HEAD', `origin/${branch}`);
      // package-lock.json is generated by npm and can be rewritten locally; never let it block an update.
      await git(cwd, 'checkout', '--', 'package-lock.json').catch(() => {});
      // .env.example is only a sample. If someone typed their settings into it, keep them in .env, then reset it.
      const example = path.join(cwd, '.env.example'); const env = path.join(cwd, '.env');
      if ((await git(cwd, 'status', '--porcelain', '--', '.env.example').catch(() => ''))) {
        if (!fs.existsSync(env)) { fs.copyFileSync(example, env); log('Saved settings from .env.example into .env.'); }
        await git(cwd, 'checkout', '--', '.env.example').catch(() => {});
      }
      if (watched) rollback.markPending(dataDir, { from: local, to: remote });
      try { await git(cwd, 'pull', '--ff-only', '--quiet', 'origin', branch); } catch (e) {
        rollback.clearPending(dataDir);
        failedTarget = remote; state.lastError = e.message; log(e.message); return 'error';
      }
      if (/(^|\n)package(-lock)?\.json$/m.test(changed)) {
        log('Installing new packages...');
        await installPackages(cwd);
      }
      state.lastError = null;
      log('Update installed. Restarting...');
      setTimeout(restart, 500);
      return 'updated';
    } catch (e) {
      state.lastError = e.message; log('Update check failed:', e.message); return 'error';
    } finally {
      state.checking = false;
      await readVersion();
    }
  }

  function start() {
    readVersion();
    if (!state.enabled) { log(state.reason); return; }
    log(`Checking for updates every ${minutes} min.`);
    setTimeout(check, Math.min(30000, minutes * 60000)).unref();
    timer = setInterval(check, minutes * 60000); timer.unref();
  }
  function stop() { clearInterval(timer); }
  // The most recent changes installed on this copy (newest first).
  async function history(n = 15) {
    if (mode === 'release') { const r = readJson(releaseFile); return r ? [{ hash: String(r.commit).slice(0, 7), date: r.date || r.installed_at, subject: `Turas Lúbtha ${r.version}` }] : []; }
    if (!isGit) return [];
    try {
      const out = await git(cwd, 'log', `-${n}`, '--no-merges', '--format=%h|%cI|%s');
      return out.split('\n').filter(Boolean).map((l) => { const [hash, date, ...s] = l.split('|'); return { hash, date, subject: s.join('|') }; });
    } catch { return []; }
  }

  return { state, check, start, stop, readVersion, history };
}

module.exports = { createUpdater, RESTART_CODE };
