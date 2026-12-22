// Health emails for the owner: something on this PC needs a look (a backup that's late or didn't
// pass its check, a backup copy that didn't arrive, a nearly full disk, updates that stopped working,
// lots of errors). Each problem is emailed once, again after 3 days if it's still there, and
// forgotten once it's fixed.
const HOUR = 3600000; const DAY = 24 * HOUR;
const AGAIN_AFTER = 3 * DAY;

// What's wrong right now. `s` is a snapshot; everything in it is optional.
function problems(s, at = Date.now()) {
  const out = [];
  const when = (iso) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', ...(s.tz ? { timeZone: s.tz } : {}) });
  if (s.backupTime) {
    const last = s.lastDaily ? Date.parse(s.lastDaily) : NaN;
    if (!(last > at - 36 * HOUR)) out.push({ key: 'backup-late', title: 'No nightly backup', detail: s.lastDaily ? `The last nightly backup was ${when(s.lastDaily)}. They're set for ${s.backupTime} each night.` : `Nightly backups are set for ${s.backupTime}, but none has been made yet.`, where: 'backups' });
  }
  if (s.backupCheck && s.backupCheck.ok === false) out.push({ key: `backup-check:${s.backupCheck.at || ''}`, title: 'A backup didn’t pass its monthly check', detail: s.backupCheck.error || 'It wouldn’t open.', where: 'backups' });
  for (const p of s.places || []) {
    if (p.enabled === false || !p.status || p.status.ok !== false) continue;
    const f = (p.status.failed || [])[0];
    out.push({ key: `copy:${p.id}`, title: `Backup copies aren’t reaching ${p.label || 'a place'}`, detail: `${when(p.status.at)}: ${f ? `${f.name}: ${f.error}` : 'nothing was sent'}`, where: 'backups' });
  }
  if (s.disk && s.disk.total_mb > 0 && (s.disk.free_mb < 2048 || s.disk.free_mb / s.disk.total_mb < 0.05)) {
    out.push({ key: 'disk', title: 'The disk is nearly full', detail: `${(s.disk.free_mb / 1024).toFixed(1)} GB free of ${Math.round(s.disk.total_mb / 1024)} GB. Backups and updates need room.`, where: 'backups' });
  }
  if (s.updater && s.updater.enabled && s.updater.lastError) out.push({ key: 'update', title: 'Updates aren’t working', detail: String(s.updater.lastError).slice(0, 300), where: 'updates' });
  if (s.errorsLastHour >= 20) out.push({ key: 'errors', title: 'Lots of errors in the last hour', detail: `${s.errorsLastHour} errors were logged.${s.lastError ? ` The latest: ${String(s.lastError).slice(0, 200)}` : ''}`, where: 'log' });
  return out;
}

// Which problems to email now, and what to remember. sent: { key: iso when emailed }.
function due(list, sent = {}, at = Date.now()) {
  const keep = {}; const now = [];
  for (const p of list) {
    const was = sent[p.key];
    if (was && Date.parse(was) > at - AGAIN_AFTER) keep[p.key] = was;
    else { now.push(p); keep[p.key] = new Date(at).toISOString(); }
  }
  return { now, sent: keep }; // keys that were fixed drop out
}

const WHERE = { backups: 'Server → Backups', updates: 'Server → Updates', log: 'Server → Reports & log' };
function email(list, { link = '', all = list } = {}) {
  const more = all.filter((p) => !list.includes(p));
  return {
    subject: list.length === 1 ? `Your shuttle server: ${list[0].title.toLowerCase()}` : `Your shuttle server: ${list.length} things need a look`,
    text: [
      'Something on the PC that runs your shuttle needs a look:', '',
      ...list.flatMap((p) => [`• ${p.title}`, `  ${p.detail}`, `  See ${WHERE[p.where] || 'the Server page'}.`, '']),
      ...(more.length ? [`Still there from before: ${more.map((p) => p.title.toLowerCase()).join('; ')}.`, ''] : []),
      ...(link ? [link, ''] : []),
      'You get one email per problem (again after 3 days if it’s still there). Turn these off on Server → Backups.',
      'Turas Lúbtha',
    ].join('\n'),
  };
}

module.exports = { problems, due, email, AGAIN_AFTER };
