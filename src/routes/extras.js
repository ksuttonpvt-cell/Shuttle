// easter eggs (weather, ride milestones), the morning snow warning, and the team's weekly goal
// Part of the shuttle server: mounted from src/app.js with the helpers it uses.
function mountExtras(app, kit) {
  const {
    getSettings, jobsHere, live, localDate, localMidnight, opts, push, q, quietly, requireRole, resting,
    setSetting, tz
  } = kit;

  // ---------- more easter eggs: weather at the place, and ride milestones ----------
  const FUN = ['seasons', 'holidays', 'weather', 'surprises'];
  const funOn = (k) => String(getSettings().fun_extras || '').split(',').includes(k);
  // The weather at the business's address (Open-Meteo, no key needed), looked up at most every 30 minutes.
  let weatherCache = null; let weatherAt = 0; let weatherBusy = null;
  const weatherKind = (code, temp) => {
    if ([71, 73, 75, 77, 85, 86].includes(code)) return 'snow';
    if (code >= 95) return 'storm';
    if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) return 'rain';
    if (temp != null && temp >= 95) return 'hot';
    if (temp != null && temp <= 15) return 'cold';
    return null;
  };
  async function weatherNow() {
    const s = getSettings(); const lat = Number(s.dealer_lat); const lng = Number(s.dealer_lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || (!lat && !lng)) return null;
    if (weatherCache && Date.now() - weatherAt < 30 * 60000 && weatherCache.where === `${lat},${lng}`) return weatherCache;
    if (weatherBusy) return weatherBusy;
    const get = opts.weatherFetch || (async (la, ln) => {
      const r = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${la.toFixed(3)}&longitude=${ln.toFixed(3)}&current=temperature_2m,weather_code,is_day&temperature_unit=fahrenheit`, { signal: AbortSignal.timeout(5000) });
      if (!r.ok) throw new Error(`weather ${r.status}`); return r.json();
    });
    weatherBusy = (async () => {
      try {
        const j = await get(lat, lng); const c = j && j.current ? j.current : {};
        const code = Number(c.weather_code); const temp = Number.isFinite(Number(c.temperature_2m)) ? Math.round(Number(c.temperature_2m)) : null;
        weatherCache = { where: `${lat},${lng}`, code: Number.isFinite(code) ? code : null, temp_f: temp, kind: weatherKind(code, temp) };
      } catch { weatherCache = { where: `${lat},${lng}`, code: null, temp_f: null, kind: null }; }
      weatherAt = Date.now(); weatherBusy = null; return weatherCache;
    })();
    return weatherBusy;
  }
  app.get('/api/fun/weather', requireRole(), async (req, res) => {
    if (!funOn('weather')) return res.json({ weather: null });
    const w = await weatherNow(); res.json({ weather: w ? { kind: w.kind, temp_f: w.temp_f } : null });
  });
  // ---------- snow warning: early in the morning, when snow or ice is forecast for today ----------
  const ICE_CODES = [56, 57, 66, 67]; const SNOW_CODES = [71, 73, 75, 77, 85, 86];
  async function forecastToday() {
    const s = getSettings(); const lat = Number(s.dealer_lat); const lng = Number(s.dealer_lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || (!lat && !lng)) return null;
    const get = opts.forecastFetch || (async (la, ln) => {
      const r = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${la.toFixed(3)}&longitude=${ln.toFixed(3)}&daily=weather_code,snowfall_sum,temperature_2m_min&forecast_days=1&timezone=auto&precipitation_unit=inch&temperature_unit=fahrenheit`, { signal: AbortSignal.timeout(8000) });
      if (!r.ok) throw new Error(`forecast ${r.status}`); return r.json();
    });
    const j = await get(lat, lng); const d = (j && j.daily) || {};
    const code = Number((d.weather_code || [])[0]); const snow = Number((d.snowfall_sum || [])[0]) || 0;
    const kind = ICE_CODES.includes(code) ? 'ice' : (SNOW_CODES.includes(code) || snow >= 0.5) ? 'snow' : null;
    return { kind, inches: Math.round(snow * 10) / 10, low_f: Number.isFinite(Number((d.temperature_2m_min || [])[0])) ? Math.round(Number(d.temperature_2m_min[0])) : null };
  }
  async function snowTick(at = new Date()) {
    if (getSettings().snow_warn !== '1') return null;
    const day = localDate(at.toISOString());
    const h = Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz(), hour: '2-digit', hourCycle: 'h23' }).format(at));
    if (h < 5 || h >= 10 || getSettings().snow_warn_sent === day) return null;
    let f; try { f = await forecastToday(); } catch (e) { console.error(new Date().toLocaleString(), `[weather] Forecast failed: ${e.message}`); return null; }
    setSetting('snow_warn_sent', day);
    if (!f || !f.kind) { setSetting('forecast_today', ''); return null; }
    setSetting('forecast_today', JSON.stringify({ day, ...f }));
    const what = f.kind === 'ice' ? 'Ice is forecast today' : `Snow is forecast today${f.inches >= 0.5 ? ` (about ${f.inches} in)` : ''}`;
    const ids = q("SELECT id FROM users WHERE active = 1 AND role IN ('admin', 'advisor') AND COALESCE(support, 0) = 0").all().map((u) => u.id);
    if (ids.length) quietly(push.notifyUsers(ids, { title: `❄️ ${what}`, body: 'If the roads get slow, you can text today’s riders from Overview: “Snow, breakdown or running late?”', tag: `snow-${day}`, url: '/admin' }));
    console.log(new Date().toLocaleString(), `[weather] ${what}: told ${ids.length} people.`);
    return f;
  }
  app.locals.snowTick = snowTick;
  if (jobsHere) setInterval(() => { if (resting()) return; snowTick().catch(() => {}); }, 600000).unref();
  // Today's forecast for the "message today's riders" bar (only when it's snow or ice, and only today).
  const forecastNote = () => { let f = null; try { f = JSON.parse(getSettings().forecast_today || 'null'); } catch { f = null; } return f && f.day === localDate(new Date().toISOString()) ? f : null; };
  // Ride milestones: the 100th, 250th, 500th, 1,000th finished ride… one celebration on every open staff page.
  const MILESTONES = [100, 250, 500, 1000, 2500, 5000, 10000, 25000, 50000, 100000];
  let milestoneTimer = null;
  function checkMilestone() {
    if (!funOn('surprises')) return null;
    const n = q("SELECT COUNT(*) AS n FROM rides WHERE status = 'completed'").get().n;
    const last = Number(getSettings().milestone_last) || 0;
    const hit = MILESTONES.filter((m) => m <= n && m > last).pop();
    if (!hit) return null;
    setSetting('milestone_last', String(hit));
    if (n - hit > 3) return null; // switched on long after it passed: no party for old news
    live.send('fun', { kind: 'milestone', n: hit });
    return hit;
  }
  app.locals.checkMilestone = checkMilestone;
  // ---------- the team's goal for the week: every finished ride counts toward one number ----------
  const teamGoal = () => { const n = Math.floor(Number(getSettings().team_goal)); return n >= 1 && n <= 100000 ? n : 0; };
  function weekStart(at = new Date()) {
    const today = localDate(at.toISOString());
    const wd = new Date(`${today}T12:00:00Z`).getUTCDay(); // 0 Sunday
    return new Date(Date.parse(`${today}T12:00:00Z`) - ((wd + 6) % 7) * 86400000).toISOString().slice(0, 10);
  }
  function teamGoalState(at = new Date()) {
    const goal = teamGoal(); if (!goal) return null;
    const ws = weekStart(at); const we = new Date(Date.parse(`${ws}T12:00:00Z`) + 7 * 86400000).toISOString().slice(0, 10);
    const done = q("SELECT COUNT(*) AS n FROM rides WHERE status = 'completed' AND completed_at >= ? AND completed_at < ?")
      .get(localMidnight(ws, tz()).toISOString(), localMidnight(we, tz()).toISOString()).n;
    const daysLeft = Math.max(0, Math.round((Date.parse(`${we}T12:00:00Z`) - Date.parse(`${localDate(at.toISOString())}T12:00:00Z`)) / 86400000));
    return { goal, done, week_start: ws, days_left: daysLeft, hit: done >= goal };
  }
  function checkTeamGoal() {
    const st = teamGoalState(); if (!st || !st.hit || getSettings().team_goal_hit === st.week_start) return null;
    setSetting('team_goal_hit', st.week_start);
    live.send('fun', { kind: 'teamgoal', n: st.goal });
    return st.goal;
  }
  app.locals.checkTeamGoal = checkTeamGoal; app.locals.teamGoalState = teamGoalState;
  app.get('/api/team-goal', requireRole(), (req, res) => res.json({ team_goal: teamGoalState() }));
  function afterRidesChanged() {
    if (milestoneTimer || (!funOn('surprises') && !teamGoal())) return;
    milestoneTimer = setTimeout(() => { milestoneTimer = null; try { checkMilestone(); } catch { /* never mind */ } try { checkTeamGoal(); } catch { /* never mind */ } }, 1500); milestoneTimer.unref?.();
  }

  return { afterRidesChanged, forecastNote };
}

module.exports = { mountExtras };
