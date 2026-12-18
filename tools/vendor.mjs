// Copy browser-ready ESM builds of the two runtime deps into web/vendor/ (the app ships with no build step).
import { copyFileSync, mkdirSync } from 'node:fs';
const nm = new URL('../node_modules/', import.meta.url);
const out = new URL('../web/vendor/', import.meta.url);
mkdirSync(out, { recursive: true });
copyFileSync(new URL('astronomy-engine/esm/astronomy.js', nm), new URL('astronomy.js', out)); // MIT, cosinekitty/astronomy
copyFileSync(new URL('exifr/dist/lite.esm.mjs', nm), new URL('exifr.js', out));              // MIT, MikeKovarik/exifr
console.log('vendored astronomy.js + exifr.js -> web/vendor/');
