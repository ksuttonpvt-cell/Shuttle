// Turas Lúbtha website: light/dark switch, sections sliding in, the year, and anonymous visit counts (no cookies, no names).
// The Spanish pages (site/es/, built by scripts/site-es.js) share this file: t() gives the Spanish
// for anything this script writes itself.
var TL_ES = document.documentElement.lang === 'es';
var TL_T = {
  'Switch to light mode': 'Cambiar a modo claro', 'Switch to dark mode': 'Cambiar a modo oscuro',
  // Pricing: features, what they come with, groups and quick starts (names as the shuttle PC sends them).
  'Front desk page': 'Página de recepción', 'Service advisors or the front desk book rides and follow their customers': 'Los asesores de servicio o la recepción reservan viajes y siguen a sus clientes',
  'Customers book their own rides': 'Los clientes reservan sus propios viajes', 'The ride request page, its link and printable QR codes': 'La página para pedir viajes, su enlace y códigos QR para imprimir',
  'Live maps on the desks': 'Mapas en vivo en los escritorios', 'Every van moving on the desks, with map mode': 'Cada van moviéndose en los escritorios, con modo mapa',
  'Texts & calls from your number': 'Mensajes y llamadas desde tu número', 'Texts, calls and replies through your business number, never a driver’s cell': 'Mensajes, llamadas y respuestas por el número de tu negocio, nunca el celular de un conductor',
  'Ride offers': 'Ofertas de viajes', 'New rides go to the closest free driver first': 'Los viajes nuevos van primero al conductor libre más cercano',
  'Customer calls desk (BDC)': 'Puesto de llamadas de clientes (BDC)', 'A page for a phone team: find a customer, tell them where the van is': 'Una página para el equipo telefónico: encuentra a un cliente y dile dónde está la van',
  'Watch-only map links': 'Enlaces de mapa solo para ver', 'A live map for a TV in the service lane': 'Un mapa en vivo para una TV en el área de servicio',
  'Driver schedule': 'Horario de conductores', 'Plan the week’s shifts; drivers see theirs in the app': 'Planea los turnos de la semana; los conductores ven los suyos en la app',
  'Backup drivers': 'Conductores de respaldo', 'Porters who can drive, and Call in a backup when you’re short': 'Porteros que pueden manejar, y llamar a un respaldo cuando te falta gente',
  'Van care': 'Cuidado de las vans', 'Miles per van and service reminders': 'Millas por van y recordatorios de servicio',
  'Customer ratings': 'Calificaciones de clientes', 'Customers rate their ride; you hear about the low ones': 'Los clientes califican su viaje; te enteras de las bajas',
  'Time off requests': 'Solicitudes de días libres', 'Shift swaps': 'Cambios de turno', 'Staffing suggestions': 'Sugerencias de personal', 'Timesheets': 'Hojas de horas',
  'Pre-shift checklist': 'Lista antes del turno', 'Fuel and charging log': 'Registro de combustible y carga', 'Daily email': 'Correo diario', 'Monthly one-pager': 'Resumen mensual de una página',
  'Customers move their own ride': 'Los clientes cambian su propio viaje', 'QR codes & links page': 'Página de códigos QR y enlaces',
  'Reports': 'Reportes', 'Cost per ride': 'Costo por viaje', 'Busy meter and wait times': 'Medidor de demanda y tiempos de espera', 'Your own logo, icon and banner': 'Tu propio logo, ícono y banner',
  'Help & suggestions button': 'Botón de ayuda y sugerencias', 'Problem reports': 'Reportes de problemas', 'Breaks and lunch': 'Descansos y almuerzo',
  'Booking': 'Reservas', 'Dispatch': 'Despacho', 'Team': 'Equipo', 'Fleet': 'Flota', 'Customers': 'Clientes', 'Extras': 'Extras', 'Features': 'Funciones',
  'A small shop': 'Un taller pequeño', 'A busy dealership': 'Un concesionario ocupado', 'A big group': 'Un grupo grande', 'Just the basics': 'Solo lo básico',
  'Parts runs': 'Rutas de piezas', ' + Ask a shuttle driver': ' + Pedir a un conductor del shuttle',
  'Ask us': 'Pregúntanos', 'Book a demo and we’ll share prices for your shuttle.': 'Pide una demo y te compartimos los precios para tu shuttle.', 'Book a demo': 'Pide una demo',
  'Free for as long as you like.': 'Gratis todo el tiempo que quieras.', 'Included': 'Incluido', 'Free': 'Gratis', 'Start for free': 'Empieza gratis',
  'Create my shuttle': 'Crear mi shuttle', 'Continue to secure payment': 'Continuar al pago seguro', 'Continue': 'Continuar', 'No extra charge': 'Sin costo extra',
  'Only pay for the ones you switch on.': 'Paga solo por las que enciendas.', 'Priced per van and per driver.': 'Precio por van y por conductor.',
  'A tablet where customers book their own ride': 'Una tableta donde los clientes reservan su propio viaje', 'A monthly add-on': 'Un complemento mensual',
  'Comes with: ': 'Incluye: ', 'Every plan, even free:': 'Todos los planes, incluso el gratis:',
  'Anything you pick can be switched off part by part in Settings → Features, any time.': 'Todo lo que elijas se puede apagar parte por parte en Settings → Features, cuando quieras.',
  'That didn’t work. Please try again.': 'No funcionó. Inténtalo de nuevo.',
  'Cancel or change any time in Settings → Billing. Payments are handled by Stripe. Texts and calls are billed by your phone provider.': 'Cancela o cambia cuando quieras en Settings → Billing. Los pagos los maneja Stripe. Los mensajes y llamadas los factura tu proveedor telefónico.',
  'Close this note': 'Cerrar esta nota',
};
var tl = function (s) { return TL_ES && TL_T[s] != null ? TL_T[s] : s; };
// Invite a business: ?invite=CODE on any page is kept for 60 days and sent with the sign-up.
var INVITE = (function () {
  var m = /[?&]invite=([A-Za-z0-9]{4,12})(?:&|$)/.exec(location.search); var now = Date.now();
  try {
    if (m) { localStorage.setItem('tl-invite', JSON.stringify({ code: m[1].toUpperCase(), at: now })); return m[1].toUpperCase(); }
    var v = JSON.parse(localStorage.getItem('tl-invite') || 'null');
    if (v && typeof v.code === 'string' && now - v.at < 60 * 86400000) return v.code;
  } catch (e) {}
  return m ? m[1].toUpperCase() : '';
})();
(function () {
  var root = document.documentElement;
  var KEY = 'tl-theme';
  var saved = function () { try { return localStorage.getItem(KEY); } catch (e) { return null; } };
  // The sun/moon button: switch, and remember the choice on this device.
  document.querySelectorAll('[data-theme-toggle]').forEach(function (btn) {
    var label = function () { btn.setAttribute('aria-label', tl(root.dataset.theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode')); };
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
    var money = function (n) { n = Math.round(n * 100) / 100; return '$' + (n % 1 ? n.toFixed(2) : n.toLocaleString(TL_ES ? 'es-US' : 'en-US')); };
    var MO = TL_ES ? '/mes' : '/mo'; var YR = TL_ES ? '/año' : '/yr'; var EACH = TL_ES ? ' al mes c/u' : ' a month each';
    var esc = function (x) { return String(x).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
    var pick = function (q) { S.vans = q.vans; S.drivers = q.drivers; S.kiosks = q.kiosks; S.parts = !!q.parts; S.on = {}; q.features.forEach(function (k) { S.on[k] = true; }); };
    function build() {
      $('bpQuick').innerHTML = QUICK.map(function (q, i) { return '<button type="button" data-quick="' + i + '" aria-pressed="' + (q.key === 'dealer') + '">' + esc(tl(q.name)) + '</button>'; }).join('');
      // Grouped (Booking & dispatch, Team, Fleet…); each shows what it comes with at no extra charge.
      var groups = []; PAID.forEach(function (f) { var g = f[4] || 'Features'; var x = groups.find(function (y) { return y.name === g; }); if (!x) groups.push(x = { name: g, list: [] }); x.list.push(f); });
      $('bpFeats').innerHTML = groups.map(function (g) {
        return '<div class="bp-group">' + esc(tl(g.name)) + '</div>' + g.list.map(function (f) {
          return '<label class="bp-feat"><input type="checkbox" data-f="' + f[0] + '"><div><b>' + esc(tl(f[1])) + '</b><span>' + esc(tl(f[2])) + '</span>'
            + (f[3] && f[3].length ? '<span class="bp-comes">' + tl('Comes with: ') + f[3].map(function (x) { return esc(tl(x)); }).join(' · ') + '</span>' : '') + '</div><span class="bp-price" data-fp="' + f[0] + '"></span></label>';
        }).join('');
      }).join('') + (ALWAYS && ALWAYS.length ? '<p class="bp-always"><b>' + tl('Every plan, even free:') + '</b> ' + ALWAYS.map(function (x) { return esc(tl(x)); }).join(' · ') + '</p>' : '')
        + '<p class="bp-always">' + tl('Anything you pick can be switched off part by part in Settings → Features, any time.') + '</p>';
      $('bpVansR').max = Math.min(P.max_vans, 50); $('bpDriversR').max = Math.min(P.max_drivers, 80);
      document.querySelectorAll('[data-trial-days]').forEach(function (el) { el.textContent = trial; });
    }
    function quote() {
      var lines = []; var pv = Math.max(0, S.vans - P.free_vans); var pd = Math.max(0, S.drivers - P.free_drivers);
      var ES_W = { van: ['van', 'vans'], driver: ['conductor', 'conductores'], 'lobby kiosk': ['quiosco de vestíbulo', 'quioscos de vestíbulo'] };
      var s = function (n, w) { return n + ' ' + (TL_ES ? ES_W[w][n === 1 ? 0 : 1] : w + (n === 1 ? '' : 's')); };
      var free = TL_ES ? ' (gratis)' : ' (free)';
      lines.push([s(S.vans, 'van') + (pv ? ' (' + pv + ' × $' + P.van + ')' : free), pv * P.van]);
      lines.push([s(S.drivers, 'driver') + (pd ? ' (' + pd + ' × $' + P.driver + ')' : free), pd * P.driver]);
      var n = 0; var sum = 0;
      PAID.forEach(function (f) { if (S.on[f[0]]) { var pr = P.features[f[0]] || 0; if (pr > 0) n++; sum += pr; lines.push([tl(f[1]), pr, true]); } });
      var multi = P.multi_at > 0 && n >= P.multi_at;
      if (multi && P.multi_off) lines.push([n + (TL_ES ? ' funciones: ' : ' features: ') + P.multi_off + (TL_ES ? '% de descuento' : '% off'), -Math.round(sum * P.multi_off) / 100]);
      if (S.kiosks) lines.push([s(S.kiosks, 'lobby kiosk'), S.kiosks * P.kiosk]);
      if (S.parts) lines.push([tl('Parts runs') + (multi ? tl(' + Ask a shuttle driver') : ''), P.parts]);
      var month = Math.round(lines.reduce(function (t, l) { return t + l[1]; }, 0) * 100) / 100;
      return { lines: lines, month: month, year: Math.round(month * P.year_months * 100) / 100, multi: multi };
    }
    function draw() {
      $('bpVans').textContent = S.vans; $('bpVansR').value = S.vans; $('bpDrivers').textContent = S.drivers; $('bpDriversR').value = S.drivers; $('bpKiosks').textContent = S.kiosks; $('bpParts').checked = S.parts;
      document.querySelectorAll('[data-f]').forEach(function (c) { c.checked = !!S.on[c.dataset.f]; });
      document.querySelectorAll('[data-fp]').forEach(function (el) { var pr = P.features[el.dataset.fp] || 0; el.textContent = !show ? '' : pr ? '$' + pr : tl('No extra charge'); el.classList.toggle('bp-nocharge', !pr); });
      var then = function (n, one, many) { return TL_ES ? n + ' ' + (n === 1 ? one : many) + ', luego ' : n + ' free, then '; };
      $('bpVanNote').textContent = show ? (P.free_vans ? then(P.free_vans, 'gratis', 'gratis') : '') + '$' + P.van + EACH : '';
      $('bpDrvNote').textContent = show ? (P.free_drivers ? then(P.free_drivers, 'gratis', 'gratis') : '') + '$' + P.driver + EACH : '';
      $('bpKioskNote').textContent = tl('A tablet where customers book their own ride') + (show ? ' · $' + P.kiosk + EACH : '');
      $('bpPartsPrice').textContent = show ? '$' + P.parts : '';
      $('bpFleetNote').textContent = !(P.free_vans || P.free_drivers) ? tl('Priced per van and per driver.')
        : TL_ES ? (P.free_vans === 1 ? 'Tu primera van' : 'Tus primeras ' + P.free_vans + ' vans') + ' y ' + P.free_drivers + ' conductores son gratis.'
        : 'Your first ' + (P.free_vans === 1 ? 'van' : P.free_vans + ' vans') + ' and ' + P.free_drivers + ' drivers are free.';
      $('bpFeatNote').textContent = tl('Only pay for the ones you switch on.') + (P.multi_at && P.multi_off ? (TL_ES ? ' Elige ' + P.multi_at + ' o más y ahorra ' + P.multi_off + '% en ellas.' : ' Pick ' + P.multi_at + ' or more and save ' + P.multi_off + '% on them.') : '');
      var q = quote(); var yr = S.bill === 'year';
      if (!show) {
        $('bpTotal').innerHTML = tl('Ask us'); $('bpYear').textContent = tl('Book a demo and we’ll share prices for your shuttle.'); $('bpLines').innerHTML = '';
        $('bpCta').textContent = tl('Book a demo'); return;
      }
      $('bpTotal').innerHTML = money(yr ? q.year : q.month) + '<small>' + (yr ? YR : MO) + '</small>';
      var freeM = 12 - P.year_months;
      $('bpYear').textContent = q.month === 0 ? tl('Free for as long as you like.')
        : TL_ES ? (yr ? 'Son ' + money(q.year / 12) + ' al mes: ' + freeM + ' meses gratis' : 'O ' + money(q.year) + ' al año (' + freeM + ' meses gratis)')
        : yr ? 'That’s ' + money(q.year / 12) + ' a month: ' + freeM + ' months free' : 'Or ' + money(q.year) + ' a year (' + freeM + ' months free)';
      $('bpLines').innerHTML = q.lines.map(function (l) { return '<li class="' + (l[1] < 0 ? 'save' : '') + '"><span>' + esc(l[0]) + '</span><span>' + (l[1] < 0 ? '−' + money(-l[1]) : l[1] ? money(l[1]) : tl(l[2] ? 'Included' : 'Free')) + '</span></li>'; }).join('');
      $('bpCta').textContent = q.month === 0 ? tl('Start for free') : TL_ES ? 'Empieza tus ' + trial + ' días de prueba gratis' : 'Start your ' + trial + '-day free trial';
      $('bpGo').textContent = tl(q.month === 0 ? 'Create my shuttle' : payments ? 'Continue to secure payment' : 'Continue');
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
      if (!show) { location.href = 'demo.html'; return; } // (relative: the Spanish demo page from a Spanish page)
      $('bpForm').hidden = false; $('bpCta').hidden = true; $('bpName').focus();
      if (INVITE && $('bpInvite')) $('bpInvite').hidden = false;
    });
    $('bpForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var f = e.target; var go = $('bpGo'); go.disabled = true; $('bpErr').textContent = '';
      var choice = { vans: S.vans, drivers: S.drivers, kiosks: S.kiosks, parts: S.parts, features: Object.keys(S.on) };
      fetch('/api/frontdoor/checkout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: f.name.value, email: f.email.value, website: f.website.value, choice: choice, interval: S.bill, invite: INVITE || undefined }) })
        .then(function (r) { return r.json().then(function (j) { return { status: r.status, j: j }; }); })
        .then(function (r) {
          if (r.j.url || r.j.welcome) window.tlCount({ step: 'sent' });
          if (r.j.url) { location.href = r.j.url; return; }
          if (r.j.welcome) { location.href = r.j.welcome; return; }
          go.disabled = false;
          $('bpErr').innerHTML = esc(r.j.error || tl('That didn’t work. Please try again.')) + (r.j.no_payments ? ' <a href="demo.html">' + tl('Book a demo') + '</a>' : '');
        })
        .catch(function () { go.disabled = false; $('bpErr').innerHTML = TL_ES ? 'El registro funciona en turaslubtha.com. Mejor <a href="demo.html">pide una demo</a>.' : 'Signing up works on turaslubtha.com. <a href="demo.html">Book a demo</a> instead.'; });
    });
    pick(QUICK[1]); build(); draw();
    // A sign-up link from Turas Lúbtha after a demo request (?start=1&biz=…&email=…&vans=2-3): the form opens ready to go.
    var START = (function () {
      try {
        var p = new URLSearchParams(location.search); if (p.get('start') !== '1') return null;
        var em = String(p.get('email') || '').slice(0, 200);
        return { biz: String(p.get('biz') || '').replace(/[\u0000-\u001f]/g, ' ').slice(0, 120), email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em) ? em : '', vans: { '1': 1, '2-3': 2, '4-6': 4, '7+': 7 }[p.get('vans')] || 0 };
      } catch (e) { return null; }
    })();
    var started = false;
    var applyStart = function () {
      if (!START || started) return; started = true;
      if (START.vans) { S.vans = clamp('vans', START.vans); unpress(); draw(); }
      if (!show) return;
      $('bpCta').click(); if (START.biz) $('bpName').value = START.biz; if (START.email) $('bpEmail').value = START.email;
      // Scroll to the form now, and again once pictures above it have loaded and moved it down.
      var toForm = function () { $('bpForm').scrollIntoView({ block: 'center' }); };
      toForm(); setTimeout(toForm, 400);
      if (document.readyState !== 'complete') window.addEventListener('load', function () { setTimeout(toForm, 50); });
    };
    if (window.fetch) {
      fetch('/api/frontdoor/pricing', { headers: { Accept: 'application/json' } }).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
        if (!d || !d.alc) return;
        P = d.alc; show = d.show !== false; payments = !!d.payments_on; trial = d.trial_days || 0;
        if (d.paid) PAID = d.paid.map(function (f) { return [f.key, f.name, f.about, f.includes || [], f.category || '']; });
        if (d.always) ALWAYS = d.always;
        if (d.quick) QUICK = d.quick;
        if (!trial) $('bpFine').textContent = tl('Cancel or change any time in Settings → Billing. Payments are handled by Stripe. Texts and calls are billed by your phone provider.');
        build(); pick(QUICK.find(function (q) { return q.key === 'dealer'; }) || QUICK[0]); draw();
        if (d.kiosk_price != null) document.querySelectorAll('[data-kiosk-price]').forEach(function (el) { el.textContent = show ? money(P.kiosk) + MO : tl('A monthly add-on'); });
        applyStart();
      }).catch(function () { /* the website on its own (no shuttle PC): keep the prices above */ }).then(applyStart);
    } else applyStart();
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
  var note = TL_ES
    ? '<div class="wrap"><span><b>Acceso anticipado.</b> <span class="early-long">Turas Lúbtha está listo para usarse hoy y todavía en construcción: llegan funciones nuevas seguido, y tus comentarios definen lo que viene.</span><span class="early-short">Listo para usarse hoy, todavía en construcción.</span></span>'
    : '<div class="wrap"><span><b>Early access.</b> <span class="early-long">Turas Lúbtha is ready to use today and still being built: new features arrive often, and your feedback shapes what comes next.</span><span class="early-short">Ready to use today, still being built.</span></span>';
  bar.innerHTML = note + '<button type="button" aria-label="' + tl('Close this note') + '">×</button></div>';
  top.parentNode.insertBefore(bar, top);
  bar.querySelector('button').addEventListener('click', function () { bar.remove(); try { localStorage.setItem(KEY, '1'); } catch (e) { /* fine */ } });
})();

// Cost calculator (home page, #calc): a shuttle ride (driver time + van miles) next to a rideshare for
// the same trip, from the visitor's own numbers. Nothing is sent anywhere.
(function () {
  var f = document.getElementById('calcForm'); var out = document.getElementById('calcOut'); if (!f || !out) return;
  var num = function (n) { var v = Number(f.elements[n].value); return Number.isFinite(v) && v >= 0 ? v : 0; };
  var usd = function (v, cents) { return '$' + v.toLocaleString(TL_ES ? 'es-US' : 'en-US', { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0 }); };
  function draw() {
    var rides = Math.min(num('rides'), 500); var days = Math.min(num('days'), 31);
    var ride = num('minutes') / 60 * num('pay') + num('miles') * num('permile');
    var rs = num('rideshare'); var month = rides * days;
    var diff = (rs - ride) * month;
    var big = !month ? (TL_ES ? 'Ponga cuántos viajes hace al día.' : 'Put in how many rides you do a day.')
      : Math.abs(diff) < 1 ? (TL_ES ? 'Con estos números cuestan casi lo mismo.' : 'At these numbers they cost about the same.')
      : diff > 0 ? (TL_ES ? 'Su propio shuttle le ahorra unos ' + usd(diff) + ' al mes.' : 'Your own shuttle saves about ' + usd(diff) + ' a month.')
      : (TL_ES ? 'Con estos números, los viajes por app cuestan unos ' + usd(-diff) + ' menos al mes.' : 'At these numbers, rideshares cost about ' + usd(-diff) + ' less a month.');
    out.innerHTML = '<div class="calc-row"><span>' + (TL_ES ? 'Un viaje en su shuttle' : 'A ride in your shuttle') + '</span><b>' + usd(ride, true) + '</b></div>'
      + '<div class="calc-row"><span>' + (TL_ES ? 'El mismo viaje por app' : 'The same trip by rideshare') + '</span><b>' + usd(rs, true) + '</b></div>'
      + '<div class="calc-row"><span>' + (TL_ES ? 'Viajes al mes' : 'Rides a month') + '</span><b>' + month.toLocaleString(TL_ES ? 'es-US' : 'en-US') + '</b></div>'
      + '<div class="calc-big">' + big + '</div>'
      + '<p>' + (TL_ES ? 'Solo cuenta el tiempo del conductor y las millas de la van, no el software. <a href="#pricing">Vea los precios</a>.' : 'This counts driver time and van miles only, not the software. <a href="#pricing">See the prices</a>.') + '</p>';
  }
  f.addEventListener('input', draw); draw();
})();

// Anonymous counts for the owner: which pages and buttons a visit goes through and how far it gets.
// No cookies and nothing that says who the visitor is. Until the tab is closed, the browser remembers
// which steps it already sent and a random number for this visit (none if it asks not to be tracked).
(function () {
  var off = location.pathname.indexOf('/website/') === 0; // the owner's preview isn't a visit
  var sent = {}; var visit = '';
  if (!navigator.globalPrivacyControl && navigator.doNotTrack !== '1') try {
    visit = sessionStorage.getItem('tl-visit') || '';
    if (!visit) { visit = Array.prototype.map.call(crypto.getRandomValues(new Uint8Array(8)), function (n) { return (n + 256).toString(16).slice(1); }).join(''); sessionStorage.setItem('tl-visit', visit); }
  } catch (e) { visit = ''; }
  window.tlCount = function (what) {
    if (off) return;
    if (what.step) {
      var k = 'tl-step-' + what.step;
      try { if (sessionStorage.getItem(k)) return; sessionStorage.setItem(k, '1'); } catch (e) { if (sent[k]) return; }
      sent[k] = 1;
    }
    if (visit) what.v = visit;
    var body = JSON.stringify(what);
    try {
      if (navigator.sendBeacon && navigator.sendBeacon('/api/frontdoor/count', new Blob([body], { type: 'application/json' }))) return;
      fetch('/api/frontdoor/count', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body, keepalive: true }).catch(function () {});
    } catch (e) { /* counting never gets in the way */ }
  };
  if (visit) {
    var ref = ''; try { ref = document.referrer ? new URL(document.referrer).hostname : ''; } catch (e) {}
    var src = (/[?&](?:src|utm_source)=([\w.-]{1,40})/.exec(location.search) || [])[1] || '';
    window.tlCount({ view: location.pathname, ref: ref, src: src });
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') window.tlCount({ left: 1 }); }); // so we know how long they stayed
  }
  window.tlCount({ step: 'visit' });
  if (/\/demo(\.html)?$/.test(location.pathname)) window.tlCount({ step: 'demo' });
  var pricing = document.getElementById('pricing');
  if (pricing && 'IntersectionObserver' in window) {
    var io = new IntersectionObserver(function (es) { if (es.some(function (e) { return e.isIntersecting; })) { window.tlCount({ step: 'pricing' }); io.disconnect(); } }, { rootMargin: '0px 0px -30% 0px' });
    io.observe(pricing);
  }
  document.addEventListener('focusin', function (e) { if (e.target.closest && e.target.closest('[data-demo], #bpForm')) window.tlCount({ step: 'form' }); });
  var KINDS = [[/^tel:/, 'call'], [/^mailto:/, 'email'], [/(^|\/)demo(\.html)?([?#]|$)/, 'demo'], [/(^|\/)live(\.html)?([?#]|$)|^#live$/, 'live'], [/#pricing$/, 'pricing'],
    [/(^|\/)signin(\.html)?([?#]|$)/, 'signin'], [/(^|\/)driver(\.html)?([?#]|$)/, 'driver-app'], [/(^|\/)(help|questions)(\.html)?([?#]|$)/, 'help'],
    [/(^|\/)(for-[a-z-]+|[a-z-]+-shuttle|shuttle-service|lobby-kiosk)(\.html)?([?#]|$)/, 'who-for']];
  document.addEventListener('click', function (e) {
    var el = e.target.closest && e.target.closest('a[href], .bp-cta'); if (!el) return;
    var href = el.getAttribute('href') || ''; var tap = el.classList.contains('bp-cta') ? 'signup' : el.classList.contains('lang-switch') ? 'language' : '';
    for (var i = 0; !tap && i < KINDS.length; i++) if (KINDS[i][0].test(href)) tap = KINDS[i][1];
    if (tap === 'live') window.tlCount({ step: 'live' });
    if (tap) window.tlCount({ tap: tap, page: location.pathname });
  }, true);
})();
