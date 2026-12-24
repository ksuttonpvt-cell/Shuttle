/* Shared by the manager page and the front desk: the crew car log, repeating trips and "drive the shuttle".
   Each piece shows only when it's switched on under Settings → Features. */
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const errBox = (el, err) => { el.innerHTML = `<div class="alert alert-err">${App.esc(err.message)}</div>`; };
  const options = (list, cur, blank) => `${blank != null ? `<option value="">${App.esc(blank)}</option>` : ''}${list.map((x) => `<option value="${x.id}" ${String(x.id) === String(cur) ? 'selected' : ''}>${App.esc(x.name)}</option>`).join('')}`;
  const todayStr = () => new Date().toLocaleDateString('en-CA');
  const ctx = () => ({ api: App.api, esc: App.esc, fmtTime: App.fmtTime, flash: App.flash, modal: App.modal, featureOn: App.featureOn });
  let loans = null; let loanBox = null;
  async function loadLoans(box = loanBox) {
    const { api, esc, fmtTime, featureOn } = ctx();
    if (!featureOn('crewcar') || !box) return; if (box.isConnected) loanBox = box;
    try { loans = await api('/api/car-loans'); } catch (err) { return errBox(box, err); }
    const t = (iso) => fmtTime(iso);
    box.innerHTML = (loans.out.length ? `<h3 style="margin:.3rem 0">Out now</h3>${loans.out.map((l) => `<div class="loan-row" data-lid="${l.id}"><div><b>${esc(l.vehicle_name || 'Car')}</b> · ${esc(l.who)}${l.company ? ` <span class="muted">(${esc(l.company)})</span>` : ''}
        <div class="small ${l.late ? 'late' : 'muted'}">Out ${esc(t(l.out_at))}${l.due_at ? ` · ${l.late ? 'was due' : 'due'} ${esc(t(l.due_at))}` : ''}${l.out_miles != null ? ` · ${l.out_miles.toLocaleString()} mi` : ''}${l.out_fuel ? ` · fuel ${esc(l.out_fuel)}` : ''}</div></div>
        <button type="button" class="btn-sm" data-loan-back>It’s back</button></div>`).join('')}` : '<div class="empty">No cars out.</div>')
      + (loans.back.length ? `<details style="margin-top:.5rem"><summary class="small">Back (last ${loans.back.length})</summary>${loans.back.map((l) => `<div class="loan-row"><div>${esc(l.vehicle_name || 'Car')} · ${esc(l.who)}${l.company ? ` (${esc(l.company)})` : ''}<div class="small muted">${esc(t(l.out_at))} → ${esc(t(l.in_at))}${l.miles != null ? ` · ${l.miles} mi` : ''}${l.in_fuel ? ` · fuel ${esc(l.in_fuel)}` : ''}</div></div></div>`).join('')}</details>` : '');
  }
  App.carLoanOut = async (after) => {
    const { api, esc, flash, modal } = ctx();
    if (!loans) await loadLoans(document.createElement('div'));
    const free = loans.cars.filter((c) => !c.out);
    const m = modal(`<h2>🚗 Car out</h2><form>
      <label>Car</label><select name="vehicle_id" required>${free.map((c) => `<option value="${c.id}">${esc(c.name)}${c.use === 'shuttle' ? ' (shuttle)' : ''}</option>`).join('')}</select>
      <div class="row"><div><label>Who’s taking it *</label><input name="who" required maxlength="80"></div><div><label>Crew, tail number or room</label><input name="company" maxlength="80"></div></div>
      <div class="row"><div><label>Phone</label><input name="phone" type="tel" maxlength="30"></div><div><label>Back in</label><select name="hours"><option value="">Not set</option><option value="1">1 hour</option><option value="2">2 hours</option><option value="4" selected>4 hours</option><option value="8">8 hours</option><option value="24">1 day</option><option value="48">2 days</option></select></div></div>
      <div class="row"><div><label>Miles now</label><input name="out_miles" type="number" min="0" inputmode="numeric"></div><div><label>Fuel</label><select name="out_fuel"><option value="">—</option>${loans.fuel_levels.map((x) => `<option>${x}</option>`).join('')}</select></div></div>
      <label>Note</label><input name="note" maxlength="300">
      <div class="msg"></div><div class="actions"><button ${free.length ? '' : 'disabled'}>Log it</button><button type="button" class="btn-ghost" data-close>Cancel</button></div>${free.length ? '' : '<p class="small muted">No car is free.</p>'}</form>`);
    const f = $('form', m);
    f.onsubmit = async (e) => { e.preventDefault(); const body = Object.fromEntries(new FormData(f)); if (body.out_miles === '') delete body.out_miles; if (!body.hours) delete body.hours;
      try { await api('/api/car-loans', { body }); m.close(); (after || loadLoans)(); } catch (err) { flash($('.msg', m), err.message); } };
  };
  App.carLoanBack = async (id, after) => {
    const { api, flash, modal } = ctx();
    const m = modal(`<h2>Car back</h2><form><div class="row"><div><label>Miles now</label><input name="in_miles" type="number" min="0" inputmode="numeric"></div><div><label>Fuel</label><select name="in_fuel"><option value="">—</option>${(loans ? loans.fuel_levels : ['empty', '1/4', '1/2', '3/4', 'full']).map((x) => `<option>${x}</option>`).join('')}</select></div></div>
      <label>Note (damage, smell, items left)</label><input name="note" maxlength="300"><div class="msg"></div><div class="actions"><button>Save</button><button type="button" class="btn-ghost" data-close>Cancel</button></div></form>`);
    const f = $('form', m);
    f.onsubmit = async (e) => { e.preventDefault(); const body = Object.fromEntries(new FormData(f)); if (body.in_miles === '') delete body.in_miles;
      try { await api(`/api/car-loans/${id}/back`, { body }); m.close(); (after || loadLoans)(); } catch (err) { flash($('.msg', m), err.message); } };
  };

  const DAYN = window.StaffLang && window.StaffLang.es ? ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'] : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  let reps = []; let repBox = null;
  async function loadRepeats(box = repBox) {
    const { api, esc, fmtTime, featureOn } = ctx();
    if (!featureOn('repeats') || !box) return; repBox = box;
    try { reps = (await api('/api/repeats')).repeats; } catch (err) { return errBox(box, err); }
    box.innerHTML = reps.length ? reps.map((r) => `<div class="rep-row" data-rid="${r.id}"><div><b>${esc(r.label || r.customer_name)}</b>${r.active ? '' : ' <span class="badge s-cancelled">Paused</span>'} · <span>${r.type === 'pickup' ? 'Pick up' : 'Drop off'}</span> ${esc(r.time)} · <span>${r.days.length === 7 ? 'every day' : r.days.map((d) => DAYN[d]).join(', ')}</span>
        <div class="small muted">📍 ${esc(r.address)} · ${r.passengers} rider${r.passengers === 1 ? '' : 's'}${r.bags != null ? ` · ${r.bags} bags` : ''}${r.flight ? ` · ✈️ ${esc(r.flight)}` : ''}${r.next ? ` · next ${esc(fmtTime(r.next))}` : ''}</div></div>
      <button type="button" class="btn-ghost btn-sm" data-rep-edit>Edit</button></div>`).join('') : '<div class="empty">No repeating trips.</div>';
  }
  function repeatForm(r = {}, after) {
    const { api, esc, flash, modal, featureOn } = ctx();
    const days = r.days || [1, 2, 3, 4, 5];
    const m = modal(`<h2>${r.id ? 'Edit' : 'Add'} a repeating trip</h2><form>
      <div class="seg"><input type="radio" name="type" value="pickup" id="rpu" ${r.type !== 'dropoff' ? 'checked' : ''}><label for="rpu">⬆ Pick up</label><input type="radio" name="type" value="dropoff" id="rdo" ${r.type === 'dropoff' ? 'checked' : ''}><label for="rdo">⬇ Drop off</label></div>
      <div class="row"><div><label>Who *</label><input name="customer_name" required maxlength="120" value="${esc(r.customer_name || '')}" placeholder="United crew"></div><div><label>Phone</label><input name="customer_phone" type="tel" value="${esc(r.customer_phone || '')}"></div></div>
      <label>Address *</label><div data-where></div><input type="hidden" name="address" value="${esc(r.address || '')}"><input type="hidden" name="lat" value="${r.lat ?? ''}"><input type="hidden" name="lng" value="${r.lng ?? ''}">
      <div class="small muted" data-addr>${r.address ? `📍 ${esc(r.address)}` : ''}</div>
      <div class="row"><div><label>Time *</label><input name="time" type="time" required value="${esc(r.time || '07:00')}"></div><div><label>Riders</label><input name="passengers" type="number" min="1" max="15" value="${r.passengers || 1}"></div><div><label>Bags</label><input name="bags" type="number" min="0" max="60" value="${r.bags ?? ''}"></div></div>
      <label>Days</label><div class="chips" data-days>${DAYN.map((d, i) => `<label class="check" style="margin:0 .4rem 0 0"><input type="checkbox" value="${i}" ${days.includes(i) ? 'checked' : ''}> ${d}</label>`).join('')}</div>
      <div class="row"><div><label>From (optional)</label><input name="from_day" type="date" value="${esc(r.from_day || '')}"></div><div><label>Until (optional)</label><input name="until_day" type="date" value="${esc(r.until_day || '')}"></div></div>
      ${featureOn('flights') ? `<label>Flight</label><input name="flight" maxlength="12" value="${esc(r.flight || '')}" translate="no">` : ''}
      <label>Note for the driver</label><input name="notes" maxlength="500" value="${esc(r.notes || '')}">
      ${featureOn('accessible') ? `<label class="check"><input type="checkbox" name="accessible" ${r.accessible ? 'checked' : ''}> ♿ Needs a wheelchair-accessible van</label>` : ''}
      ${r.id ? `<label class="check"><input type="checkbox" name="active" ${r.active ? 'checked' : ''}> Booking these rides</label>` : ''}
      <div class="msg"></div><div class="actions"><button>Save</button><button type="button" class="btn-ghost" data-close>Cancel</button>${r.id ? '<button type="button" class="btn-ghost btn-danger-text" data-del>Delete</button>' : ''}</div></form>`);
    const f = $('form', m); $('.modal', m).style.maxWidth = '620px';
    const box = $('[data-where]', f);
    box.innerHTML = '<input placeholder="Search an address, or tap the map" autocomplete="off" data-q><div data-results></div><div class="map map-sm" data-map style="margin-top:.4rem"></div>';
    const s = App.settings; const map = App.makeMap($('[data-map]', box), r.lat != null ? r : { lat: Number(s.dealer_lat), lng: Number(s.dealer_lng) }, 12);
    const q = $('[data-q]', box); q.value = r.address || '';
    App.addressPicker({ input: q, results: $('[data-results]', box), map, onPick: ({ lat, lng }) => { f.elements.lat.value = lat; f.elements.lng.value = lng; f.elements.address.value = q.value; $('[data-addr]', f).textContent = `📍 ${q.value}`; } });
    q.addEventListener('input', () => { f.elements.address.value = q.value; });
    setTimeout(() => map.invalidateSize(), 80);
    f.onsubmit = async (e) => { e.preventDefault(); const body = Object.fromEntries(new FormData(f));
      body.days = [...f.querySelectorAll('[data-days] input:checked')].map((x) => Number(x.value)); body.accessible = !!(f.elements.accessible && f.elements.accessible.checked); if (r.id) body.active = !!f.elements.active.checked;
      try { await api(r.id ? `/api/repeats/${r.id}` : '/api/repeats', { method: r.id ? 'PATCH' : 'POST', body }); m.close(); (after || loadRepeats)(); } catch (err) { flash($('.msg', m), err.message); } };
    const del = $('[data-del]', m); if (del) del.onclick = async () => { if (!confirm('Delete this repeating trip? Rides already booked stay.')) return; await api(`/api/repeats/${r.id}`, { method: 'DELETE' }); m.close(); (after || loadRepeats)(); };
  }
  // ---------- Drive the shuttle (desk staff who also drive) ----------
  // box: where the button and "Maria is out driving" go.
  async function quickDrive(box) {
    const { api, esc, featureOn, flash } = ctx();
    if (!featureOn('quickdrive') || !box) return;
    let d; try { d = await api('/api/quickdrive'); } catch { box.innerHTML = ''; return; }
    const others = d.out_driving.length ? `<span class="small muted">${d.out_driving.map((u) => `🚐 ${esc(u.name)}${u.van ? ` (${esc(u.van)})` : ''}`).join(', ')} ${d.out_driving.length === 1 ? 'is' : 'are'} out driving</span>` : '';
    if (!d.can) { box.innerHTML = others; return; }
    box.innerHTML = d.on_duty
      ? `<span class="small"><b>🚐 You’re driving${d.vehicle ? ` ${esc(d.vehicle.name)}` : ''}.</b> <a href="/driver.html">Open the driver page</a></span> <button type="button" class="btn-ghost btn-sm" data-qd-stop>Back at the desk</button> ${others}<span class="small" data-qd-msg></span>`
      : `<button type="button" class="btn-ghost btn-sm" data-qd-start ${d.vans.length ? '' : 'disabled title="No van is free"'}>🚐 Drive the shuttle</button>${d.vans.length > 1 ? ` <select class="btn-sm" data-qd-van aria-label="Van">${options(d.vans, d.suggested)}</select>` : ''} ${others}<span class="small" data-qd-msg></span>`;
    const msg = $('[data-qd-msg]', box);
    const start = $('[data-qd-start]', box); if (start) start.onclick = async () => {
      const van = $('[data-qd-van]', box);
      try { await api('/api/quickdrive/start', { body: { vehicle_id: van ? van.value : d.suggested } }); location.href = '/driver.html'; } catch (err) { flash(msg, err.message); }
    };
    const stop = $('[data-qd-stop]', box); if (stop) stop.onclick = async () => {
      try { await api('/api/quickdrive/stop', { body: {} }); quickDrive(box); } catch (err) { flash(msg, err.message); }
    };
  }
  App.quickDrive = quickDrive;

  // ---------- Who has what: a column per driver with every ride they have, and the rides nobody has ----------
  // el: where it goes. onPick(rideId): open that ride. Returns { refresh }.
  function lanes(el, { onPick } = {}) {
    const { esc } = App;
    const clock = (iso) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const STEP = { requested: 'Waiting for a driver', assigned: 'Up next', en_route: 'On the way', onboard: 'On board' };
    let data = null;
    const rideRow = (r, { pick = false, drivers = [] } = {}) => {
      const up = r.type === 'pickup';
      const step = r.status === 'en_route' && r.arrived ? 'Driver is there' : STEP[r.status];
      const time = r.status === 'onboard' ? '' : r.eta ? `ETA ${clock(r.eta)}` : clock(r.scheduled_at);
      return `<button type="button" class="lane-ride s-${r.status}${r.late_min ? ' is-late' : ''}${r.urgent ? ' is-urgent' : ''}" data-ride="${r.id}">
        <span class="lane-kind ${up ? 'up' : 'down'}" aria-hidden="true">${up ? '⬆' : '⬇'}</span>
        <span class="lane-main"><span><b>${esc(r.customer)}</b>${r.passengers > 1 ? ` <span class="muted">+${r.passengers - 1}</span>` : ''}${r.accessible ? ' ♿' : ''}${r.urgent ? ' <span class="badge s-urgent">Urgent</span>' : ''}</span>
          <span class="small">${up ? 'Pick up' : 'Drop off'} · ${esc(step)}${time ? ` · ${esc(time)}` : ''}${r.late_min ? ` · <b class="late">${r.late_min} min late</b>` : ''}</span>
          <span class="small muted lane-addr">${esc(r.address)}</span>
          ${r.booked_by ? `<span class="small muted">Booked by ${esc(r.booked_by)}</span>` : ''}
          ${pick ? (r.offered_to ? `<span class="small">⏳ Offered to ${esc(r.offered_to.split(' ')[0])}</span>` : '') : ''}</span></button>
        ${pick && drivers.length ? `<label class="lane-give small"><span class="sr-only">Give ${esc(r.customer)}'s ride to</span><select data-give="${r.id}"><option value="">Give to…</option>${drivers.map((d) => `<option value="${d.id}">${esc(d.name.split(' ')[0])}${d.rides.length ? ` (${d.rides.length})` : ' (free)'}</option>`).join('')}</select></label>` : ''}`;
    };
    function render() {
      if (!data) return;
      const on = data.drivers.filter((d) => d.on_duty);
      const col = (d) => {
        const seats = d.seats ? ` · ${d.on_board}/${d.seats} seats` : d.on_board ? ` · ${d.on_board} on board` : '';
        const state = !d.on_duty ? '<span class="badge s-cancelled">Off shift</span>' : d.on_break ? `<span class="badge s-requested">On ${esc(d.on_break.kind)}</span>` : !d.rides.length ? '<span class="badge s-completed">Free</span>' : '';
        return `<section class="lane" aria-label="${esc(d.name)}"><header class="lane-head"><div><b>🚐 ${esc(d.name)}</b> ${state}</div>
          <div class="small muted">${esc(d.van || 'No van picked')}${seats}${d.rides.length ? ` · ${d.rides.length} ride${d.rides.length === 1 ? '' : 's'}` : ''}${d.free_at ? ` · free about ${esc(clock(d.free_at))}` : ''}</div></header>
          <div class="lane-list">${d.rides.map((r) => rideRow(r)).join('') || '<div class="empty small">Nothing yet.</div>'}</div></section>`;
      };
      const html = `<div class="lanes">
        <section class="lane lane-wait" aria-label="Waiting for a driver"><header class="lane-head"><div><b>⏳ Waiting for a driver</b> ${data.waiting.length ? `<span class="badge s-requested">${data.waiting.length}</span>` : ''}</div>
          <div class="small muted">The closest free driver is offered each one.</div></header>
          <div class="lane-list">${data.waiting.slice(0, 30).map((r) => `<div class="lane-item">${rideRow(r, { pick: true, drivers: on })}</div>`).join('') || '<div class="empty small">✅ Every ride has a driver.</div>'}${data.waiting.length > 30 ? `<div class="small muted">+ ${data.waiting.length - 30} more in the queue</div>` : ''}</div></section>
        ${data.drivers.map(col).join('') || '<section class="lane"><div class="empty small">Nobody on shift right now.</div></section>'}
      </div><p class="small muted" style="margin:.5rem 0 0">Updated ${esc(clock(data.at))}. Each driver’s rides are in the order they’ll do them.</p>`;
      // Vans move and rides change all the time: redraw only when something changed, not while a
      // Give to… list is open, and keep the sideways scroll.
      if (html === el._html || el.contains(document.activeElement) && document.activeElement.matches('select')) return;
      // Keep the same scroll box and change only what's inside, so a scroll bar drag is never cut off.
      const box = el.querySelector(':scope > .lanes'); const t = document.createElement('div'); t.innerHTML = html;
      const nb = t.querySelector(':scope > .lanes'); const foot = el.querySelector(':scope > p'); const nf = t.querySelector(':scope > p');
      if (box && nb && foot && nf) { const x = box.scrollLeft; box.innerHTML = nb.innerHTML; box.scrollLeft = x; foot.innerHTML = nf.innerHTML; }
      else el.innerHTML = html;
      el._html = html;
    }
    el.addEventListener('focusout', () => setTimeout(render, 0)); // a Give to… list closed
    el.addEventListener('click', (e) => { const b = e.target.closest('[data-ride]'); if (b && onPick) onPick(Number(b.dataset.ride)); });
    el.addEventListener('change', async (e) => {
      const sel = e.target.closest('[data-give]'); if (!sel || !sel.value) return;
      try { await App.api(`/api/rides/${sel.dataset.give}`, { method: 'PATCH', body: { driver_id: Number(sel.value) } }); refresh(); }
      catch (err) { sel.value = ''; alert(err.message); }
    });
    async function refresh() { try { data = await App.api('/api/desk/lanes'); render(); } catch (err) { el.innerHTML = `<div class="alert alert-err">${esc(err.message)}</div>`; } }
    setInterval(render, 60000);
    return { refresh };
  }
  App.lanes = lanes;

  App.carLoans = { load: loadLoans };
  App.repeats = { load: loadRepeats, form: repeatForm, find: (id) => reps.find((r) => String(r.id) === String(id)) };
})();
