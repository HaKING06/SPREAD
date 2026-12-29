import { readFileSync, writeFileSync } from 'node:fs';
const { items } = JSON.parse(readFileSync('public/data/catalog.json'));
const names = items.filter(x => !x.ph && (!x.mhn || x.mhn === x.n)).map(x => x.n);
if (!names.length) throw Error('Empty collector catalog');
writeFileSync('public/data/collector-names.json', JSON.stringify(names));
