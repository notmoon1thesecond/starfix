// Satellites as position references: geometry check against satellite.js, trail detection, identification,
// and the fused fix under realistic abuse (uncalibrated tilt, wrong clock, stale elements, aircraft trails).
// Uses CelesTrak's "visual" element sets from 2026-12-18 and real passes over New Haven that evening.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import * as SJ from 'satellite.js';
import { parseTLE, observerEcf, satTopo, shotContext } from '../web/lib/sats.js';
import { detectStreaks, onStreak } from '../web/lib/streaks.js';
import { detectStars } from '../web/lib/detect.js';
import { solveImage, solveSession } from '../web/lib/pipeline.js';
import { kmBetween } from '../web/lib/locate.js';
import { makeCamera, focalFromFovDiag, skyToPixel } from '../web/lib/plate.js';
import { mulMM, rng, dot, D2R, R2D } from '../web/lib/linalg.js';
import { catalog, renderSky, Sky, skyEntries, phonePose, FRONT_PORTRAIT, accelUp } from './sim.mjs';
import { satTrails, drawTrail, demoSession } from '../web/lib/sim.js';

const TLE = readFileSync(new URL('./fixtures/visual-2026-12-18.tle', import.meta.url), 'utf8');
const sats = parseTLE(TLE);
// the whole public catalogue that evening: CelesTrak "visual" + "active" (every Starlink, OneWeb, …)
const BIG = parseTLE(gunzipSync(readFileSync(new URL('./fixtures/catalog-2026-12-18.tle.gz', import.meta.url))).toString('utf8'));
const truth = { lat: 41.3083, lon: -72.9279 };
const U = (h, m, s) => Date.UTC(2026, 11, 18, h, m, s);
// mid-exposure times of five real passes near the zenith (CSS, SL-14 R/B, SL-3 R/B, SAOCOM 1B + SL-12 R/B, SL-16 R/B)
const TIMES = [U(22, 56, 58), U(22, 58, 45), U(23, 0, 10), U(23, 16, 10), U(23, 21, 0)];
const YAWS = [0, 70, 150, 220, 290];
const W = 1600, H = 1200, F = focalFromFovDiag(W, H, 78);

/**
 * Fast session: the camera attitude is taken as known (the plate solver is tested elsewhere), the image
 * holds stars + trails, and trails are found by the real detector. No refraction, so the known camera is exact.
 */
function session({ idx = [0, 1, 2, 3, 4], clockErrMs = 0, extra = null, satList = sats, seed = 3 } = {}) {
  const r = rng(seed);
  // build all five (same random tilts whichever subset is asked for), then pick
  return [0, 1, 2, 3, 4].map((i) => {
    const timeMs = TIMES[i]; const sky = new Sky(timeMs); const z = sky.zenith(truth.lat, truth.lon);
    const D = phonePose(z, YAWS[i], [0.035 * r.normal(), 0.035 * r.normal()]);
    const cam = makeCamera({ width: W, height: H, f: F, k1: 0.01, R: mulMM(D, FRONT_PORTRAIT) });
    const trails = satTrails(sats, cam, timeMs, 10000, truth.lat, truth.lon, sky);
    const { img } = renderSky(cam, skyEntries(sky, catalog, 5.5), { seed: seed * 10 + i, trails });
    if (extra && i === extra.shot) drawTrail(img.data, cam, extra.vs, 60, 1.3);
    const streaks = detectStreaks(img);
    const up = accelUp(D, z, [0.3 * D2R, -0.2 * D2R], 0.003 * D2R, r);
    const skyClaimed = new Sky(timeMs + clockErrMs);
    return { plate: { ok: true, cam, matches: [], streaks }, sky: skyClaimed, up, upStdRad: 0.003 * D2R, expMs: 10000, trails: trails.map((t) => t.name) };
  }).filter((_, i) => idx.includes(i));
}

