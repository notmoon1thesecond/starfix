// Satellites as position references.
//
// Why they help: a star is so far away that it looks the same from anywhere — only the *vertical*
// (the tilt sensor) ties the star field to a place. A satellite in low orbit is 400–2000 km away, so
// where it appears against the stars depends strongly on where you stand: moving 1 km shifts a
// satellite 600 km away by ~6′, a shift the plate solve measures easily. So each satellite trail in
// a plate-solved photo is a direct position measurement that doesn't involve the tilt sensor at all.
// (This is 1960s "satellite triangulation" geodesy, done with a phone.)
//
// What we use: only the trail's *sideways* position (cross-track). Along-track position depends on
// timing — the photo's clock and the orbital elements' along-track drift — so it's left free.
// Cross-track is insensitive to both, which makes elements a few days old still usable.
//
// Frame: same EQD frame as the stars. A satellite moves with the observer around the Sun, so it gets
// no annual aberration: its apparent direction is its geometric topocentric one.
import { twoline2satrec, propagate, gstime } from '../vendor/satellite/index.js';
import * as A from '../vendor/astronomy.js';
import { D2R, R2D, dot, cross, normalize, sub, scale, norm, mulMV, solve, levenbergMarquardt, jacobiEigen } from './linalg.js';
import { pixelToRay } from './plate.js';
import { wrap180 } from './astro.js';

const WGS_A = 6378.137, WGS_F = 1 / 298.257223563, WGS_E2 = WGS_F * (2 - WGS_F);
const KM_PER_DEG = 111.195;
const DAY = 86400000;

/** Parse 2- or 3-line element sets (CelesTrak format). Duplicate catalog numbers keep the first. */
export function parseTLE(text) {
  const lines = String(text).split(/\r?\n/).map((l) => l.trimEnd()); const out = []; const seen = new Set();
  for (let i = 0; i < lines.length - 1; i++) {
    if (!lines[i].startsWith('1 ') || !lines[i + 1].startsWith('2 ')) continue;
    const norad = lines[i].slice(2, 7).trim();
    const prev = i > 0 ? lines[i - 1] : '';
    const name = prev && !prev.startsWith('1 ') && !prev.startsWith('2 ') ? prev.trim() : `#${norad}`;
    if (!seen.has(norad)) {
      try {
        const satrec = twoline2satrec(lines[i], lines[i + 1]);
        if (!satrec.error) { out.push({ name, norad, satrec, epochMs: (satrec.jdsatepoch + (satrec.jdsatepochF ?? 0) - 2440587.5) * DAY }); seen.add(norad); }
      } catch { /* malformed set: skip */ }
    }
    i++;
  }
  return out;
}

/** WGS84 geodetic -> Earth-fixed (km). */
export function observerEcf(lat, lon, hKm = 0) {
  const p = lat * D2R, l = lon * D2R; const N = WGS_A / Math.sqrt(1 - WGS_E2 * Math.sin(p) ** 2);
  return [(N + hKm) * Math.cos(p) * Math.cos(l), (N + hKm) * Math.cos(p) * Math.sin(l), (N * (1 - WGS_E2) + hKm) * Math.sin(p)];
}
const rotz = (v, a) => { const c = Math.cos(a), s = Math.sin(a); return [v[0] * c - v[1] * s, v[0] * s + v[1] * c, v[2]]; };

/** Context for one photo: sidereal-time link to the star frame, Sun direction for the shadow test. */
export function shotContext(sky) {
  let eqeq = sky.gastDeg * D2R - gstime(new Date(sky.timeMs));      // GAST − GMST (equation of the equinoxes)
  eqeq = Math.atan2(Math.sin(eqeq), Math.cos(eqeq));
  const s = A.GeoVector(A.Body.Sun, sky.time, false);
  return { eqeq, sun: normalize([s.x, s.y, s.z]), gastDeg: sky.gastDeg, timeMs: sky.timeMs };
}

/** Where satellite `sat` appears from Earth-fixed point obs at timeMs: EQD unit vector, range, TEME position. */
export function satTopo(sat, timeMs, obs, eqeq) {
  const d = new Date(timeMs); const pv = propagate(sat.satrec, d);
  if (!pv || !pv.position || !Number.isFinite(pv.position.x)) return null;
  const o = rotz(obs, gstime(d));                                    // observer in TEME
  const p = [pv.position.x, pv.position.y, pv.position.z];
  const rel = sub(p, o); const rho = norm(rel);
  return { v: rotz(scale(rel, 1 / rho), eqeq), rho, r: p };
}

