// Position from several star photos + the phone's own gravity readings — no level, no tripod.
//
// Each shot i gives
//   R_i  : camera -> sky (EQD) rotation, from the plate solve (arcsecond-accurate)
//   a_i  : measured "up" in the phone's device frame, from the accelerometer (biased!)
// The true up direction in the sky is the zenith z(lat, lon, t_i). Model:
//   a_i = normalize( C · R_iᵀ · z(lat, lon, t_i)  +  d )
// C = camera->device rotation (front camera: one of four 90° roll steps, picked automatically) and
// d = (dx, dy, 0) a constant offset in the device frame that lumps accelerometer bias and camera
// misalignment. d is fixed to the phone while z is fixed to the sky, so turning the phone between
// shots separates them: 4 unknowns (lat, lon, dx, dy), 2 equations per shot.
import { D2R, R2D, dot, normalize, add, mulMV, transpose, rotZ, rotX, mulMM, levenbergMarquardt } from './linalg.js';
import { wrap180 } from './astro.js';

const KM_PER_DEG = 111.195;

/** Candidate camera->device rotations: front camera (looks out of screen), 4 roll steps; back camera likewise. */
export function cameraToDeviceCandidates(which = 'front') {
  const rolls = [0, 1, 2, 3].map((k) => rotZ((k * Math.PI) / 2));
  const front = rolls.map((R, k) => ({ name: `front-${k * 90}`, C: R }));
  const back = rolls.map((R, k) => ({ name: `back-${k * 90}`, C: mulMM(rotX(Math.PI), R) }));
  return which === 'front' ? front : which === 'back' ? back : [...front, ...back];
}

const zenithAt = (lat, lon, gastDeg) => {
  const th = (gastDeg + lon) * D2R, ph = lat * D2R;
  return [Math.cos(ph) * Math.cos(th), Math.cos(ph) * Math.sin(th), Math.sin(ph)];
};
/** Zenith in EQD -> (lat, lon) given sidereal time. */
const latLon = (z, gastDeg) => ({ lat: Math.asin(Math.max(-1, Math.min(1, z[2]))) * R2D, lon: wrap180(Math.atan2(z[1], z[0]) * R2D - gastDeg) });

/** Earth-fixed mean of per-shot zeniths (undo sidereal rotation, average, renormalise). */
function meanLatLon(list) {
  let s = [0, 0, 0];
  for (const { lat, lon } of list) s = add(s, [Math.cos(lat * D2R) * Math.cos(lon * D2R), Math.cos(lat * D2R) * Math.sin(lon * D2R), Math.sin(lat * D2R)]);
  const n = normalize(s);
  return { lat: Math.asin(n[2]) * R2D, lon: Math.atan2(n[1], n[0]) * R2D };
}

/** Uncalibrated single-shot fix: trust the accelerometer as-is (d = 0). */
export function singleShot(shot, C) {
  let up = normalize(shot.up);
  if (mulMV(transpose(C), up)[2] < 0) up = up.map((v) => -v);       // sign convention differs across browsers
  const z = mulMV(shot.R, mulMV(transpose(C), up));
  return latLon(z, shot.gastDeg);
}

/**
 * shots: [{R, gastDeg, up:[3] (device frame, any sign/scale), upStdRad?}]
 * returns best {lat, lon, sigmaKm:{lat, lon, radius}, offsetArcmin, rmsArcmin, residualsArcmin, camera, uncalibrated, observable}
 */
