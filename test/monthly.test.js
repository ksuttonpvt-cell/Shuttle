process.removeAllListeners('warning');
const { seedTestSite } = require('./helpers');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');
const { createPdf, latin } = require('../src/pdf');

// The monthly one-pager: the month's numbers, a one-page PDF, and the email on the 1st.
const mails = [];
let server; let base; let db; let app;
before(async () => {
  db = seedTestSite(openDb(':memory:'));
  ensureAdmin(db, { email: 'boss@month.test', password: 'adminpass1', name: 'Ken' });
  app = createApp(db, { publicUrl: 'https://shuttle.test', noTimers: true, restart: () => {},
    mailer: { configured: true, config: () => ({}), send: async (m) => { mails.push(m); return { ok: true }; } } });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
function client() {
  let cookie = '';
  return async (p, { method, body, raw } = {}) => {
    const res = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'), headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const set = res.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    if (raw) return { status: res.status, type: res.headers.get('content-type'), disp: res.headers.get('content-disposition'), buf: Buffer.from(await res.arrayBuffer()) };
    return { status: res.status, data: await res.json().catch(() => null) };
  };
}

test('pdf writer: a valid one-page file, safe text', () => {
  const p = createPdf(); p.text(40, 40, 'Hi (there) \\ “quoted” — ★'); p.rect(40, 80, 100, 20, { fill: '#334e68' }); p.line(40, 120, 200, 120);
  const b = p.toBuffer({ title: 'Test' });
  const s = b.toString('latin1');
  assert.ok(s.startsWith('%PDF-1.4')); assert.ok(s.trimEnd().endsWith('%%EOF'));
  assert.match(s, /\(Hi \\\(there\\\) \\\\ "quoted" - \*\) Tj/);
  // The cross-reference offsets point at the objects.
  const xref = s.slice(s.lastIndexOf('xref'));
  const offs = [...xref.matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
  offs.forEach((o, i) => assert.ok(s.startsWith(`${i + 1} 0 obj`, o), `object ${i + 1}`));
  assert.equal(latin('Pat’s ride — 9:30'), "Pat's ride - 9:30");
});

test('monthly one-pager: numbers, PDF download, email on the 1st, switch', async () => {
  const a = client(); await a('/api/login', { body: { email: 'boss@month.test', password: 'adminpass1' } });
  const sam = (await a('/api/users', { body: { name: 'Sam Driver', email: 'sam@month.test', roles: ['driver'], password: 'password123' } })).data.user;
  // November 2026: 3 rides done (2 on time), one no-show; October: 2 done.
  const ride = (day, hh, status, extra = {}) => db.prepare(`INSERT INTO rides (type, customer_name, customer_phone, address, scheduled_at, passengers, status, driver_id, onboard_at, cancel_reason, source, track_token, created_at, updated_at)
    VALUES (?, ?, '3035550100', '1 Main St', ?, ?, ?, ?, ?, ?, 'advisor', ?, ?, ?)`).run(extra.type || 'pickup', extra.name || 'Pat Rider', `${day}T${hh}:00:00Z`, extra.pax || 1, status, sam.id,
    extra.onboard || null, extra.reason || null, `tok${Math.random().toString(36).slice(2)}`, `${day} 08:00:00`, `${day} 08:00:00`);
  ride('2026-11-03', '16', 'completed', { onboard: '2026-11-03T16:05:00Z', pax: 2 });
  ride('2026-11-03', '18', 'completed', { onboard: '2026-11-03T18:30:00Z', type: 'dropoff' });
  ride('2026-11-17', '17', 'completed', { onboard: '2026-11-17T17:02:00Z' });
  ride('2026-11-18', '17', 'cancelled', { reason: 'No-show: nobody came out' });
  ride('2026-10-08', '17', 'completed', { onboard: '2026-10-08T17:00:00Z' });
  ride('2026-10-09', '17', 'completed', { onboard: '2026-10-09T17:00:00Z' });
  db.prepare("INSERT INTO shifts (driver_id, started_at, ended_at, miles) VALUES (?, '2026-11-03T15:00:00Z', '2026-11-03T21:00:00Z', 42.4)").run(sam.id);
  await a('/api/reports/costs/rates', { method: 'PUT', body: { per_mile: 0.5, hourly: 20 } });

  const m = (await a('/api/reports/month?month=2026-11')).data;
  assert.equal(m.name, 'November 2026');
  assert.equal(m.completed, 3); assert.equal(m.people, 4); assert.equal(m.no_shows, 1);
  assert.equal(m.on_time_pct, 67);
  assert.equal(m.change.completed, 50, 'up 50% from October');
  assert.equal(m.per_day.length, 30); assert.equal(m.per_day[2], 2); assert.equal(m.per_day[16], 1);
  assert.equal(m.miles, 42); assert.equal(m.hours, 6);
  assert.equal(m.cost.total, 141.2); assert.equal(m.cost.per_ride, 70.6, "only weeks with shift time count");
  assert.equal(m.drivers[0].name, 'Sam Driver'); assert.equal(m.drivers[0].rides, 3);
  assert.equal((await a('/api/reports/month?month=2026-13')).data.month !== '2026-13', true, 'a bad month falls back to last month');

  const pdf = await a('/api/reports/month.pdf?month=2026-11', { raw: true });
  assert.equal(pdf.status, 200); assert.equal(pdf.type, 'application/pdf');
  assert.match(pdf.disp, /attachment; filename="shuttle-2026-11.pdf"/);
  const text = pdf.buf.toString('latin1');
  assert.ok(text.startsWith('%PDF')); assert.match(text, /\(Shuttle month: November 2026\)/); assert.match(text, /\(Sam Driver\)/); assert.match(text, /\(\$70\.60\)/);
  assert.match((await a('/api/reports/month.pdf?month=2026-11&view=1', { raw: true })).disp, /^inline/);

  // Managers only.
  const s = client(); await s('/api/login', { body: { email: 'sam@month.test', password: 'password123' } });
  assert.equal((await s('/api/reports/month.pdf?month=2026-11', { raw: true })).status, 403);

  // On the 1st from 7 AM (Denver): last month's PDF to the daily email list, once.
  await a('/api/summary', { method: 'PUT', body: { to: 'gm@example.com' } });
  const at = (iso) => new Date(iso);
  assert.equal(app.locals.monthlyTick(at('2026-12-01T13:00:00Z')), null, '6 AM is too early');
  assert.equal(app.locals.monthlyTick(at('2026-12-02T15:00:00Z')), null, 'only on the 1st');
  const sent = app.locals.monthlyTick(at('2026-12-01T15:00:00Z'));
  assert.equal(sent.month, '2026-11'); assert.deepEqual(sent.to, ['gm@example.com']);
  await new Promise((r) => setTimeout(r, 20));
  const mail = mails.at(-1);
  assert.match(mail.subject, /November 2026 on one page/);
  assert.match(mail.text, /3 rides done, 4 people carried, 67% on time/);
  assert.equal(mail.attachments[0].filename, 'shuttle-2026-11.pdf');
  assert.ok(mail.attachments[0].content.toString('latin1').startsWith('%PDF'));
  assert.equal(app.locals.monthlyTick(at('2026-12-01T18:00:00Z')), null, 'once a month');

  // Unticked: no email. Switched off: no page.
  assert.equal((await a('/api/reports/month/settings', { method: 'PUT', body: { email: false } })).data.email, false);
  db.prepare("DELETE FROM settings WHERE key = 'monthly_sent'").run();
  assert.equal(app.locals.monthlyTick(at('2026-12-01T15:00:00Z')), null);
  await a('/api/settings', { method: 'PATCH', body: { features_off: 'monthly' } });
  assert.equal((await a('/api/reports/month?month=2026-11')).status, 403);
});

test('mailer: a message with a PDF is multipart with the file in base64', async () => {
  const net = require('node:net');
  let got = '';
  const srv = net.createServer((sock) => {
    sock.write('220 hi\r\n'); let buf = ''; let data = false;
    sock.on('data', (d) => {
      buf += d.toString('latin1');
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (data) { if (line === '.') { data = false; sock.write('250 ok\r\n'); } else got += `${line}\n`; continue; }
        if (/^DATA/.test(line)) { data = true; sock.write('354 go\r\n'); } else if (/^QUIT/.test(line)) sock.end('221 bye\r\n'); else sock.write('250 ok\r\n');
      }
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { createMailer } = require('../src/mailer');
  const m = createMailer(() => ({ host: '127.0.0.1', port: srv.address().port, secure: 'none', user: '', pass: '', from: 'shuttle@example.com' }));
  try {
    await m.send({ to: 'gm@example.com', subject: 'Month', text: 'See attached.', attachments: [{ filename: 'shuttle-2026-11.pdf', contentType: 'application/pdf', content: Buffer.from('%PDF-1.4 test') }] });
    assert.match(got, /Content-Type: multipart\/mixed; boundary="/);
    assert.match(got, /Content-Disposition: attachment; filename="shuttle-2026-11.pdf"/);
    assert.ok(got.includes(Buffer.from('%PDF-1.4 test').toString('base64')));
  } finally { srv.close(); }
});
