// Cloudflare Worker for the public site on GitHub Pages.
//
// opendata.ndw.nu does not send CORS headers, so a web page cannot read it.
// This passes on one file, unchanged, to one website. The local version of
// the project (server.mjs) does not use it.
//
// NDW writes a new file every minute and refuses bursts of requests (429), so
// visitors never cause a request to NDW directly. They get our own copy, and
// NDW is asked for a new one at most once a minute per Cloudflare location.

const FEED = 'https://opendata.ndw.nu/charging_point_locations.geojson.gz';

// Names in Cloudflare's cache, not real addresses.
const COPY = 'https://cache.internal/copy';    // the last good file, kept for an hour
const ASKED = 'https://cache.internal/asked';  // exists while NDW must not be asked again

// New files appear on the minute; allow NDW 8 seconds to finish writing.
const secondsUntilNextFile = () => 60 - ((Math.floor(Date.now() / 1000) - 8) % 60);

async function latestFile(ctx) {
  const cache = caches.default;
  const [copy, asked] = await Promise.all([cache.match(COPY), cache.match(ASKED)]);
  if (asked) return { file: copy, source: 'cache' };

  // Claim this minute before asking, so visitors arriving meanwhile get the copy.
  // It also holds when NDW refuses: no retries until the next file is due.
  await cache.put(ASKED, new Response('', { headers: { 'Cache-Control': `max-age=${secondsUntilNextFile()}` } }));
  try {
    // no-store: Cloudflare would otherwise keep .gz files for hours by itself.
    const upstream = await fetch(FEED, { cache: 'no-store' });
    if (!upstream.ok) {
      await upstream.body?.cancel();
      throw new Error(`NDW answered ${upstream.status}`);
    }
    const headers = new Headers({ 'Cache-Control': 'max-age=3600' });
    for (const name of ['ETag', 'Last-Modified', 'Content-Length']) {
      if (upstream.headers.has(name)) headers.set(name, upstream.headers.get(name));
    }
    const file = new Response(upstream.body, { headers });
    ctx.waitUntil(cache.put(COPY, file.clone()));
    return { file, source: 'NDW' };
  } catch (err) {
    console.error(err.message);
    return { file: copy, source: 'cache' };
  }
}

export default {
  async fetch(request, env, ctx) {
    // Browsers set Origin themselves, so no other website can use this.
    // A script can fake it: this keeps other sites out, it is not a password.
    if (request.headers.get('Origin') !== env.ALLOWED_ORIGIN) {
      return new Response(`This endpoint only serves ${env.ALLOWED_ORIGIN}\n`, { status: 403 });
    }

    const headers = new Headers({
      'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN,
      'Access-Control-Expose-Headers': 'Last-Modified',
      'Vary': 'Origin',
      'Cache-Control': 'no-cache', // browsers may keep the file, but must ask if it changed
    });
    if (request.method !== 'GET') return new Response('GET only\n', { status: 405, headers });

    const { file, source } = await latestFile(ctx);
    if (!file) return new Response('NDW is not available right now\n', { status: 503, headers });

    headers.set('X-Source', source);
    for (const name of ['ETag', 'Last-Modified']) {
      if (file.headers.has(name)) headers.set(name, file.headers.get(name));
    }
    const etag = file.headers.get('ETag')?.replace(/^W\//, '');
    // When the file is new it must be read to the end, or the copy is not stored.
    if (etag && source === 'cache' && request.headers.get('If-None-Match')?.includes(etag)) {
      await file.body?.cancel();
      return new Response(null, { status: 304, headers });
    }
    headers.set('Content-Type', 'application/gzip'); // the page unpacks it
    return new Response(file.body, { headers });
  },
};
