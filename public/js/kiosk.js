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
      checkT: 'I already booked', checkS: 'Check in so your driver knows you’re here', checkTitle: 'Check in for your ride', checkPhone: 'The mobile number you booked with',
      find: 'Find my ride', finding: 'Looking…', noRide: 'We couldn’t find a ride leaving from here for that number today. Please ask the front desk.', pickRide: 'Tap your ride to check in:',
      at: 'at', to: 'to', already: 'Already checked in', checkedT: (n) => `Thanks${n ? `, ${n}` : ''}!`,
      checkedX: (drv, m) => (drv ? 'Your driver knows you’re ready in the lobby.' : 'The front desk knows you’re here. A driver will be with you soon.') + (m ? ` About ${m} min.` : ''),
      whenT: 'When should we pick you up?', whenS: 'Pick a time. We’ll text you if anything changes.', today: 'Today', tomorrow: 'Tomorrow', noTimes: 'No pick-up times left. Please ask the front desk.', pickAt: (w) => `pick up ${w}`,
      doneP: (w, p) => `We’ll pick you up ${w}.${p ? ` We texted ${p} a link to follow the shuttle.` : ''}`,
      boardT: 'Shuttle board', next: (m) => `Next shuttle in about ${m} min`, noShift: 'No shuttle on the road right now', onRoad: (n) => `${n} shuttle${n === 1 ? '' : 's'} on the road`,
      sWaiting: 'Waiting for a driver', sAssigned: (v) => (v ? `${v} is coming for you` : 'Driver assigned'), sComing: 'Driver on the way', sHere: 'Your shuttle is here!', lobby: 'In the lobby', nobody: 'Nobody waiting. Book a ride!',
      reconnecting: 'Reconnecting…', offT: 'Book from your phone', offS: 'This screen can’t reach the shuttle right now. Scan this with your phone’s camera to book your ride:',
      backT: 'Want us to pick you up after?', backS: (b) => `We’ll come back to the same spot and bring you to ${b}.`, noBack: 'No thanks, just the drop off',
      breakfastH: '🍳 Breakfast nearby', lunchH: '🥪 Lunch nearby', mealS: 'we’ll come back for you after', popular: '📍 Popular places',
      dur: (m) => (m === 60 ? '1 hour' : m === 90 ? '1½ hours' : `${m} minutes`), short: (m) => (m === 60 ? '1 hr' : m === 90 ? '1½ hr' : `${m} min`),
      stay: (d) => `Most stay about ${d}`, inT: (d) => `In ${d}`, aboutAt: (c) => `About ${c}`, mins: (m) => `${m} min`, dropNow: 'drop off now',
      readyT: 'When my car is ready', readyS: 'We’ll text you, then come get you',
      backAt: (c) => `pick up after about ${c}`, backReady: 'pick up when your car is ready',
      doneBack: (c) => ` We’ll come back for you about ${c}.`, doneReady: ' When your car is ready, we’ll text you and come get you.',
      offDesk: 'This screen can’t reach the shuttle right now. Please ask the front desk for a ride.', offOr: 'Or open', offCall: (p) => `Or call the front desk: ${p}`,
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
      checkT: 'Ya reservé', checkS: 'Registre su llegada para avisar al conductor', checkTitle: 'Registre su llegada', checkPhone: 'El celular con el que reservó',
      find: 'Buscar mi viaje', finding: 'Buscando…', noRide: 'No encontramos un viaje desde aquí para ese número hoy. Pregunte en recepción.', pickRide: 'Toque su viaje para registrarse:',
      at: 'a las', to: 'a', already: 'Ya registrado', checkedT: (n) => `¡Gracias${n ? `, ${n}` : ''}!`,
      checkedX: (drv, m) => (drv ? 'Su conductor sabe que está listo en la sala.' : 'Recepción sabe que está aquí. Un conductor vendrá pronto.') + (m ? ` Unos ${m} min.` : ''),
      whenT: '¿Cuándo lo recogemos?', whenS: 'Elija una hora. Le avisamos si algo cambia.', today: 'Hoy', tomorrow: 'Mañana', noTimes: 'No quedan horarios. Pregunte en recepción.', pickAt: (w) => `recoger ${w}`,
      doneP: (w, p) => `Lo recogemos ${w}.${p ? ` Le enviamos un enlace al ${p} para seguir el transporte.` : ''}`,
      boardT: 'Transporte', next: (m) => `Próximo transporte en unos ${m} min`, noShift: 'No hay transporte en servicio ahora', onRoad: (n) => `${n} vehículo${n === 1 ? '' : 's'} en servicio`,
      sWaiting: 'Esperando conductor', sAssigned: (v) => (v ? `${v} viene por usted` : 'Conductor asignado'), sComing: 'Conductor en camino', sHere: '¡Su transporte llegó!', lobby: 'En la sala', nobody: 'Nadie esperando. ¡Reserve!',
      reconnecting: 'Reconectando…', offT: 'Reserve desde su teléfono', offS: 'Esta pantalla no puede conectarse ahora. Escanee esto con la cámara de su teléfono para reservar:',
      backT: '¿Quiere que lo recojamos después?', backS: (b) => `Volvemos al mismo lugar y lo traemos a ${b}.`, noBack: 'No, gracias, solo dejarme',
      breakfastH: '🍳 Desayuno cerca', lunchH: '🥪 Almuerzo cerca', mealS: 'lo recogemos después', popular: '📍 Lugares populares',
      dur: (m) => (m === 60 ? '1 hora' : m === 90 ? '1½ horas' : `${m} minutos`), short: (m) => (m === 60 ? '1 hora' : m === 90 ? '1½ horas' : `${m} min`),
      stay: (d) => `La mayoría se queda unos ${d}`, inT: (d) => `En ${d}`, aboutAt: (c) => `A eso de las ${c}`, mins: (m) => `${m} min`, dropNow: 'dejar ahora',
      readyT: 'Cuando mi auto esté listo', readyS: 'Le enviamos un mensaje y vamos por usted',
      backAt: (c) => `recoger a eso de las ${c}`, backReady: 'recoger cuando su auto esté listo',
      doneBack: (c) => ` Volvemos por usted a eso de las ${c}.`, doneReady: ' Cuando su auto esté listo, le enviamos un mensaje y vamos por usted.',
      offDesk: 'Esta pantalla no puede conectarse ahora. Pida su transporte en recepción.', offOr: 'O abra', offCall: (p) => `O llame a recepción: ${p}`,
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
    paintSlide(); paintBoard(); paintOffline();
  }

  // ---------- the ride board (welcome screen) ----------
  function paintBoard() {
    const el = $('#kBoard'); const b = st && st.board;
    el.hidden = !b;
    root.classList.toggle('k-has-board', !!b);
    if (!b) return;
    const shift = st.on_shift > 0;
    const when = (iso) => new Date(iso).toLocaleTimeString(lang, { hour: 'numeric', minute: '2-digit' });
    const state = (r) => ({ waiting: t('sWaiting'), assigned: t('sAssigned')(r.van), coming: t('sComing'), here: t('sHere') })[r.state];
    el.innerHTML = `<span class="k-board-head">${App.vanSvg(st.business.brand, 46)}<span><b>${esc(shift ? t('next')(st.wait.wait_min) : t('noShift'))}</b>
        <span>${esc(shift ? t('onRoad')(st.on_shift) : '')}</span></span></span>
      <span class="k-board-t">${esc(t('boardT'))}</span>
      ${b.length ? b.map((r) => `<span class="k-row k-row-${r.state}"><span class="k-row-dot" aria-hidden="true"></span><span class="k-row-main"><b>${esc(r.name)}</b>
        <span>${esc(state(r))}${r.checked_in ? ` · ${esc(t('lobby'))}` : ''}</span></span><span class="k-row-at">${esc(when(r.at))}</span></span>`).join('')
        : `<span class="k-board-none">${esc(t('nobody'))}</span>`}`;
  }

  // ---------- screens ----------
  function show(name) {
    screen = name;
    $$('[data-screen]').forEach((el) => { el.hidden = el.dataset.screen !== name; });
    const n = { idle: 0, start: 1, where: 2, back: 2, when: 2, who: 3, done: 3, checkin: 2, checked: 3, offline: 0 }[name];
    $$('.k-progress i').forEach((el, i) => el.classList.toggle('on', i < n));
    root.dataset.step = name;
    if (name === 'where') { $('#kWhereTitle').textContent = kind === 'dropoff' ? t('whereD') : t('whereP'); setTimeout(() => $('#kAddr').focus(), 60); }
    if (name === 'who') { setTimeout(() => $('#kNameIn').focus(), 60); paintSummary(); }
    if (name === 'checkin') setTimeout(() => $('#kCheckPhone').focus(), 60);
    if (name === 'when') paintSlots();
    if (name === 'back') paintBack();
    if (name === 'where') paintPlaces();
    if (name === 'offline') paintOffline();
    poke();
  }
  function home() {
    kind = 'dropoff'; spot = null; people = 1; booked = null; pickAt = null; backIn = null;
    $('#kAddr').value = ''; $('#kSugs').innerHTML = ''; $('#kNameIn').value = ''; $('#kPhone').value = '';
    $('#kCheckPhone').value = ''; $('#kCheckList').innerHTML = '';
    $$('.k-msg').forEach((m) => { m.textContent = ''; }); paintPeople();
    lang = 'en'; paintWords();
    show(offline() ? 'offline' : idleOn() ? 'idle' : 'start');
  }
  // Start over when nobody has touched the screen for a while (privacy).
  function poke() {
    clearTimeout(idleTimer);
    if (screen === 'idle' || screen === 'offline' || !st) return;
    const secs = screen === 'done' || screen === 'checked' ? 30 : st.config.reset_after;
    idleTimer = setTimeout(home, secs * 1000);
  }
  ['pointerdown', 'keydown', 'input'].forEach((ev) => document.addEventListener(ev, poke, { passive: true }));

  // ---------- welcome slides ----------
  function paintSlide() {
    const slides = st ? st.config.slides : [];
    $('.k-idle-main').hidden = !slides.length;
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
  // The welcome screen shows when it's switched on and has something to show: slides or the board.
  const idleOn = () => !!(st && st.config.idle_on && (st.config.slides.length || st.board));
  function runSlides() {
    clearInterval(slideTimer);
    if (!st || !st.config.slides.length) return;
    slideTimer = setInterval(() => { if (screen === 'idle') { slideAt++; paintSlide(); } }, st.config.slide_seconds * 1000);
  }

  // ---------- where ----------
  // Breakfast spots in the morning and lunch spots at midday (st.meal), above the everyday places.
  // Outside those hours, and for "Pick me up later", only the everyday places show.
  const driveMin = (p) => (p.lat != null && p.lng != null && Number.isFinite(st.business.lat)
    ? Math.max(5, Math.round(App.milesFromDealer(p.lat, p.lng, { dealer_lat: st.business.lat, dealer_lng: st.business.lng }) * 2.5)) : null);
  const placeBtn = (p, i, meal) => { const d = meal ? driveMin(p) : null;
    return `<button type="button" class="k-place" data-place="${i}"><b>${esc(p.name)}</b><span>${esc(p.address)}${d ? ` · ${esc(t('mins')(d))}` : ''}</span>${meal ? `<span class="k-stay">${esc(t('stay')(t('short')(p.stay)))}</span>` : ''}</button>`; };
  function paintPlaces() {
    const all = st.config.places.map((p, i) => ({ p, i }));
    const meal = kind === 'dropoff' ? st.meal : null;
    const food = meal ? all.filter((x) => x.p.kind === meal) : [];
    const every = all.filter((x) => (x.p.kind || 'any') === 'any');
    const grid = (xs, m) => `<div class="k-places">${xs.map((x) => placeBtn(x.p, x.i, m)).join('')}</div>`;
    $('#kPlaces').innerHTML = food.length
      ? `<div class="k-meal">${esc(t(meal === 'breakfast' ? 'breakfastH' : 'lunchH'))} <small>· ${esc(t('mealS'))}</small></div>${grid(food, true)}${every.length ? `<div class="k-meal">${esc(t('popular'))}</div>${grid(every, false)}` : ''}`
      : every.map((x) => placeBtn(x.p, x.i, false)).join('');
    $('#kPlaces').classList.toggle('k-places', !food.length);
    $('#kPlaces').hidden = !food.length && !every.length;
  }
  $('#kPlaces').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-place]'); if (!b) return;
    const p = st.config.places[Number(b.dataset.place)];
    const meal = kind === 'dropoff' && st.meal && p.kind === st.meal ? { kind: p.kind, stay: p.stay } : null;
    if (p.lat != null && p.lng != null) return pickSpot({ label: p.address, lat: p.lat, lng: p.lng, name: p.name, meal });
    try { const r = await api(`/api/kiosk/geocode?q=${encodeURIComponent(p.address)}`, { allow401: true }); const f = (r.results || r)[0]; pickSpot(f ? { ...f, label: p.address, name: p.name, meal } : { label: p.address, lat: null, lng: null, meal, name: p.name }); }
    catch { pickSpot({ label: p.address, lat: null, lng: null, name: p.name, meal }); }
  });
  let geoTimer = null;
  $('#kAddr').addEventListener('input', () => {
    clearTimeout(geoTimer); const qv = $('#kAddr').value.trim();
    if (qv.length < 4) { $('#kSugs').innerHTML = ''; return; }
    geoTimer = setTimeout(async () => {
      try {
        const r = await api(`/api/kiosk/geocode?q=${encodeURIComponent(qv)}`, { allow401: true }); const list = (r.results || r || []).slice(0, 4);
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
    spot = s; $('#kWhereMsg').textContent = ''; backIn = null;
    show(kind === 'pickup' && st.pick_slots ? 'when' : s.meal ? 'back' : 'who');
  }

  // ---------- back from breakfast or lunch ----------
  // backIn: minutes after the drop off, 'ready' (when the car is ready), or null (no ride back).
  let backIn = null;
  const backAt = (m) => new Date(Date.now() + ((st.wait && st.wait.wait_min) || 10) * 60000 + ((spot && driveMin(spot)) || 10) * 60000 + m * 60000).toISOString();
  function paintBack() {
    const m = spot.meal; const times = m.stay === 30 ? [30, 45, 60] : [45, 60, 90];
    $('#kChosen').innerHTML = `<span class="k-emoji" aria-hidden="true">${m.kind === 'breakfast' ? '🍳' : '🥪'}</span><div><b>${esc(spot.name || spot.label)}</b><span>${esc(spot.label)} · ${esc(t('dropNow'))}</span></div>`;
    $('#kBackS').textContent = t('backS')(st.business.name);
    $('#kLater').innerHTML = times.map((n) => `<button type="button" class="k-place" data-back="${n}"><b>${esc(t('inT')(t('dur')(n)))}</b><span>${esc(t('aboutAt')(clockOf(backAt(n))))}</span></button>`).join('')
      + `<button type="button" class="k-place" data-back="ready"><b>${esc(t('readyT'))}</b><span>${esc(t('readyS'))}</span></button>`;
  }
  $('#kLater').addEventListener('click', (e) => { const b = e.target.closest('[data-back]'); if (!b) return; backIn = b.dataset.back === 'ready' ? 'ready' : Number(b.dataset.back); show('who'); });
  $('#kNoBack').onclick = () => { backIn = null; show('who'); };

  // ---------- when (pick me up later) ----------
  let pickAt = null;
  // Times and days in the business's own time zone, whatever the tablet's clock is set to.
  const zone = () => (st && st.business.tz) || undefined;
  const dayOfIso = (d) => d.toLocaleDateString('en-CA', { timeZone: zone() });
  const dayWord = (day) => {
    if (day === dayOfIso(new Date())) return t('today');
    if (day === dayOfIso(new Date(Date.now() + 86400000))) return t('tomorrow');
    return new Date(`${day}T12:00:00Z`).toLocaleDateString(lang, { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' });
  };
  const clockOf = (iso) => new Date(iso).toLocaleTimeString(lang, { hour: 'numeric', minute: '2-digit', timeZone: zone() });
  const whenWords = (iso) => { const day = dayOfIso(new Date(iso)); return `${dayWord(day).toLowerCase() === t('today').toLowerCase() ? t('today').toLowerCase() : dayWord(day)} ${lang === 'es' ? 'a las' : 'at'} ${clockOf(iso)}`; };
  function paintSlots() {
    const days = st.pick_slots || [];
    $('#kWhenMsg').textContent = days.length ? '' : t('noTimes');
    $('#kSlots').innerHTML = days.map((d) => `<div class="k-slot-day"><h2>${esc(dayWord(d.day))}</h2><div class="k-slots">${d.slots.map((s) => `<button type="button" class="k-slot${s === pickAt ? ' on' : ''}" data-slot="${s}">${esc(clockOf(s))}</button>`).join('')}</div></div>`).join('');
  }
  $('#kSlots').addEventListener('click', (e) => { const b = e.target.closest('[data-slot]'); if (!b) return; pickAt = b.dataset.slot; show('who'); });
  $('#kWhoBack').onclick = () => show(kind === 'pickup' && st.pick_slots ? 'when' : spot && spot.meal ? 'back' : 'where');

  // ---------- who ----------
  function paintPeople() {
    $('#kPeople').innerHTML = [1, 2, 3, 4].map((n) => `<button type="button" data-n="${n}" aria-pressed="${n === people}">${n === 4 ? '4+' : n}</button>`).join('');
  }
  $('#kPeople').addEventListener('click', (e) => { const b = e.target.closest('[data-n]'); if (!b) return; people = Number(b.dataset.n); paintPeople(); });
  function paintSummary() { $('#kSummary').innerHTML = spot ? `<b>${esc(spot.name || spot.label)}</b> · ${esc(kind === 'dropoff' ? t('drop') : pickAt ? t('pickAt')(whenWords(pickAt)) : t('pick'))}${kind === 'dropoff' && backIn ? ` · ${esc(backIn === 'ready' ? t('backReady') : t('backAt')(clockOf(backAt(backIn))))}` : ''}` : ''; }
  $('#kBook').onclick = async () => {
    const name = $('#kNameIn').value.trim(); const phone = $('#kPhone').value.trim();
    $('#kWhoMsg').textContent = '';
    if (st.preview) { booked = { name, phone, wait: st.wait }; return doneScreen(); }
    const btn = $('#kBook'); btn.disabled = true; btn.textContent = t('booking');
    try {
      const r = await api('/api/kiosk/ride', { body: { type: kind, address: spot.label, lat: spot.lat, lng: spot.lng, customer_name: name, customer_phone: phone, passengers: people, lang, pickup_at: kind === 'pickup' ? pickAt : undefined,
        back_in: kind === 'dropoff' && typeof backIn === 'number' ? backIn : undefined, back: kind === 'dropoff' && backIn === 'ready' ? 'ready' : undefined } });
      booked = { ...r, name, phone }; doneScreen();
    } catch (err) { if (err.offline) { lost(true); return; } $('#kWhoMsg').textContent = err.message; }
    finally { btn.disabled = false; btn.textContent = t('book'); }
  };

  // ---------- done ----------
  function doneScreen() {
    const c = st.config; const first = (booked.name || '').split(' ')[0];
    $('#kDoneTitle').textContent = t('doneT')(first);
    $('#kDoneText').textContent = kind === 'pickup' && (booked.pickup_at || pickAt) ? t('doneP')(whenWords(booked.pickup_at || pickAt), booked.phone)
      : (st.on_shift > 0 ? t('doneX')(booked.wait ? booked.wait.wait_min : st.wait.wait_min, booked.phone) : t('doneNoShift'))
        + (kind === 'dropoff' && backIn ? (backIn === 'ready' ? t('doneReady') : t('doneBack')(clockOf((booked.back && booked.back.at) || backAt(backIn)))) : '');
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

  // ---------- check in: "I already booked" ----------
  let checkPhone = '';
  $('#kFind').onclick = async () => {
    const phone = $('#kCheckPhone').value.trim(); $('#kCheckMsg').textContent = ''; $('#kCheckList').innerHTML = '';
    if (phone.replace(/\D/g, '').length < 7) { $('#kCheckMsg').textContent = t('checkPhone'); return; }
    if (st.preview) { $('#kCheckList').innerHTML = `<p class="k-label">${esc(t('pickRide'))}</p><button type="button" class="k-place" data-ride="0"><b>Riley</b><span>${esc(t('to'))} 1520 Pearl St</span></button>`; return; }
    const btn = $('#kFind'); btn.disabled = true; btn.textContent = t('finding');
    try {
      const r = await api('/api/kiosk/checkin/find', { body: { phone } });
      checkPhone = phone;
      if (!r.rides.length) { $('#kCheckMsg').textContent = t('noRide'); return; }
      const when = (iso) => new Date(iso).toLocaleTimeString(lang, { hour: 'numeric', minute: '2-digit' });
      $('#kCheckList').innerHTML = `<p class="k-label">${esc(t('pickRide'))}</p>` + r.rides.map((x) => `<button type="button" class="k-place" data-ride="${x.id}" ${x.checked_in ? 'aria-disabled="true"' : ''}>
        <b>${esc(x.name)} · ${esc(t('at'))} ${esc(when(x.at))}</b><span>${x.address ? `${esc(t('to'))} ${esc(x.address)}` : ''}${x.checked_in ? ` · ${esc(t('already'))}` : ''}</span></button>`).join('');
    } catch (err) { if (err.offline) { lost(true); return; } $('#kCheckMsg').textContent = err.message; }
    finally { btn.disabled = false; btn.textContent = t('find'); }
  };
  $('#kCheckPhone').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#kFind').click(); });
  $('#kCheckList').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-ride]'); if (!b) return;
    if (st.preview) return checkedScreen({ name: 'Riley', driver: true, wait: st.wait });
    try { checkedScreen(await api('/api/kiosk/checkin', { body: { phone: checkPhone, ride_id: Number(b.dataset.ride) } })); }
    catch (err) { $('#kCheckMsg').textContent = err.message; }
  });
  function checkedScreen(r) {
    $('#kCheckedTitle').textContent = t('checkedT')(r.name);
    $('#kCheckedText').textContent = t('checkedX')(r.driver, st.on_shift > 0 && r.wait ? r.wait.wait_min : null);
    show('checked');
    if (!st.preview) load(false); // the board shows them in the lobby
  }

  // ---------- tablet health ----------
  // Every minute: the battery and whether the screen is on, so managers know if a tablet needs a hand.
  async function ping() {
    if (!st || st.preview) return;
    let battery = null; let charging = null;
    try { if (navigator.getBattery) { const b = await navigator.getBattery(); battery = Math.round(b.level * 100); charging = b.charging; } } catch { /* not every tablet says */ }
    api('/api/kiosk/ping', { body: { battery, charging, screen: document.visibilityState === 'hidden' ? 'off' : 'on' } }).catch(() => {});
  }

  // ---------- wiring ----------
  $('#kIdle').onclick = () => show('start');
  $('#kCheckIn').onclick = () => show('checkin');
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
    $('#kDrop').hidden = !c.dropoff; $('#kPick').hidden = !c.pickup; $('#kCheckIn').hidden = !c.checkin;
    const desk = c.off_shift === 'desk' && st.on_shift === 0;
    $('.k-choices').hidden = desk; $('#kDeskNote').hidden = !desk;
    $('#kPhoneWrap').hidden = !c.ask_phone; $('#kPeopleWrap').hidden = !c.ask_people;
    const banner = c.banner; $('#kBanner').hidden = !banner; if (banner) $('#kBanner').textContent = banner.text;
    $('#kTag').textContent = `${st.kiosk.name} kiosk`;
    paintPlaces();
  }

  // ---------- when the shuttle server can't be reached ----------
  // A short drop changes nothing but a small "Reconnecting…" note. After a minute (or right away
  // when a booking fails), the tablet shows "Book from your phone": the request page's QR code,
  // its link and the desk's number, kept on the tablet from the last time it was online.
  // A tablet that restarts offline opens from what it kept. Back online: back to normal.
  const SAVE_KEY = `shuttle.kiosk:${location.pathname}`;
  const OFF_AFTER = 60000;
  let lostAt = null; let broken = false; let lostTimer = null;
  const offline = () => !!lostAt && Date.now() - lostAt >= OFF_AFTER;
  const CAN_LEAVE = ['idle', 'start', 'checkin'];
  function save() {
    if (st.preview) return;
    // No customers' names: the board and the vans aren't kept.
    try { localStorage.setItem(SAVE_KEY, JSON.stringify({ ...st, board: null, vans: [], pick_slots: null, on_shift: 0, saved_at: Date.now() })); } catch { /* storage full or off */ }
  }
  function kept() { try { return JSON.parse(localStorage.getItem(SAVE_KEY) || 'null'); } catch { return null; } }
  function lost(now = false) {
    if (!lostAt) lostAt = Date.now() - (now ? OFF_AFTER : 0);
    else if (now) lostAt = Math.min(lostAt, Date.now() - OFF_AFTER);
    $('#kNet').hidden = false;
    if (offline() && (now || CAN_LEAVE.includes(screen))) show('offline');
    else if (!offline()) { clearTimeout(lostTimer); lostTimer = setTimeout(() => { if (lostAt) lost(); }, OFF_AFTER - (Date.now() - lostAt) + 50); }
  }
  function found() {
    if (!lostAt) return;
    lostAt = null; $('#kNet').hidden = true;
    if (screen === 'offline') home();
  }
  function paintOffline() {
    if (!st || !$('#kOffText')) return;
    const f = st.fallback || {};
    $('#kOffQr').hidden = !f.qr; if (f.qr) $('#kOffQr img').src = f.qr;
    $('#kOffText').textContent = f.qr ? t('offS') : t('offDesk');
    $('#kOffUrl').textContent = f.url ? `${t('offOr')} ${f.url.replace(/^https?:\/\//, '')}` : '';
    $('#kOffCall').textContent = f.phone ? t('offCall')(f.phone) : '';
  }
  // Ask the background helper (sw.js) to keep this screen and its files on the tablet.
  function keepScreen() {
    if (st.preview || !navigator.serviceWorker) return;
    const urls = [location.pathname, ...[...document.querySelectorAll('script[src], link[rel=stylesheet][href]')].map((e) => e.getAttribute('src') || e.getAttribute('href'))];
    navigator.serviceWorker.ready.then((r) => r.active && r.active.postMessage({ type: 'shuttle-keep', urls })).catch(() => {});
  }
  function start() { applyLook(); paintWords(); try { drawMap(); } catch (e) { /* the kiosk works without its map */ } runSlides(); }

  async function load(first = false) {
    let fresh;
    try { fresh = await api('/api/kiosk/state', { allow401: true }); }
    catch (err) {
      if (err.offline && !broken) {
        // Started without a connection (a restart during an outage): straight to "Book from your phone".
        if (!st) { const k = kept(); if (k) { st = k; start(); paintPeople(); home(); lost(true); return; } }
        if (st) { lost(); return; }
      }
      broken = true;
      root.innerHTML = err.offline ? `<div class="k-off"><h1>Can’t reach the shuttle</h1><p>This tablet will keep trying by itself. Please ask the front desk for a ride.</p></div>`
        : `<div class="k-off"><h1>This tablet isn’t a kiosk yet</h1><p>${esc(err.message)}</p></div>`;
      return;
    }
    if (broken) { location.reload(); return; } // it was showing a message instead of the kiosk
    st = fresh; save(); start(); found();
    if (first) keepScreen();
    if (first) { paintPeople(); home(); ping(); }
    else if (screen === 'idle' && !idleOn()) show('start');
  }
  load(true);
  App.poll(() => load(false), 30000, { background: true });
  setInterval(() => { if (lostAt || broken) load(false); }, 10000); // offline: try more often
  setInterval(ping, 60000);
  document.addEventListener('visibilitychange', ping);
})();
