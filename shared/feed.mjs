// Turns NDW's file into small files for the page. Used by the local server
// (server.mjs) and by the Cloudflare Worker (worker/worker.js).
//
//   live               status of every charger, one letter each, plus the few
//                      places that are new or changed since `places` was made
//   places/<version>   addresses, coordinates and plugs. Made about once a day
//   details/<version>/<n>   opening hours and so on, for 600 places at a time
//   times/<version>/<n>     when each of those chargers was last updated
//
// All files are gzipped JSON. NDW is asked at most once per interval (POLL_MINUTES),
// counted on the clock, and only when someone asks for `live`. Opening or reloading
// the page more often than that never leads to another request.

import { describe, eachLocation } from './ocpi.mjs';

const SOURCE = 'https://opendata.ndw.nu/charging_point_locations_ocpi.json.gz';
const PROJECT = 'https://github.com/buracc/nl-charging-map'; // tells NDW who is asking. Change it if you fork the project
const MINUTE = 60_000;
const WRITE_MARGIN = 8_000;        // NDW writes on the minute; ask shortly after
const DAY = 24 * 60 * MINUTE;
const SHARD = 600;                 // the page uses the same number
const MAX_EXTRA = 500;             // more new or changed places than this: make a new `places`

// The names of all files, for the servers to check requests against.
export const FILE_NAME = /^(live|places\/[a-z0-9]+|(details|times)\/[a-z0-9]+\/\d{1,4})$/;

const gzip = async (data) => new Uint8Array(await new Response(
  new Blob([typeof data === 'string' ? data : JSON.stringify(data)]).stream().pipeThrough(new CompressionStream('gzip')),
).arrayBuffer());
const gunzip = (data) => new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'))).json();

function hash(text) { // FNV-1a
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h | 0;
}

export class Feed {
  #store;       // { get(key), put({ key: value }), delete([key]) }, all async
  #interval;    // in milliseconds
  #userAgent;
  #meta = null; // what we know about the files in the store
  #index = null; // { version, position: Map(id -> n), hashes, starts }
  #refreshing = null;

  constructor(store, { minutes, local = false }) {
    this.#store = store;
    this.#interval = minutes * MINUTE;
    this.#userAgent = `nl-charging-map (${local ? 'local; ' : ''}+${PROJECT})`;
  }

