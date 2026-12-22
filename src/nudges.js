// Short emails that keep things moving, all plain text:
//  - Monday: the owner's summary of every business (busy, quiet, out of room, waiting for setup).
//  - A hosted business's managers: a heads-up when the vans or drivers are (nearly) all used,
//    or the free trial ends in 3 days, with the link that opens Billing with it already added.
//  - A new hosted business's managers: welcome notes on day 1, 3 and 7 that follow the Getting
//    started list. They stop once it's set up (or the list is hidden).
// Each goes once (remembered in settings), only while email is set up, in each manager's language.

const DAY = 86400000;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const daysAgo = (t, at) => (t ? Math.floor((at - Date.parse(t)) / DAY) : null);

// ---------- the owner's Monday summary ----------
// list: bizzes.details() for each business. link(slug): its address. serverUrl: the Server page.
function weeklyOwner(list, { link = (s) => s, serverUrl = '', at = Date.now() } = {}) {
  const groups = { full: [], quiet: [], busy: [], setup: [], paused: [] };
  for (const b of list) {
    const u = b.usage || {}; const lim = (b.plan && b.plan.limits) || {};
    if (b.paused) { groups.paused.push(`${b.name}`); continue; }
    if (!b.setup_done) { const d = daysAgo(b.created_at, at); groups.setup.push(`${b.name}: added ${d === 0 ? 'today' : `${plural(d, 'day')} ago`}, setup not finished · ${link(b.slug)}`); continue; }
    const full = [lim.max_vans && u.vans >= lim.max_vans ? `all ${plural(lim.max_vans, 'van')}` : '', lim.max_drivers && b.people && b.people.drivers >= lim.max_drivers ? `all ${plural(lim.max_drivers, 'driver')}` : ''].filter(Boolean);
    const trend = u.rides_prev_week != null && u.rides_prev_week !== u.rides_week ? ` (${u.rides_prev_week} the week before)` : '';
    const line = `${b.name}: ${plural(u.rides_week || 0, 'ride')} this week${trend}`;
    if (full.length) groups.full.push(`${line} · using ${full.join(' and ')} · ${link(b.slug)}`);
    const quiet = daysAgo(u.last_ride, at);
    if (!u.rides_total) groups.quiet.push(`${b.name}: no rides yet · ${link(b.slug)}`);
    else if (quiet > 7) groups.quiet.push(`${b.name}: last ride ${quiet} days ago · ${link(b.slug)}`);
    else if (!full.length) groups.busy.push(`${line} · ${link(b.slug)}`);
  }
  const head = [groups.busy.length && `${groups.busy.length} busy`, groups.quiet.length && `${groups.quiet.length} quiet`, groups.full.length && `${groups.full.length} out of room`, groups.setup.length && `${groups.setup.length} setting up`].filter(Boolean);
  const subject = `Your businesses this week: ${head.join(', ') || 'nothing yet'}`;
  const part = (title, why, rows) => (rows.length ? [title, ...(why ? [why] : []), ...rows.map((r) => `  • ${r}`), ''] : []);
  const lines = [
    `${plural(list.length, 'business', 'businesses')} on Turas Lúbtha.`, '',
    ...part('OUT OF ROOM', 'Using everything their plan allows: a good time to call about more.', groups.full),
    ...part('QUIET', 'No rides in over a week. A quick call might help.', groups.quiet),
    ...part('SETTING UP', '', groups.setup),
    ...part('BUSY', '', groups.busy),
    ...part('PAUSED', '', groups.paused),
    ...(serverUrl ? [`Everything on the Server page: ${serverUrl}`, ''] : []),
    'Turn this email off on the Server page → Businesses.',
  ];
  return { subject, text: lines.join('\n') };
}

