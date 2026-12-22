// "Your year in rides": in early January, a short email to a shuttle's managers about last year.
// Off until a manager turns it on (Settings → Phone & email). Counts finished rides only.
const MONTHS = { en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
  es: ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'] };
const DAYS = { en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'], es: ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'] };

// The year's numbers. q: the shuttle's database; tz: its time zone.
function yearStats(q, year, tz) {
  const local = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short' });
  const parts = (iso) => Object.fromEntries(local.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  const WD = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const wide = (y) => q("SELECT r.scheduled_at, r.type, r.passengers, r.driver_id, u.name AS driver FROM rides r LEFT JOIN users u ON u.id = r.driver_id WHERE r.status = 'completed' AND r.scheduled_at >= ? AND r.scheduled_at < ?")
    .all(`${y - 1}-12-30`, `${y + 1}-01-03`).map((r) => ({ ...r, p: parts(r.scheduled_at) })).filter((r) => Number(r.p.year) === y);
  const rides = wide(year); const before = wide(year - 1).length;
  const byMonth = Array(12).fill(0); const byDay = Array(7).fill(0); const drivers = {};
  for (const r of rides) {
    byMonth[Number(r.p.month) - 1]++; byDay[WD[r.p.weekday]]++;
    if (r.driver_id) { const k = r.driver_id; drivers[k] = drivers[k] || { name: r.driver || 'A driver', rides: 0 }; drivers[k].rides++; }
  }
  const top = (arr) => (arr.some((n) => n) ? arr.indexOf(Math.max(...arr)) : -1);
  const rate = q('SELECT COUNT(*) AS n, AVG(stars) AS avg, SUM(stars = 5) AS five FROM ride_ratings rr JOIN rides r ON r.id = rr.ride_id WHERE r.scheduled_at >= ? AND r.scheduled_at < ?')
    .get(`${year}-01-01`, `${year + 1}-01-01`);
  return {
    year, rides: rides.length, before, people: rides.reduce((n, r) => n + (Number(r.passengers) || 1), 0),
    pickups: rides.filter((r) => r.type === 'pickup').length, dropoffs: rides.filter((r) => r.type === 'dropoff').length,
    busiest_month: top(byMonth), busiest_month_rides: Math.max(0, ...byMonth), busiest_day: top(byDay),
    drivers: Object.values(drivers).sort((a, b) => b.rides - a.rides).slice(0, 3),
    ratings: Number(rate.n) || 0, avg_stars: rate.n ? Math.round(rate.avg * 10) / 10 : null, five_stars: Number(rate.five) || 0,
  };
}

function yearEmail(st, { dealer, link = '', lang = 'en' }) {
  const es = lang === 'es'; const L = (en, sp) => (es ? sp : en); const M = MONTHS[es ? 'es' : 'en']; const D = DAYS[es ? 'es' : 'en'];
  const n = (x) => Number(x).toLocaleString(es ? 'es-US' : 'en-US');
  const change = st.before ? Math.round(((st.rides - st.before) / st.before) * 100) : null;
  return {
    subject: L(`${dealer}: your ${st.year} in rides`, `${dealer}: su ${st.year} en viajes`),
    text: [L(`Here's ${dealer}'s shuttle in ${st.year}:`, `Así fue el shuttle de ${dealer} en ${st.year}:`), '',
      `• ${L(`${n(st.rides)} rides (${n(st.pickups)} pickups, ${n(st.dropoffs)} drop-offs)`, `${n(st.rides)} viajes (${n(st.pickups)} recogidas, ${n(st.dropoffs)} entregas)`)}`,
      `• ${L(`${n(st.people)} people carried`, `${n(st.people)} personas transportadas`)}`,
      ...(change != null ? [`• ${change >= 0 ? L(`${change}% more than ${st.year - 1}`, `${change}% más que en ${st.year - 1}`) : L(`${-change}% fewer than ${st.year - 1}`, `${-change}% menos que en ${st.year - 1}`)}`] : []),
      ...(st.busiest_month >= 0 ? [`• ${L(`Busiest month: ${M[st.busiest_month]} (${n(st.busiest_month_rides)} rides)`, `Mes con más trabajo: ${M[st.busiest_month]} (${n(st.busiest_month_rides)} viajes)`)}`] : []),
      ...(st.busiest_day >= 0 ? [`• ${L(`Busiest day of the week: ${D[st.busiest_day]}`, `Día de la semana con más trabajo: ${D[st.busiest_day]}`)}`] : []),
      ...(st.ratings ? [`• ${L(`${st.avg_stars} stars on average from ${n(st.ratings)} ratings (${n(st.five_stars)} five-star)`, `${st.avg_stars} estrellas en promedio de ${n(st.ratings)} calificaciones (${n(st.five_stars)} de cinco estrellas)`)}`] : []),
      ...(st.drivers.length ? ['', L('Most rides:', 'Más viajes:'), ...st.drivers.map((d, i) => `  ${i + 1}. ${d.name}: ${n(d.rides)}`), '', L('A good moment to say thanks to your drivers.', 'Buen momento para dar las gracias a sus conductores.')] : []),
      '', ...(link ? [L('More in Reports:', 'Más en Reportes:'), link, ''] : []),
      L('You get this once a year. Turn it off in Settings → Phone & email.', 'Lo recibe una vez al año. Puede desactivarlo en Ajustes → Teléfono y correo.'), 'Turas Lúbtha'].join('\n'),
  };
}

module.exports = { yearStats, yearEmail };
