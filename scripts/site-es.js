#!/usr/bin/env node
// Builds the Spanish website (site/es/…) from the English pages, using site/i18n/es.json:
// each piece of text on a page (a heading, a paragraph, a button, an image's description…) is
// looked up by its English and replaced with the Spanish. Run after changing an English page or
// es.json:   node scripts/site-es.js          (writes site/es/ and lists anything missing)
//            node scripts/site-es.js --check  (only lists what has no Spanish yet)
// A page script marked <script data-own-es> carries its own Spanish (the live demo) and is left as it is.
const fs = require('node:fs');
const path = require('node:path');

const SITE = path.join(__dirname, '..', 'site');
const OUT = path.join(SITE, 'es');
const BASE = 'https://turaslubtha.com/';
// The pages that get a Spanish version (everything else stays English and is linked as is).
const PAGES = () => fs.readdirSync(SITE).filter((f) => f.endsWith('.html'));

const norm = (s) => s.replace(/\s+/g, ' ').trim();
// Tags that stay inside a piece of text ("Book a <b>demo</b>"); any other tag ends it.
const INLINE = new Set(['b', 'strong', 'i', 'em', 'br', 'small', 'code', 'sup', 'kbd', 'abbr', 'wbr']);
const ATTRS = ['alt', 'aria-label', 'placeholder', 'title'];
const META = /<meta (name|property)="(description|og:title|og:description|twitter:title|twitter:description)" content="([^"]*)">/g;

// Splits a page into pieces of text to translate. Returns [{start, end, key}] in page order.
function pieces(html) {
  const out = [];
  const re = /<!--[\s\S]*?-->|<![^>]*>|<(script|style|svg|template|title)\b[\s\S]*?<\/\1>|<\/?([a-zA-Z0-9]+)\b[^>]*>|[^<]+/g;
  let run = null; // {start, end, text}
  const close = () => { if (run && /[A-Za-z]/.test(run.text)) out.push({ start: run.start, end: run.end }); run = null; };
  let m;
  while ((m = re.exec(html))) {
    const tok = m[0]; const tag = (m[2] || '').toLowerCase();
    if (m[1] || tok.startsWith('<!')) { close(); continue; }
    if (tag) {
      // An inline tag, or a link in the middle of a sentence: part of the text.
      const midSentence = tag === 'a' && run && /\S/.test(run.text) && !tok.startsWith('</');
      const linkEnd = tag === 'a' && tok.startsWith('</') && run && run.inLink;
      if (INLINE.has(tag) || midSentence || linkEnd) {
        // An opening inline tag can start a piece ("<b>Hotels</b>").
        if (!run && INLINE.has(tag) && !tok.startsWith('</') && tag !== 'br' && tag !== 'wbr') { run = { start: m.index, end: m.index + tok.length, text: '' }; continue; }
        if (run) { run.end = m.index + tok.length; if (midSentence) run.inLink = true; if (linkEnd) run.inLink = false; }
        continue;
      }
      close(); continue;
    }
    if (!run) { if (!/\S/.test(tok)) continue; run = { start: m.index, end: m.index + tok.length, text: tok }; } else { run.end = m.index + tok.length; run.text += tok; }
  }
  close();
  // Trim the spaces around each piece (they stay in the page as they are).
  return out.map(({ start, end }) => {
    const s = html.slice(start, end); const a = s.length - s.trimStart().length; const b = s.length - s.trimEnd().length;
    return { start: start + a, end: end - b, key: norm(s) };
  }).filter((p) => p.key && /[A-Za-z]{2,}/.test(p.key.replace(/<[^>]+>/g, '')));
}

function translate(file, dict, missing) {
  let html = fs.readFileSync(path.join(SITE, file), 'utf8');
  html = html.replace(/\n?\s*<a class="lang-switch"[\s\S]*?<\/a>/g, ''); // the English page's own switch
  const es = (en) => { const k = norm(en); if (dict[k] != null) return dict[k]; missing.add(k); return en; };
  // Attributes and meta text first (they're inside tags, which the text pass skips).
  html = html.replace(/<title>([^<]*)<\/title>/, (m, t) => `<title>${es(t)}</title>`);
  html = html.replace(META, (m, kind, name, c) => `<meta ${kind}="${name}" content="${es(c)}">`);
  // (Not inside a script that has its own Spanish: its attributes are built from both languages.)
  const own = []; html = html.replace(/<script data-own-es>[\s\S]*?<\/script>/g, (m) => `\u0000${own.push(m) - 1}\u0000`);
  html = html.replace(new RegExp(` (${ATTRS.join('|')})="([^"]*[A-Za-z]{2,}[^"]*)"`, 'g'), (m, a, v) => (a === 'title' && /^https?:/.test(v) ? m : ` ${a}="${es(v)}"`));
  html = html.replace(/\u0000(\d+)\u0000/g, (m, i) => own[Number(i)]);
  // Structured data for Google: its questions and descriptions in Spanish too.
  html = html.replace(/(<script type="application\/ld\+json">)([\s\S]*?)(<\/script>)/g, (m, a, json, b) => {
    try {
      const walk = (v, k) => (typeof v === 'string' ? (['name', 'text', 'description'].includes(k) && /[A-Za-z]{3,} [A-Za-z]/.test(v) ? es(v) : v) : Array.isArray(v) ? v.map((x) => walk(x, k)) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([kk, vv]) => [kk, walk(vv, kk)])) : v);
      return a + JSON.stringify(walk(JSON.parse(json))) + b;
    } catch { return m; }
  });
  // A page's own script (the demo form, the driver page): its messages, when es.json has them word for word.
  html = html.replace(/(<script>)([\s\S]*?)(<\/script>)/g, (m, a, js, b) => a + js.replace(/'([^'\\\n]{3,})'|"([^"\\\n]{3,})"/g, (q, s1, s2) => {
    const en = s1 != null ? s1 : s2; const v = dict[en];
    if (v == null || !/[A-Za-z]{3,}/.test(en)) return q;
    return s1 != null ? `'${v.replace(/'/g, '’')}'` : `"${v.replace(/"/g, '”')}"`;
  }) + b);
  // The text itself, back to front so the positions stay right.
  const list = pieces(html);
  for (let i = list.length - 1; i >= 0; i--) { const p = list[i]; html = html.slice(0, p.start) + es(html.slice(p.start, p.end)) + html.slice(p.end); }
  // The top menu is tight: shorter words there than in the page text.
  html = html.replace(/<nav class="nav"[\s\S]*?<\/nav>/, (nav) => nav.replace('>Demo en vivo<', '>Demo<').replace('>Quiosco de vestíbulo<', '>Quiosco<'));
  return html;
}

