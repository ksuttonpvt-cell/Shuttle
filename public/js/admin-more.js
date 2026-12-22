/* Manager page: small-operator tools (each shows only when switched on under Settings → Features).
   Vehicles: papers, repairs & costs, crew car log, airport places, loop routes.
   Reports: safe driving, airport trips, accessible rides, desk staff who drive.
   Rides: repeating trips. Settings → Rides: shuttle hours & pause. Settings → Help: what rules apply.
   The cards are added to the page before it's shown; they fill in when their section is opened. */
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const pane = (name) => document.querySelector(`[data-pane="${name}"]`);
  const add = (el, html) => { if (el) el.insertAdjacentHTML('beforeend', html); };
  const card = (feature, id, title, actions, body, extra = '') => `<div class="card" style="grid-column:1/-1" ${feature ? `data-feature="${feature}"` : ''} id="${id}" ${extra}>
    <div class="card-head"><h2>${title}</h2><div class="actions" style="margin:0">${actions}</div></div>${body}</div>`;

  // ---------- the cards ----------
  add(pane('vehicles'), card('records', 'papersCard', '📄 Papers', '<button type="button" class="btn-sm" data-paper-add>＋ Add</button><a class="btn btn-ghost btn-sm" href="/api/papers/packet" target="_blank" rel="noopener">Insurance packet</a>',
    '<div id="papersList"><div class="empty">Loading…</div></div><p class="small muted" style="margin-bottom:0">Licenses, driving record checks, insurance, registration and permits. You get a notification 30 days and 7 days before one runs out. The <b>insurance packet</b> puts your vans, drivers, accidents and safety habits on one page for your agent.</p>'));
  add(pane('vehicles'), card('expenses', 'costsCard', '🧾 Repairs &amp; van costs', '<button type="button" class="btn-sm" data-exp-add>＋ Add</button><a class="btn btn-ghost btn-sm" data-exp-csv href="/api/expenses?format=csv">CSV</a>',
    '<div id="costsList"><div class="empty">Loading…</div></div><p class="small muted" style="margin-bottom:0">Repairs, tires, washes and other bills. They’re added to <b>Reports → Cost per ride</b>. If your cost per mile already covers repairs, leave them out there.</p>'));
  add(pane('vehicles'), card('crewcar', 'loansCard', '🚗 Crew car log', '<button type="button" class="btn-sm" data-loan-out>＋ Car out</button><a class="btn btn-ghost btn-sm" href="/api/car-loans.csv">CSV</a>',
    '<div id="loansList"><div class="empty">Loading…</div></div><p class="small muted" style="margin-bottom:0">Lend a car to a flight crew or a guest. The front desk can log it too. You’re told if a car is late back.</p>'));
  add(pane('vehicles'), card('places', 'placesCard', '🛫 Airport and fee places', '<button type="button" class="btn-sm" data-place-add>＋ Add a place</button>',
    '<div id="placesList"><div class="empty">Loading…</div></div><p class="small muted" style="margin-bottom:0">Each time a van on shift drives into one of these circles counts as a trip. Compare the count (Reports → Airport trips) with the airport’s per-trip bill.</p>'));
  add(pane('vehicles'), card('loops', 'loopsCard', '🔁 Loop routes', '<button type="button" class="btn-sm" data-loop-add>＋ Add a loop</button>',
    '<div id="loopsList"><div class="empty">Loading…</div></div><p class="small muted" style="margin-bottom:0">Fixed stops driven in a loop. Print a sign for each stop: riders scan it and see when the next van comes. Drivers pick the loop on the driver page.</p>'));
  const reports = pane('reports');
  add(reports, card('safedriving', 'driveCard', '🛡️ Safe driving', '<select id="driveDays" aria-label="Days"><option value="7">7 days</option><option value="30" selected>30 days</option><option value="90">90 days</option></select>',
    '<div id="driveBody"><div class="empty">Loading…</div></div><div class="row" style="align-items:end;max-width:420px"><div><label>Flag speeds at or over (mph)</label><input id="speedMph" type="number" min="40" max="100" step="1"></div><div><button type="button" class="btn-ghost btn-sm" id="speedSave">Save</button></div></div><div id="speedMsg"></div><p class="small muted" style="margin-bottom:0">From drivers’ phones while on shift: going at or over the speed above, and hard stops (slowing fast). Phone GPS isn’t perfect, so look for patterns, not single flags. The counts go in the insurance packet.</p>'));
  add(reports, card('places', 'tripsCard', '🛫 Airport trips', '<input type="month" id="tripsMonth" aria-label="Month"><a class="btn btn-ghost btn-sm" id="tripsCsv" href="#">CSV</a>',
    '<div id="tripsBody"><div class="empty">Loading…</div></div>'));
  add(reports, card('accessible', 'accCard', '♿ Accessible rides', '<select id="accDays" aria-label="Days"><option value="30">30 days</option><option value="90" selected>90 days</option><option value="365">1 year</option></select>',
    '<div id="accBody"><div class="empty">Loading…</div></div><p class="small muted" style="margin-bottom:0">Every wheelchair-accessible request and how it was filled, next to the wait for every other ride. Keep it as proof of equal service.</p>'));
  add(reports, card('reports', 'daysCard', '⏳ Late and closed days', '<select id="daysDays" aria-label="Days"><option value="30">30 days</option><option value="90" selected>90 days</option><option value="365">1 year</option></select>',
    '<div id="daysBody"><div class="empty">Loading…</div></div><p class="small muted" style="margin-bottom:0">Every day riders were told the shuttle was late or not running, and every closed day. Look for a pattern: a van that keeps breaking down, or a season that needs a plan.</p>'));
  add(reports, card('quickdrive', 'ptCard', '🙋 Desk staff who drive', '<select id="ptDays" aria-label="Days"><option value="7">7 days</option><option value="30" selected>30 days</option><option value="90">90 days</option></select>',
    '<div id="ptBody"><div class="empty">Loading…</div></div><p class="small muted" style="margin-bottom:0">Shuttle time by people whose main job isn’t driving: the true cost of “whoever is free drives”.</p>'));
  add(pane('history'), `<div class="card" data-feature="repeats" id="repeatsCard" style="margin-top:1rem"><div class="card-head"><h2>🔁 Repeating trips</h2><div class="actions" style="margin:0"><button type="button" class="btn-sm" data-rep-add>＋ Add</button></div></div>
    <div id="repeatsList"><div class="empty">Loading…</div></div><p class="small muted" style="margin-bottom:0">Rides booked on their own on set days (an airline crew every morning, a regular rider). Each is booked a day ahead, so drivers and the desk see it coming. The front desk can add them too.</p></div>`);
  const setBody = document.querySelector('.settings-pane .set-body');
  add(setBody, `<div data-sub="rides" data-feature="hours" id="hoursBox" style="margin-top:1.2rem;border-top:1px solid var(--line);padding-top:1rem">
    <h3 style="margin:0 0 .2rem">Shuttle hours, pause and who it’s for</h3>
    <p class="small muted" style="margin:0">The booking page shows your hours (the same hours as <b>Pick me up later</b> on the kiosk: Settings → Kiosk) and who the shuttle is for.</p>
    <label class="check" style="margin-top:.6rem"><input type="checkbox" id="hPaused"> <b>Pause the shuttle now</b>: the booking page and kiosk say so and take no rides</label>
    <div class="row"><div><label>Pause note</label><input id="hNote" maxlength="200" placeholder="Back at 2 PM: our driver is at the airport"></div><div><label>In Spanish (optional)</label><input id="hNoteEs" maxlength="200" placeholder="Volvemos a las 2 PM"></div></div>
    <div class="row"><div><label>Who the shuttle is for</label><input id="hWho" maxlength="200" placeholder="For customers waiting on repairs over 2 hours"></div><div><label>In Spanish (optional)</label><input id="hWhoEs" maxlength="200" placeholder="Para clientes que esperan reparaciones de más de 2 horas"></div></div>
    <label class="check"><input type="checkbox" id="hAsk"> Ask riders to tick that the shuttle is for them before they book</label>
    <div class="actions"><button type="button" class="btn-dark btn-sm" id="hSave">Save</button><span id="hMsg" class="small"></span></div></div>`);
  add(setBody, `<div data-sub="help" id="rulesBox" style="margin-top:1.4rem;border-top:1px solid var(--line);padding-top:1rem">
    <h2>What rules apply to my shuttle?</h2>
    <p class="small muted" style="margin-top:0">A quick guide to the records US rules may ask for. <b>It isn’t legal advice.</b> Rules change and states add their own: check with FMCSA (fmcsa.dot.gov), your state’s DOT and your insurance agent.</p>
    <div class="row"><div><label>Seats in your biggest van, driver included</label><select id="rSeats"><option value="8">8 or fewer</option><option value="15">9 to 15</option><option value="16">16 or more</option></select></div>
      <div><label>Do riders pay?</label><select id="rPay"><option value="free">Free, part of what they buy</option><option value="fare">Yes, a fare</option><option value="none">Free, no business tie</option></select></div></div>
    <div class="row"><div><label>Do trips cross a state line?</label><select id="rState"><option value="no">No, all in one state</option><option value="yes">Yes, sometimes</option></select></div><div></div></div>
    <div id="rulesOut" class="rules-out"></div></div>`);

  // First steps for a new business, at the top of Overview (shown only while there's something to do).
  const dashPane = pane('dash');
  if (dashPane) dashPane.insertAdjacentHTML('afterbegin', `<div class="card first-steps" style="grid-column:1/-1" id="firstSteps" hidden>
    <div class="card-head"><h2>👋 Getting started</h2><div class="actions" style="margin:0"><span class="small muted" id="fsCount"></span><button type="button" class="btn-ghost btn-sm" data-fs-hide>Hide</button></div></div>
    <div class="fs-bar" aria-hidden="true"><span id="fsBar"></span></div><ol class="fs-list" id="fsList"></ol>
    <p class="small muted" style="margin-bottom:0">Each step ticks itself off once it’s done. This goes away when you’re set up.</p></div>`);

  // ---------- once the page knows who's signed in ----------
  const ready = new Promise((resolve) => { const t = setInterval(() => { if (typeof App !== "undefined" && App.user && App.settings) { clearInterval(t); resolve(); } }, 80); });
  ready.then(start);

  function start() {
    const { api, esc, fmtTime, flash, modal, featureOn } = App;
    const money = (n) => (n == null ? '—' : `$${Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
    const prettyDay = (d) => (d ? new Date(`${d}T12:00:00Z`).toLocaleDateString(undefined, { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' }) : '');
    const todayStr = () => new Date().toLocaleDateString('en-CA');
    const errBox = (el, err) => { el.innerHTML = `<div class="alert alert-err">${esc(err.message)}</div>`; };
    const options = (list, cur, blank) => `${blank != null ? `<option value="">${esc(blank)}</option>` : ''}${list.map((x) => `<option value="${x.id}" ${String(x.id) === String(cur) ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}`;

    // ===== Papers =====
    let papersData = null;
    async function loadPapers() {
      if (!featureOn('records')) return;
      try { papersData = await api('/api/papers'); } catch (err) { return errBox($('#papersList'), err); }
      const p = papersData.papers;
      $('#papersList').innerHTML = p.length ? p.map((x) => `<div class="paper-row" data-pid="${x.id}"><div><b>${esc(x.name)}</b> · ${esc(x.driver_name || x.vehicle_name || '')}${x.number ? ` <span class="small muted" translate="no">#${esc(x.number)}</span>` : ''}
        <div class="small">${x.expires ? `<span class="state-${x.state}">${x.state === 'expired' ? 'Ran out' : 'Runs out'} ${esc(prettyDay(x.expires))}${x.days_left != null && x.days_left >= 0 && x.days_left <= 60 ? ` (${x.days_left} day${x.days_left === 1 ? '' : 's'})` : ''}</span>` : `Done ${esc(prettyDay(x.done_on))}`}${x.note ? ` · <span class="muted">${esc(x.note)}</span>` : ''}</div></div>
        <div class="actions" style="margin:0"><button type="button" class="btn-ghost btn-sm" data-paper-edit>Edit</button></div></div>`).join('')
        : '<div class="empty">Nothing yet. Add each driver’s license and each van’s insurance and registration to get reminders.</div>';
    }
    function paperForm(x = {}) {
      const d = papersData; const kinds = d.kinds;
      const m = modal(`<h2>${x.id ? 'Edit' : 'Add'} a paper</h2><form>
        <label>What is it?</label><select name="kind">${kinds.map((k) => `<option value="${k.key}" data-who="${k.who}" ${k.key === x.kind ? 'selected' : ''}>${esc(k.label)}</option>`).join('')}</select>
        <div data-for="label"><label>Name</label><input name="label" maxlength="60" value="${esc(x.label || '')}"></div>
        <div data-for="driver"><label>Driver</label><select name="driver_id">${options(d.drivers, x.driver_id, '—')}</select></div>
        <div data-for="vehicle"><label>Vehicle</label><select name="vehicle_id">${options(d.vehicles, x.vehicle_id, '—')}</select></div>
        <div class="row"><div><label>Runs out</label><input type="date" name="expires" value="${esc(x.expires || '')}"></div><div><label>Done, signed or checked on</label><input type="date" name="done_on" value="${esc(x.done_on || '')}"></div></div>
        <label>Number (only managers see it)</label><input name="number" maxlength="40" autocomplete="off" translate="no" value="${esc(x.number || '')}">
        <label>Note</label><input name="note" maxlength="300" value="${esc(x.note || '')}">
        <div class="msg"></div>
        <div class="actions"><button>Save</button><button type="button" class="btn-ghost" data-close>Cancel</button>${x.id ? '<button type="button" class="btn-ghost btn-danger-text" data-del>Delete</button>' : ''}</div></form>`);
      const f = $('form', m);
      const sync = () => { const who = f.elements.kind.selectedOptions[0].dataset.who; $('[data-for=driver]', f).hidden = who === 'vehicle'; $('[data-for=vehicle]', f).hidden = who === 'driver'; $('[data-for=label]', f).hidden = f.elements.kind.value !== 'other'; };
      f.elements.kind.onchange = sync; sync();
      f.onsubmit = async (e) => {
        e.preventDefault(); const body = Object.fromEntries(new FormData(f));
        try { await api(x.id ? `/api/papers/${x.id}` : '/api/papers', { method: x.id ? 'PATCH' : 'POST', body }); m.close(); loadPapers(); } catch (err) { flash($('.msg', m), err.message); }
      };
      const del = $('[data-del]', m); if (del) del.onclick = async () => { if (!confirm('Delete this paper?')) return; await api(`/api/papers/${x.id}`, { method: 'DELETE' }); m.close(); loadPapers(); };
    }
    $('#papersCard').addEventListener('click', (e) => {
      if (e.target.closest('[data-paper-add]')) { if (papersData) paperForm(); return; }
      const row = e.target.closest('[data-pid]'); if (row && e.target.closest('[data-paper-edit]')) paperForm(papersData.papers.find((p) => String(p.id) === row.dataset.pid));
    });

    // ===== Repairs & van costs =====
    let costs = null; let vans = [];
    const loadVans = async () => { try { vans = (await api('/api/vehicles')).vehicles.filter((v) => v.status !== 'retired'); } catch { vans = []; } };
    async function loadCosts() {
      if (!featureOn('expenses')) return;
      try { costs = await api('/api/expenses'); } catch (err) { return errBox($('#costsList'), err); }
      $('#costsList').innerHTML = `<p class="small" style="margin:.2rem 0 .4rem">Last 90 days: <b>${money(costs.total)}</b>${Object.keys(costs.by_vehicle).length ? ` · ${Object.entries(costs.by_vehicle).map(([k, v]) => `${esc(k)} ${money(v)}`).join(' · ')}` : ''}</p>`
        + (costs.expenses.length ? costs.expenses.slice(0, 25).map((x) => `<div class="exp-row" data-eid="${x.id}"><div><b>${money(x.cost)}</b> · ${esc(x.kind_name)}${x.vehicle_name ? ` · ${esc(x.vehicle_name)}` : ''}<div class="small muted">${esc(prettyDay(x.day))}${x.vendor ? ` · ${esc(x.vendor)}` : ''}${x.odometer != null ? ` · ${x.odometer.toLocaleString()} mi` : ''}${x.note ? ` · ${esc(x.note)}` : ''}</div></div>
          <button type="button" class="btn-ghost btn-sm" data-exp-edit>Edit</button></div>`).join('') : '<div class="empty">No bills yet.</div>');
    }
    async function costForm(x = {}) {
      if (!vans.length) await loadVans();
      const kinds = (costs && costs.kinds) || { repair: 'Repair', tires: 'Tires', service: 'Service', wash: 'Wash', insurance: 'Insurance', parking: 'Parking & tolls', other: 'Other' };
      const m = modal(`<h2>${x.id ? 'Edit' : 'Add'} a bill</h2><form>
        <div class="row"><div><label>What for</label><select name="kind">${Object.entries(kinds).map(([k, v]) => `<option value="${k}" ${k === x.kind ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></div>
          <div><label>Cost ($)</label><input name="cost" type="number" min="0" step="0.01" inputmode="decimal" required value="${x.cost ?? ''}"></div></div>
        <div class="row"><div><label>Date</label><input name="day" type="date" required value="${esc(x.day || todayStr())}"></div><div><label>Vehicle</label><select name="vehicle_id">${options(vans, x.vehicle_id, 'None')}</select></div></div>
        <div class="row"><div><label>Shop or vendor</label><input name="vendor" maxlength="80" value="${esc(x.vendor || '')}"></div><div><label>Odometer</label><input name="odometer" type="number" min="0" inputmode="numeric" value="${x.odometer ?? ''}"></div></div>
        <label>Note</label><input name="note" maxlength="300" value="${esc(x.note || '')}">
        <div class="msg"></div><div class="actions"><button>Save</button><button type="button" class="btn-ghost" data-close>Cancel</button>${x.id ? '<button type="button" class="btn-ghost btn-danger-text" data-del>Delete</button>' : ''}</div></form>`);
      const f = $('form', m);
      f.onsubmit = async (e) => { e.preventDefault(); const body = Object.fromEntries(new FormData(f)); if (body.odometer === '') body.odometer = null;
        try { await api(x.id ? `/api/expenses/${x.id}` : '/api/expenses', { method: x.id ? 'PATCH' : 'POST', body }); m.close(); loadCosts(); } catch (err) { flash($('.msg', m), err.message); } };
      const del = $('[data-del]', m); if (del) del.onclick = async () => { if (!confirm('Delete this bill?')) return; await api(`/api/expenses/${x.id}`, { method: 'DELETE' }); m.close(); loadCosts(); };
    }
    $('#costsCard').addEventListener('click', (e) => {
      if (e.target.closest('[data-exp-add]')) return costForm();
      const row = e.target.closest('[data-eid]'); if (row && e.target.closest('[data-exp-edit]')) costForm(costs.expenses.find((x) => String(x.id) === row.dataset.eid));
    });

    // ===== Crew car log (shared with the front desk: App.carLoans) =====
    const loadLoans = () => App.carLoans.load($('#loansList'));
    $('#loansCard').addEventListener('click', (e) => {
      if (e.target.closest('[data-loan-out]')) return App.carLoanOut();
      const row = e.target.closest('[data-lid]'); if (row && e.target.closest('[data-loan-back]')) App.carLoanBack(row.dataset.lid);
    });

    // ===== Places on a map (airports, loop stops) =====
    function pickOnMap(box, start, onPick, mark = true) {
      const s = App.settings; const center = start && start.lat != null ? start : { lat: Number(s.dealer_lat), lng: Number(s.dealer_lng) };
      box.innerHTML = '<input placeholder="Search an address, or tap the map" autocomplete="off" data-q><div data-results></div><div class="map map-sm" data-map style="margin-top:.4rem"></div>';
      const map = App.makeMap($('[data-map]', box), center, start && start.lat != null ? 15 : 11);
      const pick = App.addressPicker({ input: $('[data-q]', box), results: $('[data-results]', box), map, onPick });
      if (mark && start && start.lat != null) pick.set(start.lat, start.lng);
      setTimeout(() => map.invalidateSize(), 80);
      return map;
    }
    let places = [];
    async function loadPlaces() {
      if (!featureOn('places')) return;
      try { places = (await api('/api/places')).places; } catch (err) { return errBox($('#placesList'), err); }
      $('#placesList').innerHTML = places.length ? places.map((p) => `<div class="place-row" data-plid="${p.id}"><div><b>${esc(p.name)}</b>${p.active ? '' : ' <span class="badge s-cancelled">Off</span>'}<div class="small muted">${p.radius_m} m circle${p.fee != null ? ` · ${money(p.fee)} a trip` : ''}</div></div><button type="button" class="btn-ghost btn-sm" data-place-edit>Edit</button></div>`).join('')
        : '<div class="empty">No places yet. Add your airport’s pick-up area.</div>';
    }
    function placeForm(p = {}) {
      const m = modal(`<h2>${p.id ? 'Edit' : 'Add'} a place</h2><form>
        <label>Name</label><input name="name" required maxlength="60" value="${esc(p.name || '')}" placeholder="Airport terminal">
        <label>Where (search or tap the map)</label><div data-where></div><input type="hidden" name="lat" value="${p.lat ?? ''}"><input type="hidden" name="lng" value="${p.lng ?? ''}">
        <div class="row"><div><label>Circle size (meters)</label><input name="radius_m" type="number" min="50" max="3000" step="50" value="${p.radius_m || 400}"></div><div><label>Fee per trip ($, optional)</label><input name="fee" type="number" min="0" step="0.01" inputmode="decimal" value="${p.fee ?? ''}"></div></div>
        ${p.id ? `<label class="check"><input type="checkbox" name="active" ${p.active ? 'checked' : ''}> Counting trips</label>` : ''}
        <div class="msg"></div><div class="actions"><button>Save</button><button type="button" class="btn-ghost" data-close>Cancel</button>${p.id ? '<button type="button" class="btn-ghost btn-danger-text" data-del>Delete</button>' : ''}</div></form>`);
      const f = $('form', m); $('.modal', m).style.maxWidth = '620px';
      pickOnMap($('[data-where]', f), p, ({ lat, lng }) => { f.elements.lat.value = lat; f.elements.lng.value = lng; });
      f.onsubmit = async (e) => { e.preventDefault(); const body = Object.fromEntries(new FormData(f)); if (p.id) body.active = !!f.elements.active.checked;
        try { await api(p.id ? `/api/places/${p.id}` : '/api/places', { method: p.id ? 'PATCH' : 'POST', body }); m.close(); loadPlaces(); } catch (err) { flash($('.msg', m), err.message); } };
      const del = $('[data-del]', m); if (del) del.onclick = async () => { if (!confirm('Delete this place and its trip count?')) return; await api(`/api/places/${p.id}`, { method: 'DELETE' }); m.close(); loadPlaces(); };
    }
    $('#placesCard').addEventListener('click', (e) => {
      if (e.target.closest('[data-place-add]')) return placeForm();
      const row = e.target.closest('[data-plid]'); if (row && e.target.closest('[data-place-edit]')) placeForm(places.find((p) => String(p.id) === row.dataset.plid));
    });

    // ===== Loop routes =====
    let loops = [];
    async function loadLoops() {
      if (!featureOn('loops')) return;
      try { loops = (await api('/api/loops')).loops; } catch (err) { return errBox($('#loopsList'), err); }
      $('#loopsList').innerHTML = loops.length ? loops.map((l) => `<div class="loop-row" data-loid="${l.id}"><div><b>${esc(l.name)}</b>${l.active ? '' : ' <span class="badge s-cancelled">Off</span>'} · ${l.stops.length} stops
          <div class="small muted">${l.drivers.length ? `On it now: ${l.drivers.map((d) => esc(d.name.split(' ')[0]) + (d.van ? ` (${esc(d.van)})` : '')).join(', ')}` : 'No van on it right now'}</div>
          <div class="small">${l.stops.map((s, i) => `<a href="/api/loops/${l.id}/sign?stop=${i}" target="_blank" rel="noopener" title="Print this stop’s sign">🪧 ${esc(s.name)}</a>`).join(' · ')}</div></div>
        <div class="actions" style="margin:0"><a class="btn btn-ghost btn-sm" href="${esc(l.link)}" target="_blank" rel="noopener">Live map</a><button type="button" class="btn-ghost btn-sm" data-loop-edit>Edit</button></div></div>`).join('')
        : '<div class="empty">No loops yet.</div>';
    }
    function loopForm(l = { stops: [] }) {
      const stops = l.stops.map((s) => ({ ...s }));
      const m = modal(`<h2>${l.id ? 'Edit' : 'Add'} a loop</h2><form>
        <label>Name</label><input name="name" required maxlength="60" value="${esc(l.name || '')}" placeholder="Terminal loop">
        <label>Stops, in driving order</label><p class="small muted" style="margin:0">Search or tap the map to add a stop, then name it.</p>
        <div data-where></div><div class="loop-stops" data-stops></div>
        ${l.id ? `<label class="check"><input type="checkbox" name="active" ${l.active ? 'checked' : ''}> Running</label>` : ''}
        <div class="msg"></div><div class="actions"><button>Save</button><button type="button" class="btn-ghost" data-close>Cancel</button>${l.id ? '<button type="button" class="btn-ghost" data-newlink title="The old link and signs stop working">New link</button><button type="button" class="btn-ghost btn-danger-text" data-del>Delete</button>' : ''}</div></form>`);
      const f = $('form', m); $('.modal', m).style.maxWidth = '640px';
      const markers = [];
      const drawStops = () => {
        $('[data-stops]', f).innerHTML = stops.map((s, i) => `<div class="stop" data-i="${i}"><b>${i + 1}</b><input value="${esc(s.name)}" maxlength="60" placeholder="Stop name" data-name><button type="button" class="btn-ghost btn-sm" data-up title="Move up" ${i ? '' : 'disabled'}>↑</button><button type="button" class="btn-ghost btn-sm btn-danger-text" data-rm title="Remove">✕</button></div>`).join('') || '<div class="small muted">No stops yet.</div>';
        markers.forEach((mk) => mk.remove()); markers.length = 0;
        stops.forEach((s, i) => markers.push(L.marker([s.lat, s.lng], { icon: L.divIcon({ className: 'loop-pin', html: `<span class="badge b-lang">${i + 1}</span>` }) }).addTo(map)));
      };
      const map = pickOnMap($('[data-where]', f), stops[0], ({ lat, lng }) => { stops.push({ name: `Stop ${stops.length + 1}`, lat, lng }); drawStops(); }, false);
      if (stops.length > 1) setTimeout(() => map.fitBounds(L.latLngBounds(stops.map((x) => [x.lat, x.lng])).pad(0.3)), 120);
      drawStops();
      $('[data-stops]', f).addEventListener('input', (e) => { const row = e.target.closest('[data-i]'); if (row && e.target.matches('[data-name]')) stops[Number(row.dataset.i)].name = e.target.value; });
      $('[data-stops]', f).addEventListener('click', (e) => {
        const row = e.target.closest('[data-i]'); if (!row) return; const i = Number(row.dataset.i);
        if (e.target.closest('[data-rm]')) { stops.splice(i, 1); drawStops(); }
        if (e.target.closest('[data-up]') && i > 0) { [stops[i - 1], stops[i]] = [stops[i], stops[i - 1]]; drawStops(); }
      });
      f.onsubmit = async (e) => { e.preventDefault(); const body = { name: f.elements.name.value, stops }; if (l.id) body.active = !!f.elements.active.checked;
        try { await api(l.id ? `/api/loops/${l.id}` : '/api/loops', { method: l.id ? 'PATCH' : 'POST', body }); m.close(); loadLoops(); } catch (err) { flash($('.msg', m), err.message); } };
      const del = $('[data-del]', m); if (del) del.onclick = async () => { if (!confirm('Delete this loop? Its signs stop working.')) return; await api(`/api/loops/${l.id}`, { method: 'DELETE' }); m.close(); loadLoops(); };
      const nl = $('[data-newlink]', m); if (nl) nl.onclick = async () => { if (!confirm('Make a new link? Printed signs for this loop stop working until you print new ones.')) return; await api(`/api/loops/${l.id}/new-link`, { body: {} }); m.close(); loadLoops(); };
    }
    $('#loopsCard').addEventListener('click', (e) => {
      if (e.target.closest('[data-loop-add]')) return loopForm();
      const row = e.target.closest('[data-loid]'); if (row && e.target.closest('[data-loop-edit]')) loopForm(loops.find((l) => String(l.id) === row.dataset.loid));
    });

    // ===== Reports =====
    async function loadDriving() {
      if (!featureOn('safedriving')) return;
      let d; try { d = await api(`/api/reports/driving?days=${$('#driveDays').value}`); } catch (err) { return errBox($('#driveBody'), err); }
      $('#speedMph').value = d.speed_mph;
      $('#driveBody').innerHTML = d.drivers.length ? `<div class="table-wrap"><table class="mini-table"><tr><th>Driver</th><th>Speeding</th><th>Hard stops</th><th>Top speed</th><th>Miles</th><th>Per 100 mi</th></tr>
        ${d.drivers.map((x) => `<tr><td>${esc(x.name)}</td><td>${x.speeding}</td><td>${x.braking}</td><td>${x.top_mph ? `${Math.round(x.top_mph)} mph` : '—'}</td><td>${x.miles ?? '—'}</td><td>${x.per_100mi ?? '—'}</td></tr>`).join('')}</table></div>`
        : `<div class="empty">No flags in the last ${d.days} days.</div>`;
    }
    $('#driveDays').onchange = loadDriving;
    $('#speedSave').onclick = async () => { try { await api('/api/settings', { method: 'PATCH', body: { speed_flag_mph: $('#speedMph').value } }); flash($('#speedMsg'), 'Saved.', true); } catch (err) { flash($('#speedMsg'), err.message); } };
    async function loadTrips() {
      if (!featureOn('places')) return;
      if (!$('#tripsMonth').value) $('#tripsMonth').value = todayStr().slice(0, 7);
      const mo = $('#tripsMonth').value; $('#tripsCsv').href = `/api/reports/places?format=csv&month=${encodeURIComponent(mo)}`;
      let d; try { d = await api(`/api/reports/places?month=${encodeURIComponent(mo)}`); } catch (err) { return errBox($('#tripsBody'), err); }
      $('#tripsBody').innerHTML = d.rows.length ? `<p class="small" style="margin:.2rem 0">${d.trips} trip${d.trips === 1 ? '' : 's'}${d.fees ? ` · fees about <b>${money(d.fees)}</b>` : ''}</p><div class="table-wrap"><table class="mini-table"><tr><th>Place</th><th>Vehicle</th><th>Trips</th><th>Fees</th></tr>
        ${d.rows.map((r) => `<tr><td>${esc(r.place)}</td><td>${esc(r.vehicle || '—')}</td><td>${r.trips}</td><td>${r.cost != null ? money(r.cost) : '—'}</td></tr>`).join('')}</table></div>` : '<div class="empty">No trips counted this month. Add places under Vehicles.</div>';
    }
    $('#tripsMonth').onchange = loadTrips;
    const HOW = { 'accessible van': '♿ Accessible van', 'other van': '⚠️ Another van', rideshare: '🚗 Rideshare', cancelled: 'Cancelled', 'not yet': 'Not yet' };
    async function loadAccessible() {
      if (!featureOn('accessible')) return;
      let d; try { d = await api(`/api/reports/accessible?days=${$('#accDays').value}`); } catch (err) { return errBox($('#accBody'), err); }
      const w = (x) => (x == null ? '—' : `${x} min`);
      $('#accBody').innerHTML = `<div class="stats" style="margin-bottom:.6rem"><div class="stat"><b>${d.accessible.rides}</b><span>accessible requests</span></div><div class="stat"><b>${w(d.accessible.avg_wait_min)}</b><span>their average wait</span></div><div class="stat"><b>${w(d.others.avg_wait_min)}</b><span>everyone else’s wait</span></div><div class="stat"><b>${d.vans}</b><span>accessible vans</span></div></div>
        ${d.log.length ? `<div class="table-wrap"><table class="mini-table"><tr><th>When</th><th>Ride</th><th>How it was filled</th><th>Wait</th></tr>${d.log.map((r) => `<tr><td>${esc(fmtTime(r.scheduled_at))}</td><td>${r.type === 'pickup' ? 'Pick up' : 'Drop off'}</td><td>${esc(HOW[r.how] || r.how)}${r.van ? ` · ${esc(r.van)}` : ''}${r.cancel_reason ? ` <span class="muted small">(${esc(r.cancel_reason)})</span>` : ''}</td><td>${w(r.wait_min)}</td></tr>`).join('')}</table></div>` : '<div class="empty">No accessible requests yet.</div>'}
        ${d.vans ? '' : '<p class="small late">No van is marked accessible. Mark the ones with a lift or ramp under Vehicles → Edit.</p>'}`;
    }
    $('#accDays').onchange = loadAccessible;
    const DAY_KIND = { late: '⏳ Running late', closed: '⛔ No shuttle today', other: '📣 Message', closed_day: '📅 Closed day' };
    async function loadDays() {
      let d; try { d = await api(`/api/reports/days?days=${$('#daysDays').value}`); } catch (err) { return errBox($('#daysBody'), err); }
      const day = (x) => new Date(`${x}T12:00:00Z`).toLocaleDateString(document.documentElement.lang === 'es' ? 'es' : 'en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
      const S = d.summary;
      $('#daysBody').innerHTML = `<div class="stats" style="margin-bottom:.6rem"><div class="stat"><b>${S.late}</b><span>days running late</span></div><div class="stat"><b>${S.no_shuttle}</b><span>days with no shuttle</span></div><div class="stat"><b>${S.closed}</b><span>closed days</span></div><div class="stat"><b>${S.texted}</b><span>texts to riders</span></div></div>
        ${d.rows.length ? `<div class="table-wrap"><table class="mini-table"><tr><th>Day</th><th>What</th><th>Note</th><th>Riders told</th><th>By</th></tr>${d.rows.map((r) => `<tr><td>${esc(day(r.day))}</td><td>${esc(DAY_KIND[r.kind] || r.kind)}${r.kind === 'late' && r.minutes ? ` · <span>${r.minutes} min</span>` : ''}</td><td>${esc(r.note || '')}</td><td>${r.kind === 'closed_day' ? '—' : r.texted}</td><td>${esc(r.by_name || '')}</td></tr>`).join('')}</table></div>` : '<div class="empty">No late or closed days in this time.</div>'}`;
    }
    $('#daysDays').onchange = loadDays;
    async function loadPartTime() {
      if (!featureOn('quickdrive')) return;
      let d; try { d = await api(`/api/reports/part-time?days=${$('#ptDays').value}`); } catch (err) { return errBox($('#ptBody'), err); }
      $('#ptBody').innerHTML = d.people.length ? `<div class="table-wrap"><table class="mini-table"><tr><th>Person</th><th>Shifts</th><th>Hours driving</th><th>Rides</th><th>Miles</th></tr>${d.people.map((p) => `<tr><td>${esc(p.name)}</td><td>${p.shifts}</td><td>${p.hours}</td><td>${p.rides}</td><td>${p.miles}</td></tr>`).join('')}</table></div>` : '<div class="empty">Nobody from the desk drove in this time.</div>';
    }
    $('#ptDays').onchange = loadPartTime;

    // ===== Repeating trips (shared with the front desk: App.repeats) =====
    const loadRepeats = () => App.repeats.load($('#repeatsList')); const repeatForm = (r) => App.repeats.form(r);
    $('#repeatsCard').addEventListener('click', (e) => {
      if (e.target.closest('[data-rep-add]')) return repeatForm();
      const row = e.target.closest('[data-rid]'); if (row && e.target.closest('[data-rep-edit]')) repeatForm(App.repeats.find(row.dataset.rid));
    });

    // ===== Settings → Rides: hours & pause =====
    function loadHours() {
      if (!featureOn('hours')) return;
      const s = App.settings;
      $('#hPaused').checked = s.shuttle_paused === '1'; $('#hNote').value = s.paused_note || ''; $('#hNoteEs').value = s.paused_note_es || '';
      $('#hWho').value = s.who_rides || ''; $('#hWhoEs').value = s.who_rides_es || ''; $('#hAsk').checked = s.qualify_ask === '1';
    }
    $('#hSave').onclick = async () => {
      try {
        const r = await api('/api/settings', { method: 'PATCH', body: { shuttle_paused: $('#hPaused').checked ? '1' : '0', paused_note: $('#hNote').value.trim(), paused_note_es: $('#hNoteEs').value.trim(),
          who_rides: $('#hWho').value.trim(), who_rides_es: $('#hWhoEs').value.trim(), qualify_ask: $('#hAsk').checked ? '1' : '0' } });
        Object.assign(App.settings, r.settings || {}); flash($('#hMsg'), $('#hPaused').checked ? 'Saved. The shuttle is paused.' : 'Saved.', true);
      } catch (err) { flash($('#hMsg'), err.message); }
    };

    // ===== Settings → Help: what rules apply =====
    function paintRules() {
      const seats = Number($('#rSeats').value); const pay = $('#rPay').value; const inter = $('#rState').value === 'yes';
      const paid = pay !== 'none';
      const out = [];
      const tool = (t) => ` <span class="small muted">(${t})</span>`;
      if (seats >= 16) {
        out.push(`<b>Drivers need a commercial license (CDL) with a passenger (P) endorsement</b> for a van built for 16 or more people, driver included.${tool('Papers: add each license')}`);
        out.push(`<b>Drug and alcohol testing</b> for CDL drivers, and checks in the FMCSA Drug &amp; Alcohol Clearinghouse.${tool('Papers: drug test dates')}`);
      }
      if (inter && paid && seats >= 9) {
        out.push(`<b>A USDOT number</b> for your business (free, from FMCSA). Courtesy shuttles count as “paid” when the ride is part of what customers buy.`);
        out.push(`<b>Driver files</b>: a medical card, a yearly driving record check (MVR) and a signed policy for each driver.${tool('Papers: license, medical card, driving record, signed policy')}`);
        out.push(`<b>Daily van inspections</b> and repair records.${tool('Pre-shift checklist, Repairs & van costs')}`);
        out.push(`<b>An accident register</b> kept for 3 years.${tool('Problem reports → Register (CSV), and the insurance packet')}`);
        out.push(`<b>Hours-of-service limits</b> for drivers.${tool('Timesheets')}`);
        if (pay === 'fare') out.push('<b>Operating authority (an MC number)</b> and proof of insurance on file, because riders pay a fare across state lines.');
        out.push('<b>Minimum insurance</b> for passenger carriers is set by FMCSA by van size. Ask your agent to confirm your limits.');
      }
      if (!inter && seats >= 9) out.push('<b>Your state’s rules apply.</b> Many states copy the federal driver file, inspection and accident register rules for vans this size. Your state DOT can tell you.');
      if (seats <= 8 && !(seats >= 16)) out.push('Vans for 8 or fewer people (driver included) usually fall outside the federal passenger-carrier rules. Your insurer and your state may still ask for driver records and checks.');
      out.push(`<b>Accessible service</b>: a business that runs a shuttle for the public, like a hotel, usually has to offer equal service to riders who use a wheelchair, either with an accessible van or another way that’s just as good.${tool('Accessible rides')}`);
      out.push(`<b>Good habits any insurer likes</b>: driver license copies and record checks on file, pre-shift checks, an accident report with photos, and no phone use while driving.${tool('Papers, Pre-shift checklist, Problem reports, Safe driving')}`);
      $('#rulesOut').innerHTML = `<ul>${out.map((x) => `<li>${x}</li>`).join('')}</ul>`;
    }
    ['#rSeats', '#rPay', '#rState'].forEach((s) => { $(s).onchange = paintRules; }); paintRules();

    // ===== Getting started =====
    async function loadFirstSteps(fs) {
      const box = $('#firstSteps'); if (!box) return;
      try { fs = fs || await api('/api/admin/first-steps'); } catch { box.hidden = true; return; }
      box.hidden = !fs.show; if (!fs.show) return;
      $('#fsCount').textContent = `${fs.done} of ${fs.of} done`;
      $('#fsBar').style.width = `${Math.round((fs.done / fs.of) * 100)}%`;
      const driverUrl = `${App.baseUrl || location.origin}/driver`;
      const next = fs.steps.find((x) => !x.done && !x.optional);
      $('#fsList').innerHTML = fs.steps.map((x) => {
        const act = x.done ? '' : x.go === 'newride' ? '<button type="button" class="btn-sm" data-fs-ride>＋ New ride</button>'
          : x.go ? `<a class="btn btn-sm ${x === next ? '' : 'btn-ghost'}" href="${esc(x.go)}">${x.key === 'place' ? 'Settings' : x.key === 'van' ? 'Vehicles' : x.key === 'qr' ? 'QR codes' : 'People'}</a>` : '';
        const mark = !x.done && (x.key === 'qr' || x.key === 'desk') ? `<button type="button" class="btn-ghost btn-sm" data-fs-done="${x.key}">${x.key === 'desk' ? 'Skip' : 'Done'}</button>` : '';
        const extra = x.key === 'shift' && !x.done ? `<div class="small"><span>Driver page:</span> <a href="${esc(driverUrl)}" target="_blank" rel="noopener">${esc(driverUrl)}</a></div>` : '';
        return `<li class="${x.done ? 'is-done' : ''}${x === next ? ' is-next' : ''}"><span class="fs-tick" aria-hidden="true">${x.done ? '✓' : ''}</span>
          <div class="fs-text"><b>${esc(x.label)}</b>${x.optional ? ' <span class="small muted">(if you need it)</span>' : ''}${x.done ? '<span class="sr-only"> (done)</span>' : `<div class="small muted">${esc(x.why)}</div>${extra}`}</div>
          <div class="fs-act">${act}${mark}</div></li>`;
      }).join('');
    }
    document.addEventListener('click', async (e) => {
      if (e.target.closest('[data-fs-ride]')) { const b = document.getElementById('mgrNewRide'); if (b) b.click(); return; }
      const d = e.target.closest('[data-fs-done]');
      if (d) { try { loadFirstSteps(await api('/api/admin/first-steps', { body: { done: d.dataset.fsDone } })); } catch (err) { alert(err.message); } return; }
      if (e.target.closest('[data-fs-hide]')) { try { await api('/api/admin/first-steps', { body: { hide: true } }); } catch { /* fine */ } $('#firstSteps').hidden = true; }
    });
    App.markFirstStep = (k) => api('/api/admin/first-steps', { body: { done: k } }).then(loadFirstSteps).catch(() => {});
    setInterval(() => { const box = $('#firstSteps'); if (box && !box.hidden && !document.hidden && dashPane && !dashPane.classList.contains('hidden')) loadFirstSteps(); }, 20000);

    // ===== load what's on screen =====
    function onShow() {
      const [tab, sub] = location.hash.slice(1).split('/');
      if (!tab || tab === 'dash') loadFirstSteps();
      if (tab === 'vehicles') { loadPapers(); loadCosts(); loadLoans(); loadPlaces(); loadLoops(); }
      if (tab === 'reports') { loadDriving(); loadTrips(); loadAccessible(); loadPartTime(); loadDays(); }
      if (tab === 'history') loadRepeats();
      if (tab === 'settings' && sub === 'rides') loadHours();
    }
    window.addEventListener('hashchange', onShow); onShow();
  }
})();
