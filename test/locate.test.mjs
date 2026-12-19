// End-to-end: simulated phone lying on the ground, rotated between shots, biased accelerometer,
// rendered star photos (with refraction) -> detect -> plate solve -> self-calibrating position fix.
import test from 'node:test';
import assert from 'node:assert/strict';
import { solveImage, solveSession } from '../web/lib/pipeline.js';
import { locate, kmBetween, rollRange } from '../web/lib/locate.js';
import { focalFromFovDiag, makeCamera } from '../web/lib/plate.js';
import { mulMM, rng, D2R } from '../web/lib/linalg.js';
import { catalog, renderSky, Sky, skyEntries, phonePose, FRONT_PORTRAIT, accelUp } from './sim.mjs';

const W = 1600, H = 1200, F = focalFromFovDiag(W, H, 78);

/** Simulate a session; returns shots ready for solveSession + the truth. */
function simulate({ lat, lon, t0, yaws, offsetDeg = [0.3, -0.2], noiseDeg = 0.003, seed = 1, mirrored = false, tiltDeg = 2, render = true }) {
  const r = rng(seed); const shots = [];
  yaws.forEach((yaw, i) => {
    const timeMs = t0 + i * 45000;                            // a shot every 45 s
    const sky = new Sky(timeMs); const z = sky.zenith(lat, lon);
    const D = phonePose(z, yaw, [tiltDeg * D2R * r.normal(), tiltDeg * D2R * r.normal()]);
    const Rtrue = mulMM(D, FRONT_PORTRAIT);                   // camera -> device -> sky
    const up = accelUp(D, z, offsetDeg.map((d) => d * D2R), noiseDeg * D2R, r);
    if (!render) { shots.push({ plate: { ok: true, cam: { R: Rtrue }, matches: [] }, sky, up, upStdRad: noiseDeg * D2R }); return; }
    const cam = makeCamera({ width: W, height: H, f: F, k1: 0.01, mirrored, R: Rtrue });
    const { img } = renderSky(cam, skyEntries(sky, catalog, 5.5), { seed: seed * 100 + i, zenith: z });
    const { plate } = solveImage(img, catalog, { timeMs, fGuess: F * 1.03 });
    shots.push({ plate, sky, up, upStdRad: noiseDeg * D2R });
  });
  return shots;
}

test('locate (ideal attitudes): 5 rotated shots recover position despite a 0.36° accelerometer offset', (t) => {
  const truth = { lat: 41.3, lon: -72.9 };
  const shots = simulate({ ...truth, t0: Date.UTC(2026, 11, 18, 3, 0), yaws: [0, 72, 144, 216, 288], render: false });
  const fix = solveSession(shots, { refraction: false });
  const err = kmBetween(fix, truth); const errUncal = kmBetween(fix.uncalibrated, truth);
  t.diagnostic(`calibrated ${err.toFixed(2)} km vs single raw shot ${errUncal.toFixed(1)} km`);
  assert.ok(err < 1.5, `calibrated error ${err.toFixed(2)} km`);
  assert.ok(errUncal > 25, `single uncalibrated shot should be badly off (got ${errUncal.toFixed(1)} km)`);
  assert.ok(err < kmBetween(fix.uncalibrated.mean, truth) + 0.5, 'joint fit at least as good as naive averaging');
  assert.ok(fix.observable && fix.camera === 'front-180', `${fix.camera} observable=${fix.observable}`);
  assert.ok(Math.abs(fix.offsetArcmin[0] - 18) < 2 && Math.abs(fix.offsetArcmin[1] + 12) < 2, `offset ${fix.offsetArcmin}`);
  assert.ok(fix.sigmaKm.radius < 5 && fix.sigmaKm.radius > 0.05, `sigma ${fix.sigmaKm.radius}`);
});

test('locate flags the offset as unobservable when the phone is never rotated', () => {
  const truth = { lat: -33.9, lon: 151.2 };
  const shots = simulate({ ...truth, t0: Date.UTC(2026, 6, 1, 12, 0), yaws: [10, 12, 14, 11], render: false });
  const fix = locate(shots.map((s) => ({ R: s.plate.cam.R, gastDeg: s.sky.gastDeg, up: s.up, upStdRad: s.upStdRad })));
  assert.equal(fix.observable, false);
  assert.ok(fix.rollSpreadDeg < 20);
});

test('rollRange measures the spread of phone rotations', () => {
  const shots = simulate({ lat: 10, lon: 20, t0: Date.UTC(2026, 0, 1), yaws: [0, 90, 180], render: false, tiltDeg: 0 });
  const rr = rollRange(shots.map((s) => s.plate.cam.R));
  assert.ok(Math.abs(rr - 180) < 2, `${rr}`);
});

