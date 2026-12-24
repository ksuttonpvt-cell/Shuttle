// Groups: one business with several locations.
//
// Each location is still its own business, with its own database, staff, vans, rides, customers and
// settings, so the locations run as separate places day to day. The group (in the directory) only
// says which locations belong together. That lets:
//   - a manager add a new location from inside the business (Settings → Locations),
//   - people with an account at several locations move between them without signing in again,
//   - managers see every location side by side (today's rides, late rides, drivers on shift),
//   - one bill: other locations go on one location's subscription as lines, so the group pays once,
//   - a location ask another for help with a ride (the van is full, nobody's free). The location
//     that helps takes the ride onto its own board; the first one's ride closes with a note and its
//     tracking link sends the customer on. A location only gets asked if it said yes to helping.
// A small shop is never in a group and sees none of this.

// The settings a new location starts with, copied from the location it was added from: the kind of
// business and how it looks. Its address, phone, hours and everything else are its own.
const COPY_SETTINGS = ['business_type', 'place_word', 'timezone', 'look', 'brand_color', 'brand_dark', 'brand_name',
  'brand_logo', 'brand_logo_v', 'brand_logo_light', 'brand_logo_light_v', 'brand_icon_512', 'brand_icon_192', 'brand_icon_180', 'brand_icon_v',
  'brand_banner', 'brand_banner_v'];
const MAX_LOCATIONS = 30;
const OPEN = "('requested','assigned','en_route','onboard')";

const HELP_OPEN = ['requested', 'assigned']; // a ride another location can still take over
const HELP_KEEP_MS = 24 * 3600000; // answered requests show for a day

