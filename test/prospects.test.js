const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { createProspects } = require('../src/prospects');

test('prospects: old demo requests come in once; follow-ups are due once per date; customers and "not now" are left alone', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE demo_requests (id INTEGER PRIMARY KEY, created_at TEXT, name TEXT, business TEXT, email TEXT, phone TEXT, kind TEXT, vans TEXT, best_time TEXT, message TEXT, status TEXT DEFAULT 'new');
    INSERT INTO demo_requests VALUES (1, '2026-12-01T10:00:00Z', 'Ana', 'Sol Hotel', 'ana@sol.test', NULL, 'hotel', '1', 'mornings', 'Airport runs', 'new');
    INSERT INTO demo_requests VALUES (2, '2026-12-02T10:00:00Z', 'Ana', 'Sol Hotel', 'ANA@sol.test', NULL, 'hotel', '1', NULL, NULL, 'new');`);
  const P = createProspects(db);
  assert.equal(P.backfill(), 2);
  assert.equal(P.list().length, 1, 'the same email is one prospect');
  assert.equal(P.backfill(), 0, 'and only once');
  const ana = P.list()[0];
  assert.deepEqual([ana.business, ana.kind, ana.stage], ['Sol Hotel', 'hotel', 'new']);
  assert.ok(P.log(ana.id).some((l) => /Airport runs/.test(l.text || '')));
  const b = P.add({ business: 'Won Motors', stage: 'customer', follow_up: '2026-12-01' });
  P.update(ana.id, { follow_up: '2026-12-28' });
  assert.deepEqual(P.due('2026-12-29').map((p) => p.id), [ana.id], 'customers aren’t reminded');
  P.markReminded(ana.id);
  assert.equal(P.due('2026-12-29').length, 0, 'once for that date');
  P.update(ana.id, { follow_up: '2026-12-30' });
  assert.equal(P.due('2026-12-30').length, 1, 'a new date reminds again');
  assert.equal(P.countDue('2026-12-30'), 1);
  assert.ok(P.remove(b.id));
});
