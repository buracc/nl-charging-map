// Cloudflare Worker for the public site on GitHub Pages.
//
// One Durable Object downloads NDW's file, at most once per POLL_MINUTES for the whole
// site, and turns it into small files (shared/feed.mjs). The Worker hands those
// to one website. The local version of the project does not use this.

import { DurableObject } from 'cloudflare:workers';
import { Feed, FILE_NAME } from '../shared/feed.mjs';
import { pollMinutes } from '../shared/page.mjs';

export class FeedObject extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.feed = new Feed({
      get: (key) => ctx.storage.get(key),
      put: (entries) => ctx.storage.put(entries),
      delete: (keys) => ctx.storage.delete(keys),
    }, { minutes: Number(pollMinutes(env.POLL_MINUTES ?? '')) });
  }

  async fetch(request) {
    const file = await this.feed.file(new URL(request.url).pathname.slice(1));
    if (!file) return new Response(null, { status: 404 });
    return new Response(file.body, { headers: { 'Cache-Control': `max-age=${file.maxAge}` } });
  }
}

export default {
  async fetch(request, env, ctx) {
    // Browsers set Origin themselves, so no other website can use this.
    // A script can fake it: this keeps other sites out, it is not a password.
    if (request.headers.get('Origin') !== env.ALLOWED_ORIGIN) {
      return new Response(`This endpoint only serves ${env.ALLOWED_ORIGIN}\n`, { status: 403 });
    }
    const headers = new Headers({ 'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN, 'Vary': 'Origin' });
    if (request.method !== 'GET') return new Response('GET only\n', { status: 405, headers });
    const path = new URL(request.url).pathname.slice(1);
    if (!FILE_NAME.test(path)) return new Response('Not found\n', { status: 404, headers });

    // Cloudflare keeps a copy near the visitors for as long as the file stays right.
    const key = `https://files.internal/${path}`; // a name in the cache, not a real address
    let file = await caches.default.match(key);
    if (!file) {
      const object = env.FEED.get(env.FEED.idFromName('nl'), { locationHint: 'weur' });
      file = await object.fetch(key);
      if (file.ok) ctx.waitUntil(caches.default.put(key, file.clone()));
    }
    if (!file.ok) {
      return path === 'live'
        ? new Response('NDW is not available right now\n', { status: 503, headers })
        : new Response('Not found\n', { status: 404, headers });
    }

    // Places and details have a version in their address, so browsers can keep them.
    headers.set('Cache-Control', /^(places|details)/.test(path) ? 'public, max-age=86400, immutable' : 'no-store');
    headers.set('Content-Type', 'application/gzip'); // the page unpacks it
    return new Response(file.body, { headers });
  },
};
