/* Shared helpers for every page. */
const App = (() => {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  // When a business runs under a path (turaslubtha.com/pinevalley), page addresses go under it.
  const url = (u) => (window.__tlFix ? window.__tlFix(u) : u);
  const go = (u) => { location.href = url(u); };

  // Talks to the server. Gives up after 20 s, and turns network trouble into plain words.
  // A banner appears while the server can't be reached and goes away when it's back.
  const OFFLINE = "Can't reach the shuttle server. Check your internet connection and try again.";
  // A request still waiting after 2.5 s shows "Still connecting…", so a slow network
  // never looks like a frozen screen.
  let slowCount = 0;
  function slowNote(on) {
    slowCount = Math.max(0, slowCount + (on ? 1 : -1));
    let el = document.getElementById('slowNote');
    if (!slowCount) { if (el) el.remove(); return; }
    if (el || !document.body || document.getElementById('netBanner')) return;
    el = document.createElement('div');
    el.id = 'slowNote'; el.className = 'slow-note'; el.setAttribute('role', 'status');
    el.innerHTML = '<span class="slow-dot"></span> Still connecting to the shuttle server…';
    document.body.appendChild(el);
  }
  // One save at a time per form: a second (or third) quick click on "Book" while the first is
  // still saving would book the same ride twice. When a form's submit starts a save, the form is
  // marked busy (its buttons greyed) until the save finishes, and extra submits are ignored.
  let submitting = null;
  document.addEventListener('submit', (e) => {
    const f = e.target;
    if (f.dataset && f.dataset.busy) { e.preventDefault(); e.stopImmediatePropagation(); return; }
    submitting = f; setTimeout(() => { if (submitting === f) submitting = null; }, 0);
  }, true);
  function holdForm(f, done) {
    f.dataset.busy = '1';
    const btns = [...f.querySelectorAll('button:not([type=button]), input[type=submit]')].filter((b) => !b.disabled);
    btns.forEach((b) => { b.disabled = true; });
    done.finally(() => { delete f.dataset.busy; btns.forEach((b) => { b.disabled = false; }); });
  }
  async function api(path, opts = {}) {
    const method = opts.method || (opts.body ? 'POST' : 'GET');
    if (submitting && method !== 'GET') { const f = submitting; const p = callApi(path, opts); holdForm(f, p.catch(() => {})); return p; }
    return callApi(path, opts);
  }
  async function callApi(path, opts = {}) {
    let res;
    let slow = false;
    const timer = setTimeout(() => { slow = true; slowNote(true); }, 2500);
    try {
      res = await fetch(path, {
        method: opts.method || (opts.body ? 'POST' : 'GET'),
        headers: opts.body ? { 'Content-Type': 'application/json' } : {},
        body: opts.body ? JSON.stringify(opts.body) : undefined,
        credentials: 'same-origin',
        signal: AbortSignal.timeout ? AbortSignal.timeout(20000) : undefined,
      });
    } catch {
      connection(false);
      throw Object.assign(new Error(OFFLINE), { offline: true });
    } finally { clearTimeout(timer); if (slow) slowNote(false); }
    let data = {};
    try { data = await res.json(); } catch { /* not json (e.g. a Cloudflare error page) */ }
    // 502/503/504/530 come from Cloudflare when the shuttle server itself is off or unreachable.
    // (A 502 or 503 with our own error message is the server saying another service, like Stripe or the phone service, said no.)
    if ([502, 503, 504, 520, 521, 522, 523, 524, 530].includes(res.status) && !([502, 503].includes(res.status) && typeof data.error === 'string' && data.error)) { connection(false); throw Object.assign(new Error("The shuttle server isn't responding right now. It may be restarting. Try again in a minute."), { offline: true, status: res.status }); }
    connection(true);
    if (res.status === 401 && !opts.allow401) { go('/login?next=' + encodeURIComponent(location.pathname)); throw new Error('Please sign in.'); }
    if (!res.ok && data.upgrade) throw upgradeError(data, res, opts.method || (opts.body ? 'POST' : 'GET'));
    if (!res.ok) throw Object.assign(new Error(data.error || `Something went wrong (${res.status}). Please try again.`), { status: res.status, data });
    return data;
  }
  // Over the plan (more vans or drivers, or a feature it doesn't have): managers get a window with
  // the way up (Billing, with it already added); everyone else is told to ask a manager.
  function upgradeError(data, res, method) {
    const u = App.user; const boss = !!(u && (u.can || [u.role]).includes('admin'));
    const err = Object.assign(new Error(boss ? data.error : String(data.error).replace(/ Add room for more under Settings → Billing\.$/, ' Ask a manager to add room for more.')), { status: res.status, upgrade: data.upgrade });
    if (boss && App.settings && App.settings.plan_info && method !== 'GET') setTimeout(() => upgradeWindow(data), 0); // only for something a person did, never a background load
    return err;
  }
  let upgradeOpen = false;
  function upgradeWindow(data) {
    if (upgradeOpen) return; upgradeOpen = true;
    const what = data.upgrade === 'vans' ? 'another van' : data.upgrade === 'drivers' ? 'another driver' : 'this feature';
    const m = modal(`<h2>Room for ${what}</h2><p>${esc(String(data.error).replace(/ Add room for more under Settings → Billing\.$/, ''))}</p>
      <p class="small muted">Billing opens with ${what} already added. You see the new price before anything changes.</p>
      <div class="actions"><a class="btn" href="${url(`/admin#settings/billing/${encodeURIComponent(data.upgrade)}`)}" data-upgrade-go>See the new price</a><button type="button" class="btn-ghost" data-close>Not now</button></div>`);
    const done = () => { upgradeOpen = false; };
    m.addEventListener('close', done); m.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', done));
    m.querySelector('[data-upgrade-go]').addEventListener('click', () => { done(); m.close(); });
  }
  let offlineSince = null;
  function connection(ok) {
    if (ok) {
      offlineSince = null;
      const el = document.getElementById('netBanner'); if (el) el.remove();
      return;
    }
    offlineSince = offlineSince || Date.now();
    if (document.getElementById('netBanner') || !document.body) return;
    const el = document.createElement('div');
    el.id = 'netBanner'; el.className = 'net-banner'; el.setAttribute('role', 'status');
    el.textContent = "⚠️ Can't reach the shuttle server — showing the last information. Retrying…";
    document.body.appendChild(el);
  }
  window.addEventListener('online', () => { /* the next refresh clears the banner */ });
  window.addEventListener('offline', () => connection(false));

  // "Drivers on shift": each driver's van, what they're doing now, next stop and when they're
  // free. Shared by Overview, the advisor desk and BDC. refresh() also returns the whole desk
  // board (rides that need attention, arrival times) for pages that use it.
  function driversBoard(el) {
    let data = null;
    const clock = (iso) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    function render() {
      if (!data) return;
      const ds = data.drivers;
      el.innerHTML = ds.length ? ds.map((d) => {
        const v = d.vehicle ? ([d.vehicle.color, d.vehicle.make_model].filter(Boolean).join(' ') || d.vehicle.name) + (d.vehicle.plate ? ` · ${d.vehicle.plate}` : '') : 'No van picked';
        const doing = !d.doing && d.on_break ? `<b class="drv-break">On ${d.on_break.kind}</b>${d.on_break.back ? ` <span class="muted small">back about ${esc(clock(d.on_break.back))}</span>` : ''}`
          : !d.doing ? '<span class="drv-free">Free</span>'
          : d.doing.status === 'en_route' && d.doing.arrived ? `<b>Waiting for ${esc(d.doing.customer)}</b>`
          : d.doing.status === 'onboard' ? `<b>Riding with ${esc(d.on_board.join(', '))}</b>`
          : `<b>${d.doing.status === 'en_route' ? 'Heading to' : 'Next:'} ${esc(d.doing.customer)}</b> <span class="muted small">(${d.doing.type === 'pickup' ? 'pick up' : 'drop off'})</span>`;
        const stale = d.location_age_min != null && d.location_age_min > 10 ? `<div class="small bad-text">Location not updated for ${d.location_age_min} min</div>` : '';
        return `<div class="drv-row${d.doing || d.on_break ? '' : ' is-free'}"><div class="drv-top">${vanSvg(vanColor(d.id), 24, `${d.name}${d.doing ? ', busy' : ', free'}`)}<b>${esc(d.name)}</b>${d.phone ? ` <a class="small" href="${telLink(d.phone)}">Call</a>` : ''}</div>
          <div class="small muted">${esc(v)}</div>
          <div>${doing}</div>
          ${d.next_stop ? `<div class="small">Next stop: ${esc(d.next_stop.label)} · ${esc(clock(d.next_stop.eta))}</div>` : ''}
          ${d.free_at && d.rides ? `<div class="small muted">${d.rides} ride${d.rides === 1 ? '' : 's'} · free about ${esc(clock(d.free_at))}</div>` : ''}${stale}</div>`;
      }).join('') : '<div class="empty small">Nobody on shift right now. Rides booked now wait for the next driver.</div>';
      const head = el.closest('.card') && el.closest('.card').querySelector('[data-board-count]');
      if (head) { const free = ds.filter((d) => !d.doing && !d.on_break).length; head.textContent = ds.length ? `${ds.length} on shift · ${free} free` : ''; }
    }
    async function refresh() { data = await api('/api/desk/board'); render(); return data; }
    setInterval(render, 60000); // "free about…" stays current between updates
    return { refresh, render, get data() { return data; } };
  }

  // "How long is the shuttle wait right now?" A small meter for the desks and the request page.
  // el gets filled in; returns { refresh(point) } to update it (e.g. once an address is picked).
  function waitMeter(el, { point = null, type = 'pickup', customer = false } = {}) {
    let at = point; let kind = type;
    const LEVEL = { quiet: ['ok', 'Shuttle is free'], busy: ['warn', 'Shuttle is busy'], very_busy: ['err', 'Shuttle is very busy'] };
    // The bar fills with the wait itself: full at the business's "meter full" time (Settings).
    async function refresh(p = at, t = kind) {
      at = p; kind = t;
      if (!customer && !featureOn('busy')) { el.hidden = true; return; } // switched off (Settings → Features)
      const qs = new URLSearchParams({ type: kind });
      if (at && at.lat != null) { qs.set('lat', at.lat); qs.set('lng', at.lng); }
      let w; try { w = await api(`/api/wait?${qs}`); } catch { return; }
      if (w.level === 'closed') {
        el.innerHTML = customer ? '' : '<div class="wait-meter wait-closed"><b>No shuttle on shift right now</b><span>Rides you book will wait for the next driver.</span></div>';
        el.hidden = customer; return;
      }
      const [tone, plain] = LEVEL[w.level];
      const label = w.full ? 'Shuttle is as busy as it gets' : plain;
      const pct = w.pct != null ? w.pct : Math.min(100, Math.round((w.out / Math.max(1, w.on_duty)) * 100));
      el.hidden = false;
      el.innerHTML = `<div class="wait-meter wait-${tone}">
        <div class="wait-top"><b>${customer ? (isEs() ? `Podemos llegar a usted en unos ${w.wait_min} min` : `We can get to you in about ${w.wait_min} min`) : `${label}: about ${w.wait_min} min`}</b>
          ${customer ? '' : `<span class="wait-vans">${w.out} of ${w.on_duty} van${w.on_duty === 1 ? '' : 's'} out</span>`}</div>
        <div class="wait-bar" aria-hidden="true"><i style="width:${Math.max(8, pct)}%"></i></div>
        <span>${customer ? (isEs() ? 'Según dónde están los shuttles ahora mismo. Puede cambiar un poco.' : 'Based on where the shuttles are right now. It can change a little.') : `A ${kind === 'dropoff' ? 'drop off' : 'pick up'} booked now would start in about ${w.wait_min} minutes.`}</span>
      </div>`;
    }
    refresh();
    return { refresh };
  }

  // Calling or texting a customer. With the dealership number on (Admin → Phone & email),
  // links marked data-call-ride / data-text-ride go through it instead of this phone.
  document.addEventListener('click', (e) => {
    const a = e.target.closest('[data-call-ride],[data-text-ride]'); if (!a || !App.settings) return;
    const id = Number(a.dataset.callRide || a.dataset.textRide);
    const num = String(a.getAttribute('href') || '').replace(/^(tel|sms):/, '').replace(/[^\d+]/g, '');
    // Free: call from this phone with the number hidden (*67, US and Canada).
    if (a.dataset.callRide && App.settings.phone_calls === 'hidden' && num) {
      e.preventDefault(); location.href = `tel:*67${num.replace(/^\+1/, '')}`; return;
    }
    // Zoom Phone: the Zoom app opens with the number filled in. If it doesn't open (no Zoom app on
    // this device), say so and copy the number instead.
    if ((a.dataset.callRide && App.settings.phone_calls === 'zoom') || (a.dataset.textRide && App.settings.phone_texts === 'zoom')) {
      e.preventDefault();
      let left = false; const away = () => { left = true; };
      window.addEventListener('blur', away, { once: true }); document.addEventListener('visibilitychange', away, { once: true });
      location.href = `${a.dataset.callRide ? 'zoomphonecall' : 'zoomphonesms'}://${num}`;
      setTimeout(() => {
        window.removeEventListener('blur', away); document.removeEventListener('visibilitychange', away);
        if (left) return;
        if (navigator.clipboard) navigator.clipboard.writeText(num).catch(() => {});
        App.modal(`<h2>Zoom didn't open</h2><p>Is the Zoom app installed and signed in on this device? The number <b>${esc(num)}</b> is copied, so you can paste it in Zoom Phone.</p><div class="actions"><button data-close>OK</button></div>`);
      }, 1800);
      return;
    }
    // Free: Google Voice. It can't be opened with a number filled in, so copy it and open Voice.
    if ((a.dataset.callRide && App.settings.phone_calls === 'gvoice') || (a.dataset.textRide && App.settings.phone_texts === 'gvoice')) {
      e.preventDefault();
      const shown = num.replace(/^\+?1?(\d{3})(\d{3})(\d{4})$/, '($1) $2-$3');
      const what = a.dataset.callRide ? 'calls' : 'messages';
      (navigator.clipboard ? navigator.clipboard.writeText(num).catch(() => {}) : Promise.resolve()).then(() => {
        const m = App.modal(`<h2>${a.dataset.callRide ? '📞 Call' : '💬 Text'} with Google Voice</h2>
          <p><b>${esc(shown)}</b> is copied. In Google Voice, ${a.dataset.callRide ? 'tap the dial pad and paste it' : 'start a new message and paste it'}.</p>
          <div class="actions"><a class="btn" href="https://voice.google.com/u/0/${what}" target="_blank" rel="noopener" data-close>Open Google Voice</a><button type="button" class="btn-ghost" data-close>Close</button></div>`);
        m.querySelector('a.btn').addEventListener('click', () => setTimeout(() => m.close(), 100));
      });
      return;
    }
    // Texting from this phone: pick a quick text (or write your own), then the phone's messages app opens with it filled in.
    if (a.dataset.textRide && !['dealership', 'gvoice', 'zoom'].includes(App.settings.phone_texts) && num) {
      e.preventDefault();
      quickTexts(a).then((list) => {
        const m = App.modal(`<h2>💬 Text ${esc(a.dataset.name || 'the customer')}</h2>
          <p class="small muted" style="margin-top:0">Tap a message, or write your own. Your phone's messages app opens with it filled in.</p>
          <div class="quick-list">${list.map((t) => `<button type="button" class="btn-ghost" data-q translate="no">${esc(fillQuick(t, a))}</button>`).join('')}</div>
          <form><textarea name="body" rows="2" maxlength="480" placeholder="Or type your own…"></textarea>
          <div class="actions"><button>Open messages</button><button type="button" class="btn-ghost" data-close>Cancel</button></div></form>`);
        const go = (body) => { location.href = `sms:${num}${/iPhone|iPad|Mac/.test(navigator.userAgent) ? '&' : '?'}body=${encodeURIComponent(body)}`; m.close(); };
        m.querySelectorAll('[data-q]').forEach((b) => { b.onclick = () => go(b.textContent); });
        $('form', m).onsubmit = (ev) => { ev.preventDefault(); go($('form', m).elements.body.value); };
      });
      return;
    }
    if (a.dataset.callRide && App.settings.phone_calls === 'dealership') {
      e.preventDefault();
      api(`/api/rides/${id}/call`, { body: {} })
        .then((r) => App.modal(`<h2>📞 Calling…</h2><p>${esc(r.message)}</p><div class="actions"><button data-close>OK</button></div>`))
        .catch((err) => App.modal(`<h2>The call didn't start</h2><p>${esc(err.message)}</p><div class="actions"><button data-close>OK</button></div>`));
    } else if (a.dataset.textRide && App.settings.phone_texts === 'dealership') {
      e.preventDefault();
      const m = App.modal(`<h2>💬 Text ${esc(a.dataset.name || 'the customer')}</h2>
        <p class="small muted" style="margin-top:0">Sent from the dealership number, signed with your first name. It's saved on the ride.</p>
        <form><textarea name="body" rows="3" maxlength="480" required placeholder="e.g. I'm 5 minutes away, see you at the front door."></textarea>
        <div class="quick-list" data-quicks><span class="small muted">Loading quick texts…</span></div>
        <div class="msg"></div><div class="actions"><button>Send</button><button type="button" class="btn-ghost" data-close>Cancel</button></div></form>`);
      const f = $('form', m);
      // One tap sends a quick text; to change it first, tap and hold (or edit after tapping ✎).
      quickTexts(a).then((list) => {
        $('[data-quicks]', m).innerHTML = list.map((t) => `<span class="quick-item"><button type="button" class="btn-ghost" data-quick translate="no">${esc(fillQuick(t, a))}</button><button type="button" class="btn-ghost btn-sm" data-qedit aria-label="Change it first">✎</button></span>`).join('');
        m.querySelectorAll('[data-quick]').forEach((b) => { b.onclick = () => { f.elements.body.value = b.textContent; f.requestSubmit(); }; });
        m.querySelectorAll('[data-qedit]').forEach((b) => { b.onclick = () => { f.elements.body.value = b.previousElementSibling.textContent; f.elements.body.focus(); }; });
      });
      f.onsubmit = async (ev) => {
        ev.preventDefault();
        try { const r = await api(`/api/rides/${id}/text`, { body: { body: f.elements.body.value } }); App.flash($('.msg', m), r.message, true); setTimeout(() => m.close(), 900); }
        catch (err) { App.flash($('.msg', m), err.message); }
      };
    }
  });

  // Quick texts (Settings → Phone & email), fetched once a page. {first} becomes the customer's first name.
  let quickCache = null;
  // A ride whose customer gets texts in Spanish (data-es on the link) offers the Spanish ones.
  const quickTexts = (a) => (quickCache ||= api('/api/quick-texts').catch(() => ({ texts: ['I’m on my way.', 'I’m about 5 minutes away.', 'I’m here, out front.', 'Your car is ready!'], texts_es: ['Voy en camino.', 'Llego en unos 5 minutos.', 'Ya llegué, estoy afuera.', '¡Su carro está listo!'] })))
    .then((d) => (a && a.hasAttribute('data-es') && d.texts_es && d.texts_es.length ? d.texts_es : d.texts))
    .then((list) => (a && a.dataset.suggest ? [a.dataset.suggest, ...list.filter((t) => t !== a.dataset.suggest)] : list));
  const placeEs = (p) => ({ dealership: 'concesionario', shop: 'taller', office: 'oficina', store: 'tienda' }[String(p).toLowerCase()] || p);
  const fillQuick = (t, a) => { const es = a.hasAttribute('data-es'); const place = document.documentElement.dataset.place || 'dealership'; // the saved word, not the page's language
    return String(t).replace(/\{first\}/g, a.dataset.name || (es ? '' : 'there')).replace(/\{place\}/g, es ? placeEs(place) : place).replace(/\{business\}/g, (App.settings && App.settings.dealer_name) || ''); };

  // A ride's texts, both ways (the automatic ones, the staff's and the customer's replies).
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-texts]'); if (!b) return;
    e.preventDefault();
    try {
      const d = await api(`/api/rides/${b.dataset.texts}/texts`);
      App.modal(`<h2>💬 Texts with ${esc(b.dataset.name || 'the customer')}</h2>
        <div class="convo">${d.texts.length ? d.texts.map((t) => `<div class="convo-msg ${t.from === 'customer' ? 'from-them' : 'from-us'}${t.ok ? '' : ' failed'}">
          <div>${esc(t.body)}</div><span class="small">${esc(t.kind)} · ${esc(App.fmtTime(t.at))}${t.ok ? '' : ` · not sent: ${esc(t.error || '')}`}</span></div>`).join('') : '<p class="small muted">No texts yet.</p>'}</div>
        <div class="actions"><button type="button" class="btn-ghost" data-close>Close</button></div>`);
    } catch (err) { App.modal(`<h2>Couldn’t load the texts</h2><p>${esc(err.message)}</p><div class="actions"><button data-close>OK</button></div>`); }
  });

  // Pick a photo (camera or library) and shrink it to a small square JPEG for the server.
  // A square face photo by default; { full: true } keeps the whole picture (up to 1600px), e.g. for damage.
  function pickPhoto(opts = {}) {
    return new Promise((resolve, reject) => {
      const input = document.createElement('input');
      input.type = 'file'; input.accept = 'image/*';
      if (opts.camera) input.capture = 'environment';
      input.onchange = () => {
        const file = input.files && input.files[0]; if (!file) return resolve(null);
        const url = URL.createObjectURL(file); const img = new Image();
        img.onload = () => {
          const c = document.createElement('canvas');
          if (opts.full) {
            const k = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
            c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
            c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
          } else {
            const side = Math.min(img.naturalWidth, img.naturalHeight); const size = Math.min(320, side);
            c.width = size; c.height = size;
            c.getContext('2d').drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, size, size);
          }
          URL.revokeObjectURL(url); resolve(c.toDataURL('image/jpeg', opts.full ? 0.8 : 0.82));
        };
        img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That file isn’t a photo this phone can open. Try another one.')); };
        img.src = url;
      };
      input.click();
    });
  }

  // Little tags on a ride card: accessible, flight (with a flight tracker link), where the rider is, bags, repeating, ride back.
  const WHERE = { landed: '🛬 Landed', bags: '🧳 Getting bags', curb: '🚏 At the curb' };
  function rideTags(r) {
    const { esc, fmtTime } = App;
    const t = [];
    if (r.accessible) t.push('<span class="tag hot" title="Needs a wheelchair-accessible van">♿ Accessible van</span>');
    if (r.flight) t.push(`<a class="tag" href="https://flightaware.com/live/flight/${encodeURIComponent(r.flight.replace(/\s+/g, ''))}" target="_blank" rel="noopener" title="Track this flight" translate="no">✈️ ${esc(r.flight)}</a>`);
    if (r.rider_status && WHERE[r.rider_status] && !['onboard', 'completed', 'cancelled'].includes(r.status)) t.push(`<span class="tag hot">${WHERE[r.rider_status]}${r.rider_door ? ` · ${esc(r.rider_door)}` : ''} <span class="muted">${fmtTime(r.rider_status_at)}</span></span>`);
    if (r.bags != null) t.push(`<span class="tag">🧳 ${r.bags} bag${r.bags === 1 ? '' : 's'}</span>`);
    if (r.repeat_id) t.push('<span class="tag" title="Booked by a repeating trip">🔁 Repeats</span>');
    if (r.return_of) t.push('<span class="tag">↩️ Ride back</span>');
    else if (r.return_ride_id) t.push('<span class="tag">↩️ Ride back booked</span>');
    return t.length ? `<div class="ride-tags">${t.join('')}</div>` : '';
  }

  // Parts of the site a business can do without (its plan, and Settings → Features).
  // App.settings.features: { key: on? }; missing = on.
  const featureOn = (k) => { const f = App.settings && App.settings.features; return !f || f[k] !== false; };
  function hideSwitchedOff(root = document) {
    root.querySelectorAll('[data-feature]').forEach((el) => { if (!featureOn(el.dataset.feature)) el.hidden = true; });
  }

  // Managers of a business on a free trial see how long is left (and, after it ends, that it did).
  // "Hide" keeps it away for a day; the last 3 days it always shows.
  function trialBar(user, settings) {
    const p = settings && settings.plan_info; const main = document.querySelector('main');
    if (!p || !main || user.role !== 'admin' || document.querySelector('.trial-bar')) return;
    const ended = !p.trial_days_left && p.trial_ended; if (p.trial_days_left == null && !ended) return;
    const key = `tl-trial-hide-${ended ? 'ended' : 'on'}`;
    let hiddenAt = 0; try { hiddenAt = Number(localStorage.getItem(key)) || 0; } catch { /* private window */ }
    if (Date.now() - hiddenAt < 86400000 && (ended || p.trial_days_left > 3)) return;
    const bar = document.createElement('div');
    bar.className = `trial-bar${ended ? ' ended' : ''}`; bar.setAttribute('role', 'status');
    const n = p.trial_days_left;
    bar.innerHTML = ended
      ? `<span>Your <b>${esc(p.trial_was)}</b> free trial has ended. You're on <b>Free</b> now, and everything you set up is kept.</span>`
      : `<span><b>Free trial of ${esc(p.name)}: ${n} day${n === 1 ? '' : 's'} left.</b> Then you move to Free unless you keep ${esc(p.name)}.</span>`;
    bar.innerHTML += `<span><a href="${url('/admin#settings/plan')}">Your plan</a> · <button type="button" class="linkish">Hide</button></span>`;
    bar.querySelector('button').onclick = () => { try { localStorage.setItem(key, String(Date.now())); } catch { /* private window */ } bar.remove(); };
    main.prepend(bar);
  }

  // Ensures the visitor is signed in with one of the given roles (admin always allowed).
  // Opened at an old address when the business has moved
  // (turaslubtha.com/pinevalley): say so, with a button to the same page at the new address.
  function movedNote(home, here) {
    let to; try { to = new URL(home); } catch { return; }
    if (to.origin === location.origin || document.getElementById('movedNote')) return;
    const rest = here && location.href.startsWith(here) ? location.href.slice(here.length) : location.pathname.replace(/^.*(\/[^/]*)$/, '$1');
    const go = to.href.replace(/\/+$/, '') + (rest.startsWith('/') ? rest : `/${rest}`);
    const bar = document.createElement('div');
    bar.id = 'movedNote'; bar.className = 'moved-note'; bar.setAttribute('role', 'status');
    bar.innerHTML = `<span>📍 <span>This shuttle has a new address:</span> <b translate="no">${esc(to.host + to.pathname.replace(/\/+$/, ''))}</b>. <span>Please use it, and update your bookmark or home-screen icon.</span></span>
      <a class="btn btn-sm" href="${esc(go)}">Go there</a>`;
    document.body.prepend(bar);
  }
  // A business with several locations: open another one without signing in again (same email).
  async function switchLocation() {
    const m = modal('<h2>📍 <span>Switch location</span></h2><div class="loc-list"><div class="empty">Loading…</div></div><div class="msg"></div><div class="actions"><button type="button" class="btn-ghost" data-close>Close</button></div>');
    try {
      const { group } = await api('/api/group');
      if (!group) { m.close(); return; }
      m.querySelector('h2').insertAdjacentHTML('afterend', `<p class="small muted" translate="no">${esc(group.name)}</p>`);
      m.querySelector('.loc-list').innerHTML = group.locations.map((l) => `<div class="loc-row">
          <div><b translate="no">${esc(l.name)}</b>${l.paused ? ' <span class="badge">Paused</span>' : ''}${!l.set_up ? ' <span class="badge">Not set up yet</span>' : ''}</div>
          ${l.here ? '<span class="small muted">You’re here</span>' : l.can_open ? `<button type="button" class="btn-sm" data-open="${esc(l.slug)}">Open</button>` : '<span class="small muted">No account here</span>'}
        </div>`).join('') + (App.user && App.user.role === 'admin' ? `<p class="small"><a href="${url('/admin')}#settings/locations">All locations side by side →</a></p>` : '');
      m.querySelectorAll('[data-open]').forEach((b) => b.onclick = async () => {
        b.disabled = true;
        try { const r = await api('/api/group/open', { body: { slug: b.dataset.open } }); location.href = r.go; } catch (err) { b.disabled = false; flash(m.querySelector('.msg'), err.message); }
      });
    } catch (err) { flash(m.querySelector('.msg'), err.message); m.querySelector('.loc-list').innerHTML = ''; }
  }
  async function requireUser(...roles) {
    const { user, settings, base_url, version, home_url, group, groups_on: groupsOn } = await api('/api/me');
    App.baseUrl = base_url; App.version = version || null; App.group = group || null; App.groupsOn = !!groupsOn;
    if (user) movedNote(home_url, base_url);
    // Leaving the page: wait here instead of failing, so nothing half-loads or reports an error.
    if (!user) { go('/login?next=' + encodeURIComponent(location.pathname)); return new Promise(() => {}); }
    const can = user.can || [user.role]; // every role they have (several for some people)
    if (roles.length && !roles.some((r) => can.includes(r))) { go(user.home || '/' + user.role); return new Promise(() => {}); }
    App.user = user; App.settings = settings;
    // English or Spanish follows the person (Me → Language). A new device picks it up here; a
    // device that was already set to Spanish before they signed in saves that on their account.
    const SL = window.StaffLang;
    if (SL) {
      const mine = SL.es ? 'es' : 'en';
      if (SL.picked) { SL.donePicking(); if (user.lang !== mine) api('/api/me/lang', { body: { lang: mine } }).catch(() => {}); } // just picked on the sign-in page
      else if (user.lang) { if (SL.remember(user.lang)) { location.reload(); return new Promise(() => {}); } } // the account's choice, on any computer
      else if (SL.es) api('/api/me/lang', { body: { lang: 'es' } }).catch(() => {});
    }
    // No Call / Text buttons until calls and texts are set up.
    document.documentElement.classList.toggle('no-call', settings.can_call === false);
    document.documentElement.classList.toggle('no-text', settings.can_text === false);
    hideSwitchedOff();
    renderTopbar(user, settings);
    trialBar(user, settings);
    setTimeout(() => startFun(settings), 0);
    return user;
  }

  // ---------- The app frame ----------
  // One frame on every staff page: a side menu on a computer, a top bar and a bottom
  // bar on a phone. Help, light/dark, password, what's new and sign out live together
  // in the menu under your name.
  const ICON = {
    manager: '<path d="M4 4h7v7H4zM13 4h7v4h-7zM13 10h7v10h-7zM4 13h7v7H4z"/>',
    advisor: '<path d="M4 6h16M4 12h16M4 18h10"/>',
    bdc: '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z"/>',
    driver: '<path d="M3 16V8a2 2 0 0 1 2-2h10l4 4v6"/><path d="M3 16h18"/><circle cx="7.5" cy="17.5" r="1.8"/><circle cx="16.5" cy="17.5" r="1.8"/>',
    parts: '<path d="M21 8 12 3 3 8v8l9 5 9-5z"/><path d="M3 8l9 5 9-5M12 13v8"/>',
    today: '<path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/>',
    list: '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1"/><circle cx="4.5" cy="12" r="1"/><circle cx="4.5" cy="18" r="1"/>',
    map: '<path d="M9 4L3 6v14l6-2 6 2 6-2V4l-6 2z"/><path d="M9 4v14M15 6v14"/>',
    me: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/>',
    people: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c1-3.5 3.5-5.5 6.5-5.5s5.5 2 6.5 5.5"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14.8c1.8.8 3 2.5 3.5 5.2"/>',
    chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
    qr: '<path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4z"/><path d="M14 14h2v2h-2zM18 18h2v2h-2zM14 18h2M18 14h2"/>',
    gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3h0a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8v0a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
    server: '<rect x="3" y="4" width="18" height="7" rx="1.5"/><rect x="3" y="13" width="18" height="7" rx="1.5"/><path d="M7 7.5h.01M7 16.5h.01"/>',
  };
  const icon = (k) => `<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[k] || ''}</svg>`;
  const ROLE_NAME = { admin: 'Manager', advisor: 'Front desk', bdc: 'BDC', driver: 'Driver', parts: 'Parts counter', porter: 'Porter' };
  const initials = (name) => String(name || '?').trim().split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';

  function renderTopbar(user, settings) {
    const el = $('#topbar'); if (!el) return;
    const links = [];
    if (user.role === 'admin') links.push(['/admin', 'Manager', 'manager'], ['/advisor', 'Front desk', 'advisor'], ['/bdc', 'BDC', 'bdc'], ['/driver', 'Driver', 'driver'], ['/parts', 'Parts', 'parts']);
    else {
      // People with several roles get a link to each of their pages.
      const roles = user.roles || [user.role];
      const PAGE = { bdc: ['/bdc', 'BDC', 'bdc'], advisor: ['/advisor', 'Front desk', 'advisor'], driver: ['/driver', 'Driver', 'driver'], parts: ['/parts', 'Parts', 'parts'] };
      for (const r of roles) if (PAGE[r]) links.push(PAGE[r]);
      if (roles.includes('bdc') && !roles.includes('advisor')) links.push(PAGE.advisor); // BDC can use the advisor desk too
      if (links.length < 2) links.length = 0;
    }
    // Pages switched off for this business aren't linked.
    // No full front desk on the plan: the simple desk takes its place.
    for (const l of links) if (l[2] === 'advisor' && !featureOn('advisor')) l[0] = '/desk';
    for (let i = links.length - 1; i >= 0; i--) if ((links[i][2] === 'advisor' && !featureOn('advisor') && links[i][0] !== '/desk') || (links[i][2] === 'bdc' && !featureOn('bdc')) || (links[i][2] === 'parts' && !featureOn('parts'))) links.splice(i, 1);
    if (user.role !== 'admin' && links.length < 2) links.length = 0;
    const link = ([href, label, ic]) => `<a href="${url(href)}" class="${location.pathname === url(href) ? 'active' : ''}"${location.pathname === url(href) ? ' aria-current="page"' : ''}>${icon(ic)}<span>${label}</span></a>`;
    const nav = links.map(link).join('');
    const roleText = (user.support ? 'Turas Lúbtha support · ' : user.owner ? 'Owner · ' : user.super_admin ? 'Super admin · ' : '') + (user.roles || [user.role]).map((r) => ROLE_NAME[r] || r).join(' + ');
    if (user.support && !document.querySelector('.support-bar')) {
      const bar = document.createElement('div');
      bar.className = 'support-bar';
      bar.innerHTML = `👁 You're looking in as <b>Turas Lúbtha support</b>. Changes here change this business. <button type="button" class="linkish" data-support-out>Leave</button>`;
      document.body.prepend(bar);
      bar.querySelector('[data-support-out]').onclick = async () => { await api('/api/logout', { body: {} }).catch(() => {}); window.close(); go('/login'); };
    }
    const isNew = App.version && seenVersion() !== App.version;
    el.className = 'topbar';
    el.innerHTML = `
      <a class="brand" href="/">${brandMark(settings.dealer_name, '', { light: true })}</a>
      ${nav ? `<div class="side-label">Pages</div><nav class="side-nav" aria-label="Pages">${nav}</nav>` : ''}
      <div id="pageNav"></div>
      <a class="runs-on" href="https://turaslubtha.com" target="_blank" rel="noopener" title="Turas Lúbtha"><img src="/icons/icon-192.png" alt="" width="18" height="18">Runs on <b>Turas Lúbtha</b></a>
      <div class="side-foot">
        <button type="button" class="acct-btn" id="acctBtn" aria-haspopup="menu" aria-expanded="false" title="${esc(user.name)}">
          <span class="avatar">${esc(initials(user.name))}</span>
          <span class="acct-who"><b>${esc(user.name)}</b><span>${esc(roleText)}${isNew ? ' <span class="ver-new">NEW</span>' : ''}</span></span>
        </button>
        <div class="acct-menu" id="acctMenu" role="menu" hidden>
          ${App.group && App.group.can_switch > 0 ? `<button type="button" role="menuitem" id="locBtn">📍 <span>Switch location</span> <span class="acct-val">${esc(App.group.name)}</span></button>` : ''}
          <button type="button" role="menuitem" id="helpBtn">Help &amp; ideas</button>
          <a role="menuitem" class="acct-link" id="guidesLink" href="https://turaslubtha.com/${window.StaffLang && window.StaffLang.es ? 'es/' : ''}help.html" target="_blank" rel="noopener">How-to guides ↗</a>
          <button type="button" role="menuitem" id="themeBtn">Screen <span class="acct-val" id="themeVal"></span></button>
          <button type="button" role="menuitem" id="pwBtn">Change password</button>
          <button type="button" role="menuitem" id="twoStepBtn">Two-step sign-in <span class="acct-val">${user.two_step ? 'On' : 'Off'}</span></button>
          ${window.StaffLang ? `<button type="button" role="menuitem" id="langBtn" translate="no">Idioma · Language <span class="acct-val">${window.StaffLang.es ? 'Español' : 'English'}</span></button>` : ''}
          ${App.version ? `<button type="button" role="menuitem" id="verBtn">What's new <span class="acct-val">v${esc(App.version)}${isNew ? ' <span class="ver-new">NEW</span>' : ''}</span></button>` : ''}
          <div class="acct-sep"></div>
          <button type="button" role="menuitem" id="logoutBtn" class="acct-out">Sign out</button>
        </div>
      </div>
      <nav class="bottom-nav" aria-label="Pages">${nav}</nav>`;
    const menu = $('#acctMenu'); const acct = $('#acctBtn');
    const setMenu = (open) => { menu.hidden = !open; acct.setAttribute('aria-expanded', String(open)); };
    acct.onclick = (e) => { e.stopPropagation(); setMenu(menu.hidden); };
    document.addEventListener('click', (e) => { if (!menu.hidden && !menu.contains(e.target)) setMenu(false); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !menu.hidden) { setMenu(false); acct.focus(); } });
    const pick = (fn) => () => { setMenu(false); fn(); };
    if ($('#verBtn')) $('#verBtn').onclick = pick(() => whatsNew());
    if ($('#locBtn')) $('#locBtn').onclick = pick(() => switchLocation());
    $('#logoutBtn').onclick = async () => { await api('/api/logout', { body: {} }); go('/login'); };
    applyBrand(settings.dealer_name);
    $('#pwBtn').onclick = pick(changePassword);
    $('#twoStepBtn').onclick = pick(() => twoStepWindow(user));
    // English ⇄ Español: saved on the person (every computer they use), then the page reloads in it.
    if ($('#langBtn')) $('#langBtn').onclick = pick(async () => {
      const next = window.StaffLang.es ? 'en' : 'es';
      try { await api('/api/me/lang', { body: { lang: next } }); } catch { /* still switch this device */ }
      window.StaffLang.remember(next); location.reload();
    });
    $('#helpBtn').onclick = pick(() => helpWindow(settings));
    if (!featureOn('help') && !settings.support_on) $('#helpBtn').hidden = true; // nobody to send it to
    const paintTheme = () => { $('#themeVal').textContent = { auto: 'Auto', dark: 'Dark', light: 'Light' }[getTheme()]; };
    paintTheme();
    // Stays open so you can step through Auto → Dark → Light and see each one.
    $('#themeBtn').onclick = (e) => { e.stopPropagation(); setTheme({ auto: 'dark', dark: 'light', light: 'auto' }[getTheme()]); paintTheme(); };
  }

  // A page's own sections (the driver's Today / Rides / Map / Me, for example).
  // On a computer they're listed in the side menu; on a phone they take over the bottom
  // bar, and the links to your other pages move into the menu under your name.
  // Remembers the section in the address (#rides), so Back works. Returns { go(id), current() }.
  function pageNav(title, items, onShow) {
    const side = $('#pageNav'); const bottom = $('.bottom-nav'); const menu = $('#acctMenu');
    if (!side || !bottom) return { go() {}, current: () => items[0].id };
    const btn = (it) => `<a href="#${it.id}" data-page-view="${it.id}">${icon(it.icon)}<span>${esc(it.label)}</span></a>`;
    const roleLinks = [...bottom.querySelectorAll('a')];
    side.innerHTML = `<div class="side-label">${esc(title)}</div><nav class="side-nav" aria-label="${esc(title)}">${items.map(btn).join('')}</nav>`;
    bottom.innerHTML = items.map(btn).join('');
    if (roleLinks.length && menu) {
      menu.insertAdjacentHTML('afterbegin', `${roleLinks.map((a) => `<a href="${a.getAttribute('href')}" class="acct-page">${esc(a.textContent.trim())}</a>`).join('')}<div class="acct-sep acct-page"></div>`);
    }
    const ids = items.map((it) => it.id);
    // "#settings/branding" belongs to the Settings section (the part after / is a sub-page).
    const current = () => { const h = location.hash.slice(1).split('/')[0]; return ids.includes(h) ? h : ids[0]; };
    function show() {
      const v = current();
      document.body.dataset.view = v;
      document.querySelectorAll('[data-views]').forEach((el) => el.classList.toggle('view-off', !el.dataset.views.split(/\s+/).includes(v)));
      document.querySelectorAll('[data-page-view]').forEach((a) => {
        const on = a.dataset.pageView === v; a.classList.toggle('active', on);
        if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
      });
      if (onShow) onShow(v);
    }
    window.addEventListener('hashchange', () => { show(); window.scrollTo(0, 0); });
    show();
    // On a computer the sections sit in the top bar. When the words don't fit (longer Spanish words, a narrow laptop),
    // the bar tightens: less space first, then no icons, so every section stays in view.
    const fit = () => {
      side.classList.remove('nav-tight', 'nav-tighter');
      if (!side.offsetWidth) return; // phones: the bottom bar instead
      for (const c of ['nav-tight', 'nav-tighter']) { if (side.scrollWidth <= side.clientWidth + 1) break; side.classList.add(c); }
    };
    let fitT; const fitSoon = () => { clearTimeout(fitT); fitT = setTimeout(fit, 120); };
    window.addEventListener('resize', fitSoon);
    new MutationObserver(fitSoon).observe(side, { subtree: true, characterData: true, childList: true }); // e.g. the words change language
    fitSoon();
    return { go(id) { if (location.hash.slice(1) === id) show(); else location.hash = id; }, current, sub: () => location.hash.slice(1).split('/')[1] || '' };
  }

  // ---------- Help & suggestions ----------
  // Goes to the managers' Discord channel (if set up) and is kept in Admin → Settings.
  // Two places a message can go: the business's own managers (the Help feature, their Discord),
  // and Turas Lúbtha, the people who make the app (always there; reaches the owner's Discord and email).
  function helpWindow(settings) {
    const toTeam = featureOn('help'); const toUs = !!settings.support_on;
    const invite = settings.discord_invite; const usInvite = settings.support_invite;
    const m = modal(`<h2>💬 Help &amp; suggestions</h2>
      <p class="small muted" style="margin-top:0">Stuck, have an idea, or found a problem? Send it here.</p>
      <form>
        ${toTeam && toUs ? `<label>Send to</label><div class="seg" role="radiogroup" aria-label="Send to" style="margin-bottom:.5rem">
          <input type="radio" name="to" value="team" id="fbTeam" checked><label for="fbTeam">Our managers</label>
          <input type="radio" name="to" value="us" id="fbUs"><label for="fbUs">Turas Lúbtha (the app)</label></div>` : `<input type="hidden" name="to" value="${toUs ? 'us' : 'team'}">`}
        <p class="small muted" data-to-note style="margin:0 0 .5rem"></p>
        <div class="seg seg-3" role="radiogroup" aria-label="Kind of message">
          <input type="radio" name="kind" value="help" id="fbHelp" checked><label for="fbHelp">🙋 Help</label>
          <input type="radio" name="kind" value="idea" id="fbIdea"><label for="fbIdea">💡 Idea</label>
          <input type="radio" name="kind" value="problem" id="fbProblem"><label for="fbProblem">🐞 Problem</label>
        </div>
        <label for="fbMsg">Message</label>
        <textarea id="fbMsg" name="message" required minlength="3" maxlength="2000" rows="5" placeholder="What do you need, or what's your idea?"></textarea>
        <p class="small muted" style="margin:.3rem 0 0">Please leave out customers' phone numbers and addresses.</p>
        <div class="msg"></div>
        <div class="actions"><button>Send</button><button type="button" class="btn-ghost" data-close>Close</button></div>
      </form>
      <p class="small" data-invite style="margin-bottom:0"></p>`);
    const f = $('form', m);
    const to = () => (f.elements.to.value || (toUs ? 'us' : 'team'));
    const paint = () => {
      const us = to() === 'us';
      $('[data-to-note]', m).textContent = us ? 'Goes straight to the Turas Lúbtha team (questions about the app, bugs, ideas, your plan). We answer by email.' : 'Goes to your shuttle managers.';
      const link = us ? usInvite : invite;
      $('[data-invite]', m).innerHTML = link ? `Or chat with ${us ? 'us' : 'the team'}: <a href="${esc(link)}" target="_blank" rel="noopener">Join ${us ? 'the Turas Lúbtha' : 'our'} Discord</a>` : '';
    };
    f.addEventListener('change', (e) => { if (e.target.name === 'to') paint(); });
    paint();
    setTimeout(() => f.elements.message.focus(), 50);
    f.onsubmit = async (e) => {
      e.preventDefault();
      const btn = $('button', f); btn.disabled = true;
      const us = to() === 'us';
      try {
        await api(us ? '/api/support' : '/api/feedback', { body: { kind: f.elements.kind.value, message: f.elements.message.value, page: location.pathname } });
        $('.modal', m).innerHTML = `<h2>✅ Sent. Thank you!</h2><p>${us ? 'The Turas Lúbtha team has it and will answer by email.' : 'The shuttle managers will see it shortly.'}</p><div class="actions"><button type="button" data-close>Close</button></div>`;
      } catch (err) { flash($('.msg', m), err.message); btn.disabled = false; }
    };
  }

  // Midnight at the start of a local day (YYYY-MM-DD) in the business's time zone, as a Date.
  // (The shuttle PC's own clock setting doesn't matter.)
  function zoneOffsetMs(zone, d) {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
      .formatToParts(d).filter((x) => x.type !== 'literal').map((x) => [x.type, Number(x.value)]));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(d.getTime() / 1000) * 1000;
  }
  function localMidnight(day, zone) {
    const guess = Date.parse(`${day}T00:00:00Z`);
    let t = guess - zoneOffsetMs(zone, new Date(guess));
    t = guess - zoneOffsetMs(zone, new Date(t)); // again, in case daylight saving changed in between
    return new Date(t);
  }
  const nextDay = (day) => new Date(Date.parse(`${day}T12:00:00Z`) + 86400000).toISOString().slice(0, 10);
  // The end of today in the business's time zone (the page's data-tz), for "today" lists.
  function endOfToday() {
    const zone = document.documentElement.dataset.tz || Intl.DateTimeFormat().resolvedOptions().timeZone;
    return localMidnight(nextDay(new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(new Date())), zone);
  }

  // What riders call the base: "dealership", or a shuttle service's own word (hotel, office…).
  // A customer page in Spanish (<html lang="es">) says "concesionario"; a business's own word stays as typed.
  const isEs = () => document.documentElement.lang === 'es';
  const place = () => { const p = document.documentElement.dataset.place || 'dealership'; return isEs() && p === 'dealership' ? 'concesionario' : p; };
  const Place = () => place().charAt(0).toUpperCase() + place().slice(1);

  // ---------- your branding (the Branded look) ----------
  // The logo if one was uploaded, otherwise a wordmark made from the business name:
  // first word big ("PINE"), the rest small ("LODGE HOTEL · SHUTTLE"). With neither yet (a new
  // install), a "Your logo" placeholder. On light backgrounds (light: true) the logo for light
  // backgrounds is used if there is one.
  function brandMark(dealerName, extra = '', { light = false } = {}) {
    const d = document.documentElement.dataset;
    const logo = d.logo; const logoLight = light && d.logoLight;
    const name = d.brandName || dealerName;
    if (logoLight) return `<img class="brand-logo" src="/brand/logo-light?v=${encodeURIComponent(logoLight)}" alt="${esc(name)}"><span class="brand-sub">${esc(extra)}</span>`;
    if (logo) return `<img class="brand-logo" src="/brand/logo?v=${encodeURIComponent(logo)}" alt="${esc(name)}"><span class="brand-sub">${esc(extra)}</span>`;
    const words = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!words.length) return `<span class="brand-placeholder" title="Add your logo or name in Manager → Settings → Your branding">Your logo</span>${extra ? `<span class="brand-sub">${esc(extra)}</span>` : ''}`;
    const first = words.shift();
    const rest = [words.join(' '), extra].filter(Boolean).join(' · ');
    return `<span class="wordmark">${esc(first)}</span><span class="brand-sub">${esc(rest)}</span>`;
  }
  // Fills [data-brand] spots with your logo or name.
  function applyBrand(dealerName) {
    $$('[data-brand]').forEach((el) => { el.innerHTML = brandMark(dealerName, el.dataset.brand || '', { light: !(document.documentElement.dataset.banner && el.closest('.hero')) }); });
    const name = document.documentElement.dataset.brandName || dealerName;
    $$('[data-foot]').forEach((el) => { el.innerHTML = `${name ? `<b>${esc(name)}</b> · ` : ''}${isEs() ? (place() === 'concesionario' ? 'Shuttle de servicio' : 'Shuttle') : place() === 'dealership' ? 'Service shuttle' : 'Shuttle'}`; });
    $$('span[data-word]').forEach((el) => { el.textContent = el.dataset.word === 'cap' ? Place() : place(); });
    // There's one look for everyone now; forget any old "preview the look" choice on this device.
    try { localStorage.removeItem('shuttle.look'); delete document.documentElement.dataset.look; } catch { /* storage blocked */ }
  }

  // Light / dark screen: 'auto' follows the device setting. Saved on this device only.
  // Staff pages open dark (the dispatch look) until someone picks Light or Auto.
  const staffPage = () => document.documentElement.dataset.staff === '1';
  function getTheme() {
    try {
      const t = localStorage.getItem('shuttle.theme');
      if (t === 'dark' || t === 'light') return t;
      return t === null && staffPage() ? 'dark' : 'auto';
    } catch { return staffPage() ? 'dark' : 'auto'; }
  }
  function setTheme(t) {
    try { if (t === 'auto' && !staffPage()) localStorage.removeItem('shuttle.theme'); else localStorage.setItem('shuttle.theme', t); } catch { /* storage blocked */ }
    if (t === 'auto') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t;
  }

  // Two-step sign-in: a 6-digit code from an authenticator app on their phone, on top of the
  // password (src/routes/twostep.js). Each person turns it on for themselves.
  function twoStepWindow(user) {
    if (user.two_step) {
      const m = modal(`
        <h2>Two-step sign-in is on</h2>
        <p class="small muted">Signing in needs your password and the 6-digit code from your authenticator app.</p>
        <form id="tsOff">
          <label>Password</label><input type="password" name="password" required autocomplete="current-password">
          <label>6-digit code</label><input name="code" required inputmode="numeric" autocomplete="one-time-code" maxlength="7" placeholder="123456">
          <div class="msg"></div>
          <div class="actions"><button class="btn-ghost btn-danger-text">Turn it off</button><button type="button" class="btn-ghost" data-close>Keep it on</button></div>
        </form>`);
      $('#tsOff', m).onsubmit = async (e) => {
        e.preventDefault();
        try { await api('/api/me/twostep/off', { body: Object.fromEntries(new FormData(e.target)) }); user.two_step = false; $('#twoStepBtn .acct-val').textContent = 'Off'; flash($('.msg', m), 'Two-step sign-in is off.', true); setTimeout(() => m.close(), 900); }
        catch (err) { flash($('.msg', m), err.message); }
      };
      return;
    }
    const m = modal(`
      <h2>Turn on two-step sign-in</h2>
      <p class="small muted">Signing in will need your password <b>and</b> a 6-digit code from an app on your phone, so a stolen password alone can't get in.</p>
      <p class="small muted">You'll need a free authenticator app: Google Authenticator, Microsoft Authenticator or Authy.</p>
      <p class="small muted">The driver app can't ask for the code yet. Leave this off if you sign in to the driver app.</p>
      <form id="tsStart">
        <label>Your password</label><input type="password" name="password" required autocomplete="current-password">
        <div class="msg"></div>
        <div class="actions"><button>Next</button><button type="button" class="btn-ghost" data-close>Cancel</button></div>
      </form>
      <form id="tsConfirm" class="hidden">
        <p class="small">1. In the authenticator app, add an account and scan this:</p>
        <div style="text-align:center"><img data-qr alt="QR code for your authenticator app" style="width:200px;height:200px;background:#fff;border-radius:8px"></div>
        <p class="small muted">Can't scan? Type this key instead: <b data-key translate="no"></b></p>
        <label>2. Type the 6-digit code it shows</label><input name="code" required inputmode="numeric" autocomplete="one-time-code" maxlength="7" placeholder="123456">
        <div class="msg"></div>
        <div class="actions"><button>Turn it on</button><button type="button" class="btn-ghost" data-close>Cancel</button></div>
      </form>`);
    $('#tsStart', m).onsubmit = async (e) => {
      e.preventDefault();
      try {
        const r = await api('/api/me/twostep/start', { body: Object.fromEntries(new FormData(e.target)) });
        $('[data-qr]', m).src = r.qr; $('[data-key]', m).textContent = r.secret;
        e.target.classList.add('hidden'); $('#tsConfirm', m).classList.remove('hidden'); $('#tsConfirm [name=code]', m).focus();
      } catch (err) { flash($('.msg', e.target), err.message); }
    };
    $('#tsConfirm', m).onsubmit = async (e) => {
      e.preventDefault();
      try { await api('/api/me/twostep/confirm', { body: Object.fromEntries(new FormData(e.target)) }); user.two_step = true; $('#twoStepBtn .acct-val').textContent = 'On'; flash($('.msg', e.target), 'Two-step sign-in is on. Other devices were signed out.', true); setTimeout(() => m.close(), 1600); }
      catch (err) { flash($('.msg', e.target), err.message); }
    };
  }

  function changePassword() {
    const m = modal(`
      <h2>Change password</h2>
      <form id="pwForm">
        <label>Current password</label><input type="password" name="current" required autocomplete="current-password">
        <label>New password (8+ characters)</label><input type="password" name="next" required minlength="8" autocomplete="new-password">
        <div class="msg"></div>
        <div class="actions"><button>Save</button><button type="button" class="btn-ghost" data-close>Cancel</button></div>
      </form>`);
    $('#pwForm', m).onsubmit = async (e) => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(e.target));
      try { await api('/api/me/password', { body: f }); flash($('.msg', m), 'Password changed.', true); setTimeout(() => m.close(), 900); }
      catch (err) { flash($('.msg', m), err.message); }
    };
  }

  function modal(html) {
    const back = document.createElement('div');
    back.className = 'modal-back';
    back.innerHTML = `<div class="modal">${html}</div>`;
    back.setAttribute('role', 'dialog'); back.setAttribute('aria-modal', 'true');
    // However it's closed (button, backdrop, Escape, or by code), it says so with a "close" event.
    let closed = false;
    const close = () => {
      if (closed) return; closed = true;
      back.remove(); document.removeEventListener('keydown', onKey); if (opener && opener.isConnected) opener.focus();
      back.dispatchEvent(new Event('close'));
    };
    back.close = close;
    // Escape closes the top-most window.
    const onKey = (e) => { if (e.key === 'Escape' && back.isConnected && back === [...document.querySelectorAll('.modal-back')].pop()) close(); };
    const opener = document.activeElement;
    back.addEventListener('click', (e) => { if (e.target === back || e.target.closest('[data-close]')) close(); });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(back);
    // Put the keyboard focus inside the window.
    setTimeout(() => { const f = back.querySelector('input:not([type=hidden]), textarea, select, button'); if (f && !back.contains(document.activeElement)) f.focus({ preventScroll: true }); }, 30);
    return back;
  }

  // ---------- Version and "What's new" (admins) ----------
  const SEEN_KEY = 'shuttle.seenVersion';
  function seenVersion() { try { return localStorage.getItem(SEEN_KEY); } catch { return null; } }
  function markSeen(v) { try { localStorage.setItem(SEEN_KEY, v); } catch { /* private window */ } }
  async function whatsNew() {
    let about;
    try { about = await api('/api/about'); } catch (e) { return alert(e.message); }
    const fmt = (d) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }) : '');
    const entries = about.changelog.map((e, i) => `
      <section class="ver-entry">
        <h3><span class="ver-tag${e.version === about.version ? ' ver-tag-now' : ''}">v${esc(e.version)}</span> ${esc(e.title)}</h3>
        <div class="small muted">${fmt(e.date)}${e.version === about.version ? ' · <b>running now</b>' : ''}</div>
        <ul>${e.changes.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>
      </section>`).join('');
    modal(`<h2>What's new</h2>
      <p class="small muted">This site is running <b>v${esc(about.version)}</b>${about.build.hash ? ` (build ${esc(about.build.hash.slice(0, 7))})` : ''}.</p>
      <div class="ver-list">${entries || '<p class="muted">No notes yet.</p>'}</div>
      <div class="actions"><button type="button" class="btn" data-close>Got it</button></div>`);
    markSeen(about.version);
    document.querySelectorAll('#topbar .ver-new').forEach((dot) => dot.remove());
  }

  function flash(el, msg, ok = false) {
    if (!el) return alert(msg);
    el.innerHTML = msg ? `<div class="alert ${ok ? 'alert-ok' : 'alert-err'}">${esc(msg)}</div>` : '';
  }

  // ---------- formatting ----------
  const STATUS_LABEL = { requested: 'Waiting', assigned: 'Assigned', en_route: 'On the way', onboard: 'On board', completed: 'Completed', cancelled: 'Cancelled' };
  const TYPE_LABEL = { pickup: 'Pick up', dropoff: 'Drop off' };
  function fmtTime(iso) {
    const d = new Date(iso);
    const today = new Date().toDateString() === d.toDateString();
    const loc = isEs() ? 'es-US' : [];
    const t = d.toLocaleTimeString(loc, { hour: 'numeric', minute: '2-digit' });
    return today ? t : `${d.toLocaleDateString(loc, { weekday: 'short', month: 'short', day: 'numeric' })} ${t}`;
  }
  // A span of minutes the way people say it: 12 min, 3 hr, 4 days (never "29957313 min").
  // Cut a long word for a small chip (a full name still shows on hover and in the ride).
  function short(t, n) { t = String(t || ''); return [...t].length > n ? [...t].slice(0, n - 1).join('') + '…' : t; }
  function spanText(m) {
    m = Math.abs(Math.round(m));
    if (m < 90) return `${m} min`;
    if (m < 36 * 60) return `${Math.round(m / 60)} hr`;
    const d = Math.round(m / 1440);
    return d > 730 ? `${Math.round(d / 365)} years` : `${d} days`;
  }
  function relTime(iso) {
    const m = Math.round((new Date(iso) - Date.now()) / 60000);
    if (Math.abs(m) < 1) return 'now';
    if (m < 0) return `<span class="late">${spanText(m)} late</span>`;
    return `in ${spanText(m)}`;
  }
  const statusBadge = (s) => `<span class="badge s-${s}">${STATUS_LABEL[s] || s}</span>`;
  // Checked in at a lobby kiosk ("I'm here, ready"), until the ride is under way.
  const lobbyBadge = (r) => (r && r.checked_in_at && ['requested', 'assigned', 'en_route'].includes(r.status) ? '<span class="badge b-ok" title="Checked in at the lobby kiosk">✓ In the lobby</span>' : '');
  const typeBadge = (t) => `<span class="badge b-${t}">${TYPE_LABEL[t] || t}</span>`;
  function toLocalInput(d) {
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  // Directions app each driver prefers (remembered on their phone).
  const NAV_APPS = { google: 'Google Maps', apple: 'Apple Maps', waze: 'Waze' };
  function navApp() {
    try { const v = localStorage.getItem('shuttle.navApp'); if (NAV_APPS[v]) return v; } catch { /* storage blocked */ }
    return 'google';
  }
  function setNavApp(v) { try { localStorage.setItem('shuttle.navApp', v); } catch { /* storage blocked */ } }
  // Turn-by-turn directions to one place, in the chosen app.
  function navUrl(p, app = navApp()) {
    const ll = p.lat != null ? `${p.lat},${p.lng}` : null;
    if (app === 'apple') return `https://maps.apple.com/?daddr=${encodeURIComponent(ll || p.address)}&dirflg=d`;
    if (app === 'waze') return ll ? `https://waze.com/ul?ll=${encodeURIComponent(ll)}&navigate=yes` : `https://waze.com/ul?q=${encodeURIComponent(p.address)}&navigate=yes`;
    return `https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=${encodeURIComponent(ll || p.address)}`;
  }
  const directionsUrl = (ride) => navUrl(ride);
  function telLink(phone) { return phone ? `tel:${phone.replace(/[^\d+]/g, '')}` : null; }

  // ---------- maps (Leaflet + OpenStreetMap) ----------
  // Map pictures come from the service a manager picked in Settings → Map (once its key is
  // saved), otherwise from OpenStreetMap. If one source keeps failing before any picture loads
  // (a wrong key, a refused request), the map moves on to the next, ending at OpenStreetMap.
  const OSM = '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors';
  const ln = (href, text) => `<a href="${href}" target="_blank" rel="noopener">${text}</a>`;
  const MAP_SERVICES = {
    mapbox: { name: 'Mapbox', tiles: (k) => `https://api.mapbox.com/styles/v1/mapbox/streets-v12/tiles/{z}/{x}/{y}?access_token=${k}`,
      opts: { maxZoom: 20, tileSize: 512, zoomOffset: -1, attribution: `&copy; ${ln('https://www.mapbox.com/about/maps/', 'Mapbox')} &copy; ${OSM} ${ln('https://www.mapbox.com/map-feedback/', '<b>Improve this map</b>')}` } },
    maptiler: { name: 'MapTiler', tiles: (k) => `https://api.maptiler.com/maps/streets-v2/{z}/{x}/{y}.png?key=${k}`,
      opts: { maxZoom: 20, tileSize: 512, zoomOffset: -1, attribution: `&copy; ${ln('https://www.maptiler.com/copyright/', 'MapTiler')} &copy; ${OSM}` } },
    stadia: { name: 'Stadia Maps', tiles: (k) => `https://tiles.stadiamaps.com/tiles/osm_bright/{z}/{x}/{y}{r}.png?api_key=${k}`,
      opts: { maxZoom: 20, attribution: `&copy; ${ln('https://stadiamaps.com/', 'Stadia Maps')} &copy; ${ln('https://openmaptiles.org/', 'OpenMapTiles')} &copy; ${OSM}` } },
    thunderforest: { name: 'Thunderforest', tiles: (k) => `https://tile.thunderforest.com/atlas/{z}/{x}/{y}{r}.png?apikey=${k}`,
      opts: { maxZoom: 22, attribution: `Maps &copy; ${ln('https://www.thunderforest.com/', 'Thunderforest')}, data &copy; ${OSM}` } },
    // Google's map pictures need a "session" first (asked once and kept on the device until it runs out).
    google: { name: 'Google', session: googleSession, tiles: (k, session) => `https://tile.googleapis.com/v1/2dtiles/{z}/{x}/{y}?session=${session}&key=${k}`,
      opts: { maxZoom: 22, attribution: 'Map data &copy; Google' } },
  };
  async function googleSession(key) {
    const store = `shuttle.gsession.${key.slice(-8)}`;
    try { const kept = JSON.parse(localStorage.getItem(store) || 'null'); if (kept && kept.expiry * 1000 > Date.now() + 3600000) return kept.session; } catch { /* storage blocked */ }
    const r = await fetch(`https://tile.googleapis.com/v1/createSession?key=${encodeURIComponent(key)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mapType: 'roadmap', language: 'en-US', region: 'US' }) });
    if (!r.ok) throw new Error(`Google answered ${r.status}`);
    const d = await r.json();
    try { localStorage.setItem(store, JSON.stringify({ session: d.session, expiry: Number(d.expiry) })); } catch { /* fine */ }
    return d.session;
  }
  function mapSources() {
    const d = document.documentElement.dataset;
    const osm = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
    // OSM pictures are fetched so the device can keep copies (see sw.js); plain images if that's refused.
    const list = [
      { url: osm, opts: { maxZoom: 19, attribution: `&copy; ${OSM}`, crossOrigin: true } },
      { url: osm, opts: { maxZoom: 19, attribution: `&copy; ${OSM}` } },
    ];
    const svc = MAP_SERVICES[d.map];
    if (svc && d.mapKey) {
      const key = encodeURIComponent(d.mapKey);
      list.unshift(svc.session
        ? { prepare: async () => svc.tiles(key, encodeURIComponent(await svc.session(d.mapKey))), opts: svc.opts }
        : { url: svc.tiles(key), opts: svc.opts });
    }
    return list;
  }
  // Settings → Map "Test": does this service send a picture with this key?
  async function testMapKey(provider, key) {
    const svc = MAP_SERVICES[provider]; if (!svc) return false;
    const k = encodeURIComponent(key);
    const url = (svc.session ? svc.tiles(k, encodeURIComponent(await svc.session(key))) : svc.tiles(k)).replace('{z}/{x}/{y}', '1/0/0').replace('{r}', '');
    return new Promise((resolve) => { const img = new Image(); img.onload = () => resolve(true); img.onerror = () => resolve(false); img.src = url; });
  }
  function makeMap(el, center, zoom = 13) {
    // Quarter steps: a service area or a set of vans fills the map instead of rounding a whole step out.
    const map = L.map(el, { scrollWheelZoom: true, zoomSnap: 0.25, zoomDelta: 0.5 }).setView([center.lat, center.lng], zoom);
    // Columns change size as the page fills in; keep the map drawn to its box.
    // Until someone moves the map, it re-fits what it was showing (map.refit) after a size change.
    let touched = false;
    map.on('dragstart zoomstart', (e) => { if (e.hard !== false && !map._fitting) touched = true; });
    map.refit = null;
    if (window.ResizeObserver) new ResizeObserver(() => { map.invalidateSize(); if (!touched && map.refit) map.refit(); }).observe(el);
    const sources = mapSources();
    let i = 0; let layer = null;
    const next = () => { if (i < sources.length - 1) { i++; use(); } };
    async function use() {
      if (layer) { map.removeLayer(layer); layer = null; }
      const src = sources[i];
      let url = src.url;
      if (src.prepare) { try { url = await src.prepare(); } catch { return next(); } }
      layer = L.tileLayer(url, src.opts).addTo(map);
      let loaded = 0; let failed = 0;
      layer.on('tileload', () => { loaded++; });
      layer.on('tileerror', () => { if (++failed >= 4 && !loaded) next(); });
    }
    use();
    return map;
  }
  function pinIcon(kind, label = '') {
    return L.divIcon({ className: '', html: `<div class="pin pin-${kind}"><span>${esc(label)}</span></div>`, iconSize: [26, 26], iconAnchor: [13, 26], popupAnchor: [0, -24] });
  }
  const carIcon = (d = {}) => L.divIcon({ className: '', html: `<div class="van">${vanSvg(vanColor(d.id), 34)}</div>`, iconSize: [34, 24], iconAnchor: [17, 12] });
  function dealerMarker(map, s, { fitArea = false } = {}) {
    // Dashed circle = the shuttle's service area (when a limit is set).
    const radius = Number(s.service_radius_mi) || 0;
    if (radius > 0) {
      const area = L.circle([Number(s.dealer_lat), Number(s.dealer_lng)], {
        radius: radius * 1609.344, color: getComputedStyle(document.documentElement).getPropertyValue('--brand').trim() || '#475569', weight: 2, dashArray: '6 6', fillOpacity: 0.04, interactive: false,
      }).addTo(map);
      // Start with the whole service area in view; rides drawn later keep it in view too.
      if (fitArea) map._area = area.getBounds();
      if (fitArea && !map.refit) {
        map.refit = () => { map._fitting = true; map.fitBounds(map._area, { padding: [20, 20], animate: false }); map._fitting = false; };
        map.refit();
      }
    }
    // The base's pin shows the business's first letter (⌂ until there's a name).
    const initial = String(document.documentElement.dataset.brandName || s.dealer_name || '').trim().charAt(0).toUpperCase() || '⌂';
    return L.marker([Number(s.dealer_lat), Number(s.dealer_lng)], { icon: pinIcon('dealer', initial), zIndexOffset: 1000 })
      .bindPopup(`<b>${esc(s.dealer_name)}</b><br>${esc(s.dealer_address)}`).addTo(map);
  }

  // Miles from the dealership, and a short note for under an address box.
  function milesFromDealer(lat, lng, s = App.settings) {
    const toRad = (d) => (d * Math.PI) / 180;
    const aLat = Number(s.dealer_lat); const aLng = Number(s.dealer_lng);
    const h = Math.sin(toRad(lat - aLat) / 2) ** 2 + Math.cos(toRad(aLat)) * Math.cos(toRad(lat)) * Math.sin(toRad(lng - aLng) / 2) ** 2;
    return 2 * 6371 * Math.asin(Math.sqrt(h)) * 0.621371;
  }
  function distanceNote(lat, lng, s = App.settings) {
    const mi = milesFromDealer(lat, lng, s); const max = Number(s.service_radius_mi) || 0;
    if (max > 0 && mi > max) {
      const admin = App.user && App.user.role === 'admin';
      if (isEs()) return { ok: false, text: `⚠️ A ${mi.toFixed(1)} millas del ${place()}. Eso está fuera del área de ${max} millas del shuttle.` };
      return { ok: false, text: `⚠️ ${mi.toFixed(1)} miles from the ${place()}. That's outside the ${max}-mile shuttle area.${admin ? ' As a manager you can still book it.' : ''}` };
    }
    if (isEs()) return { ok: true, text: `📍 Lugar marcado · a ${mi.toFixed(1)} millas del ${place()}` };
    return { ok: true, text: `📍 Spot marked · ${mi.toFixed(1)} miles from the ${place()}` };
  }

  // Shows open rides + on-duty drivers on a map layer. Returns a function to refresh.
  function ridesLayer(map) {
    const layer = L.layerGroup().addTo(map);
    let fitted = false;
    return (rides, drivers = [], { fit = true } = {}) => {
      layer.clearLayers();
      const pts = [];
      for (const r of rides) {
        if (r.lat == null) continue;
        const kind = r.rank === 1 ? 'first' : r.type;
        L.marker([r.lat, r.lng], { icon: pinIcon(kind, r.rank || '') })
          .bindPopup(`<b>${esc(r.customer_name)}</b><br>${TYPE_LABEL[r.type]} · ${fmtTime(r.scheduled_at)}<br>${esc(r.address)}<br>${STATUS_LABEL[r.status]}${r.driver_name ? ' · ' + esc(r.driver_name) : ''}`)
          .addTo(layer);
        pts.push([r.lat, r.lng]);
      }
      for (const d of drivers) {
        if (d.last_lat == null || !d.on_duty) continue;
        L.marker([d.last_lat, d.last_lng], { icon: carIcon(d), zIndexOffset: 500 })
          .bindPopup(`<b>${esc(d.name)}</b><br>${esc(d.vehicle_name || '')}<br><span class="small">seen ${fmtTime(d.last_loc_at)}</span>`).addTo(layer);
        pts.push([d.last_lat, d.last_lng]);
      }
      if (fit && !fitted && pts.length) {
        pts.push([Number(App.settings.dealer_lat), Number(App.settings.dealer_lng)]);
        map.refit = () => {
          const b = L.latLngBounds(pts); if (map._area) b.extend(map._area);
          map._fitting = true; map.fitBounds(b, { padding: [40, 40], maxZoom: 14, animate: false }); map._fitting = false;
        };
        map.refit();
        fitted = true;
      }
    };
  }

  // Address box with search + "drop a pin on the map" fallback.
  function addressPicker({ input, results, map, onPick, geocodePath = '/api/geocode' }) {
    let marker = null; let timer = null;
    function place(lat, lng, label) {
      if (marker) marker.setLatLng([lat, lng]);
      else marker = L.marker([lat, lng], { icon: pinIcon('new', '★'), draggable: true }).addTo(map)
        .on('dragend', () => { const p = marker.getLatLng(); onPick({ lat: p.lat, lng: p.lng }); });
      map.setView([lat, lng], Math.max(map.getZoom(), 14));
      onPick({ lat, lng, label });
    }
    input.addEventListener('input', () => {
      clearTimeout(timer);
      const qv = input.value.trim();
      if (qv.length < 4) { results.innerHTML = ''; return; }
      timer = setTimeout(async () => {
        try {
          const { results: list, error } = await api(`${geocodePath}?q=${encodeURIComponent(qv)}`);
          results.innerHTML = error ? `<div class="small muted">${esc(error)}</div>` : list.map((r, i) =>
            `<button type="button" class="btn-ghost btn-sm btn-block" style="justify-content:flex-start;white-space:normal;text-align:left;margin-top:.25rem" data-i="${i}">${esc(r.label)}</button>`).join('');
          $$('button', results).forEach((b) => b.onclick = () => {
            const r = list[b.dataset.i];
            input.value = r.label.split(', ').slice(0, 4).join(', ');
            results.innerHTML = '';
            place(r.lat, r.lng, r.label);
          });
        } catch { /* ignore */ }
      }, 450);
    });
    map.on('click', (e) => place(e.latlng.lat, e.latlng.lng));
    return {
      reset() { if (marker) { marker.remove(); marker = null; } results.innerHTML = ''; },
      set(lat, lng) { if (lat != null) place(lat, lng); },
    };
  }

  // ---------- share links + QR ----------
  function share({ title, url, phone, email, message }) {
    const text = message || `${title}: ${url}`;
    const sms = phone ? `sms:${phone.replace(/[^\d+]/g, '')}?&body=${encodeURIComponent(text)}` : `sms:?&body=${encodeURIComponent(text)}`;
    const mail = `mailto:${email || ''}?subject=${encodeURIComponent(title)}&body=${encodeURIComponent(text)}`;
    const qr = `/api/qr?size=480&text=${encodeURIComponent(url)}`;
    const m = modal(`
      <h2>${esc(title)}</h2>
      <p class="muted small">Send this link by text or email, or let the customer scan the QR code.</p>
      <img class="qr" src="${qr}" alt="QR code">
      <div class="linkbox"><input readonly value="${esc(url)}"><button class="btn-dark btn-sm" data-copy>Copy</button></div>
      <div class="actions">
        <a class="btn btn-blue" href="${sms}">💬 Text${phone ? ' ' + esc(phone) : ''}</a>
        <a class="btn btn-ghost" href="${mail}">✉️ Email</a>
        <a class="btn btn-ghost" href="${qr}" download="shuttle-qr.png">⬇ QR</a>
        ${navigator.share ? '<button class="btn-ghost" data-native>Share…</button>' : ''}
        <button class="btn-ghost" data-close>Close</button>
      </div>`);
    $('[data-copy]', m).onclick = async (e) => {
      try { await navigator.clipboard.writeText(url); } catch { $('input', m).select(); document.execCommand('copy'); }
      e.target.textContent = 'Copied!';
    };
    const nat = $('[data-native]', m);
    if (nat) nat.onclick = () => navigator.share({ title, text: message || title, url }).catch(() => {});
  }

  // Asks for a cancel reason, then cancels the ride. Resolves true if it was cancelled.
  const CANCEL_REASONS = ['Customer no-show', 'Customer cancelled', 'Customer found another ride',
    "Can't find the address / customer", 'Shuttle or vehicle problem', 'Duplicate ride', 'Other'];
  function cancelRide(ride) {
    return new Promise((resolve) => {
      const m = modal(`
        <h2>Cancel ride for ${esc(ride.customer_name)}?</h2>
        <p class="muted small">${TYPE_LABEL[ride.type]} · ${fmtTime(ride.scheduled_at)} · ${esc(ride.address)}</p>
        <form>
          <label>Reason *</label>
          <div class="reasons">${CANCEL_REASONS.map((r, i) => `<label class="check"><input type="radio" name="pick" value="${esc(r)}" ${i === 0 ? 'required' : ''}> ${esc(r)}</label>`).join('')}</div>
          <label>Details <span class="muted">(required for “Other”)</span></label>
          <textarea name="details" maxlength="400" placeholder="e.g. Waited 10 min, called twice, no answer"></textarea>
          <div class="msg"></div>
          <div class="actions"><button class="btn-dark">Cancel ride</button><button type="button" class="btn-ghost" data-close>Keep ride</button></div>
        </form>`);
      const form = $('form', m);
      const done = (v) => { resolve(v); m.close(); };
      m.addEventListener('close', () => resolve(false)); // closed without cancelling (also by Escape)
      form.onsubmit = async (e) => {
        e.preventDefault();
        const pick = form.elements.pick.value;
        const details = form.elements.details.value.trim();
        if (pick === 'Other' && details.length < 3) return flash($('.msg', m), 'Please describe the reason.');
        const reason = details ? (pick === 'Other' ? details : `${pick}: ${details}`) : pick;
        try { await api(`/api/rides/${ride.id}`, { method: 'PATCH', body: { status: 'cancelled', cancel_reason: reason } }); done(true); }
        catch (err) { flash($('.msg', m), err.message); }
      };
    });
  }

  // "Rideshare instead": the van is full or it's after hours, so the desk books an Uber, Lyft or taxi.
  // The ride is marked done (sent by rideshare) with the fare, so Reports can compare costs.

  // ---------- help between locations (a group's front desks) ----------
  // Other locations asking this one to take a ride show in a bar at the top of the desk pages; the
  // ride cards offer "Ask another location" when one has said yes to helping. Checked every 20 s.
  const groupHelp = { targets: [], out: {}, incoming: [], on: false, sig: '' };
  const deskRole = () => { const u = App.user; return !!u && (u.can || [u.role]).some((r) => r === 'advisor' || r === 'admin'); };
  async function helpSync(onChange) {
    const d = await api('/api/group/help');
    groupHelp.targets = d.targets || []; groupHelp.on = !!d.on;
    groupHelp.incoming = (d.incoming || []).filter((h) => h.status === 'asked');
    groupHelp.out = {};
    for (const h of (d.outgoing || []).slice().reverse()) groupHelp.out[h.from_ride] = h; // newest wins
    const sig = JSON.stringify([groupHelp.targets.map((t) => t.slug), groupHelp.incoming.map((h) => h.id), (d.outgoing || []).map((h) => `${h.id}${h.status}`)]);
    paintHelpBar();
    if (groupHelp.sig && sig !== groupHelp.sig && onChange) onChange();
    groupHelp.sig = sig;
  }
  function paintHelpBar() {
    let bar = document.getElementById('helpBar');
    if (!groupHelp.incoming.length) { if (bar) bar.remove(); return; }
    if (!bar) { bar = document.createElement('section'); bar.id = 'helpBar'; bar.className = 'help-bar'; bar.setAttribute('aria-live', 'polite'); (document.querySelector('main') || document.body).prepend(bar); }
    bar.innerHTML = `<h2>🤝 <span>Another location is asking for help</span></h2>${groupHelp.incoming.map((h) => `
      <div class="help-ask" data-help="${h.id}">
        <div><b translate="no">${esc(h.from.name)}</b>: ${TYPE_LABEL[h.ride.type] || ''} · ${fmtTime(h.ride.scheduled_at)} · <span translate="no">${esc(h.ride.first_name || '')}</span>${h.ride.area ? ` · <span translate="no">${esc(h.ride.area)}</span>` : ''} · ${h.ride.passengers} pax${h.ride.accessible ? ' · ♿' : ''}${h.ride.priority === 'urgent' ? ' <span class="badge b-urgent">Urgent</span>' : ''}
          ${h.note ? `<div class="small">“<span translate="no">${esc(h.note)}</span>” <span class="muted">${h.asked_by ? `— <span translate="no">${esc(h.asked_by)}</span>` : ''}</span></div>` : ''}</div>
        <div class="actions" style="margin:0">${groupHelp.on ? '<button type="button" class="btn-sm" data-help-take>Take this ride</button>' : '<span class="small muted">Turn on helping in Settings → Locations to take it.</span>'}<button type="button" class="btn-sm btn-ghost" data-help-no>No thanks</button></div>
      </div>`).join('')}<div class="msg"></div>`;
    bar.onclick = async (e) => {
      const btn = e.target.closest('button'); if (!btn) return;
      const id = btn.closest('[data-help]').dataset.help; btn.disabled = true;
      try {
        if (btn.hasAttribute('data-help-take')) await api(`/api/group/help/${id}/take`, { body: {} });
        else {
          const why = prompt(document.documentElement.lang === 'es' ? 'Motivo (opcional)' : 'Why not? (optional)', '');
          if (why === null) { btn.disabled = false; return; }
          await api(`/api/group/help/${id}/decline`, { body: { note: why } });
        }
        groupHelp.sig = 'x'; await helpSync(groupHelp.onChange);
      } catch (err) { btn.disabled = false; flash($('.msg', bar), err.message); }
    };
  }
  function askHelp(ride) {
    return new Promise((resolve) => {
      const t = groupHelp.targets;
      const m = modal(`
        <h2>🤝 <span>Ask another location</span></h2>
        <p class="muted small">${TYPE_LABEL[ride.type]} · ${fmtTime(ride.scheduled_at)} · ${esc(ride.address)}</p>
        <p class="small">If they say yes, the ride moves to their board and their driver takes it. Your ride closes, and the customer’s tracking link sends them to theirs. Until then nothing changes here.</p>
        <form>
          <label>Ask</label><select name="to">${t.map((x) => `<option value="${esc(x.slug)}" translate="no">${esc(x.name)}</option>`).join('')}</select>
          <label>Note <span class="muted">(optional)</span></label><input name="note" maxlength="200" placeholder="e.g. Both our vans are out">
          <div class="msg"></div>
          <div class="actions"><button class="btn-dark">Ask for help</button><button type="button" class="btn-ghost" data-close>Cancel</button></div>
        </form>`);
      const form = $('form', m);
      m.addEventListener('close', () => resolve(false));
      form.onsubmit = async (e) => {
        e.preventDefault();
        try { await api('/api/group/help', { body: { ride_id: ride.id, to: form.elements.to.value, note: form.elements.note.value } }); await helpSync().catch(() => {}); resolve(true); m.close(); }
        catch (err) { flash($('.msg', m), err.message); }
      };
    });
  }
  async function withdrawHelp(id) { await api(`/api/group/help/${id}/withdraw`, { body: {} }); await helpSync().catch(() => {}); }

  function rideshareRide(ride) {
    return new Promise((resolve) => {
      const m = modal(`
        <h2>Send ${esc(ride.customer_name.split(' ')[0])} by rideshare?</h2>
        <p class="muted small">${TYPE_LABEL[ride.type]} · ${fmtTime(ride.scheduled_at)} · ${esc(ride.address)}</p>
        <p class="small">Book it in your Uber, Lyft or taxi account as usual, then mark it here. The ride comes off the shuttle's list${ride.driver_name ? ` and ${esc(ride.driver_name.split(' ')[0])} is told` : ''}.</p>
        <form>
          <label>Went by *</label>
          <div class="chips" role="radiogroup">${[['uber', 'Uber'], ['lyft', 'Lyft'], ['taxi', 'Taxi'], ['other', 'Other']].map(([k, l], i) => `<label class="check" style="margin-right:.8rem"><input type="radio" name="service" value="${k}" ${i === 0 ? 'checked' : ''}> ${l}</label>`).join('')}</div>
          <label>Fare ($) <span class="muted">(add it later if you don't have it yet)</span></label>
          <input name="cost" type="number" min="0" max="1000" step="0.01" inputmode="decimal" placeholder="e.g. 18.50">
          <label>Note <span class="muted">(optional)</span></label><input name="note" maxlength="200" placeholder="e.g. Van full at 8 AM">
          <div class="msg"></div>
          <div class="actions"><button class="btn-dark">Mark as sent</button><button type="button" class="btn-ghost" data-close>Keep on the shuttle</button></div>
        </form>`);
      const form = $('form', m);
      m.addEventListener('close', () => resolve(false));
      form.onsubmit = async (e) => {
        e.preventDefault();
        try { await api(`/api/rides/${ride.id}/rideshare`, { body: { service: form.elements.service.value, cost: form.elements.cost.value, note: form.elements.note.value } }); resolve(true); m.close(); }
        catch (err) { flash($('.msg', m), err.message); }
      };
    });
  }
  function rideshareFare(ride) {
    return new Promise((resolve) => {
      const m = modal(`<h2>Rideshare fare</h2><p class="muted small">${esc(ride.customer_name)} · ${fmtTime(ride.scheduled_at)}</p>
        <form><label>Fare ($)</label><input name="cost" type="number" min="0" max="1000" step="0.01" inputmode="decimal" value="${ride.rideshare_cost ?? ''}">
        <div class="msg"></div><div class="actions"><button>Save</button><button type="button" class="btn-ghost" data-close>Cancel</button></div></form>`);
      const form = $('form', m);
      m.addEventListener('close', () => resolve(false));
      form.onsubmit = async (e) => {
        e.preventDefault();
        try { await api(`/api/rides/${ride.id}/rideshare`, { method: 'PATCH', body: { cost: form.elements.cost.value } }); resolve(true); m.close(); }
        catch (err) { flash($('.msg', m), err.message); }
      };
    });
  }
  // The driver's photos on a ride.
  async function ridePhotos(ride) {
    let list = []; try { list = (await api(`/api/rides/${ride.id}/photos`)).photos; } catch (err) { return alert(err.message); }
    modal(`<h2>Photos: ${esc(ride.customer_name)}</h2><p class="muted small">${TYPE_LABEL[ride.type]} · ${fmtTime(ride.scheduled_at)}</p>
      <div class="ride-photos">${list.map((p) => `<a href="/api/ride-photos/${p.id}" target="_blank" rel="noopener"><img src="/api/ride-photos/${p.id}" alt="Photo from the driver" loading="lazy"><span class="small muted">${fmtTime(p.created_at)}</span></a>`).join('') || '<div class="empty">No photos.</div>'}</div>
      <div class="actions"><button data-close>Close</button></div>`);
  }

  function cancelNote(r) {
    if (r.status !== 'cancelled' || !r.cancel_reason) return '';
    return `<div class="cancel-note">❌ Cancelled${r.cancelled_by_name ? ' by ' + esc(r.cancelled_by_name) : ''}${r.cancelled_at ? ' at ' + fmtTime(r.cancelled_at) : ''}: ${esc(r.cancel_reason)}</div>`;
  }

  function rideMessage(ride) {
    const dealer = App.settings?.dealer_name || `the ${place()}`;
    const what = ride.type === 'pickup' ? 'shuttle pick up' : 'shuttle ride';
    return `Hi ${ride.customer_name.split(' ')[0]}, your ${dealer} ${what} is scheduled for ${fmtTime(ride.scheduled_at)}. Track your driver here: ${ride.track_url}`;
  }

  // "Show: All / Pick ups / Drop offs" buttons. Remembers the choice on this device.
  // apply(list) updates the counts and returns the rides to show.
  function typeChips(el, storageKey, onChange) {
    let value = 'all';
    try { value = localStorage.getItem(storageKey) || 'all'; } catch { /* storage blocked */ }
    if (!['all', 'pickup', 'dropoff'].includes(value)) value = 'all';
    el.classList.add('chips'); el.setAttribute('role', 'group'); el.setAttribute('aria-label', 'Show ride type');
    el.innerHTML = '<span class="small muted">Show:</span>' + [['all', 'All'], ['pickup', '⬆ Pick ups'], ['dropoff', '⬇ Drop offs']]
      .map(([k, l]) => `<button type="button" data-type="${k}">${l} <span data-count="${k}"></span></button>`).join('');
    const paint = () => $$('[data-type]', el).forEach((b) => b.classList.toggle('active', b.dataset.type === value));
    paint();
    el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-type]'); if (!b) return;
      value = b.dataset.type; paint();
      try { localStorage.setItem(storageKey, value); } catch { /* storage blocked */ }
      onChange(value);
    });
    return {
      get value() { return value; },
      apply(list) {
        for (const t of ['all', 'pickup', 'dropoff']) $(`[data-count="${t}"]`, el).textContent = `(${list.filter((x) => t === 'all' || x.type === t).length})`;
        return value === 'all' ? list : list.filter((x) => x.type === value);
      },
    };
  }

  // ---------- live driver map ----------
  // Each driver keeps one color everywhere: their van on every map, their route line and their
  // row on the drivers board.
  const VAN_COLORS = ['#f59e0b', '#8b5cf6', '#16a34a', '#3b82f6', '#ec4899', '#14b8a6', '#ef4444', '#84cc16'];
  const vanColor = (id) => VAN_COLORS[Math.abs(Number(id) || 0) % VAN_COLORS.length];
  const vanSvg = (color, w = 24, label = '') => `<svg class="van-svg" width="${w}" height="${Math.round(w * 2 / 3)}" viewBox="0 0 24 16" ${label ? `role="img" aria-label="${esc(label)}"` : 'aria-hidden="true"'}><path d="M1 3a2 2 0 0 1 2-2h12l6 5h1a1 1 0 0 1 1 1v5H1z" fill="${color}" stroke="rgba(0,0,0,.35)" stroke-width=".6"></path><path d="M15 2.5V6h4.5" stroke="rgba(0,0,0,.55)" stroke-width="1.3" fill="none"></path><circle cx="6.5" cy="13" r="2.3" fill="#11151b" stroke="${color}" stroke-width="1.4"></circle><circle cx="17.5" cy="13" r="2.3" fill="#11151b" stroke="${color}" stroke-width="1.4"></circle></svg>`;
  // Van icon with the driver's name and an arrow for the direction they're heading.
  // Greyed out when the phone hasn't reported in for 2 minutes.
  function vanIcon(d, stale) {
    const arrow = d.heading != null && (d.speed == null || d.speed > 0.8)
      ? `<span class="van-arrow" style="transform:rotate(${Math.round(d.heading)}deg)">▲</span>` : '';
    return L.divIcon({ className: '', iconSize: [40, 30], iconAnchor: [20, 15], popupAnchor: [0, -14],
      html: `<div class="van ${stale ? 'van-stale' : ''}">${arrow}${vanSvg(vanColor(d.id), 38)}<span class="van-name">${esc((d.name || '').split(' ')[0])}</span></div>` });
  }
  const ago = (iso) => {
    const s = Math.max(0, Math.round((Date.now() - new Date(iso)) / 1000));
    return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : fmtTime(iso);
  };
  // Glide a marker to its new spot instead of jumping.
  function glide(marker, to, ms = 1200) {
    const from = marker.getLatLng(); const t0 = performance.now();
    if (marker._glide) cancelAnimationFrame(marker._glide);
    const step = (t) => {
      const k = Math.min(1, (t - t0) / ms);
      marker.setLatLng([from.lat + (to[0] - from.lat) * k, from.lng + (to[1] - from.lng) * k]);
      if (k < 1) marker._glide = requestAnimationFrame(step);
    };
    marker._glide = requestAnimationFrame(step);
  }
  // Keeps on-duty drivers (and their planned routes) up to date on a map, every few seconds.
  function liveDrivers(map, { exclude = null, routes = true, every = 5000, onUpdate = null } = {}) {
    const markers = new Map(); const lines = new Map(); let latest = [];
    let lastTick = 0;
    async function tick() {
      lastTick = Date.now();
      const { drivers } = await api('/api/drivers/live');
      latest = drivers;
      const seen = new Set();
      drivers.forEach((d, i) => {
        if (d.id === exclude) return;
        if (d.lat != null) {
          seen.add(d.id);
          const stale = !d.at || Date.now() - new Date(d.at) > 120000;
          const popup = `<b>${esc(d.name)}</b>${d.vehicle_name ? `<br>${esc(d.vehicle_name)}` : ''}<br><span class="small">${stale ? '⚠️ ' : ''}location ${d.at ? ago(d.at) : 'unknown'}${d.speed != null && !stale ? ` · ${Math.round(d.speed * 2.237)} mph` : ''}${d.battery ? ` · 🔋 ${esc(String(d.battery).replace('+', '% charging'))}${String(d.battery).endsWith('+') ? '' : '%'}` : ''}</span>${d.route ? `<br><span class="small">${d.route.stops.filter((x) => x.ride_id).length} stop(s) planned · back about ${fmtTime(d.route.finish_at)}</span>` : ''}`;
          let m = markers.get(d.id);
          if (!m) { m = L.marker([d.lat, d.lng], { icon: vanIcon(d, stale), zIndexOffset: 600 }).bindPopup(popup).addTo(map); markers.set(d.id, m); }
          else { m.setIcon(vanIcon(d, stale)); m.setPopupContent(popup); glide(m, [d.lat, d.lng]); }
        }
        const old = lines.get(d.id);
        if (old) { old.remove(); lines.delete(d.id); }
        if (routes && d.route && d.route.path && d.route.path.length > 1) {
          const color = vanColor(d.id);
          lines.set(d.id, L.polyline(d.route.path, { color, weight: 4, opacity: 0.55, dashArray: d.route.source === 'roads' ? null : '6 8' })
            .bindPopup(`<b>${esc(d.name)}'s route</b><br>${d.route.stops.map((x, n) => `${n + 1}. ${esc(x.label)} · ${fmtTime(x.eta)}`).join('<br>')}`).addTo(map));
        }
      });
      for (const [id, m] of markers) if (!seen.has(id)) { m.remove(); markers.delete(id); }
      for (const [id, l] of lines) if (!drivers.some((d) => d.id === id && d.route)) { l.remove(); lines.delete(id); }
      if (onUpdate) onUpdate(drivers);
    }
    // While instant updates are on, vans move when the server says so; the regular check is
    // only a backup (every 15 s), which keeps traffic low with many people on the site.
    poll(() => (liveState.connected && Date.now() - lastTick < 15000 ? null : tick()), every);
    return { get drivers() { return latest; }, refresh: () => tick().catch(() => {}), points: () => [...markers.values()].map((m) => m.getLatLng()) };
  }

  // ---------- Map mode (computers only) ----------
  // The page's live map fills the window and its cards float over it as panels that can be
  // dragged anywhere or folded, so they never hide a van. Where each panel sits, and whether
  // map mode was on, is remembered on this computer (per page).
  //   button   - the "Map mode" button (shown only on wide screens)
  //   mapCard  - the card holding the map;  getMap() - its Leaflet map (may be made lazily)
  //   panels   - [{ el, id, title, side: 'left'|'right', top }]
  function mapMode({ key, button, mapCard, getMap, panels, before = () => {} }) {
    const store = `shuttle.mapmode.${key}`;
    const wide = matchMedia('(min-width: 1100px)');
    const load = () => { try { return JSON.parse(localStorage.getItem(store) || '{}') || {}; } catch { return {}; } };
    const save = (s) => { try { localStorage.setItem(store, JSON.stringify(s)); } catch { /* storage blocked */ } };
    let state = load(); let on = false; let bar = null;
    const home = (p, i) => ({ side: p.side || (i % 2 ? 'right' : 'left'), h: 16, top: p.top != null ? p.top : 76 + Math.floor(i / 2) * 340, folded: false });
    const pos = (p, i) => ({ ...home(p, i), ...((state.panels || {})[p.id] || {}) });
    const place = (el, s) => { el.style.left = s.side === 'left' ? `${Math.round(s.h)}px` : ''; el.style.right = s.side === 'right' ? `${Math.round(s.h)}px` : ''; el.style.top = `${Math.round(s.top)}px`; el.classList.toggle('mm-folded', !!s.folded); };
    function remember(id, s) { state = { ...state, panels: { ...(state.panels || {}), [id]: s } }; save(state); }
    function head(p, i) {
      const h = document.createElement('div'); h.className = 'mm-head';
      h.innerHTML = `<button type="button" class="mm-grip" aria-label="Move the ${esc(p.title)} panel" title="Drag to move"><svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg></button><b>${esc(p.title)}</b><button type="button" class="mm-fold"></button>`;
      const fold = h.querySelector('.mm-fold');
      const paintFold = () => { const f = p.el.classList.contains('mm-folded'); fold.textContent = f ? 'Open' : 'Fold'; fold.setAttribute('aria-expanded', String(!f)); };
      fold.onclick = () => { const s = { ...pos(p, i), folded: !p.el.classList.contains('mm-folded') }; place(p.el, s); remember(p.id, s); paintFold(); };
      const grip = h.querySelector('.mm-grip');
      grip.addEventListener('pointerdown', (e) => {
        const start = pos(p, i); const x0 = e.clientX; const y0 = e.clientY; grip.setPointerCapture(e.pointerId);
        const move = (ev) => {
          const dx = ev.clientX - x0; const dy = ev.clientY - y0;
          const s = { ...start, h: Math.max(0, Math.min(innerWidth - 120, start.h + (start.side === 'left' ? dx : -dx))), top: Math.max(56, Math.min(innerHeight - 48, start.top + dy)) };
          place(p.el, s); p._drag = s;
        };
        const up = () => { grip.removeEventListener('pointermove', move); grip.removeEventListener('pointerup', up); grip.removeEventListener('pointercancel', up); if (p._drag) remember(p.id, p._drag); p._drag = null; };
        grip.addEventListener('pointermove', move); grip.addEventListener('pointerup', up); grip.addEventListener('pointercancel', up);
      });
      // Keyboard: arrow keys move a panel too.
      grip.addEventListener('keydown', (e) => {
        const d = { ArrowLeft: [-20, 0], ArrowRight: [20, 0], ArrowUp: [0, -20], ArrowDown: [0, 20] }[e.key]; if (!d) return;
        e.preventDefault(); const s = pos(p, i); const n = { ...s, h: Math.max(0, s.h + (s.side === 'left' ? d[0] : -d[0])), top: Math.max(56, s.top + d[1]) }; place(p.el, n); remember(p.id, n);
      });
      p.el.prepend(h); paintFold();
    }
    function refit() { const m = getMap(); if (m) setTimeout(() => { m.invalidateSize(); if (m.refit) m.refit(); }, 60); }
    function enter() {
      if (on || !wide.matches) return; on = true; before();
      document.body.classList.add('mapmode'); mapCard.classList.add('mm-map');
      panels.forEach((p, i) => { if (!p.el || p.el.hidden) return; p.el.classList.add('mm-panel'); head(p, i); place(p.el, pos(p, i)); });
      bar = document.createElement('div'); bar.className = 'mm-bar';
      bar.innerHTML = `<span class="mm-brand">${esc(document.documentElement.dataset.brandName || (App.settings && App.settings.dealer_name) || '')}</span><span class="mm-live"><i></i>Live</span>
        <span class="mm-spacer"></span><button type="button" data-mm-reset>Reset panels</button><button type="button" data-mm-exit>Exit map mode</button>`;
      bar.querySelector('[data-mm-exit]').onclick = () => leave(true);
      bar.querySelector('[data-mm-reset]').onclick = () => { state = { ...state, panels: {} }; save(state); panels.forEach((p, i) => { if (p.el.classList.contains('mm-panel')) { place(p.el, home(p, i)); const f = p.el.querySelector('.mm-fold'); if (f) { f.textContent = 'Fold'; f.setAttribute('aria-expanded', 'true'); } } }); };
      document.body.appendChild(bar);
      state = { ...state, on: true }; save(state); button.setAttribute('aria-pressed', 'true'); refit();
    }
    function leave(remember = true) {
      if (!on) return; on = false;
      document.body.classList.remove('mapmode'); mapCard.classList.remove('mm-map');
      panels.forEach((p) => { if (!p.el) return; p.el.classList.remove('mm-panel', 'mm-folded'); p.el.style.left = p.el.style.right = p.el.style.top = ''; const h = p.el.querySelector(':scope > .mm-head'); if (h) h.remove(); });
      if (bar) { bar.remove(); bar = null; }
      if (remember) { state = { ...state, on: false }; save(state); }
      button.setAttribute('aria-pressed', 'false'); refit();
    }
    button.onclick = () => (on ? leave(true) : enter());
    button.setAttribute('aria-pressed', 'false');
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && on && !document.querySelector('.modal-back')) leave(true); });
    wide.addEventListener('change', () => { if (!wide.matches) leave(false); else if (state.on) enter(); });
    if (state.on && wide.matches) setTimeout(enter, 0);
    return { enter, leave, get on() { return on; } };
  }

  // Google Maps directions through several stops (it takes up to 10 points from a phone).
  function routeUrl(stops) {
    const pts = stops.slice(0, 10).map((x) => `${x.lat},${x.lng}`);
    const dest = pts.pop();
    return `https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=${encodeURIComponent(dest)}${pts.length ? `&waypoints=${encodeURIComponent(pts.join('|'))}` : ''}`;
  }

  // ---------- step-by-step forms ----------
  // A form split into <section data-step="name" data-title="Title"> parts, shown one at a time
  // with a progress bar and Back / Next. Required fields are checked before moving on;
  // opts.check[name]() can return a message to stop on that step. The last step shows the
  // submit button. Buttons with data-next (e.g. a big choice) move on by themselves.
  function stepper(form, opts = {}) {
    const steps = $$('[data-step]', form);
    const bar = $('[data-progress]', form);
    const back = $('[data-back]', form); const next = $('[data-next]', form); const submit = $('[data-submit]', form);
    let at = 0; let reached = 0;
    function paint(quiet = false) {
      steps.forEach((s, i) => { s.hidden = i !== at; });
      if (bar) {
        bar.innerHTML = steps.map((s, i) => `<button type="button" class="pstep ${i === at ? 'now' : i < at ? 'done' : ''}" data-goto="${i}" ${i > reached ? 'disabled' : ''}
          aria-current="${i === at ? 'step' : 'false'}"><i>${i < at ? '✓' : i + 1}</i><span>${esc(s.dataset.title || '')}</span></button>`).join('');
      }
      if (back) back.hidden = at === 0;
      if (next) next.hidden = at === steps.length - 1 || steps[at].hasAttribute('data-auto');
      if (submit) submit.hidden = at !== steps.length - 1;
      if (opts.onShow) opts.onShow(steps[at].dataset.step, at);
      const first = steps[at].querySelector('input:not([type=hidden]):not([type=radio]):not([type=checkbox]), textarea, select');
      if (quiet) return; // only the words changed (e.g. a new language): don't move the page
      if (first && !opts.noFocus) setTimeout(() => first.focus({ preventScroll: true }), 30);
      (opts.scrollTo || form).scrollIntoView?.({ block: 'nearest' });
    }
    function valid() {
      for (const el of steps[at].querySelectorAll('input, textarea, select')) {
        // The browser shows its own note on the field; clear ours so an old one doesn't confuse.
        if (el.willValidate && !el.checkValidity()) { if (opts.msg) flash(opts.msg, ''); el.reportValidity(); return false; }
      }
      const msg = opts.check?.[steps[at].dataset.step]?.();
      if (msg) { flash(opts.msg || null, msg); return false; }
      if (opts.msg) flash(opts.msg, '');
      return true;
    }
    function go(i) { at = Math.max(0, Math.min(steps.length - 1, i)); reached = Math.max(reached, at); paint(); }
    const forward = () => { if (valid()) go(at + 1); };
    if (next) next.onclick = forward;
    if (back) back.onclick = () => go(at - 1);
    if (bar) bar.addEventListener('click', (e) => { const b = e.target.closest('[data-goto]'); if (b && !b.disabled) go(Number(b.dataset.goto)); });
    form.addEventListener('click', (e) => { if (e.target.closest('[data-next-on-click]')) setTimeout(forward, 0); });
    // Enter moves to the next step instead of sending the form early.
    form.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'BUTTON' || at === steps.length - 1) return;
      if (e.target.closest('[data-results]')) return;
      e.preventDefault(); forward();
    });
    paint();
    return { go, next: forward, repaint: () => paint(true), reset() { reached = 0; go(0); }, get step() { return steps[at].dataset.step; }, valid };
  }

  // ---------- Easter egg ----------
  // Every Tuesday at noon (dealership time) it rains tacos for 10 seconds on every open page.
  // Admins can turn it off in Settings → Easter egg.
  let raining = false;
  function tacoRain(seconds = 10) {
    if (raining) return; raining = true;
    const calm = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    const sky = document.createElement('div');
    sky.className = 'taco-sky'; sky.setAttribute('aria-hidden', 'true');
    const toast = document.createElement('div');
    toast.className = 'taco-toast'; toast.setAttribute('role', 'status');
    toast.textContent = '🌮 It\'s Taco Tuesday! 🌮';
    document.body.append(sky, toast);
    const until = Date.now() + seconds * 1000;
    const drop = () => {
      const t = document.createElement('span');
      t.className = 'taco'; t.textContent = '🌮';
      const size = 22 + Math.random() * 34; const fall = 2.4 + Math.random() * 2.6;
      t.style.cssText = `left:${Math.random() * 100}vw;font-size:${size}px;animation-duration:${fall}s;--spin:${(Math.random() < 0.5 ? -1 : 1) * (180 + Math.random() * 540)}deg;--drift:${(Math.random() - 0.5) * 120}px`;
      sky.appendChild(t);
      setTimeout(() => t.remove(), fall * 1000 + 100);
    };
    const timer = calm ? null : setInterval(() => { if (Date.now() < until) { drop(); if (Math.random() < 0.6) drop(); } }, 110);
    setTimeout(() => {
      clearInterval(timer); toast.classList.add('bye');
      setTimeout(() => { sky.remove(); toast.remove(); raining = false; }, 5200);
    }, seconds * 1000);
  }
  // ---------- More easter eggs (each switched on in Settings → Easter eggs) ----------
  // Seasons and holidays: a short shower of emoji the first time someone opens a page that day.
  // Weather: the same, when it's snowing, raining, stormy, very hot or very cold at your place.
  // Surprises: a van that drives past now and then, a party for ride milestones, and a few secrets.
  function emojiRain(emojis, text, seconds = 6) {
    if (raining) return; raining = true;
    const calm = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    const sky = document.createElement('div'); sky.className = 'taco-sky'; sky.setAttribute('aria-hidden', 'true');
    const toast = document.createElement('div'); toast.className = 'taco-toast fun-toast'; toast.setAttribute('role', 'status'); toast.textContent = text;
    document.body.append(sky, toast);
    const until = Date.now() + seconds * 1000;
    const drop = () => {
      const t = document.createElement('span'); t.className = 'taco'; t.textContent = emojis[Math.floor(Math.random() * emojis.length)];
      const size = 18 + Math.random() * 30; const fall = 2.6 + Math.random() * 3;
      t.style.cssText = `left:${Math.random() * 100}vw;font-size:${size}px;animation-duration:${fall}s;--spin:${(Math.random() < 0.5 ? -1 : 1) * (90 + Math.random() * 360)}deg;--drift:${(Math.random() - 0.5) * 140}px`;
      sky.appendChild(t); setTimeout(() => t.remove(), fall * 1000 + 100);
    };
    const timer = calm ? null : setInterval(() => { if (Date.now() < until) drop(); }, 140);
    setTimeout(() => { clearInterval(timer); toast.classList.add('bye'); setTimeout(() => { sky.remove(); toast.remove(); raining = false; }, 5200); }, seconds * 1000);
  }
  function vanDriveBy(n = 1) {
    if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    for (let i = 0; i < n; i++) {
      const v = document.createElement('div'); v.className = 'fun-van'; v.setAttribute('aria-hidden', 'true'); v.textContent = '🚐';
      v.style.animationDelay = `${i * 0.7}s`; v.style.bottom = `${8 + (i % 3) * 22}px`;
      document.body.appendChild(v); setTimeout(() => v.remove(), 9000 + i * 700);
    }
  }
  const FUN_SEASONS = { '03-20': [['🌸', '🌷', '🌱'], 'Spring is here 🌸'], '06-21': [['☀️', '😎', '🌻'], 'Hello, summer ☀️'], '09-22': [['🍂', '🍁'], 'Hello, fall 🍂'], '12-21': [['❄️', '⛄'], 'Winter is here ❄️'] };
  function funHoliday(y, md) {
    const nthDay = (m, wd, n) => { const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay(); return `${String(m).padStart(2, '0')}-${String(1 + ((wd - first + 7) % 7) + (n - 1) * 7).padStart(2, '0')}`; };
    const list = { '01-01': [['🎉', '🥳', '✨'], 'Happy New Year! 🎉'], '02-14': [['💝', '💖', '🌹'], 'Happy Valentine’s Day 💝'], '03-17': [['☘️', '🍀'], 'Happy St. Patrick’s Day ☘️'],
      '04-22': [['🌎', '🌱', '🌳'], 'Happy Earth Day 🌎'], '07-04': [['🎆', '🎇', '⭐'], 'Happy Fourth of July 🎆'], '10-31': [['🎃', '👻', '🦇'], 'Happy Halloween 🎃'],
      '12-24': [['🎄', '🎁', '⭐'], 'Happy holidays 🎄'], '12-25': [['🎄', '🎁', '❄️'], 'Merry Christmas 🎄'], '12-31': [['🎉', '🥂', '✨'], 'Happy New Year’s Eve 🥂'] };
    list[nthDay(11, 4, 4)] = [['🦃', '🥧', '🍂'], 'Happy Thanksgiving 🦃'];
    return list[md] || null;
  }
  const FUN_WEATHER = { snow: [['❄️', '🌨️'], 'It’s snowing at your place. Drive safe out there ❄️'], rain: [['💧', '☔'], 'Rain at your place. Take it slow ☔'],
    storm: [['⚡', '🌧️'], 'Storms at your place. Stay safe ⚡'], hot: [['☀️', '🥵'], 'It’s hot out there. Drink some water ☀️'], cold: [['🥶', '❄️'], 'It’s freezing out there. Bundle up 🥶'] };
  // Once a day (or a half day for weather) on this device.
  function onceHere(key) { try { if (localStorage.getItem(`shuttle.fun.${key}`)) return false; localStorage.setItem(`shuttle.fun.${key}`, '1'); return true; } catch { return false; } }
  function localParts() {
    const tzName = document.documentElement.dataset.tz || undefined;
    let p; try { p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tzName, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map((x) => [x.type, x.value])); }
    catch { p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map((x) => [x.type, x.value])); }
    return { y: Number(p.year), md: `${p.month}-${p.day}`, day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
  }
  let funStarted = false;
  function startFun(settings) {
    if (funStarted) return; funStarted = true;
    const on = new Set(String((settings && settings.fun_extras) || '').split(',').filter(Boolean));
    if (!on.size) return;
    const t = localParts();
    const queue = [];
    if (on.has('holidays')) { const h = funHoliday(t.y, t.md); if (h && onceHere(`h-${t.day}`)) queue.push(() => emojiRain(h[0], h[1])); }
    if (on.has('seasons') && FUN_SEASONS[t.md] && onceHere(`s-${t.day}`)) queue.push(() => emojiRain(FUN_SEASONS[t.md][0], FUN_SEASONS[t.md][1]));
    if (on.has('weather')) {
      api('/api/fun/weather').then(({ weather }) => {
        if (!weather || !FUN_WEATHER[weather.kind]) return;
        if (!onceHere(`w-${weather.kind}-${t.day}-${t.hour < 12 ? 'am' : 'pm'}`)) return;
        const w = FUN_WEATHER[weather.kind]; setTimeout(() => emojiRain(w[0], w[1]), queue.length ? 12000 : 1500);
      }).catch(() => {});
    }
    queue.forEach((fn, i) => setTimeout(fn, 1500 + i * 12000));
    if (on.has('surprises')) {
      // Now and then a van drives past the bottom of the page.
      if (Math.random() < 1 / 40) setTimeout(() => vanDriveBy(1), 4000 + Math.random() * 20000);
      // ↑ ↑ ↓ ↓ ← → ← → B A: a van parade.
      const code = ['ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ArrowLeft', 'ArrowRight', 'b', 'a']; let at = 0;
      document.addEventListener('keydown', (e) => { at = e.key === code[at] || e.key.toLowerCase() === code[at] ? at + 1 : (e.key === code[0] ? 1 : 0); if (at === code.length) { at = 0; vanDriveBy(6); } });
      // Type "vroom" (not in a box): a van parade too.
      let typed = '';
      document.addEventListener('keydown', (e) => { if (e.target.closest && e.target.closest('input, textarea, select, [contenteditable]')) return; typed = (typed + (e.key.length === 1 ? e.key.toLowerCase() : '')).slice(-5); if (typed === 'vroom') { typed = ''; vanDriveBy(5); } });
      // Press and hold the logo for 2 seconds: confetti (and the logo link doesn't open).
      let holdTimer = null; let held = false;
      document.addEventListener('pointerdown', (e) => { if (!e.target.closest('header .brand')) return; held = false; holdTimer = setTimeout(() => { held = true; emojiRain(['🎉', '🎊', '✨'], 'You found it! 🎉', 5); }, 2000); });
      ['pointerup', 'pointercancel', 'pointerleave'].forEach((k) => document.addEventListener(k, () => clearTimeout(holdTimer), true));
      document.addEventListener('click', (e) => { if (held && e.target.closest('header .brand')) { e.preventDefault(); held = false; } }, true);
      document.addEventListener('contextmenu', (e) => { if (e.target.closest('header .brand') && holdTimer) e.preventDefault(); });
    }
  }
  function funMilestone(n) { emojiRain(['🎉', '🎊', '🚐', '✨'], `Ride #${Number(n).toLocaleString()}! Nice work, team 🎉`, 8); }
  function funTry(kind) {
    const t = localParts();
    if (kind === 'seasons') { const k = Object.keys(FUN_SEASONS).find((x) => x >= t.md) || '03-20'; emojiRain(FUN_SEASONS[k][0], FUN_SEASONS[k][1]); }
    if (kind === 'holidays') { const h = funHoliday(t.y, t.md) || funHoliday(t.y, '10-31'); emojiRain(h[0], h[1]); }
    if (kind === 'weather') {
      api('/api/fun/weather').then(({ weather }) => { const w = FUN_WEATHER[(weather && weather.kind) || 'snow'] || FUN_WEATHER.snow; emojiRain(w[0], weather && weather.kind ? w[1] : `${w[1]}`); }).catch(() => emojiRain(FUN_WEATHER.snow[0], FUN_WEATHER.snow[1]));
    }
    if (kind === 'surprises') vanDriveBy(4);
  }
  (function watchForTuesdayNoon() {
    const root = document.documentElement;
    if (root.dataset.egg !== '1') return;
    let fmt;
    try { fmt = new Intl.DateTimeFormat('en-US', { timeZone: root.dataset.tz || undefined, weekday: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }); }
    catch { fmt = new Intl.DateTimeFormat('en-US', { weekday: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }); }
    let done = '';
    setInterval(() => {
      const p = Object.fromEntries(fmt.formatToParts(new Date()).map((x) => [x.type, x.value]));
      const today = new Date().toDateString();
      if (p.weekday === 'Tue' && p.hour === '12' && p.minute === '00' && Number(p.second) < 10 && done !== today) {
        done = today; tacoRain(10 - Number(p.second));
      }
    }, 1000);
  })();

  // ---------- instant updates ----------
  // One open connection per page; the server says "rides changed" or "drivers moved" and the
  // page refreshes right away. Several messages close together cause one refresh.
  const liveState = { connected: false, last: 0 };
  function live(handlers) {
    if (App.group && handlers.rides && deskRole() && !groupHelp.started) {
      groupHelp.started = true; groupHelp.onChange = () => handlers.rides({});
      poll(() => helpSync(groupHelp.onChange), 20000);
    }
    if (!('EventSource' in window)) return liveState;
    const es = new EventSource('/api/events');
    const timers = {};
    // Anything that changed while the connection was down (Cloudflare blip, site restart,
    // phone asleep) would be missed, so refresh everything when it comes back.
    let wasDown = false;
    const catchUp = () => { for (const fn of Object.values(handlers)) Promise.resolve().then(() => fn({ catchUp: true })).catch(() => {}); };
    es.onopen = () => { liveState.connected = true; if (wasDown) { wasDown = false; catchUp(); } };
    es.addEventListener('hello', (e) => { try { App.checkBuild(JSON.parse(e.data).build); } catch { /* ignore */ } });
    es.addEventListener('fun', (e) => { try { const d = JSON.parse(e.data); if (d.kind === 'milestone') funMilestone(d.n); if (d.kind === 'teamgoal') funTeamGoal(d.n); } catch { /* ignore */ } });
    es.onerror = () => { liveState.connected = false; wasDown = true; };
    document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - (liveState.hiddenAt || 0) > 30000) catchUp(); if (document.hidden) liveState.hiddenAt = Date.now(); });
    for (const [event, fn] of Object.entries(handlers)) {
      es.addEventListener(event, (e) => {
        liveState.last = Date.now();
        let data = {}; try { data = JSON.parse(e.data); } catch { /* empty */ }
        clearTimeout(timers[event]);
        timers[event] = setTimeout(() => Promise.resolve().then(() => fn(data)).catch(() => {}), 120);
      });
    }
    addEventListener('pagehide', () => es.close());
    return liveState;
  }

  // Runs fn now and every ms. Pauses while the page is hidden unless background is true.
  function poll(fn, ms, { background = false } = {}) {
    const run = () => Promise.resolve().then(fn).catch(() => { /* try again next time */ });
    run();
    let id = setInterval(run, ms);
    document.addEventListener('visibilitychange', () => {
      if (background) { if (!document.hidden) run(); return; }
      clearInterval(id);
      if (!document.hidden) { run(); id = setInterval(run, ms); }
    });
  }

  // "Call in a backup": ask porters (and drivers who are off) if someone can drive now.
  // Used by the manager's Schedule and the front desk. b = GET /api/backup.
  function backupHtml(b) {
    const c = b.open || b.last;
    const people = (x) => `<div class="backup-people">${x.asked.map((p) => `<span class="${p.answer || ''}">${esc(p.name)}${p.porter ? '' : ' (driver)'}${p.answer === 'yes' ? ' ✓' : ''}</span>`).join('')}</div>`;
    if (b.open) {
      const nos = b.open.asked.filter((p) => p.answer === 'no').length;
      return `<div class="backup-box"><div class="backup-banner"><h3>🚐 Asking for a backup driver…</h3>
        <div class="small">Sent ${fmtTime(b.open.created_at)}${b.open.by ? ` by ${esc(b.open.by)}` : ''}${b.open.note ? ` · “${esc(b.open.note)}”` : ''}. The first to say “I can” gets it.${nos ? ` ${nos} can't.` : ''}</div></div>
        ${people(b.open)}<div class="actions" style="margin:0"><button type="button" class="btn-ghost btn-sm" data-bk-cancel="${b.open.id}">Call it off</button></div></div>`;
    }
    const lastTxt = c && c.status === 'filled' ? (() => { const p = c.asked.find((x) => x.id === c.filled_by_id) || {};
      return `<div class="alert alert-ok" style="margin:0">✓ <b>${esc(c.filled_by)}</b> said they can drive (${fmtTime(c.filled_at)}).${p.phone ? ` <a href="tel:${esc(p.phone)}">Call ${esc(p.phone)}</a>` : ''}</div>`; })() : '';
    return `<div class="backup-box">${lastTxt}
      <p class="small muted" style="margin:0">${b.porters ? `${b.porters} porter${b.porters === 1 ? '' : 's'} can drive when you're short.` : 'No porters yet. Give someone the Porter role under People and they can be called in to drive.'}</p>
      <div class="actions" style="margin:0"><button type="button" data-bk-call>Call in a backup</button></div></div>`;
  }
  function wireBackup(root, reload) {
    const call = root.querySelector('[data-bk-call]');
    if (call) call.onclick = () => {
      const m = modal(`<h2>Call in a backup driver</h2><p class="small muted" style="margin-top:0">Porters who aren't on shift get a notification. The first to say “I can” gets it, and you're told right away.</p>
        <label>Why <span class="muted">(optional)</span></label><input data-note maxlength="160" placeholder="e.g. Line is long, two vans out">
        <label class="check"><input type="checkbox" data-also> Ask drivers who are off today too</label>
        <div class="msg"></div><div class="actions"><button data-send>Send</button><button type="button" class="btn-ghost" data-close>Cancel</button></div>`);
      m.querySelector('[data-send]').onclick = async () => {
        try { await api('/api/backup', { body: { note: m.querySelector('[data-note]').value, also_drivers: m.querySelector('[data-also]').checked } }); m.close(); reload(); }
        catch (err) { flash(m.querySelector('.msg'), err.message); }
      };
    };
    const off = root.querySelector('[data-bk-cancel]');
    if (off) off.onclick = async () => { try { await api(`/api/backup/${off.dataset.bkCancel}/cancel`, { body: {} }); } catch { /* already closed */ } reload(); };
  }

  // A closed day (Settings → Rides) on the day of this moment, in the shuttle's time zone; null if open.
  function closedOn(iso) {
    const list = (App.settings && Array.isArray(App.settings.closed_days)) ? App.settings.closed_days : [];
    const t = Date.parse(iso); if (!list.length || !Number.isFinite(t)) return null;
    let day; try { day = new Intl.DateTimeFormat('en-CA', { timeZone: (App.settings && App.settings.timezone) || undefined }).format(new Date(t)); } catch { day = new Date(t).toLocaleDateString('en-CA'); }
    const all = list.filter((d) => d.date === day); if (!all.length) return null;
    const d = all.find((x) => !x.open) || all[0];
    if (d.open && d.close) {
      let hm; try { hm = new Intl.DateTimeFormat('en-GB', { timeZone: (App.settings && App.settings.timezone) || undefined, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(t)); } catch { hm = new Date(t).toTimeString().slice(0, 5); }
      if (hm >= d.open && hm <= d.close) return null;
    }
    return d;
  }
  // Drivers: what customers were told today (snow, running late, no shuttle), and a snow forecast.
  async function todayNote(box) {
    if (!box) return;
    let d; try { d = await api('/api/driver/today-note'); } catch { box.hidden = true; return; }
    const n = d.notice; const f = d.forecast;
    const es = isEs();
    const parts = [];
    if (n) {
      const note = es ? (n.note_es || n.note) : n.note;
      parts.push(`<div class="day-notice dn-bar${n.kind === 'closed' ? ' is-closed' : ''}" role="status"><span class="dn-text"><b>${n.kind === 'late' ? `<span>⏳ Customers were told the shuttle is running about</span> ${n.minutes} <span>minutes late</span>` : n.kind === 'closed' ? '<span>⛔ Customers were told there’s no shuttle today</span>' : '<span>📣 Today’s message to customers</span>'}</b>${note ? `<div class="small">${esc(note)}</div>` : ''}</span></div>`);
    }
    if (f) parts.push(`<div class="day-notice dn-forecast" role="status">❄️ <span>${f.kind === 'ice' ? 'Ice is forecast today. Drive safe.' : 'Snow is forecast today. Drive safe.'}</span></div>`);
    box.hidden = !parts.length; box.innerHTML = parts.join('');
  }
  // The team's goal for the week: one shared number, no ranking.
  async function goalCard(box) {
    if (!box) return;
    let d; try { d = (await api('/api/team-goal')).team_goal; } catch { d = null; }
    if (!d) { box.hidden = true; return; }
    box.hidden = false;
    const n = (v) => Number(v).toLocaleString(isEs() ? 'es-US' : 'en-US');
    const pct = Math.min(100, Math.round(d.done / d.goal * 100)); const left = Math.max(0, d.goal - d.done);
    box.innerHTML = `<div class="card-head"><h2>🎯 Team goal this week</h2><b>${n(d.done)} / ${n(d.goal)}</b></div>
      <div class="ach-bar goal-bar"><i style="width:${pct}%"></i></div>
      <p class="small muted" style="margin:.4rem 0 0">${d.hit ? '<span>🎉 Goal reached! Nice work, team.</span>' : `<span>${left === 1 ? '1 ride to go' : `${n(left)} rides to go`}</span> · <span>${d.days_left === 1 ? '1 day left' : `${d.days_left} days left`}</span>`}</p>`;
    if (!box.dataset.live) { box.dataset.live = '1'; live({ rides: () => goalCard(box) }); }
  }
  function funTeamGoal(n) { emojiRain(['🎯', '🎉', '🚐', '⭐', '🙌'], `Team goal reached: ${Number(n).toLocaleString()} rides this week! 🎉`, 8); }
  // Thank-yous: kind words customers left for this driver.
  async function thanksCard(box) {
    if (!box) return;
    let d; try { d = await api('/api/driver/thanks'); } catch { box.hidden = true; return; }
    if (!d.on) { box.hidden = true; return; }
    box.hidden = false;
    box.innerHTML = `<div class="card-head"><h2>💬 Thank-yous</h2>${d.thanks.length ? `<span class="small muted"><span>${d.thanks.length === 1 ? '1 kind word' : `${d.thanks.length} kind words`}</span></span>` : ''}</div>
      ${d.thanks.length ? `<ul class="thanks-list">${d.thanks.slice(0, 20).map((t) => `<li class="${t.new ? 'new' : ''}"><div class="thanks-q">“${esc(t.comment)}”</div><div class="small muted">${'★'.repeat(t.stars)} · ${esc(t.customer)} · ${esc(fmtTime(t.at))}</div></li>`).join('')}</ul>`
        : '<p class="small muted" style="margin:0">When a customer leaves kind words with their rating, you’ll see them here.</p>'}`;
    const fresh = d.thanks.filter((t) => t.new);
    if (fresh.length) setTimeout(() => emojiRain(['💬', '💛', '🙌', '⭐'], fresh.length === 1 ? `${fresh[0].customer || 'A customer'} said thank you 💛` : `${fresh.length} new thank-yous 💛`, 5), 1500);
  }
  // Driver achievements: their own numbers and badges (only they see them).
  async function achievementsCard(box) {
    if (!box) return;
    if (!featureOn('achievements')) { box.hidden = true; return; }
    let d; try { d = await api('/api/driver/achievements'); } catch { box.hidden = true; return; }
    box.hidden = false;
    const n = (v) => Number(v).toLocaleString(isEs() ? 'es-US' : 'en-US');
    const S = d.stats; const WHAT = { rides: 'rides', people: 'people helped', miles: 'miles' };
    const earned = d.badges.filter((b) => b.earned);
    box.innerHTML = `<div class="card-head"><h2>🏆 My achievements</h2><span class="small muted"><span>${earned.length} of ${d.badges.length} badges</span></span></div>
      <div class="ach-stats">${[[S.rides, 'rides'], [S.pickups, 'pick ups'], [S.dropoffs, 'drop offs'], [S.miles, 'miles'], [S.people, 'people helped'], [S.days, 'days driving']].map(([v, l]) => `<div><b>${n(v)}</b><span>${l}</span></div>`).join('')}</div>
      ${d.next.length ? `<div class="ach-next">${d.next.map((g) => `<div><div class="small"><span>Next: ${n(g.goal)} ${WHAT[g.what]}</span> <span class="muted">(${n(g.have)})</span></div><div class="ach-bar"><i style="width:${Math.min(100, Math.round(g.have / g.goal * 100))}%"></i></div></div>`).join('')}</div>` : ''}
      <div class="ach-grid">${d.badges.map((b) => `<div class="ach-badge${b.earned ? ' on' : ''}${b.new ? ' new' : ''}" title="${esc(b.how)}"><span class="ach-emoji" aria-hidden="true">${b.earned ? b.emoji : '🔒'}</span><b>${esc(b.name)}</b><span class="small muted">${esc(b.how)}</span></div>`).join('')}</div>`;
    const fresh = d.badges.filter((b) => b.new);
    if (fresh.length) setTimeout(() => emojiRain([...fresh.map((b) => b.emoji), '🎉', '✨'], fresh.length === 1 ? `New badge: ${fresh[0].name} ${fresh[0].emoji}` : `${fresh.length} new badges! 🎉`, 6), 800);
  }
  // Lost and found: something left in the van. Staff see the list and mark things picked up;
  // drivers add what they find (and see their own).
  async function lostCard(box, { staff = true } = {}) {
    if (!box) return;
    if (!featureOn('lostfound')) { box.hidden = true; return; }
    box.hidden = false;
    let items = []; try { items = (await api('/api/lost')).items; } catch { /* drawn empty */ }
    const rideLine = (it) => (it.ride ? `<span>${it.ride.customer ? `<span>From</span> ${esc(it.ride.customer)}${staff && it.ride.phone ? ` · ${esc(it.ride.phone)}` : ''} · ` : ''}${esc(fmtTime(it.ride.at))}</span>` : '<span>Ride not known</span>');
    box.innerHTML = `<div class="card-head"><h2>🧳 Lost and found</h2><div class="actions" style="margin:0"><button type="button" class="btn-sm" data-lost-add>＋ Something left in the van</button></div></div>
      ${items.length ? `<ul class="lost-list">${items.map((it) => `<li>
        ${it.has_photo ? `<a href="/api/lost/${it.id}/photo" target="_blank" rel="noopener"><img class="lost-photo" src="/api/lost/${it.id}/photo" alt="${esc(it.what)}" loading="lazy"></a>` : '<span class="lost-photo lost-none" aria-hidden="true">🧳</span>'}
        <div class="lost-what"><b>${esc(it.what)}</b><div class="small muted">${rideLine(it)}</div>
          <div class="small muted"><span>Found</span> ${esc(fmtTime(it.found_at))}${it.found_by ? ` · ${esc(it.found_by)}` : ''}${it.texted ? ' · <span>customer texted</span>' : ''}</div>
          ${staff && it.days >= 14 ? `<div class="small lost-old">⏰ <span>${`Waiting ${it.days} days`}</span>. <span>Call them once more, or let it go.</span></div>` : ''}</div>
        ${staff ? `<div class="lost-btns"><button type="button" class="btn-ghost btn-sm" data-lost-back="${it.id}">Picked up</button>${it.days >= 14 ? `<button type="button" class="btn-ghost btn-sm" data-lost-go="${it.id}">Let it go</button>` : ''}</div>` : ''}</li>`).join('')}</ul>`
        : `<p class="small muted" style="margin:0">${staff ? 'Nothing waiting to be picked up.' : 'Find something in the van after a ride? Add it here and the desk will know.'}</p>`}`;
    box.querySelector('[data-lost-add]').onclick = () => lostAdd(() => lostCard(box, { staff }));
    box.querySelectorAll('[data-lost-back]').forEach((b) => { b.onclick = async () => {
      b.disabled = true;
      try { await api(`/api/lost/${b.dataset.lostBack}`, { method: 'PATCH', body: { status: 'returned' } }); lostCard(box, { staff }); } catch (err) { b.disabled = false; alert(err.message); }
    }; });
    box.querySelectorAll('[data-lost-go]').forEach((b) => { b.onclick = async () => {
      if (!confirm('Let it go? It comes off the list (given away or thrown out).')) return;
      b.disabled = true;
      try { await api(`/api/lost/${b.dataset.lostGo}`, { method: 'PATCH', body: { status: 'let_go' } }); lostCard(box, { staff }); } catch (err) { b.disabled = false; alert(err.message); }
    }; });
  }
  async function lostAdd(done) {
    let d = { rides: [], texting: false }; try { d = await api('/api/lost/rides'); } catch { /* no rides to pick from */ }
    let photo = null;
    const m = modal(`<h2>Something left in the van</h2>
      <label for="lostRide">Which ride?</label>
      <select id="lostRide"><option value="">Not sure</option>${d.rides.map((r) => `<option value="${r.id}">${esc(r.customer)} · ${esc(fmtTime(r.at))}</option>`).join('')}</select>
      <label for="lostWhat">What is it?</label><input id="lostWhat" maxlength="120" placeholder="A black umbrella">
      <div class="actions" style="margin:.6rem 0 0"><button type="button" class="btn-ghost btn-sm" data-lost-photo>📷 Add a photo</button><span class="small muted" id="lostPhotoNote"></span></div>
      ${d.texting ? '<label class="check" id="lostTextRow" hidden><input type="checkbox" id="lostText" checked> <span>Text the customer that we have it (in their language)</span></label>' : ''}
      <div class="small" id="lostMsg" role="status"></div>
      <div class="actions"><button type="button" class="btn-blue" data-lost-save>Save</button><button type="button" class="btn-ghost" data-lost-cancel>Cancel</button></div>`);
    const row = m.querySelector('#lostTextRow');
    m.querySelector('#lostRide').onchange = (e) => { if (row) row.hidden = !e.target.value; };
    m.querySelector('[data-lost-cancel]').onclick = () => m.close();
    m.querySelector('[data-lost-photo]').onclick = async () => {
      try { const p = await pickPhoto({ full: true, camera: true }); if (p) { photo = p; m.querySelector('#lostPhotoNote').textContent = isEs() ? 'Foto lista.' : 'Photo ready.'; } } catch (err) { flash(m.querySelector('#lostMsg'), err.message); }
    };
    m.querySelector('[data-lost-save]').onclick = async (e) => {
      const ride = m.querySelector('#lostRide').value;
      e.target.disabled = true;
      try {
        await api('/api/lost', { body: { ride_id: ride || null, what: m.querySelector('#lostWhat').value, photo, text_customer: !!(ride && row && m.querySelector('#lostText').checked) } });
        m.close(); if (done) done();
      } catch (err) { e.target.disabled = false; flash(m.querySelector('#lostMsg'), err.message); }
    };
  }
  // Today's message to riders (snow, a breakdown, running late): a bar with the message, or a button to send one.
  async function dayNotice(box) {
    const paperLink = `<a class="btn-ghost btn-sm dn-paper" href="${url('/api/run-sheet')}" target="_blank" rel="noopener" title="Today’s and tomorrow’s rides on paper, in case the internet or power goes out">🖨 Paper run sheet</a>`;
    if (!box) return;
    let d; try { d = await api('/api/day-notice'); } catch { box.hidden = true; return; }
    box.hidden = false;
    const KIND = { late: 'The shuttle is running late', closed: 'No shuttle today', other: 'Message' };
    if (d.notice) {
      const n = d.notice;
      box.innerHTML = `<div class="day-notice dn-bar${n.kind === 'closed' ? ' is-closed' : ''}"><span class="dn-text"><span>${esc(KIND[n.kind])}</span>${n.kind === 'late' ? ` · <span>about ${n.minutes} minutes</span>` : ''}${n.note ? ` · ${esc(n.note)}` : ''}
        <span class="small muted">(<span>sent by</span> ${esc(n.by || '')}${n.texted ? ` · <span>${n.texted === 1 ? '1 text' : `${n.texted} texts`}</span>` : ''})</span></span>
        <button type="button" class="btn-ghost btn-sm" data-dn-clear>Clear the message</button></div><div class="dn-row">${paperLink}</div>`;
      box.querySelector('[data-dn-clear]').onclick = async () => {
        if (!confirm(n.kind === 'closed' ? 'Clear the message? Customers can book rides for today again.' : 'Clear the message from customers’ tracking pages?')) return;
        try { await api('/api/day-notice', { method: 'DELETE' }); } catch (err) { alert(err.message); } dayNotice(box);
      };
      return;
    }
    const fc = d.forecast ? `<div class="day-notice dn-forecast" role="status">❄️ <span>${d.forecast.kind === 'ice' ? 'Ice is forecast today.' : 'Snow is forecast today.'}</span>${d.forecast.kind === 'snow' && d.forecast.inches >= 0.5 ? ` <span>About ${d.forecast.inches} in.</span>` : ''}</div>` : '';
    box.innerHTML = fc + '<div class="dn-row"><button type="button" class="btn-ghost btn-sm" data-dn-open>❄️ Snow, breakdown or running late? Message today’s riders</button>' + paperLink + '</div>';
    box.querySelector('[data-dn-open]').onclick = () => {
      const m = modal(`<h2>Message today’s riders</h2>
        <p class="small muted">${d.rides ? `<span>${d.rides === 1 ? '1 ride' : `${d.rides} rides`} still to come today</span> · <span>${d.with_phone === 1 ? '1 mobile number' : `${d.with_phone} mobile numbers`}</span>.` : '<span>No rides still to come today.</span>'} <span>The message shows on their tracking pages too, until you clear it (or the day ends).</span></p>
        <div class="dn-kinds">
          <label class="check"><input type="radio" name="dnKind" value="late" checked> <span>The shuttle is running late</span> <input type="number" id="dnMin" min="5" max="240" step="5" value="30" style="width:5.5rem;margin:0" aria-label="Minutes late"> <span>minutes</span></label>
          <label class="check"><input type="radio" name="dnKind" value="closed"> <span>No shuttle today (also stops new bookings for today)</span></label>
          <label class="check"><input type="radio" name="dnKind" value="other"> <span>My own message</span></label>
        </div>
        <label for="dnNote">Reason or message <span class="muted" id="dnOpt">(optional)</span></label><input id="dnNote" maxlength="160" placeholder="The roads are icy, so we’re driving slowly.">
        <label for="dnNoteEs">In Spanish <span class="muted">(optional)</span></label><input id="dnNoteEs" maxlength="160" placeholder="Las calles tienen hielo y vamos despacio.">
        ${d.texting ? '<label class="check" style="margin-top:.6rem"><input type="checkbox" id="dnText" checked> <span>Text them now (each in their own language)</span></label>' : '<p class="small muted">Texting isn’t set up, so it shows on tracking pages only.</p>'}
        <div class="small" id="dnMsg" role="status"></div>
        <div class="actions"><button type="button" class="btn-blue" data-dn-send>Send</button><button type="button" class="btn-ghost" data-dn-cancel>Cancel</button></div>`);
      const kind = () => m.querySelector('[name=dnKind]:checked').value;
      m.addEventListener('change', () => { m.querySelector('#dnOpt').hidden = kind() === 'other'; });
      m.querySelector('[data-dn-cancel]').onclick = () => m.close();
      m.querySelector('[data-dn-send]').onclick = async (e) => {
        const body = { kind: kind(), minutes: Number(m.querySelector('#dnMin').value), note: m.querySelector('#dnNote').value, note_es: m.querySelector('#dnNoteEs').value, text: d.texting ? m.querySelector('#dnText').checked : false };
        e.target.disabled = true;
        try { await api('/api/day-notice', { body }); m.close(); dayNotice(box); }
        catch (err) { e.target.disabled = false; flash(m.querySelector('#dnMsg'), err.message, false); }
      };
    };
  }
  const closedWarning = (d) => (d.open ? `⚠️ The shuttle runs short hours that day (${d.open}–${d.close})${d.note ? ` (${d.note})` : ''}. You can still book it.` : `⚠️ The shuttle is marked closed that day${d.note ? ` (${d.note})` : ''}. You can still book it.`);

  return {
    backupHtml, wireBackup, closedOn, closedWarning, dayNotice, lostCard,
    featureOn, hideSwitchedOff, rideTags, vanSvg, vanColor, mapMode,
    whatsNew, esc, $, $$, url, go, api, requireUser, pageNav, icon, testMapKey, MAP_SERVICES, modal, flash, fmtTime, relTime, spanText, short, statusBadge, typeBadge, toLocalInput,
    brandMark, applyBrand, place, Place, lobbyBadge, endOfToday, stepper, pickPhoto, waitMeter, driversBoard, tacoRain, funTry, funMilestone, emojiRain, achievementsCard, thanksCard, todayNote, goalCard, live, liveState, directionsUrl, navUrl, navApp, setNavApp, NAV_APPS, telLink, cancelRide, cancelNote, rideshareRide, rideshareFare, ridePhotos, makeMap, pinIcon, carIcon, dealerMarker, ridesLayer, addressPicker, share, rideMessage, poll, liveDrivers, routeUrl, glide, vanIcon, typeChips, milesFromDealer, distanceNote,
    STATUS_LABEL, TYPE_LABEL, groupHelp, askHelp, withdrawHelp,
  };
})();

// Keep the site's screens and map images on this device so they open instantly (see sw.js),
// and offer a reload when a newer version has arrived in the background.
(() => {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
  addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
    // Opened from the device? Ask whether a newer copy came in meanwhile.
    const sw = navigator.serviceWorker.controller;
    if (!sw) return;
    const ch = new MessageChannel();
    ch.port1.onmessage = (e) => { if (e.data && e.data.updated) App.offerReload(); };
    sw.postMessage({ type: 'shuttle-check', url: location.href }, [ch.port2]);
  });
  navigator.serviceWorker.addEventListener('message', (e) => { if (e.data && e.data.type === 'shuttle-updated') App.offerReload(); });
})();

// After an update: switch to the new version with one reload, by itself when that's safe.
// Without this, the device's saved copy of the old screen could open again on a reload,
// so it took several reloads to see an update.
(() => {
  const mine = document.documentElement.dataset.build || '';
  const openedAt = Date.now();
  let lastTouch = 0; let ready = false;
  for (const ev of ['input', 'keydown', 'pointerdown']) addEventListener(ev, () => { lastTouch = Date.now(); }, true);
  // Safe = no window open, and nobody typing or tapping in the last 2 minutes.
  // and no half-filled form (a ride someone started typing and walked away from).
  const typedIn = () => [...document.querySelectorAll('form input, form textarea')]
    .some((el) => ['text', 'tel', 'email', 'textarea', 'number'].includes(el.type) && el.value !== el.defaultValue);
  const safe = () => !document.querySelector('.modal-back') && Date.now() - lastTouch > 120000 && !typedIn();
  async function freshReload() {
    // Never loop: one automatic reload per minute at most.
    try {
      const last = Number(sessionStorage.getItem('shuttle.autoReload')) || 0;
      if (Date.now() - last < 60000) return false;
      sessionStorage.setItem('shuttle.autoReload', String(Date.now()));
    } catch { /* ignore */ }
    // Forget the saved screens, so this reload comes straight from the server.
    try { if (window.caches) for (const k of await caches.keys()) if (k.startsWith('screens-')) await caches.delete(k); } catch { /* ignore */ }
    location.reload();
    return true;
  }
  function offerReload() {
    ready = true;
    // Just opened, not on screen, or nobody's used it for a while: switch now.
    const quiet = document.hidden || (Date.now() - openedAt < 15000 && !lastTouch) || Date.now() - lastTouch > 120000;
    if (quiet && !document.querySelector('.modal-back') && !typedIn()) { freshReload().then((went) => { if (!went) showBar(); }); return; }
    showBar();
  }
  function showBar() {
    if (document.getElementById('updBar')) return;
    const bar = document.createElement('div');
    bar.id = 'updBar'; bar.className = 'upd-bar'; bar.setAttribute('role', 'status');
    bar.innerHTML = '✨ A newer version of the shuttle site is ready. <button type="button">Reload</button><button type="button" class="upd-x" aria-label="Later">✕</button>';
    bar.querySelector('button').onclick = () => { try { sessionStorage.removeItem('shuttle.autoReload'); } catch { /* ignore */ } freshReload(); };
    bar.querySelector('.upd-x').onclick = () => bar.remove();
    document.body.appendChild(bar);
  }
  // Coming back to a page that's out of date (phone unlocked, tab switched): switch then.
  document.addEventListener('visibilitychange', () => { if (ready && !document.hidden && safe()) freshReload(); });
  // Left open on a desk: switch during a quiet moment.
  setInterval(() => { if (ready && safe()) freshReload(); }, 30000);
  App.offerReload = offerReload;
  App.checkBuild = (build) => { if (build && mine && build !== mine) offerReload(); };
})();

// Page speed on real devices: after a page loads, send how long each step took (finding
// the address, connecting, waiting for the shuttle PC, downloading, building the page,
// the first data and the map images) so Admin → Server can show where time goes.
// Only times are sent: no names, tracking links or IP addresses are kept.
(() => {
  try {
    if (!('performance' in window) || !performance.getEntriesByType || !navigator.sendBeacon) return;
    if (document.visibilityState !== 'visible') return; // opened in the background: times would be misleading
    let sent = false;
    const ms = (v) => (Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
    function send() {
      if (sent) return; sent = true;
      const n = performance.getEntriesByType('navigation')[0];
      if (!n) return;
      const res = performance.getEntriesByType('resource');
      const own = res.filter((r) => r.name.startsWith(location.origin));
      const api = own.filter((r) => /\/api\//.test(r.name) && !/\/api\/(events|perf)/.test(r.name) && r.startTime < 10000);
      const tiles = res.filter((r) => /tile\.openstreetmap\.org|api\.mapbox\.com\/styles|api\.maptiler\.com|tiles\.stadiamaps\.com|tile\.thunderforest\.com|tile\.googleapis\.com\/v1\/2dtiles/.test(r.name) && r.startTime < 15000);
      const conn = navigator.connection || {};
      const data = {
        page: location.pathname, type: n.type, proto: n.nextHopProtocol || '',
        dns: ms(n.domainLookupEnd - n.domainLookupStart),
        connect: ms(n.connectEnd - n.connectStart),
        tls: n.secureConnectionStart > 0 ? ms(n.connectEnd - n.secureConnectionStart) : 0,
        wait: ms(n.responseStart - n.requestStart),
        download: ms(n.responseEnd - n.responseStart),
        build: ms((n.domContentLoadedEventEnd || n.responseEnd) - n.responseEnd),
        ready: ms(n.loadEventEnd || n.domComplete || performance.now()),
        data: ms(Math.max(0, ...api.map((r) => r.responseEnd))),
        tiles: ms(Math.max(0, ...tiles.map((r) => r.responseEnd))), tiles_n: tiles.length,
        net: conn.effectiveType || '', device: matchMedia('(pointer: coarse)').matches ? 'phone' : 'computer',
      };
      navigator.sendBeacon('/api/perf', new Blob([JSON.stringify(data)], { type: 'application/json' }));
    }
    addEventListener('load', () => setTimeout(send, 8000));
    addEventListener('pagehide', () => { if (document.readyState === 'complete') send(); });
  } catch { /* never get in the way of the page */ }
})();
