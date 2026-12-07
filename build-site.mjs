// Makes the public site in ./site: the same page, pointed at the Cloudflare Worker.
// The GitHub Pages workflow runs this with the repository's own variables.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fillIn, pollMinutes } from './shared/page.mjs';

const DATA_URL = (process.env.DATA_URL || '').replace(/\/$/, '');
if (!/^https?:\/\/[\w.:/-]+$/.test(DATA_URL)) throw new Error('DATA_URL must be the address of the Cloudflare Worker');

const html = fillIn(await readFile('index.html', 'utf8'), { 'data-url': DATA_URL, 'poll-minutes': pollMinutes() });
await mkdir('site', { recursive: true });
await writeFile('site/index.html', html);
console.log(`site/index.html: data from ${DATA_URL}, every ${pollMinutes()} min`);
