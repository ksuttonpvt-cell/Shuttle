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
  // Pricing: build your plan (vans, drivers, features), priced by the shuttle PC (Server page →
  // Build-your-plan prices). The same numbers as src/pricing.js; without the PC, these defaults show.
  var bp = document.getElementById('bp');
  if (bp) {
    var D = { alc: { van: 15, free_vans: 1, driver: 5, free_drivers: 2, kiosk: 19, parts: 49, multi_at: 4, multi_off: 10, year_months: 10, max_vans: 50, max_drivers: 200, max_kiosks: 20,
      features: { advisor: 10, request: 10, livemap: 10, texting: 15, offers: 10, bdc: 20, spectate: 5, schedule: 0, backup: 0, care: 0, ratings: 0 } },
      paid: [['advisor', 'Front desk page', 'Service advisors or the front desk book rides and follow their customers', [], 'Booking'], ['request', 'Customers book their own rides', 'The ride request page, its link and printable QR codes', [], 'Booking'],
        ['livemap', 'Live maps on the desks', 'Every van moving on the desks, with map mode', [], 'Dispatch'], ['texting', 'Texts & calls from your number', 'Texts, calls and replies through your business number, never a driver’s cell', [], 'Booking'],
        ['offers', 'Ride offers', 'New rides go to the closest free driver first', [], 'Dispatch'], ['bdc', 'Customer calls desk (BDC)', 'A page for a phone team: find a customer, tell them where the van is', [], 'Booking'], ['spectate', 'Watch-only map links', 'A live map for a TV in the service lane', [], 'Dispatch'],
        ['schedule', 'Driver schedule', 'Plan the week’s shifts; drivers see theirs in the app', ['Time off requests', 'Shift swaps', 'Staffing suggestions', 'Timesheets'], 'Team'],
        ['backup', 'Backup drivers', 'Porters who can drive, and Call in a backup when you’re short', [], 'Team'],
        ['care', 'Van care', 'Miles per van and service reminders', ['Pre-shift checklist', 'Fuel and charging log'], 'Fleet'],
        ['ratings', 'Customer ratings', 'Customers rate their ride; you hear about the low ones', ['Daily email'], 'Customers']],
      always: ['Reports', 'Busy meter and wait times', 'Your own logo, icon and banner', 'Help & suggestions button', 'Problem reports'],
      quick: [{ key: 'small', name: 'A small shop', vans: 2, drivers: 4, kiosks: 0, parts: false, features: ['advisor', 'request', 'schedule', 'care'] }, { key: 'dealer', name: 'A busy dealership', vans: 4, drivers: 10, kiosks: 1, parts: false, features: ['advisor', 'request', 'livemap', 'texting', 'offers', 'bdc', 'schedule', 'backup', 'care', 'ratings'] },
        { key: 'group', name: 'A big group', vans: 12, drivers: 30, kiosks: 3, parts: true, features: ['advisor', 'request', 'livemap', 'texting', 'offers', 'bdc', 'spectate', 'schedule', 'backup', 'care', 'ratings'] }, { key: 'free', name: 'Just the basics', vans: 1, drivers: 2, kiosks: 0, parts: false, features: [] }],
      show: true, payments: false, trial: 14 };
    var P = D.alc; var PAID = D.paid; var QUICK = D.quick; var ALWAYS = D.always; var show = true; var payments = false; var trial = 14;
    var S = { vans: 4, drivers: 10, kiosks: 1, parts: false, on: {}, bill: 'month' };
    var $ = function (id) { return document.getElementById(id); };
    var money = function (n) { n = Math.round(n * 100) / 100; return '$' + (n % 1 ? n.toFixed(2) : n.toLocaleString()); };
    var esc = function (x) { return String(x).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
    var pick = function (q) { S.vans = q.vans; S.drivers = q.drivers; S.kiosks = q.kiosks; S.parts = !!q.parts; S.on = {}; q.features.forEach(function (k) { S.on[k] = true; }); };
    function build() {
      $('bpQuick').innerHTML = QUICK.map(function (q, i) { return '<button type="button" data-quick="' + i + '" aria-pressed="' + (q.key === 'dealer') + '">' + esc(q.name) + '</button>'; }).join('');
      // Grouped (Booking & dispatch, Team, Fleet…); each shows what it comes with at no extra charge.
      var groups = []; PAID.forEach(function (f) { var g = f[4] || 'Features'; var x = groups.find(function (y) { return y.name === g; }); if (!x) groups.push(x = { name: g, list: [] }); x.list.push(f); });
      $('bpFeats').innerHTML = groups.map(function (g) {
        return '<div class="bp-group">' + esc(g.name) + '</div>' + g.list.map(function (f) {
          return '<label class="bp-feat"><input type="checkbox" data-f="' + f[0] + '"><div><b>' + esc(f[1]) + '</b><span>' + esc(f[2]) + '</span>'
            + (f[3] && f[3].length ? '<span class="bp-comes">Comes with: ' + f[3].map(esc).join(' · ') + '</span>' : '') + '</div><span class="bp-price" data-fp="' + f[0] + '"></span></label>';
        }).join('');
      }).join('') + (ALWAYS && ALWAYS.length ? '<p class="bp-always"><b>Every plan, even free:</b> ' + ALWAYS.map(esc).join(' · ') + '</p>' : '')
        + '<p class="bp-always">Anything you pick can be switched off part by part in Settings → Features, any time.</p>';
      $('bpVansR').max = Math.min(P.max_vans, 50); $('bpDriversR').max = Math.min(P.max_drivers, 80);
      document.querySelectorAll('[data-trial-days]').forEach(function (el) { el.textContent = trial; });
    }
    function quote() {
      var lines = []; var pv = Math.max(0, S.vans - P.free_vans); var pd = Math.max(0, S.drivers - P.free_drivers);
      var s = function (n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); };
      lines.push([s(S.vans, 'van') + (pv ? ' (' + pv + ' × $' + P.van + ')' : ' (free)'), pv * P.van]);
      lines.push([s(S.drivers, 'driver') + (pd ? ' (' + pd + ' × $' + P.driver + ')' : ' (free)'), pd * P.driver]);
      var n = 0; var sum = 0;
      PAID.forEach(function (f) { if (S.on[f[0]]) { var pr = P.features[f[0]] || 0; if (pr > 0) n++; sum += pr; lines.push([f[1], pr, true]); } });
      var multi = P.multi_at > 0 && n >= P.multi_at;
      if (multi && P.multi_off) lines.push([n + ' features: ' + P.multi_off + '% off', -Math.round(sum * P.multi_off) / 100]);
      if (S.kiosks) lines.push([s(S.kiosks, 'lobby kiosk'), S.kiosks * P.kiosk]);
      if (S.parts) lines.push(['Parts runs' + (multi ? ' + Ask a shuttle driver' : ''), P.parts]);
      var month = Math.round(lines.reduce(function (t, l) { return t + l[1]; }, 0) * 100) / 100;
      return { lines: lines, month: month, year: Math.round(month * P.year_months * 100) / 100, multi: multi };
    }
    function draw() {
      $('bpVans').textContent = S.vans; $('bpVansR').value = S.vans; $('bpDrivers').textContent = S.drivers; $('bpDriversR').value = S.drivers; $('bpKiosks').textContent = S.kiosks; $('bpParts').checked = S.parts;
      document.querySelectorAll('[data-f]').forEach(function (c) { c.checked = !!S.on[c.dataset.f]; });
      document.querySelectorAll('[data-fp]').forEach(function (el) { var pr = P.features[el.dataset.fp] || 0; el.textContent = !show ? '' : pr ? '$' + pr : 'No extra charge'; el.classList.toggle('bp-nocharge', !pr); });
      $('bpVanNote').textContent = show ? (P.free_vans ? P.free_vans + ' free, then ' : '') + '$' + P.van + ' a month each' : '';
      $('bpDrvNote').textContent = show ? (P.free_drivers ? P.free_drivers + ' free, then ' : '') + '$' + P.driver + ' a month each' : '';
      $('bpKioskNote').textContent = 'A tablet where customers book their own ride' + (show ? ' · $' + P.kiosk + ' a month each' : '');
      $('bpPartsPrice').textContent = show ? '$' + P.parts : '';
      $('bpFleetNote').textContent = P.free_vans || P.free_drivers ? 'Your first ' + (P.free_vans === 1 ? 'van' : P.free_vans + ' vans') + ' and ' + P.free_drivers + ' drivers are free.' : 'Priced per van and per driver.';
      $('bpFeatNote').textContent = 'Only pay for the ones you switch on.' + (P.multi_at && P.multi_off ? ' Pick ' + P.multi_at + ' or more and save ' + P.multi_off + '% on them.' : '');
      var q = quote(); var yr = S.bill === 'year';
      if (!show) {
        $('bpTotal').innerHTML = 'Ask us'; $('bpYear').textContent = 'Book a demo and we’ll share prices for your shuttle.'; $('bpLines').innerHTML = '';
        $('bpCta').textContent = 'Book a demo'; return;
      }
      $('bpTotal').innerHTML = money(yr ? q.year : q.month) + '<small>/' + (yr ? 'yr' : 'mo') + '</small>';
      $('bpYear').textContent = q.month === 0 ? 'Free for as long as you like.' : yr ? 'That’s ' + money(q.year / 12) + ' a month: ' + (12 - P.year_months) + ' months free' : 'Or ' + money(q.year) + ' a year (' + (12 - P.year_months) + ' months free)';
      $('bpLines').innerHTML = q.lines.map(function (l) { return '<li class="' + (l[1] < 0 ? 'save' : '') + '"><span>' + esc(l[0]) + '</span><span>' + (l[1] < 0 ? '−' + money(-l[1]) : l[1] ? money(l[1]) : l[2] ? 'Included' : 'Free') + '</span></li>'; }).join('');
      $('bpCta').textContent = q.month === 0 ? 'Start for free' : 'Start your ' + trial + '-day free trial';
      $('bpGo').textContent = q.month === 0 ? 'Create my shuttle' : payments ? 'Continue to secure payment' : 'Continue';
    }
    var clamp = function (k, v) { var m = { vans: [1, P.max_vans], drivers: [1, P.max_drivers], kiosks: [0, P.max_kiosks] }[k]; return Math.max(m[0], Math.min(m[1], v)); };
    var unpress = function () { document.querySelectorAll('[data-quick]').forEach(function (b) { b.setAttribute('aria-pressed', 'false'); }); };
    document.getElementById('pricing').addEventListener('click', function (e) {
      var b = e.target.closest('[data-inc],[data-dec],[data-quick],[data-bill]'); if (!b) return;
      if (b.dataset.inc) { S[b.dataset.inc] = clamp(b.dataset.inc, S[b.dataset.inc] + 1); unpress(); }
      if (b.dataset.dec) { S[b.dataset.dec] = clamp(b.dataset.dec, S[b.dataset.dec] - 1); unpress(); }
      if (b.dataset.quick) { pick(QUICK[Number(b.dataset.quick)]); document.querySelectorAll('[data-quick]').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); }); }
      if (b.dataset.bill) { S.bill = b.dataset.bill; document.querySelectorAll('[data-bill]').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); }); }
      draw();
    });
    $('bpVansR').addEventListener('input', function (e) { S.vans = Number(e.target.value); unpress(); draw(); });
    $('bpDriversR').addEventListener('input', function (e) { S.drivers = Number(e.target.value); unpress(); draw(); });
    bp.addEventListener('change', function (e) {
      if (e.target.dataset.f) { if (e.target.checked) S.on[e.target.dataset.f] = true; else delete S.on[e.target.dataset.f]; unpress(); draw(); }
      if (e.target.id === 'bpParts') { S.parts = e.target.checked; unpress(); draw(); }
    });
    // Sign up: a free plan is made straight away; a paid one goes to Stripe's secure checkout.
    $('bpCta').addEventListener('click', function () {
      if (!show) { location.href = 'demo.html'; return; }
      $('bpForm').hidden = false; $('bpCta').hidden = true; $('bpName').focus();
    });
    $('bpForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var f = e.target; var go = $('bpGo'); go.disabled = true; $('bpErr').textContent = '';
      var choice = { vans: S.vans, drivers: S.drivers, kiosks: S.kiosks, parts: S.parts, features: Object.keys(S.on) };
      fetch('/api/frontdoor/checkout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: f.name.value, email: f.email.value, website: f.website.value, choice: choice, interval: S.bill }) })
        .then(function (r) { return r.json().then(function (j) { return { status: r.status, j: j }; }); })
        .then(function (r) {
          if (r.j.url) { location.href = r.j.url; return; }
          if (r.j.welcome) { location.href = r.j.welcome; return; }
          go.disabled = false;
          $('bpErr').innerHTML = esc(r.j.error || 'That didn’t work. Please try again.') + (r.j.no_payments ? ' <a href="demo.html">Book a demo</a>' : '');
        })
        .catch(function () { go.disabled = false; $('bpErr').innerHTML = 'Signing up works on turaslubtha.com. <a href="demo.html">Book a demo</a> instead.'; });
    });
    pick(QUICK[1]); build(); draw();
    if (window.fetch) {
      fetch('/api/frontdoor/pricing', { headers: { Accept: 'application/json' } }).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
        if (!d || !d.alc) return;
        P = d.alc; show = d.show !== false; payments = !!d.payments_on; trial = d.trial_days || 0;
        if (d.paid) PAID = d.paid.map(function (f) { return [f.key, f.name, f.about, f.includes || [], f.category || '']; });
        if (d.always) ALWAYS = d.always;
        if (d.quick) QUICK = d.quick;
        if (!trial) $('bpFine').textContent = 'Cancel or change any time in Settings → Billing. Payments are handled by Stripe. Texts and calls are billed by your phone provider.';
        build(); pick(QUICK.find(function (q) { return q.key === 'dealer'; }) || QUICK[0]); draw();
        if (d.kiosk_price != null) document.querySelectorAll('[data-kiosk-price]').forEach(function (el) { el.textContent = show ? money(P.kiosk) + '/mo' : 'A monthly add-on'; });
      }).catch(function () { /* the website on its own (no shuttle PC): keep the prices above */ });
    }
  }
})();

