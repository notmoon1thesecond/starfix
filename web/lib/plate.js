// "Lost-in-space" plate solver: which stars are these, and exactly where was the camera pointing?
//
// Camera model (pinhole + 1-term radial distortion). Camera frame: x = image right, y = image down,
// z = boresight. A mirrored selfie image is handled by flipping x, so the camera frame is always
// right-handed. `R` maps camera-frame vectors to sky (EQD) vectors: s = R c.
//
// Method: triangles of bright stars are matched by their scale-free shape (side ratios) against a
// catalog index, each candidate gives an attitude (Horn), the attitude that predicts the most other
// stars wins, then camera f/k1/attitude are refined by least squares over every matched star.
import { D2R, R2D, dot, normalize, det3, angle, hornRotation, triad, mulMV, transpose, mulMM, rotVec, levenbergMarquardt } from './linalg.js';

export function makeCamera({ width, height, f, k1 = 0, mirrored = false, R = null }) {
  return { width, height, cx: (width - 1) / 2, cy: (height - 1) / 2, f, k1, mirrored, R };
}

/** Pixel -> unit ray in the (unmirrored) camera frame. */
export function pixelToRay(cam, u, v) {
  const xd = (u - cam.cx) / cam.f, yd = (v - cam.cy) / cam.f;
  let x = xd, y = yd;
  for (let i = 0; i < 6; i++) { const s = 1 + cam.k1 * (x * x + y * y); x = xd / s; y = yd / s; }
  return normalize([cam.mirrored ? -x : x, y, 1]);
}
/** Camera-frame vector -> pixel (or null if behind the camera). */
export function rayToPixel(cam, c) {
  if (c[2] <= 1e-6) return null;
  const x = (cam.mirrored ? -c[0] : c[0]) / c[2], y = c[1] / c[2];
  const s = 1 + cam.k1 * (x * x + y * y);
  return { u: cam.f * x * s + cam.cx, v: cam.f * y * s + cam.cy };
}
export const skyToPixel = (cam, s) => rayToPixel(cam, mulMV(transpose(cam.R), s));
export const fovDiagDeg = (width, height, f) => 2 * Math.atan(Math.hypot(width, height) / 2 / f) * R2D;
export const focalFromFovDiag = (width, height, deg) => Math.hypot(width, height) / 2 / Math.tan((deg / 2) * D2R);

/** Catalog entries (apparent EQD vectors) for one photo time, incl. planets. */
export function skyEntries(sky, catalog, magLimit = 5.5) {
  const out = [];
  for (const s of catalog) if (s.mag <= magLimit) out.push({ v: sky.star(s), mag: s.mag, name: s.name, hip: s.hip });
  for (const p of sky.planets()) if (p.mag <= magLimit) out.push({ v: p.v, mag: p.mag, name: p.name, planet: true });
  return out.sort((a, b) => a.mag - b.mag);
}

function triangleKey(v0, v1, v2) {
  // sides opposite each vertex
  const s = [angle(v1, v2), angle(v0, v2), angle(v0, v1)];
  const order = [0, 1, 2].sort((i, j) => s[i] - s[j]);   // order[0] = vertex opposite the shortest side
  const [a, b, c] = order.map((i) => s[i]);
  return { k1: a / c, k2: b / c, a, b, c, order };
}

function buildIndex(entries, indexMag, minSide, maxSide, cell) {
  const idx = entries.filter((e) => e.mag <= indexMag);
  const cosMax = Math.cos(maxSide);
  const nbr = idx.map(() => []);
  for (let i = 0; i < idx.length; i++) for (let j = i + 1; j < idx.length; j++) {
    const d = dot(idx[i].v, idx[j].v);
    if (d >= cosMax) { nbr[i].push(j); }
  }
  const hash = new Map(); let count = 0;
  for (let i = 0; i < idx.length; i++) {
    const n = nbr[i];
    for (let p = 0; p < n.length; p++) for (let q = p + 1; q < n.length; q++) {
      const j = n[p], k = n[q];
      if (dot(idx[j].v, idx[k].v) < cosMax) continue;
      const t = triangleKey(idx[i].v, idx[j].v, idx[k].v);
      if (t.a < minSide) continue;
      const verts = [i, j, k]; const lab = t.order.map((o) => verts[o]);
      const key = `${Math.floor(t.k1 / cell)},${Math.floor(t.k2 / cell)}`;
      let arr = hash.get(key); if (!arr) hash.set(key, (arr = []));
      arr.push({ k1: t.k1, k2: t.k2, c: t.c, lab }); count++;
    }
  }
  return { idx, hash, count };
}

