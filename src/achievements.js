// Driver achievements: a little fun for drivers. Their own numbers (rides, pick ups, drop offs, miles,
// people helped) and badges for milestones. Only the driver sees theirs. Switched on under
// Settings → Features (it starts off).

// [key, emoji, name, how, test(stats)] in the order they're shown.
const BADGES = [
  ['first', '🚐', 'First ride', 'Finish your first ride', (s) => s.rides >= 1],
  ['rides10', '🔟', '10 rides', 'Finish 10 rides', (s) => s.rides >= 10],
  ['rides50', '⭐', '50 rides', 'Finish 50 rides', (s) => s.rides >= 50],
  ['rides100', '💯', '100 rides', 'Finish 100 rides', (s) => s.rides >= 100],
  ['rides250', '🌟', '250 rides', 'Finish 250 rides', (s) => s.rides >= 250],
  ['rides500', '🏅', '500 rides', 'Finish 500 rides', (s) => s.rides >= 500],
  ['rides1000', '🏆', '1,000 rides', 'Finish 1,000 rides', (s) => s.rides >= 1000],
  ['rides2500', '👑', '2,500 rides', 'Finish 2,500 rides', (s) => s.rides >= 2500],
  ['people100', '🙌', '100 people', 'Help 100 people get where they’re going', (s) => s.people >= 100],
  ['people1000', '🤝', '1,000 people', 'Help 1,000 people get where they’re going', (s) => s.people >= 1000],
  ['miles100', '🛣️', '100 miles', 'Drive 100 miles on shift', (s) => s.miles >= 100],
  ['miles1000', '🗺️', '1,000 miles', 'Drive 1,000 miles on shift', (s) => s.miles >= 1000],
  ['miles5000', '🌎', '5,000 miles', 'Drive 5,000 miles on shift', (s) => s.miles >= 5000],
  ['busyday', '⚡', 'Busy day', 'Finish 20 rides in one day', (s) => s.best_day >= 20],
  ['streak5', '🔥', 'On a roll', 'Drive 5 days in a row', (s) => s.best_streak >= 5],
  ['early', '🌅', 'Early bird', 'Finish 10 rides before 7 AM', (s) => s.early >= 10],
  ['night', '🌙', 'Night owl', 'Finish 10 rides after 8 PM', (s) => s.late >= 10],
  ['spanish', '🗣️', '¡Hola!', 'Finish 10 rides with Spanish-speaking customers', (s) => s.spanish >= 10],
];
// The next goal in each series, with how far along the driver is.
const SERIES = [['rides', [1, 10, 50, 100, 250, 500, 1000, 2500]], ['people', [100, 1000]], ['miles', [100, 1000, 5000]]];

// stats from a driver's finished rides and GPS miles. rides: [{type, passengers, lang, completed_at}], tz: the shuttle's time zone.
function statsOf(rides, miles, tz) {
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });
  const perDay = new Map(); let early = 0; let late = 0; let people = 0; let pickups = 0; let spanish = 0;
  for (const r of rides) {
    const at = r.completed_at ? new Date(r.completed_at) : null;
    people += Math.max(1, Number(r.passengers) || 1);
    if (r.type === 'pickup') pickups++;
    if (r.lang === 'es') spanish++;
    if (!at || Number.isNaN(at.getTime())) continue;
    const p = Object.fromEntries(fmt.formatToParts(at).map((x) => [x.type, x.value]));
    const day = `${p.year}-${p.month}-${p.day}`; const h = Number(p.hour);
    perDay.set(day, (perDay.get(day) || 0) + 1);
    if (h < 7) early++; if (h >= 20) late++;
  }
  const days = [...perDay.keys()].sort();
  let best = 0; let run = 0; let prev = null;
  for (const d of days) {
    run = prev && Date.parse(`${d}T12:00:00Z`) - Date.parse(`${prev}T12:00:00Z`) === 86400000 ? run + 1 : 1;
    best = Math.max(best, run); prev = d;
  }
  return { rides: rides.length, pickups, dropoffs: rides.length - pickups, people, miles: Math.round(miles || 0), days: days.length,
    best_day: Math.max(0, ...perDay.values()), best_streak: best, early, late, spanish };
}
function badgesOf(stats) {
  return BADGES.map(([key, emoji, name, how, ok]) => ({ key, emoji, name, how, earned: !!ok(stats) }));
}
function nextGoals(stats) {
  return SERIES.map(([k, steps]) => { const goal = steps.find((n) => stats[k] < n); return goal ? { what: k, have: stats[k], goal } : null; }).filter(Boolean);
}

function mountAchievements(app, { db, q, requireRole, tz }) {
  db.exec(`CREATE TABLE IF NOT EXISTS achievements_seen (driver_id INTEGER NOT NULL, badge TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (driver_id, badge))`);
  app.get('/api/driver/achievements', requireRole('driver'), (req, res) => {
    const me = req.user.id;
    const rides = q("SELECT type, passengers, lang, completed_at FROM rides WHERE driver_id = ? AND status = 'completed'").all(me);
    const miles = q('SELECT COALESCE(SUM(miles), 0) AS m FROM driver_days WHERE driver_id = ?').get(me).m;
    const stats = statsOf(rides, miles, tz());
    const seen = new Map(q('SELECT badge, at FROM achievements_seen WHERE driver_id = ?').all(me).map((r) => [r.badge, r.at]));
    const nowIso = new Date().toISOString();
    const badges = badgesOf(stats).map((b) => ({ ...b, earned_at: b.earned ? seen.get(b.key) || nowIso : null, new: b.earned && !seen.has(b.key) }));
    // Seeing them once is enough: next time they're not new.
    const mark = q('INSERT OR IGNORE INTO achievements_seen (driver_id, badge, at) VALUES (?, ?, ?)');
    for (const b of badges) if (b.new && req.query.peek !== '1') mark.run(me, b.key, nowIso);
    res.json({ stats, badges, next: nextGoals(stats) });
  });
}

module.exports = { mountAchievements, statsOf, badgesOf, nextGoals, BADGES };