/** Sunlit? (cylindrical Earth shadow — fine for deciding whether a satellite can be seen at all). */
export const sunlit = (r, sun) => { const d = dot(r, sun); return d > 0 || norm(sub(r, scale(sun, d))) > 6378; };

const zenithEqd = (lat, lon, gastDeg) => { const th = (gastDeg + lon) * D2R, ph = lat * D2R; return [Math.cos(ph) * Math.cos(th), Math.cos(ph) * Math.sin(th), Math.sin(ph)]; };
function enuAt(lat, lon, gastDeg) {
  const z = zenithEqd(lat, lon, gastDeg); const e = normalize(cross([0, 0, 1], z)); return { z, e, n: cross(z, e) };
}

/**
 * Closest point of the satellite's predicted sky track to measured direction m.
 * Returns cross = signed sideways offset (rad) of m from the track, n = sideways unit normal, t = time there.
 */
function closestOnTrack(sat, m, t0, obs, eqeq) {
  let t = t0; const h = 400;
  for (let it = 0; it < 6; it++) {
    const a = satTopo(sat, t, obs, eqeq), b = satTopo(sat, t + h, obs, eqeq); if (!a || !b) return null;
    const sd = scale(sub(b.v, a.v), 1 / h);
    const dt = dot(sub(m, a.v), sd) / dot(sd, sd);
    t += Math.max(-90000, Math.min(90000, dt));
    if (Math.abs(dt) < 2) break;
  }
  const a = satTopo(sat, t, obs, eqeq), b = satTopo(sat, t + h, obs, eqeq); if (!a || !b) return null;
  const sd = scale(sub(b.v, a.v), 1 / h); const n = normalize(cross(a.v, sd));
  return { t, s: a.v, n, rho: a.rho, r: a.r, rate: norm(sd) * 1000, cross: dot(m, n) };
}

/** Measured trail -> sky rays via the plate solution. */
function streakRays(cam, st) {
  return st.pts.map(([u, v]) => mulMV(cam.R, pixelToRay(cam, u, v)));
}

/**
 * Effective position error (km) a satellite's elements contribute, vs their age. Assumed, not measured —
 * see README: ~0.5 km + 0.3 km/day sideways/radial, plus along-track drift (~2 km/day) which leaks in at
 * ~5 %: a satellite running late is seen later, and meanwhile the Earth has turned you ~0.35 km/s further.
 */
export const tleSigmaKm = (ageDays) => { const a = Math.abs(ageDays); return Math.hypot(0.5 + 0.3 * a, 0.05 * 2 * a); };

/**
 * Evaluate one (streak, satellite) pairing at observer (lat, lon): residual rows for the linear model
 * r + g·Δ (Δ = observer shift east/north in km), plus the timing/length consistency checks.
 */
function evalPair(sat, obsv, ctx, lat, lon) {
  const obs = observerEcf(lat, lon); const { e, n: north, z } = enuAt(lat, lon, ctx.gastDeg);
  const K = obsv.rays.length; const rows = []; let tSum = 0;
  const ageDays = (ctx.timeMs - sat.epochMs) / DAY; const sTle = tleSigmaKm(ageDays);
  let cl0 = null;
  for (const m of obsv.rays) {
    const c = closestOnTrack(sat, m, cl0 ? cl0.t : ctx.timeMs, obs, ctx.eqeq); if (!c) return null;
    cl0 ??= c;
    // shifting the observer by d moves the satellite by −d⊥/ρ, so the cross-track residual changes by (d·n)/ρ
    const sigma = Math.sqrt(obsv.sigmaPx ** 2 * (K / 2) + (sTle / c.rho) ** 2 * K);
    rows.push({ r: c.cross, g: [dot(c.n, e) / c.rho, dot(c.n, north) / c.rho], sigma, rho: c.rho, t: c.t, s: c.s, rDot: c });
    tSum += c.t;
  }
  const mid = rows[Math.floor(K / 2)];
  return {
    rows, tMid: tSum / K, rate: mid.rDot.rate, rho: mid.rho, altDeg: Math.asin(Math.max(-1, Math.min(1, dot(mid.s, z)))) * R2D,
    lit: sunlit(mid.rDot.r, ctx.sun), ageDays,
  };
}

/** chi² of a set of rows at shift Δ. */
const rowsChi2 = (rows, D) => rows.reduce((a, w) => a + ((w.r + w.g[0] * D[0] + w.g[1] * D[1]) / w.sigma) ** 2, 0);

