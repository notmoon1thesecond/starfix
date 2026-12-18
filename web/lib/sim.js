// Synthetic night-sky photos + phone poses with known truth, for end-to-end tests.
// Used by the tests and by the app's Demo mode (runs the real pipeline on synthetic data).
import { Sky, refract } from './astro.js';
import { skyEntries, makeCamera, skyToPixel } from './plate.js';
import { rng, normalize, cross, mulMM, transpose, mulMV, axisAngle, rotZ, add, scale } from './linalg.js';

/** Render stars (apparent EQD vectors, optionally refracted for `zenith`) into an 8-bit-like luminance image. */
export function renderSky(cam, entries, { magLimit = 4.8, psf = 1.3, bg = 18, noise = 2.5, F0 = 20000, seed = 1, zenith = null, hotPixels = 0, gradient = 0, moon = null } = {}) {
  const { width: W, height: H } = cam; const R = rng(seed);
  const data = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) data[y * W + x] = bg + gradient * (x / W) + noise * R.normal();
  const truth = [];
  for (const e of entries) {
    if (e.mag > magLimit) continue;
    const v = zenith ? refract(e.v, zenith) : e.v;
    const p = skyToPixel(cam, v); if (!p || p.u < 4 || p.v < 4 || p.u > W - 5 || p.v > H - 5) continue;
    const F = F0 * 10 ** (-0.4 * e.mag); const k = F / (2 * Math.PI * psf * psf);
    const r = Math.ceil(psf * 4);
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      const x = Math.round(p.u) + dx, y = Math.round(p.v) + dy; if (x < 0 || y < 0 || x >= W || y >= H) continue;
      data[y * W + x] += k * Math.exp(-((x - p.u) ** 2 + (y - p.v) ** 2) / (2 * psf * psf));
    }
    truth.push({ u: p.u, v: p.v, mag: e.mag, name: e.name, peak: k });
  }
  if (moon) {
    // saturated lunar disc (0.26° semi-diameter) plus a broad glare halo that brightens the sky around it
    const p = skyToPixel(cam, moon.v);
    if (p) {
      const rPx = Math.tan(0.26 * Math.PI / 180) * cam.f, glare = moon.glarePx ?? 6 * rPx;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const d = Math.hypot(x - p.u, y - p.v);
        data[y * W + x] += d <= rPx ? 400 : 160 * Math.exp(-(d - rPx) / glare);
      }
    }
  }
  for (let i = 0; i < hotPixels; i++) data[Math.floor(R.u() * W * H)] += 200;
  for (let i = 0; i < data.length; i++) data[i] = Math.min(255, Math.max(0, data[i]));
  return { img: { data, width: W, height: H }, truth };
}

/** Local east/north/up unit vectors (EQD) at a zenith vector. */
export function enu(z) {
  const e = normalize(cross([0, 0, 1], z)); const n = cross(z, e);
  return { e, n, u: z };
}

/**
 * Phone lying (roughly) flat, screen up, rotated by yaw about the vertical; front camera looks up.
 * Device frame (W3C): x right, y toward top of phone, z out of screen.
 * Returns D: device->EQD rotation.
 */
export function phonePose(z, yawDeg, tilt = [0, 0]) {
  const { e, n, u } = enu(z);
  let D = transpose([e, n, u]);                            // columns: device x=E, y=N, z=Up
  D = mulMM(D, rotZ((yawDeg * Math.PI) / 180));           // yaw about device z
  D = mulMM(D, axisAngle([1, 0, 0], tilt[0]));             // uneven ground
  D = mulMM(D, axisAngle([0, 1, 0], tilt[1]));
  return D;
}

/** Front-camera frame -> device frame for an unmirrored portrait selfie: x_cam=-x_dev, y_cam=-y_dev, z same. */
export const FRONT_PORTRAIT = [[-1, 0, 0], [0, -1, 0], [0, 0, 1]];

/** Simulated accelerometer "up" reading in device frame, with fixed offset d (device x,y, radians) and noise. */
export function accelUp(D, z, d = [0, 0], noiseRad = 0, R = rng(7)) {
  const up = mulMV(transpose(D), z);
  return normalize(add(up, [d[0] + noiseRad * R.normal(), d[1] + noiseRad * R.normal(), 0]));
}

export { Sky, skyEntries, makeCamera, scale };

/**
 * A complete synthetic session, as the phone would produce it: star photos (luminance images),
 * their timestamps, and the (biased, noisy) accelerometer "up" readings. Powers Demo mode.
 */
export function demoSession(entriesAt, {
  lat = 41.31, lon = -72.92, t0 = Date.now(), yaws = [0, 70, 150, 220, 290],
  width = 1600, height = 1200, fovDeg = 78, offsetDeg = [0.3, -0.2], noiseDeg = 0.003, seed = 1,
} = {}) {
  const R = rng(seed); const f = Math.hypot(width, height) / 2 / Math.tan((fovDeg / 2) * Math.PI / 180);
  const FRONT = [[-1, 0, 0], [0, -1, 0], [0, 0, 1]];
  return yaws.map((yaw, i) => {
    const timeMs = t0 + i * 45000; const sky = new Sky(timeMs); const z = sky.zenith(lat, lon);
    const D = phonePose(z, yaw, [0.035 * R.normal(), 0.035 * R.normal()]);
    const cam = makeCamera({ width, height, f, k1: 0.01, R: mulMM(D, FRONT) });
    const { img } = renderSky(cam, entriesAt(sky), { seed: seed * 100 + i, zenith: z });
    const up = accelUp(D, z, offsetDeg.map((d) => (d * Math.PI) / 180), (noiseDeg * Math.PI) / 180, R);
    return { img, timeMs, up, upStdRad: (noiseDeg * Math.PI) / 180, fGuess: f * 1.03 };
  });
}
