// A paper run sheet: today's and tomorrow's rides on one printable page, so the desk can keep going
// if the internet or the power goes out. Only desk staff and managers can open it, and only what they
// choose to print ends up on paper.
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const T = {
  en: { title: 'Run sheet', printed: 'Printed', print: '🖨 Print', time: 'Time', what: 'Ride', who: 'Customer', phone: 'Phone', where: 'Address', ppl: 'People', driver: 'Driver', notes: 'Notes', done: 'Done',
    pickup: 'Pick up', dropoff: 'Drop off', none: 'No rides booked.', extra: 'Rides added on paper', keep: 'Keep this sheet private: it has customers’ names and phone numbers. Shred it at the end of the day.',
    shop: 'Shop phone', today: 'Today', tomorrow: 'Tomorrow', status: { requested: 'waiting', assigned: 'assigned', en_route: 'on the way', onboard: 'on board', completed: 'done' } },
  es: { title: 'Hoja de viajes', printed: 'Impresa', print: '🖨 Imprimir', time: 'Hora', what: 'Viaje', who: 'Cliente', phone: 'Teléfono', where: 'Dirección', ppl: 'Personas', driver: 'Conductor', notes: 'Notas', done: 'Listo',
    pickup: 'Recoger', dropoff: 'Llevar', none: 'No hay viajes reservados.', extra: 'Viajes agregados a mano', keep: 'Guarda esta hoja en privado: tiene nombres y teléfonos de clientes. Destrúyela al final del día.',
    shop: 'Teléfono del negocio', today: 'Hoy', tomorrow: 'Mañana', status: { requested: 'esperando', assigned: 'asignado', en_route: 'en camino', onboard: 'a bordo', completed: 'listo' } },
};

function mountRunSheet(app, { q, requireRole, tz, localDate, brandName, contactPhone }) {
  app.get('/api/run-sheet', requireRole('advisor'), (req, res) => {
    const lang = req.query.lang === 'es' || (req.query.lang !== 'en' && req.user.lang === 'es') ? 'es' : 'en'; const t = T[lang];
    const loc = lang === 'es' ? 'es-US' : 'en-US';
    const today = localDate(new Date().toISOString());
    const tomorrow = new Date(Date.parse(`${today}T12:00:00Z`) + 86400000).toISOString().slice(0, 10);
    // A wide window, then keep the two local days.
    const from = new Date(Date.now() - 36 * 3600000).toISOString(); const to = new Date(Date.now() + 72 * 3600000).toISOString();
    const rides = q(`SELECT r.*, d.name AS driver_name FROM rides r LEFT JOIN users d ON d.id = r.driver_id
                     WHERE r.scheduled_at >= ? AND r.scheduled_at < ? AND r.status <> 'cancelled' AND r.cleared_at IS NULL ORDER BY r.scheduled_at`).all(from, to);
    const time = (iso) => new Date(iso).toLocaleTimeString(loc, { timeZone: tz(), hour: 'numeric', minute: '2-digit' });
    const dayName = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString(loc, { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' });
    const table = (day, label) => {
      const list = rides.filter((r) => localDate(r.scheduled_at) === day);
      const rows = list.map((r) => `<tr><td class="nw"><b>${esc(time(r.scheduled_at))}</b>${r.priority === 'urgent' ? ' ⚡' : ''}</td><td>${esc(r.type === 'pickup' ? t.pickup : t.dropoff)}${r.status !== 'requested' ? `<div class="s">${esc(t.status[r.status] || r.status)}</div>` : ''}</td>
        <td>${esc(r.customer_name)}${r.lang === 'es' ? ' <span class="s">(ES)</span>' : ''}${r.ro_number ? `<div class="s">RO ${esc(r.ro_number)}</div>` : ''}</td><td class="nw">${esc(r.customer_phone || '')}</td><td>${esc(r.address)}</td>
        <td class="c">${esc(r.passengers || 1)}</td><td>${esc(r.driver_name ? r.driver_name.split(' ')[0] : '')}</td><td class="n">${esc(r.notes || '')}</td><td class="c"><span class="box">${r.status === 'completed' ? '✓' : ''}</span></td></tr>`).join('');
      return `<h2>${esc(label)} · ${esc(dayName(day))} <span class="s">(${list.length})</span></h2>
        <table><thead><tr><th>${t.time}</th><th>${t.what}</th><th>${t.who}</th><th>${t.phone}</th><th>${t.where}</th><th>${t.ppl}</th><th>${t.driver}</th><th>${t.notes}</th><th>${t.done}</th></tr></thead>
        <tbody>${rows || `<tr><td colspan="9" class="empty">${t.none}</td></tr>`}</tbody></table>`;
    };
    const blank = '<tr>' + '<td>&nbsp;</td>'.repeat(9) + '</tr>';
    const now = new Date().toLocaleString(loc, { timeZone: tz(), dateStyle: 'medium', timeStyle: 'short' });
    res.type('html').set('Cache-Control', 'no-store').set('X-Robots-Tag', 'noindex').send(`<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(t.title)} · ${esc(brandName())}</title>
<style>@page{size:letter landscape;margin:.4in}*{box-sizing:border-box}body{font:13px/1.35 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#111;margin:16px;background:#fff}
header{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;border-bottom:2px solid #111;padding-bottom:8px}
h1{margin:0;font-size:22px}h2{font-size:16px;margin:18px 0 6px}.s{color:#555;font-size:11px;font-weight:400}
.wrap{overflow-x:auto}table{width:100%;border-collapse:collapse;min-width:760px}th,td{border:1px solid #999;padding:5px 6px;text-align:left;vertical-align:top}th{background:#eee;font-size:12px}
td.nw{white-space:nowrap}td.c{text-align:center}td.n{max-width:180px}.box{display:inline-block;width:16px;height:16px;border:1.5px solid #111;line-height:14px;text-align:center}
.empty{color:#555;text-align:center}.extra td{height:28px}.keep{margin-top:14px;font-size:11px;color:#444}
.bar button{font:inherit;font-size:15px;padding:8px 18px;border-radius:10px;border:0;background:#111;color:#fff;cursor:pointer}
@media print{.bar{display:none}body{margin:0}.wrap{overflow:visible}table{min-width:0}h2{break-after:avoid}tr{break-inside:avoid}}</style></head><body>
<header><div><h1>🚐 ${esc(t.title)} · ${esc(brandName())}</h1><div class="s">${esc(t.printed)} ${esc(now)}${contactPhone() ? ` · ${esc(t.shop)}: ${esc(contactPhone())}` : ''}</div></div><div class="bar"><button type="button" onclick="print()">${esc(t.print)}</button></div></header>
<div class="wrap">${table(today, t.today)}</div>
<div class="wrap">${table(tomorrow, t.tomorrow)}</div>
<div class="wrap"><h2>${esc(t.extra)}</h2><table class="extra"><thead><tr><th>${t.time}</th><th>${t.what}</th><th>${t.who}</th><th>${t.phone}</th><th>${t.where}</th><th>${t.ppl}</th><th>${t.driver}</th><th>${t.notes}</th><th>${t.done}</th></tr></thead><tbody>${blank.repeat(6)}</tbody></table></div>
<p class="keep">🔒 ${esc(t.keep)}</p></body></html>`);
  });
}
module.exports = { mountRunSheet };
