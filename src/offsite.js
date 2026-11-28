// Backup copies away from this PC's own backups folder: after the nightly backup, a fresh copy of
// every database (this shuttle, the businesses directory and each business) goes to every place
// the owner turned on, so a dead PC or disk doesn't take the data with it.
//
// Kinds of place:
//   folder   another drive or a network folder (USB drive, second disk, NAS). Keeps `keep_days`.
//   s3       any S3-style bucket: Cloudflare R2, Backblaze B2, iDrive e2, Wasabi, Amazon S3…
//            Signed with AWS Signature Version 4 (done here, no extra packages).
//   dropbox, gdrive, onedrive   the owner signs in once (OAuth); a refresh token is kept.
// Files are named <date>/<name>.db (Google Drive: "<date> <name>.db" in one folder).
// Old copies in buckets are removed by the bucket's own rule; in Dropbox, Drive and OneDrive
// by hand (databases are small: a year of copies is usually well under a gigabyte).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();
// RFC 3986 encoding, as Signature Version 4 wants it.
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const amzDate = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

// Signs a request. headers: lower-case names, must include host. Returns the Authorization value.
function signV4({ method, path: p, query = '', headers, payloadHash, accessKeyId, secretAccessKey, region, service = 's3', date }) {
  const day = date.slice(0, 8);
  const names = Object.keys(headers).map((h) => h.toLowerCase()).sort();
  const canonical = [
    method, p, query,
    names.map((h) => `${h}:${String(headers[h]).trim().replace(/\s+/g, ' ')}\n`).join(''),
    names.join(';'), payloadHash,
  ].join('\n');
  const scope = `${day}/${region}/${service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', date, scope, sha256(canonical)].join('\n');
  let key = hmac(`AWS4${secretAccessKey}`, day);
  for (const part of [region, service, 'aws4_request']) key = hmac(key, part);
  const signature = crypto.createHmac('sha256', key).update(toSign).digest('hex');
  return `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`;
}

// Checks and tidies what the owner typed in. Throws with a plain message when something's off.
function cleanConfig(c) {
  const out = {
    endpoint: String(c.endpoint || '').trim().replace(/\/+$/, ''),
    bucket: String(c.bucket || '').trim(),
    region: String(c.region || '').trim() || 'auto',
    access_key_id: String(c.access_key_id || '').trim(),
    secret_access_key: String(c.secret_access_key || '').trim(),
    prefix: String(c.prefix || '').trim().replace(/^\/+/, ''),
  };
  let u;
  try { u = new URL(out.endpoint); } catch { throw new Error('The endpoint should be a web address, like https://<account id>.r2.cloudflarestorage.com'); }
  if (u.protocol !== 'https:' && !/^(127\.0\.0\.1|localhost)$/.test(u.hostname)) throw new Error('The endpoint must start with https://');
  if (u.pathname !== '/' && u.pathname !== '') throw new Error('Put only the endpoint (no bucket or folder after it). The bucket has its own box.');
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(out.bucket)) throw new Error('Bucket names are 3 to 63 lower-case letters, numbers, dots or dashes.');
  if (!/^[A-Za-z0-9]{8,128}$/.test(out.access_key_id)) throw new Error('That access key ID doesn\'t look right.');
  if (out.secret_access_key.length < 16 || out.secret_access_key.length > 256 || /\s/.test(out.secret_access_key)) throw new Error('That secret access key doesn\'t look right.');
  if (!/^[a-z0-9-]{2,30}$/.test(out.region)) throw new Error('The region should look like auto or us-east-1.');
  if (out.prefix && !/^[A-Za-z0-9._/-]{1,100}$/.test(out.prefix)) throw new Error('The folder can use letters, numbers, dots, dashes and slashes.');
  if (out.prefix && !out.prefix.endsWith('/')) out.prefix += '/';
  return out;
}

// Ready-made bucket choices for the setup form (endpoint pattern, region, note).
const S3_PRESETS = [
  { id: 'r2', name: 'Cloudflare R2', price: '10 GB free, then $0.015 per GB a month', endpoint: 'https://<account id>.r2.cloudflarestorage.com', region: 'auto',
    how: 'Cloudflare → R2 → Create bucket. Then Manage API tokens → Create API token with Object Read & Write for that bucket.' },
  { id: 'b2', name: 'Backblaze B2', price: '10 GB free, then $6 per TB a month', endpoint: 'https://s3.<region>.backblazeb2.com', region: 'us-west-004',
    how: 'Backblaze → B2 → Create a Bucket (private). Then Application Keys → Add a New Application Key for that bucket. The endpoint is shown on the bucket.' },
  { id: 'idrive', name: 'iDrive e2', price: '10 GB free, then about $4 per TB a month', endpoint: 'https://<your endpoint>.idrivee2.com', region: 'us-east-1',
    how: 'iDrive e2 → Buckets → Create bucket. Then Access Keys → Create access key for that bucket.' },
  { id: 'wasabi', name: 'Wasabi', price: 'About $7 per TB a month (1 TB minimum)', endpoint: 'https://s3.<region>.wasabisys.com', region: 'us-east-1',
    how: 'Wasabi → Buckets → Create bucket. Then Access Keys → Create new access key.' },
  { id: 'aws', name: 'Amazon S3', price: 'About $23 per TB a month', endpoint: 'https://s3.<region>.amazonaws.com', region: 'us-east-1',
    how: 'AWS → S3 → Create bucket. Then IAM → a user with PutObject on that bucket → Security credentials → Create access key.' },
  { id: 'other', name: 'Another S3-style service', price: '', endpoint: 'https://…', region: 'us-east-1', how: 'Use the endpoint, bucket and keys your provider gives you.' },
];

// Sign-in clouds: where to send the owner, where to swap the code for tokens, and how to upload.
const OAUTH = {
  dropbox: {
    name: 'Dropbox', price: '2 GB free; Plus 2 TB about $12 a month',
    how: 'dropbox.com/developers/apps → Create app → Scoped access, App folder. Permissions: files.content.write. Settings: add the Redirect URI below, then copy the App key and App secret.',
    auth: 'https://www.dropbox.com/oauth2/authorize', token: 'https://api.dropboxapi.com/oauth2/token',
    authParams: { token_access_type: 'offline' },
  },
  gdrive: {
    name: 'Google Drive', price: '15 GB free; 100 GB about $2 a month',
    how: 'console.cloud.google.com → new project → APIs & Services: enable Google Drive API → OAuth consent screen (External, add yourself as a test user) → Credentials → Create OAuth client ID (Web application) with the Redirect URI below. Copy the Client ID and Client secret.',
    auth: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token',
    authParams: { scope: 'https://www.googleapis.com/auth/drive.file', access_type: 'offline', prompt: 'consent' },
  },
  onedrive: {
    name: 'OneDrive', price: '5 GB free; 100 GB about $2 a month',
    how: 'portal.azure.com → App registrations → New registration (any personal or work account) with a Web Redirect URI below → Certificates & secrets → New client secret. Copy the Application (client) ID and the secret value.',
    auth: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize', token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    authParams: { scope: 'Files.ReadWrite offline_access', response_mode: 'query' },
  },
};
const KINDS = ['folder', 's3', 'dropbox', 'gdrive', 'onedrive'];
const KIND_NAMES = { folder: 'Drive or folder', s3: 'Cloud bucket', dropbox: 'Dropbox', gdrive: 'Google Drive', onedrive: 'OneDrive' };

const ROOT_FOLDER = 'Turas Lubtha backups';
const flat = (name) => name.replace(/\//g, '-');

// Checks what the owner typed for a place. Secrets left blank keep the saved ones (old).
function cleanPlace(input, old = {}) {
  const kind = String(input.kind || old.kind || '');
  if (!KINDS.includes(kind)) throw new Error('Pick a kind of place.');
  const label = String(input.label ?? old.label ?? '').trim().slice(0, 60) || KIND_NAMES[kind];
  const base = { kind, label, enabled: input.enabled === undefined ? old.enabled !== false : !!input.enabled };
  if (kind === 'folder') {
    const dir = String(input.path ?? old.path ?? '').trim();
    if (!dir || !(path.isAbsolute(dir) || path.win32.isAbsolute(dir))) throw new Error('Type the whole folder path, like D:\\Backups or \\\\NAS\\backups.');
    const keep = Math.round(Number(input.keep_days ?? old.keep_days ?? 30));
    if (!(keep >= 1 && keep <= 3650)) throw new Error('Keep between 1 and 3650 days.');
    return { ...base, path: dir, keep_days: keep };
  }
  if (kind === 's3') {
    const c = cleanConfig({ ...input, secret_access_key: input.secret_access_key || old.secret_access_key, region: input.region ?? old.region, prefix: input.prefix ?? old.prefix });
    return { ...base, preset: String(input.preset || old.preset || 'other').slice(0, 20), ...c };
  }
  const client_id = String(input.client_id ?? old.client_id ?? '').trim();
  const client_secret = String(input.client_secret || old.client_secret || '').trim();
  if (!/^[\w.\-]{6,200}$/.test(client_id)) throw new Error('Paste the app\'s client ID (app key).');
  if (client_secret.length < 6 || client_secret.length > 300 || /\s/.test(client_secret)) throw new Error('Paste the app\'s client secret.');
  // Changing the app means signing in again.
  const same = client_id === old.client_id;
  return { ...base, client_id, client_secret, refresh_token: same ? old.refresh_token || '' : '', folder_id: same ? old.folder_id || '' : '', account: same ? old.account || '' : '' };
}

// What the Server page may see of a place (never a secret or token).
function publicPlace(p) {
  const out = { id: p.id, kind: p.kind, kind_name: KIND_NAMES[p.kind], label: p.label, enabled: p.enabled !== false, status: p.status || null };
  if (p.kind === 'folder') Object.assign(out, { path: p.path, keep_days: p.keep_days, where: p.path });
  if (p.kind === 's3') {
    Object.assign(out, { preset: p.preset, endpoint: p.endpoint, bucket: p.bucket, region: p.region, prefix: p.prefix, access_key_id: p.access_key_id, has_secret: !!p.secret_access_key });
    try { out.where = `${p.bucket} at ${new URL(p.endpoint).host}`; } catch { out.where = p.bucket; }
  }
  if (OAUTH[p.kind]) Object.assign(out, { client_id: p.client_id, has_secret: !!p.client_secret, connected: !!p.refresh_token, account: p.account || '', where: p.account || '' });
  return out;
}

// places: () => [place]; savePlace(place): stores changes (new tokens, status).
// sources(): [{ name, file }]. urls: test overrides for the sign-in clouds' addresses.
function createOffsite({ places, savePlace = () => {}, sources, tmpDir, fetchImpl = fetch, log = () => {}, now = () => new Date(), urls = {} }) {
  let running = null;
  const U = (k, d) => urls[k] || d;

  async function call(url, opts, what) {
    let res;
    try { res = await fetchImpl(url, { ...opts, signal: AbortSignal.timeout(10 * 60000) }); }
    catch (e) { throw new Error(`Couldn't reach ${what}: ${e.cause?.code || e.message}`); }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      let msg = '';
      try { const j = JSON.parse(text); msg = j.error_description || j.error_summary || (j.error && (j.error.message || j.error)) || ''; } catch { msg = text.slice(0, 160); }
      const e = new Error(`${what} said no (${res.status})${msg ? `: ${String(msg).slice(0, 200)}` : ''}.`); e.status = res.status; throw e;
    }
    return res;
  }

  // ---------- S3-style buckets ----------
  async function s3Put(cfg, key, body, contentType = 'application/octet-stream') {
    const u = new URL(cfg.endpoint);
    const p = `/${enc(cfg.bucket)}/${key.split('/').map(enc).join('/')}`;
    const date = amzDate(now());
    const payloadHash = sha256(body);
    const headers = { host: u.host, 'content-type': contentType, 'x-amz-content-sha256': payloadHash, 'x-amz-date': date };
    const authorization = signV4({ method: 'PUT', path: p, headers, payloadHash, accessKeyId: cfg.access_key_id, secretAccessKey: cfg.secret_access_key, region: cfg.region, date });
    const { host, ...send } = headers; // fetch sets Host itself
    let res;
    try {
      res = await fetchImpl(`${u.origin}${p}`, { method: 'PUT', headers: { ...send, authorization }, body, signal: AbortSignal.timeout(10 * 60000) });
    } catch (e) {
      throw new Error(`Couldn't reach ${u.host}: ${e.cause?.code || e.message}`);
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const code = (/<Code>([^<]+)<\/Code>/.exec(text) || [])[1];
      const why = { AccessDenied: 'the key isn\'t allowed to write to this bucket', NoSuchBucket: 'there\'s no bucket with that name', SignatureDoesNotMatch: 'the secret access key is wrong', InvalidAccessKeyId: 'the access key ID is wrong' }[code];
      throw new Error(`The storage said no (${res.status}${code ? ` ${code}` : ''})${why ? `: ${why}` : ''}.`);
    }
  }

  // ---------- another drive or folder ----------
  function folderRoot(p) { return path.join(p.path, ROOT_FOLDER); }
  function folderPut(p, rel, body) {
    if (!fs.existsSync(p.path)) throw new Error(`Can't find ${p.path}. Is the drive plugged in (or the network folder reachable)?`);
    const file = path.join(folderRoot(p), ...rel.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.part`;
    fs.writeFileSync(tmp, body); fs.renameSync(tmp, file);
  }
  // Removes dated folders older than keep_days (only our own YYYY-MM-DD folders).
  function folderPrune(p) {
    const root = folderRoot(p);
    if (!fs.existsSync(root)) return 0;
    const cutoff = new Date(now().getTime() - p.keep_days * 86400000).toISOString().slice(0, 10);
    let n = 0;
    for (const d of fs.readdirSync(root)) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(d) && d < cutoff) { fs.rmSync(path.join(root, d), { recursive: true, force: true }); n++; }
    }
    return n;
  }

  // ---------- sign-in clouds ----------
  function authUrl(p, { redirectUri, state }) {
    const o = OAUTH[p.kind];
    const q = new URLSearchParams({ client_id: p.client_id, redirect_uri: redirectUri, response_type: 'code', state, ...o.authParams });
    return `${U(`${p.kind}_auth`, o.auth)}?${q}`;
  }
  async function tokenRequest(p, params) {
    const o = OAUTH[p.kind];
    const body = new URLSearchParams({ client_id: p.client_id, client_secret: p.client_secret, ...params });
    if (p.kind === 'onedrive') body.set('scope', o.authParams.scope);
    const res = await call(U(`${p.kind}_token`, o.token), { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body }, o.name);
    return res.json();
  }
  // After the owner signs in: swap the one-time code for a refresh token.
  async function finishSignIn(p, { code, redirectUri }) {
    const t = await tokenRequest(p, { grant_type: 'authorization_code', code, redirect_uri: redirectUri });
    if (!t.refresh_token) throw new Error(`${OAUTH[p.kind].name} didn't give a lasting sign-in. Remove the app's access in your account settings and connect again.`);
    return { ...p, refresh_token: t.refresh_token, access: { token: t.access_token, until: Date.now() + ((t.expires_in || 3600) - 120) * 1000 } };
  }
  // A fresh access token (tokens last about an hour). OneDrive hands out a new refresh token too.
  async function accessToken(p) {
    if (p.access && p.access.until > Date.now()) return p.access.token;
    if (!p.refresh_token) throw new Error(`Not connected yet: press Connect and sign in to ${OAUTH[p.kind].name}.`);
    let t;
    try { t = await tokenRequest(p, { grant_type: 'refresh_token', refresh_token: p.refresh_token }); }
    catch (e) { if (e.status === 400 || e.status === 401) { e.message += ' Press Connect to sign in again.'; } throw e; }
    if (t.refresh_token && t.refresh_token !== p.refresh_token) { p.refresh_token = t.refresh_token; savePlace(p); }
    p.access = { token: t.access_token, until: Date.now() + ((t.expires_in || 3600) - 120) * 1000 };
    return t.access_token;
  }
  async function cloudPut(p, rel, body, contentType = 'application/octet-stream') {
    const token = await accessToken(p);
    const auth = { authorization: `Bearer ${token}` };
    if (p.kind === 'dropbox') {
      const arg = JSON.stringify({ path: `/${rel}`, mode: 'overwrite', mute: true }).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
      await call(U('dropbox_upload', 'https://content.dropboxapi.com/2/files/upload'), { method: 'POST', headers: { ...auth, 'content-type': 'application/octet-stream', 'dropbox-api-arg': arg }, body }, 'Dropbox');
      return;
    }
    if (p.kind === 'onedrive') {
      const where = [ROOT_FOLDER, ...rel.split('/')].map(encodeURIComponent).join('/');
      await call(`${U('onedrive_api', 'https://graph.microsoft.com/v1.0')}/me/drive/root:/${where}:/content`, { method: 'PUT', headers: { ...auth, 'content-type': contentType }, body }, 'OneDrive');
      return;
    }
    // Google Drive: one folder of our own; files named "<date> <name>.db".
    const api = U('gdrive_api', 'https://www.googleapis.com');
    if (!p.folder_id) {
      const r = await call(`${api}/drive/v3/files`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ name: ROOT_FOLDER, mimeType: 'application/vnd.google-apps.folder' }) }, 'Google Drive');
      p.folder_id = (await r.json()).id; savePlace(p);
    }
    const boundary = `tl${crypto.randomBytes(12).toString('hex')}`;
    const meta = JSON.stringify({ name: flat(rel).replace(/^(\d{4}-\d{2}-\d{2})-/, '$1 '), parents: [p.folder_id] });
    const multipart = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: ${contentType}\r\n\r\n`),
      body, Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    await call(`${api}/upload/drive/v3/files?uploadType=multipart`, { method: 'POST', headers: { ...auth, 'content-type': `multipart/related; boundary=${boundary}` }, body: multipart }, 'Google Drive');
  }

  // Sends one file to one place. rel: "<date>/<name>.db".
  async function put(p, rel, body, contentType) {
    if (p.kind === 'folder') return folderPut(p, rel, body);
    if (p.kind === 's3') return s3Put(p, `${p.prefix || ''}${rel}`, body, contentType);
    return cloudPut(p, rel, body, contentType);
  }
  // A small file, to check a place works.
  async function test(p) {
    await put(p, 'connection-test.txt', Buffer.from(`Turas Lúbtha backup test, ${now().toISOString()}\n`), 'text/plain; charset=utf-8');
    return true;
  }

  // Copies every database once, then sends the copies to every place that's turned on.
  async function runOnce({ only = null } = {}) {
    const list = places().filter((p) => (only ? p.id === only : p.enabled !== false));
    if (!list.length) return [];
    const started = now();
    const day = started.toISOString().slice(0, 10);
    fs.mkdirSync(tmpDir, { recursive: true });
    const copies = []; const copyFailed = [];
    for (const s of sources()) {
      if (!s.file || !fs.existsSync(s.file)) continue;
      const tmp = path.join(tmpDir, `offsite-${process.pid}-${Date.now()}-${copies.length}.db`);
      try {
        // A consistent copy, made while the site keeps running.
        const db = new DatabaseSync(s.file, { readOnly: true });
        try { db.prepare('VACUUM INTO ?').run(tmp); } finally { db.close(); }
        copies.push({ name: s.name, body: fs.readFileSync(tmp) });
      } catch (e) {
        copyFailed.push({ name: s.name, error: `Couldn't copy it: ${e.message}` });
      } finally {
        fs.rmSync(tmp, { force: true });
      }
    }
    const results = [];
    for (const p of list) {
      const sent = []; const failed = [...copyFailed];
      for (const c of copies) {
        try { await put(p, `${day}/${c.name}.db`, c.body); sent.push({ name: c.name, size: c.body.length }); }
        catch (e) { failed.push({ name: c.name, error: e.message }); if (/Can't find|Not connected|sign in again|Couldn't reach/.test(e.message)) break; } // no point trying the rest
      }
      let pruned = 0;
      if (p.kind === 'folder' && sent.length) { try { pruned = folderPrune(p); } catch { /* next time */ } }
      const status = { at: started.toISOString(), ok: !failed.length && sent.length > 0, sent, failed, bytes: sent.reduce((n, x) => n + x.size, 0), pruned };
      p.status = status; savePlace(p);
      if (failed.length) log(`Backup copy to ${p.label}: ${failed.length} of ${failed.length + sent.length} failed. ${failed[0].name}: ${failed[0].error}`, 'error');
      else log(`Backup copy sent to ${p.label}: ${sent.length} database${sent.length === 1 ? '' : 's'} (${Math.round(status.bytes / 1024)} KB).`);
      results.push({ id: p.id, label: p.label, ...status });
    }
    return results;
  }
  // One run at a time.
  function run(opts) {
    if (!running) running = runOnce(opts).finally(() => { running = null; });
    return running;
  }

  return { run, test, put, authUrl, finishSignIn, get busy() { return !!running; } };
}

module.exports = { createOffsite, cleanConfig, cleanPlace, publicPlace, signV4, amzDate, S3_PRESETS, OAUTH, KINDS, KIND_NAMES, ROOT_FOLDER };
