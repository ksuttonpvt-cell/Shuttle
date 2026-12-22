#!/usr/bin/env node
// Builds site/help.html: short how-to guides, one section each, linked by #id from the app
// (the account menu's How-to guides, and each step of the welcome emails). Run after changing
// the text here:   node scripts/site-help.js     (site-pages.js runs it too, then the Spanish site)
const fs = require('node:fs');
const path = require('node:path');

const SITE = path.join(__dirname, '..', 'site');
const BASE = 'https://turaslubtha.com/';
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// **bold** for the buttons and menus to look for.
const md = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/\[([^\]]+)\]\(([a-z0-9./#-]+)\)/g, '<a href="$2">$1</a>');

// [group, [[id, title, [steps], tip]]]
const GUIDES = [
  ['Getting started', [
    ['getting-started', 'Your first day: the Getting started list', [
      'Sign in and open **Overview**. The **Getting started** list is at the top.',
      'Each step has a button that takes you to the right place.',
      'Steps tick themselves off once they’re done. The list goes away once you’re set up, or tap **Hide**.',
    ], 'Most businesses are running the same day: your place, one van, one driver and a test ride is all it takes.'],
    ['place', 'Put your place on the map', [
      'Go to **Settings → Business**.',
      'Type your address and pick it from the list, then check the pin is on your door.',
      'Tap **Save**. Rides start and end here, and drivers are sent here.',
    ]],
    ['van', 'Add a van', [
      'Go to **Vehicles** and tap **＋ Add a vehicle**.',
      'Give it a name drivers will know (like “Van 1”), the seats and the plate.',
      'Only **Shuttle** vehicles can be picked by drivers. Fleet vehicles have a **Make shuttle** button.',
    ]],
    ['driver', 'Add a driver', [
      'Go to **People** and tap **Add a person**.',
      'Enter their name and email, pick **Driver**, and give them a password (or send an invite link).',
      'You can be a driver too: **People → your name → Driver**.',
    ]],
    ['shift', 'Start a shift (drivers)', [
      'Open the driver app (or the **Driver** page on a phone) and sign in.',
      'Pick the van and tap **Start shift**. Allow location so the van shows on the map.',
      'Rides come to you in order. Tap the big button at each step: on the way, here, on board, done.',
      'At the end of the day, tap **End shift**.',
    ], 'Get the app for Android or iPhone on the [driver app page](driver.html).'],
    ['qr', 'Print your QR sign', [
      'Go to **QR codes & links** and tap **🖨 Print a sign**.',
      'Put it where customers wait. Scanning it asks for a ride or shows where the van is.',
      'Back on **Overview**, tap **Done** beside the step.',
    ]],
  ]],
  ['Booking rides', [
    ['ride', 'Book a ride', [
      'Tap **＋ New ride** (on the manager’s Overview) or use the front desk.',
      'Pick **Pick up** (bring them here) or **Drop off** (take them somewhere).',
      'Enter their name, phone and address, then **Now** or a time **Later**.',
      'The closest free driver gets it. The customer gets a text with a link to watch the van.',
    ]],
    ['simple-desk', 'The simple desk', [
      'Front desk staff go to **/desk** (or tap **Simple view** on the front desk).',
      'Two big buttons: **Pick up** and **Drop off**. Then today’s rides in plain words, like “Sam is on the way.”',
      'Call or cancel right from the list. **Full front desk** is one tap away.',
    ]],
    ['who-has-what', 'Who has what', [
      'On the front desk, open the **Who has what** tab.',
      'Each driver has a column with their rides in order. Rides nobody has yet are on the left.',
      'Use **Give to…** under a waiting ride to hand it to a driver.',
    ]],
    ['tracking', 'What customers see', [
      'Customers get a link by text (and email, if you turn it on). No app to download.',
      'The link shows the van on a map and how many minutes away it is.',
      'They can say they’re running late or cancel. After the ride they can rate it.',
    ]],
  ]],
  ['Managers', [
    ['spanish', 'Spanish', [
      'Staff: open the menu with your name and pick **Idioma · Language**.',
      'Customers: pick **Español** when booking. Their texts and tracking link come in Spanish.',
    ]],
    ['features', 'Turn features on or off', [
      'Go to **Settings → Features**.',
      'Switch on only what you use. Anything off is hidden from everyone.',
    ]],
    ['billing', 'Add vans, drivers or features', [
      'Go to **Settings → Billing**.',
      'Use **+** and **–** for vans and drivers, and tick the features you want.',
      'The new price shows before anything changes. Tap **Save changes**.',
    ], 'Out of room for a van or driver? The app offers **See the new price**, which opens Billing with it already added.'],
    ['reviews', 'Ask happy customers for Google reviews', [
      'Go to **Reports → Customer ratings** and tap **Settings**.',
      'Paste your Google review link. In your Google Business Profile, choose **Ask for reviews** and copy the link.',
      'Customers who give 5 stars are offered it on their tracking link.',
    ]],
    ['invite', 'Invite another business', [
      'Go to **Settings → Billing** and find **Invite a business**.',
      'Copy your link and send it to another business.',
      'When they start paying, you both get a month free.',
    ]],
    ['help', 'Get help', [
      'Open the menu with your name and tap **Help & ideas** to send a question, a problem or an idea.',
      'Or **Book a demo** on this website and we’ll walk you through it.',
    ]],
  ]],
];

function build() {
  const all = GUIDES.flatMap(([, list]) => list);
  const toc = GUIDES.map(([g, list]) => `<div class="help-group"><h2>${esc(g)}</h2><ul>${list.map(([id, t]) => `<li><a href="#${id}">${esc(t)}</a></li>`).join('')}</ul></div>`).join('');
  // A picture of the screen for each guide (made with made-up businesses), light and dark; the Spanish
  // site swaps img/help/en/ for img/help/es/ (scripts/site-es.js).
  const PHONE = new Set(['shift', 'tracking']);
  const shot = (id, t) => (fs.existsSync(path.join(SITE, 'img', 'help', 'en', `${id}-light.jpg`))
    ? `<figure class="help-shot${PHONE.has(id) ? ' phone-shot' : ''}">${['light', 'dark'].map((th) => `<a class="for-${th}" href="img/help/en/${id}-${th}.jpg" target="_blank" rel="noopener"><img src="img/help/en/${id}-${th}.jpg" alt="${esc(t)}" width="${PHONE.has(id) ? 780 : 1375}" height="${PHONE.has(id) ? 1440 : 863}" loading="lazy" decoding="async"></a>`).join('')}</figure>` : '');
  const body = all.map(([id, t, steps, tip]) => `<article class="help-item" id="${id}"><h2>${esc(t)}</h2><ol>${steps.map((s) => `<li>${md(s)}</li>`).join('')}</ol>${tip ? `<p class="help-tip">${md(tip)}</p>` : ''}${shot(id, t)}<a class="help-top" href="#top">Back to the list</a></article>`).join('\n      ');
  const index = fs.readFileSync(path.join(SITE, 'index.html'), 'utf8');
  const header = index.match(/<header class="top">[\s\S]*?<\/header>/)[0]; const footer = index.match(/<footer class="foot">[\s\S]*?<\/footer>/)[0];
  const head = index.match(/<script>\(function\(\)\{var r=document\.documentElement[\s\S]*?<\/script>/)[0];
  const title = 'How-to guides · Turas Lúbtha'; const desc = 'Short how-to guides for Turas Lúbtha: your first day, adding vans and drivers, booking rides, the driver app, QR signs, Spanish and billing.';
  const html = `<!doctype html>
<html lang="en" data-theme="light">
<head>
<!-- Built by scripts/site-help.js: change the text there, then run node scripts/site-pages.js -->
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${BASE}help.html">
<meta property="og:type" content="website"><meta property="og:site_name" content="Turas Lúbtha">
<meta property="og:url" content="${BASE}help.html"><meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:image" content="${BASE}img/share.png">
<meta name="theme-color" content="#6d28d9">
${head}
<link rel="icon" href="img/icon.svg" type="image/svg+xml">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap">
<link rel="stylesheet" href="css/site.css">
</head>
<body>
<a class="skip" href="#main">Skip to the page</a>
${header}
<main id="main">
  <section class="section help" id="top">
    <div class="wrap">
      <nav class="crumbs" aria-label="Breadcrumb"><a href="./">Home</a> <span aria-hidden="true">›</span> How-to guides</nav>
      <h1>How-to guides</h1>
      <p class="lead">Short steps for the things people do most. Stuck? Tap <b>Help &amp; ideas</b> in the app and ask us.</p>
      <div class="help-toc">${toc}</div>
      ${body}
    </div>
  </section>
</main>
${footer}
<script src="js/site.js"></script>
</body>
</html>
`;
  fs.writeFileSync(path.join(SITE, 'help.html'), html);
  return all.length;
}

if (require.main === module) console.log(`Wrote site/help.html with ${build()} guides.`);
module.exports = { build, GUIDES };
