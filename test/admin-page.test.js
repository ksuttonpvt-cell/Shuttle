// The manager page's own script: each function name is used once, and wide things fit a phone.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const pub = path.join(__dirname, '..', 'public');
// The page's scripts, and the names of the functions made at the top level of each (2 spaces in, or none).
const scriptsOf = (file) => {
  const text = fs.readFileSync(file, 'utf8');
  return file.endsWith('.js') ? [text] : [...text.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
};
const topFunctions = (script) => [...script.matchAll(/^(?: {2})?(?:async )?function\*? (\w+)/gm)].map((m) => m[1]);

test('no page script makes two functions with the same name (the second quietly replaces the first)', () => {
  const files = [...fs.readdirSync(pub).filter((f) => f.endsWith('.html')), ...fs.readdirSync(path.join(pub, 'js')).filter((f) => f.endsWith('.js')).map((f) => `js/${f}`)];
  let seen = 0;
  for (const f of files) {
    for (const script of scriptsOf(path.join(pub, f))) {
      const names = topFunctions(script); seen += names.length;
      assert.deepEqual(names.filter((n, i) => names.indexOf(n) !== i), [], `${f}: same function name twice`);
    }
  }
  assert.ok(seen > 100, 'the functions were found');
});

test('Manager → Rides loads the rides; the Server page loads its update history', () => {
  const html = fs.readFileSync(path.join(pub, 'admin.html'), 'utf8');
  const body = (name) => (html.match(new RegExp(`\\n  async function ${name}\\(\\) \\{([\\s\\S]*?)\\n  \\}`)) || [])[1] || '';
  assert.match(html, /loaders\.history = loadHistory;/);
  assert.match(body('loadHistory'), /\/api\/rides\?scope=/);
  assert.match(body('loadUpdateHistory'), /\/api\/server\/updates/);
  assert.match(html, /loaders\.server = .*loadUpdateHistory\(\)/);
});

test('QR codes & links: the big card shrinks to fit a phone, however long the web address is', () => {
  const css = fs.readFileSync(path.join(pub, 'css', 'app.css'), 'utf8');
  const cols = [...css.matchAll(/\.qr-hero \{[^}]*grid-template-columns: ([^;]+);/g)].map((m) => m[1]);
  assert.equal(cols.length, 2, 'computer and phone');
  for (const c of cols) assert.match(c, /minmax\(0, 1fr\)$/, 'a plain 1fr grows with the address and pushes the page sideways');
});
