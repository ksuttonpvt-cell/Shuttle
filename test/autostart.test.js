process.removeAllListeners('warning');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const autostart = require('../src/autostart');

// Start with Windows (Shuttle Control → Power). The task itself only exists on Windows.
test('Start with Windows: off and explained away from Windows; the script sets a boot task with no password', async () => {
  if (process.platform !== 'win32') {
    assert.equal(autostart.supported, false);
    assert.equal(await autostart.isOn(), false);
    await assert.rejects(autostart.set(true, '/x'), /for Windows PCs/);
  }
  const ps = fs.readFileSync(path.join(__dirname, '..', 'src', 'autostart.ps1'), 'utf8');
  assert.match(ps, /New-ScheduledTaskTrigger -AtStartup/);
  assert.match(ps, /-LogonType S4U/, 'runs without anyone signed in, and without saving a password');
  assert.match(ps, /-ExecutionTimeLimit \(\[TimeSpan\]::Zero\)/, 'never stopped after 3 days');
  assert.match(ps, /-MultipleInstances IgnoreNew/);
  assert.match(ps, /TaskName \$name/); assert.match(ps, new RegExp(`'${autostart.TASK}'`));
});
