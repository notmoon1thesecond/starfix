// Test helpers: the simulator lives in web/lib/sim.js (shared with the app's Demo mode).
import { readFileSync } from 'node:fs';
import { loadCatalog } from '../web/lib/astro.js';
export const catalog = loadCatalog(JSON.parse(readFileSync(new URL('../web/data/stars.json', import.meta.url))));
export * from '../web/lib/sim.js';