// ---------- the Server page check-up: one line per business, and who to call first ----------
// level: 'call' (call them soon), 'watch' (keep an eye on it) or 'good'. reasons are short, in order of weight.
function checkUp(b, { billing = null, note = null, at = Date.now(), today = new Date(at).toISOString().slice(0, 10) } = {}) {
  const u = b.usage || {}; const lim = (b.plan && b.plan.limits) || {}; const r = []; let score = 0;
  const add = (pts, text, kind) => { score += pts; r.push({ text, kind }); };
  const st = billing && billing.status;
  if (b.paused) add(1, 'Paused', 'paused');
  if (st === 'past_due' || st === 'unpaid') add(60, 'Behind on payment', 'money');
  else if (st === 'canceled' && billing.ends_at && Date.parse(billing.ends_at) > at) add(35, `Cancelled: ends in ${plural(Math.max(0, Math.ceil((Date.parse(billing.ends_at) - at) / 86400000)), 'day')}`, 'money');
  const trial = b.plan && b.plan.trial_ends ? Math.ceil((Date.parse(b.plan.trial_ends) - at) / 86400000) : null;
  if (trial != null && trial >= 0 && trial <= 7 && st !== 'active' && st !== 'trialing') add(40, trial === 0 ? 'Trial ends today' : `Trial ends in ${plural(trial, 'day')}`, 'trial');
  if (note && note.follow_up && note.follow_up <= today) add(45, note.follow_up === today ? 'Follow up today (your note)' : 'Follow-up date passed (your note)', 'note');
  if (!b.paused) {
    if (!b.setup_done) { const d = daysAgo(b.created_at, at); if (d >= 3) add(25, `Setup not finished after ${plural(d, 'day')}`, 'setup'); else add(2, 'Setting up', 'setup'); }
    else if (!u.rides_total) add(20, 'No rides yet', 'quiet');
    else {
      const quiet = daysAgo(u.last_ride, at);
      if (quiet > 14) add(35, `No rides in ${quiet} days`, 'quiet');
      else if (quiet > 7) add(20, `No rides in ${quiet} days`, 'quiet');
      else if (u.rides_prev_week >= 10 && u.rides_week <= u.rides_prev_week / 2) add(15, `Rides down: ${u.rides_week} this week, ${u.rides_prev_week} the week before`, 'quiet');
    }
    const full = lim.max_vans && u.vans >= lim.max_vans;
    if (full) add(10, 'Using all their vans: room to grow', 'room');
  }
  if (!r.length) r.push({ text: u.rides_week ? `Busy: ${plural(u.rides_week, 'ride')} this week` : 'All good', kind: 'good' });
  const level = score >= 30 ? 'call' : score >= 10 ? 'watch' : 'good';
  return { level, score, reasons: r };
}

// ---------- a business's managers: room for more, trial ending ----------
function headsUp(kind, { dealer, used, max, trialName, trialEnds, link, lang = 'en' }) {
  const es = lang === 'es'; const L = (en, sp) => (es ? sp : en);
  const what = kind === 'vans' ? L('van', 'camioneta') : L('driver', 'conductor');
  const whats = kind === 'vans' ? L('vans', 'camionetas') : L('drivers', 'conductores');
  if (kind === 'trial') {
    const day = new Date(trialEnds).toLocaleDateString(es ? 'es-US' : 'en-US', { weekday: 'long', month: 'long', day: 'numeric' });
    return {
      subject: L(`Your ${trialName} free trial ends ${day}`, `Su prueba gratis de ${trialName} termina el ${day}`),
      text: [
        L(`The free trial of ${trialName} at ${dealer} ends ${day}.`, `La prueba gratis de ${trialName} en ${dealer} termina el ${day}.`), '',
        L('After that you move to Free: 1 van, 2 drivers and the basics. Everything you set up is kept.', 'Después pasa a Gratis: 1 camioneta, 2 conductores y lo básico. Todo lo que configuró se guarda.'), '',
        L(`To keep what you use, pick it under Billing (you see the price before anything changes):\n${link}`, `Para conservar lo que usa, elíjalo en Facturación (verá el precio antes de que cambie algo):\n${link}`), '',
        'Turas Lúbtha',
      ].join('\n'),
    };
  }
  const full = used >= max;
  return {
    subject: full ? L(`${dealer} is using all ${max} ${max === 1 ? what : whats}`, `${dealer} está usando ${max === 1 ? `su ${what}` : `sus ${max} ${whats}`}`)
      : L(`${dealer} has room for one more ${what}`, `${dealer} tiene espacio para ${kind === 'vans' ? 'una camioneta' : 'un conductor'} más`),
    text: [
      L(`${dealer} has ${used} of the ${max} ${max === 1 ? what : whats} in its plan.`, `${dealer} tiene ${used} de ${max} ${max === 1 ? what : whats} en su plan.`), '',
      full ? L(`To add another, open Billing with one more already added. You see the new price before anything changes:\n${link}`, `Para agregar otra, abra Facturación con una más ya agregada. Verá el nuevo precio antes de que cambie algo:\n${link}`)
        : L(`When you need more, Billing opens with one more already added. You see the new price before anything changes:\n${link}`, `Cuando necesite más, Facturación se abre con una más ya agregada. Verá el nuevo precio antes de que cambie algo:\n${link}`),
      '', L(`You get this once, because you're a manager at ${dealer}.`, `Recibe esto una sola vez porque es gerente en ${dealer}.`), 'Turas Lúbtha',
    ].join('\n'),
  };
}