/** Spatial hash on the unit sphere (3-D grid) for fast "is there a catalog star near this direction?". */
function sphereHash(entries, cellRad) {
  const g = new Map(); const key = (a, b, c) => `${a},${b},${c}`;
  for (const e of entries) {
    const k = key(Math.floor(e.v[0] / cellRad), Math.floor(e.v[1] / cellRad), Math.floor(e.v[2] / cellRad));
    (g.get(k) ?? g.set(k, []).get(k)).push(e);
  }
  return {
    hasNear(v, cosTol) {
      const a = Math.floor(v[0] / cellRad), b = Math.floor(v[1] / cellRad), c = Math.floor(v[2] / cellRad);
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) {
        const arr = g.get(key(a + i, b + j, c + k)); if (!arr) continue;
        for (const e of arr) if (dot(e.v, v) > cosTol) return true;
      }
      return false;
    },
  };
}

function detGrid(dets, cellPx) {
  const g = new Map();
  dets.forEach((d, i) => { const k = `${Math.floor(d.x / cellPx)},${Math.floor(d.y / cellPx)}`; (g.get(k) ?? g.set(k, []).get(k)).push(i); });
  return {
    near(u, v, tol) {
      const cx = Math.floor(u / cellPx), cy = Math.floor(v / cellPx); let best = -1, bd = tol * tol;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const arr = g.get(`${cx + dx},${cy + dy}`); if (!arr) continue;
        for (const i of arr) { const e = (dets[i].x - u) ** 2 + (dets[i].y - v) ** 2; if (e < bd) { bd = e; best = i; } }
      }
      return best;
    },
  };
}

/** One-to-one association of catalog entries with detections within tolPx. */
export function associate(cam, entries, dets, tolPx) {
  const grid = detGrid(dets, Math.max(tolPx, 1));
  const Rt = transpose(cam.R); const cosHalf = Math.cos(Math.min(89, fovDiagDeg(cam.width, cam.height, cam.f) / 2 + 2) * D2R);
  const byDet = new Map();
  for (const e of entries) {
    const c = mulMV(Rt, e.v); if (c[2] < cosHalf) continue;
    const p = rayToPixel(cam, c); if (!p || p.u < -tolPx || p.v < -tolPx || p.u > cam.width + tolPx || p.v > cam.height + tolPx) continue;
    const i = grid.near(p.u, p.v, tolPx); if (i < 0) continue;
    const err = Math.hypot(dets[i].x - p.u, dets[i].y - p.v);
    const prev = byDet.get(i); if (!prev || err < prev.err) byDet.set(i, { det: i, entry: e, err });
  }
  return [...byDet.values()];
}

function countInField(cam, entries, magLimit) {
  const Rt = transpose(cam.R); let n = 0;
  for (const e of entries) {
    if (e.mag > magLimit) break;
    const p = rayToPixel(cam, mulMV(Rt, e.v));
    if (p && p.u >= 0 && p.v >= 0 && p.u < cam.width && p.v < cam.height) n++;
  }
  return n;
}

