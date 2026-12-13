#!/usr/bin/env node
// Looks up the real driving route from each live-demo city's base to each nearby town (the
// demo's "Area" picker sends some rides out there), and saves them in site/js/live-routes.json,
// so the vans follow real roads and highways. Run it again only when the towns in
// site/live.html change:  node scripts/live-routes.js
// Routes come from the OSRM demo server (OpenStreetMap data), one request a second.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const html = fs.readFileSync(path.join(__dirname, '..', 'site', 'live.html'), 'utf8');
const src = html.match(/const CITIES = (\[[\s\S]*?\n {2}\]);/)[1];
const CITIES = new Function(`return ${src};`)(); // the demo's own list of cities and towns
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const round = (n) => Math.round(n * 10000) / 10000; // about 10 m

// Drop points that barely change the shape (Douglas-Peucker, in degrees).
function simplify(pts, tol) {
  if (pts.length < 3) return pts;
  const keep = new Array(pts.length).fill(false); keep[0] = keep[pts.length - 1] = true;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop(); let far = -1; let at = 0;
    const [ax, ay] = pts[a]; const [bx, by] = pts[b]; const dx = bx - ax; const dy = by - ay; const len = Math.hypot(dx, dy) || 1e-12;
    for (let i = a + 1; i < b; i++) { const d = Math.abs(dy * pts[i][0] - dx * pts[i][1] + bx * ay - by * ax) / len; if (d > far) { far = d; at = i; } }
    if (far > tol) { keep[at] = true; stack.push([a, at], [at, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}

(async () => {
  const out = {};
  for (const c of CITIES) {
    const lat = c.rows[c.base[1]][1]; const lng = c.cols[c.base[0]][1];
    out[c.id] = {};
    for (const [name, tlat, tlng] of c.towns || []) {
      const url = `https://router.project-osrm.org/route/v1/driving/${lng},${lat};${tlng},${tlat}?overview=full&geometries=geojson`;
      let ok = false;
      for (let attempt = 0; attempt < 3 && !ok; attempt++) {
        try {
          // curl, so a network proxy (HTTPS_PROXY) is used where there is one.
          const j = JSON.parse(execFileSync('curl', ['-s', '--max-time', '30', '-A', 'turas-live-demo-routes/1.0', url], { encoding: 'utf8' }));
          if (j.code !== 'Ok') throw new Error(j.code || 'no route');
          const pts = simplify(j.routes[0].geometry.coordinates, 0.0006).map(([x, y]) => [round(y), round(x)]); // [lat, lng]
          out[c.id][name] = { mi: Math.round(j.routes[0].distance / 1609.34 * 10) / 10, pts };
          console.log(`${c.id} → ${name}: ${out[c.id][name].mi} mi, ${pts.length} points`);
          ok = true;
        } catch (e) { console.log(`${c.id} → ${name}: ${e.message}, trying again`); await sleep(3000); }
        await sleep(1100);
      }
    }
  }
  fs.writeFileSync(path.join(__dirname, '..', 'site', 'js', 'live-routes.json'), `${JSON.stringify(out)}\n`);
  console.log('Saved site/js/live-routes.json');
})();