for (const [name, truth, t0, mirrored, seed] of [
  ['New Haven, winter evening', { lat: 41.31, lon: -72.92 }, Date.UTC(2026, 11, 19, 2, 30), false, 3],
  ['Sydney, mirrored selfie images', { lat: -33.87, lon: 151.21 }, Date.UTC(2026, 6, 1, 12, 0), true, 4],
  ['Reykjavik, high latitude', { lat: 64.15, lon: -21.94 }, Date.UTC(2026, 1, 10, 23, 0), false, 5],
]) {
  test(`end-to-end photos -> position: ${name}`, (t) => {
    const shots = simulate({ ...truth, t0, yaws: [0, 70, 150, 220, 290], seed, mirrored });
    assert.ok(shots.every((s) => s.plate.ok), shots.map((s) => s.plate.reason).join('; '));
    const fix = solveSession(shots);
    const err = kmBetween(fix, truth);
    t.diagnostic(`error ${err.toFixed(2)} km, reported σ ${fix.sigmaKm.radius.toFixed(2)} km, single raw shot ${kmBetween(fix.uncalibrated, truth).toFixed(1)} km, camera ${fix.camera}, offset ${fix.offsetArcmin.map((v) => v.toFixed(1))}′`);
    assert.ok(err < 2, `error ${err.toFixed(2)} km (σ ${fix.sigmaKm.radius.toFixed(2)} km)`);
    assert.ok(kmBetween(fix.uncalibrated, truth) > 20, 'offset must matter in this simulation');
  });
}

test('main (back) camera: phone leaning up, aimed ~55° high in 5 directions -> position', async (t) => {
  const { normalize, cross, transpose, rotX, mulMV, axisAngle } = await import('../web/lib/linalg.js');
  const truth = { lat: 41.31, lon: -72.92 }; const t0 = Date.UTC(2026, 11, 19, 2, 30); const r = rng(9);
  const shots = [0, 72, 144, 216, 288].map((az, i) => {
    const timeMs = t0 + i * 45000; const sky = new Sky(timeMs); const z = sky.zenith(truth.lat, truth.lon);
    const e = normalize(cross([0, 0, 1], z)), n = cross(z, e);
    const a = (az + 5 * r.normal()) * D2R, el = (55 + 4 * r.normal()) * D2R;
    const horiz = e.map((v, k) => Math.cos(a) * n[k] + Math.sin(a) * v);
    const bore = normalize(horiz.map((v, k) => Math.cos(el) * v + Math.sin(el) * z[k]));
    // device: back camera looks out of the back (−z_dev); top of the phone (y_dev) toward the sky
    const zd = bore.map((v) => -v); const yd = normalize(z.map((v, k) => v - dot3(z, bore) * bore[k])); const xd = cross(yd, zd);
    let D = transpose([xd, yd, zd]); D = mulMM(D, axisAngle([0, 0, 1], 3 * D2R * r.normal()));
    const Rtrue = mulMM(D, rotX(Math.PI));                    // back camera, portrait: camera -> device -> sky
    const up = accelUp(D, z, [0.3 * D2R, -0.2 * D2R], 0.003 * D2R, r);
    const cam = makeCamera({ width: W, height: H, f: F, k1: 0.01, R: Rtrue });
    const { img } = renderSky(cam, skyEntries(sky, catalog, 5.5), { seed: 900 + i, zenith: z });
    const { plate } = solveImage(img, catalog, { timeMs, fGuess: F * 1.03 });
    return { plate, sky, up, upStdRad: 0.003 * D2R };
  });
  function dot3(p, q) { return p[0] * q[0] + p[1] * q[1] + p[2] * q[2]; }
  assert.ok(shots.every((s) => s.plate.ok), shots.map((s) => s.plate.reason).join('; '));
  const fix = solveSession(shots, { camera: 'back' });
  const err = kmBetween(fix, truth);
  t.diagnostic(`error ${err.toFixed(2)} km, σ ${fix.sigmaKm.radius.toFixed(2)} km, camera ${fix.camera}, turned ${fix.rollSpreadDeg.toFixed(0)}°, single raw shot ${kmBetween(fix.uncalibrated, truth).toFixed(1)} km`);
  assert.ok(fix.camera.startsWith('back'), fix.camera);
  assert.ok(fix.observable && fix.rollSpreadDeg > 200, `turned ${fix.rollSpreadDeg}`);
  assert.ok(err < 2, `error ${err.toFixed(2)} km`);
});
