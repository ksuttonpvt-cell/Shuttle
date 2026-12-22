// The usual US holidays, for "Add the usual holidays" under Settings → Rides & customers → Closed days.
// The main six are ticked to start with; the rest are offered unticked. Dates are the day itself
// (not the weekday a holiday is moved to for federal offices).
const pad = (n) => String(n).padStart(2, '0');
const ymd = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
// The nth weekday (0 = Sunday) of a month; n = -1 for the last one.
function nth(y, m, weekday, n) {
  if (n > 0) { const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay(); return ymd(y, m, 1 + ((weekday - first + 7) % 7) + (n - 1) * 7); }
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate(); const last = new Date(Date.UTC(y, m - 1, lastDay)).getUTCDay();
  return ymd(y, m, lastDay - ((last - weekday + 7) % 7));
}
// [key, English, Spanish, ticked, date for a year]
const LIST = [
  ['newyear', 'New Year’s Day', 'Año Nuevo', true, (y) => ymd(y, 1, 1)],
  ['mlk', 'Martin Luther King Jr. Day', 'Día de Martin Luther King Jr.', false, (y) => nth(y, 1, 1, 3)],
  ['presidents', 'Presidents’ Day', 'Día de los Presidentes', false, (y) => nth(y, 2, 1, 3)],
  ['memorial', 'Memorial Day', 'Día de los Caídos', true, (y) => nth(y, 5, 1, -1)],
  ['juneteenth', 'Juneteenth', 'Juneteenth', false, (y) => ymd(y, 6, 19)],
  ['july4', 'Independence Day', 'Día de la Independencia', true, (y) => ymd(y, 7, 4)],
  ['labor', 'Labor Day', 'Día del Trabajo', true, (y) => nth(y, 9, 1, 1)],
  ['veterans', 'Veterans Day', 'Día de los Veteranos', false, (y) => ymd(y, 11, 11)],
  ['thanksgiving', 'Thanksgiving', 'Día de Acción de Gracias', true, (y) => nth(y, 11, 4, 4)],
  ['dayafter', 'The day after Thanksgiving', 'El día después de Acción de Gracias', false, (y) => { const t = nth(y, 11, 4, 4); return ymd(y, 11, Number(t.slice(8)) + 1); }],
  ['xmaseve', 'Christmas Eve', 'Nochebuena', false, (y) => ymd(y, 12, 24)],
  ['christmas', 'Christmas Day', 'Navidad', true, (y) => ymd(y, 12, 25)],
  ['nye', 'New Year’s Eve', 'Fin de Año', false, (y) => ymd(y, 12, 31)],
];
// The holidays in the year from `today` (YYYY-MM-DD), soonest first, with a note for customers.
function upcoming(today) {
  const y = Number(today.slice(0, 4)); const end = `${y + 1}${today.slice(4)}`;
  const out = [];
  for (const year of [y, y + 1]) {
    for (const [key, en, es, on, at] of LIST) {
      const date = at(year); if (date < today || date >= end) continue;
      out.push({ key, date, name: en, name_es: es, ticked: on, note: key === 'dayafter' ? 'Closed the day after Thanksgiving.' : `Closed for ${en}.`, note_es: key === 'dayafter' ? 'Cerrado el día después de Acción de Gracias.' : `Cerrado por ${es}.` });
    }
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : 1));
}
module.exports = { upcoming, nth };