export function locate(shots, { camera = 'front', fitOffset = true } = {}) {
  if (!shots.length) throw new Error('no shots');
  let best = null; const alternatives = [];
  for (const cand of cameraToDeviceCandidates(camera)) {
    const C = cand.C, Ct = transpose(C);
    // orient each reading so "up" is on the camera's side (the camera points at the sky)
    const ups = shots.map((s) => { const u = normalize(s.up); return mulMV(Ct, u)[2] < 0 ? u.map((v) => -v) : u; });
    const singles = shots.map((s, i) => latLon(mulMV(s.R, mulMV(Ct, ups[i])), s.gastDeg));
    const init = meanLatLon(singles);
    const resid = (p) => {
      const [lat, lon, dx, dy] = p; const r = [];
      shots.forEach((s, i) => {
        const pred = normalize(add(mulMV(C, mulMV(transpose(s.R), zenithAt(lat, lon, s.gastDeg))), [dx, dy, 0]));
        const w = 1 / Math.max(s.upStdRad ?? 1e-4, 2e-5);           // weight by reading stability
        // project the difference onto the two directions perpendicular to "up" (x,y of device ≈ tilt)
        r.push((pred[0] - ups[i][0]) * w, (pred[1] - ups[i][1]) * w, (pred[2] - ups[i][2]) * w);
      });
      return r;
    };
    const withOffset = fitOffset && shots.length >= 3;
    const f = withOffset ? resid : (q) => resid([q[0], q[1], 0, 0]);
    const p0 = withOffset ? [init.lat, init.lon, 0, 0] : [init.lat, init.lon];
    const sol = levenbergMarquardt(f, p0, { steps: p0.map(() => 1e-7) });
    const [lat, lon, dx = 0, dy = 0] = sol.p;
    const perShot = shots.map((s, i) => {
      const pred = normalize(add(mulMV(C, mulMV(transpose(s.R), zenithAt(lat, lon, s.gastDeg))), [dx, dy, 0]));
      return Math.acos(Math.min(1, dot(pred, ups[i]))) * R2D * 60;
    });
    const rms = Math.sqrt(perShot.reduce((a, v) => a + v * v, 0) / perShot.length);
    alternatives.push({ camera: cand.name, lat: sol.p[0], lon: wrap180(sol.p[1]), rmsArcmin: rms });
    if (!best || rms < best.rms) best = { cand, sol, lat, lon, dx, dy, perShot, rms, withOffset, singles, init };
  }
  const { sol, lat, lon, dx, dy, perShot, rms, withOffset, cand, singles, init } = best;
  // Covariance: unscaled (JᵀJ)⁻¹ scaled by the reduced chi-square (or by the weights alone if dof is 0).
  const nPar = withOffset ? 4 : 2; const dof = 2 * shots.length - nPar;
  const chi2 = dof > 0 ? sol.rss / dof : 1;
  const cov = sol.cov ? sol.cov.map((r) => r.map((v) => v * Math.max(chi2, 1))) : null;
  const sLat = cov ? Math.sqrt(Math.max(cov[0][0], 0)) * KM_PER_DEG : Infinity;
  const sLon = cov ? Math.sqrt(Math.max(cov[1][1], 0)) * KM_PER_DEG * Math.cos(lat * D2R) : Infinity;
  // Is the offset actually separable? It needs the phone turned through a decent range between shots.
  const rollSpread = rollRange(shots.map((s) => s.R), shots.map((s) => zenithAt(lat, lon, s.gastDeg)));
  const observable = withOffset && rollSpread >= 90;
  return {
    lat, lon: wrap180(lon),
    sigmaKm: { lat: sLat, lon: sLon, radius: Math.hypot(sLat, sLon) },
    offsetArcmin: [dx * R2D * 60, dy * R2D * 60],
    rmsArcmin: rms, residualsArcmin: perShot,
    camera: cand.name, calibrated: withOffset, observable, rollSpreadDeg: rollSpread,
    // baselines: one shot trusting the raw accelerometer, and the plain average of all single shots
    uncalibrated: { ...singles[0], perShot: singles, mean: init },
    nShots: shots.length,
    // every camera orientation's answer: with too few shots they all fit equally well (see pipeline)
    alternatives,
  };
}

/**
 * How far the phone was turned about the vertical between shots (deg): what makes the sensor offset
 * observable. Measured on the camera axis that is most horizontal: the image x axis for a phone lying
 * flat (camera looking up), the boresight for a phone leaning up (main camera aimed at the sky).
 * zs: each shot's zenith (EQD); without it the first shot's boresight stands in for "vertical".
 */
export function rollRange(Rs, zs = null) {
  const col = (R, k) => [R[0][k], R[1][k], R[2][k]];
  const up = (i) => (zs ? zs[i] : col(Rs[0], 2));
  const useBore = zs && Math.abs(dot(col(Rs[0], 2), zs[0])) < 0.8;
  const angles = Rs.map((R, i) => {
    const z = up(i); const e = normalize([-z[1], z[0], 0]); const n = [-z[2] * e[1], z[2] * e[0], z[0] * e[1] - z[1] * e[0]];
    const a = col(R, useBore ? 2 : 0);
    return Math.atan2(dot(a, n), dot(a, e)) * R2D;
  }).sort((a, b) => a - b);
  // largest gap on the circle -> covered range = 360 - gap
  let gap = 360 - (angles[angles.length - 1] - angles[0]);
  for (let i = 1; i < angles.length; i++) gap = Math.max(gap, angles[i] - angles[i - 1]);
  return 360 - gap;
}

export const kmBetween = (a, b) => {
  const p1 = a.lat * D2R, p2 = b.lat * D2R, dl = (b.lon - a.lon) * D2R;
  const h = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * 6371.0 * Math.asin(Math.min(1, Math.sqrt(h)));
};
