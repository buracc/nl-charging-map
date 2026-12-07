// Reads NDW's charging point file (OCPI 2.2.1 JSON, ~190 MB unpacked) as a
// stream and keeps the parts the map needs.

const NL = { south: 50.7, north: 53.7, west: 3.2, east: 7.3 };

// One letter per charger. REMOVED and PLANNED chargers are not physically
// there, so they are left out.
const LETTER = { AVAILABLE: 'A', CHARGING: 'C', BLOCKED: 'B', RESERVED: 'R', OUTOFORDER: 'O', INOPERATIVE: 'I', UNKNOWN: 'U' };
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

// Splits one location into what rarely changes (place, details) and what is
// live (status, updated). Returns null for locations the map cannot show.
export function describe(l) {
  const lat = Number(l.coordinates?.latitude);
  const lon = Number(l.coordinates?.longitude);
  if (!(lat > NL.south && lat < NL.north && lon > NL.west && lon < NL.east)) return null;

  // Sorted, so that a charger keeps its position when the file lists them differently.
  const evses = (l.evses || []).filter((e) => !NOT_THERE.has(e.status)).sort((a, b) => (a.uid < b.uid ? -1 : 1));
  if (!evses.length) return null;

  return {
    place: [
      `${l.country_code}-${l.party_id}-${l.id}`, lon, lat, l.address, l.city,
      l.operator?.name || l.suboperator?.name || l.owner?.name || l.party_id,
      evses.map((e) => (e.connectors || []).map((c) => [plugOf(c.standard), kilowatts(c)])),
    ],
    details: {
      postalCode: l.postal_code || null,
      parkingType: l.parking_type || null,
      hours: l.opening_times?.twentyfourseven ? '24/7' : l.opening_times?.regular_hours || null,
      customersOnly: evses.some((e) => e.parking_restrictions?.includes('CUSTOMERS')),
      cardPayment: evses.some((e) => e.capabilities?.some((c) => /^(CREDIT|DEBIT|CONTACTLESS)_CARD/.test(c))),
      unpublished: l.publish === false,
      chargers: evses.map((e) => [e.physical_reference || e.evse_id || e.uid, (e.connectors || []).some((c) => c.format === 'CABLE')]),
    },
    status: evses.map((e) => LETTER[e.status] || 'U').join(''),
    updated: evses.map((e) => Math.floor(Date.parse(e.last_updated) / 1000) || 0),
  };
}

// Calls `visit` for each location in a stream of unpacked bytes. The file is one
// big JSON array; only one location at a time is in memory.
export async function eachLocation(stream, visit) {
  const decoder = new TextDecoder();
  const reader = stream.getReader();
  let depth = 0, inString = false, escaped = false, ended = false;
  let parts = []; // pieces of a location that started in an earlier chunk

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    let start = 0;
    for (let i = 0; i < value.length; i++) {
      const c = value[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (c === 92) escaped = true;       // backslash
        else if (c === 34) inString = false;     // quote
      } else if (c === 34) inString = true;
      else if (c === 123 || c === 91) {          // { or [
        if (++depth === 2) start = i;
      } else if (c === 125 || c === 93) {        // } or ]
        if (--depth === 1) {
          let text = '';
          for (const part of parts) text += decoder.decode(part, { stream: true });
          text += decoder.decode(value.subarray(start, i + 1));
          parts = [];
          visit(JSON.parse(text));
        } else if (depth === 0) ended = true;
      }
    }
    if (depth >= 2) parts.push(value.slice(start));
  }
  if (!ended) throw new Error('NDW sent an incomplete file');
}
