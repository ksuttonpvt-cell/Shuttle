process.removeAllListeners('warning');
// The driver's ride card has three buttons side by side (To the dealership · Call · Text).
// On a phone each is about a third of the screen, so a long label has to wrap inside its
// button rather than spill over the next one.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('ride card buttons on the driver page wrap long labels instead of spilling out', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'app.css'), 'utf8');
  const rule = css.match(/\.next-tools \.btn \{([^}]*)\}/);
  assert.ok(rule, 'the ride card buttons have their own rule');
  assert.match(rule[1], /white-space:\s*normal/, 'labels may wrap (buttons are nowrap by default)');
  assert.match(rule[1], /text-align:\s*center/);
});
