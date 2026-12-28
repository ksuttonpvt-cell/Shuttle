// How long the Node.js on this PC still gets security updates (nodejs.org's release schedule).
// Shown on Server → At a glance, so the owner knows when to install a newer one.
const ENDS = { 18: '2025-04-30', 20: '2026-04-30', 22: '2027-04-30', 24: '2028-04-30', 26: '2029-04-30' };
const NEXT = 24; // the version to install (long-term support)
const SOON_DAYS = 150; // about five months ahead: a gentle heads-up, not an alarm

function nodeSupport(version = process.versions.node, now = new Date()) {
  const major = Number(String(version).replace(/^v/, '').split('.')[0]);
  const ends = ENDS[major];
  const install = `Install Node ${Math.max(NEXT, major + 2)} LTS from nodejs.org, then restart the shuttle.`;
  if (!ends) return { major, ends: null, ok: null, note: `Node ${major}. Check nodejs.org for how long it gets security updates.` };
  const left = Math.ceil((new Date(`${ends}T00:00:00Z`) - now) / 86400000);
  const day = new Date(`${ends}T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  if (left <= 0) return { major, ends, ok: false, note: `Node ${major} stopped getting security updates on ${day}. ${install}` };
  if (left <= SOON_DAYS) return { major, ends, ok: null, note: `Node ${major} gets security updates until ${day} (${left} days). ${install}` };
  return { major, ends, ok: true, note: `Node ${major}: security updates until ${day}.` };
}

module.exports = { nodeSupport };
