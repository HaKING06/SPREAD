import { writeFile } from 'node:fs/promises';
import { readSkinport, historyUrl } from '../src/volume.js';

const response = await fetch(historyUrl, {
  headers: { 'Accept-Encoding': 'br', 'User-Agent': 'SPREAD/12 (+https://spread.haking.tr)' },
  signal: AbortSignal.timeout(45000)
});
if (!response.ok) throw new Error('History HTTP ' + response.status);
const observed = Math.min(Date.now() - Number(response.headers.get('age') || 0) * 1000,
  Date.parse(response.headers.get('last-modified')) || Date.now());
const rows = await readSkinport(response);
if (rows.size < 5000 || !Number.isFinite(observed) || Date.now() - observed > 6 * 3600000)
  throw new Error('Incomplete or stale history');
await writeFile('volume.json', JSON.stringify({ observed, rows: Object.fromEntries(rows) }));
console.log(new Date(observed).toISOString(), rows.size);
