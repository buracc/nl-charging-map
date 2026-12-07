// Local server for the charging point map. No dependencies: `node server.mjs`.
//
// NDW rewrites the national charging point file every minute, but without CORS
// headers, so a web page cannot read it directly. This server downloads it,
// boils ~190 MB of OCPI JSON down to what the map needs, and tells open pages
// when there is something new. It only downloads while a page is open.

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { gunzip, gzip } from 'node:zlib';
import { promisify } from 'node:util';

const gunzipAsync = promisify(gunzip);
const gzipAsync = promisify(gzip);

const FEED = 'https://opendata.ndw.nu/charging_point_locations_ocpi.json.gz';
const PORT = Number(process.env.PORT) || 4780;
const HOST = process.env.HOST || '127.0.0.1';
const POLL_MINUTES = Number(process.env.POLL_MINUTES || 1);
if (!Number.isInteger(POLL_MINUTES) || POLL_MINUTES < 1) {
  console.error('POLL_MINUTES must be a whole number of minutes, 1 or more. NDW has nothing new more often than that.');
  process.exit(1);
}
const MINUTE = 60_000;
const WRITE_MARGIN = 8_000; // NDW writes on the minute; ask shortly after
const NL = { south: 50.7, north: 53.7, west: 3.2, east: 7.3 };

// OCPI status -> position in the [free, busy, out, unknown] counts.
// REMOVED and PLANNED chargers do not physically exist, so they are left out.
const STATUS_SLOT = {
  AVAILABLE: 0,
  CHARGING: 1, BLOCKED: 1, RESERVED: 1,
  OUTOFORDER: 2, INOPERATIVE: 2,
  UNKNOWN: 3,
};
const NOT_THERE = new Set(['REMOVED', 'PLANNED']);

function plugOf(standard = '') {
  if (standard.startsWith('IEC_62196_T2_COMBO')) return 'CCS';
  if (standard === 'IEC_62196_T2') return 'Type 2';
  if (standard === 'CHADEMO') return 'CHAdeMO';
  return 'Other';
}

function kilowatts(c) {
  const phases = c.power_type === 'AC_3_PHASE' ? 3 : c.power_type === 'AC_2_PHASE' ? 2 : 1;
  const watts = c.max_electric_power || (c.max_voltage || 0) * (c.max_amperage || 0) * phases;
  return Math.round(watts / 100) / 10;
}

// ---------------------------------------------------------------- feed state

const state = {
  dataTime: null,   // when NDW wrote the file we are showing
  error: null,      // why the last refresh failed, if it did
  body: null,       // gzipped JSON for /api/points
  details: new Map(),
};
let lastModified = null;
let lastCheck = 0;  // when we last asked NDW
let waitUntil = 0;  // set when NDW answers 429: too many requests

const due = (minutes) => Date.now() >= waitUntil
  && Date.now() >= (Math.floor(lastCheck / MINUTE) + minutes) * MINUTE + WRITE_MARGIN;
let refreshing = null;

function digest(locations) {
  const points = [];
  const details = new Map();
  let misplaced = 0;

  for (const l of locations) {
    const lat = Number(l.coordinates?.latitude);
    const lon = Number(l.coordinates?.longitude);
    if (!(lat > NL.south && lat < NL.north && lon > NL.west && lon < NL.east)) { misplaced++; continue; }

    const evses = (l.evses || []).filter((e) => !NOT_THERE.has(e.status));
    if (!evses.length) continue;

    // Chargers with identical plugs are counted together, so the page can
    // filter on plug and power and still get correct free/busy numbers.
    const groups = new Map();
    const rows = [];
    for (const e of evses) {
      const plugs = (e.connectors || []).map((c) => [plugOf(c.standard), kilowatts(c)]);
      const key = JSON.stringify(plugs);
      if (!groups.has(key)) groups.set(key, [plugs, [0, 0, 0, 0]]);
      groups.get(key)[1][STATUS_SLOT[e.status] ?? 3]++;
      rows.push({
        id: e.evse_id || e.uid,
        ref: e.physical_reference || null,
        status: e.status,
        updated: e.last_updated,
        plugs,
        cable: (e.connectors || []).some((c) => c.format === 'CABLE'),
      });
    }

    const id = `${l.country_code}-${l.party_id}-${l.id}`;
    const operator = l.operator?.name || l.suboperator?.name || l.owner?.name || l.party_id;
    points.push([id, lon, lat, l.address, l.city, operator, [...groups.values()]]);
    details.set(id, {
      postalCode: l.postal_code || null,
      parkingType: l.parking_type || null,
      hours: l.opening_times?.twentyfourseven ? '24/7' : l.opening_times?.regular_hours || null,
      customersOnly: evses.some((e) => e.parking_restrictions?.includes('CUSTOMERS')),
      cardPayment: evses.some((e) => e.capabilities?.some((c) => /^(CREDIT|DEBIT|CONTACTLESS)_CARD/.test(c))),
      unpublished: l.publish === false,
      evses: rows,
    });
  }
  return { points, details, misplaced };
}

