// A day typed as YYYY-MM-DD (from a link or a form) that really exists: no February 31 or month 13,
// and a year a shuttle could care about. Reports loop day by day, so a year like 9999 once froze
// the whole server while it counted millions of days.
const SHAPE = /^\d{4}-\d{2}-\d{2}$/;
function realDay(d) {
  const s = String(d == null ? '' : d);
  if (!SHAPE.test(s)) return null;
  const y = Number(s.slice(0, 4));
  if (y < 2000 || y > 2100) return null;
  const t = new Date(`${s}T12:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === s ? s : null;
}
// A month typed as YYYY-MM, in the same years.
function realMonth(m) {
  const s = String(m == null ? '' : m);
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(s) && realDay(`${s}-01`) ? s : null;
}
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000);
const MAX_REPORT_DAYS = 366;
module.exports = { realDay, realMonth, daysBetween, MAX_REPORT_DAYS };