// ---------- a new business's welcome notes ----------
const STEP_ES = {
  place: ['Ponga su lugar en el mapa', 'Los viajes empiezan y terminan aquí.'],
  van: ['Agregue su camioneta', 'Nombre, asientos y placa. Los conductores la eligen al empezar el turno.'],
  driver: ['Agregue un conductor', 'Dele un acceso. Usted también puede ser conductor.'],
  shift: ['Un conductor empieza un turno', 'En la app o la página del conductor: elija la camioneta y toque Empezar turno.'],
  ride: ['Reserve un viaje de prueba', 'Use ＋ Nuevo viaje con su nombre y teléfono, y vea cómo le llega al conductor.'],
  qr: ['Imprima su letrero QR', 'Los clientes lo escanean para pedir un viaje o ver dónde va la camioneta.'],
  desk: ['Agregue a quienes reservan viajes', 'Recepción o asesores. Sáltelo si usted los reserva.'],
};
// The website's how-to guides (scripts/site-help.js), by the same names as the steps.
const HELP = 'https://turaslubtha.com/'; const HELP_IDS = ['place', 'van', 'driver', 'shift', 'ride', 'qr'];
function welcome(day, { first, dealer, steps, done, of, link, lang = 'en' }) {
  const es = lang === 'es'; const L = (en, sp) => (es ? sp : en);
  const label = (s) => (es && STEP_ES[s.key] ? STEP_ES[s.key][0] : s.label);
  const why = (s) => (es && STEP_ES[s.key] ? STEP_ES[s.key][1] : s.why);
  const need = steps.filter((s) => !s.optional); const next = need.find((s) => !s.done) || steps.find((s) => !s.done);
  const subject = day === 1 ? L(`Welcome to Turas Lúbtha: your next step at ${dealer}`, `Bienvenido a Turas Lúbtha: su siguiente paso en ${dealer}`)
    : day === 3 ? L(`${done} of ${of} steps done at ${dealer}`, `${done} de ${of} pasos hechos en ${dealer}`)
      : L(`One week in at ${dealer}: almost there`, `Una semana en ${dealer}: ya casi`);
  const lines = [
    L(`Hi ${first},`, `Hola, ${first}:`), '',
    day === 1 ? L(`Thanks for setting up ${dealer}. Here's where you are:`, `Gracias por configurar ${dealer}. Así va:`)
      : day === 3 ? L('A quick look at where you are:', 'Un vistazo a cómo va:')
        : L(`It's been a week. A few steps left before ${dealer}'s shuttle runs on its own:`, `Ya pasó una semana. Faltan pocos pasos para que el shuttle de ${dealer} funcione solo:`),
    '',
    ...steps.map((s) => `  ${s.done ? '✓' : s === next ? '→' : '○'} ${label(s)}${s.optional && !s.done ? L(' (if you need it)', ' (si lo necesita)') : ''}`),
    '',
    ...(next ? [L(`Next: ${label(next)}.`, `Siguiente: ${label(next)}.`), why(next), ...(HELP_IDS.includes(next.key) ? [L(`How-to: ${HELP}help.html#${next.key}`, `Paso a paso: ${HELP}es/help.html#${next.key}`)] : []), ''] : []),
    L(`Your Getting started list is at the top of the Overview, with a button for each step:\n${link}`, `Su lista de Primeros pasos está arriba en el Resumen, con un botón para cada paso:\n${link}`), '',
    day === 7 ? L('These notes stop once you\'re set up.', 'Estas notas se detienen cuando ya esté listo.') : L('Each step ticks itself off once it\'s done.', 'Cada paso se marca solo cuando está hecho.'),
    'Turas Lúbtha',
  ];
  return { subject, text: lines.join('\n') };
}

