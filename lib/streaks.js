// Find satellite streaks: the long, thin trail a sunlit satellite leaves across a long exposure.
//
// img = {data: Float32Array luminance, width, height} (same image the star detector sees).
// Returns [{pts: [[u, v], …] (centroids along the trail, in order), ends, len, width, angleDeg, flux}].
// pts follow the real trail, so a slightly curved track (lens distortion, a low pass) is still
// measured exactly; the satellite fit compares each point with the predicted track.
import { blockBackground, bgAt, robustSigma } from './detect.js';

function moments(pix, W, w) {
  let s = 0, sx = 0, sy = 0;
  for (let i = 0; i < pix.length; i++) { const p = pix[i], q = w[i]; s += q; sx += q * (p % W); sy += q * Math.floor(p / W); }
  const cx = sx / s, cy = sy / s; let xx = 0, yy = 0, xy = 0;
  for (let i = 0; i < pix.length; i++) {
    const p = pix[i], q = w[i]; const dx = (p % W) - cx, dy = Math.floor(p / W) - cy;
    xx += q * dx * dx; yy += q * dy * dy; xy += q * dx * dy;
  }
  xx /= s; yy /= s; xy /= s;
  const tr = xx + yy, dt = Math.sqrt(Math.max(0, ((xx - yy) / 2) ** 2 + xy * xy));
  const l1 = tr / 2 + dt, l2 = Math.max(tr / 2 - dt, 0);
  const ang = 0.5 * Math.atan2(2 * xy, xx - yy);
  // a uniform line of length L has variance L²/12 along it
  return { cx, cy, dir: [Math.cos(ang), Math.sin(ang)], len: Math.sqrt(12 * l1), width: Math.sqrt(12 * l2) + 1, flux: s };
}

export function detectStreaks(img, { k = 3, minLen = 25, minAspect = 6, maxStreaks = 8, block = 64, nPts = 9, maxPix = 60000 } = {}) {
  const { data, width: W, height: H } = img;
  const bg = blockBackground(img, block);
  const res = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) res[y * W + x] = data[y * W + x] - bgAt(bg, x, y);
  const sm = new Float32Array(W * H);
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    let s = 0; for (let dy = -1; dy <= 1; dy++) { const o = (y + dy) * W + x; s += res[o - 1] + res[o] + res[o + 1]; }
    sm[y * W + x] = s / 9;
  }
  const sigmaS = robustSigma(sm, Math.max(1, Math.floor((W * H) / 200000)));
  const T = k * sigmaS;
  // connected components (8-neighbour) of the thresholded, smoothed image
  const label = new Int32Array(W * H); const stack = new Int32Array(W * H); let nextLabel = 0;
  const segs = [];
  for (let y0 = 1; y0 < H - 1; y0++) for (let x0 = 1; x0 < W - 1; x0++) {
    const i0 = y0 * W + x0; if (label[i0] || sm[i0] <= T) continue;
    const id = ++nextLabel; let sp = 0; stack[sp++] = i0; label[i0] = id; const pix = [];
    while (sp) {
      const p = stack[--sp]; if (pix.length < maxPix) pix.push(p);
      const px = p % W, py = (p - px) / W;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = px + dx, yy = py + dy; if (xx < 1 || yy < 1 || xx >= W - 1 || yy >= H - 1) continue;
        const q = yy * W + xx; if (!label[q] && sm[q] > T) { label[q] = id; stack[sp++] = q; }
      }
    }
    if (pix.length < 10 || pix.length >= maxPix) continue;           // noise speck, or a huge blob (cloud, Moon glare)
    const w = Float32Array.from(pix, (p) => Math.max(sm[p], 0));
    const m = moments(pix, W, w);
    if (m.len >= 12 && m.len / m.width >= 4) segs.push({ ...m, pix });
  }
  // A faint trail breaks into pieces: join pieces that lie on one line with modest gaps.
  const parent = segs.map((_, i) => i); const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length; j++) {
    const a = segs[i], b = segs[j];
    if (Math.abs(a.dir[0] * b.dir[0] + a.dir[1] * b.dir[1]) < Math.cos(3 * Math.PI / 180)) continue;
    const dx = b.cx - a.cx, dy = b.cy - a.cy;
    const perpA = Math.abs(-a.dir[1] * dx + a.dir[0] * dy), perpB = Math.abs(-b.dir[1] * dx + b.dir[0] * dy);
    const along = Math.abs(a.dir[0] * dx + a.dir[1] * dy);
    if (Math.max(perpA, perpB) < 3 + a.width && along - (a.len + b.len) / 2 < Math.max(40, 0.5 * (a.len + b.len))) parent[find(i)] = find(j);
  }
  const groups = new Map();
  for (let i = 0; i < segs.length; i++) { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(...segs[i].pix); }
  const out = [];
  for (const pix of groups.values()) {
    const w = Float32Array.from(pix, (p) => Math.max(res[p], 0));
    const m = moments(pix, W, w);
    if (m.len < minLen || m.len / m.width < minAspect) continue;
    // centroids in nPts bins along the trail; pixels far off the line (a star touching it) are ignored
    const nx = -m.dir[1], ny = m.dir[0];
    let tmin = Infinity, tmax = -Infinity;
    for (const p of pix) { const t = m.dir[0] * ((p % W) - m.cx) + m.dir[1] * (Math.floor(p / W) - m.cy); if (t < tmin) tmin = t; if (t > tmax) tmax = t; }
    // a star sitting on the trail is much brighter than the trail: clip weights at the trail's own
    // core level so it can't drag a centroid sideways
    const core = [];
    for (let i = 0; i < pix.length; i++) { const dx = (pix[i] % W) - m.cx, dy = Math.floor(pix[i] / W) - m.cy; if (Math.abs(nx * dx + ny * dy) < 1.5) core.push(w[i]); }
    core.sort((a, b) => a - b); const cap = 1.5 * (core[core.length >> 1] || Infinity);
    const band = 0.5 * m.width + 2;
    const bins = Array.from({ length: nPts }, () => [0, 0, 0]);
    for (let i = 0; i < pix.length; i++) {
      const x = pix[i] % W, y = Math.floor(pix[i] / W); const dx = x - m.cx, dy = y - m.cy;
      if (Math.abs(nx * dx + ny * dy) > band) continue;
      const t = m.dir[0] * dx + m.dir[1] * dy; const b = Math.min(nPts - 1, Math.floor(((t - tmin) / (tmax - tmin + 1e-9)) * nPts));
      const q = Math.min(w[i], cap);
      bins[b][0] += q * x; bins[b][1] += q * y; bins[b][2] += q;
    }
    const pts = bins.filter((b) => b[2] > 0).map((b) => [b[0] / b[2], b[1] / b[2]]);
    if (pts.length < 3) continue;
    out.push({
      pts, ends: [[m.cx + m.dir[0] * tmin, m.cy + m.dir[1] * tmin], [m.cx + m.dir[0] * tmax, m.cy + m.dir[1] * tmax]],
      len: tmax - tmin, width: m.width, angleDeg: Math.atan2(m.dir[1], m.dir[0]) * 180 / Math.PI, flux: m.flux,
    });
  }
  return out.sort((a, b) => b.flux - a.flux).slice(0, maxStreaks);
}

/** Is pixel (x, y) on one of the streaks? Used to stop a bright trail being mistaken for a row of stars. */
export function onStreak(streaks, x, y, pad = 3) {
  for (const s of streaks) {
    const [a, b] = s.ends; const dx = b[0] - a[0], dy = b[1] - a[1]; const L2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / L2));
    if (Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy) <= s.width / 2 + pad) return true;
  }
  return false;
}
