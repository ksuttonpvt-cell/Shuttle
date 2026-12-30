// Turns off two-step sign-in for one email, on this PC (the shuttle and every business on it).
// For when the owner lost their phone and nobody else can turn it off for them.
//   node scripts/twostep-off.js you@example.com
process.removeAllListeners('warning');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const email = String(process.argv[2] || '').trim();
if (!email.includes('@')) { console.log('Usage: node scripts/twostep-off.js you@example.com'); process.exit(1); }
const home = path.resolve(process.env.DB_FILE || path.join(__dirname, '..', 'data', 'shuttle.db'));
const files = [home];
const bizDir = path.join(path.dirname(home), 'businesses');
if (fs.existsSync(bizDir)) for (const d of fs.readdirSync(bizDir)) { const f = path.join(bizDir, d, 'shuttle.db'); if (fs.existsSync(f)) files.push(f); }
let n = 0;
for (const f of files) {
  try {
    const db = new DatabaseSync(f);
    const r = db.prepare('UPDATE users SET totp_secret = NULL, totp_last = NULL, totp_since = NULL, totp_pending = NULL WHERE lower(email) = lower(?) AND totp_secret IS NOT NULL').run(email);
    n += Number(r.changes); db.close();
  } catch (e) { if (!/no such column/.test(e.message)) console.log(`Skipped ${f}: ${e.message}`); }
}
console.log(n ? `Two-step sign-in is off for ${email} (${n} account${n === 1 ? '' : 's'}). Sign in with just the password, then turn it on again with your new phone.` : `No account with two-step sign-in on was found for ${email}.`);