test('satellite geometry agrees with satellite.js look angles (alt/az to 0.01°)', () => {
  const t = TIMES[0]; const sky = new Sky(t); const ctx = shotContext(sky);
  const z = sky.zenith(truth.lat, truth.lon); const e = [-Math.sin((sky.gastDeg + truth.lon) * D2R), Math.cos((sky.gastDeg + truth.lon) * D2R), 0];
  const n = [z[1] * e[2] - z[2] * e[1], z[2] * e[0] - z[0] * e[2], z[0] * e[1] - z[1] * e[0]];
  const obs = observerEcf(truth.lat, truth.lon);
  let checked = 0;
  for (const s of sats.slice(0, 60)) {
    const a = satTopo(s, t, obs, ctx.eqeq); if (!a) continue;
    const pv = SJ.propagate(s.satrec, new Date(t));
    const look = SJ.ecfToLookAngles({ latitude: truth.lat * D2R, longitude: truth.lon * D2R, height: 0 }, SJ.eciToEcf(pv.position, SJ.gstime(new Date(t))));
    const alt = Math.asin(dot(a.v, z)) * R2D, az = ((Math.atan2(dot(a.v, e), dot(a.v, n)) * R2D) + 360) % 360;
    assert.ok(Math.abs(alt - look.elevation * R2D) < 0.01, `${s.name} alt ${alt} vs ${look.elevation * R2D}`);
    if (alt > -80) { const daz = Math.abs(((az - look.azimuth * R2D + 540) % 360) - 180); assert.ok(daz * Math.cos(alt * D2R) < 0.01, `${s.name} az`); }
    assert.ok(Math.abs(a.rho - look.rangeSat) < 0.05, `${s.name} range`);
    checked++;
  }
  assert.ok(checked > 50);
});

test('parseTLE: 3-line sets, duplicates and junk', () => {
  const lines = TLE.split(/\r?\n/);
  const text = ['junk header', ...lines.slice(0, 6), ...lines.slice(0, 3), 'not a tle', '1 broken'].join('\n');
  const got = parseTLE(text);
  assert.equal(got.length, 2);
  assert.equal(got[0].name, 'ATLAS CENTAUR 2');
  assert.ok(Math.abs(got[0].epochMs - Date.UTC(2026, 11, 18, 13, 38, 23, 250)) < 2);
  assert.equal(sats.length, 154);
});

test('detectStreaks: finds a trail to sub-pixel accuracy, ignores stars and noise, masks fake stars on it', () => {
  const sky = new Sky(TIMES[0]); const z = sky.zenith(truth.lat, truth.lon);
  const cam = makeCamera({ width: W, height: H, f: F, R: mulMM(phonePose(z, 30), FRONT_PORTRAIT) });
  const entries = skyEntries(sky, catalog, 5.5);
  const clean = renderSky(cam, entries, { seed: 5 }).img;
  assert.equal(detectStreaks(clean).length, 0, 'stars + noise only: no trail');
  // a faint straight trail from (300, 900) to (1250, 420): amplitude 12 ≈ 5σ of the pixel noise
  const a = [300, 900], b = [1250, 420];
  const img = renderSky(cam, entries, { seed: 5 }).img;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const dx = b[0] - a[0], dy = b[1] - a[1]; const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy)));
    const d2 = (x - a[0] - t * dx) ** 2 + (y - a[1] - t * dy) ** 2; if (d2 < 36) img.data[y * W + x] += 12 * Math.exp(-d2 / (2 * 1.3 ** 2));
  }
  const st = detectStreaks(img);
  assert.equal(st.length, 1);
  const s = st[0]; const ang = Math.atan2(b[1] - a[1], b[0] - a[0]) * R2D;
  assert.ok(Math.abs(((s.angleDeg - ang + 540) % 180) - 0) < 0.5 || Math.abs(((s.angleDeg - ang + 540) % 180) - 180) < 0.5, `angle ${s.angleDeg} vs ${ang}`);
  assert.ok(Math.abs(s.len - Math.hypot(b[0] - a[0], b[1] - a[1])) < 15, `length ${s.len}`);
  const nrm = [-(b[1] - a[1]), b[0] - a[0]].map((v) => v / Math.hypot(b[0] - a[0], b[1] - a[1]));
  for (const [u, v] of s.pts) assert.ok(Math.abs((u - a[0]) * nrm[0] + (v - a[1]) * nrm[1]) < 0.5, `point (${u.toFixed(1)}, ${v.toFixed(1)}) off the line`);
  // unmasked, the trail breaks into dozens of fake "stars" that crowd out real ones; masked, the star list is ≈ the clean one
  const nClean = detectStars(clean).length;
  const fake = detectStars(img).filter((d) => onStreak(st, d.x, d.y)).length;
  const masked = detectStars(img, { exclude: (x, y) => onStreak(st, x, y) });
  assert.ok(fake > 20, `trail makes fake stars (${fake})`);
  assert.ok(masked.length >= nClean - 3 && masked.length <= nClean, `masked ${masked.length} vs clean ${nClean}`);
});