function createGroupKit({ businesses, log = () => {} }) {
  const dir = businesses.db;
  // Help between locations. ride holds what the helping location needs to book it, and is wiped once
  // the request is answered (or runs out), so customer details don't stay in the directory.
  dir.exec(`CREATE TABLE IF NOT EXISTS group_help (
    id INTEGER PRIMARY KEY AUTOINCREMENT, group_id INTEGER NOT NULL,
    from_slug TEXT NOT NULL, to_slug TEXT NOT NULL, from_ride INTEGER NOT NULL,
    ride TEXT, summary TEXT NOT NULL, note TEXT,
    status TEXT NOT NULL DEFAULT 'asked', -- asked | taking | taken | declined | withdrawn | expired
    asked_by TEXT, answered_by TEXT, answer_note TEXT, new_ride INTEGER, new_url TEXT,
    created_at TEXT NOT NULL, answered_at TEXT)`);
  dir.exec('CREATE INDEX IF NOT EXISTS group_help_to ON group_help(to_slug, status)');
  const nowIso = () => new Date().toISOString();
  const settingOf = (db, key) => { try { return (db.prepare('SELECT value FROM settings WHERE key = ?').get(key) || {}).value || ''; } catch { return ''; } };
  const accountIn = (db, email) => {
    if (!email) return null;
    try { return db.prepare('SELECT id, name, role, extra_roles, active, super_admin FROM users WHERE email = ? AND COALESCE(support, 0) = 0 AND removed_at IS NULL').get(email) || null; } catch { return null; }
  };
  const openDb = (slug) => { try { return businesses.load(slug).db; } catch (e) { log(`Opening ${slug} failed: ${e.message}`); return null; } };

  // The day "today" in a location's own time zone, as YYYY-MM-DD.
  const dayIn = (tz, at) => { try { return new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'America/Denver', year: 'numeric', month: '2-digit', day: '2-digit' }).format(at); } catch { return at.toISOString().slice(0, 10); } };

  function statsOf(db) {
    const tz = settingOf(db, 'timezone'); const nowD = new Date(); const today = dayIn(tz, nowD);
    const rows = db.prepare(`SELECT status, scheduled_at FROM rides WHERE scheduled_at >= ? AND scheduled_at <= ?`)
      .all(new Date(Date.now() - 36 * 3600000).toISOString(), new Date(Date.now() + 36 * 3600000).toISOString())
      .filter((r) => dayIn(tz, new Date(r.scheduled_at)) === today);
    const late = rows.filter((r) => ['requested', 'assigned'].includes(r.status) && Date.parse(r.scheduled_at) < Date.now() - 10 * 60000).length;
    const rating = db.prepare('SELECT AVG(stars) AS avg, COUNT(*) AS n FROM ride_ratings WHERE created_at >= ?').get(new Date(Date.now() - 30 * 86400000).toISOString());
    return {
      rides: rows.filter((r) => r.status !== 'cancelled').length,
      done: rows.filter((r) => r.status === 'completed').length,
      open: db.prepare(`SELECT COUNT(*) AS n FROM rides WHERE status IN ${OPEN}`).get().n,
      late,
      drivers_on: db.prepare('SELECT COUNT(*) AS n FROM users WHERE on_duty = 1 AND active = 1').get().n,
      vans: db.prepare("SELECT COUNT(*) AS n FROM vehicles WHERE status = 'available' AND COALESCE(use, 'shuttle') <> 'loaner'").get().n,
      stars: rating.n ? Math.round(rating.avg * 10) / 10 : null, ratings: rating.n,
    };
  }

  // Requests nobody answered by 30 minutes after the ride's time run out (and lose their details).
  function sweep() {
    for (const r of dir.prepare("SELECT id, summary FROM group_help WHERE status = 'asked'").all()) {
      let at = NaN; try { at = Date.parse(JSON.parse(r.summary).scheduled_at); } catch { /* bad summary */ }
      if (!(at > Date.now() - 30 * 60000)) dir.prepare("UPDATE group_help SET status = 'expired', ride = NULL, answered_at = ? WHERE id = ? AND status = 'asked'").run(nowIso(), r.id);
    }
  }
  const nameOf = (s) => { const b = businesses.row(s); const db = b && openDb(s); return (db && settingOf(db, 'dealer_name')) || (b && b.name) || s; };
  function helpOut(r) {
    let summary = {}; try { summary = JSON.parse(r.summary); } catch { /* keep empty */ }
    return { id: r.id, from: { slug: r.from_slug, name: nameOf(r.from_slug) }, to: { slug: r.to_slug, name: nameOf(r.to_slug) }, from_ride: r.from_ride,
      status: r.status === 'taking' ? 'asked' : r.status, note: r.note, asked_by: r.asked_by, answered_by: r.answered_by, answer_note: r.answer_note,
      new_ride: r.new_ride, created_at: r.created_at, answered_at: r.answered_at, ride: summary };
  }

  // What one location's copy of the app can ask about its group.
  function forBusiness(slug) {
    const mine = () => businesses.groupOf(slug);
    const members = () => { const g = mine(); return g ? businesses.groupMembers(g.id) : []; };
    return {
      // Cheap: for /api/me on every page.
      // can_switch: how many other locations this person has an account at (the menu shows the switcher then).
      brief(email) {
        const g = mine(); if (!g) return null;
        const list = members();
        const others = email ? list.filter((b) => b.slug !== slug && !b.paused).filter((b) => { const db = openDb(b.slug); const a = db && accountIn(db, email); return !!(a && a.active); }).length : 0;
        return { id: g.id, name: g.name, count: list.length, can_switch: others };
      },
      // The group and its locations, and which of them this person can open (an account there).
      info(email) {
        const g = mine(); if (!g) return null;
        return {
          id: g.id, name: g.name,
          locations: members().map((b) => {
            const db = openDb(b.slug); const acct = db ? accountIn(db, email) : null;
            return { slug: b.slug, name: (db && settingOf(db, 'dealer_name')) || b.name, here: b.slug === slug, paused: b.paused,
              set_up: !!db && settingOf(db, 'setup_done') === '1',
              can_open: b.slug !== slug && !b.paused && !!acct && !!acct.active, role: acct && acct.active ? acct.role : null };
          }),
        };
      },
      // A one-time pass into another location of the same group, for the same person (same email).
      openAt(target, email) {
        const g = mine(); const b = businesses.row(target);
        if (!g || !b || b.group_id !== g.id || target === slug) return { error: 'That location isn’t in your group.' };
        if (b.paused) return { error: 'That location is paused right now.' };
        const db = openDb(target); const acct = db && accountIn(db, email);
        if (!acct || !acct.active) return { error: 'You don’t have an account at that location. Ask its manager to add you.' };
        return { token: businesses.makeHandoff(target, acct.id) };
      },
      rename(name) { const g = mine(); if (!g) return { error: 'This business isn’t in a group yet.' }; return businesses.renameGroup(g.id, name); },
      // A new location: its own business in the same group (the group is made the first time), on the
      // free plan, looking like this one, with this manager as its first manager. It opens on Setup.
      add({ name, slug: wanted, groupName, by }) {
        if (!by || !by.email || !by.password_hash) return { error: 'Sign in as a manager first.' };
        let g = mine();
        if (g && members().length >= MAX_LOCATIONS) return { error: `A group can have up to ${MAX_LOCATIONS} locations. Message Turas Lúbtha for more.` };
        const fromDb = openDb(slug); if (!fromDb) return { error: 'This business couldn’t be read just now. Try again in a minute.' };
        let madeGroup = null;
        if (!g) {
          const r = businesses.makeGroup(groupName || `${settingOf(fromDb, 'dealer_name') || 'Our'} group`);
          if (r.error) return r;
          g = madeGroup = r.group;
        }
        const settings = Object.fromEntries(['business_type', 'place_word', 'timezone', 'brand_color', 'brand_dark'].map((k) => [k, settingOf(fromDb, k)]));
        const made = businesses.create({ slug: wanted, name, by: by.email, plan: 'free', settings, group_id: g.id });
        if (made.error) { if (madeGroup) businesses.db.prepare('DELETE FROM groups WHERE id = ?').run(madeGroup.id); return made; }
        if (madeGroup) businesses.setGroup(slug, g.id); // the first location joins the new group too
        const to = businesses.load(made.business.slug).db;
        const put = to.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
        for (const k of COPY_SETTINGS) { const v = settingOf(fromDb, k); if (v) put.run(k, v); }
        const id = Number(to.prepare("INSERT INTO users (name, email, phone, role, password_hash, super_admin, lang) VALUES (?, ?, ?, 'admin', ?, 1, ?)")
          .run(by.name, by.email, by.phone || null, by.password_hash, by.lang || null).lastInsertRowid);
        log(`${slug}: added location ${made.business.slug} (${made.business.name}) to group ${g.name}.`);
        return { location: { slug: made.business.slug, name: made.business.name }, group: { id: g.id, name: g.name }, token: businesses.makeHandoff(made.business.slug, id) };
      },
      // ---------- help between locations ----------
      helpOn() { const db = openDb(slug); return !!db && settingOf(db, 'group_help') === '1'; },
      // The other locations that said yes to helping.
      helpTargets() {
        return members().filter((b) => b.slug !== slug && !b.paused).map((b) => {
          const db = openDb(b.slug);
          return db && settingOf(db, 'setup_done') === '1' && settingOf(db, 'group_help') === '1' ? { slug: b.slug, name: settingOf(db, 'dealer_name') || b.name } : null;
        }).filter(Boolean);
      },
      // ride: the row from this location's own database.
      askHelp({ ride, to, note, by }) {
        const g = mine(); if (!g) return { error: 'This business isn’t in a group.' };
        if (!ride || !HELP_OPEN.includes(ride.status)) return { error: 'Only a ride that hasn’t started can be handed to another location.' };
        if (!this.helpTargets().some((t) => t.slug === to)) return { error: 'That location isn’t taking help requests right now.' };
        sweep();
        if (dir.prepare("SELECT 1 FROM group_help WHERE from_slug = ? AND from_ride = ? AND status IN ('asked','taking')").get(slug, ride.id)) return { error: 'Another location has already been asked about this ride.' };
        const here = openDb(slug);
        const place = { name: settingOf(here, 'dealer_name'), address: settingOf(here, 'dealer_address'), lat: Number(settingOf(here, 'dealer_lat')) || null, lng: Number(settingOf(here, 'dealer_lng')) || null, phone: settingOf(here, 'dealer_phone') };
        const keep = ['type', 'customer_name', 'customer_phone', 'customer_email', 'address', 'lat', 'lng', 'scheduled_at', 'priority', 'passengers', 'customer_vehicle', 'lang', 'accessible', 'flight', 'bags', 'reach_by'];
        const data = { ...Object.fromEntries(keep.map((k) => [k, ride[k] ?? null])), from: place };
        // What the other location sees before it says yes: no last name, no phone.
        const summary = { type: ride.type, first_name: String(ride.customer_name || '').split(' ')[0], area: String(ride.city || '').slice(0, 60) || null,
          scheduled_at: ride.scheduled_at, passengers: ride.passengers || 1, accessible: !!ride.accessible, priority: ride.priority, from: place.name };
        const id = Number(dir.prepare('INSERT INTO group_help (group_id, from_slug, to_slug, from_ride, ride, summary, note, asked_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(g.id, slug, to, ride.id, JSON.stringify(data), JSON.stringify(summary), String(note || '').trim().slice(0, 200) || null, by || null, nowIso()).lastInsertRowid);
        log(`${slug}: asked ${to} to help with ride ${ride.id}.`);
        return { help: helpOut(dir.prepare('SELECT * FROM group_help WHERE id = ?').get(id)) };
      },
      // Asked of this location (waiting) and what this location asked, with the last day's answers.
      helpList() {
        sweep();
        const since = new Date(Date.now() - HELP_KEEP_MS).toISOString();
        const rows = dir.prepare(`SELECT * FROM group_help WHERE (to_slug = ? OR from_slug = ?) AND (status IN ('asked','taking') OR created_at >= ? OR answered_at >= ?) ORDER BY id DESC LIMIT 60`).all(slug, slug, since, since);
        return { incoming: rows.filter((r) => r.to_slug === slug).map(helpOut), outgoing: rows.filter((r) => r.from_slug === slug).map(helpOut) };
      },
      withdrawHelp(id, by) {
        const r = dir.prepare("UPDATE group_help SET status = 'withdrawn', ride = NULL, answered_by = ?, answered_at = ? WHERE id = ? AND from_slug = ? AND status = 'asked'").run(by || null, nowIso(), Number(id), slug);
        return r.changes ? { ok: true } : { error: 'That request was already answered.' };
      },
      declineHelp(id, by, why) {
        const r = dir.prepare("UPDATE group_help SET status = 'declined', ride = NULL, answered_by = ?, answer_note = ?, answered_at = ? WHERE id = ? AND to_slug = ? AND status = 'asked'")
          .run(by || null, String(why || '').trim().slice(0, 200) || null, nowIso(), Number(id), slug);
        return r.changes ? { ok: true } : { error: 'That request was already answered, or taken back.' };
      },
      // Say yes: book(data) puts the ride on this location's board and gives back { id, url }. The asking
      // location's ride then closes, pointing at the new one. Only one location can take it.
      takeHelp(id, by, book) {
        sweep();
        const claim = dir.prepare("UPDATE group_help SET status = 'taking' WHERE id = ? AND to_slug = ? AND status = 'asked'").run(Number(id), slug);
        if (!claim.changes) return { error: 'That request was already answered, or taken back.' };
        const h = dir.prepare('SELECT * FROM group_help WHERE id = ?').get(Number(id));
        const back = (msg) => { dir.prepare("UPDATE group_help SET status = 'asked' WHERE id = ? AND status = 'taking'").run(h.id); return { error: msg }; };
        const fromDb = openDb(h.from_slug); if (!fromDb) return back('The other location couldn’t be reached just now. Try again in a minute.');
        const orig = fromDb.prepare('SELECT id, status FROM rides WHERE id = ?').get(h.from_ride);
        if (!orig || !HELP_OPEN.includes(orig.status)) {
          dir.prepare("UPDATE group_help SET status = 'withdrawn', ride = NULL, answered_at = ? WHERE id = ?").run(nowIso(), h.id);
          return { error: 'The other location already sent this ride, or it was cancelled.' };
        }
        let data; try { data = JSON.parse(h.ride); } catch { data = null; }
        if (!data) return back('This request is missing its ride details.');
        let made; try { made = book(data, h); } catch (e) { log(`Taking help ${h.id} failed: ${e.message}`); return back('The ride couldn’t be booked here. Try again.'); }
        if (!made || made.error) return back((made && made.error) || 'The ride couldn’t be booked here.');
        const here = openDb(slug); const myName = (here && settingOf(here, 'dealer_name')) || slug;
        const at = nowIso();
        const line = `[${new Date(at).toLocaleString('en-US', { timeZone: settingOf(fromDb, 'timezone') || 'America/Denver', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}] Taken by ${myName}${by ? ` (${by})` : ''}`;
        fromDb.prepare(`UPDATE rides SET status = 'completed', completed_at = ?, driver_id = NULL, handed_to = ?, handed_url = ?,
            notes = CASE WHEN notes IS NULL OR notes = '' THEN ? ELSE notes || char(10) || ? END, updated_at = ? WHERE id = ?`)
          .run(at, myName, made.url || null, line, line, at, h.from_ride);
        try { fromDb.prepare("UPDATE ride_offers SET status = 'expired' WHERE ride_id = ? AND status = 'pending'").run(h.from_ride); } catch { /* no offers table yet */ }
        dir.prepare("UPDATE group_help SET status = 'taken', ride = NULL, answered_by = ?, answered_at = ?, new_ride = ?, new_url = ? WHERE id = ?").run(by || null, at, made.id, made.url || null, h.id);
        log(`${slug}: took ride ${h.from_ride} from ${h.from_slug} (now ride ${made.id}).`);
        return { ok: true, ride_id: made.id, from_slug: h.from_slug, from_ride: h.from_ride };
      },
      // ---------- one bill for the group ----------
      // The locations this person manages, with what each pays and on whose bill.
      bill(email) {
        const g = mine(); if (!g || !businesses.billing) return null;
        const mineList = members().filter((b) => { const db = openDb(b.slug); const a = db && accountIn(db, email); return !!(a && a.active && a.role === 'admin'); }).map((b) => b.slug);
        return { here: slug, locations: businesses.billing.groupBill(mineList), payments_on: !!businesses.billing.config().configured };
      },
      // Put a location on this one's bill, or take one off (from the paying location or the one on it).
      async billChange(target, add, email) {
        const g = mine(); const b = businesses.row(target);
        if (!g || !b || b.group_id !== g.id) return { error: 'That location isn’t in your group.' };
        if (!businesses.billing) return { error: 'Billing isn’t set up on this server.' };
        const db = openDb(target); const a = db && accountIn(db, email);
        if (!a || !a.active || a.role !== 'admin') return { error: 'You need to be a manager at that location too.' };
        if (add) return businesses.billing.joinBill(target, slug);
        const st = businesses.billing.statusOf(target) || {};
        if (target !== slug && st.payer !== slug) return { error: 'That location isn’t on this location’s bill.' };
        return businesses.billing.leaveBill(target);
      },
      // Every location this person manages, side by side.
      overview(email) {
        const g = mine(); if (!g) return null;
        const out = [];
        for (const b of members()) {
          const db = openDb(b.slug); if (!db) continue;
          const acct = accountIn(db, email);
          if (!acct || !acct.active || acct.role !== 'admin') continue; // only where they're a manager
          let stats = null; try { stats = statsOf(db); } catch (e) { log(`Overview of ${b.slug} failed: ${e.message}`); }
          out.push({ slug: b.slug, name: settingOf(db, 'dealer_name') || b.name, here: b.slug === slug, paused: b.paused, set_up: settingOf(db, 'setup_done') === '1', stats });
        }
        return { id: g.id, name: g.name, locations: out };
      },
    };
  }
  return { forBusiness };
}

// The routes, in each location's copy of the app (src/app.js passes what it has).
function mountGroups(app, { kit, requireRole, bad, baseUrl, business, siteUrl, limits, clientIp, bus, userRow, rideRow, addRideNote, bookHelp }) {
  // The address of another location, worked out from this one's (turaslubtha.com/north → /south).
  const urlOf = (req, target) => {
    const here = String(baseUrl(req) || '').replace(/\/+$/, '');
    if (here.endsWith(`/${business}`)) return `${here.slice(0, -business.length)}${target}`;
    try {
      const u = new URL(here); const parts = u.hostname.split('.');
      if (parts[0] === business) { parts[0] = target; return `${u.protocol}//${parts.join('.')}${u.port ? `:${u.port}` : ''}${u.pathname.replace(/\/+$/, '')}`; }
    } catch { /* not a full address */ }
    const site = String((siteUrl && siteUrl()) || '').replace(/\/+$/, '');
    return site.endsWith(`/${business}`) ? `${site.slice(0, -business.length)}${target}` : null;
  };
  const email = (req) => (req.user && !req.user.support ? req.user.email : '');

  app.get('/api/group', requireRole(), (req, res) => {
    const g = kit.info(email(req));
    res.set('Cache-Control', 'no-store').json({ group: g && { ...g, locations: g.locations.map((l) => ({ ...l, url: urlOf(req, l.slug) })) } });
  });
  app.post('/api/group/open', requireRole(), (req, res) => {
    const target = String((req.body || {}).slug || '').slice(0, 40);
    const r = kit.openAt(target, email(req));
    if (r.error) return bad(res, r.error, 403);
    const base = urlOf(req, target); if (!base) return bad(res, 'That location’s address isn’t known here. Sign in there instead.', 409);
    res.json({ go: `${base}/auth/handoff?t=${encodeURIComponent(r.token)}` });
  });
  app.patch('/api/group', requireRole('admin'), (req, res) => {
    const r = kit.rename((req.body || {}).name);
    if (r.error) return bad(res, r.error);
    res.json({ group: r.group });
  });
  app.post('/api/group/locations', requireRole('admin'), (req, res) => {
    if (req.user.support) return bad(res, 'Turas Lúbtha support can’t add locations. Sign in as the business’s manager.', 403);
    const key = `addloc|${clientIp(req)}`;
    if (limits.count(key, 3600000) >= 10) return bad(res, 'That’s a lot of new locations in an hour. Try again later.', 429);
    const b = req.body || {};
    const r = kit.add({ name: String(b.name || '').slice(0, 120), slug: String(b.slug || '').trim().toLowerCase().slice(0, 40), groupName: b.group_name, by: userRow(req.user.id) });
    if (r.error) return bad(res, r.error);
    limits.hit(key, 3600000);
    if (bus) bus.publish('businesses-changed');
    const base = urlOf(req, r.location.slug);
    res.status(201).json({ ...r, token: undefined, url: base, go: base ? `${base}/auth/handoff?t=${encodeURIComponent(r.token)}` : null });
  });
  // ---------- help between locations ----------
  app.get('/api/group/help', requireRole('advisor', 'admin'), (req, res) => {
    if (!kit.brief()) return res.json({ on: false, targets: [], incoming: [], outgoing: [] });
    res.set('Cache-Control', 'no-store').json({ on: kit.helpOn(), targets: kit.helpTargets(), ...kit.helpList() });
  });
  app.post('/api/group/help', requireRole('advisor', 'admin'), (req, res) => {
    const b = req.body || {};
    const ride = rideRow(Number(b.ride_id)); if (!ride) return bad(res, 'Ride not found.', 404);
    const r = kit.askHelp({ ride, to: String(b.to || ''), note: b.note, by: req.user.name });
    if (r.error) return bad(res, r.error, 409);
    const line = `Asked ${r.help.to.name} to help${r.help.note ? `: ${r.help.note}` : ''}`;
    addRideNote(ride.id, line);
    res.status(201).json(r);
  });
  app.post('/api/group/help/:id/withdraw', requireRole('advisor', 'admin'), (req, res) => {
    const r = kit.withdrawHelp(req.params.id, req.user.name); if (r.error) return bad(res, r.error, 409); res.json(r);
  });
  app.post('/api/group/help/:id/decline', requireRole('advisor', 'admin'), (req, res) => {
    const r = kit.declineHelp(req.params.id, req.user.name, (req.body || {}).note); if (r.error) return bad(res, r.error, 409); res.json(r);
  });
  app.post('/api/group/help/:id/take', requireRole('advisor', 'admin'), (req, res) => {
    if (!kit.helpOn()) return bad(res, 'Turn on helping other locations first (Settings → Locations).', 409);
    const r = kit.takeHelp(req.params.id, req.user.name, (data, h) => bookHelp(req, data, h));
    if (r.error) return bad(res, r.error, 409);
    res.json(r);
  });
  // ---------- one bill for the group ----------
  app.get('/api/group/bill', requireRole('admin'), (req, res) => {
    res.set('Cache-Control', 'no-store').json({ bill: kit.bill(email(req)) });
  });
  app.post('/api/group/bill', requireRole('admin'), async (req, res) => {
    if (req.user.support) return bad(res, 'Turas Lúbtha support can’t change who pays. Sign in as the business’s manager.', 403);
    const b = req.body || {};
    try {
      const r = await kit.billChange(String(b.slug || '').slice(0, 40), b.action !== 'remove', email(req));
      if (r.error) return bad(res, r.error, 409);
      res.json({ ...r, bill: kit.bill(email(req)) });
    } catch (e) { bad(res, `Stripe didn’t take that: ${e.message}`, 502); }
  });
  app.get('/api/group/overview', requireRole('admin'), (req, res) => {
    const o = kit.overview(email(req));
    if (!o) return res.json({ group: null });
    res.set('Cache-Control', 'no-store').json({ group: { ...o, locations: o.locations.map((l) => ({ ...l, url: urlOf(req, l.slug) })) } });
  });
}

module.exports = { createGroupKit, mountGroups };
