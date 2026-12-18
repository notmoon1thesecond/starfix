// Regression test on a REAL phone photo (Nokia Lumia 1020, 4 s handheld — stars are short shake trails).
// Photo: "Night sky, Esino Lario, Wikimania 2016" by Kenrick95, CC BY-SA 4.0 (Wikimedia Commons).
// Its EXIF has the time and GPS, so the solution can be checked independently: the camera was aimed
// almost straight up, so the solved image centre must sit near the zenith of the EXIF location.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { solvePlate } from '../web/lib/plate.js';
import { dot, R2D } from '../web/lib/linalg.js';
import { catalog, Sky } from './sim.mjs';

const fx = JSON.parse(readFileSync(new URL('./fixtures/esino-lario-lumia1020.json', import.meta.url)));

test('real phone photo: plate solves with high confidence and the right stars', (t) => {
  const [W, H] = fx.resizedTo; const sky = new Sky(Date.parse(fx.utc) + 2000); // mid-exposure
  const sol = solvePlate(fx.dets, { width: W, height: H, sky, catalog });
  assert.ok(sol.ok, sol.reason);
  const names = sol.matches.map((m) => m.name).filter(Boolean);
  for (const n of ['Vega', 'Mizar', 'Alkaid', 'Eltanin']) assert.ok(names.includes(n), `${n} identified`);
  assert.ok(sol.nMatch >= 40 && sol.falseAlarmLog10 < -20, `${sol.nMatch} matches, FA 1e${sol.falseAlarmLog10.toFixed(0)}`);
  const boresight = sol.cam.R.map((r) => r[2]);
  const alt = Math.asin(dot(boresight, sky.zenith(...fx.exifGps))) * R2D;
  t.diagnostic(`${sol.nMatch} stars, fit ${sol.rmsPx.toFixed(2)} px, FOV ${sol.fovDeg.toFixed(1)}°, image centre at altitude ${alt.toFixed(1)}° for the EXIF location`);
  assert.ok(alt > 80, `image centre altitude ${alt.toFixed(1)}°`);
});