test('end-to-end (real plate solves): 5 shots with satellite trails → fused fix, satellites-only fix, correct IDs', () => {
  const shots = demoSession((sky) => skyEntries(sky, catalog, 5.5), { ...truth, times: TIMES, sats });
  const solved = shots.map((s) => { const { plate, sky } = solveImage(s.img, catalog, { timeMs: s.timeMs, fGuess: s.fGuess }); return { plate, sky, up: s.up, upStdRad: s.upStdRad, expMs: s.expMs, trails: s.trails }; });
  assert.ok(solved.every((s) => s.plate.ok), 'all plates solve despite the trails');
  const fix = solveSession(solved, { sats });
  const errFused = kmBetween(fix, truth), errTilt = kmBetween(fix.tilt, truth), errSat = kmBetween(fix.sat.satOnly, truth);
  console.log(`  fused ${errFused.toFixed(3)} km · tilt only ${errTilt.toFixed(3)} km · satellites only ${errSat.toFixed(3)} km · ${fix.sat.matched.length}/${fix.sat.nStreaks} trails`);
  assert.equal(fix.sat.matched.length, 6);
  for (const m of fix.sat.matched) assert.ok(solved[m.shot].trails.includes(m.name), `trail in shot ${m.shot} identified as ${m.name}`);
  assert.ok(errFused < 0.3 && errSat < 0.3, `fused ${errFused} / sat ${errSat}`);
  assert.ok(fix.sigmaKm.radius < 1.5);
});

test('one shot, uncalibrated tilt sensor (~40 km off): two crossing trails still pin it to < 1 km', () => {
  const shots = session({ idx: [3] });
  assert.equal(shots[0].plate.streaks.length, 2);
  const fix = solveSession(shots, { sats, refraction: false });
  const errTilt = kmBetween(fix.tilt, truth), err = kmBetween(fix, truth);
  console.log(`  tilt-only ${errTilt.toFixed(1)} km → with satellites ${err.toFixed(3)} km (prior σ ${fix.tilt.priorSigmaKm[0]} km)`);
  assert.ok(errTilt > 20, 'the raw tilt fix really is bad');
  assert.ok(err < 1, `fix ${err} km`);
  assert.deepEqual(fix.sat.matched.map((m) => m.name).sort(), [...shots[0].trails].sort());
});

test('robust to a wrong photo clock (+8 s) and stale elements (6 km along-track drift)', () => {
  // drift every satellite 6 km along its orbit (assumed ≈ 3 days of SGP4 error), keep the trails true.
  // Cross-track ignores timing, but drift leaks in at ~5 % through the Earth's rotation (see sats.js).
  const drifted = parseTLE(TLE).map((s) => { s.satrec.mo += 6 / 6900; return s; });
  const shots = session({ clockErrMs: 8000 });
  const fix = solveSession(shots, { sats: drifted, refraction: false });
  const err = kmBetween(fix, truth);
  console.log(`  clock +8 s & drifted elements: ${err.toFixed(3)} km, ${fix.sat.matched.length}/${fix.sat.nStreaks} trails`);
  assert.equal(fix.sat.matched.length, 6);
  assert.ok(kmBetween(fix.tilt, truth) > 2, 'the clock error really does throw the tilt-only fix off');
  assert.ok(err < 0.5, `${err} km`);
});

