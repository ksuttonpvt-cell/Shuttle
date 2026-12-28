// Drive times and address search with a business's own key (Settings → Map).
//
// Without a key the shuttle uses the free public servers (the OSRM test server for drive
// times, OpenStreetMap's Nominatim for address search). They're run by volunteers and may
// turn busy sites away, so a business can paste a key for a paid service instead. The key
// stays on the server: it's never sent to any page.
//
// If the keyed service fails, the free server is tried next, and then the straight-line
// estimate in routing.js, so planning and search keep working.

const ROAD_SERVICES = {
  stadia: { name: 'Stadia Maps', re: /^[A-Za-z0-9-]{16,64}$/, bad: 'Paste your Stadia Maps API key: letters, numbers and dashes.' },
  ors: { name: 'openrouteservice', re: /^[A-Za-z0-9=_-]{20,400}$/, bad: 'Paste your openrouteservice API key: one long line of letters and numbers.' },
};

// The business's own service, if one is picked and its key looks right; otherwise null.
function roadService(settings) {
  const id = settings.road_provider; const key = String(settings.road_key || '');
  const m = ROAD_SERVICES[id];
  return m && m.re.test(key) ? { id, key, name: m.name } : null;
}

async function ask(fetchImpl, url, init, timeoutMs, what) {
  const res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  if (res.status === 401 || res.status === 403) throw new Error(`${what} refused the key (${res.status})`);
  if (res.status === 429) throw new Error(`${what}: the key's limit is used up for now (429)`);
  if (!res.ok) throw new Error(`${what} answered ${res.status}`);
  return res.json();
}

// Drive times between every pair of points: { seconds[i][j], meters[i][j] } (null = no road).
function createKeyedRouter({ id, key }, { timeoutMs = 8000, fetchImpl = fetch } = {}) {
  if (id === 'stadia') {
    return {
      async matrix(points) {
        const locs = points.map((p) => ({ lat: p.lat, lon: p.lng }));
        const d = await ask(fetchImpl, `https://api.stadiamaps.com/matrix/v1?api_key=${encodeURIComponent(key)}`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sources: locs, targets: locs, costing: 'auto', units: 'kilometers' }),
        }, timeoutMs, 'Stadia Maps');
        const st = d.sources_to_targets;
        if (Array.isArray(st)) { // one object per pair
          return {
            seconds: st.map((row) => row.map((c) => (c && c.time != null ? c.time : null))),
            meters: st.map((row) => row.map((c) => (c && c.distance != null ? c.distance * 1000 : null))),
          };
        }
        if (st && Array.isArray(st.durations)) { // the shorter layout: one table per value
          return { seconds: st.durations, meters: st.distances.map((row) => row.map((km) => (km == null ? null : km * 1000))) };
        }
        throw new Error('Stadia Maps sent an answer the shuttle can’t read');
      },
    };
  }
  if (id === 'ors') {
    return {
      async matrix(points) {
        const d = await ask(fetchImpl, 'https://api.openrouteservice.org/v2/matrix/driving-car', {
          method: 'POST', headers: { Authorization: key, 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ locations: points.map((p) => [p.lng, p.lat]), metrics: ['duration', 'distance'], units: 'm' }),
        }, timeoutMs, 'openrouteservice');
        if (!Array.isArray(d.durations)) throw new Error('openrouteservice sent an answer the shuttle can’t read');
        return { seconds: d.durations, meters: d.distances || d.durations.map((row) => row.map(() => null)) };
      },
    };
  }
  throw new Error(`Unknown drive-time service: ${id}`);
}

// Address search near the business: [{ label, lat, lng }]. Both services answer the same way.
function createKeyedGeocoder({ id, key }, { timeoutMs = 8000, fetchImpl = fetch } = {}) {
  const base = id === 'stadia' ? 'https://api.stadiamaps.com/geocoding/v1/search'
    : id === 'ors' ? 'https://api.openrouteservice.org/geocode/search' : null;
  if (!base) throw new Error(`Unknown address search service: ${id}`);
  const name = ROAD_SERVICES[id].name;
  return async (text, near) => {
    const url = new URL(base);
    url.search = new URLSearchParams({
      text, size: '5', 'boundary.country': 'US', api_key: key,
      ...(near && Number.isFinite(near.lat) ? { 'focus.point.lat': String(near.lat), 'focus.point.lon': String(near.lng) } : {}),
    });
    const d = await ask(fetchImpl, url, { headers: { Accept: 'application/json' } }, timeoutMs, name);
    return (d.features || []).filter((f) => f.geometry && Array.isArray(f.geometry.coordinates))
      .map((f) => ({ label: (f.properties && f.properties.label) || text, lat: Number(f.geometry.coordinates[1]), lng: Number(f.geometry.coordinates[0]) }))
      .filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lng));
  };
}

// Tries each router in turn; used(name) is told which one answered ('estimate' when none did,
// and the caller then falls back to its straight-line estimate).
function routerChain(list, { used = () => {}, log = () => {} } = {}) {
  const tries = list.filter((x) => x && x.router);
  if (!tries.length) return null;
  return {
    async matrix(points) {
      let last;
      for (const { name, router } of tries) {
        try {
          const m = await router.matrix(points);
          if (!m.seconds || m.seconds.some((row) => row.some((v) => v == null))) throw new Error('a stop could not be reached by road');
          used(name); return m;
        } catch (e) { last = e; log(`Drive times from ${name} failed: ${e.message}`); }
      }
      used('estimate');
      throw last;
    },
  };
}

module.exports = { ROAD_SERVICES, roadService, createKeyedRouter, createKeyedGeocoder, routerChain };
