#!/usr/bin/env node
// Smaller copies of the website's pictures, for faster pages. For every .jpg/.png under site/img
// it writes NAME.webp (at most 1600 wide) and NAME-800.webp (800 wide, for phones), when they're missing
// or older than the picture. Pages then use them on their own (src/sitepages.js swaps them in).
// Needs ImageMagick ("convert"). Run after new screenshots: node scripts/site-webp.js
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const IMG = path.join(__dirname, '..', 'site', 'img');
const SKIP = /(^|\/)(share|app-icon|icon-\d+)[^/]*$/; // social preview and icons stay as they are
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
let made = 0;
for (const f of walk(IMG)) {
  if (!/\.(jpe?g|png)$/i.test(f) || SKIP.test(f.replace(/\\/g, '/'))) continue;
  const base = f.replace(/\.(jpe?g|png)$/i, '');
  const src = fs.statSync(f).mtimeMs;
  for (const [out, args] of [[`${base}.webp`, ['-resize', '1600x>']], [`${base}-800.webp`, ['-resize', '800x>']]]) {
    if (fs.existsSync(out) && fs.statSync(out).mtimeMs >= src) continue;
    execFileSync('convert', [f, ...args, '-strip', '-quality', '78', '-define', 'webp:method=6', out]);
    made++;
  }
}
console.log(`${made} WebP file${made === 1 ? '' : 's'} written.`);
