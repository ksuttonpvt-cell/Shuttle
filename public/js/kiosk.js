// Lobby kiosk: customers book their own shuttle ride on a tablet.
// Everything it shows comes from QR codes & links → Lobby kiosk (GET /api/kiosk/state); a manager
// can open /kiosk?preview=1 to see it without setting a tablet up.
(() => {
  const { $, $$, api, esc } = App;
  const root = $('#kiosk');
  const T = {
    en: {
      touch: 'Touch here to book a ride', ask: 'Ask us about', wait1: 'While you wait', wait2: 'Before you go',
      waitLine: (m) => `Shuttle leaves in about ${m} min`, waitNone: 'No shuttle on shift right now. We’ll book you for the next one.',
      dropT: 'Take me somewhere', dropS: 'Home or work while you wait', pickT: 'Pick me up later', pickS: 'When your car is ready',
      deskOnly: 'No shuttle is on shift right now. Please ask the front desk.',
      whereD: 'Where are we going?', whereP: 'Where should we pick you up?', other: 'Somewhere else', street: 'Type a street address',
      back: 'Back', who: 'Who’s riding?', name: 'Your first name', phone: 'Mobile number (we’ll text you)', people: 'People riding', book: 'Book my ride',
      drop: 'drop off', pick: 'pick up later', needAddr: 'Pick an address from the list.', outside: 'That’s outside our shuttle area. Please ask the front desk.',
      doneT: (n) => `You’re all set${n ? `, ${n}` : ''}!`, doneX: (m, p) => `The shuttle leaves in about ${m} minutes.${p ? ` We texted ${p} a link to follow it.` : ''}`, doneNoShift: 'We’ll send the next driver on shift.',
      scan: 'Scan to follow your ride', rateT: 'How was your visit today?', rateS: 'Tap a star. Thank you!', thanks: 'Thank you!', done: 'Done', here: 'You are here', booking: 'Booking…',
    },
    es: {
      touch: 'Toque aquí para pedir transporte', ask: 'Pregúntenos', wait1: 'Mientras espera', wait2: 'Antes de irse',
      waitLine: (m) => `El transporte sale en unos ${m} min`, waitNone: 'No hay transporte ahora. Lo reservamos para el próximo.',
      dropT: 'Llévame', dropS: 'A casa o al trabajo mientras espera', pickT: 'Recógeme después', pickS: 'Cuando su auto esté listo',
      deskOnly: 'No hay transporte en servicio. Pregunte en recepción.',
      whereD: '¿A dónde vamos?', whereP: '¿Dónde lo recogemos?', other: 'Otra dirección', street: 'Escriba una dirección',
      back: 'Atrás', who: '¿Quién viaja?', name: 'Su nombre', phone: 'Celular (le enviamos un mensaje)', people: 'Personas', book: 'Reservar',
      drop: 'dejar', pick: 'recoger', needAddr: 'Elija una dirección de la lista.', outside: 'Está fuera de nuestra zona. Pregunte en recepción.',
      doneT: (n) => `¡Listo${n ? `, ${n}` : ''}!`, doneX: (m, p) => `Sale en unos ${m} minutos.${p ? ` Le enviamos un enlace al ${p} para seguirlo.` : ''}`, doneNoShift: 'Le enviaremos el próximo conductor.',
      scan: 'Escanee para seguir su viaje', rateT: '¿Cómo fue su visita hoy?', rateS: 'Toque una estrella. ¡Gracias!', thanks: '¡Gracias!', done: 'Terminar', here: 'Usted está aquí', booking: 'Reservando…',
    },
  };
  let lang = 'en'; let st = null; let screen = 'idle'; let kind = 'dropoff'; let spot = null; let people = 1; let booked = null;
  let slideAt = 0; let slideTimer = null; let idleTimer = null; let map = null; const vans = new Map(); let hereMarker = null;
  const t = (k) => T[lang][k];

  function paintWords() {
    $$('[data-t]').forEach((el) => { const v = t(el.dataset.t); if (typeof v === 'string') el.textContent = v; });
    $$('[data-t-ph]').forEach((el) => { el.placeholder = t(el.dataset.tPh); });
    $$('#kLang [data-lang]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.lang === lang)));
    document.documentElement.lang = lang;
    if (!st) return;
    const c = st.config;
    $('#kGreeting').textContent = lang === 'es' ? '¡Bienvenido!\n¿Necesita transporte?' : c.greeting;
    $('#kDate').textContent = new Date().toLocaleDateString(lang, { weekday: 'long', month: 'long', day: 'numeric' });
    $('#kWhereTitle').textContent = kind === 'dropoff' ? t('whereD') : t('whereP');
    const w = st.wait; const shift = st.on_shift > 0;
    $('#kWait').hidden = !c.show_wait;
    $('#kWait').innerHTML = `${App.vanSvg(st.business.brand, 40)}<b>${esc(shift ? t('waitLine')(w.wait_min) : t('waitNone'))}</b>`;
    if (hereMarker) hereMarker.setTooltipContent(t('here'));
    paintSlide();
  }

  // ---------- screens ----------
  function show(name) {
    screen = name;
    $$('[data-screen]').forEach((el) => { el.hidden = el.dataset.screen !== name; });
    const n = { idle: 0, start: 1, where: 2, who: 3, done: 3 }[name];
    $$('.k-progress i').forEach((el, i) => el.classList.toggle('on', i < n));
    root.dataset.step = name;
    if (name === 'where') { $('#kWhereTitle').textContent = kind === 'dropoff' ? t('whereD') : t('whereP'); setTimeout(() => $('#kAddr').focus(), 60); }
    if (name === 'who') { setTimeout(() => $('#kNameIn').focus(), 60); paintSummary(); }
    poke();
  }
  function home() {
    kind = 'dropoff'; spot = null; people = 1; booked = null;
    $('#kAddr').value = ''; $('#kSugs').innerHTML = ''; $('#kNameIn').value = ''; $('#kPhone').value = '';
    $$('.k-msg').forEach((m) => { m.textContent = ''; }); paintPeople();
    lang = 'en'; paintWords();
    show(st && st.config.idle_on && st.config.slides.length ? 'idle' : 'start');
  }
  // Start over when nobody has touched the screen for a while (privacy).
  function poke() {
    clearTimeout(idleTimer);
    if (screen === 'idle' || !st) return;
    const secs = screen === 'done' ? 30 : st.config.reset_after;
    idleTimer = setTimeout(home, secs * 1000);
  }
  ['pointerdown', 'keydown', 'input'].forEach((ev) => document.addEventListener(ev, poke, { passive: true }));

  // ---------- welcome slides ----------
  function paintSlide() {
    const slides = st ? st.config.slides : [];
    if (!slides.length) return;
    const i = slideAt % slides.length; const s = slides[i];
    const el = $('#kSlide');
    el.style.backgroundImage = s.photo ? `linear-gradient(180deg, rgba(0,0,0,.05) 30%, rgba(0,0,0,.72)), url("${App.url(`/kiosk/photo/${s.photo}`)}")` : '';
    el.classList.toggle('k-slide-photo', !!s.photo); el.dataset.look = String(i % 3);
    const kick = [t('ask'), t('wait1'), t('wait2')][i % 3];
    $('#kSlideKicker').textContent = String(s.text || '').toLowerCase().startsWith(kick.toLowerCase()) ? '' : kick; // no "Ask us about" twice
    $('#kSlideText').textContent = s.text || '';
    $('#kDots').innerHTML = slides.map((_, n) => `<i class="${n === i ? 'on' : ''}"></i>`).join('');
  }
  function runSlides() {
    clearInterval(slideTimer);
    if (!st || !st.config.slides.length) return;
    slideTimer = setInterval(() => { if (screen === 'idle') { slideAt++; paintSlide(); } }, st.config.slide_seconds * 1000);
  }

  // ---------- where ----------
  function paintPlaces() {
    const ps = st.config.places;
    $('#kPlaces').innerHTML = ps.map((p, i) => `<button type="button" class="k-place" data-place="${i}"><b>${esc(p.name)}</b><span>${esc(p.address)}</span></button>`).join('');
    $('#kPlaces').hidden = !ps.length;
  }
  $('#kPlaces').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-place]'); if (!b) return;
    const p = st.config.places[Number(b.dataset.place)];
    if (p.lat != null && p.lng != null) return pickSpot({ label: p.address, lat: p.lat, lng: p.lng, name: p.name });
    try { const r = await api(`/api/kiosk/geocode?q=${encodeURIComponent(p.address)}`); const f = (r.results || r)[0]; pickSpot(f ? { ...f, label: p.address, name: p.name } : { label: p.address, lat: null, lng: null, name: p.name }); }
    catch { pickSpot({ label: p.address, lat: null, lng: null, name: p.name }); }
  });
  let geoTimer = null;
  $('#kAddr').addEventListener('input', () => {
    clearTimeout(geoTimer); const qv = $('#kAddr').value.trim();
    if (qv.length < 4) { $('#kSugs').innerHTML = ''; return; }
    geoTimer = setTimeout(async () => {
      try {
        const r = await api(`/api/kiosk/geocode?q=${encodeURIComponent(qv)}`); const list = (r.results || r || []).slice(0, 4);
        $('#kSugs').innerHTML = list.map((x, i) => `<button type="button" role="option" class="k-sug" data-sug="${i}">${esc(x.label)}</button>`).join('');
        $('#kSugs')._list = list;
      } catch { $('#kSugs').innerHTML = ''; }
    }, 350);
  });
  $('#kSugs').addEventListener('click', (e) => { const b = e.target.closest('[data-sug]'); if (b) pickSpot($('#kSugs')._list[Number(b.dataset.sug)]); });
  function pickSpot(s) {
    const r = st.business.radius;
    if (r > 0 && s.lat != null && App.milesFromDealer(s.lat, s.lng, { dealer_lat: st.business.lat, dealer_lng: st.business.lng }) > r) { $('#kWhereMsg').textContent = t('outside'); return; }
    if (r > 0 && s.lat == null) { $('#kWhereMsg').textContent = t('needAddr'); return; }
    spot = s; $('#kWhereMsg').textContent = ''; show('who');
  }

  // ---------- who ----------
  function paintPeople() {
    $('#kPeople').innerHTML = [1, 2, 3, 4].map((n) => `<button type="button" data-n="${n}" aria-pressed="${n === people}">${n === 4 ? '4+' : n}</button>`).join('');
  }
  $('#kPeople').addEventListener('click', (e) => { const b = e.target.closest('[data-n]'); if (!b) return; people = Number(b.dataset.n); paintPeople(); });
  function paintSummary() { $('#kSummary').innerHTML = spot ? `<b>${esc(spot.name || spot.label)}</b> · ${esc(kind === 'dropoff' ? t('drop') : t('pick'))}` : ''; }
  $('#kBook').onclick = async () => {
    const name = $('#kNameIn').value.trim(); const phone = $('#kPhone').value.trim();
    $('#kWhoMsg').textContent = '';
    if (st.preview) { booked = { name, phone, wait: st.wait }; return doneScreen(); }
    const btn = $('#kBook'); btn.disabled = true; btn.textContent = t('booking');
    try {
      const r = await api('/api/kiosk/ride', { body: { type: kind, address: spot.label, lat: spot.lat, lng: spot.lng, customer_name: name, customer_phone: phone, passengers: people, lang } });
      booked = { ...r, name, phone }; doneScreen();
    } catch (err) { $('#kWhoMsg').textContent = err.message; }
    finally { btn.disabled = false; btn.textContent = t('book'); }
  };

  // ---------- done ----------
  function doneScreen() {
    const c = st.config; const first = (booked.name || '').split(' ')[0];
    $('#kDoneTitle').textContent = t('doneT')(first);
    $('#kDoneText').textContent = st.on_shift > 0 ? t('doneX')(booked.wait ? booked.wait.wait_min : st.wait.wait_min, booked.phone) : t('doneNoShift');
    const token = booked.track_url ? booked.track_url.split('/t/')[1] : null;
    $('.k-qr').hidden = !token; if (token) $('#kQr').src = App.url(`/api/public/track/${encodeURIComponent(token)}/qr`);
    $('#kRate').hidden = c.thank_you.kind !== 'rate';
    $('#kStars').innerHTML = [1, 2, 3, 4, 5].map((n) => `<button type="button" data-star="${n}" aria-label="${n} star${n > 1 ? 's' : ''}">★</button>`).join('');
    $('#kCoupon').hidden = c.thank_you.kind !== 'coupon' || !c.thank_you.code;
    $('#kCoupon').innerHTML = `<b>${esc(c.thank_you.line)}</b> <span class="k-code">${esc(c.thank_you.code)}</span>`;
    show('done');
  }
  $('#kStars').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-star]'); if (!b) return;
    const n = Number(b.dataset.star);
    $$('#kStars button').forEach((x) => x.classList.toggle('on', Number(x.dataset.star) <= n));
    if (!st.preview) api('/api/kiosk/rate', { body: { stars: n, ride_id: booked && booked.ride_id } }).catch(() => {});
    $('#kRate b').textContent = t('thanks');
  });

  // ---------- wiring ----------
  $('#kIdle').onclick = () => show('start');
  $$('[data-kind]').forEach((b) => { b.onclick = () => { kind = b.dataset.kind; show('where'); }; });
  document.addEventListener('click', (e) => { const g = e.target.closest('[data-go]'); if (!g) return; if (g.dataset.go === 'home') home(); else show(g.dataset.go); });
  $$('#kLang [data-lang]').forEach((b) => { b.onclick = () => { lang = b.dataset.lang; paintWords(); }; });

  // ---------- the live map behind it all ----------
  function drawMap() {
    if (!st || st.config.background !== 'map' || !App.makeMap) return;
    const b = st.business;
    if (!map) {
      map = App.makeMap($('#kmap'), { lat: b.lat, lng: b.lng }, 13);
      ['dragging', 'touchZoom', 'doubleClickZoom', 'scrollWheelZoom', 'boxZoom', 'keyboard'].forEach((h) => map[h] && map[h].disable());
      if (map.zoomControl) map.zoomControl.remove();
      const pin = L.divIcon({ className: '', html: `<div class="k-here"></div>`, iconSize: [30, 30], iconAnchor: [15, 15] });
      hereMarker = L.marker([b.lat, b.lng], { icon: pin, interactive: false }).addTo(map);
    }
    // Frame the business and the vans near it (not the whole service area, which can be a county).
    // Re-framed only when the vans move a lot, so the map doesn't keep jumping.
    const near = st.vans.filter((v) => map.distance([b.lat, b.lng], [v.lat, v.lng]) < Math.max(b.radius || 15, 3) * 1609.344);
    const box = L.latLng(b.lat, b.lng).toBounds(3 * 1609.344); near.forEach((v) => box.extend([v.lat, v.lng]));
    if (!map._framed || !map._framedBox.contains(box) || Date.now() - map._framed > 600000) {
      map._framed = Date.now(); map._framedBox = box.pad(0.15);
      map.fitBounds(box, { padding: [60, 60], animate: false });
    }

    if (st.config.show_here) hereMarker.bindTooltip(t('here'), { permanent: true, direction: 'bottom', className: 'k-here-tip', offset: [0, 14] }).openTooltip();
    else hereMarker.unbindTooltip();
    const seen = new Set();
    for (const v of st.vans) {
      seen.add(v.id);
      const icon = L.divIcon({ className: '', html: `<div class="k-van">${App.vanSvg(b.brand, 46)}${v.name ? `<span>${esc(v.name)}</span>` : ''}</div>`, iconSize: [46, 31], iconAnchor: [23, 15] });
      const m = vans.get(v.id);
      if (m) { m.setIcon(icon); App.glide(m, [v.lat, v.lng], 2000); } else vans.set(v.id, L.marker([v.lat, v.lng], { icon, interactive: false }).addTo(map));
    }
    for (const [id, m] of vans) if (!seen.has(id)) { m.remove(); vans.delete(id); }
  }

  function applyLook() {
    const c = st.config;
    Object.assign(root.dataset, { themeK: c.theme, font: c.font, corners: c.corners, bg: c.background, mapStyle: c.map_style });
    root.style.setProperty('--k-brand', st.business.brand);
    $('#kName').textContent = st.business.name; $('#kTagline').textContent = c.tagline;
    const d = document.documentElement.dataset;
    $('#kLogo').innerHTML = d.logo ? `<img src="${App.url(`/brand/logo?v=${encodeURIComponent(d.logo)}`)}" alt="">` : esc((st.business.name || '?').trim().charAt(0).toUpperCase());
    $('#kLang').hidden = !c.spanish;
    $('#kDrop').hidden = !c.dropoff; $('#kPick').hidden = !c.pickup;
    const desk = c.off_shift === 'desk' && st.on_shift === 0;
    $('.k-choices').hidden = desk; $('#kDeskNote').hidden = !desk;
    $('#kPhoneWrap').hidden = !c.ask_phone; $('#kPeopleWrap').hidden = !c.ask_people;
    const banner = c.banner; $('#kBanner').hidden = !banner; if (banner) $('#kBanner').textContent = banner.text;
    $('#kTag').textContent = `${st.kiosk.name} kiosk`;
    paintPlaces();
  }

  async function load(first = false) {
    try { st = await api('/api/kiosk/state'); }
    catch (err) {
      root.innerHTML = `<div class="k-off"><h1>This tablet isn’t a kiosk yet</h1><p>${esc(err.message)}</p></div>`; return;
    }
    applyLook(); paintWords(); try { drawMap(); } catch (e) { /* the kiosk works without its map */ } runSlides();
    if (first) { paintPeople(); home(); }
    else if (screen === 'idle' && !(st.config.idle_on && st.config.slides.length)) show('start');
  }
  load(true);
  App.poll(() => load(false), 30000, { background: true });
})();
