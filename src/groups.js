// Groups: one business with several locations.
//
// Each location is still its own business, with its own database, staff, vans, rides, customers and
// settings, so the locations run as separate places day to day. The group (in the directory) only
// says which locations belong together. That lets:
//   - a manager add a new location from inside the business (Settings → Locations),
//   - people with an account at several locations move between them without signing in again,
//   - managers see every location side by side (today's rides, late rides, drivers on shift).
// A small shop is never in a group and sees none of this.

// The settings a new location starts with, copied from the location it was added from: the kind of
// business and how it looks. Its address, phone, hours and everything else are its own.
const COPY_SETTINGS = ['business_type', 'place_word', 'timezone', 'look', 'brand_color', 'brand_dark', 'brand_name',
  'brand_logo', 'brand_logo_v', 'brand_logo_light', 'brand_logo_light_v', 'brand_icon_512', 'brand_icon_192', 'brand_icon_180', 'brand_icon_v',
  'brand_banner', 'brand_banner_v'];
const MAX_LOCATIONS = 30;
const OPEN = "('requested','assigned','en_route','onboard')";

function createGroupKit({ businesses, log = () => {} }) {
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
function mountGroups(app, { kit, requireRole, bad, baseUrl, business, siteUrl, limits, clientIp, bus, userRow }) {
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
  app.get('/api/group/overview', requireRole('admin'), (req, res) => {
    const o = kit.overview(email(req));
    if (!o) return res.json({ group: null });
    res.set('Cache-Control', 'no-store').json({ group: { ...o, locations: o.locations.map((l) => ({ ...l, url: urlOf(req, l.slug) })) } });
  });
}

module.exports = { createGroupKit, mountGroups };
