// The staff pages in Spanish. Each person picks English or Español under their name (it's saved
// on their account and remembered on this device, so the sign-in page already knows). When it's
// Spanish, every piece of text the pages show is looked up here by its English and swapped,
// including text the pages draw later (new rides, messages, pop-ups). Anything not in the list
// stays in English, so a missing word never breaks a page.
//
// To fix a word, change the Spanish in ES_TEXT (public/js/es-text.js). Text with names, times or
// numbers in it is written with {0}, {1}… where they go: "{0} rides today": "{0} viajes hoy".
// The words match the driver app (mobile/lib/es.dart).
(() => {
  const KEY = 'shuttle.staffLang';
  let lang = 'en';
  try { lang = localStorage.getItem(KEY) === 'es' ? 'es' : 'en'; } catch { /* storage blocked: English */ }
  const Lang = {
    get es() { return lang === 'es'; },
    // Remember the choice on this device; returns true if it changed (the page then reloads).
    remember(l) {
      const next = l === 'es' ? 'es' : 'en';
      try { localStorage.setItem(KEY, next); } catch { /* fine */ }
      const changed = next !== lang; lang = next; return changed;
    },
    // Picked with the English / Español buttons before signing in: that choice goes onto the
    // account at sign-in, instead of the account's older choice winning.
    get picked() { try { return localStorage.getItem(KEY + '.picked') === '1'; } catch { return false; } },
    donePicking() { try { localStorage.removeItem(KEY + '.picked'); } catch { /* fine */ } },
    t: (s) => s,
  };
  window.StaffLang = Lang;
  // Pages people see before signing in (sign-in, reset, setup) have an English / Español switch:
  // <div data-staff-lang></div>. Once signed in, the choice is under their name in the menu.
  const picker = () => document.querySelectorAll('[data-staff-lang]').forEach((el) => {
    el.className = 'lang-pick'; el.setAttribute('role', 'group'); el.setAttribute('aria-label', 'Idioma · Language'); el.setAttribute('translate', 'no');
    el.innerHTML = `<button type="button" data-l="en" lang="en" aria-pressed="${lang === 'en'}">English</button><button type="button" data-l="es" lang="es" aria-pressed="${lang === 'es'}">Español</button>`;
    el.onclick = (e) => {
      const b = e.target.closest('[data-l]'); if (!b) return;
      try { localStorage.setItem(KEY + '.picked', '1'); } catch { /* fine */ }
      if (Lang.remember(b.dataset.l)) location.reload();
    };
  });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', picker); else picker();
  if (lang !== 'es') return;

  // The word list is big, so only Spanish pages load it. Written in while the page is still being
  // read, it arrives before the page's own scripts run.
  if (!window.ES_TEXT) {
    if (document.readyState === 'loading') document.write('<script src="/js/es-text.js"><\/script>');
    else { const sc = document.createElement('script'); sc.src = '/js/es-text.js'; sc.onload = () => { all(); }; document.head.appendChild(sc); }
  }
  document.documentElement.lang = 'es'; // dates, times and "concesionario" in common.js follow this

  // Entries with {0}, {1}… become patterns. Grouped by the first word so each lookup tries only a few.
  // Built on the first lookup, once the word list has arrived.
  const exact = new Map(); const patterns = new Map(); const loose = []; let built = false;
  const reEsc = (s) => s.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&');
  function build() {
    if (built || !window.ES_TEXT) return; built = true;
    for (const [en, es] of Object.entries(window.ES_TEXT)) {
      if (!/\{\d+\}/.test(en)) { exact.set(en, es); continue; }
      const order = []; const re = new RegExp(`^${reEsc(en).replace(/\\\{(\d+)\\\}/g, (m, d) => { order.push(Number(d)); return '((?:(?! · )[\\s\\S])+?)'; })}$`); // a {0} never spans a " · " (that's two pieces)
      const p = { re, order, es, fixed: en.replace(/\{\d+\}/g, '').length };
      const first = en.split(' ')[0]; const head = /\{\d+\}/.test(first) ? '' : first; // "#{0} in line" has no fixed first word
      if (head) { if (!patterns.has(head)) patterns.set(head, []); patterns.get(head).push(p); } else loose.push(p);
    }
    // The most specific first: "{0} to send back" before "{0} back".
    const bySize = (a, b) => b.fixed - a.fixed;
    patterns.forEach((list) => list.sort(bySize)); loose.sort(bySize);
  }
  const cache = new Map();
  function t(raw) {
    if (raw == null) return raw;
    const s = String(raw);
    const key = s.replace(/\s+/g, ' ').trim();
    if (!key || !/[A-Za-z]/.test(key)) return s;
    build(); if (!built) return s;
    let out = cache.get(key);
    if (out === undefined) {
      out = exact.get(key);
      if (out === undefined) {
        const tryAll = (list) => {
          for (const p of list || []) {
            const m = key.match(p.re); if (!m) continue;
            return p.es.replace(/\{(\d+)\}/g, (x, d) => { const v = m[p.order.indexOf(Number(d)) + 1]; return v == null ? x : t(v.trim()); });
          }
          return undefined;
        };
        // A piece that starts or ends with the dot ("· 3 rides", "#1 in line ·"): the words without it.
        const pre = key.startsWith('· ') ? '· ' : ''; const post = key.endsWith(' ·') ? ' ·' : '';
        const core = key.slice(pre.length, key.length - post.length);
        if ((pre || post) && core) { const c = t(core); if (c !== core) out = pre + c + post; }
        if (out === undefined) out = tryAll(patterns.get(key.split(' ')[0])) ?? tryAll(loose);
        // Labels made of pieces ("⬆ Pat · late · no driver"): each piece on its own.
        if (out === undefined && core && (pre || post || core.includes(' · '))) {
          const parts = core.split(' · '); const done = parts.map((x) => t(x));
          if (done.some((y, i) => y !== parts[i])) out = pre + done.join(' · ') + post;
        }
      }
      if (out === undefined) out = null;
      if (cache.size > 5000) cache.clear();
      cache.set(key, out);
    }
    if (out == null) return s;
    // Keep the spaces around the text (they separate it from its neighbours).
    const lead = s.match(/^\s*/)[0]; const trail = s.match(/\s*$/)[0];
    return lead + out + trail;
  }
  Lang.t = t;

  const SKIP = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'CODE', 'PRE']);
  const ATTRS = ['placeholder', 'title', 'aria-label', 'alt'];
  const skip = (el) => !el || SKIP.has(el.nodeName) || (el.closest && el.closest('[translate="no"],[contenteditable="true"]'));
  function textNode(n) {
    if (skip(n.parentElement)) return;
    const v = n.nodeValue; const nv = t(v);
    if (nv !== v) n.nodeValue = nv;
  }
  function attrs(el) {
    if (el.nodeName === 'SCRIPT' || el.nodeName === 'STYLE' || el.closest('[translate="no"]')) return; // (a text box's placeholder is translated)
    for (const a of ATTRS) { const v = el.getAttribute(a); if (v) { const nv = t(v); if (nv !== v) el.setAttribute(a, nv); } }
    if (el.nodeName === 'INPUT' && (el.type === 'submit' || el.type === 'button') && el.value) { const nv = t(el.value); if (nv !== el.value) el.value = nv; }
  }
  function walk(root) {
    if (root.nodeType === 3) return textNode(root);
    if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) return;
    if (root.nodeType === 1) attrs(root);
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    let n; while ((n = w.nextNode())) { if (n.nodeType === 3) textNode(n); else attrs(n); }
  }
  const all = () => { walk(document.documentElement); const tt = t(document.title); if (tt !== document.title) document.title = tt; };
  const obs = new MutationObserver((list) => {
    for (const m of list) {
      if (m.type === 'childList') m.addedNodes.forEach(walk);
      else if (m.type === 'characterData') textNode(m.target);
      else if (m.type === 'attributes') attrs(m.target);
    }
    const tt = t(document.title); if (tt !== document.title) document.title = tt;
  });
  const start = () => { all(); obs.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS }); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();

  // Pop-ups the pages open with alert / confirm / prompt.
  const wrap = (name) => { const f = window[name].bind(window); window[name] = (msg, ...rest) => f(t(msg), ...rest); };
  ['alert', 'confirm', 'prompt'].forEach(wrap);
})();