// ---------- Invite a business: someone joined with your link; your free month is in ----------
function inviteNote(kind, { dealer, other, link, lang = 'en' }) {
  const L = (en, sp) => (lang === 'es' ? sp : en);
  if (kind === 'joined') return {
    subject: L(`${other} joined with your invite link`, `${other} se unió con su enlace de invitación`),
    text: [L(`Good news: ${other} signed up for Turas Lúbtha with ${dealer}'s invite link.`, `Buenas noticias: ${other} se registró en Turas Lúbtha con el enlace de invitación de ${dealer}.`), '',
      L('When they start paying, you both get a month free. We\'ll email you when yours is added.', 'Cuando empiecen a pagar, los dos reciben un mes gratis. Le avisaremos por correo cuando se agregue el suyo.'), '',
      L(`See who joined in Settings → Billing:\n${link}`, `Vea quién se unió en Ajustes → Facturación:\n${link}`), '', 'Turas Lúbtha'].join('\n') };
  const by = kind === 'credit_by';
  return {
    subject: L(`A free month for ${dealer}`, `Un mes gratis para ${dealer}`),
    text: [by ? L(`Thanks for inviting ${other}. They've started paying, so ${dealer} gets a month free.`, `Gracias por invitar a ${other}. Ya empezaron a pagar, así que ${dealer} recibe un mes gratis.`)
      : L(`Thanks for joining through ${other}. ${dealer} gets a month free.`, `Gracias por unirse a través de ${other}. ${dealer} recibe un mes gratis.`), '',
      L('It\'s a credit on your account and comes off your next bill on its own. Nothing to do.', 'Es un crédito en su cuenta y se descuenta solo de su próxima factura. No tiene que hacer nada.'), '',
      L(`Your bills are in Settings → Billing:\n${link}`, `Sus facturas están en Ajustes → Facturación:\n${link}`), '', 'Turas Lúbtha'].join('\n') };
}

// ---------- a card payment didn't go through ----------
function paymentNote(again, { dealer, link, lang = 'en' }) {
  const es = lang === 'es'; const L = (en, sp) => (es ? sp : en);
  return {
    subject: again ? L(`Reminder: ${dealer}'s shuttle payment still needs a new card`, `Recordatorio: el pago del shuttle de ${dealer} aún necesita otra tarjeta`)
      : L(`${dealer}: your shuttle payment didn't go through`, `${dealer}: el pago de su shuttle no se completó`),
    text: [L('Hi,', 'Hola:'), '',
      again ? L('The card on file still isn’t working, so the payment for your shuttle hasn’t gone through yet.', 'La tarjeta registrada sigue sin funcionar, así que el pago de su shuttle aún no se ha completado.')
        : L('The card on file for your shuttle was declined. This happens when a card expires or the bank stops a charge, and it’s easy to fix.', 'La tarjeta registrada para su shuttle fue rechazada. Pasa cuando una tarjeta vence o el banco detiene un cobro, y es fácil de arreglar.'), '',
      L('Open Billing and press “Card & invoices” to add a new card:', 'Abra Facturación y pulse «Tarjeta y facturas» para agregar otra tarjeta:'), link, '',
      L('Everything keeps working while you sort it out. Stripe will try the card again over the next few days.', 'Todo sigue funcionando mientras lo resuelve. Stripe volverá a intentar el cobro en los próximos días.'), '',
      L('Questions? Just reply to this email.', '¿Preguntas? Responda a este correo.'), 'Turas Lúbtha'].join('\n'),
  };
}

