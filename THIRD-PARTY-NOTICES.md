# Third-party notices

Turas Lúbtha is closed-source software (see [LICENSE](LICENSE)). It is built with the free,
open-source pieces below. Each is used under its own license, which stays with it: the full text of
each license is in that package's own folder (`node_modules/<package>/LICENSE`, or the package's
page linked below). Nothing here changes those licenses, and Turas Lúbtha's license does not apply
to them.

This file is made by `node scripts/notices.js`. Run it again after adding or updating a package.

## Services and content

| What | Where it's used | License or terms |
|---|---|---|
| [Node.js](https://nodejs.org) | Runs the server | MIT and others (nodejs.org/en/about/license) |
| [Flutter](https://flutter.dev) and Dart | The driver app | BSD-3-Clause |
| [Inter](https://rsms.me/inter/) font, served by Google Fonts | Website and staff pages | SIL Open Font License 1.1 |
| [OpenStreetMap](https://www.openstreetmap.org/copyright) map data and tiles | Every map | Data: Open Database License (ODbL). Maps must show "© OpenStreetMap contributors", which they do. Tile use follows the OpenStreetMap tile usage policy. |
| [OSRM](https://project-osrm.org) routing (demo server) | Drive times and routes | OSRM is BSD-2-Clause. The public demo server is for light use under its own usage policy. |

## Server (108 packages, including the ones they use)

| Package | Version | License |
|---|---|---|
| [accepts](https://github.com/jshttp/accepts) | 2.0.0 | MIT |
| [agent-base](https://github.com/TooTallNate/proxy-agents) | 9.0.1 | MIT |
| [ansi-regex](https://github.com/chalk/ansi-regex) | 5.0.1 | MIT |
| [ansi-styles](https://github.com/chalk/ansi-styles) | 4.3.0 | MIT |
| [asn1.js](https://github.com/indutny/asn1.js) | 5.4.1 | MIT |
| [bn.js](https://github.com/indutny/bn.js) | 4.12.5 | MIT |
| [body-parser](https://github.com/expressjs/body-parser) | 2.4.0 | MIT |
| [buffer-equal-constant-time](https://github.com/goinstant/buffer-equal-constant-time) | 1.0.1 | BSD-3-Clause |
| [bytes](https://github.com/visionmedia/bytes.js) | 3.1.2 | MIT |
| [call-bind-apply-helpers](https://github.com/ljharb/call-bind-apply-helpers) | 1.0.2 | MIT |
| [call-bound](https://github.com/ljharb/call-bound) | 1.0.4 | MIT |
| [camelcase](https://github.com/sindresorhus/camelcase) | 5.3.1 | MIT |
| [cliui](http://github.com/yargs/cliui) | 6.0.0 | ISC |
| [color-convert](https://github.com/Qix-/color-convert) | 2.0.1 | MIT |
| [color-name](https://github.com/colorjs/color-name) | 1.1.4 | MIT |
| [content-disposition](https://github.com/jshttp/content-disposition) | 2.0.1 | MIT |
| [content-type](https://github.com/jshttp/content-type) | 2.1.0 | MIT |
| [cookie](https://github.com/jshttp/cookie) | 0.7.2 | MIT |
| [cookie-signature](https://github.com/visionmedia/node-cookie-signature) | 1.2.2 | MIT |
| [debug](https://github.com/debug-js/debug) | 4.4.3 | MIT |
| [decamelize](https://github.com/sindresorhus/decamelize) | 1.2.0 | MIT |
| [depd](https://github.com/dougwilson/nodejs-depd) | 2.0.0 | MIT |
| [dijkstrajs](https://github.com/tcort/dijkstrajs) | 1.0.3 | MIT |
| [dunder-proto](https://github.com/es-shims/dunder-proto) | 1.0.1 | MIT |
| [ecdsa-sig-formatter](https://github.com/Brightspace/node-ecdsa-sig-formatter) | 1.0.11 | Apache-2.0 |
| [ee-first](https://github.com/jonathanong/ee-first) | 1.1.1 | MIT |
| [emoji-regex](https://github.com/mathiasbynens/emoji-regex) | 8.0.0 | MIT |
| [encodeurl](https://github.com/pillarjs/encodeurl) | 2.0.3 | MIT |
| [es-define-property](https://github.com/ljharb/es-define-property) | 1.0.1 | MIT |
| [es-errors](https://github.com/ljharb/es-errors) | 1.3.0 | MIT |
| [es-object-atoms](https://github.com/ljharb/es-object-atoms) | 1.1.2 | MIT |
| [escape-html](https://github.com/component/escape-html) | 1.0.3 | MIT |
| [etag](https://github.com/jshttp/etag) | 1.8.1 | MIT |
| [express](https://github.com/expressjs/express) | 5.3.0 | MIT |
| [finalhandler](https://github.com/pillarjs/finalhandler) | 2.1.1 | MIT |
| [find-up](https://github.com/sindresorhus/find-up) | 4.1.0 | MIT |
| [forwarded](https://github.com/jshttp/forwarded) | 0.2.0 | MIT |
| [fresh](https://github.com/jshttp/fresh) | 2.0.0 | MIT |
| [function-bind](https://github.com/Raynos/function-bind) | 1.1.2 | MIT |
| [get-caller-file](https://github.com/stefanpenner/get-caller-file) | 2.0.5 | ISC |
| [get-intrinsic](https://github.com/ljharb/get-intrinsic) | 1.3.0 | MIT |
| [get-proto](https://github.com/ljharb/get-proto) | 1.0.1 | MIT |
| [gopd](https://github.com/ljharb/gopd) | 1.2.0 | MIT |
| [has-symbols](https://github.com/inspect-js/has-symbols) | 1.1.0 | MIT |
| [hasown](https://github.com/inspect-js/hasOwn) | 2.0.4 | MIT |
| [http_ece](https://github.com/martinthomson/encrypted-content-encoding) | 1.2.1 | MIT |
| [http-errors](https://github.com/jshttp/http-errors) | 2.0.1 | MIT |
| [https-proxy-agent](https://github.com/TooTallNate/proxy-agents) | 9.1.1 | MIT |
| [iconv-lite](https://github.com/pillarjs/iconv-lite) | 0.7.3 | MIT |
| [inherits](https://github.com/isaacs/inherits) | 2.0.4 | ISC |
| [ipaddr.js](https://github.com/whitequark/ipaddr.js) | 1.9.1 | MIT |
| [is-fullwidth-code-point](https://github.com/sindresorhus/is-fullwidth-code-point) | 3.0.0 | MIT |
| [is-promise](https://github.com/then/is-promise) | 4.0.0 | MIT |
| [jwa](https://github.com/brianloveswords/node-jwa) | 2.0.1 | MIT |
| [jws](https://github.com/brianloveswords/node-jws) | 4.0.1 | MIT |
| [leaflet](https://github.com/Leaflet/Leaflet) | 1.9.4 | BSD-2-Clause |
| [locate-path](https://github.com/sindresorhus/locate-path) | 5.0.0 | MIT |
| [math-intrinsics](https://github.com/es-shims/math-intrinsics) | 1.1.0 | MIT |
| [media-typer](https://github.com/jshttp/media-typer) | 1.1.1 | MIT |
| [merge-descriptors](https://github.com/sindresorhus/merge-descriptors) | 2.0.0 | MIT |
| [mime-db](https://github.com/jshttp/mime-db) | 1.54.0 | MIT |
| [mime-types](https://github.com/jshttp/mime-types) | 3.0.2 | MIT |
| [minimalistic-assert](https://github.com/calvinmetcalf/minimalistic-assert) | 1.0.1 | ISC |
| [ms](https://github.com/vercel/ms) | 2.1.3 | MIT |
| [negotiator](https://github.com/jshttp/negotiator) | 1.1.0 | MIT |
| [object-inspect](https://www.npmjs.com/package/object-inspect) | 1.14.0 | MIT |
| [on-finished](https://github.com/jshttp/on-finished) | 2.4.2 | MIT |
| [once](https://github.com/isaacs/once) | 1.4.0 | ISC |
| [p-limit](https://github.com/sindresorhus/p-limit) | 2.3.0 | MIT |
| [p-locate](https://github.com/sindresorhus/p-locate) | 4.1.0 | MIT |
| [p-try](https://github.com/sindresorhus/p-try) | 2.2.0 | MIT |
| [parseurl](https://github.com/pillarjs/parseurl) | 1.3.3 | MIT |
| [path-exists](https://github.com/sindresorhus/path-exists) | 4.0.0 | MIT |
| [path-to-regexp](https://github.com/pillarjs/path-to-regexp) | 8.4.2 | MIT |
| [pngjs](https://github.com/lukeapage/pngjs) | 5.0.0 | MIT |
| [proxy-addr](https://github.com/jshttp/proxy-addr) | 2.0.8 | MIT |
| [proxy-agent-negotiate](https://github.com/TooTallNate/proxy-agents) | 1.1.1 | MIT |
| [qrcode](https://github.com/soldair/node-qrcode) | 1.5.4 | MIT |
| [qs](https://github.com/ljharb/qs) | 6.17.2 | BSD-3-Clause |
| [range-parser](https://github.com/jshttp/range-parser) | 1.3.0 | MIT |
| [raw-body](https://github.com/stream-utils/raw-body) | 3.0.2 | MIT |
| [require-directory](https://github.com/troygoode/node-require-directory) | 2.1.1 | MIT |
| [require-main-filename](https://github.com/yargs/require-main-filename) | 2.0.0 | ISC |
| [router](https://github.com/pillarjs/router) | 2.3.0 | MIT |
| [safe-buffer](https://github.com/feross/safe-buffer) | 5.2.1 | MIT |
| [safer-buffer](https://github.com/ChALkeR/safer-buffer) | 2.1.2 | MIT |
| [send](https://github.com/pillarjs/send) | 1.2.1 | MIT |
| [serve-static](https://github.com/expressjs/serve-static) | 2.2.1 | MIT |
| [set-blocking](https://github.com/yargs/set-blocking) | 2.0.0 | ISC |
| [setprototypeof](https://github.com/wesleytodd/setprototypeof) | 1.2.0 | ISC |
| [side-channel](https://github.com/ljharb/side-channel) | 1.1.1 | MIT |
| [side-channel-list](https://github.com/ljharb/side-channel-list) | 1.0.1 | MIT |
| [side-channel-map](https://github.com/ljharb/side-channel-map) | 1.0.1 | MIT |
| [side-channel-weakmap](https://github.com/ljharb/side-channel-weakmap) | 1.0.2 | MIT |
| [statuses](https://github.com/jshttp/statuses) | 2.0.2 | MIT |
| [string-width](https://github.com/sindresorhus/string-width) | 4.2.3 | MIT |
| [strip-ansi](https://github.com/chalk/strip-ansi) | 6.0.1 | MIT |
| [toidentifier](https://github.com/component/toidentifier) | 1.0.1 | MIT |
| [type-is](https://github.com/jshttp/type-is) | 2.1.0 | MIT |
| [unpipe](https://github.com/stream-utils/unpipe) | 1.0.0 | MIT |
| [vary](https://github.com/jshttp/vary) | 1.1.2 | MIT |
| [web-push](https://github.com/web-push-libs/web-push) | 4.0.0 | MPL-2.0 |
| [which-module](https://github.com/nexdrew/which-module) | 2.0.1 | ISC |
| [wrap-ansi](https://github.com/chalk/wrap-ansi) | 6.2.0 | MIT |
| [wrappy](https://github.com/npm/wrappy) | 1.0.2 | ISC |
| [y18n](https://github.com/yargs/y18n) | 4.0.3 | ISC |
| [yargs](https://github.com/yargs/yargs) | 15.4.1 | MIT |
| [yargs-parser](https://github.com/yargs/yargs-parser) | 18.1.3 | ISC |

## Driver app (Flutter packages used directly)

| Package | Version | License |
|---|---|---|
| [battery_plus](https://pub.dev/packages/battery_plus) | 7.1.2 | BSD-3-Clause |
| [cupertino_icons](https://pub.dev/packages/cupertino_icons) | 1.0.9 | MIT |
| [flutter_local_notifications](https://pub.dev/packages/flutter_local_notifications) | 23.0.4 | BSD-3-Clause |
| [flutter_secure_storage](https://pub.dev/packages/flutter_secure_storage) | 11.2.0 | BSD-3-Clause |
| [flutter_tts](https://pub.dev/packages/flutter_tts) | 4.2.5 | MIT |
| [geolocator](https://pub.dev/packages/geolocator) | 14.1.2 | MIT |
| [http](https://pub.dev/packages/http) | 1.6.0 | BSD-3-Clause |
| [image_picker](https://pub.dev/packages/image_picker) | 1.2.4 | BSD-3-Clause |
| [ota_update](https://pub.dev/packages/ota_update) | 7.1.0 | MIT |
| [shared_preferences](https://pub.dev/packages/shared_preferences) | 2.5.6 | BSD-3-Clause |
| [url_launcher](https://pub.dev/packages/url_launcher) | 6.3.3 | BSD-3-Clause |
| [webview_flutter](https://pub.dev/packages/webview_flutter) | 4.14.1 | BSD-3-Clause |

The packages these use in turn are listed in `mobile/pubspec.lock`, each under its own license.
