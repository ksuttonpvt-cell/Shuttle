#!/usr/bin/env node
// Builds site/questions.html: plain answers to what people ask before they sign up. Run after
// changing the text here:   node scripts/site-faq.js   (site-pages.js runs it too, then the Spanish site)
const fs = require('node:fs');
const path = require('node:path');

const SITE = path.join(__dirname, '..', 'site');
const BASE = 'https://turaslubtha.com/';
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// **bold**, and [links](page.html).
const md = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/\[([^\]]+)\]\(([a-z0-9./#-]+)\)/g, '<a href="$2">$1</a>');

// [group, [[id, question, [paragraphs]]]]
const QUESTIONS = [
  ['Price and plans', [
    ['cost', 'What does it cost?', [
      'One van and two drivers are **free**, for as long as you like. You only pay when you add more vans, more drivers or extra tools, and the price page adds it up as you choose: [see the prices](index.html#pricing).',
    ]],
    ['contract', 'Is there a contract?', [
      'No. You pay month to month and can change or cancel any time in **Settings → Billing**. If you pay for a year up front, two months are free.',
    ]],
    ['trial', 'Can we try the paid tools first?', [
      'Yes. Paid plans start with a free trial, and there’s no charge until it ends. If you don’t keep it, you drop back to the free plan and keep everything you set up.',
    ]],
    ['cancel', 'What happens if we cancel?', [
      'You keep what you paid for until the end of the time you paid for, then move to the free plan. Your rides, drivers and settings stay where they are.',
    ]],
  ]],
  ['Phones and setup', [
    ['setup', 'How long does it take to set up?', [
      'Most places are running the same day. Put your address on the map, add a van and a driver, and book a test ride. A short **Getting started** list walks you through it: [how-to guides](help.html).',
    ]],
    ['customers-app', 'Do our customers need an app?', [
      'No. When a ride is booked, the customer gets a text or email with a link. It opens a page that shows where the van is and when it will get there. Nothing to download.',
    ]],
    ['drivers-app', 'What do drivers use?', [
      'Drivers use the Turas Lúbtha driver app. On Android it’s a download; on iPhone they add it to the home screen from Safari. They see their rides in order and tap one big button at each step: [get the driver app](driver.html).',
    ]],
    ['hardware', 'Do we need special equipment?', [
      'No. The front desk works on any computer or tablet with a web browser. A tablet in the lobby can be a self-serve kiosk if you want one.',
    ]],
  ]],
  ['Texts, Spanish and your data', [
    ['texts', 'Does it send texts?', [
      'Yes, if you connect a phone number for texting. Customers can get a text when the ride is booked, when the van is on the way and when it arrives, and they can text back. Texts are billed by the texting company you connect, not by us.',
    ]],
    ['spanish', 'Does it work in Spanish?', [
      'Yes. Customers’ pages and texts, the staff pages and the driver app all work in English and Spanish. Each customer’s language is remembered for next time.',
    ]],
    ['data', 'What happens to customers’ details?', [
      'You choose how long customer details are kept after a ride (30 days unless you change it); then names, phone numbers and addresses are cleared automatically. The ride counts stay for your reports.',
    ]],
    ['own-computer', 'Can we run it on our own computer?', [
      'Yes. Most businesses let us host it, but it can also run on your own Windows or Linux computer, with the same updates. [Ask us](demo.html) and we’ll help you set it up.',
    ]],
  ]],
  ['Help', [
    ['help', 'How do we get help?', [
      'Tap **Help & ideas** in the app and write to us; a person answers. The [how-to guides](help.html) cover the things people do most, and you can [book a demo](demo.html) for a walk-through.',
    ]],
  ]],
];

// The questions as search engines read them (plain text), in English or through a translator.
const plain = (h) => String(h).replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"');
const ldFor = (all, tr) => ({ '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: all.map(([, q, ps]) => ({ '@type': 'Question', name: plain(tr(esc(q))), acceptedAnswer: { '@type': 'Answer', text: ps.map((p) => plain(tr(md(p)))).join(' ') } })) });
const ldJson = (ld) => JSON.stringify(ld).replace(/</g, '\\u003c');
// After the Spanish site is built: the Spanish page gets the questions in Spanish too.
function spanish() {
  const file = path.join(SITE, 'es', 'questions.html'); if (!fs.existsSync(file)) return;
  const dict = JSON.parse(fs.readFileSync(path.join(SITE, 'i18n', 'es.json'), 'utf8'));
  const ld = ldFor(QUESTIONS.flatMap(([, list]) => list), (x) => dict[x] || x);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/(<script type="application\/ld\+json" data-own-es>)[\s\S]*?(<\/script>)/, (m, a, b) => a + ldJson(ld) + b));
}

function build() {
  const all = QUESTIONS.flatMap(([, list]) => list);
  const body = QUESTIONS.map(([g, list]) => `<div class="faq-group"><h2>${esc(g)}</h2>${list.map(([id, q, ps]) => `<details class="faq-item" id="${id}"><summary>${esc(q)}</summary>${ps.map((p) => `<p>${md(p)}</p>`).join('')}</details>`).join('')}</div>`).join('\n      ');
  const index = fs.readFileSync(path.join(SITE, 'index.html'), 'utf8');
  const header = index.match(/<header class="top">[\s\S]*?<\/header>/)[0]; const footer = index.match(/<footer class="foot">[\s\S]*?<\/footer>/)[0];
  const head = index.match(/<script>\(function\(\)\{var r=document\.documentElement[\s\S]*?<\/script>/)[0];
  const title = 'Questions and answers · Turas Lúbtha'; const desc = 'Plain answers about Turas Lúbtha: what it costs, contracts, setup, phones and apps, texts, Spanish and customers’ details.';
  // Search engines can show the answers straight away.
  const ld = ldFor(all, (x) => x);
  const html = `<!doctype html>
<html lang="en" data-theme="light">
<head>
<!-- Built by scripts/site-faq.js: change the text there, then run node scripts/site-pages.js -->
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${BASE}questions.html">
<meta property="og:type" content="website"><meta property="og:site_name" content="Turas Lúbtha">
<meta property="og:url" content="${BASE}questions.html"><meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:image" content="${BASE}img/share.png">
<meta name="theme-color" content="#6d28d9">
${head}
<link rel="icon" href="img/icon.svg" type="image/svg+xml">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap">
<link rel="stylesheet" href="css/site.css">
<script type="application/ld+json" data-own-es>${ldJson(ld)}</script>
</head>
<body>
<a class="skip" href="#main">Skip to the page</a>
${header}
<main id="main">
  <section class="section help qa-page" id="top">
    <div class="wrap">
      <nav class="crumbs" aria-label="Breadcrumb"><a href="./">Home</a> <span aria-hidden="true">›</span> Questions</nav>
      <h1>Questions and answers</h1>
      <p class="lead">Short answers to what people ask before they start. Something else? <a href="demo.html">Ask us</a>.</p>
      ${body}
      <p class="faq-more"><a class="btn btn-main" href="index.html#pricing">See the prices</a> <a class="btn btn-ghost" href="demo.html">Book a demo</a></p>
    </div>
  </section>
</main>
${footer}
<script src="js/site.js"></script>
<script>(function(){ var h = location.hash.slice(1); var d = h && document.getElementById(h); if (d && d.tagName === 'DETAILS') d.open = true; })();</script>
</body>
</html>
`;
  fs.writeFileSync(path.join(SITE, 'questions.html'), html);
  return all.length;
}

if (require.main === module) console.log(`Wrote site/questions.html with ${build()} questions.`);
module.exports = { build, spanish, QUESTIONS };
