// Small-operator tools (each one a switch under Settings → Features, off until a manager turns it on):
//
//  - Papers: driver's license, medical card, driving record check, signed policy; each van's
//    insurance, registration, inspection, airport permit and toll tag. Managers are told 30 days,
//    7 days and on the day before something runs out. The insurance packet puts it all on one
//    printable page with the accident register, safe-driving flags and miles.
//  - Repairs and other costs per van (tires, repairs, washes…): they add to the cost per ride.
//  - Fee places (airports): each time a van goes into one counts as a trip, to check the
//    airport's per-trip bill against.
//  - Safe-driving flags from the driver's phone: going over a set speed, and hard stops.
//  - Crew car (or guest car) log: who took which car, when, and when it came back.
//  - Quick drive: a front desk person who also drives starts a shift with one tap from their own
//    page (the van they used last) and goes back to the desk with another.
//
// Mounted by app.js with what it needs (ctx).
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const PAPERS = {
  // driver papers
  license: { who: 'driver', label: 'Driver’s license', expires: true },
  medical: { who: 'driver', label: 'Medical card', expires: true },
  mvr: { who: 'driver', label: 'Driving record check', expires: true },
  policy: { who: 'driver', label: 'Signed driver policy', expires: false },
  drug_test: { who: 'driver', label: 'Drug test', expires: false },
  training: { who: 'driver', label: 'Training', expires: false },
  // van papers
  insurance: { who: 'vehicle', label: 'Insurance', expires: true },
  registration: { who: 'vehicle', label: 'Registration', expires: true },
  inspection: { who: 'vehicle', label: 'Inspection', expires: true },
  permit: { who: 'vehicle', label: 'Airport permit', expires: true },
  toll_tag: { who: 'vehicle', label: 'Toll tag / transponder', expires: true },
  other: { who: 'any', label: 'Other', expires: true },
};
const EXPENSE_KINDS = { repair: 'Repair', tires: 'Tires', service: 'Service', wash: 'Wash', insurance: 'Insurance', parking: 'Parking & tolls', other: 'Other' };
const money = (n) => Math.round(n * 100) / 100;
const r1 = (n) => Math.round(n * 10) / 10;
const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const cell = (v) => `"${String(v ?? '').replace(/"/g, '""').replace(/^([=+\-@\t\r])/, "'$1")}"`;
const csv = (rows) => rows.map((r) => r.map(cell).join(',')).join('\r\n');