// ---------- the timers inside a business's app ----------
function mountNudges(app, ctx) {
  const { q, getSettings, setSetting, mailer, tz, jobsHere, resting, planInfo, firstSteps, siteUrl, billingInfo, logEmail = () => {}, emailsOff = () => false, inviteNews = () => [] } = ctx;
  const managers = () => q("SELECT name, email, lang FROM users WHERE active = 1 AND role = 'admin' AND COALESCE(support, 0) = 0 AND email LIKE '%@%'").all();
  const hour = (at) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz(), hour: '2-digit', hourCycle: 'h23' }).format(at));
  const send = (kind, build) => {
    let n = 0;
    for (const u of managers()) {
      const m = build(u.lang === 'es' ? 'es' : 'en', u);
      mailer.send({ to: u.email, subject: m.subject, text: m.text })
        .then(() => { try { logEmail({ kind, to: u.email, subject: m.subject }); } catch { /* the log is a nice-to-have */ } })
        .catch((e) => console.error(new Date().toLocaleString(), `[nudge] Emailing ${u.email} failed: ${e.message}`));
      n++;
    }
    return n;
  };
  const dealer = () => getSettings().dealer_name || 'Your shuttle';

  // Returns what it sent (for tests): [{ kind, to }]
  function tick(at = new Date()) {
    const base = siteUrl && siteUrl(); const pl = planInfo();
    if (!mailer.configured || !base || !pl || emailsOff()) return []; // the owner can stop them for a business
    const h = hour(at); if (h < 8 || h >= 18) return []; // working hours, their time
    const s = getSettings(); const sent = [];
    const setupAge = s.setup_at ? (at - Date.parse(s.setup_at)) / DAY : null;
    if (s.setup_done !== '1') return sent;
    // Welcome notes: day 1, 3 and 7 after setup, only the latest one due.
    if (setupAge != null && setupAge >= 1 && setupAge < 14) {
      const done = String(s.welcome_sent || '').split(',').filter(Boolean);
      const due = [7, 3, 1].find((d) => setupAge >= d && !done.includes(String(d)));
      if (due) {
        setSetting('welcome_sent', [...new Set([...done, '1', '3', '7'].filter((d) => Number(d) <= due))].join(','));
        const fs = firstSteps();
        if (fs.show) sent.push({ kind: `welcome${due}`, to: send(`welcome${due}`, (lang, u) => welcome(due, { first: String(u.name || '').split(' ')[0] || 'there', dealer: dealer(), steps: fs.steps, done: fs.done, of: fs.of, link: `${base}/admin`, lang })) });
      }
    }
    // Room for more: once per plan size, not in the first week (the welcome notes are enough then).
    if (setupAge == null || setupAge >= 7) {
      for (const k of ['vans', 'drivers']) {
        const max = Number(pl.limits && pl.limits[`max_${k}`]) || 0; const used = pl.used[k] || 0;
        if (!max || used < 1 || used < max - (max >= 3 ? 1 : 0)) continue;
        const key = `nudge_${k}`; if (s[key] === String(max)) continue;
        setSetting(key, String(max));
        sent.push({ kind: k, to: send(k, (lang) => headsUp(k, { dealer: dealer(), used, max, link: `${base}/admin#settings/billing/${k}`, lang })) });
      }
    }
    // The free trial ends in 3 days or less (and they haven't picked a paid plan yet).
    if (pl.trial_ends && pl.trial_days_left > 0 && pl.trial_days_left <= 3 && s.nudge_trial !== pl.trial_ends) {
      let subscribed = false; try { subscribed = !!(billingInfo && billingInfo().subscribed); } catch { /* not set up */ }
      setSetting('nudge_trial', pl.trial_ends);
      if (!subscribed) sent.push({ kind: 'trial', to: send('trial', (lang) => headsUp('trial', { dealer: dealer(), trialName: pl.name, trialEnds: pl.trial_ends, link: `${base}/admin#settings/billing`, lang })) });
    }
    // A card payment failed: tell the managers once, and once more after 4 days if it still hasn't gone through.
    let bill = null; try { bill = billingInfo ? billingInfo() : null; } catch { /* billing isn't set up */ }
    const behind = !!(bill && bill.subscribed && ['past_due', 'unpaid'].includes(bill.status) && bill.collect !== 'invoice');
    let pay = null; try { pay = JSON.parse(s.nudge_pay || 'null'); } catch { pay = null; }
    if (!behind) { if (pay) setSetting('nudge_pay', ''); }
    else if (!pay || (!pay.again && at - Date.parse(pay.first) >= 4 * DAY)) {
      const again = !!pay; setSetting('nudge_pay', JSON.stringify(again ? { ...pay, again: at.toISOString() } : { first: at.toISOString() }));
      sent.push({ kind: 'payment', to: send('payment', (lang) => paymentNote(again, { dealer: dealer(), link: `${base}/admin#settings/billing`, lang })) });
    }
    // Invite a business: someone joined with this business's link, or a free month was added (each told once).
    let news = []; try { news = inviteNews() || []; } catch { /* billing isn't set up */ }
    if (news.length) {
      let told = []; try { told = JSON.parse(s.invite_told || '[]'); } catch { /* start again */ }
      const fresh = news.filter((n) => !told.includes(n.key));
      if (fresh.length) {
        setSetting('invite_told', JSON.stringify([...told, ...fresh.map((n) => n.key)].slice(-200)));
        for (const n of fresh) sent.push({ kind: 'invite', to: send('invite', (lang) => inviteNote(n.kind, { dealer: dealer(), other: n.other, link: `${base}/admin#settings/billing`, lang })) });
      }
    }
    return sent;
  }
  app.locals.nudgeTick = tick;
  if (jobsHere) setInterval(() => { if (resting()) return; try { tick(); } catch (e) { console.error('Manager emails failed:', e.message); } }, 600000).unref();
}

module.exports = { checkUp, weeklyOwner, headsUp, welcome, inviteNote, paymentNote, mountNudges };