test('an aircraft-like trail that matches no satellite is left out', () => {
  const sky = new Sky(TIMES[1]);
  const ref = session({ idx: [1] })[0];
  const cam = ref.plate.cam;
  // a straight line across the frame, perpendicular-ish to the real trail
  const p1 = [200, 200], p2 = [1300, 1000];
  const vs = [p1, p2].map(([u, v]) => { const x = (u - cam.cx) / cam.f, y = (v - cam.cy) / cam.f; const c = [x, y, 1]; const n = Math.hypot(...c); const cc = c.map((q) => q / n); return [0, 1, 2].map((k) => cam.R[k][0] * cc[0] + cam.R[k][1] * cc[1] + cam.R[k][2] * cc[2]); });
  const shots = session({ extra: { shot: 1, vs } });
  assert.ok(shots[1].plate.streaks.length >= 2, 'the fake trail is detected');
  const fix = solveSession(shots, { sats, refraction: false });
  assert.equal(fix.sat.nStreaks, 7);
  assert.equal(fix.sat.matched.length, 6, 'only the 6 real trails are matched');
  assert.ok(kmBetween(fix, truth) < 0.3);
  void sky; void skyToPixel;
});

test('no satellite data or no trails: identical to the tilt-only fix', () => {
  const shots = session();
  const a = solveSession(shots, { refraction: false });
  const b = solveSession(shots.map((s) => ({ ...s, plate: { ...s.plate, streaks: [] } })), { sats, refraction: false });
  assert.equal(a.sat, undefined); assert.equal(b.sat, undefined);
  assert.equal(a.lat, b.lat); assert.equal(a.lon, b.lon);
});

test('identification against the full catalogue (15,877 satellites, incl. every Starlink): same answers, fast', () => {
  const shots = session();
  const t0 = Date.now(); const fix = solveSession(shots, { sats: BIG, refraction: false }); const ms = Date.now() - t0;
  console.log(`  ${BIG.length} satellites: ${fix.sat.matched.map((m) => m.name).join(', ')} in ${ms} ms → ${kmBetween(fix, truth).toFixed(3)} km`);
  assert.ok(BIG.length > 15000);
  assert.equal(fix.sat.matched.length, 6);
  // the station's trail may be credited to a docked visiting craft (same object in orbit)
  const SAME = { 'CSS (TIANHE)': /^(CSS|TIANZHOU|SHENZHOU|MENGTIAN|WENTIAN)/ };
  for (const m of fix.sat.matched) {
    const want = shots[m.shot].trails;
    assert.ok(want.includes(m.name) || want.some((w) => SAME[w]?.test(m.name)), `shot ${m.shot}: ${m.name} vs ${want}`);
  }
  assert.ok(kmBetween(fix, truth) < 0.3);
  assert.ok(ms < 5000, `${ms} ms`);
});

test('one shot, uncalibrated, full catalogue: two trails fix it; one trail alone claims nothing', () => {
  const two = solveSession(session({ idx: [3] }), { sats: BIG, refraction: false });
  assert.ok(kmBetween(two, truth) < 1, `two trails: ${kmBetween(two, truth)} km`);
  for (const i of [0, 1, 2, 4]) {
    const one = solveSession(session({ idx: [i] }), { sats: BIG, refraction: false });
    assert.equal(one.sat.matched.length, 0, `shot ${i}: a lone trail must not be trusted`);
    assert.equal(one.lat, one.tilt.lat);
  }
});