/** Best shift Δ for rows under a Gaussian prior Δ ~ N(0, diag(sp²)). */
function solveShift(rowsList, sp) {
  const M = [[1 / sp[0] ** 2, 0], [0, 1 / sp[1] ** 2]], b = [0, 0];
  for (const rows of rowsList) for (const w of rows) {
    const g0 = w.g[0] / w.sigma, g1 = w.g[1] / w.sigma, r = w.r / w.sigma;
    M[0][0] += g0 * g0; M[0][1] += g0 * g1; M[1][0] += g0 * g1; M[1][1] += g1 * g1; b[0] -= g0 * r; b[1] -= g1 * r;
  }
  return solve(M, b) ?? [0, 0];
}

const OUTLIER = 9;     // cost of declaring a trail "not a known satellite" (a 3σ miss)

/**
 * Identify satellite trails and fit the observer position.
 * shots: [{cam, sky, expMs?, streaks}] (cam = plate solution); prior: {lat, lon, sigmaKm:[east, north]}.
 * Returns null if no trail could be identified unambiguously.
 */
export function satFix(shots, sats, prior, { timingSlackMs = 20000, gateChi2 = 16 } = {}) {
  const sp = prior.sigmaKm;
  // -- 1. measured trails -> rays; candidate satellites for each --
  const obsList = [];
  shots.forEach((sh, si) => {
    if (!sh.streaks?.length || !sh.cam?.R) return;
    const ctx = shotContext(sh.sky);
    sh.streaks.forEach((st, k) => {
      const rays = streakRays(sh.cam, st);
      obsList.push({ shot: si, streak: k, rays, ctx, expMs: sh.expMs ?? null, sigmaPx: 0.6 / sh.cam.f, lenRad: Math.acos(Math.min(1, dot(rays[0], rays[rays.length - 1]))), cands: [] });
    });
  });
  if (!obsList.length) return null;
  const findCands = (lat, lon, spK) => {
    for (const o of obsList) {
      o.cands = [];
      const obs = observerEcf(lat, lon); const { z } = enuAt(lat, lon, o.ctx.gastDeg);
      const mMid = o.rays[Math.floor(o.rays.length / 2)];
      const nObs = normalize(cross(o.rays[0], o.rays[o.rays.length - 1]));   // plane of the trail (same everywhere along it)
      const halfWin = (o.expMs ? o.expMs / 2 : 30000) + timingSlackMs;
      for (const sat of sats) {
        const a = satTopo(sat, o.ctx.timeMs, obs, o.ctx.eqeq); if (!a || dot(a.v, z) < 0.03) continue;   // below ~2°
        if (!sunlit(a.r, o.ctx.sun)) continue;
        const b = satTopo(sat, o.ctx.timeMs + 1000, obs, o.ctx.eqeq); if (!b) continue;
        const sd = sub(b.v, a.v);
        // quick screens on the instantaneous track: sideways offset, direction, and timing window
        const slop = 3 * Math.hypot(spK[0], spK[1]) / a.rho + 0.03;
        const n0 = normalize(cross(a.v, sd));
        if (Math.abs(dot(mMid, n0)) > slop) continue;
        if (Math.abs(dot(nObs, n0)) < Math.cos(8 * D2R)) continue;        // track runs the same way as the trail
        const dtLin = (dot(sub(mMid, a.v), sd) / dot(sd, sd)) * 1000;
        if (Math.abs(dtLin) > halfWin * 1.5) continue;
        const ev = evalPair(sat, o, o.ctx, lat, lon); if (!ev || !ev.lit || ev.altDeg < 2) continue;
        if (Math.abs(ev.tMid - o.ctx.timeMs) > halfWin) continue;
        if (o.expMs && o.lenRad > ev.rate * (o.expMs / 1000) * 1.3 + 6 * o.sigmaPx) continue;   // trail longer than it could be
        const D = solveShift([ev.rows], spK);
        const chi2 = rowsChi2(ev.rows, D) + (D[0] / spK[0]) ** 2 + (D[1] / spK[1]) ** 2;
        if (chi2 < gateChi2) o.cands.push({ sat, ev, chi2 });
      }
      o.cands.sort((p, q) => p.chi2 - q.chi2); o.cands = o.cands.slice(0, 8);
    }
  };
  // cost of a shift Δ: each trail takes its best-fitting candidate, or is called unknown
  const assign = (D, spK) => {
    let cost = (D[0] / spK[0]) ** 2 + (D[1] / spK[1]) ** 2; const pick = [];
    for (const o of obsList) {
      let best = OUTLIER, bi = -1;
      o.cands.forEach((c, i) => { const x = rowsChi2(c.ev.rows, D); if (x < best) { best = x; bi = i; } });
      cost += best; pick.push(bi);
    }
    return { cost, pick };
  };
  // -- 2. hypotheses: the prior itself, each single pairing, each pair of pairings on different trails --
  const search = (spK) => {
    const hyps = [[0, 0]];
    const flat = obsList.flatMap((o, oi) => o.cands.map((c) => ({ oi, c })));
    for (const x of flat) hyps.push(solveShift([x.c.ev.rows], spK));
    for (let i = 0; i < flat.length; i++) for (let j = i + 1; j < flat.length; j++) if (flat[i].oi !== flat[j].oi) hyps.push(solveShift([flat[i].c.ev.rows, flat[j].c.ev.rows], spK));
    const scored = hyps.map((D) => {
      // refine: re-solve with the trails this hypothesis claims, then re-assign (twice)
      let a = assign(D, spK);
      for (let it = 0; it < 2; it++) {
        const used = a.pick.map((bi, oi) => (bi >= 0 ? obsList[oi].cands[bi].ev.rows : null)).filter(Boolean);
        if (!used.length) break;
        D = solveShift(used, spK); a = assign(D, spK);
      }
      return { D, ...a };
    }).sort((p, q) => p.cost - q.cost);
    return scored;
  };

  let center = { lat: prior.lat, lon: prior.lon }; let spK = sp.slice();
  findCands(center.lat, center.lon, spK);
  let scored = search(spK);
  let best = scored[0];
  if (!best || best.pick.every((b) => b < 0)) return { lat: prior.lat, lon: prior.lon, matched: [], nStreaks: obsList.length, reason: 'no trail matched a known satellite' };
  // -- 3. exact fit (non-linear) with the chosen pairings, then re-identify around it once --
  const toLatLon = (D, c) => ({ lat: c.lat + D[1] / KM_PER_DEG, lon: c.lon + D[0] / (KM_PER_DEG * Math.cos(c.lat * D2R)) });
  let pairs = best.pick.map((bi, oi) => (bi >= 0 ? { o: obsList[oi], c: obsList[oi].cands[bi] } : null)).filter(Boolean);
  let fit = exactFit(pairs, prior, toLatLon(best.D, center));
  const fitPrior = { ...prior };
  {
    // second pass: candidates and hypotheses around the refined position (linearisation is now tight)
    center = { lat: fit.lat, lon: fit.lon };
    const spRe = sp.map((s) => Math.min(s, Math.max(3, 3 * fit.sigmaKm.radius)));
    findCands(center.lat, center.lon, spRe);
    // the prior still counts at its true centre: fold it in as an offset in the search
    const scored2 = search(spRe);
    if (scored2.length && !scored2[0].pick.every((b) => b < 0)) {
      scored = scored2; best = scored2[0]; spK = spRe;
      pairs = best.pick.map((bi, oi) => (bi >= 0 ? { o: obsList[oi], c: obsList[oi].cands[bi] } : null)).filter(Boolean);
      fit = exactFit(pairs, fitPrior, toLatLon(best.D, center));
    }
  }
  // drop pairings the exact fit can't reconcile, refit
  const bad = fit.pairStats.filter((p) => p.chi2 > gateChi2);
  if (bad.length && bad.length < pairs.length) {
    pairs = pairs.filter((_, i) => fit.pairStats[i].chi2 <= gateChi2);
    fit = exactFit(pairs, fitPrior, { lat: fit.lat, lon: fit.lon });
  }
  // -- 4. ambiguity: is there a clearly different answer that fits almost as well? --
  const sepKm = (D1, D2) => Math.hypot(D1[0] - D2[0], D1[1] - D2[1]);
  const tol = Math.max(3 * fit.sigmaKm.radius, 1);
  const rival = scored.find((h) => sepKm(h.D, best.D) > tol && !h.pick.every((b) => b < 0));
  const margin = rival ? rival.cost - best.cost : Infinity;
  if (margin < 6) return { lat: prior.lat, lon: prior.lon, matched: [], nStreaks: obsList.length, reason: 'trails match more than one satellite equally well', ambiguous: true };
  // satellites alone (no tilt prior), when the trails cross at a useful angle
  let satOnly = null;
  if (fit.infoMinSigmaKm < 15) {
    const weak = { lat: fit.lat, lon: fit.lon, sigmaKm: [300, 300] };
    const so = exactFit(pairs, weak, { lat: fit.lat, lon: fit.lon });
    satOnly = { lat: so.lat, lon: so.lon, sigmaKm: so.sigmaKm };
  }
  return {
    lat: fit.lat, lon: fit.lon, sigmaKm: fit.sigmaKm, satOnly, margin,
    nStreaks: obsList.length,
    matched: pairs.map((p, i) => ({
      shot: p.o.shot, streak: p.o.streak, name: p.c.sat.name, norad: p.c.sat.norad,
      rangeKm: fit.pairStats[i].rangeKm, altDeg: p.c.ev.altDeg, ageDays: p.c.ev.ageDays,
      residArcmin: fit.pairStats[i].rmsRad * R2D * 60, residKm: fit.pairStats[i].rmsRad * fit.pairStats[i].rangeKm,
    })),
  };
}

