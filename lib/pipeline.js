// Glue: photo -> stars -> plate solution; session of shots -> position (with refraction iteration).
import { Sky, refract } from './astro.js';
import { detectStars } from './detect.js';
import { solvePlate, fitCamera } from './plate.js';
import { locate, kmBetween } from './locate.js';
import { detectStreaks, onStreak } from './streaks.js';
import { satFix } from './sats.js';

/** img: {data, width, height}; meta: {timeMs, fGuess?, mirrored?}. */
export function solveImage(img, catalog, meta) {
  const sky = new Sky(meta.timeMs);
  // satellite (or aircraft) trails first: a bright trail would otherwise turn into a row of fake "stars"
  const streaks = meta.streaks === false ? [] : detectStreaks(img);
  const dets = detectStars(img, { exclude: streaks.length ? (x, y) => onStreak(streaks, x, y) : null });
  const plate = solvePlate(dets, { width: img.width, height: img.height, sky, catalog, fGuess: meta.fGuess, mirrored: meta.mirrored });
  plate.streaks = streaks;
  return { sky, dets, plate, streaks };
}

/** Refit the camera after bending each matched star's catalog direction by refraction at the current zenith estimate. */
function refitRefracted(plate, zenith) {
  const pairs = plate.matches.map((m) => ({ x: m.x, y: m.y, v: refract(m.v, zenith) }));
  return fitCamera(plate.cam, pairs, { fitF: pairs.length >= 6, fitK1: pairs.length >= 12 }).cam;
}

/**
 * shots: [{plate (ok), sky, up:[3], upStdRad}] -> locate() result + per-shot plate stats.
 * Refraction (≈1′ at 45° altitude) depends on where the zenith is, so iterate: locate, refract, refit, relocate.
 * opts.sats (parsed element sets): satellite trails in the photos are identified and fused with the tilt fix.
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
  // Moon conditions at the solved position (topocentric): a bright, high Moon washes out stars.
  const mid = good[Math.floor(good.length / 2)];
  const mn = mid.sky.moon(); const seen = mn.at(fix.lat, fix.lon);
  const sepDeg = Math.min(...good.map((s, i) => Math.acos(Math.min(1, Rs[i].reduce((acc, row, k) => acc + row[2] * seen.v[k], 0))) * 180 / Math.PI));
  const moon = { altDeg: seen.altDeg, illum: mn.illum, nearestShotDeg: sepDeg, inFrameShots: good.filter((s) => s.plate.moon?.inFrame).length };
  const out = { ...fix, moon, usedShots: good.length, skippedShots: shots.length - good.length };
  if (opts.sats?.length && good.some((s) => s.plate.streaks?.length)) {
    // Satellites: the tilt fix is the prior. Its stated σ is only trusted when the sensor offset was
    // actually calibrated out; otherwise assume a raw-accelerometer-sized error.
    const sshots = good.map((s) => ({ cam: s.plate.cam, sky: s.sky, expMs: s.expMs, streaks: s.plate.streaks }));
    let sp, sat;
    if (fix.observable) {
      sp = [Math.max(fix.sigmaKm.lon, 2), Math.max(fix.sigmaKm.lat, 2)];
      sat = satFix(sshots, opts.sats, { lat: fix.lat, lon: fix.lon, sigmaKm: sp });
    } else {
      // Uncalibrated (too few shots / too little turning): the tilt fix may be tens of km off, and with
      // 1–2 shots even the camera's roll is undecided — each roll gives a different answer, hundreds of
      // km apart. Try each as the starting point; keep one only if ≥ 2 crossing trails agree on it.
      sp = [60, 60];
      const tries = [];
      for (const alt of fix.alternatives ?? [{ lat: fix.lat, lon: fix.lon }]) {
        if (tries.some((t) => kmBetween(t.start, alt) < 150)) continue;
        tries.push({ start: alt, sat: satFix(sshots, opts.sats, { lat: alt.lat, lon: alt.lon, sigmaKm: sp }) });
      }
      const ok = tries.filter((t) => t.sat?.matched?.length >= 2 && t.sat.satOnly);
      ok.sort((a, b) => b.sat.matched.length - a.sat.matched.length || a.sat.sigmaKm.radius - b.sat.sigmaKm.radius);
      sat = ok[0]?.sat ?? tries[0]?.sat ?? null;
      if (sat?.matched?.length && !(sat.matched.length >= 2 && sat.satOnly)) sat = { ...sat, lat: fix.lat, lon: fix.lon, matched: [], reason: 'one trail alone can\'t fix an uncalibrated position — take more shots, turning the phone' };
      if (ok.length > 1 && kmBetween(ok[0].sat, ok[1].sat) > 5 && ok[1].sat.matched.length === ok[0].sat.matched.length) {
        sat = { ...sat, lat: fix.lat, lon: fix.lon, matched: [], reason: 'trails fit more than one position equally well', ambiguous: true };
      }
    }
    out.tilt = { lat: fix.lat, lon: fix.lon, sigmaKm: fix.sigmaKm, priorSigmaKm: sp };
    out.sat = sat;
    if (sat?.matched?.length) { out.lat = sat.lat; out.lon = sat.lon; out.sigmaKm = sat.sigmaKm; }
  }
  return out;
}
