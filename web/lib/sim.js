// Synthetic night-sky photos + phone poses with known truth, for end-to-end tests.
// Used by the tests and by the app's Demo mode (runs the real pipeline on synthetic data).
import { Sky, refract } from './astro.js';
import { skyEntries, makeCamera, skyToPixel, pixelToRay } from './plate.js';
import { rng, normalize, cross, mulMM, transpose, mulMV, axisAngle, rotZ, add, scale, dot } from './linalg.js';
import { observerEcf, satTopo, shotContext, sunlit } from './sats.js';

/** Render stars (apparent EQD vectors, optionally refracted for `zenith`) into an 8-bit-like luminance image. */
export function renderSky(cam, entries, { magLimit = 4.8, psf = 1.3, bg = 18, noise = 2.5, F0 = 20000, seed = 1, zenith = null, hotPixels = 0, gradient = 0, moon = null, trails = [], trees = null } = {}) {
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
  if (moon?.sun) drawMoonPhase(data, cam, zenith ? { ...moon, v: refract(moon.v, zenith) } : moon, psf);
  else if (moon) {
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
  for (const tr of trails) drawTrail(data, cam, tr.vs.map((v) => (zenith ? refract(v, zenith) : v)), tr.amp ?? 60, psf);
  if (trees) drawTrees(data, W, H, trees);
  for (let i = 0; i < hotPixels; i++) data[Math.floor(R.u() * W * H)] += 200;
  for (let i = 0; i < data.length; i++) data[i] = Math.min(255, Math.max(0, data[i]));
  return { img: { data, width: W, height: H }, truth };
}

/**
 * Bare winter trees along the bottom of the frame, as in a real backyard photo: town glow brightens the
 * low sky, dark branches hide the stars behind them, and the gaps between twigs become small bright
 * "dots" that look like stars to a naive detector. Some twigs are lit by streetlights (bright lines).
 * trees = {seed, count, height (fraction of frame), glow, litFraction}
 */
export function drawTrees(data, W, H, { seed = 3, count = 7, height = 0.55, glow = 60, litFraction = 0.25 } = {}) {
  const R = rng(seed);
  for (let y = 0; y < H; y++) { const g = glow * Math.max(0, (y / H - (1 - height)) / height) ** 1.5; for (let x = 0; x < W; x++) data[y * W + x] += g; }
  const stamp = (x, y, r, fn) => {
    const r2 = r * r; const ri = Math.ceil(r);
    for (let dy = -ri; dy <= ri; dy++) for (let dx = -ri; dx <= ri; dx++) {
      if (dx * dx + dy * dy > r2 + 0.25) continue; const xx = Math.round(x) + dx, yy = Math.round(y) + dy;
      if (xx >= 0 && yy >= 0 && xx < W && yy < H) fn(yy * W + xx);
    }
  };
  const dark = (i) => { data[i] = Math.min(data[i], 6); };
  const branch = (x, y, ang, len, w, depth) => {
    if (depth === 0 || len < 4) return;
    const lit = depth <= 2 && R.u() < litFraction;
    const n = Math.ceil(len / 0.6); let cx = x, cy = y; let a = ang;
    for (let i = 0; i < n; i++) {
      a += 0.025 * R.normal(); cx += 0.6 * Math.cos(a); cy -= 0.6 * Math.sin(a);
      stamp(cx, cy, Math.max(0.5, w / 2), lit ? (j) => { data[j] += 70; } : dark);
    }
    const kids = 2 + (R.u() < 0.4 ? 1 : 0);
    for (let k = 0; k < kids; k++) branch(cx, cy, a + (R.u() - 0.5) * 1.3, len * (0.62 + 0.15 * R.u()), w * 0.68, depth - 1);
  };
  for (let t = 0; t < count; t++) {
    const x0 = W * (0.1 + 0.8 * R.u());
    branch(x0, H + 2, Math.PI / 2 + 0.3 * R.normal(), H * height * 0.35, 6 + 4 * R.u(), 9);
  }
}

/**
 * The Moon at its real phase: lit where the Sun shines on the visible hemisphere (4×4 supersampled),
 * blurred by the optics, many times brighter than the sensor's clip level (so it blooms outward like a
 * real overexposed Moon), plus a glare halo. moon = {v (where it appears), sun (unit), radiusDeg, amp, glarePx}.
 */
export function drawMoonPhase(data, cam, moon, psf) {
  const { width: W, height: H } = cam; const p = skyToPixel(cam, moon.v); if (!p) return;
  const rho = (moon.radiusDeg ?? 0.26) * Math.PI / 180; const rPx = Math.tan(rho) * cam.f;
  const pad = Math.ceil(rPx + 4 * psf + 2);
  const x0 = Math.max(0, Math.floor(p.u - pad)), x1 = Math.min(W - 1, Math.ceil(p.u + pad));
  const y0 = Math.max(0, Math.floor(p.v - pad)), y1 = Math.min(H - 1, Math.ceil(p.v + pad));
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1; if (bw <= 0 || bh <= 0) return;
  const m = moon.v, s = moon.sun; const lit = new Float32Array(bw * bh);
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    let c = 0;
    for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) {
      const ray = mulMV(cam.R, pixelToRay(cam, x - 0.375 + sx * 0.25, y - 0.375 + sy * 0.25));
      const along = dot(ray, m); const o = scale(add(ray, scale(m, -along)), 1 / Math.sin(rho));
      const o2 = dot(o, o); if (o2 > 1) continue;
      const n = add(o, scale(m, -Math.sqrt(1 - o2)));                      // surface normal, facing us
      if (dot(n, s) > 0) c++;
    }
    lit[(y - y0) * bw + (x - x0)] = c / 16;
  }
  // separable Gaussian blur of the lit mask
  const k = []; const kr = Math.ceil(3 * psf); for (let i = -kr; i <= kr; i++) k.push(Math.exp(-(i * i) / (2 * psf * psf)));
  const ks = k.reduce((a, b) => a + b, 0); const tmp = new Float32Array(bw * bh), out = new Float32Array(bw * bh);
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) { let a = 0; for (let i = -kr; i <= kr; i++) { const xx = x + i; if (xx >= 0 && xx < bw) a += k[i + kr] * lit[y * bw + xx]; } tmp[y * bw + x] = a / ks; }
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) { let a = 0; for (let i = -kr; i <= kr; i++) { const yy = y + i; if (yy >= 0 && yy < bh) a += k[i + kr] * tmp[yy * bw + x]; } out[y * bw + x] = a / ks; }
  const amp = moon.amp ?? 3000; const illum = (1 + dot(scale(m, -1), s)) / 2;
  const glare = moon.glarePx ?? 6 * rPx; const gAmp = (moon.glareAmp ?? 120) * illum;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const d = Math.hypot(x - p.u, y - p.v);
    let v = gAmp * Math.exp(-Math.max(0, d - rPx) / glare);
    if (x >= x0 && x <= x1 && y >= y0 && y <= y1) v += amp * out[(y - y0) * bw + (x - x0)];
    data[y * W + x] += v;
  }
}

