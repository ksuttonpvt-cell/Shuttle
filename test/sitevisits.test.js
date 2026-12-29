const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createSiteVisits } = require('../src/sitevisits');

const fakeReq = (p, { ua = 'Mozilla/5.0 (iPhone)', ip = '1.2.3.4', ref = '', query = {}, method = 'GET', purpose = '' } = {}) => ({
  method, path: p, ip, query, get: (h) => ({ 'user-agent': ua, referer: ref, purpose }[h.toLowerCase()] || ''),
});

test('website visitors: people once a day, real pages only, no robots, and where they came from', () => {
  const db = new DatabaseSync(':memory:');
  let day = '2026-12-29';
  const v = createSiteVisits(db, { siteDir: path.join(__dirname, '..', 'site'), today: () => day, ownHosts: new Set(['turaslubtha.com', 'www.turaslubtha.com']) });
  v.hit(fakeReq('/', { ref: 'https://www.google.com/' }));
  v.hit(fakeReq('/demo.html', { ref: 'https://turaslubtha.com/' })); // same person, moving between pages
  v.hit(fakeReq('/demo', { ip: '5.6.7.8', query: { src: 'Flyer' } }));
  v.hit(fakeReq('/', { ua: 'Googlebot/2.1' }));
  v.hit(fakeReq('/no-such-page'));
  v.hit(fakeReq('/css/site.css'));
  v.hit(fakeReq('/', { purpose: 'prefetch' }));
  v.hit(fakeReq('/', { method: 'POST' }));
  let s = v.summary();
  assert.deepEqual(s.today, { people: 2, views: 3 });
  assert.deepEqual(s.pages.map((p) => [p.page, p.views]).sort(), [['/', 1], ['/demo', 2]]);
  assert.deepEqual(s.sources.map((x) => x.source).sort(), ['flyer', 'google']);
  day = '2026-12-30';
  v.hit(fakeReq('/')); // the same browser on a new day counts again
  s = v.summary();
  assert.equal(s.today.people, 1); assert.equal(s.week.people, 3); assert.equal(s.days.length, 30);
  assert.equal(s.days.at(-1).people, 1);
});
