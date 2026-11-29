process.removeAllListeners('warning');
// Free trials: Starter and Dealer businesses get their plan free for a while, then move to Free
// and keep everything they set up. Group (enterprise) never gets one.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDb } = require('../src/db');
const { createBusinesses } = require('../src/businesses');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-trial-'));
let at = Date.parse('2026-12-01T12:00:00Z');
const DAY = 86400000;
const logs = [];
const dir = createBusinesses({ dataDir, openDb, makeApp: () => () => {}, log: (m) => logs.push(m), clock: () => at });
after(() => { dir.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

test('a Dealer trial runs 14 days, survives plan edits, then becomes Free', () => {
  assert.ok(!dir.create({ slug: 'harbor', name: 'Harbor Hotel', plan: { preset: 'dealer', trial_days: 14 } }).error);
  let p = dir.getPlan('harbor');
  assert.equal(p.tier, 'dealer');
  assert.equal(p.trial_ends, new Date(at + 14 * DAY).toISOString());
  assert.equal(p.features.bdc, true, 'the whole plan during the trial');

  // The owner changes a feature: the trial keeps running (no trial_days sent).
  dir.setPlan('harbor', { tier: 'dealer', features: { ...p.features, spectate: false }, limits: p.limits });
  assert.equal(dir.getPlan('harbor').trial_ends, p.trial_ends);

  // Day 13: still Dealer. Day 15: Free, with a note of the trial that ended.
  at += 13 * DAY;
  assert.equal(dir.getPlan('harbor').tier, 'dealer');
  at += 2 * DAY;
  p = dir.getPlan('harbor');
  assert.equal(p.tier, 'free');
  assert.equal(p.trial_ends, undefined);
  assert.equal(p.trial_was, 'dealer');
  assert.ok(p.trial_ended);
  assert.deepEqual(p.limits, { max_drivers: 2, max_vans: 1 });
  assert.equal(p.features.bdc, false);
  assert.equal(p.features.reports, true, 'reports are free on every plan');
  assert.ok(logs.some((m) => /harbor: free trial of Dealer ended/.test(m)));

  // Later the owner puts them on Starter for real: the old note stays, no new trial.
  dir.setPlan('harbor', { preset: 'starter' });
  p = dir.getPlan('harbor');
  assert.equal(p.tier, 'starter'); assert.equal(p.trial_ends, undefined); assert.equal(p.trial_was, 'dealer');
});

test('the owner extends or ends a trial; Group never gets one', () => {
  dir.create({ slug: 'pine', name: 'Pine Auto', plan: { preset: 'starter', trial_days: 14 } });
  dir.setPlan('pine', { preset: 'starter', trial_days: 30 });
  assert.equal(dir.getPlan('pine').trial_ends, new Date(at + 30 * DAY).toISOString(), 'extended');
  dir.setPlan('pine', { preset: 'starter', trial_days: 0 });
  assert.equal(dir.getPlan('pine').trial_ends, undefined, 'ended: they keep Starter');
  at += 60 * DAY;
  assert.equal(dir.getPlan('pine').tier, 'starter', 'no trial, no drop to Free');

  dir.create({ slug: 'fleet', name: 'Big Fleet', plan: { preset: 'group', trial_days: 14 } });
  assert.equal(dir.getPlan('fleet').trial_ends, undefined);
  // Moving off a trial plan to Group drops the trial too.
  dir.create({ slug: 'move', name: 'Mover', plan: { preset: 'dealer', trial_days: 14 } });
  dir.setPlan('move', { preset: 'group' });
  assert.equal(dir.getPlan('move').trial_ends, undefined);
});

test('the trial length is set with the prices', () => {
  assert.equal(dir.pricing().trial_days, 14);
  assert.deepEqual(dir.pricing().trial_tiers, ['starter', 'dealer']);
  dir.setPricing({ trial_days: 21 });
  assert.equal(dir.pricing().trial_days, 21);
});