/** Least-squares refinement of attitude (+ f, k1) from matched pixel/sky pairs. */
export function fitCamera(cam, pairs, { fitF = true, fitK1 = true } = {}) {
  const R0 = cam.R;
  const build = (p) => ({ ...cam, R: mulMM(R0, rotVec([p[0], p[1], p[2]])), f: fitF ? p[3] : cam.f, k1: fitK1 ? p[4] : cam.k1 });
  const f = (p) => {
    const c = build(p); const Rt = transpose(c.R); const r = [];
    for (const { x, y, v } of pairs) { const q = rayToPixel(c, mulMV(Rt, v)); if (!q) { r.push(1e3, 1e3); continue; } r.push(q.u - x, q.v - y); }
    return r;
  };
  const p0 = [0, 0, 0, cam.f, cam.k1];
  const steps = [1e-7, 1e-7, 1e-7, cam.f * 1e-7, 1e-7];
  const use = [true, true, true, fitF, fitK1];
  const idx = use.map((u, i) => (u ? i : -1)).filter((i) => i >= 0);
  const g = (q) => { const p = p0.slice(); idx.forEach((k, i) => (p[k] = q[i])); return f(p); };
  const sol = levenbergMarquardt(g, idx.map((k) => p0[k]), { steps: idx.map((k) => steps[k]) });
  const p = p0.slice(); idx.forEach((k, i) => (p[k] = sol.p[i]));
  const out = build(p);
  const rms = Math.sqrt(sol.rss / Math.max(1, pairs.length));
  return { cam: out, rmsPx: rms };
}

/**
 * Solve a photo. dets: detectStars() output. opts:
 *   width, height, sky (Sky), catalog, fGuess (px) or fovGuessDeg, mirrored (true/false/undefined=auto)
 */