  // Returns { body, maxAge } or null. maxAge is how many seconds the file stays right.
  async file(path) {
    if (!this.#meta) {
      const saved = await this.#store.get('meta');
      this.#meta ??= saved || { lastCheck: 0, waitUntil: 0 }; // another request may have been first, and changed it since
    }
    if (path === 'live') {
      if (Date.now() >= this.#nextCheck()) this.#refreshing ??= this.#refresh().finally(() => { this.#refreshing = null; });
      await this.#refreshing;
      const body = await this.#store.get('live');
      return body ? { body, maxAge: this.#untilNextCheck() } : null;
    }
    const [kind, version, n] = path.split('/');
    if (kind === 'times') return this.#times(version, Number(n));
    const body = await this.#store.get(path);
    return body ? { body, maxAge: DAY / 1000 } : null;
  }

  #nextCheck() {
    return Math.max(this.#meta.waitUntil, (Math.floor(this.#meta.lastCheck / this.#interval) + 1) * this.#interval + WRITE_MARGIN);
  }
  #untilNextCheck() { return Math.max(1, Math.ceil((this.#nextCheck() - Date.now()) / 1000)); }

  async #times(version, n) {
    if (version !== this.#meta.version) return null;
    const [{ starts }, buffer] = await Promise.all([this.#loadIndex(), this.#store.get('times')]);
    const first = n * SHARD, last = Math.min(first + SHARD, starts.length - 1);
    if (!(first < last)) return null;
    return { body: await gzip(Array.from(new Int32Array(buffer).subarray(starts[first], starts[last]))), maxAge: this.#untilNextCheck() };
  }

  async #loadIndex() {
    const { version } = this.#meta;
    if (this.#index?.version !== version) {
      const { ids, hashes, starts } = await gunzip(await this.#store.get(`index/${version}`));
      this.#index = { version, position: new Map(ids.map((id, i) => [id, i])), hashes, starts };
    }
    return this.#index;
  }

  async #refresh() {
    // Saved before asking, so a restart cannot lead to a second request in this interval.
    this.#meta = { ...this.#meta, lastCheck: Date.now() };
    await this.#store.put({ meta: this.#meta });
    try {
      const res = await fetch(SOURCE, {
        cache: 'no-store', // Cloudflare would otherwise keep .gz files for hours by itself
        headers: { 'User-Agent': this.#userAgent, ...(this.#meta.etag && { 'If-None-Match': this.#meta.etag }) },
        signal: AbortSignal.timeout(50_000),
      });
      if (res.status === 304) return;
      if (!res.ok) {
        await res.body?.cancel();
        if (res.status === 429) {
          const seconds = Number(res.headers.get('retry-after')) || 0;
          this.#meta = { ...this.#meta, waitUntil: Date.now() + Math.max(2 * MINUTE, seconds * 1000) };
          await this.#store.put({ meta: this.#meta });
        }
        throw new Error(`NDW answered ${res.status}`);
      }
      await this.#process(res);
    } catch (err) {
      console.error(`refresh failed, keeping the previous data: ${err.message || err.name}`);
    }
  }

  async #process(res) {
    const unpacked = res.body.pipeThrough(new DecompressionStream('gzip'));
    const old = this.#meta;
    const fresh = !old.version || Date.now() - old.madeAt > DAY || old.extra > MAX_EXTRA;
    const result = fresh ? await this.#makePlaces(unpacked) : await this.#compare(unpacked);

    const dataTime = new Date(res.headers.get('last-modified') || Date.now()).toISOString();
    const live = await gzip({ dataTime, version: result.version, status: result.status, extra: result.extra });
    this.#meta = {
      ...old, dataTime, etag: res.headers.get('etag'), version: result.version, extra: result.extra.length,
      ...(fresh && { madeAt: Date.now(), shards: result.shards, previous: old.version && { version: old.version, shards: old.shards } }),
    };
    await this.#store.put({ live, times: result.times.buffer, meta: this.#meta });
    // Pages that just loaded the previous version may still need it, the one before that not.
    if (fresh && old.previous) {
      const { version, shards } = old.previous;
      const keys = [`places/${version}`, `index/${version}`, ...Array.from({ length: shards }, (_, n) => `details/${version}/${n}`)];
      for (let i = 0; i < keys.length; i += 100) await this.#store.delete(keys.slice(i, i + 100));
    }
    console.log(`${new Date().toISOString()}  ${result.count} locations, data from ${dataTime}, ${fresh ? 'new list of places' : `${result.extra.length} new or changed`}, live file ${Math.round(live.length / 1000)} kB`);
  }

  // Everything from scratch: the list of places, the details and the index.
  async #makePlaces(stream) {
    const version = Date.now().toString(36);
    const ids = [], hashes = [], starts = [0], status = [], times = [], writes = [];
    const encoder = new TextEncoder();
    const zip = new CompressionStream('gzip');
    const places = new Response(zip.readable).arrayBuffer();
    const writer = zip.writable.getWriter();
    let text = '[', shard = [];
    const saveShard = () => {
      const key = `details/${version}/${writes.length}`;
      writes.push(gzip(`[${shard.join(',')}]`).then((body) => this.#store.put({ [key]: body })));
      shard = [];
    };

    await eachLocation(stream, (location) => {
      const d = describe(location);
      if (!d) return;
      const place = JSON.stringify(d.place), details = JSON.stringify(d.details);
      text += (ids.length ? ',' : '') + place;
      if (text.length > 100_000) { writer.write(encoder.encode(text)); text = ''; }
      shard.push(details);
      if (shard.length === SHARD) saveShard();
      ids.push(d.place[0]);
      hashes.push(hash(place + details));
      starts.push(starts.at(-1) + d.status.length);
      status.push(d.status);
      for (const t of d.updated) times.push(t);
    });
    if (!ids.length) throw new Error('NDW sent an empty file');
    if (shard.length) saveShard();
    writer.write(encoder.encode(`${text}]`));
    await writer.close();
    await Promise.all(writes);
    await this.#store.put({ [`places/${version}`]: new Uint8Array(await places) });
    await this.#store.put({ [`index/${version}`]: await gzip({ ids, hashes, starts }) });
    this.#index = { version, position: new Map(ids.map((id, i) => [id, i])), hashes, starts };
    return { version, count: ids.length, shards: writes.length, status: status.join(''), times: Int32Array.from(times), extra: [] };
  }

  // Only statuses, in the order of the list of places the visitors already have.
  async #compare(stream) {
    const { version, position, hashes, starts } = await this.#loadIndex();
    // X: no longer there, or changed and therefore in `extra`.
    const status = hashes.map((_, i) => 'X'.repeat(starts[i + 1] - starts[i]));
    const times = new Int32Array(starts.at(-1));
    const extra = [];
    let count = 0;
    await eachLocation(stream, (location) => {
      const d = describe(location);
      if (!d) return;
      count++;
      const i = position.get(d.place[0]);
      if (i === undefined || hashes[i] !== hash(JSON.stringify(d.place) + JSON.stringify(d.details))) { extra.push(d); return; }
      status[i] = d.status;
      times.set(d.updated, starts[i]);
    });
    if (!count) throw new Error('NDW sent an empty file');
    return { version, count, status: status.join(''), times, extra };
  }
}
