// vehicles
// Part of the shuttle server: mounted from src/app.js with the helpers it uses.
const { FUELS, parseFleet } = require('../../fleet');
const express = require('express');
const { readSheet } = require('../../sheets');

function mountVehicles(app, kit) {
  const {
    bad, db, managerKit, needsMore, now, num, q, requireRole, str, vanLimitHit
  } = kit; // managerKit: read through a function (it is set later or can change)

  // ---------- vehicles ----------
  const VEHICLE_FIELDS = ['name', 'make_model', 'year', 'color', 'plate', 'vin', 'seats', 'mileage', 'status', 'notes', 'fuel', 'use', 'accessible'];
  function cleanVehicle(b, existing = {}) {
    const v = { ...existing };
    for (const f of VEHICLE_FIELDS) {
      if (b[f] === undefined) continue;
      v[f] = ['year', 'seats', 'mileage'].includes(f) ? num(b[f]) : str(b[f], 300);
    }
    if (!v.name) return { error: 'Vehicle name is required (e.g. "Shuttle 1").' };
    if (!['available', 'maintenance', 'retired'].includes(v.status || 'available')) return { error: 'Bad status.' };
    if (v.fuel && !FUELS.includes(v.fuel)) return { error: 'Pick gas, hybrid, plug-in hybrid or electric.' };
    if (!v.fuel) v.fuel = null;
    v.use = v.use === 'loaner' ? 'loaner' : 'shuttle';
    v.status = v.status || 'available';
    v.seats = v.seats || 7;
    if (b.accessible !== undefined) v.accessible = b.accessible === true || b.accessible === 1 || b.accessible === '1' || b.accessible === 'on' ? 1 : 0;
    v.accessible = v.accessible ? 1 : 0;
    return { v };
  }

  app.get('/api/vehicles', requireRole(), (req, res) => {
    const rows = q(`SELECT v.*, u.name AS driver_name, u.id AS driver_id FROM vehicles v
                    LEFT JOIN users u ON u.vehicle_id = v.id AND u.on_duty = 1
                    ORDER BY v.status = 'retired', v.name`).all();
    // Miles now: the odometer as typed in plus GPS miles from shifts since (the same count as Service & checks).
    res.json({ vehicles: rows.map((v) => ({ ...v, miles_now: v.use === 'loaner' ? v.mileage : managerKit().milesNow(v) })) });
  });

  // Delete every loaner at once (the cars imported from the dealer's list that the shuttle doesn't use).
  app.post('/api/vehicles/delete-loaners', requireRole('admin'), (req, res) => {
    const n = q("DELETE FROM vehicles WHERE use = 'loaner'").run().changes;
    console.log(new Date().toLocaleString(), `[vehicles] ${req.user.name} deleted all ${n} fleet vehicle${n === 1 ? '' : 's'} (not shuttles).`);
    res.json({ deleted: n });
  });

  app.post('/api/vehicles', requireRole('admin'), (req, res) => {
    const { v, error } = cleanVehicle(req.body);
    if (error) return bad(res, error);
    if (v.use !== 'loaner' && v.status !== 'retired') { const full = vanLimitHit(1); if (full) return needsMore(res, full, 'vans'); }
    const r = q(`INSERT INTO vehicles (${VEHICLE_FIELDS.join(',')}) VALUES (${VEHICLE_FIELDS.map(() => '?').join(',')})`)
      .run(...VEHICLE_FIELDS.map((f) => v[f] ?? null));
    q('UPDATE vehicles SET mileage_at = ? WHERE id = ?').run(now(), r.lastInsertRowid);
    res.status(201).json({ vehicle: q('SELECT * FROM vehicles WHERE id = ?').get(r.lastInsertRowid) });
  });

  app.patch('/api/vehicles/:id', requireRole('admin'), (req, res) => {
    const existing = q('SELECT * FROM vehicles WHERE id = ?').get(Number(req.params.id));
    if (!existing) return bad(res, 'Vehicle not found.', 404);
    const { v, error } = cleanVehicle(req.body, existing);
    if (error) return bad(res, error);
    q(`UPDATE vehicles SET ${VEHICLE_FIELDS.map((f) => `${f}=?`).join(',')} WHERE id = ?`)
      .run(...VEHICLE_FIELDS.map((f) => v[f] ?? null), existing.id);
    if ((v.mileage ?? null) !== (existing.mileage ?? null)) q('UPDATE vehicles SET mileage_at = ? WHERE id = ?').run(now(), existing.id); // GPS miles count from here
    // A manager changing the status by hand takes over from "in the shop" dates.
    if (v.status !== existing.status && (existing.out_from || existing.out_auto)) q('UPDATE vehicles SET out_from = NULL, out_until = NULL, out_note = NULL, out_auto = 0 WHERE id = ?').run(existing.id);
    res.json({ vehicle: q('SELECT * FROM vehicles WHERE id = ?').get(existing.id) });
  });

  // Import the dealership's vehicle list (.xlsx or .csv). Matched by VIN: new vehicles are
  // added as loaners, except service-department ones (status "Service"), which are added as
  // shuttles; flip any of them with one tap. Existing ones get their plate,
  // mileage and status updated. Fuel, seats and Shuttle/Loaner you've set are kept.
  // Vehicles missing from the list are left as they are. New loaners are only added when asked
  // (loaners: true): most shuttles only want their own vans.
  app.post('/api/vehicles/import', requireRole('admin'), express.json({ limit: '15mb' }), (req, res) => {
    const m = /^data:[^;,]*(;base64)?,(.*)$/s.exec(String(req.body.data || ''));
    if (!m) return bad(res, 'Choose the vehicle list file (.xlsx or .csv).');
    let parsed;
    try { parsed = parseFleet(readSheet(Buffer.from(m[2], m[1] ? 'base64' : 'utf8'), String(req.body.filename || ''))); }
    catch (e) { return bad(res, e.message); }
    if (!parsed.vehicles.length) return bad(res, 'No vehicles with a VIN were found in that file.');
    const plan = parsed.vehicles.map((v) => {
      const old = q('SELECT * FROM vehicles WHERE UPPER(vin) = ?').get(v.vin);
      if (!old) return { action: v.use === 'loaner' && !req.body.loaners ? 'skip' : 'add', v };
      const changes = {};
      for (const k of ['plate', 'year', 'make_model', 'mileage', 'status', 'fleet_id', 'fleet_status']) if (v[k] != null && v[k] !== old[k]) changes[k] = v[k];
      if (!old.fuel && v.fuel) changes.fuel = v.fuel;
      return { action: Object.keys(changes).length ? 'update' : 'same', v, old, changes };
    });
    const summary = { found: plan.length, add: plan.filter((p) => p.action === 'add').length, update: plan.filter((p) => p.action === 'update').length,
      same: plan.filter((p) => p.action === 'same').length, skipped: parsed.skipped, loaners_left_out: plan.filter((p) => p.action === 'skip').length };
    const rows = plan.map((p) => ({ action: p.action, name: p.old ? p.old.name : p.v.name, make_model: p.v.make_model, year: p.v.year, plate: p.v.plate,
      fuel: p.old?.fuel || p.v.fuel, status: p.v.status, fleet_status: p.v.fleet_status, use: p.old ? p.old.use : p.v.use, changes: Object.keys(p.changes || {}) }));
    if (req.body.preview) return res.json({ summary, rows });
    { const full = vanLimitHit(plan.filter((p) => p.action === 'add' && p.v.use !== 'loaner' && p.v.status !== 'retired').length); if (full) return needsMore(res, full, 'vans'); }
    const add = q(`INSERT INTO vehicles (name, make_model, year, plate, vin, seats, mileage, status, fuel, use, fleet_id, fleet_status, color)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const p of plan) {
        if (p.action === 'add') add.run(p.v.name, p.v.make_model, p.v.year, p.v.plate, p.v.vin, p.v.seats, p.v.mileage, p.v.status, p.v.fuel, p.v.use, p.v.fleet_id, p.v.fleet_status, p.v.color);
        else if (p.action === 'update') {
          const keys = Object.keys(p.changes);
          q(`UPDATE vehicles SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => p.changes[k]), p.old.id);
          if ('mileage' in p.changes) q('UPDATE vehicles SET mileage_at = ? WHERE id = ?').run(now(), p.old.id);
        }
      }
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); return bad(res, `Import failed, nothing was changed: ${e.message}`, 500); }
    console.log(new Date().toLocaleString(), `[vehicles] ${req.user.name} imported the vehicle list: ${summary.add} added, ${summary.update} updated.`);
    res.json({ summary, rows });
  });

  app.delete('/api/vehicles/:id', requireRole('admin'), (req, res) => {
    q('DELETE FROM vehicles WHERE id = ?').run(Number(req.params.id));
    res.json({ ok: true });
  });

}

module.exports = { mountVehicles };
