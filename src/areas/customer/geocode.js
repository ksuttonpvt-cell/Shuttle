// geocoding (address search), and the business's own key for drive times and address search
// Part of the shuttle server: mounted from src/app.js with the helpers it uses.
const roads = require('../../roads');

function mountGeocode(app, kit) {
  const {
    bad, clientIp, countMap, dealerOrigin, getSettings, limits, opts, q, requireRole, setSetting, str
  } = kit;

  // ---------- geocoding (address search) ----------
  // Address search uses OpenStreetMap's free Nominatim service, which allows about one
  // lookup a second and blocks sites that go over. Lookups are cached, shared when two
  // people type the same thing, paced to one at a time, and time out after 8 seconds.
  const geoCache = new Map(); const geoInFlight = new Map();
  app.get('/api/geocode', requireRole(), async (req, res) => geocode(req, res));
  app.get('/api/public/geocode', async (req, res) => {
    if (getSettings().public_requests !== '1') return bad(res, 'Disabled.', 403);
    const key = `geo|${clientIp(req)}`; // customer page: lookups per address per hour
    if (limits.count(key, 3600000) >= 60) return res.json({ results: [], error: 'Too many searches. Tap the map to drop a pin instead.' });
    limits.hit(key, 3600000);
    return geocode(req, res);
  });
  // With the business's own key, its service answers first; if it fails, the free one does.
  async function lookupAddress(text) {
    const own = roads.roadService(getSettings());
    if (own) {
      try {
        const results = await roads.createKeyedGeocoder(own, { fetchImpl: opts.roadFetch || fetch })(text, dealerOrigin());
        countMap('search', own.id);
        return results;
      } catch (e) { console.log(new Date().toLocaleString(), '[address search]', `${own.name} failed, using the free one: ${e.message}`); }
    }
    const results = await freeLookup(text);
    countMap('search', 'free');
    return results;
  }
  async function freeLookup(text) {
    // The free address service allows about one lookup a second, from all copies together.
    const wait = limits.turn('geocoder', 1100, 5000);
    if (wait === null) throw new Error('busy'); // too many people searching at once
    if (wait) await new Promise((r) => setTimeout(r, wait));
    const o = dealerOrigin();
    const url = new URL('https://nominatim.openstreetmap.org/search');
    url.search = new URLSearchParams({
      q: text, format: 'jsonv2', limit: '5', countrycodes: 'us',
      viewbox: `${o.lng - 0.6},${o.lat + 0.4},${o.lng + 0.6},${o.lat - 0.4}`, bounded: '0',
    });
    const r = await fetch(url, { headers: { 'User-Agent': 'DealershipShuttleApp/1.0', 'Accept-Language': 'en' }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`geocoder ${r.status}`);
    const data = await r.json();
    return data.map((d) => ({ label: d.display_name, lat: Number(d.lat), lng: Number(d.lon) }));
  }
  async function geocode(req, res) {
    const text = str(req.query.q, 200);
    if (!text || text.length < 3) return res.json({ results: [] });
    const key = text.toLowerCase().replace(/\s+/g, ' ');
    if (geoCache.has(key)) return res.json({ results: geoCache.get(key) });
    try {
      let job = geoInFlight.get(key);
      if (!job) {
        job = (opts.geocoder ? Promise.resolve(opts.geocoder(text)) : lookupAddress(text)).finally(() => geoInFlight.delete(key));
        geoInFlight.set(key, job);
      }
      const results = await job;
      geoCache.set(key, results);
      if (geoCache.size > 500) geoCache.delete(geoCache.keys().next().value);
      res.json({ results });
    } catch (e) {
      const busy = e.message === 'busy';
      res.json({ results: [], error: busy ? 'Lots of people are searching right now. Keep typing, or tap the map to drop a pin.'
        : 'Address search is unavailable right now. Tap the map to drop a pin instead.' });
    }
  }

  // ---------- Settings → Map: drive times and address search with the business's own key ----------
  // The key is kept in its own setting, which is never sent to any page: the manager sees only
  // its last 4 characters.
  const lastDays = (days) => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
  function roadState() {
    const s = getSettings();
    const key = String(s.road_key || '');
    const rows = q('SELECT kind, source, SUM(n) AS n FROM map_calls WHERE day >= ? GROUP BY kind, source').all(lastDays(29));
    const today = q('SELECT kind, SUM(n) AS n FROM map_calls WHERE day = ? GROUP BY kind').all(lastDays(0));
    const sum = (kind, pick = () => true) => rows.filter((r) => r.kind === kind && pick(r.source)).reduce((t, r) => t + r.n, 0);
    const provider = roads.ROAD_SERVICES[s.road_provider] ? s.road_provider : 'free';
    return {
      provider, key_end: provider !== 'free' && key ? key.slice(-4) : '',
      using: (roads.roadService(s) || { id: 'free' }).id,
      services: Object.entries(roads.ROAD_SERVICES).map(([id, m]) => ({ id, name: m.name })),
      counts: {
        drive_30d: sum('drive'), search_30d: sum('search'),
        backup_30d: sum('drive', (x) => x === 'free' || x === 'estimate') + sum('search', (x) => x === 'free'),
        own_30d: sum('drive', (x) => !!roads.ROAD_SERVICES[x]) + sum('search', (x) => !!roads.ROAD_SERVICES[x]),
        estimate_30d: sum('drive', (x) => x === 'estimate'),
        drive_today: (today.find((r) => r.kind === 'drive') || { n: 0 }).n, search_today: (today.find((r) => r.kind === 'search') || { n: 0 }).n,
      },
    };
  }
  function checkRoadKey(body, keep) {
    const provider = str(body.provider, 20) || 'free';
    if (provider !== 'free' && !roads.ROAD_SERVICES[provider]) return { error: 'Pick one of the services.' };
    if (provider === 'free') return { provider, key: '' };
    let key = (str(body.key, 400) || '').trim();
    if (!key && keep && getSettings().road_provider === provider) key = String(getSettings().road_key || ''); // keep the saved one
    if (!key) return { error: `Paste your ${roads.ROAD_SERVICES[provider].name} key.` };
    if (!roads.ROAD_SERVICES[provider].re.test(key)) return { error: roads.ROAD_SERVICES[provider].bad };
    return { provider, key };
  }
  app.get('/api/settings/roads', requireRole('admin'), (req, res) => res.json(roadState()));
  app.put('/api/settings/roads', requireRole('admin'), (req, res) => {
    const c = checkRoadKey(req.body || {}, true);
    if (c.error) return bad(res, c.error);
    setSetting('road_provider', c.provider);
    setSetting('road_key', c.key); // choosing the free servers forgets the key
    geoCache.clear(); // searches from now on come from the new service
    res.json(roadState());
  });
  // Tries the key without saving it: one drive time and one address search near the business.
  app.post('/api/settings/roads/test', requireRole('admin'), async (req, res) => {
    const c = checkRoadKey(req.body || {}, true);
    if (c.error) return bad(res, c.error);
    if (c.provider === 'free') return bad(res, 'The free servers need no key.');
    const o = dealerOrigin(); const own = { id: c.provider, key: c.key };
    const name = roads.ROAD_SERVICES[c.provider].name;
    const out = { drive: null, search: null };
    try {
      const m = await roads.createKeyedRouter(own, { fetchImpl: opts.roadFetch || fetch }).matrix([o, { lat: o.lat + 0.01, lng: o.lng + 0.01 }]);
      if (!(m.seconds[0][1] > 0)) throw new Error('no drive time came back');
      out.drive = { ok: true, minutes: Math.max(1, Math.round(m.seconds[0][1] / 60)) };
    } catch (e) { out.drive = { ok: false, error: e.message }; }
    try {
      const r = await roads.createKeyedGeocoder(own, { fetchImpl: opts.roadFetch || fetch })(getSettings().dealer_address || 'Main St', o);
      if (!r.length) throw new Error('no addresses came back');
      out.search = { ok: true, found: r[0].label };
    } catch (e) { out.search = { ok: false, error: e.message }; }
    res.json({ ok: out.drive.ok && out.search.ok, name, ...out });
  });

  return { geoCache, geocode, lookupAddress };
}

module.exports = { mountGeocode };
