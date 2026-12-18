import test from 'node:test';
import assert from 'node:assert/strict';
import { detectStars } from '../web/lib/detect.js';
import { solvePlate, focalFromFovDiag } from '../web/lib/plate.js';
import { mulMM, transpose, rotVec, rng, R2D, angle } from '../web/lib/linalg.js';
import { catalog, renderSky, Sky, skyEntries, makeCamera } from './sim.mjs';

const W = 1600, H = 1200;
const T = Date.UTC(2026, 11, 18, 4, 30, 0);
const sky = new Sky(T);
const entries = skyEntries(sky, catalog, 5.5);
const rotAngleArcsec = (A, B) => { const M = mulMM(transpose(A), B); const c = (M[0][0] + M[1][1] + M[2][2] - 1) / 2; return Math.acos(Math.max(-1, Math.min(1, c))) * R2D * 3600; };
const randomAttitude = (seed) => { const r = rng(seed); return rotVec([r.normal() * 3, r.normal() * 3, r.normal() * 3]); };

test('detectStars recovers simulated stars to sub-pixel accuracy and rejects hot pixels', () => {
  const cam = makeCamera({ width: W, height: H, f: focalFromFovDiag(W, H, 75), R: randomAttitude(3) });
  const { img, truth } = renderSky(cam, entries, { hotPixels: 40, gradient: 30, seed: 5 });
  const dets = detectStars(img);
  const bright = truth.filter((t) => t.peak > 25);
  let found = 0; let errSum = 0;
  for (const t of bright) {
    const d = dets.find((d) => Math.hypot(d.x - t.u, d.y - t.v) < 2);
    if (d) { found++; errSum += Math.hypot(d.x - t.u, d.y - t.v); }
  }
  assert.ok(bright.length >= 10, `scene has ${bright.length} bright stars`);
  assert.ok(found / bright.length > 0.9, `found ${found}/${bright.length}`);
  assert.ok(errSum / found < 0.25, `mean centroid error ${(errSum / found).toFixed(3)} px`);
  const spurious = dets.filter((d) => !truth.some((t) => Math.hypot(d.x - t.u, d.y - t.v) < 3));
  assert.ok(spurious.length <= 2, `${spurious.length} spurious detections`);
});

for (const [seed, mirrored, fovDeg, fErr] of [[11, false, 75, 1.04], [12, true, 75, 0.96], [13, false, 60, 1.0], [14, true, 90, 1.05], [15, false, 70, 1.02]]) {
  test(`solvePlate: seed ${seed}, ${fovDeg}° FOV, ${mirrored ? 'mirrored' : 'normal'}, focal guess ×${fErr}`, () => {
    const f = focalFromFovDiag(W, H, fovDeg);
    const cam = makeCamera({ width: W, height: H, f, k1: 0.02, mirrored, R: randomAttitude(seed) });
    const { img } = renderSky(cam, entries, { seed });
    const dets = detectStars(img);
    const sol = solvePlate(dets, { width: W, height: H, sky, catalog, fGuess: f * fErr });
    assert.ok(sol.ok, sol.reason);
    assert.equal(sol.cam.mirrored, mirrored);
    const err = rotAngleArcsec(sol.cam.R, cam.R);
    assert.ok(err < 30, `attitude error ${err.toFixed(1)}"`);
    assert.ok(Math.abs(sol.cam.f / f - 1) < 0.002, `focal ${sol.cam.f} vs ${f}`);
    assert.ok(sol.nMatch >= 15, `${sol.nMatch} matches`);
  });
}

test('solvePlate with no focal-length hint (FOV search)', () => {
  const f = focalFromFovDiag(W, H, 78);
  const cam = makeCamera({ width: W, height: H, f, R: randomAttitude(21) });
  const { img } = renderSky(cam, entries, { seed: 21 });
  const sol = solvePlate(detectStars(img), { width: W, height: H, sky, catalog });
  assert.ok(sol.ok, sol.reason);
  assert.ok(rotAngleArcsec(sol.cam.R, cam.R) < 30);
});

test('solvePlate under a light-polluted sky (only stars brighter than mag 3)', () => {
  const f = focalFromFovDiag(W, H, 75);
  const cam = makeCamera({ width: W, height: H, f, R: randomAttitude(31) });
  const { img, truth } = renderSky(cam, entries, { seed: 31, magLimit: 3.0 });
  const sol = solvePlate(detectStars(img), { width: W, height: H, sky, catalog, fGuess: f });
  assert.ok(truth.length >= 6, `${truth.length} stars in frame`);
  assert.ok(sol.ok, sol.reason);
  assert.ok(rotAngleArcsec(sol.cam.R, cam.R) < 60);
});

test('solvePlate refuses pure noise', () => {
  const cam = makeCamera({ width: W, height: H, f: focalFromFovDiag(W, H, 75), R: randomAttitude(41) });
  const { img } = renderSky(cam, [], { seed: 41, hotPixels: 0 });
  // sprinkle 25 fake "stars" at random positions
  const r = rng(99); const dets = Array.from({ length: 25 }, () => ({ x: r.u() * W, y: r.u() * H, flux: r.u() }));
  void img;
  const sol = solvePlate(dets, { width: W, height: H, sky, catalog, fGuess: cam.f });
  assert.equal(sol.ok, false);
});
void angle;
