// Local version of the charging point map. No dependencies: `node server.mjs`.
//
// A web page cannot read NDW's file directly, because NDW sends no CORS headers.
// This server does it for the page, and only while the page is asking.

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { Feed, FILE_NAME } from './shared/feed.mjs';
import { fillIn, pollMinutes } from './shared/page.mjs';

const PORT = Number(process.env.PORT) || 4780;
const HOST = process.env.HOST || '127.0.0.1';
let minutes;
try { minutes = pollMinutes(); } catch (err) { console.error(err.message); process.exit(1); }

const files = new Map();
const feed = new Feed({
  get: async (key) => files.get(key),
  put: async (entries) => { for (const [key, value] of Object.entries(entries)) files.set(key, value); },
  delete: async (keys) => { for (const key of keys) files.delete(key); },
}, { minutes: Number(minutes), local: true });

http.createServer(async (req, res) => {
  const reply = (status, type, body) => {
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(body);
  };
  try {
    const { pathname } = new URL(req.url, 'http://localhost');
    if (req.method !== 'GET') return reply(405, 'text/plain', 'GET only\n');
    if (pathname === '/') {
      const html = await readFile(new URL('./index.html', import.meta.url), 'utf8');
      return reply(200, 'text/html; charset=utf-8', fillIn(html, { 'poll-minutes': minutes }));
    }
    const name = pathname.replace(/^\/data\//, '');
    const file = pathname.startsWith('/data/') && FILE_NAME.test(name) ? await feed.file(name) : null;
    if (file) return reply(200, 'application/gzip', file.body);
    if (name === 'live') return reply(503, 'text/plain', 'NDW is not available right now\n');
    reply(404, 'text/plain', 'Not found\n');
  } catch (err) {
    console.error(err);
    if (!res.headersSent) reply(500, 'text/plain', 'Server error\n');
  }
}).listen(PORT, HOST, () => {
  console.log(`Charging point map: http://${HOST === '127.0.0.1' ? 'localhost' : HOST}:${PORT}`);
});
