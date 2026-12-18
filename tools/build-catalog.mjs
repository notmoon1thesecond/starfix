// Build web/data/stars.json from the HYG database (CC BY-SA 4.0, github.com/astronexus/HYG-Database).
// HYG positions are epoch+equinox J2000 (ICRS-aligned, from Hipparcos); pmra is mu_alpha*cos(dec), mas/yr.
//   node tools/build-catalog.mjs [maxMag=6.0]
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const MAX_MAG = Number(process.argv[2] ?? 6.0);
const src = new URL('../data/raw/hygdata_v41.csv', import.meta.url);
const out = new URL('../web/data/stars.json', import.meta.url);

function parseCsvLine(line) {
  const cells = []; let cur = ''; let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) { if (ch === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { cells.push(cur); cur = ''; }
    else cur += ch;
  }
  cells.push(cur);
  return cells;
}

const lines = readFileSync(src, 'utf8').split(/\r?\n/);
const head = parseCsvLine(lines[0]);
const col = Object.fromEntries(head.map((h, i) => [h, i]));
const rows = []; const names = {};
for (const line of lines.slice(1)) {
  if (!line) continue;
  const c = parseCsvLine(line);
  const hip = Number(c[col.hip]); const mag = Number(c[col.mag]);
  if (!hip || !(mag <= MAX_MAG)) continue;          // skips the Sun (hip empty) and faint stars
  const ra = Number(c[col.ra]) * 15, dec = Number(c[col.dec]);
  rows.push([hip, +ra.toFixed(6), +dec.toFixed(6), +Number(c[col.pmra]).toFixed(2), +Number(c[col.pmdec]).toFixed(2), +mag.toFixed(2)]);
  if (c[col.proper]) names[hip] = c[col.proper];
}
rows.sort((a, b) => a[5] - b[5]);
mkdirSync(new URL('../web/data/', import.meta.url), { recursive: true });
writeFileSync(out, JSON.stringify({
  source: 'HYG Database v4.1 (Hipparcos-derived), github.com/astronexus/HYG-Database',
  license: 'CC BY-SA 4.0 — https://creativecommons.org/licenses/by-sa/4.0/',
  epoch: 'J2000.0', fields: ['hip', 'raDeg', 'decDeg', 'pmraMasYr(cosdec)', 'pmdecMasYr', 'vmag'],
  names, rows,
}));
console.log(`wrote ${rows.length} stars (mag <= ${MAX_MAG}), ${Object.keys(names).length} named`);
