// The Server page check-up: who to call first.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { checkUp } = require('../src/nudges');

const NOW = Date.parse('2027-03-10T15:00:00Z');
const ago = (d) => new Date(NOW - d * 86400000).toISOString();
const biz = (o = {}) => ({ name: 'Elm Auto', created_at: ago(60), setup_done: true, paused: false, plan: { limits: { max_vans: 4 } }, usage: { rides_total: 400, rides_week: 30, rides_prev_week: 28, last_ride: ago(0), vans: 2 }, ...o });

test('doing fine, busy', () => {
  const c = checkUp(biz(), { at: NOW, today: '2027-03-10' });
  assert.equal(c.level, 'good'); assert.equal(c.reasons[0].text, 'Busy: 30 rides this week');
});
test('behind on payment comes first', () => {
  const c = checkUp(biz(), { billing: { status: 'past_due' }, at: NOW });
  assert.equal(c.level, 'call'); assert.equal(c.reasons[0].text, 'Behind on payment');
});
test('quiet, trial ending, follow-up note, setup stuck, rides down, out of room', () => {
  assert.equal(checkUp(biz({ usage: { rides_total: 40, rides_week: 0, last_ride: ago(20), vans: 1 } }), { at: NOW }).level, 'call');
  assert.equal(checkUp(biz({ usage: { rides_total: 40, rides_week: 0, last_ride: ago(9), vans: 1 } }), { at: NOW }).level, 'watch');
  const t = checkUp(biz({ plan: { trial_ends: new Date(NOW + 3 * 86400000).toISOString(), limits: {} } }), { at: NOW });
  assert.equal(t.level, 'call'); assert.equal(t.reasons[0].text, 'Trial ends in 3 days');
  assert.equal(checkUp(biz({ plan: { trial_ends: new Date(NOW + 3 * 86400000).toISOString(), limits: {} } }), { billing: { status: 'trialing' }, at: NOW }).level, 'good', 'card on file');
  assert.equal(checkUp(biz(), { note: { follow_up: '2027-03-10' }, at: NOW, today: '2027-03-10' }).reasons[0].text, 'Follow up today (your note)');
  assert.equal(checkUp(biz(), { note: { follow_up: '2027-03-11' }, at: NOW, today: '2027-03-10' }).level, 'good');
  assert.equal(checkUp(biz({ setup_done: false, created_at: ago(5) }), { at: NOW }).reasons[0].text, 'Setup not finished after 5 days');
  assert.equal(checkUp(biz({ usage: { rides_total: 400, rides_week: 8, rides_prev_week: 30, last_ride: ago(1), vans: 2 } }), { at: NOW }).level, 'watch');
  const full = checkUp(biz({ usage: { rides_total: 400, rides_week: 30, rides_prev_week: 30, last_ride: ago(0), vans: 4 } }), { at: NOW });
  assert.equal(full.level, 'watch'); assert.match(full.reasons[0].text, /room to grow/);
  assert.equal(checkUp(biz({ paused: true }), { at: NOW }).level, 'good');
});