/** Non-linear least squares in (lat, lon) over every trail point, plus the prior. */
function exactFit(pairs, prior, start) {
  const sp = prior.sigmaKm;
  const resid = ([lat, lon]) => {
    const out = [];
    for (const { o, c } of pairs) {
      const obs = observerEcf(lat, lon);
      let t = c.ev.tMid;
      for (const m of o.rays) {
        const cl = closestOnTrack(c.sat, m, t, obs, o.ctx.eqeq);
        if (!cl) { out.push(1e3); continue; }
        t = cl.t;
        const K = o.rays.length; const sigma = Math.sqrt(o.sigmaPx ** 2 * (K / 2) + (tleSigmaKm(c.ev.ageDays) / cl.rho) ** 2 * K);
        out.push(cl.cross / sigma);
      }
    }
    out.push(((lat - prior.lat) * KM_PER_DEG) / sp[1], (wrap180(lon - prior.lon) * KM_PER_DEG * Math.cos(prior.lat * D2R)) / sp[0]);
    return out;
  };
  const sol = levenbergMarquardt(resid, [start.lat, start.lon], { steps: [1e-4, 1e-4], maxIter: 30, tol: 1e-10 });
  const [lat, lon] = sol.p;
  const nRes = sol.r.length; const dof = Math.max(1, nRes - 2);
  const scaleCov = Math.max(1, sol.rss / dof);
  const cov = sol.cov ?? [[1, 0], [0, 1]];
  const sLat = Math.sqrt(Math.max(cov[0][0] * scaleCov, 0)) * KM_PER_DEG;
  const sLon = Math.sqrt(Math.max(cov[1][1] * scaleCov, 0)) * KM_PER_DEG * Math.cos(lat * D2R);
  // per-pairing fit quality + how well the satellites alone pin the position (weakest direction)
  const pairStats = []; let k = 0; const info = [[0, 0], [0, 0]];
  const obs = observerEcf(lat, lon);
  for (const { o, c } of pairs) {
    let chi2 = 0, ss = 0, rho = 0;
    const { e, n } = enuAt(lat, lon, o.ctx.gastDeg);
    for (const m of o.rays) {
      const v = sol.r[k++]; chi2 += v * v;
      const cl = closestOnTrack(c.sat, m, c.ev.tMid, obs, o.ctx.eqeq);
      if (cl) {
        ss += cl.cross ** 2; rho += cl.rho;
        const K = o.rays.length; const sigma = Math.sqrt(o.sigmaPx ** 2 * (K / 2) + (tleSigmaKm(c.ev.ageDays) / cl.rho) ** 2 * K);
        const g = [dot(cl.n, e) / cl.rho / sigma, dot(cl.n, n) / cl.rho / sigma];
        info[0][0] += g[0] * g[0]; info[0][1] += g[0] * g[1]; info[1][0] += g[0] * g[1]; info[1][1] += g[1] * g[1];
      }
    }
    pairStats.push({ chi2, rmsRad: Math.sqrt(ss / o.rays.length), rangeKm: rho / o.rays.length });
  }
  const { values } = jacobiEigen(info);
  const infoMinSigmaKm = 1 / Math.sqrt(Math.max(Math.min(...values), 1e-12));
  return { lat, lon: wrap180(lon), sigmaKm: { lat: sLat, lon: sLon, radius: Math.hypot(sLat, sLon) }, pairStats, infoMinSigmaKm };
}
