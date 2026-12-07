// Makes the public site in ./site: the same page, pointed at the Cloudflare Worker.
// The GitHub Pages workflow runs this with the repository's own variables.

import { mkdir, readFile, writeFile } from 'node:fs/promises';

const { DATA_URL = '', POLL_MINUTES } = process.env;
const minutes = POLL_MINUTES || '1';
if (!/^https?:\/\/[\w.:/-]+$/.test(DATA_URL)) throw new Error('DATA_URL must be the address of the Cloudflare Worker');
if (!/^[1-9]\d*$/.test(minutes)) throw new Error('POLL_MINUTES must be a whole number of minutes, 1 or more');

let html = await readFile('index.html', 'utf8');
for (const [name, value] of [['data-url', DATA_URL], ['poll-minutes', minutes]]) {
  const empty = `<meta name="${name}" content="">`;
  if (!html.includes(empty)) throw new Error(`index.html has no empty ${name} setting`);
  html = html.replace(empty, `<meta name="${name}" content="${value}">`);
}
await mkdir('site', { recursive: true });
await writeFile('site/index.html', html);
console.log(`site/index.html: data from ${DATA_URL}, every ${minutes} min`);