// Live windows (the live demo inside a page): each tells us how tall it is, so it fits without a scroll bar.
window.addEventListener('message', function (e) {
  var h = e.data && Number(e.data.turasLive); if (!h) return;
  document.querySelectorAll('iframe[data-live]').forEach(function (f) { if (f.contentWindow === e.source) f.style.height = Math.min(Math.max(h, 320), 1600) + 'px'; });
});

// Early access: a slim note at the top of the website (not the sign-in pages). Closing it hides it on this device.
(function () {
  var KEY = 'tl-early-closed';
  if (/\/(signin|welcome)(\.html)?$/.test(location.pathname) || document.querySelector('form[data-signin], .signin-page')) return;
  try { if (localStorage.getItem(KEY)) return; } catch (e) { /* private window: show it */ }
  var top = document.querySelector('header.top'); if (!top) return;
  var bar = document.createElement('div');
  bar.className = 'early'; bar.setAttribute('role', 'note');
  bar.innerHTML = '<div class="wrap"><span><b>Early access.</b> <span class="early-long">Turas Lúbtha is ready to use today and still being built: new features arrive often, and your feedback shapes what comes next.</span><span class="early-short">Ready to use today, still being built.</span></span>'
    + '<button type="button" aria-label="Close this note">×</button></div>';
  top.parentNode.insertBefore(bar, top);
  bar.querySelector('button').addEventListener('click', function () { bar.remove(); try { localStorage.setItem(KEY, '1'); } catch (e) { /* fine */ } });
})();