async function download() {
  const res = await fetch(FEED, {
    headers: lastModified ? { 'If-Modified-Since': lastModified } : {},
    signal: AbortSignal.timeout(50_000),
  });
  if (res.status === 304) { state.error = null; return false; }
  if (res.status === 429) {
    waitUntil = Date.now() + Math.max(2 * MINUTE, (Number(res.headers.get('retry-after')) || 0) * 1000);
    throw new Error('NDW asked to slow down, trying again in a few minutes');
  }
  if (!res.ok) throw new Error(`NDW answered ${res.status}`);

  const raw = await gunzipAsync(Buffer.from(await res.arrayBuffer()));
  const locations = JSON.parse(raw);
  if (!Array.isArray(locations) || !locations.length) throw new Error('NDW sent an empty file');

  const { points, details, misplaced } = digest(locations);
  const modified = res.headers.get('last-modified');
  const dataTime = new Date(modified || Date.now()).toISOString();
  state.body = await gzipAsync(JSON.stringify({ dataTime, points }), { level: 1 });
  state.details = details;
  state.dataTime = dataTime;
  state.error = null;
  lastModified = modified;
  console.log(`${new Date().toLocaleTimeString()}  ${points.length} locations, data from ${dataTime} (${misplaced} skipped: coordinates outside NL)`);
  return true;
}

function refresh() {
  refreshing ??= (async () => {
    lastCheck = Date.now();
    try {
      await download();
    } catch (err) {
      state.error = err.name === 'TimeoutError' ? 'NDW did not answer in time' : err.message;
      console.error(`${new Date().toLocaleTimeString()}  refresh failed: ${state.error}`);
    } finally {
      refreshing = null;
      broadcast();
    }
  })();
  return refreshing;
}

// --------------------------------------------------------------- open pages

const pages = new Set();
const statusEvent = () => `data: ${JSON.stringify({ dataTime: state.dataTime, error: state.error, every: POLL_MINUTES })}\n\n`;
function broadcast() { for (const res of pages) res.write(statusEvent()); }

setInterval(() => {
  // After a failure, try again in a minute whatever the interval is.
  if (pages.size && due(state.error ? 1 : POLL_MINUTES)) refresh();
}, 2_000);

// --------------------------------------------------------------------- http

const json = (res, code, value) => {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
};

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed' });

    if (url.pathname === '/') {
      const html = await readFile(new URL('./index.html', import.meta.url));
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(html);
    }

    if (url.pathname === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      pages.add(res);
      req.on('close', () => pages.delete(res));
      if (due(1)) refresh(); // opening the page always gets the latest
      return res.write(statusEvent());
    }

    if (url.pathname === '/api/points') {
      if (refreshing || (!state.body && due(1))) await refresh();
      if (!state.body) return json(res, 503, { error: state.error });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip', 'Cache-Control': 'no-store' });
      return res.end(state.body);
    }

    if (url.pathname === '/api/location') {
      const detail = state.details.get(url.searchParams.get('id'));
      return detail ? json(res, 200, detail) : json(res, 404, { error: 'Not in the current data' });
    }

    json(res, 404, { error: 'Not found' });
  } catch (err) {
    console.error(err);
    if (!res.headersSent) json(res, 500, { error: 'Server error' });
  }
}).listen(PORT, HOST, () => {
  console.log(`Charging point map: http://${HOST === '127.0.0.1' ? 'localhost' : HOST}:${PORT}`);
});
