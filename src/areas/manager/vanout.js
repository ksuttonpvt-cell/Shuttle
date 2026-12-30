// Vans in the shop: a manager marks a van out of service from one day to another. On those days
// it shows as In maintenance (drivers can't pick it, it isn't counted as free), and it comes back
// by itself the day after. A van a manager set to maintenance by hand is left alone.
const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const realDay = (v) => typeof v === 'string' && DAY.test(v) && new Date(`${v}T12:00:00Z`).toISOString().slice(0, 10) === v;

function mountVanOut(app, { db, q, requireRole, bad, localDate, live, ridesChanged }) {
  const cols = db.prepare('PRAGMA table_info(vehicles)').all().map((c) => c.name);
  for (const [c, t] of [['out_from', 'TEXT'], ['out_until', 'TEXT'], ['out_note', 'TEXT'], ['out_auto', 'INTEGER NOT NULL DEFAULT 0']]) {
    if (!cols.includes(c)) db.exec(`ALTER TABLE vehicles ADD COLUMN ${c} ${t}`);
  }
  const today = () => localDate(new Date().toISOString());
  // Put vans in the shop on their days, and back when the days are over. Returns what changed.
  function tick() {
    const d = today(); let changed = 0;
    changed += q(`UPDATE vehicles SET status = 'maintenance', out_auto = 1
                  WHERE status = 'available' AND out_from IS NOT NULL AND out_from <= ? AND out_until >= ?`).run(d, d).changes;
    changed += q(`UPDATE vehicles SET status = 'available', out_auto = 0, out_from = NULL, out_until = NULL, out_note = NULL
                  WHERE out_auto = 1 AND status = 'maintenance' AND (out_until IS NULL OR out_until < ?)`).run(d).changes;
    // A finished range on a van nobody switched (it was already in maintenance by hand): just forget the dates.
    q('UPDATE vehicles SET out_from = NULL, out_until = NULL, out_note = NULL WHERE out_auto = 0 AND out_until IS NOT NULL AND out_until < ?').run(d);
    if (changed) { live.soon('vehicles', 300); ridesChanged(); }
    return changed;
  }
  app.put('/api/vehicles/:id/out', requireRole('admin'), (req, res) => {
    const v = q('SELECT * FROM vehicles WHERE id = ?').get(Number(req.params.id)); if (!v) return bad(res, 'Not found.', 404);
    const b = req.body || {};
    if (!realDay(b.from) || !realDay(b.until)) return bad(res, 'Pick both days from the calendar.');
    if (b.until < b.from) return bad(res, 'The last day can’t be before the first day.');
    if (b.until < today()) return bad(res, 'Those days have already passed.');
    const note = typeof b.note === 'string' ? b.note.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 120) : '';
    if (v.status === 'retired') return bad(res, 'This van is retired.');
    // Changing the dates of a van that's in the shop because of an earlier range keeps it ours to bring back.
    q('UPDATE vehicles SET out_from = ?, out_until = ?, out_note = ? WHERE id = ?').run(b.from, b.until, note || null, v.id);
    if (v.out_auto && b.from > today()) q("UPDATE vehicles SET status = 'available', out_auto = 0 WHERE id = ?").run(v.id);
    tick(); live.soon('vehicles', 300);
    res.json({ vehicle: q('SELECT id, name, status, out_from, out_until, out_note, out_auto FROM vehicles WHERE id = ?').get(v.id) });
  });
  app.delete('/api/vehicles/:id/out', requireRole('admin'), (req, res) => {
    const v = q('SELECT * FROM vehicles WHERE id = ?').get(Number(req.params.id)); if (!v) return bad(res, 'Not found.', 404);
    q(`UPDATE vehicles SET out_from = NULL, out_until = NULL, out_note = NULL, out_auto = 0${v.out_auto && v.status === 'maintenance' ? ", status = 'available'" : ''} WHERE id = ?`).run(v.id);
    live.soon('vehicles', 300); ridesChanged();
    res.json({ ok: true });
  });
  return { tick };
}
module.exports = { mountVanOut };