// Links, files and addresses for a page living one folder down (site/es/).
function relocate(html, file, spanish) {
  const has = (f) => spanish.includes(f);
  html = html.replace(/<html lang="en"/, '<html lang="es"');
  // Files the pages share: one folder up.
  html = html.replace(/"img\/help\/en\//g, '"img/help/es/'); // the how-to guides' pictures, in Spanish
  html = html.replace(/(href|src|srcset|content)="((?:css|js|img|vendor|fonts)\/[^"]*)"/g, '$1="../$2"');
  html = html.replace(/(href)="(manifest\.webmanifest)"/g, '$1="../$2"');
  // Pages: the Spanish one when there is one, else the English one.
  html = html.replace(/(href|src)="(\.\/|)([a-z0-9-]*\.html|)((?:[?#][^"]*)?)"/g, (m, attr, dot, page, rest) => {
    if (!dot && !page) return m; // "#section" on the same page
    const f = page || 'index.html';
    if (has(f)) return `${attr}="${page ? page : './'}${rest}"`;
    return `${attr}="../${page}${rest}"`;
  });
  // Its own address for Google.
  const p = file === 'index.html' ? '' : file;
  html = html.replace(/<link rel="canonical" href="[^"]*">/, `<link rel="canonical" href="${BASE}es/${p}">`).replace(/<meta property="og:url" content="[^"]*">/, `<meta property="og:url" content="${BASE}es/${p}">`);
  return html;
}

// Both versions list each other (hreflang), and the menu gets a switch to the other language.
function alternates(html, file, lang) {
  const p = file === 'index.html' ? '' : file;
  const tags = `<link rel="alternate" hreflang="en" href="${BASE}${p}"><link rel="alternate" hreflang="es" href="${BASE}es/${p}"><link rel="alternate" hreflang="x-default" href="${BASE}${p}">`;
  html = html.replace(/<link rel="alternate" hreflang="en"[^\n]*\n?/g, '');
  html = html.replace(/(<link rel="canonical"[^>]*>)/, `$1\n${tags}`);
  const sw = lang === 'en'
    ? `<a class="lang-switch" href="es/${p}" hreflang="es" lang="es" title="Ver en español"><span class="ls-long">Español</span><span class="ls-short">ES</span></a>`
    : `<a class="lang-switch" href="../${p}" hreflang="en" lang="en" title="View in English"><span class="ls-long">English</span><span class="ls-short">EN</span></a>`;
  html = html.replace(/\n?\s*<a class="lang-switch"[\s\S]*?<\/a>/g, '');
  html = html.replace(/(<div class="top-actions">|<div class="cta">)/, `$1\n      ${sw}`); // the menu, or the live demo's slim bar
  return html;
}

function build({ check = false } = {}) {
  const dict = JSON.parse(fs.readFileSync(path.join(SITE, 'i18n', 'es.json'), 'utf8'));
  const missing = new Set();
  const spanish = PAGES();
  if (!check) fs.mkdirSync(OUT, { recursive: true });
  for (const f of spanish) {
    // The English page gets its language switch and alternates; the Spanish one is built from it.
    const enPath = path.join(SITE, f); const en = alternates(fs.readFileSync(enPath, 'utf8'), f, 'en');
    if (!check) fs.writeFileSync(enPath, en);
    const es = alternates(relocate(translate(f, dict, missing), f, spanish), f, 'es');
    if (!check) fs.writeFileSync(path.join(OUT, f), es);
  }
  return { missing: [...missing], pages: spanish };
}

if (require.main === module) {
  const r = build({ check: process.argv.includes('--check') });
  if (r.missing.length) { console.log(`${r.missing.length} piece(s) of text have no Spanish yet:`); for (const k of r.missing) console.log(`  ${JSON.stringify(k)}`); process.exitCode = 1; }
  else console.log(`Spanish website: ${r.pages.length} pages, all text translated.`);
}
module.exports = { build, pieces, PAGES };
