// The crew around the schedule:
//
//  - Time off: drivers ask for days off; a manager approves (their shifts on those days come off
//    the schedule) or declines. Drivers are told either way.
//  - Shift swaps: a driver offers a shift to one person or to anyone; someone takes it; a manager
//    approves (or, if the business turned approval off, it moves right away).
//  - Staffing: from the last 8 weeks of rides, how many drivers each hour usually needs, next to
//    how many are planned. Short hours are flagged on the schedule (and in the daily email).
//  - Backup drivers: porters (and, if asked, drivers who are off) get "Can you drive the
//    shuttle?" The first "I can" gets it; the others are told it's covered.
//  - Problem reports: damage, an accident or a breakdown, with photos; "the van can't be driven"
//    takes it out of service. Managers are told right away and mark it fixed.
//
// Mounted by app.js with what it needs (ctx).
const { realDay } = require('../../days');
const PHOTO = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;
const KINDS = { damage: 'Damage', accident: 'Accident', breakdown: 'Breakdown', other: 'Problem' };
const BACKUP_HOURS = 4; // an unanswered backup call ends after this long

function mountCrew(app, ctx) {
  const { featureOn, q, express, requireRole, getSettings, setSetting, bad, str, num, now, tz, localDate, nextDay, localMidnight, push, quietly, atomic,
    IS_DRIVER, IS_PORTER, live } = ctx;
  const managers = () => q("SELECT id FROM users WHERE active = 1 AND role = 'admin' AND COALESCE(support, 0) = 0").all().map((u) => u.id);
  const tell = (ids, msg) => { const list = [...new Set(ids.filter(Boolean))]; if (list.length) quietly(push.notifyUsers(list, msg)); };
  const first = (name) => String(name || '').split(' ')[0];
  const isoDay = (d) => realDay(d);
  const addDays = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
  const monday = (day) => addDays(day, -((new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7));
  const shortDay = (day) => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
  const span = (a, b) => (a === b ? shortDay(a) : `${shortDay(a)} – ${shortDay(b)}`);
  const fmtHM = (hm) => { const [h, m] = hm.split(':').map(Number); return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''}${h < 12 ? 'am' : 'pm'}`; };
  const localHour = (iso) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz(), hour: '2-digit', hourCycle: 'h23' }).format(new Date(iso)));
  const userName = (id) => (q('SELECT name FROM users WHERE id = ?').get(id) || {}).name || 'Someone';
  const isDriver = (id) => !!q(`SELECT 1 FROM users u WHERE u.id = ? AND u.active = 1 AND ${IS_DRIVER('u')}`).get(id);
  const offOn = (driverId, day) => !!q("SELECT 1 FROM time_off WHERE driver_id = ? AND status = 'approved' AND from_day <= ? AND to_day >= ?").get(driverId, day, day);
  const planOf = (driverId, day) => q('SELECT * FROM driver_plan WHERE driver_id = ? AND day = ?').get(driverId, day);

  // =====================================================================================
  // Time off
  // =====================================================================================
  const outOff = (t) => ({ id: t.id, driver_id: t.driver_id, name: t.name, from: t.from_day, to: t.to_day, note: t.note || '', status: t.status, answer: t.answer || '', created_at: t.created_at });
  // Approved and pending time off that touches these days (for the schedule grid).
  ctx.timeOffIn = (from, to) => q(`SELECT t.*, u.name FROM time_off t JOIN users u ON u.id = t.driver_id
                                   WHERE t.status IN ('approved', 'pending') AND t.from_day <= ? AND t.to_day >= ? ORDER BY t.from_day`).all(to, from).map(outOff);
  ctx.offOn = offOn;
  app.post('/api/driver/time-off', requireRole('driver'), (req, res) => {
    const b = req.body || {};
    const from = isoDay(b.from); const to = isoDay(b.to) || from;
    if (!from) return bad(res, 'Pick the first day off.');
    if (to < from) return bad(res, 'The last day is before the first day.');
    if (from < localDate(now())) return bad(res, 'Pick today or a day after.');
    if (to > addDays(from, 60)) return bad(res, 'Ask for up to two months at a time.');
    if (q("SELECT 1 FROM time_off WHERE driver_id = ? AND status IN ('pending', 'approved') AND from_day <= ? AND to_day >= ?").get(req.user.id, to, from)) return bad(res, 'You already asked for some of those days.');
    const id = Number(q('INSERT INTO time_off (driver_id, from_day, to_day, note, created_at) VALUES (?, ?, ?, ?, ?)').run(req.user.id, from, to, str(b.note, 300) || null, now()).lastInsertRowid);
    const shifts = q('SELECT COUNT(*) AS n FROM driver_plan WHERE driver_id = ? AND day >= ? AND day <= ?').get(req.user.id, from, to).n;
    tell(managers(), { title: `🏖 ${first(req.user.name)} asked for time off`, body: `${span(from, to)}${shifts ? ` · ${shifts} shift${shifts === 1 ? '' : 's'} planned` : ''}${b.note ? ` · ${str(b.note, 80)}` : ''}`, tag: `off-${id}`, url: '/admin#schedule' });
    res.status(201).json({ time_off: outOff({ ...q('SELECT * FROM time_off WHERE id = ?').get(id), name: req.user.name }) });
  });
  // DELETE from the web page; POST …/cancel from the app.
  const cancelOff = (req, res) => {
    const t = q("SELECT * FROM time_off WHERE id = ? AND driver_id = ? AND status = 'pending'").get(Number(req.params.id), req.user.id);
    if (!t) return bad(res, 'That request can’t be taken back now.', 404);
    q("UPDATE time_off SET status = 'cancelled', decided_at = ? WHERE id = ?").run(now(), t.id);
    res.json({ ok: true });
  };
  app.delete('/api/driver/time-off/:id', requireRole('driver'), cancelOff);
  app.post('/api/driver/time-off/:id/cancel', requireRole('driver'), cancelOff);
  // A manager approves or declines. Approved: their shifts on those days come off the schedule.
  app.post('/api/schedule/time-off/:id', requireRole('admin'), atomic((req, res) => {
    const t = q("SELECT * FROM time_off WHERE id = ? AND status = 'pending'").get(Number(req.params.id));
    if (!t) return bad(res, 'That request was already answered.', 404);
    const ok = !!(req.body || {}).approve; const answer = str((req.body || {}).answer, 200) || null;
    q('UPDATE time_off SET status = ?, answer = ?, decided_by = ?, decided_at = ? WHERE id = ?').run(ok ? 'approved' : 'declined', answer, req.user.id, now(), t.id);
    let removed = 0;
    if (ok) removed = q('DELETE FROM driver_plan WHERE driver_id = ? AND day >= ? AND day <= ?').run(t.driver_id, t.from_day, t.to_day).changes;
    tell([t.driver_id], { title: ok ? '✅ Time off approved' : 'Time off not approved', body: `${span(t.from_day, t.to_day)}${answer ? ` · ${answer}` : ''}`, tag: `off-${t.id}`, url: '/driver#me' });
    live.soon('rides', 300);
    res.json({ ok: true, removed });
  }));

  // =====================================================================================
  // Shift swaps
  // =====================================================================================
  const swapNeedsOk = () => getSettings().swap_needs_ok !== '0';
  function outSwap(s) {
    const p = planOf(s.taker_id && s.status === 'approved' ? s.taker_id : s.from_id, s.day);
    return { id: s.id, day: s.day, from_id: s.from_id, from_name: userName(s.from_id), to_id: s.to_id, to_name: s.to_id ? userName(s.to_id) : null,
      taker_id: s.taker_id, taker_name: s.taker_id ? userName(s.taker_id) : null, status: s.status, note: s.note || '', created_at: s.created_at,
      start: p ? p.start : null, end: p ? p.end : null, hours: p ? `${fmtHM(p.start)}–${fmtHM(p.end)}` : null };
  }
  app.post('/api/driver/swaps', requireRole('driver'), (req, res) => {
    const b = req.body || {}; const day = isoDay(b.day);
    if (!day || day < localDate(now())) return bad(res, 'Pick one of your coming shifts.');
    const p = planOf(req.user.id, day); if (!p) return bad(res, 'You don’t have a shift that day.');
    if (q("SELECT 1 FROM shift_swaps WHERE from_id = ? AND day = ? AND status IN ('open', 'taken')").get(req.user.id, day)) return bad(res, 'You already offered that shift.');
    const to = b.to_id ? Number(b.to_id) : null;
    if (to && (to === req.user.id || !isDriver(to))) return bad(res, 'Pick another driver.');
    const id = Number(q('INSERT INTO shift_swaps (from_id, day, to_id, note, created_at) VALUES (?, ?, ?, ?, ?)').run(req.user.id, day, to, str(b.note, 200) || null, now()).lastInsertRowid);
    // Ask the one person, or every driver (and porter) who's free that day.
    const ask = to ? [to] : q(`SELECT u.id FROM users u WHERE u.active = 1 AND ${IS_DRIVER('u')} AND u.id <> ? AND u.role <> 'admin'`).all(req.user.id).map((u) => u.id).filter((id_) => !planOf(id_, day) && !offOn(id_, day));
    tell(ask, { title: `🔁 ${first(req.user.name)} needs someone to take a shift`, body: `${shortDay(day)}, ${fmtHM(p.start)}–${fmtHM(p.end)}. Tap to take it.`, tag: `swap-${id}`, url: '/driver#me' });
    res.status(201).json({ swap: outSwap(q('SELECT * FROM shift_swaps WHERE id = ?').get(id)), asked: ask.length });
  });
  function applySwap(s, takerId) {
    q('UPDATE driver_plan SET driver_id = ?, updated_at = ? WHERE driver_id = ? AND day = ?').run(takerId, now(), s.from_id, s.day);
    q("UPDATE shift_swaps SET status = 'approved', taker_id = ?, decided_at = ? WHERE id = ?").run(takerId, now(), s.id);
    live.soon('rides', 300);
  }
  app.post('/api/driver/swaps/:id/take', requireRole('driver'), atomic((req, res) => {
    const s = q("SELECT * FROM shift_swaps WHERE id = ? AND status = 'open'").get(Number(req.params.id));
    if (!s) return bad(res, 'Someone already took that shift.', 409);
    if (s.from_id === req.user.id) return bad(res, 'That’s your own shift.');
    if (s.to_id && s.to_id !== req.user.id) return bad(res, 'That shift was offered to someone else.', 403);
    if (planOf(req.user.id, s.day)) return bad(res, 'You already have a shift that day.');
    if (offOn(req.user.id, s.day)) return bad(res, 'You have time off that day.');
    if (!planOf(s.from_id, s.day)) { q("UPDATE shift_swaps SET status = 'cancelled' WHERE id = ?").run(s.id); return bad(res, 'That shift isn’t on the schedule anymore.', 409); }
    const p = planOf(s.from_id, s.day); const when = `${shortDay(s.day)}, ${fmtHM(p.start)}–${fmtHM(p.end)}`;
    if (!swapNeedsOk()) {
      applySwap(s, req.user.id);
      tell([s.from_id], { title: `✅ ${first(req.user.name)} took your shift`, body: when, tag: `swap-${s.id}`, url: '/driver#me' });
      tell(managers(), { title: `🔁 ${first(req.user.name)} took ${first(userName(s.from_id))}’s shift`, body: when, tag: `swap-${s.id}`, url: '/admin#schedule' });
      return res.json({ swap: outSwap(q('SELECT * FROM shift_swaps WHERE id = ?').get(s.id)) });
    }
    q("UPDATE shift_swaps SET status = 'taken', taker_id = ? WHERE id = ?").run(req.user.id, s.id);
    tell(managers(), { title: `🔁 Shift swap to approve`, body: `${first(req.user.name)} will take ${first(userName(s.from_id))}’s shift: ${when}.`, tag: `swap-${s.id}`, url: '/admin#schedule' });
    tell([s.from_id], { title: `🔁 ${first(req.user.name)} will take your shift`, body: `${when}. Waiting for a manager to OK it.`, tag: `swap-${s.id}`, url: '/driver#me' });
    res.json({ swap: outSwap(q('SELECT * FROM shift_swaps WHERE id = ?').get(s.id)) });
  }));
  app.post('/api/driver/swaps/:id/cancel', requireRole('driver'), (req, res) => {
    const s = q("SELECT * FROM shift_swaps WHERE id = ? AND from_id = ? AND status IN ('open', 'taken')").get(Number(req.params.id), req.user.id);
    if (!s) return bad(res, 'That offer is already closed.', 404);
    q("UPDATE shift_swaps SET status = 'cancelled', decided_at = ? WHERE id = ?").run(now(), s.id);
    if (s.taker_id) tell([s.taker_id], { title: 'Shift swap called off', body: `${first(userName(s.from_id))} is keeping their ${shortDay(s.day)} shift.`, tag: `swap-${s.id}`, url: '/driver#me' });
    res.json({ ok: true });
  });
  app.post('/api/schedule/swaps/:id', requireRole('admin'), atomic((req, res) => {
    const s = q("SELECT * FROM shift_swaps WHERE id = ? AND status = 'taken'").get(Number(req.params.id));
    if (!s) return bad(res, 'That swap was already answered.', 404);
    const ok = !!(req.body || {}).approve;
    if (ok) {
      if (planOf(s.taker_id, s.day)) return bad(res, `${userName(s.taker_id)} already has a shift that day.`, 409);
      if (!planOf(s.from_id, s.day)) return bad(res, 'That shift isn’t on the schedule anymore.', 409);
      applySwap(s, s.taker_id);
    } else q("UPDATE shift_swaps SET status = 'declined', decided_at = ? WHERE id = ?").run(now(), s.id);
    const msg = { title: ok ? '✅ Shift swap approved' : 'Shift swap not approved', body: `${shortDay(s.day)}: ${ok ? `${first(userName(s.taker_id))} drives it` : `${first(userName(s.from_id))} keeps it`}.`, tag: `swap-${s.id}`, url: '/driver#me' };
    tell([s.from_id, s.taker_id], msg);
    res.json({ ok: true });
  }));
  // A driver's requests and the shifts others are offering them.
  app.get('/api/driver/requests', requireRole('driver'), (req, res) => {
    const me = req.user.id; const today = localDate(now());
    const offs = q(`SELECT t.*, u.name FROM time_off t JOIN users u ON u.id = t.driver_id WHERE t.driver_id = ? AND t.to_day >= ? AND t.status <> 'cancelled' ORDER BY t.from_day`).all(me, today).map(outOff);
    const mine = q("SELECT * FROM shift_swaps WHERE from_id = ? AND day >= ? AND status IN ('open', 'taken', 'approved', 'declined') ORDER BY day").all(me, today).map(outSwap);
    const forMe = q("SELECT * FROM shift_swaps WHERE status = 'open' AND day >= ? AND from_id <> ? AND (to_id IS NULL OR to_id = ?) ORDER BY day").all(today, me, me)
      .filter((s) => !planOf(me, s.day) && !offOn(me, s.day)).map(outSwap);
    const taking = q("SELECT * FROM shift_swaps WHERE taker_id = ? AND status = 'taken' AND day >= ?").all(me, today).map(outSwap);
    const people = q(`SELECT u.id, u.name FROM users u WHERE u.active = 1 AND ${IS_DRIVER('u')} AND u.id <> ? AND u.role <> 'admin' ORDER BY u.name`).all(me);
    const sw = featureOn('swaps'); const to = featureOn('timeoff');
    res.json({ time_off: to ? offs : [], my_swaps: sw ? mine : [], open_swaps: sw ? forMe : [], taking: sw ? taking : [], swaps_need_ok: swapNeedsOk(), people: sw ? people : [], time_off_on: to, swaps_on: sw });
  });
  // Managers: what's waiting for them.
  app.get('/api/schedule/requests', requireRole('admin'), (req, res) => {
    const today = localDate(now());
    const offs = q(`SELECT t.*, u.name FROM time_off t JOIN users u ON u.id = t.driver_id WHERE t.status = 'pending' ORDER BY t.from_day`).all().map((t) => ({ ...outOff(t),
      shifts: q('SELECT COUNT(*) AS n FROM driver_plan WHERE driver_id = ? AND day >= ? AND day <= ?').get(t.driver_id, t.from_day, t.to_day).n }));
    const swaps = q("SELECT * FROM shift_swaps WHERE status IN ('taken', 'open') AND day >= ? ORDER BY day").all(today).map(outSwap);
    res.json({ time_off: featureOn('timeoff') ? offs : [], swaps: featureOn('swaps') ? swaps : [], swaps_need_ok: swapNeedsOk() });
  });
  app.put('/api/schedule/settings', requireRole('admin'), (req, res) => {
    const b = req.body || {};
    if (b.swaps_need_ok !== undefined) setSetting('swap_needs_ok', b.swaps_need_ok ? '1' : '0');
    if (b.rides_per_hour !== undefined) {
      const n = Number(b.rides_per_hour);
      if (b.rides_per_hour !== null && b.rides_per_hour !== '' && !(n >= 0.5 && n <= 8)) return bad(res, 'Rides per driver per hour: 0.5 to 8 (or leave it empty to work it out).');
      setSetting('rides_per_hour', b.rides_per_hour === null || b.rides_per_hour === '' ? '' : String(n));
    }
    res.json({ swaps_need_ok: swapNeedsOk(), rides_per_hour: getSettings().rides_per_hour || '' });
  });

  // =====================================================================================
  // Staffing: how many drivers each hour usually needs, next to how many are planned
  // =====================================================================================
  const toMin = (hm) => { const [h, m] = hm.split(':').map(Number); return h * 60 + m; };
  function plannedAt(rows, hour) { // shifts covering any of this hour
    const a = hour * 60; const z = a + 60;
    return rows.filter((p) => { const s = toMin(p.start); let e = toMin(p.end); if (e <= s) e += 1440; return s < z && e > a; }).length;
  }
  function staffing(weekDay) {
    const w = monday(weekDay || localDate(now()));
    const hFrom = addDays(w, -56);
    const lo = localMidnight(hFrom, tz()).toISOString(); const hi = localMidnight(w, tz()).toISOString();
    const rides = q("SELECT scheduled_at FROM rides WHERE scheduled_at >= ? AND scheduled_at < ? AND status <> 'cancelled'").all(lo, hi);
    const counts = {}; const weeks = new Set();
    for (const r of rides) {
      const d = localDate(r.scheduled_at); weeks.add(monday(d));
      const k = `${(new Date(`${d}T12:00:00Z`).getUTCDay() + 6) % 7}|${localHour(r.scheduled_at)}`;
      counts[k] = (counts[k] || 0) + 1;
    }
    const nWeeks = Math.max(1, weeks.size);
    // How many rides one driver handles in an hour: set by the manager, or from shifts and rides.
    const shiftH = q('SELECT COALESCE(SUM((julianday(COALESCE(ended_at, started_at)) - julianday(started_at)) * 24), 0) AS h FROM shifts WHERE started_at >= ? AND started_at < ?').get(lo, hi).h;
    const done = q("SELECT COUNT(*) AS n FROM rides WHERE scheduled_at >= ? AND scheduled_at < ? AND status = 'completed'").get(lo, hi).n;
    const set = Number(getSettings().rides_per_hour);
    const rate = set >= 0.5 ? set : shiftH >= 20 && done ? Math.min(4, Math.max(1.5, Math.round((done / shiftH) * 10) / 10)) : 2.5;
    const plan = q('SELECT * FROM driver_plan WHERE day >= ? AND day < ?').all(w, addDays(w, 7));
    const days = [0, 1, 2, 3, 4, 5, 6].map((i) => {
      const day = addDays(w, i); const rows = plan.filter((p) => p.day === day);
      const hours = [];
      for (let h = 0; h < 24; h++) {
        const avg = (counts[`${i}|${h}`] || 0) / nWeeks;
        const need = avg >= 0.5 ? Math.max(1, Math.ceil(avg / rate)) : 0;
        hours.push({ hour: h, rides: Math.round(avg * 10) / 10, need, planned: plannedAt(rows, h) });
      }
      // Short hours, run together: "8–10am: usually 3 drivers, 2 planned".
      const short = [];
      for (const x of hours) {
        if (x.planned >= x.need) continue;
        const last = short[short.length - 1];
        if (last && last.toH === x.hour) { last.toH = x.hour + 1; last.need = Math.max(last.need, x.need); last.planned = Math.min(last.planned, x.planned); }
        else short.push({ fromH: x.hour, toH: x.hour + 1, need: x.need, planned: x.planned });
      }
      const hm = (h) => `${String(h % 24).padStart(2, '0')}:00`;
      return { day, peak: Math.max(0, ...hours.map((x) => x.need)), hours,
        short: short.map((s) => ({ from: hm(s.fromH), to: hm(s.toH), need: s.need, planned: s.planned, text: `${fmtHM(hm(s.fromH))}–${fmtHM(hm(s.toH))}: usually ${s.need} driver${s.need === 1 ? '' : 's'}, ${s.planned} planned` })) };
    });
    return { week: w, weeks_of_data: weeks.size, enough: weeks.size >= 2 && rides.length >= 20, rides_per_hour: rate, rate_set: set >= 0.5, days };
  }
  ctx.staffing = staffing;

  // The manager's morning look at today: rides booked each hour, drivers planned for it, and the hours that look short
  // (fewer drivers planned than the booked rides, or past weeks, say the hour needs).
  app.get('/api/today-plan', requireRole('admin'), (req, res) => {
    const day = localDate(now());
    const lo = localMidnight(day, tz()).toISOString(); const hi = localMidnight(addDays(day, 1), tz()).toISOString();
    const rides = q("SELECT scheduled_at, type FROM rides WHERE scheduled_at >= ? AND scheduled_at < ? AND status <> 'cancelled'").all(lo, hi);
    const sched = featureOn('schedule');
    const st = staffing(day); const dayIdx = st.days.findIndex((d) => d.day === day);
    const usual = featureOn('staffing') && st.enough && dayIdx >= 0 ? st.days[dayIdx].hours : null;
    const plan = sched ? q('SELECT * FROM driver_plan WHERE day = ?').all(day) : [];
    const hours = [];
    for (let h = 0; h < 24; h++) {
      const at = rides.filter((r) => localHour(r.scheduled_at) === h);
      const forBooked = at.length ? Math.ceil(at.length / st.rides_per_hour) : 0;
      const need = Math.max(forBooked, usual ? usual[h].need : 0);
      const planned = sched ? plannedAt(plan, h) : null;
      hours.push({ hour: h, booked: at.length, pickups: at.filter((r) => r.type === 'pickup').length, dropoffs: at.filter((r) => r.type === 'dropoff').length,
        need, usual: usual ? usual[h].rides : null, planned, short: sched && need > 0 && planned < need });
    }
    const today = sched && req.app.locals.scheduleToday ? req.app.locals.scheduleToday().shifts : [];
    res.json({ day, now_hour: localHour(now()), rides_per_hour: st.rides_per_hour, schedule: sched, usual: !!usual, hours,
      drivers: today.map((p) => ({ name: p.name, starts: p.starts, ends: p.ends, state: p.state })),
      on_duty: q(`SELECT COUNT(*) AS n FROM users WHERE active = 1 AND on_duty = 1 AND ${IS_DRIVER('users')}`).get().n });
  });
  app.get('/api/schedule/staffing', requireRole('admin'), (req, res) => res.json(staffing(isoDay(req.query.week))));

  // =====================================================================================
  // Backup drivers: "Can you drive the shuttle?"
  // =====================================================================================
  function openCall() {
    const c = q("SELECT * FROM backup_calls WHERE status = 'open' ORDER BY id DESC LIMIT 1").get();
    if (c && Date.now() - Date.parse(c.created_at) > BACKUP_HOURS * 3600000) { q("UPDATE backup_calls SET status = 'cancelled' WHERE id = ?").run(c.id); return null; }
    return c || null;
  }
  function outCall(c) {
    if (!c) return null;
    const asked = JSON.parse(c.asked || '[]');
    const ans = new Map(q('SELECT user_id, answer, at FROM backup_answers WHERE call_id = ?').all(c.id).map((a) => [a.user_id, a]));
    const people = asked.length ? q(`SELECT id, name, phone, team, extra_roles FROM users WHERE id IN (${asked.map(() => '?').join(',')})`).all(...asked) : [];
    return { id: c.id, note: c.note || '', status: c.status, created_at: c.created_at, by: c.by_id ? userName(c.by_id) : null,
      filled_by: c.filled_by ? userName(c.filled_by) : null, filled_by_id: c.filled_by, filled_at: c.filled_at,
      asked: people.map((p) => ({ id: p.id, name: p.name, phone: p.phone, porter: p.team === 'porter' || String(p.extra_roles || '').split(',').includes('porter'), answer: ans.has(p.id) ? ans.get(p.id).answer : null })) };
  }
  const porters = () => q(`SELECT u.id, u.name, u.phone, u.on_duty FROM users u WHERE u.active = 1 AND ${IS_PORTER('u')} ORDER BY u.name`).all();
  app.get('/api/backup', requireRole('advisor'), (req, res) => {
    const last = q("SELECT * FROM backup_calls WHERE created_at >= ? ORDER BY id DESC LIMIT 1").get(localMidnight(localDate(now()), tz()).toISOString());
    res.json({ open: outCall(openCall()), last: outCall(last), porters: porters().length });
  });
  app.post('/api/backup', requireRole('advisor'), (req, res) => {
    const b = req.body || {}; const today = localDate(now());
    if (openCall()) return bad(res, 'A backup call is already out. Call it off first to send a new one.', 409);
    let ids = porters().filter((p) => !p.on_duty).map((p) => p.id);
    if (b.also_drivers) ids = ids.concat(q(`SELECT u.id FROM users u WHERE u.active = 1 AND u.on_duty = 0 AND u.role <> 'admin' AND ${IS_DRIVER('u')}`).all().map((u) => u.id));
    ids = [...new Set(ids)].filter((id) => id !== req.user.id && !offOn(id, today));
    if (!ids.length) return bad(res, porters().length ? 'Every porter is on shift already or off today.' : 'No porters yet. Give someone the Porter role under People (Manager page).');
    const note = str(b.note, 160) || null;
    const id = Number(q('INSERT INTO backup_calls (by_id, note, asked, created_at) VALUES (?, ?, ?, ?)').run(req.user.id, note, JSON.stringify(ids), now()).lastInsertRowid);
    tell(ids, { title: '🚐 Can you drive the shuttle?', body: `${first(req.user.name)} needs a backup driver${note ? `: ${note}` : '.'} Tap to answer.`, tag: `backup-${id}`, url: '/driver' });
    res.status(201).json({ call: outCall(q('SELECT * FROM backup_calls WHERE id = ?').get(id)) });
  });
  app.post('/api/backup/:id/cancel', requireRole('advisor'), (req, res) => {
    const c = q("SELECT * FROM backup_calls WHERE id = ? AND status = 'open'").get(Number(req.params.id));
    if (!c) return bad(res, 'That call is already closed.', 404);
    q("UPDATE backup_calls SET status = 'cancelled' WHERE id = ?").run(c.id);
    tell(JSON.parse(c.asked), { title: 'Backup driver not needed', body: 'Thanks, it’s covered.', tag: `backup-${c.id}`, url: '/driver' });
    res.json({ ok: true });
  });
  // For the asked: the open call, if they were asked.
  app.get('/api/backup/mine', requireRole('driver'), (req, res) => {
    const c = openCall();
    if (!c || !JSON.parse(c.asked).includes(req.user.id)) return res.json({ call: null });
    const a = q('SELECT answer FROM backup_answers WHERE call_id = ? AND user_id = ?').get(c.id, req.user.id);
    res.json({ call: { id: c.id, note: c.note || '', by: c.by_id ? first(userName(c.by_id)) : null, created_at: c.created_at, answer: a ? a.answer : null } });
  });
  app.post('/api/backup/:id/answer', requireRole('driver'), atomic((req, res) => {
    const c = q('SELECT * FROM backup_calls WHERE id = ?').get(Number(req.params.id));
    if (!c || !JSON.parse(c.asked).includes(req.user.id)) return bad(res, 'That call isn’t for you.', 404);
    const yes = !!(req.body || {}).yes;
    if (c.status !== 'open') return res.json({ filled: c.status === 'filled', you: c.filled_by === req.user.id, by: c.filled_by ? first(userName(c.filled_by)) : null });
    q('INSERT INTO backup_answers (call_id, user_id, answer, at) VALUES (?, ?, ?, ?) ON CONFLICT(call_id, user_id) DO UPDATE SET answer = excluded.answer, at = excluded.at').run(c.id, req.user.id, yes ? 'yes' : 'no', now());
    if (!yes) {
      const asked = JSON.parse(c.asked); const nos = q("SELECT COUNT(*) AS n FROM backup_answers WHERE call_id = ? AND answer = 'no'").get(c.id).n;
      if (nos >= asked.length) tell([c.by_id, ...managers()], { title: '⚠️ No backup driver', body: 'Everyone asked said not now.', tag: `backup-${c.id}`, url: '/advisor#today' });
      return res.json({ filled: false, you: false });
    }
    q("UPDATE backup_calls SET status = 'filled', filled_by = ?, filled_at = ? WHERE id = ?").run(req.user.id, now(), c.id);
    tell([c.by_id, ...managers()], { title: `✅ ${first(req.user.name)} can drive`, body: 'They’ll start a shift on the driver page.', tag: `backup-${c.id}`, url: '/advisor#today' });
    tell(JSON.parse(c.asked).filter((id) => id !== req.user.id), { title: 'Backup driver found', body: `${first(req.user.name)} is covering it. Thanks!`, tag: `backup-${c.id}`, url: '/driver' });
    live.soon('rides', 300);
    res.json({ filled: true, you: true });
  }));

  // =====================================================================================
  // Problem reports: damage, accidents, breakdowns
  // =====================================================================================
  const outIncident = (i) => ({ id: i.id, vehicle_id: i.vehicle_id, vehicle_name: i.vehicle_name || null, driver: i.driver_name || null, kind: i.kind, kind_name: KINDS[i.kind] || 'Problem',
    note: i.note || '', at: i.at, lat: i.lat, lng: i.lng, cant_drive: !!i.cant_drive, status: i.status, fixed_at: i.fixed_at, fixed_note: i.fixed_note || '',
    fixed_by: i.fixed_by ? userName(i.fixed_by) : null, details: readDetails(i.details), photos: q('SELECT id FROM incident_photos WHERE incident_id = ? ORDER BY id').all(i.id).map((p) => p.id) });
  // An accident's details, for the insurer: the other driver, police, injuries, witnesses.
  const DETAIL_KEYS = ['other_name', 'other_phone', 'other_insurance', 'other_policy', 'other_plate', 'other_vehicle', 'police_report', 'witnesses', 'injuries_note'];
  function cleanDetails(d) {
    if (!d || typeof d !== 'object' || Array.isArray(d)) return null;
    const out = {};
    for (const k of DETAIL_KEYS) { const v = str(d[k], k === 'witnesses' || k === 'injuries_note' ? 400 : 120); if (v) out[k] = v; }
    for (const k of ['injuries', 'police_called', 'other_vehicle_involved']) if (d[k] === true || d[k] === false) out[k] = d[k];
    return Object.keys(out).length ? out : null;
  }
  function readDetails(t) { if (!t) return null; try { const d = JSON.parse(t); return d && typeof d === 'object' ? d : null; } catch { return null; } }
  const INC_SELECT = `SELECT i.*, v.name AS vehicle_name, u.name AS driver_name FROM incidents i LEFT JOIN vehicles v ON v.id = i.vehicle_id LEFT JOIN users u ON u.id = i.driver_id`;
  ctx.incidentsOn = (lo, hi) => q(`${INC_SELECT} WHERE i.at >= ? AND i.at < ? ORDER BY i.at`).all(lo, hi).map(outIncident);
  ctx.openIncidents = (vehicleId) => q("SELECT COUNT(*) AS n FROM incidents WHERE vehicle_id = ? AND status = 'open'").get(vehicleId).n;
  app.post('/api/driver/incidents', requireRole('driver'), express.json({ limit: '12mb' }), (req, res) => {
    const b = req.body || {};
    if (!Object.hasOwn(KINDS, String(b.kind))) return bad(res, 'Pick what happened: damage, an accident, a breakdown or something else.');
    const vid = num(b.vehicle_id) || req.user.vehicle_id || null;
    const v = vid ? q('SELECT * FROM vehicles WHERE id = ?').get(vid) : null;
    if (vid && !v) return bad(res, 'Pick the van.');
    const note = str(b.note, 1000);
    const photos = (Array.isArray(b.photos) ? b.photos : []).filter((p) => typeof p === 'string' && PHOTO.test(p) && p.length < 2_800_000);
    if ((b.photos || []).length > 6) return bad(res, 'Up to 6 photos.');
    if (!note && !photos.length) return bad(res, 'Say what happened, or add a photo.');
    const lat = num(b.lat); const lng = num(b.lng); const ok = lat != null && lng != null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
    const cant = b.cant_drive ? 1 : 0;
    const details = b.kind === 'accident' ? cleanDetails(b.details) : null;
    const id = Number(q('INSERT INTO incidents (vehicle_id, driver_id, kind, note, at, lat, lng, cant_drive, details) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(v ? v.id : null, req.user.id, b.kind, note || null, now(), ok ? lat : (req.user.last_lat ?? null), ok ? lng : (req.user.last_lng ?? null), cant, details ? JSON.stringify(details) : null).lastInsertRowid);
    for (const p of photos) q('INSERT INTO incident_photos (incident_id, data, created_at) VALUES (?, ?, ?)').run(id, p, now());
    if (cant && v && v.status === 'available') q("UPDATE vehicles SET status = 'maintenance' WHERE id = ?").run(v.id);
    tell(managers(), { title: `${b.kind === 'accident' ? '🚨' : '⚠️'} ${KINDS[b.kind]}${v ? ` · ${v.name}` : ''} from ${first(req.user.name)}`,
      body: `${details && details.injuries ? 'Someone was hurt. ' : ''}${cant ? 'Van can’t be driven. ' : ''}${note ? note.slice(0, 120) : `${photos.length} photo${photos.length === 1 ? '' : 's'}`}`, tag: `incident-${id}`, url: '/admin#vehicles' });
    live.soon('rides', 300);
    res.status(201).json({ incident: outIncident(q(`${INC_SELECT} WHERE i.id = ?`).get(id)) });
  });
  app.get('/api/driver/incidents', requireRole('driver'), (req, res) => {
    res.json({ incidents: q(`${INC_SELECT} WHERE i.driver_id = ? ORDER BY i.at DESC LIMIT 10`).all(req.user.id).map(outIncident) });
  });
  app.get('/api/incidents', requireRole('admin'), (req, res) => {
    const all = req.query.status === 'all';
    res.json({ incidents: q(`${INC_SELECT} ${all ? '' : "WHERE i.status = 'open'"} ORDER BY i.status = 'open' DESC, i.at DESC LIMIT 60`).all().map(outIncident) });
  });
  // The accident and damage register: every report in a date range, as a spreadsheet for the insurer.
  app.get('/api/incidents/register.csv', requireRole('admin'), (req, res) => {
    const day = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) ? String(d) : null);
    const to = day(req.query.to) || localDate(now()); const from = day(req.query.from) || `${to.slice(0, 4)}-01-01`;
    if (from > to) return bad(res, 'The start date is after the end date.');
    const lo = new Date(`${from}T00:00:00Z`).getTime() - 86400000; const hi = new Date(`${to}T00:00:00Z`).getTime() + 2 * 86400000;
    const rows = q(`${INC_SELECT} WHERE i.at >= ? AND i.at < ? ORDER BY i.at`).all(new Date(lo).toISOString(), new Date(hi).toISOString())
      .filter((i) => { const d = localDate(i.at); return d >= from && d <= to; }).map(outIncident);
    const cell = (v) => `"${String(v ?? '').replace(/"/g, '""').replace(/^([=+\-@\t\r])/, "'$1")}"`;
    const yn = (v) => (v === true ? 'Yes' : v === false ? 'No' : '');
    const head = ['Date', 'Time', 'Type', 'Vehicle', 'Driver', 'What happened', 'Can’t be driven', 'Anyone hurt', 'Injuries', 'Police called', 'Police report #',
      'Other driver', 'Other phone', 'Other insurance', 'Policy #', 'Other plate', 'Other vehicle', 'Witnesses', 'Photos', 'Map', 'Status', 'Fixed on', 'Fix note'];
    const time = (iso) => new Date(iso).toLocaleTimeString('en-US', { timeZone: tz(), hour: 'numeric', minute: '2-digit' });
    const out = [head, ...rows.map((i) => { const d = i.details || {}; return [localDate(i.at), time(i.at), i.kind_name, i.vehicle_name || '', i.driver || '', i.note, i.cant_drive ? 'Yes' : 'No',
      yn(d.injuries), d.injuries_note, yn(d.police_called), d.police_report, d.other_name, d.other_phone, d.other_insurance, d.other_policy, d.other_plate, d.other_vehicle, d.witnesses,
      i.photos.length, i.lat != null ? `https://www.openstreetmap.org/?mlat=${i.lat}&mlon=${i.lng}#map=18/${i.lat}/${i.lng}` : '', i.status === 'fixed' ? 'Fixed' : 'Open', i.fixed_at ? localDate(i.fixed_at) : '', i.fixed_note]; })];
    res.type('text/csv').set('Content-Disposition', `attachment; filename="incidents-${from}-to-${to}.csv"`).send(out.map((r) => r.map(cell).join(',')).join('\r\n'));
  });
  app.get('/api/incidents/photos/:id', requireRole('admin'), (req, res) => {
    const p = q('SELECT data FROM incident_photos WHERE id = ?').get(Number(req.params.id)); if (!p) return res.status(404).end();
    const m = /^data:([^;]+);base64,(.*)$/s.exec(p.data);
    res.type(m[1]).set('Cache-Control', 'private, max-age=86400').send(Buffer.from(m[2], 'base64'));
  });
  app.post('/api/incidents/:id/fixed', requireRole('admin'), (req, res) => {
    const i = q("SELECT * FROM incidents WHERE id = ? AND status = 'open'").get(Number(req.params.id));
    if (!i) return bad(res, 'Already marked fixed.', 404);
    q("UPDATE incidents SET status = 'fixed', fixed_by = ?, fixed_at = ?, fixed_note = ? WHERE id = ?").run(req.user.id, now(), str((req.body || {}).note, 300) || null, i.id);
    let back = false;
    if ((req.body || {}).back_in_service && i.vehicle_id && !ctx.openIncidents(i.vehicle_id)) {
      back = q("UPDATE vehicles SET status = 'available' WHERE id = ? AND status = 'maintenance'").run(i.vehicle_id).changes > 0;
    }
    res.json({ ok: true, back_in_service: back });
  });

  return { staffing, timeOffIn: ctx.timeOffIn, offOn, incidentsOn: ctx.incidentsOn, openIncidents: ctx.openIncidents };
}

module.exports = { mountCrew, KINDS };