function setupTables(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS papers (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      kind        TEXT NOT NULL,
      driver_id   INTEGER REFERENCES users(id) ON DELETE CASCADE,
      vehicle_id  INTEGER REFERENCES vehicles(id) ON DELETE CASCADE,
      label       TEXT,                 -- for "other"
      number      TEXT,                 -- license or policy number (shown to managers only)
      done_on     TEXT,                 -- YYYY-MM-DD: issued, signed or checked
      expires     TEXT,                 -- YYYY-MM-DD
      note        TEXT,
      warned      TEXT,                 -- the last reminder sent: 30 | 7 | 0
      updated_at  TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS expenses (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      vehicle_id  INTEGER REFERENCES vehicles(id) ON DELETE SET NULL,
      day         TEXT NOT NULL,        -- YYYY-MM-DD
      kind        TEXT NOT NULL,
      cost        REAL NOT NULL,
      odometer    INTEGER,
      vendor      TEXT,
      note        TEXT,
      by_id       INTEGER,
      created_at  TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS expenses_day ON expenses(day);
    CREATE TABLE IF NOT EXISTS fee_places (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT NOT NULL,
      lat         REAL NOT NULL,
      lng         REAL NOT NULL,
      radius_m    INTEGER NOT NULL DEFAULT 400,
      fee         REAL,                 -- what the place charges per trip (optional)
      active      INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS place_visits (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      place_id    INTEGER NOT NULL REFERENCES fee_places(id) ON DELETE CASCADE,
      vehicle_id  INTEGER REFERENCES vehicles(id) ON DELETE SET NULL,
      driver_id   INTEGER REFERENCES users(id) ON DELETE SET NULL,
      entered_at  TEXT NOT NULL,
      left_at     TEXT
    );
    CREATE INDEX IF NOT EXISTS place_visits_at ON place_visits(entered_at);
    CREATE TABLE IF NOT EXISTS driving_flags (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      driver_id   INTEGER REFERENCES users(id) ON DELETE CASCADE,
      vehicle_id  INTEGER REFERENCES vehicles(id) ON DELETE SET NULL,
      kind        TEXT NOT NULL,        -- speeding | braking
      at          TEXT NOT NULL,
      lat         REAL,
      lng         REAL,
      mph         REAL
    );
    CREATE INDEX IF NOT EXISTS driving_flags_at ON driving_flags(at);
    CREATE TABLE IF NOT EXISTS car_loans (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      vehicle_id  INTEGER REFERENCES vehicles(id) ON DELETE SET NULL,
      who         TEXT NOT NULL,
      company     TEXT,                 -- airline, crew or tail number, or room number
      phone       TEXT,
      out_at      TEXT NOT NULL,
      due_at      TEXT,
      in_at       TEXT,
      out_miles   INTEGER,
      in_miles    INTEGER,
      out_fuel    TEXT,
      in_fuel     TEXT,
      note        TEXT,
      by_id       INTEGER
    );`);
  const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  if (!cols.includes('at_place')) db.exec('ALTER TABLE users ADD COLUMN at_place INTEGER'); // the fee place the van is in now
}

function mountMore(app, ctx) {
  const { db, q, express, requireRole, featureOn, getSettings, bad, str, num, now, tz, localDate, push, quietly, jobsHere, resting, crew, IS_DRIVER, distanceKm } = ctx;
  setupTables(db);
  const managers = () => q("SELECT id FROM users WHERE active = 1 AND role = 'admin' AND COALESCE(support, 0) = 0").all().map((u) => u.id);
  const tellManagers = (msg) => { const ids = managers(); if (ids.length) quietly(push.notifyUsers(ids, msg)); };
  const today = () => localDate(now());
  const addDays = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
  const daysUntil = (day) => Math.round((Date.parse(`${day}T12:00:00Z`) - Date.parse(`${today()}T12:00:00Z`)) / 86400000);
  const prettyDay = (day) => (day ? new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' }) : '');
  const isDay = (v) => (DAY.test(String(v || '')) && !Number.isNaN(Date.parse(`${v}T12:00:00Z`)) && new Date(`${v}T12:00:00Z`).toISOString().slice(0, 10) === String(v) ? String(v) : null); // a real date (no Feb 30)

  // =====================================================================================
  // Papers
  // =====================================================================================
  const PAPER_SELECT = `SELECT p.*, u.name AS driver_name, v.name AS vehicle_name FROM papers p LEFT JOIN users u ON u.id = p.driver_id LEFT JOIN vehicles v ON v.id = p.vehicle_id`;
  const outPaper = (p) => {
    const k = PAPERS[p.kind] || PAPERS.other;
    const left = p.expires ? daysUntil(p.expires) : null;
    return { id: p.id, kind: p.kind, name: p.kind === 'other' && p.label ? p.label : k.label, label: p.label || '', driver_id: p.driver_id, driver_name: p.driver_name || null,
      vehicle_id: p.vehicle_id, vehicle_name: p.vehicle_name || null, number: p.number || '', done_on: p.done_on || '', expires: p.expires || '', note: p.note || '',
      days_left: left, state: left == null ? 'ok' : left < 0 ? 'expired' : left <= 30 ? 'soon' : 'ok' };
  };
  function cleanPaper(b, old = {}) {
    const kind = b.kind !== undefined ? String(b.kind) : old.kind;
    if (!Object.hasOwn(PAPERS, kind)) return { error: 'Pick what kind of paper this is.' };
    const who = PAPERS[kind].who;
    let driverId = b.driver_id !== undefined ? num(b.driver_id) : old.driver_id; let vehicleId = b.vehicle_id !== undefined ? num(b.vehicle_id) : old.vehicle_id;
    if (who === 'driver') vehicleId = null; if (who === 'vehicle') driverId = null;
    if (driverId && !q('SELECT 1 FROM users WHERE id = ?').get(driverId)) return { error: 'That person was not found.' };
    if (vehicleId && !q('SELECT 1 FROM vehicles WHERE id = ?').get(vehicleId)) return { error: 'That vehicle was not found.' };
    if (who === 'driver' && !driverId) return { error: 'Pick the driver.' };
    if (who === 'vehicle' && !vehicleId) return { error: 'Pick the vehicle.' };
    if (who === 'any' && !driverId && !vehicleId) return { error: 'Pick a driver or a vehicle.' };
    const day = (k) => { const v = b[k] !== undefined ? b[k] : old[k]; if (v == null || v === '') return { v: null }; const d = isDay(v); return d ? { v: d } : { error: true }; };
    const done = day('done_on'); const exp = day('expires');
    if (done.error || exp.error) return { error: 'Dates need to look like 2027-03-31.' };
    if (PAPERS[kind].expires && !exp.v && !done.v) return { error: 'Add the date it runs out (or the date it was done).' };
    const pick = (k, max) => (b[k] !== undefined ? str(b[k], max) || null : old[k] ?? null);
    return { p: { kind, driver_id: driverId || null, vehicle_id: vehicleId || null, label: kind === 'other' ? pick('label', 60) : null, number: pick('number', 40), done_on: done.v, expires: exp.v, note: pick('note', 300) } };
  }
  app.get('/api/papers', requireRole('admin'), (req, res) => {
    const list = q(`${PAPER_SELECT} ORDER BY p.expires IS NULL, p.expires, p.id`).all().map(outPaper);
    res.json({ papers: list, kinds: Object.entries(PAPERS).map(([key, k]) => ({ key, label: k.label, who: k.who, expires: k.expires })),
      drivers: q(`SELECT u.id, u.name FROM users u WHERE u.active = 1 AND ${IS_DRIVER('u')} ORDER BY u.name`).all(),
      vehicles: q("SELECT id, name FROM vehicles WHERE status <> 'retired' ORDER BY name").all() });
  });
  app.post('/api/papers', requireRole('admin'), (req, res) => {
    const { p, error } = cleanPaper(req.body || {}); if (error) return bad(res, error);
    const id = Number(q('INSERT INTO papers (kind, driver_id, vehicle_id, label, number, done_on, expires, note, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(p.kind, p.driver_id, p.vehicle_id, p.label, p.number, p.done_on, p.expires, p.note, now()).lastInsertRowid);
    res.status(201).json({ paper: outPaper(q(`${PAPER_SELECT} WHERE p.id = ?`).get(id)) });
  });
  app.patch('/api/papers/:id', requireRole('admin'), (req, res) => {
    const old = q('SELECT * FROM papers WHERE id = ?').get(Number(req.params.id)); if (!old) return bad(res, 'Not found.', 404);
    const { p, error } = cleanPaper(req.body || {}, old); if (error) return bad(res, error);
    q('UPDATE papers SET kind = ?, driver_id = ?, vehicle_id = ?, label = ?, number = ?, done_on = ?, expires = ?, note = ?, warned = ?, updated_at = ? WHERE id = ?')
      .run(p.kind, p.driver_id, p.vehicle_id, p.label, p.number, p.done_on, p.expires, p.note, p.expires === old.expires ? old.warned : null, now(), old.id);
    res.json({ paper: outPaper(q(`${PAPER_SELECT} WHERE p.id = ?`).get(old.id)) });
  });
  app.delete('/api/papers/:id', requireRole('admin'), (req, res) => { q('DELETE FROM papers WHERE id = ?').run(Number(req.params.id)); res.json({ ok: true }); });
  // Reminders: 30 days before, 7 days before, and once it has run out.
  function paperReminders() {
    if (!featureOn('records')) return 0;
    let n = 0;
    for (const row of q(`${PAPER_SELECT} WHERE p.expires IS NOT NULL`).all()) {
      const p = outPaper(row); const left = p.days_left;
      const stage = left < 0 ? '0' : left <= 7 ? '7' : left <= 30 ? '30' : null;
      const rank = { 30: 1, 7: 2, 0: 3 };
      if (!stage || (rank[row.warned] || 0) >= rank[stage]) continue; // told about this (or something closer) already
      q('UPDATE papers SET warned = ? WHERE id = ?').run(stage, row.id);
      const whose = p.driver_name || p.vehicle_name || '';
      tellManagers({ title: left < 0 ? `📄 ${p.name} ran out${whose ? ` · ${whose}` : ''}` : `📄 ${p.name} runs out in ${left} day${left === 1 ? '' : 's'}${whose ? ` · ${whose}` : ''}`,
        body: `${left < 0 ? 'Ran out' : 'Runs out'} ${prettyDay(p.expires)}. Update it under Vehicles → Papers.`, tag: `paper-${row.id}`, url: '/admin#vehicles' });
      n++;
    }
    return n;
  }
  app.locals.paperReminders = paperReminders;

  // The insurance packet: one printable page for the agent at renewal time.
  app.get('/api/papers/packet', requireRole('admin'), (req, res) => {
    const s = getSettings(); const to = today(); const from = addDays(to, -365);
    const lo = new Date(`${from}T00:00:00Z`).toISOString(); const hi = new Date(Date.parse(`${to}T00:00:00Z`) + 2 * 86400000).toISOString();
    const vans = q("SELECT * FROM vehicles WHERE use = 'shuttle' AND status <> 'retired' ORDER BY name").all();
    const drivers = q(`SELECT u.id, u.name, u.created_at FROM users u WHERE u.active = 1 AND ${IS_DRIVER('u')} AND COALESCE(u.support, 0) = 0 ORDER BY u.name`).all();
    const papers = q(`${PAPER_SELECT}`).all().map(outPaper);
    const paperOf = (key, kind, id) => papers.filter((p) => p.kind === kind && p[key] === id).sort((a, b) => String(b.expires || b.done_on).localeCompare(String(a.expires || a.done_on)))[0];
    const miles = q('SELECT vehicle_id, SUM(miles) AS mi FROM shifts WHERE started_at >= ? GROUP BY vehicle_id').all(lo);
    const milesOf = (id) => r1((miles.find((m) => m.vehicle_id === id) || {}).mi || 0);
    const rides = q("SELECT COUNT(*) AS n, SUM(passengers) AS p FROM rides WHERE status = 'completed' AND scheduled_at >= ?").get(lo);
    const incidents = crew ? crew.incidentsOn(new Date(Date.parse(lo) - 2 * 365 * 86400000).toISOString(), hi) : [];
    const flags = featureOn('safedriving') ? q('SELECT driver_id, kind, COUNT(*) AS n FROM driving_flags WHERE at >= ? GROUP BY driver_id, kind').all(lo) : [];
    const flagOf = (id, kind) => (flags.find((f) => f.driver_id === id && f.kind === kind) || {}).n || 0;
    const checks = q('SELECT COUNT(*) AS n FROM vehicle_checks WHERE at >= ?').get(lo).n;
    const d = (p) => (p ? `${escHtml(p.expires ? prettyDay(p.expires) : prettyDay(p.done_on))}${p.state === 'expired' ? ' <b class="bad">(ran out)</b>' : p.state === 'soon' ? ' <b class="warn">(soon)</b>' : ''}` : '<span class="muted">—</span>');
    const yn = (v) => (v === true ? 'Yes' : v === false ? 'No' : '—');
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Insurance packet · ${escHtml(s.dealer_name || 'Shuttle')}</title>
<style>body{font:13px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#142d4e;margin:0;padding:24px;max-width:1000px}h1{font-size:22px;margin:0 0 2px}h2{font-size:15px;margin:22px 0 6px;border-bottom:2px solid #142d4e;padding-bottom:3px}
table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:4px 6px;border-bottom:1px solid #d8dee6;vertical-align:top}th{font-size:11px;text-transform:uppercase;letter-spacing:.03em;color:#52606d}
.muted{color:#7b8794}.bad{color:#b91c1c}.warn{color:#b45309}.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-top:10px}.box{border:1px solid #d8dee6;border-radius:8px;padding:8px}.box b{display:block;font-size:18px}
.bar{margin-bottom:14px}.bar button{font:inherit;padding:6px 14px;border-radius:8px;border:1px solid #142d4e;background:#142d4e;color:#fff;cursor:pointer}@media print{.bar{display:none}body{padding:0}}@media(max-width:640px){.grid{grid-template-columns:repeat(2,1fr)}table{font-size:12px}}</style></head><body>
<div class="bar"><button onclick="print()">Print or save as PDF</button></div>
<h1>${escHtml(s.dealer_name || 'Our shuttle')}: shuttle safety and records</h1>
<div class="muted">${escHtml(s.dealer_address || '')} · Prepared ${escHtml(prettyDay(to))} · Covers ${escHtml(prettyDay(from))} to ${escHtml(prettyDay(to))}</div>
<div class="grid"><div class="box"><b>${vans.length}</b>vans</div><div class="box"><b>${drivers.length}</b>drivers</div><div class="box"><b>${(rides.n || 0).toLocaleString('en-US')}</b>rides (${(rides.p || 0).toLocaleString('en-US')} riders)</div><div class="box"><b>${Math.round(vans.reduce((n, v) => n + milesOf(v.id), 0)).toLocaleString('en-US')}</b>miles driven (from GPS)</div></div>
<h2>Vans</h2><table><tr><th>Van</th><th>Year / model</th><th>VIN</th><th>Plate</th><th>Seats</th><th>Miles, 12 months</th><th>Insurance</th><th>Registration</th><th>Inspection</th></tr>
${vans.map((v) => `<tr><td>${escHtml(v.name)}</td><td>${escHtml([v.year, v.make_model].filter(Boolean).join(' '))}</td><td>${escHtml(v.vin || '')}</td><td>${escHtml(v.plate || '')}</td><td>${v.seats || ''}</td><td>${milesOf(v.id).toLocaleString('en-US')}</td><td>${d(paperOf('vehicle_id', 'insurance', v.id))}</td><td>${d(paperOf('vehicle_id', 'registration', v.id))}</td><td>${d(paperOf('vehicle_id', 'inspection', v.id))}</td></tr>`).join('') || '<tr><td colspan="9" class="muted">No vans.</td></tr>'}</table>
<h2>Drivers</h2><table><tr><th>Driver</th><th>Driving since</th><th>License runs out</th><th>Driving record checked</th><th>Signed policy</th><th>Medical card</th>${flags.length || featureOn('safedriving') ? '<th>Speeding flags</th><th>Hard stops</th>' : ''}</tr>
${drivers.map((u) => { const mvr = paperOf('driver_id', 'mvr', u.id); const pol = paperOf('driver_id', 'policy', u.id); return `<tr><td>${escHtml(u.name)}</td><td>${escHtml(prettyDay(String(u.created_at || '').slice(0, 10)))}</td><td>${d(paperOf('driver_id', 'license', u.id))}</td><td>${mvr ? escHtml(prettyDay(mvr.done_on || mvr.expires)) : '<span class="muted">—</span>'}</td><td>${pol ? escHtml(prettyDay(pol.done_on)) : '<span class="muted">—</span>'}</td><td>${d(paperOf('driver_id', 'medical', u.id))}</td>${featureOn('safedriving') ? `<td>${flagOf(u.id, 'speeding')}</td><td>${flagOf(u.id, 'braking')}</td>` : ''}</tr>`; }).join('') || '<tr><td colspan="8" class="muted">No drivers.</td></tr>'}</table>
<h2>Accidents and damage, last 3 years</h2><table><tr><th>Date</th><th>Type</th><th>Van</th><th>Driver</th><th>Anyone hurt</th><th>Police</th><th>What happened</th><th>Status</th></tr>
${incidents.map((i) => `<tr><td>${escHtml(prettyDay(localDate(i.at)))}</td><td>${escHtml(i.kind_name)}</td><td>${escHtml(i.vehicle_name || '')}</td><td>${escHtml(i.driver || '')}</td><td>${yn((i.details || {}).injuries)}</td><td>${escHtml((i.details || {}).police_report || yn((i.details || {}).police_called))}</td><td>${escHtml(i.note)}</td><td>${i.status === 'fixed' ? 'Closed' : 'Open'}</td></tr>`).join('') || '<tr><td colspan="8" class="muted">None reported.</td></tr>'}</table>
<h2>Safety habits</h2><p>Pre-shift van checks done in the last 12 months: <b>${checks.toLocaleString('en-US')}</b>.${featureOn('safedriving') ? ' Speeding and hard-stop flags come from the drivers’ phones while on shift.' : ''} Customers track the van live, and every ride has a time stamp for pick up and drop off.</p>
<p class="muted">Made with Turas Lúbtha from the shuttle’s own records.</p></body></html>`;
    res.type('html').set('Cache-Control', 'no-store').send(html);
  });

  // =====================================================================================
  // Repairs and other costs per van
  // =====================================================================================
  const EXP_SELECT = 'SELECT e.*, v.name AS vehicle_name FROM expenses e LEFT JOIN vehicles v ON v.id = e.vehicle_id';
  const outExpense = (e) => ({ id: e.id, vehicle_id: e.vehicle_id, vehicle_name: e.vehicle_name || null, day: e.day, kind: e.kind, kind_name: EXPENSE_KINDS[e.kind] || 'Other', cost: e.cost, odometer: e.odometer, vendor: e.vendor || '', note: e.note || '' });
  function cleanExpense(b, old = {}) {
    const kind = b.kind !== undefined ? String(b.kind) : old.kind; if (!Object.hasOwn(EXPENSE_KINDS, kind)) return { error: 'Pick what it was for.' };
    const day = b.day !== undefined ? isDay(b.day) : old.day; if (!day) return { error: 'Add the date.' };
    const cost = b.cost !== undefined ? num(b.cost) : old.cost; if (cost == null || cost < 0 || cost > 100000) return { error: 'Enter what it cost.' };
    const vid = b.vehicle_id !== undefined ? num(b.vehicle_id) : old.vehicle_id; if (vid && !q('SELECT 1 FROM vehicles WHERE id = ?').get(vid)) return { error: 'That vehicle was not found.' };
    const odo = b.odometer !== undefined ? num(b.odometer) : old.odometer; if (odo != null && (odo < 0 || odo > 2000000)) return { error: 'That odometer reading doesn’t look right.' };
    const pick = (k, max) => (b[k] !== undefined ? str(b[k], max) || null : old[k] ?? null);
    return { e: { kind, day, cost: money(cost), vehicle_id: vid || null, odometer: odo != null ? Math.round(odo) : null, vendor: pick('vendor', 80), note: pick('note', 300) } };
  }
  app.get('/api/expenses', requireRole('admin'), (req, res) => {
    const to = isDay(req.query.to) || today(); const from = isDay(req.query.from) || addDays(to, -90);
    const rows = q(`${EXP_SELECT} WHERE e.day >= ? AND e.day <= ? ORDER BY e.day DESC, e.id DESC`).all(from, to).map(outExpense);
    if (req.query.format === 'csv') {
      return res.type('text/csv').set('Content-Disposition', `attachment; filename="van-costs-${from}-to-${to}.csv"`)
        .send(csv([['Date', 'Vehicle', 'What', 'Cost', 'Odometer', 'Shop or vendor', 'Note'], ...rows.map((e) => [e.day, e.vehicle_name || '', e.kind_name, e.cost.toFixed(2), e.odometer ?? '', e.vendor, e.note])]));
    }
    const byVan = {}; for (const e of rows) { const k = e.vehicle_name || 'No vehicle'; byVan[k] = money((byVan[k] || 0) + e.cost); }
    res.json({ from, to, expenses: rows, total: money(rows.reduce((n, e) => n + e.cost, 0)), by_vehicle: byVan, kinds: EXPENSE_KINDS });
  });
  app.post('/api/expenses', requireRole('admin'), (req, res) => {
    const { e, error } = cleanExpense(req.body || {}); if (error) return bad(res, error);
    const id = Number(q('INSERT INTO expenses (vehicle_id, day, kind, cost, odometer, vendor, note, by_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(e.vehicle_id, e.day, e.kind, e.cost, e.odometer, e.vendor, e.note, req.user.id, now()).lastInsertRowid);
    if (e.odometer != null && e.vehicle_id) q('UPDATE vehicles SET mileage = ?, mileage_at = ? WHERE id = ? AND (mileage IS NULL OR mileage < ?)').run(e.odometer, now(), e.vehicle_id, e.odometer);
    res.status(201).json({ expense: outExpense(q(`${EXP_SELECT} WHERE e.id = ?`).get(id)) });
  });
  app.patch('/api/expenses/:id', requireRole('admin'), (req, res) => {
    const old = q('SELECT * FROM expenses WHERE id = ?').get(Number(req.params.id)); if (!old) return bad(res, 'Not found.', 404);
    const { e, error } = cleanExpense(req.body || {}, old); if (error) return bad(res, error);
    q('UPDATE expenses SET vehicle_id = ?, day = ?, kind = ?, cost = ?, odometer = ?, vendor = ?, note = ? WHERE id = ?').run(e.vehicle_id, e.day, e.kind, e.cost, e.odometer, e.vendor, e.note, old.id);
    res.json({ expense: outExpense(q(`${EXP_SELECT} WHERE e.id = ?`).get(old.id)) });
  });
  app.delete('/api/expenses/:id', requireRole('admin'), (req, res) => { q('DELETE FROM expenses WHERE id = ?').run(Number(req.params.id)); res.json({ ok: true }); });
  // For the cost report: repairs and other costs in a date range (local days).
  ctx.expensesIn = (fromDay, toDay) => (featureOn('expenses') ? q('SELECT day, cost FROM expenses WHERE day >= ? AND day <= ?').all(fromDay, toDay) : []);

  // =====================================================================================
  // Fee places (airports): trips in and out, per van
  // =====================================================================================
  const outPlace = (p) => ({ id: p.id, name: p.name, lat: p.lat, lng: p.lng, radius_m: p.radius_m, fee: p.fee, active: !!p.active });
  function cleanPlace(b, old = {}) {
    const name = b.name !== undefined ? str(b.name, 60) : old.name; if (!name) return { error: 'Give the place a name, like "Airport terminal".' };
    const lat = b.lat !== undefined ? num(b.lat) : old.lat; const lng = b.lng !== undefined ? num(b.lng) : old.lng;
    if (lat == null || lng == null || Math.abs(lat) > 90 || Math.abs(lng) > 180) return { error: 'Tap the map where the place is.' };
    const radius = b.radius_m !== undefined ? Math.round(num(b.radius_m) || 0) : old.radius_m;
    if (!(radius >= 50 && radius <= 3000)) return { error: 'The circle should be between 50 and 3,000 meters across.' };
    const fee = b.fee !== undefined ? (b.fee === '' || b.fee == null ? null : num(b.fee)) : old.fee;
    if (fee != null && (fee < 0 || fee > 1000)) return { error: 'That fee doesn’t look right.' };
    return { p: { name, lat, lng, radius_m: radius, fee: fee != null ? money(fee) : null, active: b.active !== undefined ? (b.active ? 1 : 0) : (old.active ?? 1) } };
  }
  app.get('/api/places', requireRole('admin'), (req, res) => res.json({ places: q('SELECT * FROM fee_places ORDER BY name').all().map(outPlace) }));
  app.post('/api/places', requireRole('admin'), (req, res) => {
    if (q('SELECT COUNT(*) AS n FROM fee_places').get().n >= 20) return bad(res, 'Up to 20 places.');
    const { p, error } = cleanPlace(req.body || {}); if (error) return bad(res, error);
    const id = Number(q('INSERT INTO fee_places (name, lat, lng, radius_m, fee, active) VALUES (?, ?, ?, ?, ?, ?)').run(p.name, p.lat, p.lng, p.radius_m, p.fee, p.active).lastInsertRowid);
    placesCache = null;
    res.status(201).json({ place: outPlace(q('SELECT * FROM fee_places WHERE id = ?').get(id)) });
  });
  app.patch('/api/places/:id', requireRole('admin'), (req, res) => {
    const old = q('SELECT * FROM fee_places WHERE id = ?').get(Number(req.params.id)); if (!old) return bad(res, 'Not found.', 404);
    const { p, error } = cleanPlace(req.body || {}, old); if (error) return bad(res, error);
    q('UPDATE fee_places SET name = ?, lat = ?, lng = ?, radius_m = ?, fee = ?, active = ? WHERE id = ?').run(p.name, p.lat, p.lng, p.radius_m, p.fee, p.active, old.id);
    placesCache = null;
    res.json({ place: outPlace(q('SELECT * FROM fee_places WHERE id = ?').get(old.id)) });
  });
  app.delete('/api/places/:id', requireRole('admin'), (req, res) => { q('DELETE FROM fee_places WHERE id = ?').run(Number(req.params.id)); placesCache = null; res.json({ ok: true }); });
  let placesCache = null; let placesAt = 0;
  const activePlaces = () => { if (!placesCache || Date.now() - placesAt > 30000) { placesCache = q('SELECT * FROM fee_places WHERE active = 1').all(); placesAt = Date.now(); } return placesCache; };
  // Trips per place and van in a month (or a date range), with the fee they'd come to.
  app.get('/api/reports/places', requireRole('admin'), (req, res) => {
    const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(req.query.month || '')) ? String(req.query.month) : today().slice(0, 7);
    const from = `${month}-01`; const next = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 1)).toISOString().slice(0, 10);
    const lo = new Date(Date.parse(`${from}T00:00:00Z`) - 86400000).toISOString(); const hi = new Date(Date.parse(`${next}T00:00:00Z`) + 86400000).toISOString();
    const rows = q(`SELECT pv.*, p.name AS place, p.fee, v.name AS vehicle, u.name AS driver FROM place_visits pv JOIN fee_places p ON p.id = pv.place_id
                    LEFT JOIN vehicles v ON v.id = pv.vehicle_id LEFT JOIN users u ON u.id = pv.driver_id WHERE pv.entered_at >= ? AND pv.entered_at < ? ORDER BY pv.entered_at`).all(lo, hi)
      .filter((r) => localDate(r.entered_at).slice(0, 7) === month);
    if (req.query.format === 'csv') {
      const time = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-US', { timeZone: tz(), hour: 'numeric', minute: '2-digit' }) : '');
      return res.type('text/csv').set('Content-Disposition', `attachment; filename="place-trips-${month}.csv"`)
        .send(csv([['Date', 'Place', 'Vehicle', 'Driver', 'In', 'Out', 'Minutes'], ...rows.map((r) => [localDate(r.entered_at), r.place, r.vehicle || '', r.driver || '', time(r.entered_at), time(r.left_at), r.left_at ? Math.round((Date.parse(r.left_at) - Date.parse(r.entered_at)) / 60000) : ''])]));
    }
    const sum = {};
    for (const r of rows) { const k = `${r.place}|${r.vehicle || ''}`; if (!sum[k]) sum[k] = { place: r.place, vehicle: r.vehicle || null, trips: 0, fee: r.fee }; sum[k].trips++; }
    const list = Object.values(sum).sort((a, b) => a.place.localeCompare(b.place) || String(a.vehicle).localeCompare(String(b.vehicle))).map((x) => ({ ...x, cost: x.fee != null ? money(x.fee * x.trips) : null }));
    res.json({ month, trips: rows.length, rows: list, fees: money(list.reduce((n, x) => n + (x.cost || 0), 0)) });
  });

  // =====================================================================================
  // Every location the driver's phone sends: fee places and safe-driving flags
  // =====================================================================================
  const flagMph = () => { const n = Number(getSettings().speed_flag_mph); return n >= 40 && n <= 100 ? n : 75; };
  const lastFlag = new Map(); // driver|kind -> ms (one flag per 5 minutes of the same kind)
  ctx.onLocation = (u, spot) => {
    if (!u.on_duty) return;
    if (featureOn('places')) {
      const inside = activePlaces().find((p) => distanceKm({ lat: p.lat, lng: p.lng }, spot) * 1000 <= p.radius_m);
      const was = u.at_place || null;
      if (inside && inside.id !== was) {
        if (was) q('UPDATE place_visits SET left_at = ? WHERE driver_id = ? AND place_id = ? AND left_at IS NULL').run(now(), u.id, was);
        // GPS drifting over the edge doesn't count twice: a visit that ended under 5 minutes ago carries on.
        const recent = q('SELECT id FROM place_visits WHERE place_id = ? AND driver_id = ? AND left_at >= ? ORDER BY id DESC LIMIT 1').get(inside.id, u.id, new Date(Date.now() - 5 * 60000).toISOString());
        if (recent) q('UPDATE place_visits SET left_at = NULL WHERE id = ?').run(recent.id);
        else q('INSERT INTO place_visits (place_id, vehicle_id, driver_id, entered_at) VALUES (?, ?, ?, ?)').run(inside.id, u.vehicle_id || null, u.id, now());
        q('UPDATE users SET at_place = ? WHERE id = ?').run(inside.id, u.id);
      } else if (!inside && was) {
        q('UPDATE place_visits SET left_at = ? WHERE driver_id = ? AND place_id = ? AND left_at IS NULL').run(now(), u.id, was);
        q('UPDATE users SET at_place = NULL WHERE id = ?').run(u.id);
      }
    }
    if (featureOn('safedriving') && spot.speed != null && spot.speed >= 0 && spot.speed < 70) {
      const mph = spot.speed * 2.237;
      const flag = (kind, value) => {
        const key = `${u.id}|${kind}`; if (Date.now() - (lastFlag.get(key) || 0) < 5 * 60000) return;
        lastFlag.set(key, Date.now());
        q('INSERT INTO driving_flags (driver_id, vehicle_id, kind, at, lat, lng, mph) VALUES (?, ?, ?, ?, ?, ?, ?)').run(u.id, u.vehicle_id || null, kind, now(), spot.lat, spot.lng, r1(value));
      };
      if (mph >= flagMph()) flag('speeding', mph);
      // A hard stop: slowing by more than about 8 mph a second (0.35 g), between two readings a few seconds apart.
      const dt = u.last_loc_at ? (Date.now() - Date.parse(u.last_loc_at)) / 1000 : null;
      if (u.last_speed != null && dt && dt >= 1 && dt <= 6 && (u.last_speed - spot.speed) / dt >= 3.5 && u.last_speed * 2.237 >= 15) flag('braking', u.last_speed * 2.237);
    }
  };
  app.get('/api/reports/driving', requireRole('admin'), (req, res) => {
    const days = [7, 30, 90, 365].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
    const since = new Date(Date.now() - days * 86400000).toISOString();
    const flags = q('SELECT f.*, u.name AS driver_name, v.name AS vehicle_name FROM driving_flags f LEFT JOIN users u ON u.id = f.driver_id LEFT JOIN vehicles v ON v.id = f.vehicle_id WHERE f.at >= ? ORDER BY f.at DESC').all(since);
    const miles = q('SELECT driver_id, SUM(miles) AS mi FROM shifts WHERE started_at >= ? GROUP BY driver_id').all(since);
    const people = {};
    for (const f of flags) { if (!people[f.driver_id]) people[f.driver_id] = { driver_id: f.driver_id, name: f.driver_name || 'Former driver', speeding: 0, braking: 0, top_mph: 0 }; const p = people[f.driver_id]; p[f.kind]++; if (f.kind === 'speeding') p.top_mph = Math.max(p.top_mph, f.mph || 0); }
    for (const m of miles) if (people[m.driver_id]) people[m.driver_id].miles = r1(m.mi || 0);
    const list = Object.values(people).map((p) => ({ ...p, per_100mi: p.miles ? r1(((p.speeding + p.braking) / p.miles) * 100) : null })).sort((a, b) => (b.speeding + b.braking) - (a.speeding + a.braking));
    res.json({ days, speed_mph: flagMph(), drivers: list, recent: flags.slice(0, 30).map((f) => ({ at: f.at, kind: f.kind, mph: f.mph, driver: f.driver_name || '', vehicle: f.vehicle_name || '', lat: f.lat, lng: f.lng })) });
  });

  // =====================================================================================
  // Crew car (or guest car) log
  // =====================================================================================
  const LOAN_SELECT = 'SELECT l.*, v.name AS vehicle_name, u.name AS by_name FROM car_loans l LEFT JOIN vehicles v ON v.id = l.vehicle_id LEFT JOIN users u ON u.id = l.by_id';
  const FUEL_LEVELS = ['empty', '1/4', '1/2', '3/4', 'full'];
  const outLoan = (l) => ({ id: l.id, vehicle_id: l.vehicle_id, vehicle_name: l.vehicle_name || null, who: l.who, company: l.company || '', phone: l.phone || '', out_at: l.out_at, due_at: l.due_at, in_at: l.in_at,
    out_miles: l.out_miles, in_miles: l.in_miles, out_fuel: l.out_fuel || '', in_fuel: l.in_fuel || '', note: l.note || '', by: l.by_name || null,
    miles: l.in_miles != null && l.out_miles != null ? l.in_miles - l.out_miles : null, late: !l.in_at && l.due_at && Date.parse(l.due_at) < Date.now() });
  app.get('/api/car-loans', requireRole('advisor'), (req, res) => {
    const out = q(`${LOAN_SELECT} WHERE l.in_at IS NULL ORDER BY l.out_at`).all().map(outLoan);
    const back = q(`${LOAN_SELECT} WHERE l.in_at IS NOT NULL ORDER BY l.in_at DESC LIMIT 30`).all().map(outLoan);
    const busy = new Set(out.map((l) => l.vehicle_id));
    res.json({ out, back, fuel_levels: FUEL_LEVELS, cars: q("SELECT id, name, use, mileage FROM vehicles WHERE status = 'available' ORDER BY use = 'shuttle', name").all().map((v) => ({ ...v, out: busy.has(v.id) })) });
  });
  app.get('/api/car-loans.csv', requireRole('admin'), (req, res) => {
    const rows = q(`${LOAN_SELECT} ORDER BY l.out_at DESC LIMIT 2000`).all().map(outLoan);
    const t = (iso) => (iso ? new Date(iso).toLocaleString('en-US', { timeZone: tz(), dateStyle: 'short', timeStyle: 'short' }) : '');
    res.type('text/csv').set('Content-Disposition', 'attachment; filename="car-log.csv"')
      .send(csv([['Car', 'Who', 'Company / crew', 'Phone', 'Out', 'Due', 'Back', 'Miles out', 'Miles in', 'Miles', 'Fuel out', 'Fuel in', 'Note', 'Logged by'],
        ...rows.map((l) => [l.vehicle_name || '', l.who, l.company, l.phone, t(l.out_at), t(l.due_at), t(l.in_at), l.out_miles ?? '', l.in_miles ?? '', l.miles ?? '', l.out_fuel, l.in_fuel, l.note, l.by || ''])]));
  });
  app.post('/api/car-loans', requireRole('advisor'), (req, res) => {
    const b = req.body || {};
    const v = q('SELECT * FROM vehicles WHERE id = ?').get(num(b.vehicle_id)); if (!v) return bad(res, 'Pick the car.');
    if (v.status !== 'available') return bad(res, 'That car isn’t available.');
    if (q('SELECT 1 FROM users WHERE vehicle_id = ? AND on_duty = 1').get(v.id)) return bad(res, 'A driver is using that van on the shuttle right now.');
    if (q('SELECT 1 FROM car_loans WHERE vehicle_id = ? AND in_at IS NULL').get(v.id)) return bad(res, 'That car is already out.');
    const who = str(b.who, 80); if (!who) return bad(res, 'Who is taking the car?');
    const hours = num(b.hours); if (hours != null && (hours <= 0 || hours > 24 * 14)) return bad(res, 'Pick when it’s due back.');
    const miles = num(b.out_miles); if (miles != null && (miles < 0 || miles > 2000000)) return bad(res, 'That mileage doesn’t look right.');
    const fuel = FUEL_LEVELS.includes(b.out_fuel) ? b.out_fuel : null;
    const id = Number(q('INSERT INTO car_loans (vehicle_id, who, company, phone, out_at, due_at, out_miles, out_fuel, note, by_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(v.id, who, str(b.company, 80) || null, str(b.phone, 30) || null, now(), hours ? new Date(Date.now() + hours * 3600000).toISOString() : null, miles != null ? Math.round(miles) : (v.mileage ?? null), fuel, str(b.note, 300) || null, req.user.id).lastInsertRowid);
    res.status(201).json({ loan: outLoan(q(`${LOAN_SELECT} WHERE l.id = ?`).get(id)) });
  });
  app.post('/api/car-loans/:id/back', requireRole('advisor'), (req, res) => {
    const l = q('SELECT * FROM car_loans WHERE id = ?').get(Number(req.params.id)); if (!l) return bad(res, 'Not found.', 404);
    if (l.in_at) return bad(res, 'That car is already back.');
    const b = req.body || {};
    const miles = num(b.in_miles); if (miles != null && (miles < 0 || miles > 2000000 || (l.out_miles != null && miles < l.out_miles))) return bad(res, 'The mileage back should be at least the mileage out.');
    const fuel = FUEL_LEVELS.includes(b.in_fuel) ? b.in_fuel : null;
    const note = str(b.note, 300);
    q('UPDATE car_loans SET in_at = ?, in_miles = ?, in_fuel = ?, note = ? WHERE id = ?').run(now(), miles != null ? Math.round(miles) : null, fuel, note ? (l.note ? `${l.note}\n${note}` : note) : l.note, l.id);
    if (miles != null && l.vehicle_id) q('UPDATE vehicles SET mileage = ?, mileage_at = ? WHERE id = ? AND (mileage IS NULL OR mileage < ?)').run(Math.round(miles), now(), l.vehicle_id, Math.round(miles));
    res.json({ loan: outLoan(q(`${LOAN_SELECT} WHERE l.id = ?`).get(l.id)) });
  });
  app.delete('/api/car-loans/:id', requireRole('admin'), (req, res) => { q('DELETE FROM car_loans WHERE id = ?').run(Number(req.params.id)); res.json({ ok: true }); });

  // Every hour: papers running out, and cars that are late back (told once).
  const lateTold = new Set();
  function hourly() {
    paperReminders();
    if (featureOn('crewcar')) {
      for (const l of q(`${LOAN_SELECT} WHERE l.in_at IS NULL AND l.due_at IS NOT NULL AND l.due_at < ?`).all(now())) {
        if (lateTold.has(l.id)) continue; lateTold.add(l.id);
        tellManagers({ title: `🚗 ${l.vehicle_name || 'A car'} is late back`, body: `${l.who}${l.company ? ` (${l.company})` : ''} was due back ${new Date(l.due_at).toLocaleTimeString('en-US', { timeZone: tz(), hour: 'numeric', minute: '2-digit' })}.`, tag: `loan-${l.id}`, url: '/admin#vehicles' });
      }
    }
  }
  app.locals.moreHourly = hourly;
  const runHourly = () => { if (resting()) return; try { hourly(); } catch (e) { console.error('Papers check failed:', e.message); } };
  if (jobsHere) { setTimeout(runHourly, 90000).unref(); setInterval(runHourly, 3600000).unref(); }

  return { PAPERS, EXPENSE_KINDS };
}

module.exports = { mountMore, PAPERS, EXPENSE_KINDS };
