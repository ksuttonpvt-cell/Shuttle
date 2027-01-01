// public ride requests, and closed days (holidays, inventory days)
// Part of the shuttle server: mounted from src/app.js with the helpers it uses.
function mountClosed(app, kit) {
  const {
    RIDE_FIELDS, bad, cleanRide, contactPhone, dropoffWait, featureOn, getSettings, insertRide,
    kioskConfig, localDate, logClosedDays, requireRole, serviceRadius, setSetting, tz
  } = kit;

  // ---------- public: customer requests + tracking ----------
  app.get('/api/public/info', (req, res) => {
    const s = getSettings();
    res.json({
      dealer_name: s.dealer_name, dealer_address: s.dealer_address, dealer_phone: contactPhone(),
      dealer_lat: Number(s.dealer_lat), dealer_lng: Number(s.dealer_lng), public_requests: s.public_requests === '1',
      service_radius_mi: serviceRadius(), dropoff_wait_min: dropoffWait(),
      customer_actions: s.customer_actions !== '0', // the tracking link lets them change or cancel
      courtesy_note: s.courtesy_note !== '0', // "it's a free courtesy, so pickup can take a while" on the request page
      ...publicExtras(),
    });
  });
  // What the booking page shows and asks for the small-operator parts that are switched on.
  function publicExtras() {
    const s = getSettings(); const out = { accessible: featureOn('accessible') && s.ask_accessible !== '0', flights: featureOn('flights') && s.ask_airport !== '0', returns: featureOn('returns') && s.ask_return !== '0' }; // each can be left off the request page (Settings → Rides → Customers)
    out.closed_days = closedDays().filter((d) => d.date <= localDate(new Date(Date.now() + 120 * 86400000).toISOString()));
    if (featureOn('hours')) {
      const k = kioskConfig();
      Object.assign(out, { hours: { days: k.pick_days, open: k.pick_open, close: k.pick_close, by_day: k.pick_days.map((d) => ({ day: d, ...k.pick_hours[d] })) }, paused: s.shuttle_paused === '1',
        paused_note: s.paused_note || '', paused_note_es: s.paused_note_es || '', who_rides: s.who_rides || '', who_rides_es: s.who_rides_es || '', qualify_ask: s.qualify_ask === '1' && !!s.who_rides });
    }
    return out;
  }
  const shuttlePaused = () => featureOn('hours') && getSettings().shuttle_paused === '1';
  function pausedMessage(es) {
    const s = getSettings(); const note = es ? (s.paused_note_es || s.paused_note) : s.paused_note; const phone = contactPhone();
    return es ? `El shuttle está en pausa por ahora.${note ? ` ${note}` : ''}${phone ? ` Llámenos al ${phone}.` : ''}`
      : `The shuttle is paused right now.${note ? ` ${note}` : ''}${phone ? ` Please call us at ${phone}.` : ''}`;
  }
  // ---------- closed days (holidays, inventory days): set in Settings → Rides ----------
  // [{ date: 'YYYY-MM-DD', note, note_es }], days already past dropped. Customers can't book on them;
  // the staff are warned but can still book (an owner's car, a regular who called ahead).
  const DAY_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
  function closedDays() {
    let list = []; try { list = JSON.parse(getSettings().closed_days || '[]'); } catch { list = []; }
    const today = localDate(new Date().toISOString());
    return (Array.isArray(list) ? list : []).filter((d) => d && DAY_RE.test(d.date) && d.date >= today).sort((a, b) => (a.date < b.date ? -1 : 1));
  }
  // A day with short hours (open/close set) is only "closed" outside those hours.
  const hmIn = (t) => new Intl.DateTimeFormat('en-GB', { timeZone: tz(), hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(t));
  const closedOn = (iso) => {
    const t = Date.parse(iso); if (!Number.isFinite(t)) return null;
    const day = localDate(new Date(t).toISOString()); const all = closedDays().filter((x) => x.date === day); if (!all.length) return null;
    const d = all.find((x) => !x.open) || all[0]; // "no shuttle today" wins over short hours
    if (d.open && d.close) { const hm = hmIn(t); if (hm >= d.open && hm <= d.close) return null; }
    return d;
  };
  const clock12 = (hm, es) => { const [h, m] = hm.split(':').map(Number); return es ? `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'a.m.' : 'p.m.'}` : `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`; };
  function closedMessage(d, es) {
    const day = new Date(`${d.date}T12:00:00Z`).toLocaleDateString(es ? 'es-US' : 'en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
    const note = es ? (d.note_es || d.note) : d.note; const phone = contactPhone();
    if (d.open && d.close) {
      return es ? `El ${day} el shuttle funciona solo de ${clock12(d.open, true)} a ${clock12(d.close, true)}.${note ? ` ${note}` : ''} Elija una hora en ese horario${phone ? ` o llámenos al ${phone}` : ''}.`
        : `On ${day} the shuttle only runs from ${clock12(d.open)} to ${clock12(d.close)}.${note ? ` ${note}` : ''} Please pick a time in those hours${phone ? ` or call us at ${phone}` : ''}.`;
    }
    return es ? `El shuttle no funciona el ${day}.${note ? ` ${note}` : ''} Elija otro día${phone ? ` o llámenos al ${phone}` : ''}.`
      : `The shuttle isn't running on ${day}.${note ? ` ${note}` : ''} Please pick another day${phone ? ` or call us at ${phone}` : ''}.`;
  }
  app.locals.closedOn = closedOn;
  app.get('/api/closed-days/holidays', requireRole('admin'), (req, res) => {
    const have = new Set(closedDays().map((d) => d.date));
    res.json({ holidays: require('../../holidays').upcoming(localDate(new Date().toISOString())).map((h) => ({ ...h, already: have.has(h.date) })) });
  });
  app.put('/api/closed-days', requireRole('admin'), (req, res) => {
    const list = (req.body || {}).days;
    if (!Array.isArray(list) || list.length > 60) return bad(res, 'Send up to 60 closed days.');
    const today = localDate(new Date().toISOString()); const seen = new Set(); const out = [];
    for (const d of list) {
      if (!d || typeof d !== 'object' || typeof d.date !== 'string' || !DAY_RE.test(d.date) || (new Date(`${d.date}T12:00:00Z`).toISOString() || '').slice(0, 10) !== d.date) return bad(res, 'Pick each day from the calendar.');
      if (d.date < today || seen.has(d.date)) continue; seen.add(d.date);
      const clean = (v) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, 120) : '');
      const HM = /^([01]\d|2[0-3]):[0-5]\d$/; const hours = d.open || d.close;
      if (hours && (!HM.test(String(d.open || '')) || !HM.test(String(d.close || '')) || d.open >= d.close)) return bad(res, 'For short hours, pick a start time before the end time.');
      out.push({ date: d.date, note: clean(d.note), note_es: clean(d.note_es), ...(hours ? { open: d.open, close: d.close } : {}) });
    }
    out.sort((a, b) => (a.date < b.date ? -1 : 1));
    setSetting('closed_days', JSON.stringify(out)); logClosedDays(out, req.user.name || req.user.email);
    res.json({ days: out });
  });
  // "Ride back on a later day": the return ride, booked with the first one. The ride back goes the
  // other way (a drop off at the airport comes back as a pick up there) and remembers the first ride.
  function bookReturn(first, b, extra) {
    if (!featureOn('returns') || !b || !b.return_at) return { ride: null };
    const es = first.lang === 'es';
    const at = new Date(String(b.return_at));
    if (Number.isNaN(at.getTime())) return { error: es ? 'Elija la fecha y hora del regreso.' : 'Pick the date and time for the ride back.' };
    if (at <= new Date(first.scheduled_at)) return { error: es ? 'El regreso tiene que ser después del primer viaje.' : 'The ride back has to be after the first ride.' };
    const r = {}; for (const f of RIDE_FIELDS) r[f] = first[f] ?? null;
    const back = { type: first.type === 'pickup' ? 'dropoff' : 'pickup', scheduled_at: at.toISOString(), notes: null, priority: 'normal', urgent_reason: null,
      flight: b.return_flight !== undefined ? b.return_flight : null };
    if (b.return_address) Object.assign(back, { address: b.return_address, lat: b.return_lat ?? null, lng: b.return_lng ?? null });
    const { r: clean, error } = cleanRide({ ...r, ...back, lang: first.lang }, {}, { forCustomer: extra.source === 'customer' });
    if (error) return { error };
    // A ride back days away isn't moved by the drop-off wait.
    return { ride: insertRide(clean, { ...extra, return_of: first.id }) };
  }


  return { bookReturn, closedDays, closedMessage, closedOn, pausedMessage, shuttlePaused };
}

module.exports = { mountClosed };
