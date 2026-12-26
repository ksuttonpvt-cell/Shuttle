// The website's pages, with a fingerprint on each style and script link (css/site.css?v=1a2b3c4d).
// When a file changes, its link changes, so no browser or Cloudflare cache can pair a new page
// with an old style or script file (the page would show up unstyled, with parts missing).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function siteHtml(siteDir) {
  const prints = new Map(); // file → { mtime, v }
  const print = (rel) => {
    const file = path.join(siteDir, rel);
    let st; try { st = fs.statSync(file); } catch { return null; }
    const old = prints.get(file);
    if (old && old.mtime === st.mtimeMs) return old.v;
    const v = crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex').slice(0, 8);
    prints.set(file, { mtime: st.mtimeMs, v });
    return v;
  };
  // "../css/…" is a page one folder down (the Spanish site, es/) using the same files.
  const LINK = /\b(href|src)="((?:\.\/|\.\.\/)?(?:css|js)\/[A-Za-z0-9._\/-]+\.(?:css|js))"/g;
  // The web font loads alongside the page instead of holding it up; the text shows in the
  // system font for a moment, then switches (the font asks for display=swap).
  const FONT = /<link rel="stylesheet" href="(https:\/\/fonts\.googleapis\.com\/[^"]+)">/g;
  const fonts = (html) => html.replace(FONT, (m, href) => `<link rel="preload" as="style" href="${href}"><link rel="stylesheet" href="${href}" media="print" onload="this.media='all'"><noscript>${m}</noscript>`);
  const stamp = (html) => fonts(pictures(html.replace(LINK, (m, attr, ref) => { const v = print(ref.replace(/^\.\.?\//, '')); return v ? `${attr}="${ref}?v=${v}"` : m; })));
  // Pictures: the smaller WebP copies (scripts/site-webp.js) when they're there, 800 wide for phones
  // and at most 1600 wide for computers. The page files themselves keep the .jpg/.png names.
  const has = new Map();
  const exists = (rel) => { if (!has.has(rel)) has.set(rel, fs.existsSync(path.join(siteDir, rel))); return has.get(rel); };
  const IMG = /<img\b([^>]*?)\bsrc="((?:\.\.\/)?)(img\/[A-Za-z0-9._\/-]+)\.(?:jpe?g|png)"([^>]*)>/g;
  const pictures = (html) => html.replace(IMG, (m, pre, up, name, post) => {
    if (!exists(`${name}.webp`)) return m;
    const w = Number((m.match(/\bwidth="(\d+)"/) || [])[1]) || 0;
    const set = w > 800 && exists(`${name}-800.webp`) ? ` srcset="${up}${name}-800.webp 800w, ${up}${name}.webp ${Math.min(w, 1600)}w" sizes="(max-width: 820px) 100vw, 1100px"` : '';
    return `<img${pre}src="${up}${name}.webp"${set}${post}>`;
  });
  function render(file) {
    let st; try { st = fs.statSync(file); } catch { return null; }
    if (!st.isFile()) return null;
    const raw = fs.readFileSync(file, 'utf8');
    return stamp(raw);
  }
  // Which page a path asks for ("/" → index.html, "/demo" → demo.html), or null.
  function pageFor(urlPath) {
    let p; try { p = decodeURIComponent(urlPath); } catch { return null; }
    if (p.includes('\0') || p.split('/').includes('..')) return null;
    if (p.endsWith('/')) p += 'index.html';
    else if (!path.extname(p)) p += '.html';
    if (!p.endsWith('.html')) return null;
    const file = path.join(siteDir, p);
    return file.startsWith(siteDir + path.sep) ? file : null;
  }
  // Express middleware: sends a page with fingerprinted links, or passes on (files, 404s).
  function sitePage(req, res, next) {
    if (!['GET', 'HEAD'].includes(req.method)) return next();
    const file = pageFor(req.path);
    const html = file && render(file);
    if (html == null) return next();
    res.setHeader('Cache-Control', 'no-cache');
    res.type('html').send(html);
  }
  sitePage.stamp = stamp;
  return sitePage;
}

module.exports = { siteHtml };
