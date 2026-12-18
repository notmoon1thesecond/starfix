// Glue: photo -> stars -> plate solution; session of shots -> position (with refraction iteration).
import { Sky, refract } from './astro.js';
import { detectStars } from './detect.js';
import { solvePlate, fitCamera } from './plate.js';
import { locate } from './locate.js';

/** img: {data, width, height}; meta: {timeMs, fGuess?, mirrored?}. */
export function solveImage(img, catalog, meta) {
  const sky = new Sky(meta.timeMs);
  const dets = detectStars(img);
  const plate = solvePlate(dets, { width: img.width, height: img.height, sky, catalog, fGuess: meta.fGuess, mirrored: meta.mirrored });
  return { sky, dets, plate };
}

/** Refit the camera after bending each matched star's catalog direction by refraction at the current zenith estimate. */
function refitRefracted(plate, zenith) {
  const pairs = plate.matches.map((m) => ({ x: m.x, y: m.y, v: refract(m.v, zenith) }));
  return fitCamera(plate.cam, pairs, { fitF: pairs.length >= 6, fitK1: pairs.length >= 12 }).cam;
}

/**
 * shots: [{plate (ok), sky, up:[3], upStdRad}] -> locate() result + per-shot plate stats.
 * Refraction (≈1′ at 45° altitude) depends on where the zenith is, so iterate: locate, refract, refit, relocate.
 */
export function solveSession(shots, opts = {}) {
  const good = shots.filter((s) => s.plate?.ok);
  if (!good.length) throw new Error('no plate-solved shots');
  let Rs = good.map((s) => s.plate.cam.R);
  let fix = null;
  for (let it = 0; it < 3; it++) {
    fix = locate(good.map((s, i) => ({ R: Rs[i], gastDeg: s.sky.gastDeg, up: s.up, upStdRad: s.upStdRad })), opts);
    if (opts.refraction === false) break;
    Rs = good.map((s) => refitRefracted(s.plate, s.sky.zenith(fix.lat, fix.lon)).R);
  }
  return { ...fix, usedShots: good.length, skippedShots: shots.length - good.length };
}
