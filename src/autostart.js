// Start with Windows (Shuttle Control → Power): a Task Scheduler task that starts the website
// when the PC turns on, even if nobody signs in, so a Windows Update restart doesn't leave the
// shuttle down. Setting it up needs administrator rights: Windows asks with its usual prompt.
const path = require('node:path');
const { execFile } = require('node:child_process');

const TASK = 'Turas Shuttle';
const supported = process.platform === 'win32';
const run = (file, args, timeout = 120000) => new Promise((resolve) => {
  execFile(file, args, { windowsHide: true, timeout }, (err, stdout, stderr) => resolve({ ok: !err, out: String(stdout || ''), err: String(stderr || (err && err.message) || '') }));
});

// Is the task there? Asked at most every 30 seconds (Shuttle Control checks status often).
let cached = null; let cachedAt = 0;
async function isOn() {
  if (!supported) return false;
  if (cached !== null && Date.now() - cachedAt < 30000) return cached;
  cached = (await run('schtasks.exe', ['/Query', '/TN', TASK], 15000)).ok; cachedAt = Date.now();
  return cached;
}

// Turns it on or off. Opens Windows' "allow this app to make changes?" prompt and waits.
async function set(on, root) {
  if (!supported) throw new Error('Start with Windows is for Windows PCs. On Linux the install script already starts it with the server.');
  const q = (s) => String(s).replace(/'/g, "''"); // inside a PowerShell '…' string
  const user = process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${process.env.USERNAME}` : process.env.USERNAME;
  const inner = `-NoProfile -ExecutionPolicy Bypass -File "${path.join(__dirname, 'autostart.ps1')}" -Mode ${on ? 'on' : 'off'} -Root "${root}" -User "${user}"`;
  const r = await run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command',
    `try { $p = Start-Process powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '${q(inner)}'; exit $p.ExitCode } catch { Write-Error $_; exit 5 }`]);
  cached = null;
  const now = await isOn();
  if (now === on) return now;
  if (/cancel/i.test(r.err)) throw new Error('Windows asked for permission and it was not given. Press the button again and choose Yes.');
  throw new Error(`Windows did not ${on ? 'set it up' : 'remove it'}. ${r.err.split('\n')[0] || 'Try again.'}`.trim());
}

module.exports = { supported, isOn, set, TASK };
