// Session bookkeeping: summarise accelerometer samples, pair photos with tilt readings, format output.
import { R2D } from './linalg.js';

/**
 * samples: [[x,y,z], ...] accelerationIncludingGravity (m/s²; sign convention varies by browser —
 * downstream code only uses the axis, not the sign).
 * Returns mean unit vector, its standard error (rad), per-sample jitter (deg), tilt from flat (deg).
 */
export function tiltStats(samples, { movingDeg = 1.0 } = {}) {
  const n = samples.length;
  const m = [0, 1, 2].map((k) => samples.reduce((s, v) => s + v[k], 0) / n);
  const g = Math.hypot(...m); const u = m.map((v) => v / g);
  let ss = 0;
  for (const v of samples) {
    const vn = Math.hypot(...v);
    const c = Math.min(1, Math.abs((v[0] * u[0] + v[1] * u[1] + v[2] * u[2]) / vn));
    ss += Math.acos(c) ** 2;
  }
  const jitterRad = Math.sqrt(ss / n);
  // samples are correlated at high rate; treat every 4th as independent for the standard error
  const stdErrRad = Math.max(jitterRad / Math.sqrt(Math.max(1, n / 4)), 2e-5);
  return {
    mean: u, g, n, jitterDeg: jitterRad * R2D, stdErrRad,
    tiltDeg: Math.acos(Math.min(1, Math.abs(u[2]))) * R2D,
    moving: jitterRad * R2D > movingDeg,
  };
}

/** One-to-one pairing of solved photos with tilt readings, closest in time first (within maxGapMs). */
export function pairShots(photos, tilts, maxGapMs = 5 * 60000) {
  const cands = [];
  photos.forEach((p, i) => tilts.forEach((t, j) => { const dt = Math.abs(t.t - p.timeMs); if (dt <= maxGapMs) cands.push({ i, j, dt }); }));
  cands.sort((a, b) => a.dt - b.dt);
  const usedP = new Set(), usedT = new Set(); const out = [];
  for (const c of cands) {
    if (usedP.has(c.i) || usedT.has(c.j)) continue;
    usedP.add(c.i); usedT.add(c.j); out.push({ photo: photos[c.i], tilt: tilts[c.j], dtMs: c.dt });
  }
  return out.sort((a, b) => a.photo.timeMs - b.photo.timeMs);
}

export function formatLatLon(lat, lon) {
  const dms = (v, pos, neg) => {
    const h = v >= 0 ? pos : neg; let a = Math.abs(v);
    let d = Math.floor(a), m = Math.floor((a - d) * 60), s = Math.round(((a - d) * 60 - m) * 60);
    if (s === 60) { s = 0; m++; } if (m === 60) { m = 0; d++; }
    return `${d}°${String(m).padStart(2, '0')}′${String(s).padStart(2, '0')}″ ${h}`;
  };
  return { text: `${dms(lat, 'N', 'S')}  ${dms(lon, 'E', 'W')}` };
}
