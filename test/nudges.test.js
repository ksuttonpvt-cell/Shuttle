// The owner's Monday email, and a hosted business's welcome notes, room-for-more and trial emails.
process.removeAllListeners('warning');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { openDb } = require('../src/db');
const { createApp, ensureAdmin } = require('../src/app');
const { createBus } = require('../src/cluster');
const { createSite } = require('../src/frontdoor');
const { seedTestSite } = require('./helpers');
const { weeklyOwner, headsUp, welcome } = require('../src/nudges');

const sent = [];
const mailer = { configured: true, send: async (m) => { sent.push(m); return { ok: true }; } };
let site; let dataDir; let homeDb;
before(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-nudge-'));
  homeDb = seedTestSite(openDb(path.join(dataDir, 'shuttle.db')));
  ensureAdmin(homeDb, { email: 'owner@home.test', password: 'home-pass-1', name: 'Home Owner' });
  homeDb.prepare("UPDATE users SET owner = 1 WHERE email = 'owner@home.test'").run();
  homeDb.prepare("INSERT INTO settings (key, value) VALUES ('timezone', 'America/Denver') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
  site = createSite({ db: homeDb, dataDir, domain: 'turaslubtha.com', bus: createBus(), openDb, createApp,
    homeOpts: { noTimers: true, superEmail: 'owner@home.test', mailer, publicUrl: 'https://shuttle.test' },
    businessOpts: () => ({ noTimers: true, mailer }), homeUrl: () => 'https://shuttle.test' });
});
after(() => { site.businesses.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

const today17 = () => new Date(`${new Date().toISOString().slice(0, 10)}T17:00:00Z`); // 10 or 11 in the morning in Denver
const set = (db, k, v) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);
function business(slug, plan) {
  site.businesses.create({ slug, name: `${slug} Auto`, by: 'owner@home.test', plan });
  const e = site.businesses.load(slug);
  for (const [k, v] of [['setup_done', '1'], ['dealer_name', `${slug} Auto`], ['timezone', 'America/Denver'], ['dealer_address', '1 Main St'], ['dealer_lat', '40'], ['dealer_lng', '-105']]) set(e.db, k, v);
  e.db.prepare("INSERT INTO users (name, email, role, password_hash, lang) VALUES ('Pat Owner', ?, 'admin', 'x', NULL), ('Rosa Díaz', ?, 'admin', 'x', 'es')").run(`pat@${slug}.test`, `rosa@${slug}.test`);
  return e;
}

test('welcome notes on day 1, 3 and 7, once each, in each manager’s language, and only while setting up', () => {
  const e = business('welcomeco', 'free'); const tick = e.app.locals.nudgeTick; const at = today17();
  const setupDaysAgo = (d) => set(e.db, 'setup_at', new Date(at - d * 86400000).toISOString());
  setupDaysAgo(0.5); sent.length = 0;
  assert.deepEqual(tick(at), [], 'not on the first day');
  setupDaysAgo(1.2);
  assert.deepEqual(tick(at), [{ kind: 'welcome1', to: 2 }]);
  const en = sent.find((m) => m.to === 'pat@welcomeco.test'); const es = sent.find((m) => m.to === 'rosa@welcomeco.test');
  assert.match(en.subject, /Welcome to Turas Lúbtha: your next step at welcomeco Auto/);
  assert.match(en.text, /✓ Put your place on the map/); assert.match(en.text, /→ Add your van/); assert.match(en.text, /https:\/\/turaslubtha\.com\/welcomeco\/admin/); assert.match(en.text, /How-to: https:\/\/turaslubtha\.com\/help\.html#van/);
  assert.match(es.subject, /Bienvenido/); assert.match(es.text, /es\/help\.html#van/); assert.match(es.text, /→ Agregue su camioneta/);
  assert.deepEqual(tick(at), [], 'once');
  setupDaysAgo(3.5); assert.deepEqual(tick(at).map((x) => x.kind), ['welcome3']);
  // Missed day 3 and 7 (PC was off)? Only the latest goes.
  set(e.db, 'welcome_sent', '1'); setupDaysAgo(8);
  assert.deepEqual(tick(at).map((x) => x.kind), ['welcome7']);
  assert.equal(e.db.prepare("SELECT value FROM settings WHERE key = 'welcome_sent'").get().value.split(',').sort().join(','), '1,3,7');
  // Set up already (or the list hidden): no notes.
  set(e.db, 'welcome_sent', ''); set(e.db, 'first_steps_hidden', '1'); setupDaysAgo(1.5); sent.length = 0;
  assert.deepEqual(tick(at), []); assert.equal(sent.length, 0);
  // Outside working hours: nothing, even when due.
  set(e.db, 'first_steps_hidden', '0'); set(e.db, 'welcome_sent', '');
  assert.deepEqual(tick(new Date(`${at.toISOString().slice(0, 10)}T09:00:00Z`)), [], '2–3 in the morning in Denver');
});

test('room for more: once per plan size, after the first week, with the Billing link', () => {
  const e = business('fullco', 'free'); const tick = e.app.locals.nudgeTick; const at = today17();
  set(e.db, 'setup_at', new Date(at - 2 * 86400000).toISOString()); set(e.db, 'welcome_sent', '1,3,7');
  e.db.prepare("INSERT INTO vehicles (name, seats) VALUES ('Van 1', 7)").run();
  sent.length = 0;
  assert.deepEqual(tick(at), [], 'not in the first week');
  set(e.db, 'setup_at', new Date(at - 9 * 86400000).toISOString());
  assert.deepEqual(tick(at), [{ kind: 'vans', to: 2 }]);
  const m = sent.find((x) => x.to === 'pat@fullco.test');
  assert.match(m.subject, /fullco Auto is using all 1 van/); assert.match(m.text, /https:\/\/turaslubtha\.com\/fullco\/admin#settings\/billing\/vans/);
  assert.match(sent.find((x) => x.to === 'rosa@fullco.test').subject, /está usando su camioneta/);
  assert.deepEqual(tick(at), [], 'once for this plan size');
  // A bigger plan: told again only when that fills up too.
  site.businesses.setPlan('fullco', { preset: 'free', limits: { max_vans: 3, max_drivers: 2 } });
  const p = site.businesses.getPlan('fullco'); site.businesses.setPlan('fullco', { ...p, limits: { ...p.limits, max_vans: 3 } });
  assert.deepEqual(tick(at), [], '1 of 3: plenty of room');
  e.db.prepare("INSERT INTO vehicles (name, seats) VALUES ('Van 2', 7)").run();
  assert.deepEqual(tick(at).map((x) => x.kind), ['vans'], '2 of 3: one left');
  assert.match(sent.at(-1).subject, /has room for one more van|tiene espacio para una camioneta más/);
});

test('the free trial ends in 3 days: one email, unless they already picked a plan', () => {
  const e = business('trialco', 'free'); const at = today17();
  set(e.db, 'setup_at', new Date(at - 20 * 86400000).toISOString());
  site.businesses.setPlan('trialco', { preset: 'dealer', trial_days: 2 });
  sent.length = 0;
  const r = e.app.locals.nudgeTick(at);
  assert.deepEqual(r.map((x) => x.kind), ['trial']);
  const m = sent.find((x) => x.to === 'pat@trialco.test');
  assert.match(m.subject, /Your Dealer free trial ends/); assert.match(m.text, /Everything you set up is kept/); assert.match(m.text, /#settings\/billing/);
  assert.match(sent.find((x) => x.to === 'rosa@trialco.test').subject, /Su prueba gratis de Dealer termina/);
  assert.deepEqual(e.app.locals.nudgeTick(at), [], 'once per trial');
});

test('the owner’s Monday email: busy, quiet, out of room, setting up; once a Monday; can be turned off', () => {
  const tick = site.homeApp.locals.ownerWeeklyTick;
  // A Monday at 9 in the morning, Denver.
  const d = new Date(); d.setUTCDate(d.getUTCDate() + ((8 - d.getUTCDay()) % 7 || 7)); const monday = new Date(`${d.toISOString().slice(0, 10)}T16:00:00Z`);
  const tuesday = new Date(monday.getTime() + 86400000);
  site.businesses.create({ slug: 'newco', name: 'New Co', by: 'owner@home.test' });
  site.businesses.load('fullco').db.prepare("INSERT INTO vehicles (name, seats) VALUES ('Van 3', 7)").run(); // 3 of 3
  sent.length = 0;
  assert.equal(tick(tuesday), null, 'Mondays only');
  const r = tick(monday);
  assert.deepEqual(r.to, ['owner@home.test']);
  assert.match(r.subject, /Your businesses this week: .*out of room/);
  assert.match(r.text, /OUT OF ROOM[\s\S]*fullco Auto: 0 rides this week · using all 3 vans · https:\/\/turaslubtha\.com\/fullco/);
  assert.match(r.text, /QUIET[\s\S]*welcomeco Auto: no rides yet · https:\/\/turaslubtha\.com\/welcomeco/);
  assert.match(r.text, /SETTING UP[\s\S]*New Co: added today, setup not finished/);
  assert.match(r.text, /https:\/\/shuttle\.test\/admin#server\/businesses/);
  assert.equal(tick(monday), null, 'once a Monday');
  // Off: nothing.
  set(homeDb, 'owner_weekly', '0'); set(homeDb, 'owner_weekly_last', '');
  assert.equal(tick(monday), null, 'turned off');
});

test('the email text on its own', () => {
  const list = [
    { slug: 'a', name: 'Busy Bee', setup_done: true, usage: { rides_week: 40, rides_prev_week: 31, rides_total: 300, last_ride: new Date().toISOString(), vans: 2 }, people: { drivers: 2 }, plan: { limits: { max_vans: 5, max_drivers: 5 } } },
    { slug: 'b', name: 'Paused Pat', paused: true, setup_done: true },
  ];
  const m = weeklyOwner(list, { link: (s) => `https://x/${s}` });
  assert.match(m.subject, /1 busy/); assert.match(m.text, /Busy Bee: 40 rides this week \(31 the week before\)/); assert.match(m.text, /PAUSED\n {2}• Paused Pat/);
  assert.match(headsUp('drivers', { dealer: 'D', used: 4, max: 5, link: 'L' }).subject, /D has room for one more driver/);
  const w = welcome(3, { first: 'Ann', dealer: 'D', steps: [{ key: 'place', label: 'Put your place on the map', done: true }, { key: 'van', label: 'Add your van', why: 'W', done: false }], done: 1, of: 2, link: 'L' });
  assert.match(w.subject, /1 of 2 steps done at D/); assert.match(w.text, /Next: Add your van\./);
});

test('every automatic email is logged for the owner, and a business’s emails can be stopped', async () => {
  await new Promise((r) => setImmediate(r)); // the log is written once each email has gone
  const log = site.businesses.emailLog({ slug: 'welcomeco' });
  assert.ok(log.some((e) => e.kind === 'welcome1' && e.to_addr === 'pat@welcomeco.test'), 'welcome notes logged');
  assert.ok(site.businesses.emailLog().some((e) => e.slug === '' && e.kind === 'weekly'), 'the Monday email logged too');
  // Stopped: nothing goes, even when due.
  const e = business('quietco', 'free'); const at = today17();
  set(e.db, 'setup_at', new Date(at - 1.5 * 86400000).toISOString());
  site.businesses.setEmailsOff('quietco', true);
  assert.equal(site.businesses.details('quietco').emails_off, true);
  assert.deepEqual(e.app.locals.nudgeTick(at), []);
  site.businesses.setEmailsOff('quietco', false);
  assert.deepEqual(e.app.locals.nudgeTick(at).map((x) => x.kind), ['welcome1'], 'back on: the note goes');
});

test('invite news: the inviter hears who joined, and both hear when their free month is added (once each)', () => {
  const by = business('inviter', 'dealer'); const fresh = business('joiner', 'dealer'); const at = today17();
  for (const e of [by, fresh]) set(e.db, 'setup_at', new Date(at - 30 * 86400000).toISOString());
  const dir = site.businesses.db; const ago = (d) => new Date(Date.now() - d * 86400000).toISOString();
  dir.prepare('INSERT INTO invited (slug, by_slug, at) VALUES (?, ?, ?)').run('joiner', 'inviter', ago(1));
  dir.prepare('INSERT INTO invited (slug, by_slug, at, by_credit_at) VALUES (?, ?, ?, ?)').run('trialco', 'inviter', ago(60), ago(90)); // long ago: not news
  sent.length = 0;
  assert.deepEqual(by.app.locals.nudgeTick(at).map((x) => x.kind), ['invite']);
  let m = sent.find((x) => x.to === 'pat@inviter.test');
  assert.match(m.subject, /joiner Auto joined with your invite link/); assert.match(m.text, /you both get a month free/); assert.match(m.text, /#settings\/billing/);
  assert.match(sent.find((x) => x.to === 'rosa@inviter.test').subject, /se unió con su enlace/);
  assert.deepEqual(fresh.app.locals.nudgeTick(at), [], 'nothing for the new one yet');
  // The new business paid: both were credited.
  dir.prepare('UPDATE invited SET paid_at = ?, new_credit_at = ?, by_credit_at = ? WHERE slug = ?').run(ago(0), ago(0), ago(0), 'joiner');
  sent.length = 0;
  assert.deepEqual(by.app.locals.nudgeTick(at).map((x) => x.kind), ['invite'], 'the joined note isn’t sent again');
  assert.match(sent.find((x) => x.to === 'pat@inviter.test').text, /Thanks for inviting joiner Auto/);
  assert.deepEqual(fresh.app.locals.nudgeTick(at).map((x) => x.kind), ['invite']);
  m = sent.find((x) => x.to === 'pat@joiner.test'); assert.match(m.subject, /A free month for joiner Auto/); assert.match(m.text, /joining through inviter Auto/);
  assert.match(sent.find((x) => x.to === 'rosa@joiner.test').text, /recibe un mes gratis/);
  assert.deepEqual([by.app.locals.nudgeTick(at), fresh.app.locals.nudgeTick(at)], [[], []], 'once each');
});

test('demo requests: a reply in the website’s language (once a day per address), and one reminder to the owner after a day', async () => {
  const home = site.homeApp; sent.length = 0;
  const d = site.businesses.demos.add({ name: 'Luz Ortega', business: 'Hotel Sol', email: 'luz@sol.test', kind: 'hotel', vans: '2-3', best_time: 'mañanas', lang: 'es' });
  await new Promise((r) => setTimeout(r, 20));
  const reply = sent.find((m) => m.to === 'luz@sol.test');
  assert.equal(reply.subject, 'Gracias por su interés en Turas Lúbtha');
  assert.match(reply.text, /Hola, Luz:/); assert.match(reply.text, /Hotel Sol/); assert.match(reply.text, /nos dijo que le conviene: mañanas/); assert.match(reply.text, /turaslubtha\.com\/es\/live\.html/);
  assert.ok(sent.some((m) => m.to === 'owner@home.test' && /Demo request: Hotel Sol/.test(m.subject)), 'the owner still hears about it');
  sent.length = 0;
  site.businesses.demos.add({ name: 'Luz Ortega', business: 'Hotel Sol', email: 'LUZ@sol.test', lang: 'es' });
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(!sent.some((m) => /luz@sol\.test/i.test(m.to)), 'sent the form twice: one reply');
  const en = home.locals.demoReplyText({ name: 'Sam', business: 'Pine Auto', lang: 'en' });
  assert.equal(en.subject, 'Thanks for asking about Turas Lúbtha'); assert.match(en.text, /Hi Sam,/); assert.match(en.text, /turaslubtha\.com\/live\.html/); assert.doesNotMatch(en.text, /works best/);
  // A day later it's still new: one reminder, for both requests.
  sent.length = 0;
  assert.deepEqual(home.locals.demoWaitTick(Date.now() + 3600000), [], 'not a day yet');
  const ids = home.locals.demoWaitTick(Date.now() + 25 * 3600000);
  assert.equal(ids.length, 2); assert.ok(ids.includes(d.id));
  await new Promise((r) => setTimeout(r, 20));
  const rem = sent.find((m) => m.to === 'owner@home.test'); assert.match(rem.subject, /2 demo requests are still waiting/); assert.match(rem.text, /luz@sol\.test/);
  assert.deepEqual(home.locals.demoWaitTick(Date.now() + 26 * 3600000), [], 'once');
  // Marked contacted, or turned off: nothing.
  const e = site.businesses.demos.add({ name: 'Max', business: 'Max Parking', email: 'max@park.test', lang: 'en' });
  site.businesses.demos.setStatus(e.id, 'contacted');
  assert.deepEqual(home.locals.demoWaitTick(Date.now() + 25 * 3600000), []);
  set(homeDb, 'demo_autoreply', '0'); sent.length = 0;
  site.businesses.demos.add({ name: 'Ann', business: 'Ann Body Shop', email: 'ann@body.test' });
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(!sent.some((m) => m.to === 'ann@body.test'), 'automatic replies off');
  set(homeDb, 'demo_autoreply', '1');
});

test('a card payment fails: the managers hear once, once more after 4 days, and not after it’s paid', () => {
  const e = business('cardco', 'dealer'); const at = today17(); const D = 86400000;
  set(e.db, 'setup_at', new Date(at - 30 * D).toISOString());
  const dir = site.businesses.db;
  dir.prepare("INSERT INTO billing (slug, customer, subscription, status, amount, collect, updated_at) VALUES ('cardco', 'cus_c', 'sub_c', 'active', 129, 'card', ?)").run(new Date().toISOString());
  sent.length = 0;
  assert.deepEqual(e.app.locals.nudgeTick(at), [], 'paid up: nothing');
  dir.prepare("UPDATE billing SET status = 'past_due' WHERE slug = 'cardco'").run();
  assert.deepEqual(e.app.locals.nudgeTick(at).map((x) => x.kind), ['payment']);
  const m = sent.find((x) => x.to === 'pat@cardco.test');
  assert.equal(m.subject, 'cardco Auto: your shuttle payment didn\'t go through'); assert.match(m.text, /Card & invoices/); assert.match(m.text, /turaslubtha\.com\/cardco\/admin#settings\/billing/);
  assert.match(sent.find((x) => x.to === 'rosa@cardco.test').subject, /el pago de su shuttle no se completó/);
  assert.deepEqual(e.app.locals.nudgeTick(new Date(+at + 2 * D)), [], 'not every day');
  sent.length = 0;
  assert.deepEqual(e.app.locals.nudgeTick(new Date(+at + 4 * D)).map((x) => x.kind), ['payment']);
  assert.match(sent[0].subject, /^Reminder: /);
  assert.deepEqual(e.app.locals.nudgeTick(new Date(+at + 9 * D)), [], 'only one reminder');
  // The owner sees it on Server → Payments.
  assert.deepEqual(site.businesses.billing.behind().map((r) => r.slug), ['cardco']);
  // Paid: forgotten; a later failure starts again.
  dir.prepare("UPDATE billing SET status = 'active' WHERE slug = 'cardco'").run();
  assert.deepEqual(e.app.locals.nudgeTick(new Date(+at + 10 * D)), []);
  assert.deepEqual(site.businesses.billing.behind(), []);
  dir.prepare("UPDATE billing SET status = 'past_due', collect = 'invoice' WHERE slug = 'cardco'").run();
  assert.deepEqual(e.app.locals.nudgeTick(new Date(+at + 11 * D)), [], 'billed by invoice: the owner handles it');
  dir.prepare("UPDATE billing SET collect = 'card' WHERE slug = 'cardco'").run();
  assert.deepEqual(e.app.locals.nudgeTick(new Date(+at + 12 * D)).map((x) => x.kind), ['payment']);
});

test('demo requests: one click emails a ready-to-go sign-up link in their language, and marks them contacted', async () => {
  const d = site.businesses.demos.add({ name: 'Ana Ruiz', business: 'Hotel Luna & Spa', email: 'ana@luna.test', kind: 'hotel', vans: '4-6', lang: 'es' });
  const home = site.homeApp; const srv = await new Promise((r) => { const s = home.listen(0, () => r(s)); });
  const b = `http://127.0.0.1:${srv.address().port}`; let cookie = '';
  const call = async (p, o = {}) => { const res = await fetch(b + p, { method: o.method || 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify(o.body || {}) });
    const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; return { status: res.status, data: await res.json().catch(() => null) }; };
  try {
    assert.equal((await call(`/api/server/demos/${d.id}/start`)).status, 401);
    await call('/api/login', { body: { email: 'owner@home.test', password: 'home-pass-1' } });
    assert.equal((await call('/api/server/demos/999999/start')).status, 404);
    sent.length = 0;
    const r = await call(`/api/server/demos/${d.id}/start`); assert.equal(r.status, 200, JSON.stringify(r.data));
    const u = new URL(r.data.link);
    assert.equal(`${u.origin}${u.pathname}${u.hash}`, 'https://turaslubtha.com/es/#pricing');
    assert.deepEqual([u.searchParams.get('start'), u.searchParams.get('biz'), u.searchParams.get('email'), u.searchParams.get('vans')], ['1', 'Hotel Luna & Spa', 'ana@luna.test', '4-6']);
    const m = sent.find((x) => x.to === 'ana@luna.test'); assert.equal(m.subject, 'Su shuttle de Hotel Luna & Spa, listo para empezar'); assert.ok(m.text.includes(r.data.link)); assert.match(m.text, /Hola, Ana:/);
    const row = site.businesses.demos.get(d.id); assert.equal(row.status, 'contacted'); assert.ok(row.start_sent_at);
    assert.ok(site.businesses.emailLog({ limit: 5 }).some((x) => x.kind === 'demo_start' && x.to_addr === 'ana@luna.test'));
  } finally { srv.close(); }
});

test('the automatic demo reply never repeats links or addresses typed on the form', () => {
  const t = site.homeApp.locals.demoReplyText;
  const m = t({ name: 'Win www.prize.test', business: 'Visit https://spam.test now', best_time: 'call bob@x.test', lang: 'en' });
  assert.doesNotMatch(m.text, /prize|spam|bob@/); assert.match(m.text, /Hi there,/); assert.match(m.text, /a demo for your business\./); assert.doesNotMatch(m.text, /works best/);
  assert.match(t({ name: 'Ana', business: 'cheap-pills.com', lang: 'es' }).text, /demo para su negocio\./);
  assert.match(t({ name: 'Ana', business: 'Hotel Sol', lang: 'en' }).text, /Hi Ana,[\s\S]*demo for Hotel Sol\./, 'ordinary names are kept');
});

test('the owner’s notes on a business, and one reminder email on the follow-up date', async () => {
  business('notesco', 'dealer'); business('otherco', 'dealer');
  const home = site.homeApp; const srv = await new Promise((r) => { const s = home.listen(0, () => r(s)); });
  const b = `http://127.0.0.1:${srv.address().port}`; let cookie = '';
  const call = async (p, o = {}) => { const res = await fetch(b + p, { method: o.method || 'GET', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: o.body ? JSON.stringify(o.body) : undefined });
    const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; return { status: res.status, data: await res.json().catch(() => null) }; };
  try {
    assert.equal((await call('/api/server/businesses/notesco/notes')).status, 401);
    await call('/api/login', { method: 'POST', body: { email: 'owner@home.test', password: 'home-pass-1' } });
    assert.equal((await call('/api/server/businesses/nope/notes')).status, 404);
    for (const bad of [{ notes: 5 }, { follow_up: '2027-02-30' }, { last_spoke: 'yesterday' }]) assert.equal((await call('/api/server/businesses/notesco/notes', { method: 'PUT', body: bad })).status, 400, JSON.stringify(bad));
    const r = await call('/api/server/businesses/notesco/notes', { method: 'PUT', body: { notes: 'Talked to Pat.\nWants a second van in spring.', last_spoke: '2026-12-20', follow_up: '2027-01-05' } });
    assert.equal(r.status, 200); assert.equal(r.data.notes.follow_up, '2027-01-05');
    const row = (await call('/api/server/businesses')).data.businesses.find((x) => x.slug === 'notesco');
    assert.deepEqual(row.my_notes, { has: true, last_spoke: '2026-12-20', follow_up: '2027-01-05' });
    assert.equal((await call('/api/server/businesses')).data.businesses.find((x) => x.slug === 'otherco').my_notes, null);
  } finally { srv.close(); }
  sent.length = 0;
  assert.deepEqual(home.locals.followTick(new Date('2027-01-04T17:00:00Z')), [], 'not yet');
  assert.deepEqual(home.locals.followTick(new Date('2027-01-05T13:00:00Z')), [], 'before 8 in the morning');
  assert.deepEqual(home.locals.followTick(new Date('2027-01-05T17:00:00Z')), ['notesco']);
  await new Promise((r) => setTimeout(r, 20));
  const m = sent.find((x) => x.to === 'owner@home.test'); assert.equal(m.subject, 'Follow up today: notesco Auto'); assert.match(m.text, /last spoke 2026-12-20/); assert.match(m.text, /second van in spring/);
  assert.deepEqual(home.locals.followTick(new Date('2027-01-06T17:00:00Z')), [], 'once');
  // A new follow-up date: reminded again on that day.
  site.businesses.notes.set('notesco', { notes: 'x', follow_up: '2027-02-01' });
  assert.deepEqual(home.locals.followTick(new Date('2027-02-01T17:00:00Z')), ['notesco']);
});
