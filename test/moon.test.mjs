// The Moon in the frame: a saturated disc with glare, seen up to ~1° away from its geocentric
// position (parallax). It must not stop the photo solving, and must be reported.
import test from 'node:test';
import assert from 'node:assert/strict';
import { solvePlate, focalFromFovDiag, makeCamera } from '../web/lib/plate.js';
import { detectStars } from '../web/lib/detect.js';
import { normalize, cross, transpose, axisAngle, mulMV, mulMM, R2D, D2R } from '../web/lib/linalg.js';
import { catalog, renderSky, Sky, skyEntries } from './sim.mjs';

const W = 1600, H = 1200, F = focalFromFovDiag(W, H, 78);
const rotErr = (A, B) => { const M = mulMM(transpose(A), B); return Math.acos(Math.min(1, (M[0][0] + M[1][1] + M[2][2] - 1) / 2)) * R2D * 3600; };

for (const [label, t, offAxisDeg, parallaxDeg] of [
  ['bright Moon 20° from centre', Date.UTC(2026, 11, 24, 3, 0), 20, 0.9],
  ['Moon near the centre of the frame', Date.UTC(2026, 11, 24, 3, 0), 6, 0.6],
]) {
  test(`plate solve with the ${label}`, (tt) => {
    const sky = new Sky(t); const moon = sky.moon();
    // point the camera so the Moon sits offAxisDeg from the image centre
    const m = moon.v; const perp = normalize(cross(m, [0, 0, 1]));
    const boresight = mulMV(axisAngle(perp, offAxisDeg * D2R), m);
    const x = normalize(cross([0, 0, 1], boresight)), y = cross(boresight, x);
    const R = transpose([x, y, boresight]);
    const cam = makeCamera({ width: W, height: H, f: F, R });
    // apparent (topocentric) Moon: shifted from the geocentric direction by parallax
    const seen = mulMV(axisAngle(normalize(cross(m, [0.3, 0.5, 0.8])), parallaxDeg * D2R), m);
    const { img } = renderSky(cam, skyEntries(sky, catalog, 5.5), { seed: 7, moon: { v: seen } });
    const sol = solvePlate(detectStars(img), { width: W, height: H, sky, catalog, fGuess: F });
    tt.diagnostic(`${sol.ok ? 'solved' : sol.reason}; ${sol.nMatch} stars; moonInFrame=${sol.moon?.inFrame}; attitude err ${sol.cam ? rotErr(sol.cam.R, R).toFixed(1) : '-'}″`);
    assert.ok(sol.ok, sol.reason);
    assert.ok(rotErr(sol.cam.R, R) < 30);
    assert.equal(sol.moon?.inFrame, true);
  });
}

test('Sky.moon(): illumination, size, and topocentric parallax of up to ~1°', () => {
  const sky = new Sky(Date.UTC(2026, 11, 24, 3, 0)); const moon = sky.moon();
  assert.ok(moon.illum >= 0 && moon.illum <= 1);
  assert.ok(moon.radiusDeg > 0.24 && moon.radiusDeg < 0.29, `${moon.radiusDeg}`);
  const topo = moon.at(40, -75);
  const shift = Math.acos(Math.min(1, topo.v.reduce((s, v, i) => s + v * moon.v[i], 0))) * R2D;
  assert.ok(shift > 0.05 && shift < 1.05, `parallax shift ${shift.toFixed(3)}°`);
  assert.ok(topo.altDeg > -90 && topo.altDeg < 90);
});

test('a session fix reports Moon conditions at the solved position', async () => {
  const { solveSession } = await import('../web/lib/pipeline.js');
  const { phonePose, FRONT_PORTRAIT, accelUp } = await import('./sim.mjs');
  const lat = 41.31, lon = -72.92, t0 = Date.UTC(2026, 11, 24, 3, 0); // Moon ~ first quarter+, check it's computed
  const shots = [0, 90, 180, 270].map((yaw, i) => {
    const sky = new Sky(t0 + i * 45000); const z = sky.zenith(lat, lon); const D = phonePose(z, yaw);
    return { plate: { ok: true, cam: { R: mulMM(D, FRONT_PORTRAIT) }, matches: [] }, sky, up: accelUp(D, z, [0.004, -0.003]), upStdRad: 1e-4 };
  });
  const fix = solveSession(shots, { refraction: false });
  const ref = new Sky(t0 + 90000).moon().at(lat, lon);
  assert.ok(Math.abs(fix.moon.altDeg - ref.altDeg) < 0.5, `${fix.moon.altDeg} vs ${ref.altDeg}`);
  assert.ok(fix.moon.illum >= 0 && fix.moon.illum <= 1);
});
