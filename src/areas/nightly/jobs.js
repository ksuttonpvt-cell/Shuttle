// nightly and timed jobs: end of shift, sign-out, customer-info wipe, backups, server numbers, daily report, year in rides
// Part of the shuttle server: mounted from src/app.js with the helpers it uses.
const { ADDR_RE } = require('../../mailer');
const { BUCKETS, percentile } = require('../../serverstats');
const { createLogbook } = require('../../logbook');
const fs = require('node:fs');
const { randomToken } = require('../../auth');
const { realDay } = require('../../days');

function mountJobs(app, kit) {
  const {
    APP_VERSION, OPEN_STATUSES, RIDE_SELECT, anyPlaceOn, bad, closeShifts, db, geoCache, getSettings,
    gone, jobsHere, live, localDate, mailer, now, offsite, opts, publicBase, push, q, quietly,
    requireRole, resting, rideReminders, ridesChanged, setSetting, staleNightly, stats, tz
  } = kit; // geoCache, offsite, publicBase: read through a function (they are set later or can change)

  // ---------- automatic end of shift ----------
  // Once a day at the set time (dealership time zone), every driver still on duty is
  // taken off shift: no more new-ride notifications, and their vehicle is freed.
  // Rides they're in the middle of stay assigned so they can still finish them.
  function autoEndShifts(at = new Date()) {
    const s = getSettings();
    const cutoff = (s.auto_end_shift || '').trim();
    if (!/^\d{2}:\d{2}$/.test(cutoff)) return 0;
    const nowHM = new Intl.DateTimeFormat('en-GB', { timeZone: tz(), hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
    const today = localDate(at.toISOString());
    if (nowHM < cutoff || s.auto_end_last === today) return 0;
    q("INSERT INTO settings (key, value) VALUES ('auto_end_last', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(today);
    const drivers = q("SELECT id FROM users WHERE on_duty = 1").all().map((u) => u.id);
    if (!drivers.length) return 0;
    q("UPDATE users SET on_duty = 0, vehicle_id = NULL, route_json = NULL WHERE on_duty = 1").run();
    closeShifts('1 = 1', [], 'auto');
    const [h, m] = cutoff.split(':').map(Number);
    const label = new Date(2000, 0, 1, h, m).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    quietly(push.notifyUsers(drivers, { title: '🌙 Shift ended', body: `Your shift was ended automatically at ${label}. Start a new shift in the app if you're still driving.`, tag: 'shift-ended', kind: 'team' }));
    console.log(new Date().toLocaleString(), `[shifts] Ended ${drivers.length} driver shift(s) automatically at ${label}.`);
    ridesChanged();
    live.soon('drivers', 300);
    return drivers.length;
  }
  app.locals.autoEndShifts = autoEndShifts;

  // ---------- automatic sign-out ----------
  // Once a day at the set time (default midnight, dealership time zone) everyone is signed
  // out on every device, and any driver still on shift is taken off. The first time the
  // server sees the setting after its time has already passed today, it waits for the next
  // day, so installing this never signs everyone out on the spot.
  const markSignOutPending = () => q("INSERT INTO settings (key, value) VALUES ('auto_signout_last', 'pending') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
  // Called when an admin saves a new sign-out time: a time later today still runs tonight.
  function resetSignOutSchedule(cutoff, at = new Date()) {
    q("DELETE FROM settings WHERE key = 'auto_signout_last'").run();
    if (cutoff) autoSignOut(at); // records 'pending' or today, without signing anyone out
  }
  app.locals.resetSignOutSchedule = resetSignOutSchedule;
  function autoSignOut(at = new Date()) {
    const s = getSettings();
    const cutoff = (s.auto_sign_out || '').trim();
    if (!/^\d{2}:\d{2}$/.test(cutoff)) return 0;
    const nowHM = new Intl.DateTimeFormat('en-GB', { timeZone: tz(), hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
    const today = localDate(at.toISOString());
    const setLast = () => q("INSERT INTO settings (key, value) VALUES ('auto_signout_last', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(today);
    // First time this setting is seen: if its time already passed today, start tomorrow;
    // otherwise mark it 'pending' so it still runs later today.
    if (!s.auto_signout_last) { if (nowHM >= cutoff) setLast(); else markSignOutPending(); return 0; }
    if (nowHM < cutoff || s.auto_signout_last === today) return 0;
    setLast();
    const signedOut = q('DELETE FROM sessions').run().changes;
    live.soon('drivers', 300);
    q("UPDATE users SET on_duty = 0, vehicle_id = NULL, route_json = NULL WHERE on_duty = 1").run();
    closeShifts('1 = 1', [], 'sign-out');
    console.log(new Date().toLocaleString(), `[sign-out] Signed everyone out automatically (${signedOut} session(s)).`);
    return signedOut;
  }
  app.locals.autoSignOut = autoSignOut;

  // ---------- nightly customer-info wipe ----------
  // Once a day at the set time (default midnight, dealership time zone), finished rides
  // (completed or cancelled) more than "keep customer info" days old (30 by default; 0 = all
  // of them, the same night) lose the customer's name, phone, email, address, map spot and
  // notes, and their tracking links stop working. Texts older than that are deleted too.
  // Ride counts, times, drivers, vehicles and cancel reasons stay, so reports still work.
  // Rides that are still open keep their details until they're done.
  const CLEARED_NAME = 'Customer (info cleared)';
  const keepDays = () => { const n = Number(getSettings().keep_customer_days); return Number.isInteger(n) && n > 0 ? n : 0; };
  function clearCustomerInfo(at = new Date()) {
    ridesChanged();
    const days = keepDays();
    const before = days ? new Date(at.getTime() - days * 86400000).toISOString() : null;
    const ids = q(`SELECT id FROM rides WHERE status IN ('completed','cancelled') AND cleared_at IS NULL
                     AND (? IS NULL OR COALESCE(completed_at, cancelled_at, updated_at) <= ?)`).all(before, before).map((r) => r.id);
    const wipe = q(`UPDATE rides SET customer_name = ?, customer_phone = NULL, customer_email = NULL,
                      address = '(cleared)', lat = NULL, lng = NULL, notes = NULL, ro_number = NULL,
                      customer_vehicle = NULL, flight = NULL, rider_door = NULL, track_token = ?, cleared_at = ? WHERE id = ?`);
    const stamp = now();
    const dropPhotos = q('DELETE FROM ride_photos WHERE ride_id = ?');
    for (const id of ids) { wipe.run(CLEARED_NAME, randomToken(18), stamp, id); dropPhotos.run(id); }
    const texts = (before ? q("DELETE FROM sms_log WHERE datetime(created_at) <= datetime(?)").run(before) : q('DELETE FROM sms_log').run()).changes;
    geoCache().clear(); // searched addresses
    // Hand-made and before-restore backups still hold the day's customer details: remove them.
    if (opts.backups) { try { opts.backups.prune({ temporary: true }); } catch (e) { console.error('Removing temporary backups failed:', e.message); } }
    if (ids.length || texts) console.log(new Date().toLocaleString(), `[privacy] Cleared customer info from ${ids.length} finished ride(s) and ${texts} text log entr${texts === 1 ? 'y' : 'ies'}.`);
    return ids.length;
  }
  // Same daily timing rules as the sign-out above.
  const customerWipe = (() => {
    const LAST = 'clear_customer_last';
    const setLast = (v) => q("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(LAST, v);
    function tick(at = new Date()) {
      const s = getSettings();
      const cutoff = (s.clear_customer_info || '').trim();
      if (!/^\d{2}:\d{2}$/.test(cutoff)) return 0;
      const nowHM = new Intl.DateTimeFormat('en-GB', { timeZone: tz(), hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
      const today = localDate(at.toISOString());
      if (!s[LAST]) { setLast(nowHM >= cutoff ? today : 'pending'); return 0; }
      if (nowHM < cutoff || s[LAST] === today) return 0;
      setLast(today);
      return clearCustomerInfo(at);
    }
    function reset(cutoff, at = new Date()) {
      q('DELETE FROM settings WHERE key = ?').run(LAST);
      if (cutoff) tick(at);
    }
    return { tick, reset };
  })();
  app.locals.clearCustomerInfo = customerWipe.tick;

  // ---------- nightly backup ----------
  // Same daily timing rules: installing it never runs on the spot; a time later today still runs tonight.
  const nightlyBackup = (() => {
    const LAST = 'backup_last';
    const setLast = (v) => q("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(LAST, v);
    function tick(at = new Date()) {
      if (!opts.backups) return null;
      const s = getSettings();
      const cutoff = (s.backup_time || '').trim();
      if (!/^\d{2}:\d{2}$/.test(cutoff)) return null;
      const nowHM = new Intl.DateTimeFormat('en-GB', { timeZone: tz(), hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
      const today = localDate(at.toISOString());
      if (!s[LAST]) { setLast(nowHM >= cutoff ? today : 'pending'); return null; }
      if (nowHM < cutoff || s[LAST] === today) return null;
      setLast(today);
      const made = opts.backups.make('daily', at);
      opts.backups.prune();
      return made;
    }
    function reset(cutoff, at = new Date()) {
      q('DELETE FROM settings WHERE key = ?').run(LAST);
      if (cutoff) tick(at);
    }
    return { tick, reset };
  })();
  app.locals.nightlyBackup = nightlyBackup.tick;
  // Once a month, right after a nightly backup: restore it into a spare copy and make sure it opens
  // (Server → Backups shows the result; managers get a push if it fails).
  const CHECK_EVERY_DAYS = 30;
  const lastCheck = () => { try { return JSON.parse(getSettings().backup_check || 'null'); } catch { return null; } };
  function runBackupCheck(name) {
    if (!opts.backups || !opts.backups.check) return null;
    const r = opts.backups.check(name);
    setSetting('backup_check', JSON.stringify(r));
    if (!r.ok) {
      const admins = q("SELECT id FROM users WHERE role = 'admin' AND active = 1").all().map((a) => a.id);
      quietly(push.notifyUsers(admins, { title: '⚠️ A backup did not pass its check', body: r.error || 'It would not open.', tag: 'backup-check', url: '/admin#server' }));
    }
    return r;
  }
  function monthlyBackupCheck(at = new Date()) {
    const last = lastCheck();
    if (last && last.ok && at.getTime() - new Date(last.checked_at).getTime() < (CHECK_EVERY_DAYS - 1) * 86400000) return null;
    if (last && !last.ok && at.getTime() - new Date(last.checked_at).getTime() < 20 * 3600000) return null; // a failure tries again the next night
    return runBackupCheck();
  }
  app.locals.monthlyBackupCheck = monthlyBackupCheck;
  // Backups used to run at 12:30 AM: move them to midnight (once), so the day is backed up right away.
  if (q("SELECT value FROM settings WHERE key = 'backup_time'").get()?.value === '00:30' && !q("SELECT 1 FROM settings WHERE key = 'backup_midnight_v1'").get()) {
    q("UPDATE settings SET value = '00:00' WHERE key = 'backup_time'").run();
  }
  q("INSERT OR IGNORE INTO settings (key, value) VALUES ('backup_midnight_v1', '1')").run();

  // ---------- server numbers per hour ----------
  // Every copy of the site adds what it saw to server_hours once a minute (kept 90 days).
  function saveServerHours() {
    // The PC's own shuttle saves them for every business (they share one count; see server.js).
    const hours = stats.drain && !opts.business ? stats.drain() : new Map();
    if (!hours.size) return;
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const [hour, h] of hours) {
        const row = q('SELECT * FROM server_hours WHERE hour = ?').get(hour);
        const buckets = row ? JSON.parse(row.buckets) : []; const routes = row ? JSON.parse(row.routes) : {};
        h.buckets.forEach((n, i) => { buckets[i] = (buckets[i] || 0) + n; });
        for (const [k, r] of Object.entries(h.routes)) {
          const o = routes[k] || (Object.keys(routes).length < 120 ? (routes[k] = [0, 0, 0, 0]) : (routes.other = routes.other || [0, 0, 0, 0]));
          o[0] += r[0]; o[1] += r[1]; o[2] = Math.max(o[2], r[2]); o[3] += r[3];
        }
        q(`INSERT INTO server_hours (hour, requests, s4xx, s5xx, ms_total, buckets, routes) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(hour) DO UPDATE SET requests = requests + excluded.requests, s4xx = s4xx + excluded.s4xx, s5xx = s5xx + excluded.s5xx,
           ms_total = ms_total + excluded.ms_total, buckets = excluded.buckets, routes = excluded.routes`)
          .run(hour, h.requests, h.s4xx, h.s5xx, h.ms, JSON.stringify(buckets), JSON.stringify(routes));
      }
      q('DELETE FROM server_hours WHERE hour < ?').run(new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 13));
      db.exec('COMMIT');
    } catch (e) { try { db.exec('ROLLBACK'); } catch { /* already done */ } throw e; }
  }
  app.locals.saveServerHours = saveServerHours;
  if (!opts.noTimers) setInterval(() => { try { saveServerHours(); } catch (e) { console.error('Saving server numbers failed:', e.message); } }, 60000).unref();

  // ---------- the daily report ----------
  // One report per day, built just after midnight for the day before (before customer info is
  // cleared and the backup runs, so it's in that night's backup): the shuttle's day, and how the
  // server did (requests, errors, response times, page speed on real devices, drivers' GPS).
  // No customer names, phone numbers or addresses go in it.
  function buildDailyReport(day) {
    const r1 = (n) => Math.round(n * 10) / 10;
    const avg = (xs) => (xs.length ? r1(xs.reduce((s, x) => s + x, 0) / xs.length) : null);
    const mins = (a, b) => (new Date(b) - new Date(a)) / 60000;
    const lo = new Date(new Date(day + 'T00:00:00Z').getTime() - 86400000).toISOString();
    const hi = new Date(new Date(day + 'T00:00:00Z').getTime() + 2 * 86400000).toISOString();
    const inDay = (iso) => iso && localDate(iso) === day;
    // The shuttle.
    const rides = q(`${RIDE_SELECT} WHERE r.scheduled_at >= ? AND r.scheduled_at < ?`).all(lo, hi).filter((r) => inDay(r.scheduled_at));
    const done = rides.filter((r) => r.status === 'completed');
    const created = (r) => r.created_at.replace(' ', 'T') + (r.created_at.includes('T') ? '' : 'Z');
    const shiftsToday = q('SELECT s.*, u.name FROM shifts s JOIN users u ON u.id = s.driver_id WHERE s.started_at >= ? AND s.started_at < ?').all(lo, hi).filter((s) => inDay(s.started_at));
    const byDriver = new Map();
    for (const r of done) { if (!r.driver_name) continue; const o = byDriver.get(r.driver_name) || { name: r.driver_name, rides: 0, pickups: 0, dropoffs: 0, people: 0 }; o.rides++; o[r.type === 'pickup' ? 'pickups' : 'dropoffs']++; o.people += r.passengers || 1; byDriver.set(r.driver_name, o); }
    for (const s of shiftsToday) { const o = byDriver.get(s.name) || { name: s.name, rides: 0, pickups: 0, dropoffs: 0, people: 0 }; o.shift_min = Math.round((o.shift_min || 0) + Math.max(0, mins(s.started_at, s.ended_at || now()))); o.miles = r1((o.miles || 0) + s.miles); o.gps_gaps = (o.gps_gaps || 0) + s.gps_gaps; o.longest_gap_min = Math.max(o.longest_gap_min || 0, Math.round(s.longest_gap_s / 60)); byDriver.set(s.name, o); }
    const shuttle = {
      rides: rides.length, completed: done.length, cancelled: rides.filter((r) => r.status === 'cancelled').length,
      no_shows: rides.filter((r) => r.status === 'cancelled' && /no-show/i.test(r.cancel_reason || '')).length,
      still_open: rides.filter((r) => OPEN_STATUSES.includes(r.status)).length,
      pickups: rides.filter((r) => r.type === 'pickup').length, dropoffs: rides.filter((r) => r.type === 'dropoff').length,
      people: done.reduce((n, r) => n + (r.passengers || 1), 0), urgent: rides.filter((r) => r.priority === 'urgent').length,
      online_requests: rides.filter((r) => r.source === 'customer').length,
      // How fast rides moved: booking to "on my way", driving to the customer, waiting there, the ride itself, and lateness.
      avg_notice_min: avg(rides.map((r) => Math.max(0, mins(created(r), r.scheduled_at)))),
      avg_to_pickup_min: avg(done.filter((r) => r.type === 'pickup' && r.en_route_at && (r.arrived_at || r.onboard_at)).map((r) => Math.max(0, mins(r.en_route_at, r.arrived_at || r.onboard_at)))),
      avg_at_pickup_min: avg(done.filter((r) => r.arrived_at && r.onboard_at).map((r) => Math.max(0, mins(r.arrived_at, r.onboard_at)))),
      avg_ride_min: avg(done.filter((r) => r.onboard_at && r.completed_at).map((r) => mins(r.onboard_at, r.completed_at))),
      avg_late_min: avg(done.filter((r) => r.onboard_at).map((r) => Math.max(0, mins(r.scheduled_at, r.onboard_at)))),
      on_time_pct: (() => { const t = done.filter((r) => r.onboard_at); return t.length ? Math.round((t.filter((r) => mins(r.scheduled_at, r.onboard_at) <= 10).length / t.length) * 100) : null; })(),
      shifts: shiftsToday.length, shift_min: Math.round(shiftsToday.reduce((n, s) => n + Math.max(0, mins(s.started_at, s.ended_at || now())), 0)),
      gps_miles: r1(shiftsToday.reduce((n, s) => n + s.miles, 0)), gps_gaps: shiftsToday.reduce((n, s) => n + s.gps_gaps, 0),
      drivers: [...byDriver.values()].sort((a, b) => b.rides - a.rides),
    };
    // Texts and calls (before the nightly clear removes the log).
    const log = q('SELECT event, status FROM sms_log').all();
    const msgs = { sent: log.filter((l) => l.status === 'sent').length, failed: log.filter((l) => l.status === 'failed').length };
    // The server: every UTC hour that falls on this local day.
    const hours = q('SELECT * FROM server_hours WHERE hour >= ? AND hour < ?').all(lo.slice(0, 13), hi.slice(0, 13)).filter((h) => localDate(`${h.hour}:00:00Z`) === day);
    const buckets = BUCKETS.map(() => 0).concat(0); const routes = {};
    let requests = 0; let s4xx = 0; let s5xx = 0; let ms = 0; let busiest = null;
    for (const h of hours) {
      requests += h.requests; s4xx += h.s4xx; s5xx += h.s5xx; ms += h.ms_total;
      JSON.parse(h.buckets).forEach((n, i) => { buckets[i] += n || 0; });
      for (const [k, r] of Object.entries(JSON.parse(h.routes))) { const o = routes[k] || (routes[k] = [0, 0, 0, 0]); o[0] += r[0]; o[1] += r[1]; o[2] = Math.max(o[2], r[2]); o[3] += r[3]; }
      if (!busiest || h.requests > busiest.requests) busiest = h;
    }
    const routeList = Object.entries(routes).map(([name, [n, t, max, err]]) => ({ name, requests: n, avg_ms: Math.round(t / n), slowest_ms: Math.round(max), errors: err }));
    const hourLabel = (h) => new Date(`${h.hour}:00:00Z`).toLocaleTimeString('en-US', { timeZone: tz(), hour: 'numeric' });
    // The log: errors and warnings that day, most common first.
    const logDay = { errors: 0, warnings: 0, top_errors: [] };
    const lf = opts.logsDir && createLogbook({ dir: opts.logsDir }).filePath(day);
    if (lf) {
      const seen = new Map();
      for (const line of fs.readFileSync(lf, 'utf8').split('\n')) {
        const m = /^\S+ \S+\s+(ERROR|WARN)\s+(.*)$/.exec(line); if (!m) continue;
        if (m[1] === 'WARN') { logDay.warnings++; continue; }
        logDay.errors++;
        const key = m[2].replace(/\d+/g, '#').slice(0, 140); seen.set(key, (seen.get(key) || 0) + 1);
      }
      logDay.top_errors = [...seen.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([text, count]) => ({ text, count }));
    }
    // Page speed on real devices.
    const readies = q('SELECT at, page, ready FROM perf WHERE at >= ? AND at < ?').all(lo, hi).filter((p) => inDay(p.at) && p.ready != null).map((p) => p.ready).sort((a, b) => a - b);
    const pct = (xs, p) => (xs.length ? xs[Math.min(xs.length - 1, Math.floor(p * xs.length))] : null);
    const server = {
      requests, errors_5xx: s5xx, refused_4xx: s4xx, avg_ms: requests ? Math.round(ms / requests) : null,
      p50_ms: percentile(buckets, 0.5), p95_ms: percentile(buckets, 0.95), slow_over_1s: buckets[5] + buckets[6], buckets,
      busiest_hour: busiest ? { hour: hourLabel(busiest), requests: busiest.requests } : null,
      slowest: routeList.filter((r) => r.requests >= 3 && r.name !== 'files').sort((a, b) => b.avg_ms - a.avg_ms).slice(0, 8),
      most_errors: routeList.filter((r) => r.errors).sort((a, b) => b.errors - a.errors).slice(0, 8),
      page_loads: readies.length, page_ready_median_ms: pct(readies, 0.5), page_ready_p90_ms: pct(readies, 0.9),
      log: logDay, texts_and_calls: msgs,
    };
    const data = { day, timezone: tz(), version: APP_VERSION, shuttle, server };
    q('INSERT INTO daily_reports (day, built_at, data) VALUES (?, ?, ?) ON CONFLICT(day) DO UPDATE SET built_at = excluded.built_at, data = excluded.data').run(day, now(), JSON.stringify(data));
    q('DELETE FROM daily_reports WHERE day < ?').run(localDate(new Date(Date.now() - 400 * 86400000).toISOString()));
    return data;
  }
  // The report as plain text (for email and download).
  function reportText(d) {
    const s = d.shuttle; const v = d.server; const m = (x) => (x == null ? '—' : `${x} min`); const h = (x) => `${Math.floor(x / 60)}h ${String(x % 60).padStart(2, '0')}m`;
    const lines = [
      `${getSettings().dealer_name || 'Turas Lúbtha'} · daily report for ${new Date(d.day + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}`, '',
      'SHUTTLE',
      `Rides: ${s.rides} (${s.pickups} pick ups, ${s.dropoffs} drop offs) · completed ${s.completed} · cancelled ${s.cancelled} · no-shows ${s.no_shows}${s.still_open ? ` · still open ${s.still_open}` : ''}`,
      `People carried: ${s.people} · urgent: ${s.urgent} · online requests: ${s.online_requests}`,
      `On time: ${s.on_time_pct == null ? '—' : `${s.on_time_pct}%`} · avg late: ${m(s.avg_late_min)} · avg drive to pick up: ${m(s.avg_to_pickup_min)} · avg wait at pick up: ${m(s.avg_at_pickup_min)} · avg ride: ${m(s.avg_ride_min)}`,
      `Shifts: ${s.shifts} (${h(s.shift_min)}) · GPS miles: ${s.gps_miles} · GPS gaps: ${s.gps_gaps}`,
      ...s.drivers.map((x) => `  ${x.name}: ${x.rides} rides (${x.pickups} up / ${x.dropoffs} down), ${x.people} people${x.shift_min != null ? `, ${h(x.shift_min)} on shift` : ''}${x.miles != null ? `, ${x.miles} mi` : ''}${x.gps_gaps ? `, ${x.gps_gaps} GPS gaps (longest ${x.longest_gap_min} min)` : ''}`),
      '', 'SERVER',
      `Requests: ${v.requests.toLocaleString()} · server errors: ${v.errors_5xx} · refused: ${v.refused_4xx} · busiest: ${v.busiest_hour ? `${v.busiest_hour.hour} (${v.busiest_hour.requests})` : '—'}`,
      `Response time: average ${v.avg_ms ?? '—'} ms · most under ${v.p50_ms ?? '—'} ms · 95% under ${v.p95_ms ?? '—'} ms · over 1 s: ${v.slow_over_1s}`,
      `Page loads on devices: ${v.page_loads} · ready in ${v.page_ready_median_ms ?? '—'} ms typically, ${v.page_ready_p90_ms ?? '—'} ms for the slowest 10%`,
      `Log: ${v.log.errors} errors, ${v.log.warnings} warnings · texts & calls: ${v.texts_and_calls.sent} sent, ${v.texts_and_calls.failed} failed`,
      ...(v.slowest.length ? ['Slowest requests:', ...v.slowest.map((r) => `  ${r.name}: ${r.avg_ms} ms average, slowest ${r.slowest_ms} ms (${r.requests}×)`)] : []),
      ...(v.log.top_errors.length ? ['Most common errors:', ...v.log.top_errors.map((e) => `  ${e.count}× ${e.text}`)] : []),
    ];
    return lines.join('\n');
  }
  const dailyReport = (() => {
    const LAST = 'daily_report_last';
    const setLast = (v) => q("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(LAST, v);
    function tick(at = new Date()) {
      const today = localDate(at.toISOString());
      const last = getSettings()[LAST];
      if (!last) { setLast(today); return null; } // first run: start tonight
      if (last === today) return null;
      setLast(today);
      const yesterday = localDate(new Date(new Date(today + 'T12:00:00Z').getTime() - 86400000).toISOString());
      try { saveServerHours(); } catch { /* the hour numbers so far are enough */ }
      const data = buildDailyReport(yesterday);
      const to = String(getSettings().report_email || '').split(/[\s,;]+/).filter((a) => ADDR_RE.test(a));
      if (to.length && mailer.configured) {
        const text = reportText(data);
        for (const addr of to) mailer.send({ to: addr, subject: `Shuttle daily report · ${yesterday}`, text }).catch((e) => console.error(new Date().toLocaleString(), `[report] Emailing the daily report to ${addr} failed: ${e.message}`));
      }
      console.log(new Date().toLocaleString(), `[report] Saved the daily report for ${yesterday}.`);
      return data;
    }
    return { tick };
  })();
  app.locals.dailyReport = dailyReport.tick;
  // ---------- "Your year in rides": early January, to the managers, if turned on (src/yearreview.js) ----------
  const yearReview = require('../../yearreview');
  const yearManagers = () => q("SELECT name, email, lang FROM users WHERE active = 1 AND role = 'admin' AND COALESCE(support, 0) = 0 AND email LIKE '%@%'").all();
  const yearLink = () => {
    const b = String((opts.siteUrl && opts.siteUrl()) || getSettings().link_base || opts.publicUrl || getSettings().site_url || publicBase() || '').trim().replace(/\/+$/, '');
    return b ? `${b}/admin#reports` : '';
  };
  const localParts = (at) => Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz(), year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', hourCycle: 'h23' }).formatToParts(at).map((x) => [x.type, Number(x.value)]));
  function yearTick(at = new Date()) {
    const s = getSettings(); if (s.year_review !== '1' || !mailer.configured || (opts.emailsOff && opts.emailsOff())) return null;
    const p = localParts(at); if (p.month !== 1 || p.day < 2 || p.day > 14 || p.hour < 9 || p.hour >= 18) return null;
    const year = p.year - 1; if (s.year_review_sent === String(year)) return null;
    setSetting('year_review_sent', String(year));
    const st = yearReview.yearStats(q, year, tz()); if (st.rides < 10) return { year, skipped: 'quiet year' };
    const dealer = s.dealer_name || 'Your shuttle'; const to = [];
    for (const u of yearManagers()) {
      const m = yearReview.yearEmail(st, { dealer, link: yearLink(), lang: u.lang === 'es' ? 'es' : 'en' });
      mailer.send({ to: u.email, subject: m.subject, text: m.text })
        .then(() => { if (opts.logEmail) try { opts.logEmail({ kind: 'year', to: u.email, subject: m.subject }); } catch { /* fine */ } })
        .catch((e) => console.error(new Date().toLocaleString(), `[email] Year in rides to ${u.email} failed: ${e.message}`));
      to.push(u.email);
    }
    return { year, to, stats: st };
  }
  app.locals.yearTick = yearTick;
  app.get('/api/email/year-preview', requireRole('admin'), (req, res) => {
    const p = localParts(new Date()); const year = p.month <= 2 ? p.year - 1 : p.year;
    const st = yearReview.yearStats(q, year, tz());
    res.json({ year, stats: st, email: yearReview.yearEmail(st, { dealer: getSettings().dealer_name || 'Your shuttle', link: yearLink(), lang: req.user.lang === 'es' ? 'es' : 'en' }) });
  });
  if (jobsHere) setInterval(() => { if (gone()) return; try { yearTick(); } catch (e) { console.error('Year in rides failed:', e.message); } }, 600000).unref();
  app.locals.buildDailyReport = buildDailyReport;
  app.get('/api/server/daily-reports', requireRole('admin'), (req, res) => {
    res.json({ reports: q('SELECT day, built_at, data FROM daily_reports ORDER BY day DESC LIMIT 60').all().map((r) => { const d = JSON.parse(r.data); return { day: r.day, built_at: r.built_at,
      rides: d.shuttle.rides, completed: d.shuttle.completed, no_shows: d.shuttle.no_shows, on_time_pct: d.shuttle.on_time_pct, requests: d.server.requests, errors: d.server.errors_5xx + d.server.log.errors, p95_ms: d.server.p95_ms }; }),
      emailed_to: getSettings().report_email || '', time: getSettings().backup_time || '' });
  });
  app.get('/api/server/daily-reports/:day', requireRole('admin'), (req, res) => {
    const row = q('SELECT * FROM daily_reports WHERE day = ?').get(String(req.params.day));
    if (!row) return bad(res, 'No report for that day.', 404);
    const d = JSON.parse(row.data);
    if (req.query.format === 'txt') return res.type('text/plain').set('Content-Disposition', `attachment; filename="shuttle-report-${d.day}.txt"`).send(reportText(d));
    res.json({ report: d, built_at: row.built_at });
  });
  app.post('/api/server/daily-reports', requireRole('admin'), (req, res) => {
    const day = realDay(req.body && req.body.day) || localDate(now());
    try { saveServerHours(); } catch { /* fine */ }
    res.json({ report: buildDailyReport(day) });
  });
  app.locals.resetClearSchedule = customerWipe.reset;
  if (jobsHere) {
    setInterval(() => {
      if (gone()) return;
      const rest = resting();
      if (!rest) try { autoEndShifts(); } catch (e) { console.error('Auto end of shift failed:', e.message); }
      try { autoSignOut(); } catch (e) { console.error('Auto sign-out failed:', e.message); }
      if (!rest) try { dailyReport.tick(); } catch (e) { console.error('Building the daily report failed:', e.message); } // before the clear and the backup
      if (!rest) try { rideReminders(); } catch (e) { console.error('Ride reminders failed:', e.message); }
      if (!rest) try { staleNightly.tick(); } catch (e) { console.error('Closing rides left open failed:', e.message); }
      try { customerWipe.tick(); } catch (e) { console.error('Clearing customer info failed:', e.message); }
      let backedUp = null;
      if (!rest) try { backedUp = nightlyBackup.tick(); } catch (e) { console.error('Nightly backup failed:', e.message); }
      // Then a copy of every database leaves the PC (when the owner set it up).
      if (backedUp) try { monthlyBackupCheck(); } catch (e) { console.error('Backup check failed:', e.message); }
      if (backedUp && offsite() && anyPlaceOn()) offsite().run().catch((e) => console.error('Backup copies failed:', e.message));
    }, 60000).unref();
  }

  return { CHECK_EVERY_DAYS, buildDailyReport, customerWipe, keepDays, lastCheck, nightlyBackup, resetSignOutSchedule, runBackupCheck };
}

module.exports = { mountJobs };
