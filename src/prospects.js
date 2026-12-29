// Prospects: the owner's small CRM (Server → Prospects). The businesses Turas Lúbtha is trying to
// sign up: who they are, how far along they are, every call, email and visit, and when to follow up.
// Demo requests from the website land here by themselves. Stored with the business directory.
const STAGES = ['new', 'contacted', 'demo', 'trial', 'customer', 'lost'];
const KINDS = ['dealership', 'body_shop', 'hotel', 'parking', 'airport', 'other'];
const TOUCHES = ['call', 'email', 'text', 'visit', 'meeting', 'note'];

function createProspects(dir, now = () => new Date().toISOString()) {
  dir.exec(`
    CREATE TABLE IF NOT EXISTS prospects (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      business   TEXT NOT NULL,
      contact    TEXT,              -- the person to talk to
      role       TEXT,              -- their job, like "Service manager"
      phone      TEXT,
      email      TEXT,
      kind       TEXT,              -- dealership | body_shop | hotel | parking | airport | other
      city       TEXT,
      vans       TEXT,              -- how many vans they run, as they said it
      stage      TEXT NOT NULL DEFAULT 'new', -- new | contacted | demo | trial | customer | lost
      source     TEXT,              -- demo form | website | referral | walk-in | ... (free text)
      demo_id    INTEGER,           -- the website demo request it came from
      slug       TEXT,              -- their shuttle, once they signed up
      follow_up  TEXT,              -- 2026-12-30: when to get back to them
      reminded   TEXT,              -- the follow_up date the reminder email went out for
      last_touch TEXT,              -- when the last call, email, visit... was logged
      about      TEXT               -- anything to remember about them
    );
    CREATE INDEX IF NOT EXISTS prospects_follow ON prospects(follow_up);
    CREATE TABLE IF NOT EXISTS prospect_log (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      prospect_id INTEGER NOT NULL,
      at          TEXT NOT NULL,
      kind        TEXT NOT NULL,     -- note | call | email | text | visit | meeting | stage
      text        TEXT,
      by          TEXT              -- who logged it
    );
    CREATE INDEX IF NOT EXISTS prospect_log_p ON prospect_log(prospect_id, at);
  `);
  const FIELDS = ['business', 'contact', 'role', 'phone', 'email', 'kind', 'city', 'vans', 'stage', 'source', 'slug', 'follow_up', 'about'];
  const get = (id) => dir.prepare('SELECT * FROM prospects WHERE id = ?').get(id) || null;
  const log = (id, kind, text, by) => {
    dir.prepare('INSERT INTO prospect_log (prospect_id, at, kind, text, by) VALUES (?, ?, ?, ?, ?)').run(id, now(), kind, text || null, by || null);
    if (kind !== 'stage' && by !== 'Website') dir.prepare('UPDATE prospects SET last_touch = ?, updated_at = ? WHERE id = ?').run(now(), now(), id);
  };
  const STAGE_NAME = { new: 'New', contacted: 'Contacted', demo: 'Demo', trial: 'Trying it', customer: 'Customer', lost: 'Not now' };
  function add(p, by) {
    const id = Number(dir.prepare(`INSERT INTO prospects (created_at, updated_at, ${FIELDS.join(', ')}, demo_id) VALUES (?, ?, ${FIELDS.map(() => '?').join(', ')}, ?)`)
      .run(now(), now(), ...FIELDS.map((f) => (f === 'stage' ? (STAGES.includes(p.stage) ? p.stage : 'new') : p[f] == null || p[f] === '' ? null : p[f])), p.demo_id || null).lastInsertRowid);
    log(id, 'stage', `Added${p.source ? ` (${p.source})` : ''}`, by);
    return get(id);
  }
  function update(id, p, by) {
    const old = get(id); if (!old) return null;
    const sets = FIELDS.filter((f) => p[f] !== undefined);
    if (!sets.length) return old;
    const val = (f) => (f === 'stage' ? (STAGES.includes(p.stage) ? p.stage : old.stage) : p[f] === '' ? null : p[f]);
    dir.prepare(`UPDATE prospects SET ${sets.map((f) => `${f} = ?`).join(', ')}, updated_at = ?${sets.includes('follow_up') && p.follow_up !== old.follow_up ? ', reminded = NULL' : ''} WHERE id = ?`)
      .run(...sets.map(val), now(), id);
    if (sets.includes('stage') && val('stage') !== old.stage) log(id, 'stage', `${STAGE_NAME[old.stage] || old.stage} → ${STAGE_NAME[val('stage')]}`, by);
    return get(id);
  }
  // A demo request from the website becomes a prospect (or joins the one with the same email).
  function fromDemo(d) {
    const same = d.email ? dir.prepare('SELECT * FROM prospects WHERE lower(email) = lower(?) ORDER BY id DESC').get(d.email) : null;
    if (same) {
      dir.prepare('UPDATE prospects SET demo_id = COALESCE(demo_id, ?), updated_at = ? WHERE id = ?').run(d.id, now(), same.id);
      log(same.id, 'note', `Asked for a demo again on the website.${d.message ? `\n${d.message}` : ''}`, 'Website');
      return get(same.id);
    }
    const kind = { dealership: 'dealership', hotel: 'hotel', parking: 'parking' }[d.kind] || 'other';
    const p = add({ business: d.business, contact: d.name, email: d.email, phone: d.phone, kind, vans: d.vans, stage: 'new', source: 'Demo request', demo_id: d.id }, 'Website');
    if (d.message || d.best_time) log(p.id, 'note', [d.message, d.best_time ? `Best time: ${d.best_time}` : ''].filter(Boolean).join('\n'), 'Website');
    return get(p.id);
  }
  // Demo requests from before prospects existed: each becomes one, once.
  function backfill() {
    const rows = dir.prepare('SELECT d.* FROM demo_requests d WHERE NOT EXISTS (SELECT 1 FROM prospects p WHERE p.demo_id = d.id OR (p.email IS NOT NULL AND lower(p.email) = lower(d.email))) ORDER BY d.id').all();
    for (const d of rows) fromDemo(d);
    return rows.length;
  }
  return {
    STAGES, KINDS, TOUCHES, STAGE_NAME,
    get, add, update, fromDemo, backfill,
    list: () => dir.prepare('SELECT * FROM prospects ORDER BY CASE WHEN follow_up IS NULL THEN 1 ELSE 0 END, follow_up, updated_at DESC LIMIT 2000').all(),
    remove: (id) => { dir.prepare('DELETE FROM prospect_log WHERE prospect_id = ?').run(id); return dir.prepare('DELETE FROM prospects WHERE id = ?').run(id).changes > 0; },
    log: (id) => dir.prepare('SELECT * FROM prospect_log WHERE prospect_id = ? ORDER BY at DESC, id DESC LIMIT 300').all(id),
    touch: (id, kind, text, by) => { if (!get(id)) return null; log(id, TOUCHES.includes(kind) ? kind : 'note', text, by); return get(id); },
    removeLog: (id, logId) => dir.prepare("DELETE FROM prospect_log WHERE id = ? AND prospect_id = ? AND kind <> 'stage'").run(logId, id).changes > 0,
    // Follow-ups due on or before this day that haven't had their reminder for that date (not for customers or "not now").
    due: (day) => dir.prepare("SELECT * FROM prospects WHERE follow_up IS NOT NULL AND follow_up <= ? AND (reminded IS NULL OR reminded <> follow_up) AND stage NOT IN ('customer', 'lost') ORDER BY follow_up").all(day),
    countDue: (day) => dir.prepare("SELECT COUNT(*) AS n FROM prospects WHERE follow_up IS NOT NULL AND follow_up <= ? AND stage NOT IN ('customer', 'lost')").get(day).n,
    markReminded: (id) => dir.prepare('UPDATE prospects SET reminded = follow_up WHERE id = ?').run(id),
  };
}

module.exports = { createProspects, STAGES, KINDS, TOUCHES };
