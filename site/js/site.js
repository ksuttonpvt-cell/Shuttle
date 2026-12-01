// Turas Lúbtha website: light/dark switch, sections sliding in, the year.
(function () {
  var root = document.documentElement;
  var KEY = 'tl-theme';
  var saved = function () { try { return localStorage.getItem(KEY); } catch (e) { return null; } };
  // The sun/moon button: switch, and remember the choice on this device.
  document.querySelectorAll('[data-theme-toggle]').forEach(function (btn) {
    var label = function () { btn.setAttribute('aria-label', root.dataset.theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'); };
    label();
    btn.addEventListener('click', function () {
      root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem(KEY, root.dataset.theme); } catch (e) { /* private window */ }
      label();
    });
  });
  // No choice saved: follow the device when it switches between light and dark.
  if (window.matchMedia) {
    var mq = window.matchMedia('(prefers-color-scheme: dark)');
    var follow = function () { if (!saved()) root.dataset.theme = mq.matches ? 'dark' : 'light'; };
    if (mq.addEventListener) mq.addEventListener('change', follow); else if (mq.addListener) mq.addListener(follow);
  }
  // Sections slide in as they scroll into view.
  var items = document.querySelectorAll('.reveal');
  if ('IntersectionObserver' in window) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
    items.forEach(function (el) { io.observe(el); });
  } else items.forEach(function (el) { el.classList.add('in'); });
  var y = document.getElementById('year'); if (y) y.textContent = new Date().getFullYear();
  // Prices come from the shuttle PC (Server page → Plans & prices). Without it, the page keeps the prices above.
  var cards = document.getElementById('planCards');
  if (cards && window.fetch) {
    fetch('/api/frontdoor/pricing', { headers: { Accept: 'application/json' } }).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
      if (!d || !d.plans) return;
      var money = function (n) { n = Number(n) || 0; return '$' + (n % 1 ? n.toFixed(2) : n); };
      d.plans.forEach(function (p) {
        var card = cards.querySelector('[data-plan="' + p.key + '"]'); if (!card) return;
        var price = card.querySelector('[data-price]');
        price.innerHTML = !d.show ? 'Ask us' : (Number(p.price) ? money(p.price) + '<small>/mo</small>' : '$0');
        var ch = p.changed || {};
        if (ch.name) card.querySelector('h3').textContent = p.name;
        if (ch.blurb) { var f = card.querySelector('.for'); if (f) f.textContent = p.blurb; }
        // The owner changed what this plan includes: list it from what's really in it.
        if (ch.features) {
          var ul = card.querySelector('ul'); var labels = {}; (d.features || []).forEach(function (x) { labels[x.key] = x.label; });
          var items = ['<li data-limits></li>', '<li data-kiosks hidden></li>', '<li>Dispatch board and driver page</li>', '<li>Customer tracking links</li>'];
          p.features.forEach(function (k) { if (labels[k]) items.push('<li></li>'); });
          ul.innerHTML = items.join('');
          var lis = ul.querySelectorAll('li'); var i = 4;
          p.features.forEach(function (k) { if (labels[k]) lis[i++].textContent = labels[k]; });
          if (p.key === 'group') { var e = document.createElement('li'); e.setAttribute('data-extra', ''); ul.appendChild(e); }
        }
        var kk = card.querySelector('[data-kiosks]');
        if (kk) { kk.hidden = !p.kiosks; kk.textContent = p.kiosks + ' lobby kiosk' + (p.kiosks === 1 ? '' : 's') + ' included'; }
        var l = card.querySelector('[data-limits]'); var v = p.limits.max_vans; var dr = p.limits.max_drivers;
        if (l) l.textContent = (v ? v + ' van' + (v === 1 ? '' : 's') : 'Unlimited vans') + ' · ' + (dr ? dr + ' driver' + (dr === 1 ? '' : 's') : 'unlimited drivers');
      });
      var days = Number(d.trial_days) || 0; var tiers = d.trial_tiers || [];
      cards.querySelectorAll('[data-plan]').forEach(function (card) {
        var t = card.querySelector('[data-trial]'); var on = days > 0 && tiers.indexOf(card.getAttribute('data-plan')) >= 0;
        if (t) { t.hidden = !on; t.textContent = days + '-day free trial'; }
        if (!on) { var b = card.querySelector('.btn'); if (b && /free trial/i.test(b.textContent)) b.textContent = 'Book a demo'; }
      });
      if (!days) document.getElementById('planFine').textContent = 'Every plan: turn off what you don\u2019t need, and keep your data when you change plans. Texts and calls are billed by your phone provider.';
      // Add-ons: each lobby kiosk, each extra van.
      var each = function (sel, n) { document.querySelectorAll(sel).forEach(function (el) { el.innerHTML = d.show ? money(n) + '<small>/mo each</small>' : 'Ask us'; }); };
      if (d.kiosk_price != null) {
        each('[data-kiosk-price-big]', d.kiosk_price);
        document.querySelectorAll('[data-kiosk-price]').forEach(function (el) { el.textContent = d.show ? money(d.kiosk_price) + '/mo' : 'A monthly add-on'; });
      }
      each('[data-van-price-big]', d.extra_van);
      if (d.parts_price != null) document.querySelectorAll('[data-parts-price-big]').forEach(function (el) { el.innerHTML = d.show ? money(d.parts_price) + '<small>/mo</small>' : 'Ask us'; });
      if (d.bundle_off != null) document.querySelectorAll('[data-bundle-off]').forEach(function (el) { el.textContent = d.bundle_off + '%'; });
      var x = cards.querySelector('[data-extra]'); if (x) x.textContent = d.show ? 'Extra vans ' + money(d.extra_van) + '/mo each' : 'Room for more vans';
      if (!d.show) document.getElementById('planFine').textContent = 'Book a demo and we\u2019ll share prices for your shuttle. Every plan: turn off what you don\u2019t need.';
    }).catch(function () { /* the website on its own (no shuttle PC): keep the prices above */ });
  }
})();
