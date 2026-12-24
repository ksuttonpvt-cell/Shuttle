/* Ride form + ride cards used by the advisor and admin pages. */
const Rides = (() => {
  const { esc, $, $$, api, fmtTime, relTime, statusBadge, typeBadge, toLocalInput } = App;

  function formHtml(r = {}) {
    const when = r.scheduled_at ? new Date(r.scheduled_at) : new Date(Date.now() + 30 * 60000);
    const type = r.type || 'pickup';
    return `
      <div class="seg">
        <input type="radio" name="type" value="pickup" id="t-pu-${r.id || 'n'}" ${type === 'pickup' ? 'checked' : ''}><label for="t-pu-${r.id || 'n'}">⬆ Pick up<br><span class="small">customer → ${App.place()}</span></label>
        <input type="radio" name="type" value="dropoff" id="t-do-${r.id || 'n'}" ${type === 'dropoff' ? 'checked' : ''}><label for="t-do-${r.id || 'n'}">⬇ Drop off<br><span class="small">${App.place()} → customer</span></label>
      </div>
      <div class="row">
        <div><label>Customer name *</label><input name="customer_name" required value="${esc(r.customer_name)}"></div>
        <div><label>Mobile phone</label><input name="customer_phone" type="tel" value="${esc(r.customer_phone)}"></div>
      </div>
      <label>Email</label><input name="customer_email" type="email" value="${esc(r.customer_email)}">
      <label>Best way to reach them</label><select name="reach_by"><option value="">Text or call</option><option value="text"${r.reach_by === 'text' ? ' selected' : ''}>Text</option><option value="call"${r.reach_by === 'call' ? ' selected' : ''}>Call</option></select>
      ${roField(r.ro_number)}
      <label data-addr-label>Address *</label>
      <input name="address" required autocomplete="off" placeholder="Start typing, or tap the map" value="${esc(r.address)}">
      <div data-results></div>
      <input type="hidden" name="lat" value="${r.lat ?? ''}"><input type="hidden" name="lng" value="${r.lng ?? ''}">
      <div class="map map-sm" data-map style="margin-top:.5rem"></div>
      <div class="small muted" data-pinmsg>${r.lat != null ? '📍 Location set' : 'Tip: tap the map to drop an exact pin.'}</div>
      <div class="row">
        <div><label>Date &amp; time *</label><input name="scheduled_at" type="datetime-local" required value="${toLocalInput(when)}"></div>
        <div><label>Passengers</label><input name="passengers" type="number" min="1" max="15" value="${r.passengers || 1}"></div>
      </div>
      ${extraFields(r, { isNew: !r.id })}
      <label>Notes for the driver</label><textarea name="notes" placeholder="Gate code, which door, wheelchair, car seat…">${esc(r.notes)}</textarea>
      <label>Texts and tracking page in</label><select name="lang"><option value="en">English</option><option value="es"${r.lang === 'es' ? ' selected' : ''}>Español</option></select>
      <label class="check"><input type="checkbox" name="priority" value="urgent" ${r.priority === 'urgent' ? 'checked' : ''}> Urgent — move to the front of the line</label>
      <div data-urgent-wrap ${r.priority === 'urgent' ? '' : 'hidden'}><label>Why is it urgent? *</label><input name="urgent_reason" maxlength="300" value="${esc(r.urgent_reason)}" placeholder="e.g. Customer has a flight at 2 PM"></div>`;
  }

  // Accessible van, flight, bags and the ride back: only when those parts are switched on.
  const on = (k) => App.featureOn(k);
  function extraFields(r = {}, { isNew = false } = {}) {
    const flights = on('flights'); const bags = on('flights') || on('repeats');
    const parts = [];
    if (flights || bags) parts.push(`<div class="row">${flights ? `<div><label>Flight</label><input name="flight" maxlength="12" placeholder="UA 1234" autocapitalize="characters" value="${esc(r.flight || '')}" translate="no"></div>` : ''}${bags ? `<div><label>Bags</label><input name="bags" type="number" min="0" max="60" inputmode="numeric" value="${r.bags ?? ''}"></div>` : ''}</div>`);
    if (on('accessible')) parts.push(`<label class="check"><input type="checkbox" name="accessible" value="1" ${r.accessible ? 'checked' : ''}> ♿ Needs a wheelchair-accessible van</label>`);
    if (isNew && on('returns')) parts.push(`<details class="ride-back"><summary>↩️ Book the ride back too (another day)</summary><div class="row"><div><label>Ride back: date &amp; time</label><input name="return_at" type="datetime-local"></div>${flights ? '<div><label>Flight back</label><input name="return_flight" maxlength="12" placeholder="UA 99" autocapitalize="characters" translate="no"></div>' : ''}</div></details>`);
    return parts.join('');
  }
  const rideTags = (r) => App.rideTags(r);

  // RO number, only when a manager turned them on (Settings → Rides), for warranty shuttle claims.
  const roOn = () => App.settings && App.settings.ro_numbers === '1';
  const roField = (v = '') => (roOn() ? `<label>RO number <span class="muted">(for warranty claims)</span></label><input name="ro_number" maxlength="30" autocomplete="off" translate="no" value="${esc(v || '')}">` : '');

  // "Which service advisor is this customer with?" (BDC books rides for advisors).
  function advisorPick(advisors, current = '', required = true) {
    if (!advisors || !advisors.length) return '';
    return `<label>Service advisor${required ? ' *' : ''}</label>
      <select name="advisor_id" ${required ? 'required' : ''}>
        <option value="">— Pick the customer's advisor —</option>
        ${advisors.map((a) => `<option value="${a.id}" ${a.id === Number(current) ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}
      </select>
      <div class="small muted">They get a notification that this ride is theirs.</div>`;
  }

  // Wires up map + address search inside a form. Returns a reset function.
  function wireForm(form) {
    const map = App.makeMap($('[data-map]', form), { lat: Number(App.settings.dealer_lat), lng: Number(App.settings.dealer_lng) }, 12);
    App.dealerMarker(map, App.settings);
    const picker = App.addressPicker({
      input: form.elements.address, results: $('[data-results]', form), map,
      onPick: ({ lat, lng }) => {
        form.elements.lat.value = lat.toFixed(6); form.elements.lng.value = lng.toFixed(6);
        const note = App.distanceNote(lat, lng);
        const el = $('[data-pinmsg]', form);
        el.textContent = note.text; el.classList.toggle('late', !note.ok);
      },
    });
    if (form.elements.lat.value) picker.set(Number(form.elements.lat.value), Number(form.elements.lng.value));
    // Typing a new address clears the old pin, so a stale location is never saved.
    form.elements.address.addEventListener('input', () => {
      form.elements.lat.value = ''; form.elements.lng.value = '';
      $('[data-pinmsg]', form).textContent = 'Pick a search result or tap the map to set the exact spot.';
    });
    // Urgent needs a reason: show the box and make it required only when urgent is picked.
    const syncUrgent = (focus = true) => {
      const pr = form.elements.priority;
      const urgent = pr instanceof RadioNodeList ? pr.value === 'urgent' : pr.checked;
      const wrap = $('[data-urgent-wrap]', form);
      wrap.hidden = !urgent; form.elements.urgent_reason.required = urgent;
      if (focus && urgent && !form.elements.urgent_reason.value) setTimeout(() => form.elements.urgent_reason.focus(), 30);
    };
    form.addEventListener('change', (e) => { if (e.target.name === 'priority') syncUrgent(); });
    syncUrgent(false); // a ride that's already urgent needs its reason kept
    setTimeout(() => map.invalidateSize(), 200);
    return { map, syncUrgent, reset() { picker.reset(); $('[data-pinmsg]', form).textContent = 'Tip: tap the map to drop an exact pin.'; },
      // Fill the address (and its pin) without searching, e.g. a returning customer's usual place.
      setPlace(address, lat, lng) {
        form.elements.address.value = address || '';
        if (lat != null && lng != null) {
          form.elements.lat.value = Number(lat).toFixed(6); form.elements.lng.value = Number(lng).toFixed(6); picker.set(Number(lat), Number(lng));
          const note = App.distanceNote(Number(lat), Number(lng)); const el = $('[data-pinmsg]', form); el.textContent = note.text; el.classList.toggle('late', !note.ok);
        }
      } };
  }

  // New-ride form for advisors, one question at a time:
  // ride type -> customer -> location -> time & people -> urgent or regular (+ notes, review).
  function stepFormHtml({ advisors = null } = {}) {
    const when = new Date(Date.now() + 30 * 60000);
    return `
      <div class="progress" data-progress></div>
      <section data-step="type" data-title="Ride" data-auto>
        <h3 class="step-q">Is this a pick up or a drop off?</h3>
        <div class="seg" hidden>
          <input type="radio" name="type" value="pickup" id="t-pu-n" checked><label for="t-pu-n">Pick up</label>
          <input type="radio" name="type" value="dropoff" id="t-do-n"><label for="t-do-n">Drop off</label>
        </div>
        <div class="choice-grid">
          <button type="button" class="choice" data-choose="pickup" data-next-on-click><span class="choice-icon">⬆</span><b>Pick up</b><span>Bring the customer to the ${App.place()}</span></button>
          <button type="button" class="choice" data-choose="dropoff" data-next-on-click><span class="choice-icon">⬇</span><b>Drop off</b><span>Take the customer from the ${App.place()}</span></button>
        </div>
      </section>
      <section data-step="customer" data-title="Customer" hidden>
        <h3 class="step-q">Customer name and phone</h3>
        <label>Customer name *</label><input name="customer_name" required autocomplete="off">
        <label>Mobile phone</label><input name="customer_phone" type="tel" autocomplete="off" placeholder="For the tracking link and texts">
        <label>Best way to reach them</label><select name="reach_by"><option value="">Text or call</option><option value="text">Text</option><option value="call">Call</option></select>
        <label>Email</label><input name="customer_email" type="email" autocomplete="off">
        ${roField()}
        ${advisorPick(advisors)}
      </section>
      <section data-step="where" data-title="Location" hidden>
        <h3 class="step-q" data-addr-label>Where are we picking them up?</h3>
        <input name="address" required autocomplete="off" placeholder="Start typing an address, or tap the map">
        <div data-results></div>
        <input type="hidden" name="lat"><input type="hidden" name="lng">
        <div class="map map-sm" data-map style="margin-top:.5rem"></div>
        <div class="small muted" data-pinmsg>Tip: tap the map to drop an exact pin.</div>
      </section>
      <section data-step="when" data-title="Time &amp; people" hidden>
        <div class="chips" style="margin:0 0 .3rem">
          <button type="button" data-in="0">Now</button><button type="button" data-in="15">In 15 min</button>
          <button type="button" data-in="30">In 30 min</button><button type="button" data-in="60">In 1 hour</button>
        </div>
        <div class="row">
          <div><label>Date &amp; time *</label><input name="scheduled_at" type="datetime-local" required value="${toLocalInput(when)}"></div>
          <div><label>People riding</label><input name="passengers" type="number" min="1" max="15" value="1" inputmode="numeric"></div>
        </div>
        <div class="alert alert-warn small" data-wait-note hidden></div>
        ${extraFields({}, { isNew: true })}
      </section>
      <section data-step="priority" data-title="Urgent?" hidden>
        <h3 class="step-q">Is it urgent, or do they just need a ride?</h3>
        <div class="choice-grid">
          <label class="choice choice-radio"><input type="radio" name="priority" value="normal" checked><span class="choice-icon">🙂</span><b>Just needs a ride</b><span>Goes in line by time</span></label>
          <label class="choice choice-radio"><input type="radio" name="priority" value="urgent"><span class="choice-icon">🚨</span><b>Urgent</b><span>Move to the front of the line</span></label>
        </div>
        <div data-urgent-wrap hidden><label>Why is it urgent? *</label><input name="urgent_reason" maxlength="300" placeholder="e.g. Customer has a flight at 2 PM"></div>
        <label>Notes for the driver</label><textarea name="notes" placeholder="Gate code, which door, wheelchair, car seat…"></textarea>
        <label>Texts and tracking page in</label><select name="lang"><option value="en">English</option><option value="es">Español</option></select>
        <div class="review" data-summary></div>
      </section>`;
  }

  function formData(form) {
    const f = Object.fromEntries(new FormData(form));
    const pr = form.elements.priority;
    f.priority = (pr instanceof RadioNodeList ? pr.value === 'urgent' : pr.checked) ? 'urgent' : 'normal';
    f.scheduled_at = new Date(f.scheduled_at).toISOString();
    if (!f.lat) { f.lat = null; f.lng = null; }
    if (f.advisor_id === undefined || f.advisor_id === '') delete f.advisor_id; else f.advisor_id = Number(f.advisor_id);
    if (form.elements.accessible) f.accessible = form.elements.accessible.checked;
    if (f.bags !== undefined) f.bags = f.bags === '' ? null : Number(f.bags);
    if (f.return_at) f.return_at = new Date(f.return_at).toISOString(); else { delete f.return_at; delete f.return_flight; }
    return f;
  }

  // Help between locations in a group (see App.askHelp).
  const pendingHelp = (r) => { const h = App.groupHelp && App.groupHelp.out[r.id]; return h && h.status === 'asked' ? h : null; };
  const canAskHelp = (r) => ['requested', 'assigned'].includes(r.status) && !!(App.groupHelp && App.groupHelp.targets.length) && !pendingHelp(r);
  function helpLines(r, mode) {
    const out = [];
    if (r.help_from) {
      const where = r.help_place ? `<a href="${esc(App.directionsUrl ? App.directionsUrl({ lat: r.help_lat, lng: r.help_lng, address: r.help_place }) : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(r.help_place)}`)}" target="_blank" rel="noopener" translate="no">${esc(r.help_place)}</a>` : '';
      out.push(`<div class="help-note">🤝 <span>For</span> <b translate="no">${esc(r.help_from)}</b>${where ? ` · <span>${r.type === 'dropoff' ? 'Pick up at' : 'Take them to'}</span> ${where}` : ''}</div>`);
    }
    if (r.handed_to) out.push(`<div class="help-note">🤝 <span>Taken by</span> <b translate="no">${esc(r.handed_to)}</b></div>`);
    const h = pendingHelp(r);
    if (h && !['completed', 'cancelled'].includes(r.status)) out.push(`<div class="help-note">⏳ <span>Asked</span> <b translate="no">${esc(h.to.name)}</b> <span>for help, waiting for an answer</span>${mode !== 'driver' ? ` <button type="button" class="btn-ghost btn-sm" data-help-back="${h.id}">Take back</button>` : ''}</div>`);
    const last = App.groupHelp && App.groupHelp.out[r.id];
    if (last && last.status === 'declined' && ['requested', 'assigned'].includes(r.status)) out.push(`<div class="help-note muted">🙅 <b translate="no">${esc(last.to.name)}</b> <span>can’t help</span>${last.answer_note ? `: “<span translate="no">${esc(last.answer_note)}</span>”` : ''}</div>`);
    return out.join('');
  }
  // The ride's less-used actions, folded under one "More" button so the card stays short.
  function moreMenu(r) {
    const items = [
      r.status !== 'onboard' ? '<button type="button" class="btn-ghost btn-sm" data-rideshare title="The van is full or it\'s after hours: book an Uber, Lyft or taxi">🚗 Rideshare instead</button>' : '',
      canAskHelp(r) ? '<button type="button" class="btn-ghost btn-sm" data-ask-help title="Another location in your group takes this ride">🤝 Ask another location</button>' : '',
      '<button type="button" class="btn-ghost btn-sm btn-danger-text" data-cancel>Cancel ride</button>',
    ].filter(Boolean).join('');
    return `<details class="more-menu"><summary class="btn btn-ghost btn-sm">More <span aria-hidden="true">▾</span></summary><div class="more-list" role="menu">${items}</div></details>`;
  }
  document.addEventListener('click', (e) => { for (const d of document.querySelectorAll('details.more-menu[open]')) if (!d.contains(e.target)) d.open = false; });
  const RS_NAME = { uber: 'Went by Uber', lyft: 'Went by Lyft', taxi: 'Went by taxi', other: 'Went by rideshare' };
  function card(r, { drivers = [], mode = 'staff' } = {}) {
    const open = !['completed', 'cancelled'].includes(r.status);
    const driverOpts = drivers.map((d) => `<option value="${d.id}" ${d.id === r.driver_id ? 'selected' : ''}>${esc(d.name)}${d.on_duty ? ' (on duty' + (d.vehicle_name ? ', ' + esc(d.vehicle_name) : '') + ')' : ' (off duty)'}</option>`).join('');
    return `
      <div class="ride ${r.rank === 1 ? 'first' : ''}" data-id="${r.id}">
        <div class="ride-top">
          <div>
            ${r.rank ? `<span class="rank" title="Queue position">${r.rank}</span>` : ''}
            <span class="ride-name">${esc(r.customer_name)}</span>${r.lang === 'es' ? ' <span class="badge b-lang" translate="no" title="This customer gets texts in Spanish">Español</span>' : ''}
            ${r.priority === 'urgent' ? '<span class="badge b-urgent">Urgent</span>' : ''}${App.lobbyBadge(r)}
          </div>
          <div>${typeBadge(r.type)} ${statusBadge(r.status)}</div>
        </div>
        ${rideTags(r)}
        <div class="ride-meta">
          <div>🕒 ${fmtTime(r.scheduled_at)} ${open ? '· ' + relTime(r.scheduled_at) : ''} · ${r.passengers} pax</div>
          <div>📍 ${esc(r.address)}${r.distance_mi != null ? ` · ${r.distance_mi} mi` : ''}${r.lat == null ? ' <span class="late">(no map pin)</span>' : ''}</div>
          ${r.customer_phone ? `<div class="ride-contact"><span>📞 ${esc(r.customer_phone)}</span>
            <a class="btn btn-ghost btn-sm" href="${App.telLink(r.customer_phone)}" data-call-ride="${r.id}">Call</a>
            <a class="btn btn-ghost btn-sm" href="sms:${r.customer_phone.replace(/[^\d+]/g, '')}" data-text-ride="${r.id}"${r.lang === 'es' ? ' data-es' : ''} data-name="${esc(r.customer_name.split(' ')[0])}">Text</a>${r.texts ? `
            <a class="btn btn-ghost btn-sm" href="#" data-texts="${r.id}" data-name="${esc(r.customer_name.split(' ')[0])}">💬 ${r.texts} text${r.texts === 1 ? '' : 's'}</a>` : ''}</div>` : ''}
          ${r.priority === 'urgent' && r.urgent_reason ? `<div class="urgent-why">🚨 Urgent: ${esc(r.urgent_reason)}</div>` : ''}
          ${r.ro_number && roOn() ? `<div>🔧 <span>RO</span> <span translate="no">${esc(r.ro_number)}</span></div>` : ''}
          ${r.rideshare ? `<div class="rs-note">🚗 <span>${esc(RS_NAME[r.rideshare] || 'Rideshare')}</span>${r.rideshare_cost != null ? ` · <span translate="no">$${Number(r.rideshare_cost).toFixed(2)}</span>` : ''}${mode !== 'driver' ? ` <a href="#" data-rs-fare>${r.rideshare_cost != null ? 'Change fare' : 'Add the fare'}</a>` : ''}</div>` : ''}
          ${helpLines(r, mode)}
          ${r.notes ? `<div>📝 ${esc(r.notes)}</div>` : ''}
          ${r.reach_by ? `<div class="reach-by">${r.reach_by === 'call' ? '📞 <span>Prefers a call</span>' : '📱 <span>Prefers texts</span>'}</div>` : ''}
          ${r.photos ? `<div><a href="#" data-photos>📷 <span>${r.photos === 1 ? '1 photo from the driver' : `${r.photos} photos from the driver`}</span></a></div>` : ''}
          ${r.arrived_at && ['assigned', 'en_route'].includes(r.status) ? `<div class="arrived-note">📍 Driver is there since ${fmtTime(r.arrived_at)}${r.customer_reply ? ` · ${r.customer_reply === 'coming' ? '👋 customer is coming out' : '⏳ customer needs 5 more min'}` : ''}</div>` : ''}
          <div>👤 Front desk: ${esc(r.advisor_name || (r.source === 'customer' ? 'Customer request' : r.source === 'kiosk' ? `Booked at the ${r.kiosk_name || 'lobby'} kiosk` : '—'))}${r.booked_by_name && r.booked_by !== r.advisor_id ? ` <span class="muted">· 📞 booked by ${esc(r.booked_by_name.split(' ')[0])}${r.booked_by_team === 'bdc' ? ' (BDC)' : ''}</span>` : ''}
            ${r.driver_name ? ` · 🚐 ${esc(r.driver_name)}${r.vehicle_name ? ' in ' + esc(r.vehicle_name) : ''}` : ''}${!r.driver_id && r.offered_to ? ` · ⏳ Offered to ${esc(r.offered_to)}, waiting for an answer` : ''}</div>
        </div>
        ${App.cancelNote(r)}
        ${open && mode === 'staff' ? `
        <div class="actions">
          <select data-assign style="width:auto;flex:1;min-width:150px"><option value="">— Assign driver —</option>${driverOpts}</select>
          <button class="btn-blue btn-sm" data-share>Send link / QR</button>
          <button class="btn-ghost btn-sm" data-edit>Edit</button>
          ${moreMenu(r)}
        </div>` : ''}
        ${!open && mode === 'staff' ? `<div class="actions"><button class="btn-ghost btn-sm" data-share>Link / QR</button></div>` : ''}
        ${mode === 'bdc' ? `<div class="actions">
          <button class="btn-blue btn-sm" data-share>📱 Send tracking link</button>
          ${open ? `<button class="btn-ghost btn-sm" data-edit>Edit</button>${moreMenu(r)}` : ''}
        </div>` : ''}
      </div>`;
  }

  // One line in a queue list: position, who, where, when, and where it's at.
  // Tapping it shows the whole ride (see the advisor desk).
  function row(r, selected = false) {
    const open = !['completed', 'cancelled'].includes(r.status);
    const late = open && new Date(r.scheduled_at) < Date.now() - 5 * 60000 && ['requested', 'assigned'].includes(r.status);
    return `<button type="button" class="q-row${selected ? ' is-on' : ''}${r.priority === 'urgent' ? ' is-urgent' : ''}" data-pick="${r.id}" aria-pressed="${selected}">
      <span class="q-rank">${r.rank || ''}</span>
      <span class="q-who"><b>${esc(r.customer_name)}</b><span>${App.TYPE_LABEL[r.type]} · ${esc(r.address || '')}</span></span>
      <span class="q-when${late ? ' late' : ''}">${fmtTime(r.scheduled_at)}<span>${open ? relTime(r.scheduled_at) : ''}</span></span>
      <span class="q-tags">${r.priority === 'urgent' ? '<span class="badge b-urgent">Urgent</span>' : ''}${App.lobbyBadge(r)}${statusBadge(r.status)}${r.driver_name ? `<span class="q-driver">${esc(r.driver_name.split(' ')[0])}</span>` : ''}</span>
    </button>`;
  }

  // Attach handlers for the staff action buttons inside a container.
  function bind(container, getRide, refresh) {
    container.addEventListener('change', async (e) => {
      const sel = e.target.closest('[data-assign]'); if (!sel) return;
      const id = Number(sel.closest('[data-id]').dataset.id);
      try { await api(`/api/rides/${id}`, { method: 'PATCH', body: { driver_id: sel.value ? Number(sel.value) : null } }); refresh(); }
      catch (err) { alert(err.message); refresh(); }
    });
    container.addEventListener('click', async (e) => {
      const link = e.target.closest('a[data-photos], a[data-rs-fare]');
      if (link) {
        e.preventDefault();
        const r = getRide(Number(link.closest('[data-id]').dataset.id)); if (!r) return;
        if (link.hasAttribute('data-photos')) App.ridePhotos(r);
        else if (await App.rideshareFare(r)) refresh();
        return;
      }
      const btn = e.target.closest('button'); if (!btn) return;
      const menu = btn.closest('details.more-menu'); if (menu) menu.open = false;
      const host = btn.closest('[data-id]'); if (!host) return;
      const ride = getRide(Number(host.dataset.id)); if (!ride) return;
      if (btn.hasAttribute('data-share')) {
        App.share({ title: `Shuttle tracking for ${ride.customer_name}`, url: ride.track_url, phone: ride.customer_phone, email: ride.customer_email, message: App.rideMessage(ride) });
      } else if (btn.hasAttribute('data-cancel')) {
        if (await App.cancelRide(ride)) refresh();
      } else if (btn.hasAttribute('data-rideshare')) {
        if (await App.rideshareRide(ride)) refresh();
      } else if (btn.hasAttribute('data-ask-help')) {
        if (await App.askHelp(ride)) refresh();
      } else if (btn.hasAttribute('data-help-back')) {
        btn.disabled = true;
        try { await App.withdrawHelp(btn.dataset.helpBack); } catch (err) { alert(err.message); }
        refresh();
      } else if (btn.hasAttribute('data-edit')) {
        edit(ride, refresh);
      }
    });
  }

  let advisorList = null; // set by pages that let people pick the advisor (BDC)
  function setAdvisors(list) { advisorList = list; }
  function edit(ride, refresh) {
    const m = App.modal(`<h2>Edit ride</h2><form>${advisorList ? advisorPick(advisorList, ride.advisor_id, false) : ''}${formHtml(ride)}<div class="msg"></div>
      <div class="actions"><button>Save changes</button><button type="button" class="btn-ghost" data-close>Close</button></div></form>`);
    $('.modal', m).style.maxWidth = '560px';
    const form = $('form', m);
    wireForm(form);
    form.onsubmit = async (e) => {
      e.preventDefault();
      try { await api(`/api/rides/${ride.id}`, { method: 'PATCH', body: formData(form) }); m.close(); refresh(); }
      catch (err) { App.flash($('.msg', m), err.message); }
    };
  }

  // The step-by-step "new ride" form, used on the advisor and BDC pages.
  function newRideForm(form, onAdded = () => {}, { advisors = null } = {}) {
    // New ride form, one step at a time:
    // pick up or drop off -> customer name & phone -> location -> time & people -> urgent or not.
    form.innerHTML = `<div class="regular">
        <label for="regularQ" class="small"><b>Returning customer?</b> Type their phone or name</label>
        <input id="regularQ" type="search" autocomplete="off" placeholder="e.g. 555-0142 or Riley" data-regular>
        <div class="regular-list" data-regulars role="listbox" aria-label="Past customers"></div>
      </div>
      ${Rides.stepFormHtml({ advisors })}
      <div id="formMsg"></div>
      <div class="step-nav">
        <button type="button" class="btn-ghost" data-back>← Back</button>
        <button type="button" class="btn-dark" data-next>Next →</button>
        <button type="submit" class="btn-lg" data-submit>Add to shuttle queue</button>
      </div>`;
    const wired = Rides.wireForm(form);
    const WORDS = {
      pickup: { where: 'Where are we picking them up?', when: 'When should we pick them up, and how many people?' },
      dropoff: { where: 'Where are we taking them?', when: `When do they leave the ${App.place()}, and how many people?` },
    };
    const typeOf = () => form.elements.type.value;
    const WAIT = Number(App.settings.dropoff_wait_min) || 0;
    // In the review, show when a drop off will really leave (the wait applies unless urgent).
    function reviewTime() {
      const el = $('[data-review-time]', form); if (!el) return;
      const f = Rides.formData(form);
      const earliest = Date.now() + WAIT * 60000;
      const waits = f.type === 'dropoff' && f.priority !== 'urgent' && WAIT > 0 && new Date(f.scheduled_at) < earliest - 60000;
      const t = waits ? new Date(earliest).toISOString() : f.scheduled_at;
      el.innerHTML = `🕒 ${App.fmtTime(t)}${waits ? ` <span class="small">(${WAIT}-minute drop-off wait)</span>` : ''} · ${f.passengers || 1} ${Number(f.passengers) === 1 ? 'person' : 'people'}`;
      const shut = App.closedOn(t); if (shut) el.insertAdjacentHTML('beforeend', `<div class="closed-warn">${esc(App.closedWarning(shut))}</div>`);
    }
    form.addEventListener('change', (e) => { if (e.target.name === 'priority') reviewTime(); });
    const steps = App.stepper(form, {
      msg: $('#formMsg'),
      check: {
        where: () => (form.elements.lat.value ? null : (confirm('No map pin was set for this address. The driver will only see the typed address. Continue anyway?') ? null : 'Pick an address from the list, or tap the map to set the spot.')),
      },
      onShow: (step) => {
        if (step === 'where') { $('[data-addr-label]', form).textContent = WORDS[typeOf()].where; setTimeout(() => wired.map.invalidateSize(), 50); }
        if (step === 'when') {
          // Drop offs wait a set time unless urgent (marked in the next step).
          const note = $('[data-wait-note]', form);
          note.hidden = !(typeOf() === 'dropoff' && WAIT > 0);
          note.innerHTML = `⏳ Drop offs leave at least <b>${WAIT} minutes</b> after booking (earliest about ${App.fmtTime(new Date(Date.now() + WAIT * 60000).toISOString())}). Need it sooner? Choose <b>Urgent</b> in the next step and give a reason.`;
        }
        if (step === 'priority') {
          const f = Rides.formData(form);
          const adv = advisors && advisors.find((a) => a.id === f.advisor_id);
          $('[data-summary]', form).innerHTML = `<b>Review</b>
            <div>${f.type === 'pickup' ? '⬆ Pick up' : '⬇ Drop off'} · <b>${esc(f.customer_name)}</b>${f.customer_phone ? ` · ${esc(f.customer_phone)}` : ''}</div>
            ${adv ? `<div>👤 Front desk: <b>${esc(adv.name)}</b></div>` : ''}
            <div>📍 ${esc(f.address)}${f.lat ? '' : ' <span class="late">(no map pin)</span>'}</div>
            <div data-review-time>🕒 ${App.fmtTime(f.scheduled_at)} · ${f.passengers || 1} ${Number(f.passengers) === 1 ? 'person' : 'people'}</div>`;
          reviewTime();
        }
      },
    });
    // Returning customers: fill in who they are, and (one tap) the same ride as last time.
    let regulars = []; let rqTimer = null; let prefDrivers = [];
    const rq = form.querySelector('[data-regular]'); const rlist = form.querySelector('[data-regulars]');
    const fillWho = (c) => { if (form.elements.reach_by) form.elements.reach_by.value = c.reach_by || ''; form.elements.customer_name.value = c.name; form.elements.customer_phone.value = c.phone; form.elements.customer_email.value = c.email; form.elements.passengers.value = c.passengers || 1; if (form.elements.lang && c.lang) form.elements.lang.value = c.lang; };
    const chooseType = (t) => { form.querySelector(`[name=type][value=${t}]`).checked = true; form.querySelectorAll('[data-choose]').forEach((x) => x.classList.toggle('picked', x.dataset.choose === t)); };
    rq.addEventListener('input', () => {
      clearTimeout(rqTimer); const v = rq.value.trim();
      if (v.length < 2) { rlist.innerHTML = ''; return; }
      rqTimer = setTimeout(async () => {
        try {
          regulars = (await api(`/api/customers/lookup?q=${encodeURIComponent(v)}`)).customers;
          if (App.settings && App.settings.preferred_drivers === '1' && !prefDrivers.length) { try { prefDrivers = ((await api('/api/drivers')).drivers || []).filter((d) => d.active !== 0 && d.active !== false).map((d) => ({ id: d.id, name: d.name })); } catch { /* none */ } }
          rlist.innerHTML = regulars.length ? regulars.map((c, i) => `<div class="regular-row" data-ri="${i}">
              <div><b>${esc(c.name)}</b>${c.lang === 'es' ? ' <span class="badge b-lang" translate="no">Español</span>' : ''} <span class="small muted">${esc(c.phone || 'no phone')} · ${c.rides} ride${c.rides === 1 ? '' : 's'} · last ${esc(App.fmtTime(c.last_at))}</span>
                <div class="small">${c.places.map((p, j) => `<button type="button" class="btn-ghost btn-sm" data-rplace="${j}" title="${esc(p.address)}">📍 ${esc(p.address.split(',')[0])}</button>`).join(' ')}</div>
                ${c.milestone ? `<div class="small milestone-note">🎉 <span>Ride number</span> ${c.milestone} <span>for this customer. Say thanks!</span></div>` : ''}
                ${c.no_shows >= 2 ? `<div class="small noshow-note">⚠️ <span>${c.no_shows} no-shows lately</span>. <span>Maybe call to confirm.</span></div>` : ''}
                ${App.settings && App.settings.preferred_drivers === '1' && c.phone ? `<div class="small">⭐ <span>Preferred driver:</span> <select data-prefer aria-label="Preferred driver"><option value="">No one</option>${prefDrivers.map((d) => `<option value="${d.id}"${c.prefers && c.prefers.id === d.id ? ' selected' : ''}>${esc(d.name)}</option>`).join('')}${c.prefers && !prefDrivers.some((d) => d.id === c.prefers.id) ? `<option value="${c.prefers.id}" selected>${esc(c.prefers.name)}</option>` : ''}</select> <span class="small muted" data-prefer-msg></span></div>` : ''}</div>
              <div class="actions" style="margin:0"><button type="button" class="btn-sm" data-again title="${esc(App.TYPE_LABEL[c.last.type])} · ${esc(c.last.address)}">Same as last time</button><button type="button" class="btn-ghost btn-sm" data-fill>Fill in</button></div></div>`).join('')
            : '<div class="small muted">No past rides found. Fill in the form below.</div>';
        } catch { rlist.innerHTML = ''; }
      }, 250);
    });
    rlist.addEventListener('change', async (e) => {
      const sel = e.target.closest('[data-prefer]'); if (!sel) return;
      const row = sel.closest('[data-ri]'); const c = regulars[Number(row.dataset.ri)]; const msg = row.querySelector('[data-prefer-msg]');
      try { const r = await api('/api/customers/preferred', { method: 'PUT', body: { phone: c.phone, driver_id: sel.value ? Number(sel.value) : null } }); c.prefers = r.prefers; msg.textContent = '✓'; }
      catch (err) { msg.textContent = err.message; }
    });
    rlist.addEventListener('click', (e) => {
      const row = e.target.closest('[data-ri]'); if (!row) return; const c = regulars[Number(row.dataset.ri)];
      const placeB = e.target.closest('[data-rplace]');
      if (e.target.closest('[data-again]')) {
        // Same ride as last time: who, where, how many; then pick the time.
        fillWho(c); chooseType(c.last.type); wired.setPlace(c.last.address, c.last.lat, c.last.lng);
        form.elements.passengers.value = c.last.passengers || 1; if (c.last.notes) form.elements.notes.value = c.last.notes;
        rlist.innerHTML = ''; rq.value = ''; steps.go(3); return;
      }
      if (placeB) { fillWho(c); const p = c.places[Number(placeB.dataset.rplace)]; wired.setPlace(p.address, p.lat, p.lng); rlist.innerHTML = ''; rq.value = ''; steps.go(0); App.flash($('#formMsg'), `${c.name}: ${p.address}. Pick up or drop off?`, true); return; }
      if (e.target.closest('[data-fill]')) { fillWho(c); rlist.innerHTML = ''; rq.value = ''; App.flash($('#formMsg'), `${c.name} filled in. Pick up or drop off?`, true); steps.go(0); }
    });
    form.querySelectorAll('[data-choose]').forEach((b) => b.addEventListener('click', () => {
      form.querySelector(`[name=type][value=${b.dataset.choose}]`).checked = true;
      form.querySelectorAll('[data-choose]').forEach((x) => x.classList.toggle('picked', x === b));
    }));
    form.querySelectorAll('[data-in]').forEach((b) => b.onclick = () => {
      form.elements.scheduled_at.value = App.toLocalInput(new Date(Date.now() + Number(b.dataset.in) * 60000));
    });
    // Booked twice? Same phone, same kind of ride, within 2 hours: ask before adding another.
    const sameRide = async (f) => {
      if (!f.customer_phone) return [];
      try { return (await api(`/api/customers/clash?phone=${encodeURIComponent(f.customer_phone)}&at=${encodeURIComponent(f.scheduled_at)}&type=${encodeURIComponent(f.type || '')}`)).rides || []; } catch { return []; }
    };
    const askTwice = (dup) => new Promise((done) => {
      const r = dup[0];
      const m = App.modal(`<h2>Already booked?</h2>
        <p><b>${esc(r.customer_name)}</b> <span>already has a ride like this at</span> <b>${esc(App.fmtTime(r.scheduled_at))}</b> (<span>${esc(App.TYPE_LABEL[r.type] || r.type)}</span>).</p>
        <p class="small muted">Add another one only if they need a second ride.</p>
        <div class="actions"><button type="button" data-anyway>Book it anyway</button><button type="button" class="btn-ghost" data-close>Go back</button></div>`);
      let picked = false;
      $('[data-anyway]', m).onclick = () => { picked = true; m.close(); done(true); };
      m.addEventListener('close', () => { if (!picked) done(false); });
    });
    form.onsubmit = async (e) => {
      e.preventDefault();
      try {
        const body = Rides.formData(form);
        const dup = await sameRide(body);
        if (dup.length && !(await askTwice(dup))) return;
        const { ride, adjusted_to: moved, wait_min: waitMin, return_ride: back, return_error: backErr } = await api('/api/rides', { body });
        form.reset(); wired.reset(); wired.syncUrgent();
        form.elements.scheduled_at.value = App.toLocalInput(new Date(Date.now() + 30 * 60000));
        form.querySelectorAll('[data-choose]').forEach((x) => x.classList.remove('picked'));
        steps.reset(); // ready for the next ride
        const forWho = ride.advisor_name && advisors ? ` ${ride.advisor_name.split(' ')[0]} has been told.` : '';
        App.flash($('#formMsg'), (moved ? `Added ${ride.customer_name}. Drop off set for ${App.fmtTime(moved)} (${waitMin}-minute wait).` : `Added ${ride.customer_name}.`) + forWho
          + (back ? ` Ride back booked for ${App.fmtTime(back.scheduled_at)}.` : '') + (backErr ? ` The ride back wasn’t booked: ${backErr}` : ''), !backErr);
        onAdded(ride);
        App.share({ title: `Shuttle tracking for ${ride.customer_name}`, url: ride.track_url, phone: ride.customer_phone, email: ride.customer_email, message: App.rideMessage(ride) });
      } catch (err) { App.flash($('#formMsg'), err.message); }
    };
  }

  return { formHtml, stepFormHtml, wireForm, formData, card, row, bind, edit, newRideForm, setAdvisors, rideTags };
})();
