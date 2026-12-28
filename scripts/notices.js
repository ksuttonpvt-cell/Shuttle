// Writes THIRD-PARTY-NOTICES.md: the free, open-source pieces Turas Lúbtha is built with, and
// their licenses. Run after adding or updating a package:  node scripts/notices.js
const fs = require('node:fs');
const path = require('node:path');
const { execSync } = require('node:child_process');

const root = path.join(__dirname, '..');

// Server packages (and the packages they use), straight from node_modules.
function serverPackages() {
  const out = execSync('npm ls --omit=dev --all --parseable', { cwd: root, encoding: 'utf8' }).trim().split('\n').slice(1);
  const seen = new Map();
  for (const dir of out) {
    let p; try { p = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')); } catch { continue; }
    const license = p.license || (Array.isArray(p.licenses) ? p.licenses.map((l) => l.type || l).join(' OR ') : 'see package');
    let repo = typeof p.repository === 'string' ? p.repository : p.repository && p.repository.url;
    repo = repo ? String(repo).replace(/^git\+/, '').replace(/\.git$/, '').replace(/^git:\/\//, 'https://').replace(/^(github:|git@github\.com:)/, 'https://github.com/').replace(/^ssh:\/\/git@/, 'https://') : '';
    if (repo && /^[\w.-]+\/[\w.-]+$/.test(repo)) repo = `https://github.com/${repo}`; // "owner/name" means GitHub
    if (repo && !/^https?:\/\//.test(repo)) repo = `https://www.npmjs.com/package/${p.name}`;
    seen.set(`${p.name}@${p.version}`, { name: p.name, version: p.version, license, repo });
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// The driver app's packages (Flutter). Versions come from mobile/pubspec.lock; licenses were read
// from each package's LICENSE file on pub.dev. Check a new package's license before adding it here.
const APP = {
  battery_plus: 'BSD-3-Clause', cupertino_icons: 'MIT', flutter_local_notifications: 'BSD-3-Clause', flutter_secure_storage: 'BSD-3-Clause',
  flutter_tts: 'MIT', geolocator: 'MIT', http: 'BSD-3-Clause', image_picker: 'BSD-3-Clause', ota_update: 'MIT',
  shared_preferences: 'BSD-3-Clause', url_launcher: 'BSD-3-Clause', webview_flutter: 'BSD-3-Clause',
};
function appPackages() {
  let lock = ''; try { lock = fs.readFileSync(path.join(root, 'mobile', 'pubspec.lock'), 'utf8'); } catch { /* no app here */ }
  return Object.entries(APP).map(([name, license]) => {
    const m = lock.match(new RegExp(`\\n  ${name}:\\n(?:    .*\\n|      .*\\n)*?    version: "([^"]+)"`));
    return { name, version: m ? m[1] : '', license, repo: `https://pub.dev/packages/${name}` };
  });
}

const row = (p) => `| ${p.repo ? `[${p.name}](${p.repo})` : p.name} | ${p.version} | ${p.license} |`;
const table = (list) => ['| Package | Version | License |', '|---|---|---|', ...list.map(row)].join('\n');

const server = serverPackages();
const md = `# Third-party notices

Turas Lúbtha is closed-source software (see [LICENSE](LICENSE)). It is built with the free,
open-source pieces below. Each is used under its own license, which stays with it: the full text of
each license is in that package's own folder (\`node_modules/<package>/LICENSE\`, or the package's
page linked below). Nothing here changes those licenses, and Turas Lúbtha's license does not apply
to them.

This file is made by \`node scripts/notices.js\`. Run it again after adding or updating a package.

## Services and content

| What | Where it's used | License or terms |
|---|---|---|
| [Node.js](https://nodejs.org) | Runs the server | MIT and others (nodejs.org/en/about/license) |
| [Flutter](https://flutter.dev) and Dart | The driver app | BSD-3-Clause |
| [Inter](https://rsms.me/inter/) font, served by Google Fonts | Website and staff pages | SIL Open Font License 1.1 |
| [OpenStreetMap](https://www.openstreetmap.org/copyright) map data and tiles | Every map | Data: Open Database License (ODbL). Maps must show "© OpenStreetMap contributors", which they do. Tile use follows the OpenStreetMap tile usage policy. |
| [OSRM](https://project-osrm.org) routing (demo server) | Drive times and routes | OSRM is BSD-2-Clause. The public demo server is for light use under its own usage policy. |

## Server (${server.length} packages, including the ones they use)

${table(server)}

## Driver app (Flutter packages used directly)

${table(appPackages())}

The packages these use in turn are listed in \`mobile/pubspec.lock\`, each under its own license.
`;
fs.writeFileSync(path.join(root, 'THIRD-PARTY-NOTICES.md'), md);
console.log(`THIRD-PARTY-NOTICES.md: ${server.length} server packages, ${Object.keys(APP).length} app packages`);