export function solvePlate(dets, opts) {
  const { width, height, sky, catalog, indexMag = 4.5, verifyMag = 5.5, nTop = 20, tolKey = 0.012, mirrored } = opts;
  const t0 = Date.now();
  if (dets.length < 4) return { ok: false, reason: `only ${dets.length} stars detected (need ≥ 4)` };
  const entries = opts.entries ?? skyEntries(sky, catalog, verifyMag);
  let fList;
  if (opts.fGuess) fList = [1, 0.97, 1.03, 0.94, 1.06, 0.91, 1.09, 0.88, 1.12].map((s) => opts.fGuess * s);
  else { fList = []; for (let fov = 70; fov <= 115; fov *= 1.035) fList.push(focalFromFovDiag(width, height, fov)); for (let fov = 67; fov >= 30; fov /= 1.035) fList.push(focalFromFovDiag(width, height, fov)); }

  const diagPx = Math.hypot(width, height);
  const tolPx = Math.max(3, 0.004 * diagPx);
  const top = dets.slice(0, nTop);
  const verifyDets = dets.slice(0, 80);
  let best = null; let indexCache = null; let hypotheses = 0; let verified = 0; let done = false;
  const quickDets = dets.slice(0, 15);
  const cellRad = (tolPx / Math.min(...fList)) * 2;
  const shash = sphereHash(entries, Math.max(cellRad, 0.002));
  const goal = Math.max(8, 0.5 * Math.min(verifyDets.length, 30));
  const scaleTol = opts.fGuess ? 0.06 : 0.05;

  for (const f of fList) {
    if (done) break;
    const cosTol = Math.cos(tolPx / f);
    const fov = fovDiagDeg(width, height, f) * D2R;
    const maxSide = Math.min(25 * D2R, 0.55 * fov), minSide = Math.max(1 * D2R, 0.04 * fov);
    const ik = `${maxSide.toFixed(3)}`;
    if (!indexCache || indexCache.k !== ik) indexCache = { k: ik, ...buildIndex(entries, indexMag, minSide, maxSide, tolKey) };
    const { idx, hash } = indexCache;
    const cam0 = makeCamera({ width, height, f });
    const rays = top.map((d) => pixelToRay(cam0, d.x, d.y));
    const quickRays = [quickDets.map((d) => pixelToRay(cam0, d.x, d.y)), quickDets.map((d) => pixelToRay({ ...cam0, mirrored: true }, d.x, d.y))];
    for (let i = 0; i < rays.length && !done; i++) for (let j = i + 1; j < rays.length && !done; j++) for (let k = j + 1; k < rays.length && !done; k++) {
      const t = triangleKey(rays[i], rays[j], rays[k]);
      if (t.c > maxSide || t.a < minSide || t.c - t.a < 1e-6) continue;
      if (t.k2 - t.k1 < tolKey || 1 - t.k2 < tolKey) continue; // ambiguous vertex labelling
      const verts = [i, j, k]; const lab = t.order.map((o) => verts[o]);
      const cx = Math.floor(t.k1 / tolKey), cy = Math.floor(t.k2 / tolKey);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const arr = hash.get(`${cx + dx},${cy + dy}`); if (!arr) continue;
        for (const cand of arr) {
          if (Math.abs(cand.k1 - t.k1) > tolKey || Math.abs(cand.k2 - t.k2) > tolKey) continue;
          if (Math.abs(cand.c / t.c - 1) > scaleTol) continue;            // focal guess bounds the triangle size
          const S = cand.lab.map((q) => idx[q].v);
          const sameHand = Math.sign(det3(rays[lab[0]], rays[lab[1]], rays[lab[2]])) === Math.sign(det3(S[0], S[1], S[2]));
          const mir = !sameHand;
          if (mirrored !== undefined && mir !== mirrored) continue;
          const cam = makeCamera({ width, height, f, mirrored: mir });
          const C = lab.map((q) => pixelToRay(cam, top[q].x, top[q].y));
          cam.R = triad(C[0], C[1], S[0], S[1]);                          // ends of the longest side: best conditioned
          hypotheses++;
          // cheap gate: how many of the 15 brightest detections land on *some* catalog star?
          let quick = 0;
          for (const r of quickRays[mir ? 1 : 0]) if (shash.hasNear(mulMV(cam.R, r), cosTol)) quick++;
          if (quick < Math.min(6, quickDets.length - 1)) continue;
          verified++;
          cam.R = hornRotation(C.map((a, n) => ({ a, b: S[n] })));
          const m = associate(cam, entries, verifyDets, tolPx);
          const cur = { cam, m };
          if (!best || m.length > best.m.length) best = cur;
          // stop early only on a convincing hit: many matches AND most of the brightest detections explained
          if (best === cur && m.length >= goal && m.filter((x) => x.det < 10).length >= Math.min(6, verifyDets.length * 0.6)) done = true;
          if (done) break;
        }
      }
    }
  }
  if (!best) return { ok: false, reason: 'no star pattern matched', ms: Date.now() - t0 };

  // Refine: fit f/k1/attitude to all matches, re-associate with a tighter tolerance, repeat.
  // The tolerance may only shrink — a bad hypothesis must not loosen it to swallow random dots.
  let cam = best.cam; let matches = best.m; let rmsPx = Infinity; let tol = tolPx;
  const allDets = dets;
  const fCam0 = cam.f;
  for (let it = 0; it < 5; it++) {
    const pairs = matches.map((m) => ({ x: allDets[m.det].x, y: allDets[m.det].y, v: m.entry.v }));
    if (pairs.length < 3) break;
    ({ cam, rmsPx } = fitCamera(cam, pairs, { fitF: pairs.length >= 6, fitK1: pairs.length >= 12 }));
    if (it >= 2) tol = Math.min(tol, Math.max(2.5, 4 * rmsPx));   // first passes keep the wide net so edge stars join
    matches = associate(cam, entries, allDets, tol);
  }
  if (matches.length >= 3) {
    const pairs = matches.map((m) => ({ x: allDets[m.det].x, y: allDets[m.det].y, v: m.entry.v }));
    ({ cam, rmsPx } = fitCamera(cam, pairs, { fitF: pairs.length >= 6, fitK1: pairs.length >= 12 }));
  }

  // Acceptance — three independent tests, all required:
  // 1. Poisson false-alarm probability of this many coincidences, times the number of hypotheses tried.
  const projected = countInField(cam, entries, verifyMag);
  const expectRandom = projected * (allDets.length * Math.PI * tol * tol) / (width * height);
  const logFA = logPoissonTail(matches.length, expectRandom) + Math.log(Math.max(1, verified) * 20);
  // 2. The brightest detections are (mostly) catalog stars — ignoring the Moon and its glare, which
  //    sit within ~2.5° of its geocentric direction (0.26° disc + up to ~1° parallax + glare).
  const moon = sky?.moon ? sky.moon() : null;
  let moonInfo = null; const masked = new Set();
  if (moon) {
    const Rt = transpose(cam.R); const c = mulMV(Rt, moon.v);
    const p = rayToPixel(cam, c);
    const rMask = Math.tan((moon.radiusDeg + 1.05 + 1.2) * D2R) * cam.f;
    const inFrame = !!p && p.u > -rMask && p.v > -rMask && p.u < width + rMask && p.v < height + rMask;
    moonInfo = { inFrame, u: p?.u, v: p?.v, maskPx: rMask, illum: moon.illum };
    if (inFrame) allDets.forEach((d, i) => { if (Math.hypot(d.x - p.u, d.y - p.v) < rMask) masked.add(i); });
  }
  const unmaskedOrder = allDets.map((_, i) => i).filter((i) => !masked.has(i));
  const nb = Math.min(10, unmaskedOrder.length);
  const matchedDet = new Set(matches.map((m) => m.det));
  let brightHit = 0; for (let k = 0; k < nb; k++) if (matchedDet.has(unmaskedOrder[k])) brightHit++;
  // 3. Brighter detections pair with brighter catalog stars (rank correlation).
  const rho = spearman(matches.map((m) => allDets[m.det].flux ?? 0), matches.map((m) => -m.entry.mag));
  const checks = {
    enoughStars: matches.length >= 6,
    falseAlarm: logFA < Math.log(1e-4),
    // real backyards have lamps, lit gutters and clouds among the brightest dots; when the match itself
    // is overwhelming (≥ 15 stars, coincidence odds < 1e-15) that's no reason to doubt it
    brightMatched: brightHit >= 0.6 * nb || (matches.length >= 15 && logFA < Math.log(1e-15)),
    brightnessOrder: matches.length < 8 || rho > 0.3,
    focalSane: Math.abs(cam.f / fCam0 - 1) < 0.15,
  };
  const ok = Object.values(checks).every(Boolean);
  const reason = ok ? undefined
    : `no confident star match (${matches.length} stars; failed: ${Object.entries(checks).filter(([, v]) => !v).map(([k]) => k).join(', ')})`;
  const pixScaleArcsec = (1 / cam.f) * R2D * 3600;
  return {
    ok, reason, checks, falseAlarmLog10: logFA / Math.LN10, rho, brightHit, moon: moonInfo, maskedDets: masked.size,
    cam, nMatch: matches.length, rmsPx, rmsArcsec: rmsPx * pixScaleArcsec, fovDeg: fovDiagDeg(width, height, cam.f),
    matches: matches.map((m) => ({ x: allDets[m.det].x, y: allDets[m.det].y, v: m.entry.v, name: m.entry.name, hip: m.entry.hip, mag: m.entry.mag, planet: !!m.entry.planet })),
    hypotheses, verified, ms: Date.now() - t0,
  };
}

function logPoissonTail(k, lambda) {
  if (k <= 0) return 0;
  if (lambda <= 0) return -Infinity;
  // log sum_{i>=k} e^-λ λ^i / i!  (terms computed in log space)
  let logTerm = -lambda + k * Math.log(lambda) - logFactorial(k); let sum = 0; const first = logTerm;
  for (let i = k; i < k + 400; i++) { sum += Math.exp(logTerm - first); logTerm += Math.log(lambda) - Math.log(i + 1); if (logTerm - first < -40) break; }
  return first + Math.log(sum);
}
function logFactorial(n) { let s = 0; for (let i = 2; i <= n; i++) s += Math.log(i); return s; }
function ranks(a) { const idx = a.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]); const r = Array(a.length); idx.forEach(([, i], k) => (r[i] = k)); return r; }
export function spearman(a, b) {
  const n = a.length; if (n < 3) return 0;
  const ra = ranks(a), rb = ranks(b); const m = (n - 1) / 2;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) { num += (ra[i] - m) * (rb[i] - m); da += (ra[i] - m) ** 2; db += (rb[i] - m) ** 2; }
  return num / Math.sqrt(da * db);
}
