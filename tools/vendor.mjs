// Copy browser-ready ESM builds of the runtime deps into web/vendor/ (the app ships with no build step).
import { copyFileSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
const nm = new URL('../node_modules/', import.meta.url);
const out = new URL('../web/vendor/', import.meta.url);
mkdirSync(out, { recursive: true });
copyFileSync(new URL('astronomy-engine/esm/astronomy.js', nm), new URL('astronomy.js', out)); // MIT, cosinekitty/astronomy
copyFileSync(new URL('exifr/dist/lite.esm.mjs', nm), new URL('exifr.js', out));              // MIT, MikeKovarik/exifr

// satellite.js (MIT, shashwatak/satellite-js): only the pure-JS SGP4 core — its index also pulls in a
// WebAssembly bulk propagator we don't need. We ship the files that core imports plus a 3-line entry.
const SAT = ['constants.js', 'ext.js', 'io.js', 'propagation.js'];
const satSrc = new URL('satellite.js/dist/', nm), satOut = new URL('satellite/', out);
mkdirSync(new URL('propagation/', satOut), { recursive: true });
for (const f of SAT) copyFileSync(new URL(f, satSrc), new URL(f, satOut));
for (const f of readdirSync(new URL('propagation/', satSrc))) if (f.endsWith('.js')) copyFileSync(new URL(`propagation/${f}`, satSrc), new URL(`propagation/${f}`, satOut));
copyFileSync(new URL('satellite.js/LICENSE.md', nm), new URL('LICENSE.md', satOut));
writeFileSync(new URL('index.js', satOut), "// Entry for the vendored pure-JS core of satellite.js 7.x (MIT).\nexport { twoline2satrec } from './io.js';\nexport { propagate, gstime } from './propagation.js';\n");
console.log('vendored astronomy.js + exifr.js + satellite/ -> web/vendor/');