/** Paint a satellite trail (a polyline of sky directions) with the star PSF across it. */
export function drawTrail(data, cam, vs, amp, psf) {
  const P = vs.map((v) => skyToPixel(cam, v)).filter(Boolean); if (P.length < 2) return;
  const { width: W, height: H } = cam; const pad = Math.ceil(psf * 4);
  const x0 = Math.max(0, Math.floor(Math.min(...P.map((p) => p.u)) - pad)), x1 = Math.min(W - 1, Math.ceil(Math.max(...P.map((p) => p.u)) + pad));
  const y0 = Math.max(0, Math.floor(Math.min(...P.map((p) => p.v)) - pad)), y1 = Math.min(H - 1, Math.ceil(Math.max(...P.map((p) => p.v)) + pad));
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    let d2 = Infinity;
    for (let i = 1; i < P.length; i++) {
      const a = P[i - 1], b = P[i]; const dx = b.u - a.u, dy = b.v - a.v; const L2 = dx * dx + dy * dy || 1e-9;
      const t = Math.max(0, Math.min(1, ((x - a.u) * dx + (y - a.v) * dy) / L2));
      d2 = Math.min(d2, (x - a.u - t * dx) ** 2 + (y - a.v - t * dy) ** 2);
    }
    if (d2 < pad * pad) data[y * W + x] += amp * Math.exp(-d2 / (2 * psf * psf));
  }
}

/** Sky track of every sunlit satellite crossing the camera's view during [t − exp/2, t + exp/2], as seen from (lat, lon). */
export function satTrails(sats, cam, timeMs, expMs, lat, lon, sky = new Sky(timeMs)) {
  const ctx = shotContext(sky); const obs = observerEcf(lat, lon); const z = sky.zenith(lat, lon); const out = [];
  const bore = mulMV(cam.R, [0, 0, 1]);
  for (const sat of sats) {
    const mid = satTopo(sat, timeMs, obs, ctx.eqeq); if (!mid || dot(mid.v, z) < 0.05 || !sunlit(mid.r, ctx.sun)) continue;
    if (dot(mid.v, bore) < Math.cos(70 * Math.PI / 180)) continue;
    const vs = [];
    for (let t = timeMs - expMs / 2; t <= timeMs + expMs / 2 + 1; t += 250) { const a = satTopo(sat, t, obs, ctx.eqeq); if (a) vs.push(a.v); }
    const inFrame = vs.filter((v) => { const p = skyToPixel(cam, v); return p && p.u > 0 && p.v > 0 && p.u < cam.width && p.v < cam.height; }).length;
    if (inFrame >= 4) out.push({ name: sat.name, norad: sat.norad, vs });
  }
  return out;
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
  times = null, sats = null, expMs = 10000,
} = {}) {
  const R = rng(seed); const f = Math.hypot(width, height) / 2 / Math.tan((fovDeg / 2) * Math.PI / 180);
  const FRONT = [[-1, 0, 0], [0, -1, 0], [0, 0, 1]];
  return yaws.map((yaw, i) => {
    const timeMs = times ? times[i] : t0 + i * 45000; const sky = new Sky(timeMs); const z = sky.zenith(lat, lon);
    const D = phonePose(z, yaw, [0.035 * R.normal(), 0.035 * R.normal()]);
    const cam = makeCamera({ width, height, f, k1: 0.01, R: mulMM(D, FRONT) });
    const trails = sats ? satTrails(sats, cam, timeMs, expMs, lat, lon, sky) : [];
    const { img } = renderSky(cam, entriesAt(sky), { seed: seed * 100 + i, zenith: z, trails });
    const up = accelUp(D, z, offsetDeg.map((d) => (d * Math.PI) / 180), (noiseDeg * Math.PI) / 180, R);
    return { img, timeMs, expMs: sats ? expMs : null, trails: trails.map((t) => t.name), up, upStdRad: (noiseDeg * Math.PI) / 180, fGuess: f * 1.03 };
  });
}
