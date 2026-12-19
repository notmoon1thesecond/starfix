// Find stars in a night-sky photo: background model -> matched filter -> local maxima -> centroids.
//
// img = {data: Float32Array (luminance, row-major), width, height}
// returns [{x, y, flux, peak, snr}] sorted brightest first (x,y in pixel units, pixel centres at integers).

export function blockBackground(img, B) {
  const { data, width: W, height: H } = img;
  const gw = Math.ceil(W / B), gh = Math.ceil(H / B); const grid = new Float32Array(gw * gh);
  const buf = [];
  for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
    buf.length = 0;
    const y1 = Math.min(H, (gy + 1) * B), x1 = Math.min(W, (gx + 1) * B);
    for (let y = gy * B; y < y1; y += 2) for (let x = gx * B; x < x1; x += 2) buf.push(data[y * W + x]);
    buf.sort((a, b) => a - b);
    grid[gy * gw + gx] = buf[Math.floor(buf.length * 0.5)];  // median: stars barely move it
  }
  // 3x3 median of the grid suppresses blocks dominated by a bright object.
  const sm = new Float32Array(grid.length);
  for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
    const v = [];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const yy = gy + dy, xx = gx + dx; if (yy >= 0 && yy < gh && xx >= 0 && xx < gw) v.push(grid[yy * gw + xx]);
    }
    v.sort((a, b) => a - b); sm[gy * gw + gx] = v[v.length >> 1];
  }
  return { grid: sm, gw, gh, B };
}

export function bgAt(bg, x, y) {
  const fx = Math.min(Math.max((x + 0.5) / bg.B - 0.5, 0), bg.gw - 1), fy = Math.min(Math.max((y + 0.5) / bg.B - 0.5, 0), bg.gh - 1);
  const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(x0 + 1, bg.gw - 1), y1 = Math.min(y0 + 1, bg.gh - 1);
  const tx = fx - x0, ty = fy - y0, g = bg.grid, w = bg.gw;
  return (g[y0 * w + x0] * (1 - tx) + g[y0 * w + x1] * tx) * (1 - ty) + (g[y1 * w + x0] * (1 - tx) + g[y1 * w + x1] * tx) * ty;
}

function madOf(a) {
  a.sort((x, y) => x - y); const med = a[a.length >> 1];
  const d = a.map((v) => Math.abs(v - med)).sort((x, y) => x - y);
  return 1.4826 * d[d.length >> 1] || 1e-6;
}

export function robustSigma(arr, step) {
  const s = [];
  for (let i = 0; i < arr.length; i += step) s.push(arr[i]);
  s.sort((a, b) => a - b);
  const med = s[s.length >> 1];
  const dev = s.map((v) => Math.abs(v - med)).sort((a, b) => a - b);
  return 1.4826 * dev[dev.length >> 1] || 1e-6;
}

export function detectStars(img, { k = 5, maxStars = 120, border = 8, maxCorePx = 300, block = 64, exclude = null } = {}) {
  const { data, width: W, height: H } = img;
  const bg = blockBackground(img, block);
  const res = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) res[y * W + x] = data[y * W + x] - bgAt(bg, x, y);
  // 3x3 box filter = cheap matched filter for a ~1–2 px PSF; lifts faint stars above pixel noise.
  const sm = new Float32Array(W * H);
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    let s = 0; for (let dy = -1; dy <= 1; dy++) { const o = (y + dy) * W + x; s += res[o - 1] + res[o] + res[o + 1]; }
    sm[y * W + x] = s / 9;
  }
  // Noise is measured on open sky only. Per-block spread of the smoothed residual: smooth sky blocks have
  // the least; branches, roof lines and lit leaves are textured and much higher. Trees covering half the
  // frame would otherwise inflate the noise estimate and hide every real star.
  const gw = Math.ceil(W / block), gh = Math.ceil(H / block);
  const bMadS = new Float32Array(gw * gh), bMad = new Float32Array(gw * gh);
  for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
    const a1 = [], a2 = [];
    for (let y = gy * block + 1; y < Math.min(H - 1, (gy + 1) * block); y += 2) for (let x = gx * block + 1; x < Math.min(W - 1, (gx + 1) * block); x += 2) { a1.push(sm[y * W + x]); a2.push(res[y * W + x]); }
    bMadS[gy * gw + gx] = a1.length > 8 ? madOf(a1) : Infinity; bMad[gy * gw + gx] = a2.length > 8 ? madOf(a2) : Infinity;
  }
  const q = (arr, f) => { const s2 = Array.from(arr).filter(Number.isFinite).sort((x, y) => x - y); return s2[Math.floor(f * (s2.length - 1))] || 1e-6; };
  const sigmaS = q(bMadS, 0.3), sigma = q(bMad, 0.3);
  // texture: the share of a block's pixels well below its median. Open sky: none. Branches and roof lines
  // (even thin ones, even with lit twigs among them): many. A robust spread alone would ignore thin branches.
  const busy = new Uint8Array(gw * gh);
  for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
    const a1 = [];
    for (let y = gy * block + 1; y < Math.min(H - 1, (gy + 1) * block); y += 2) for (let x = gx * block + 1; x < Math.min(W - 1, (gx + 1) * block); x += 2) a1.push(sm[y * W + x]);
    if (a1.length < 9) continue;
    a1.sort((x, y) => x - y); const med = a1[a1.length >> 1];
    // count only DARK outliers: a bright star (even Sirius with its halo) makes none; branches and roofs do
    let far = 0; for (const v of a1) if (v < med - 5 * sigmaS) far++;
    busy[gy * gw + gx] = bMadS[gy * gw + gx] > 2 * sigmaS || far > 0.015 * a1.length ? 1 : 0;
  }
  const textured = (x, y) => busy[Math.min(gh - 1, (y / block) | 0) * gw + Math.min(gw - 1, (x / block) | 0)] === 1;
  const T = k * sigmaS;
  const cands = [];
  for (let y = border; y < H - border; y++) for (let x = border; x < W - border; x++) {
    const i = y * W + x; const v = sm[i];
    if (v <= T) continue;
    let isMax = true;
    for (let dy = -2; dy <= 2 && isMax; dy++) for (let dx = -2; dx <= 2; dx++) {
      if (!dx && !dy) continue; const u = sm[i + dy * W + dx];
      if (u > v || (u === v && (dy < 0 || (dy === 0 && dx < 0)))) { isMax = false; break; }
    }
    if (isMax && !(exclude && exclude(x, y)) && !textured(x, y)) cands.push({ x, y, v });
  }
  const out = [];
  for (const c of cands) {
    // reject single hot pixels: a real (optically blurred) star also lights its neighbours
    let p1 = -Infinity, p2 = -Infinity;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const r = res[(c.y + dy) * W + c.x + dx];
      if (r > p1) { p2 = p1; p1 = r; } else if (r > p2) p2 = r;
    }
    if (p2 < Math.max(2 * sigma, 0.2 * p1)) continue;
    // reject extended blobs (lamps, lit clouds, the Moon's glare): measure the *core* — pixels above
    // half the peak — not the halo, so bright stars with big glows are kept.
    let peak0 = -Infinity;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) peak0 = Math.max(peak0, res[(c.y + dy) * W + c.x + dx]);
    const half = Math.max(T, 0.5 * peak0); let core = 0;
    for (let dy = -15; dy <= 15; dy++) {
      const yy = c.y + dy; if (yy < 0 || yy >= H) continue;
      for (let dx = -15; dx <= 15; dx++) { const xx = c.x + dx; if (xx >= 0 && xx < W && sm[yy * W + xx] > half) core++; }
    }
    if (core > maxCorePx) continue;
    // centroid over the pixels above half-peak within r=4 (robust for saturated, flat-topped stars)
    let sx = 0, sy = 0, sf = 0, peak = -Infinity;
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const yy = c.y + dy, xx = c.x + dx; if (yy < 0 || yy >= H || xx < 0 || xx >= W) continue;
      const r = res[yy * W + xx]; if (r > peak) peak = r;
      const w = r - Math.max(sigma, 0.3 * peak0); if (w > 0) { sx += w * xx; sy += w * yy; sf += w; }
    }
    if (sf <= 0) continue;
    // aperture photometry: flux within r = 7 above the *local* sky (median of an r = 10..14 ring).
    // A star stands out of its ring; a lumpy nebula or Milky Way cloud mostly doesn't.
    const ring = [];
    for (let dy = -14; dy <= 14; dy++) for (let dx = -14; dx <= 14; dx++) {
      const d2 = dx * dx + dy * dy; const yy = c.y + dy, xx = c.x + dx;
      if (d2 >= 100 && d2 <= 196 && yy >= 0 && yy < H && xx >= 0 && xx < W) ring.push(res[yy * W + xx]);
    }
    ring.sort((a, b) => a - b); const local = ring.length ? ring[ring.length >> 1] : 0;
    // a star sits in smooth sky: a gap between dark branches has dark pixels all around it
    if (ring.length && local - ring[Math.floor(0.05 * ring.length)] > 4 * sigma) continue;
    let flux = 0;
    for (let dy = -7; dy <= 7; dy++) for (let dx = -7; dx <= 7; dx++) {
      const yy = c.y + dy, xx = c.x + dx; if (yy >= 0 && yy < H && xx >= 0 && xx < W && dx * dx + dy * dy <= 49) flux += res[yy * W + xx] - local;
    }
    if (peak - local < k * sigmaS) continue;            // not significant above its own surroundings
    out.push({ x: sx / sf, y: sy / sf, flux, peak: peak - local, snr: c.v / sigmaS });
  }
  out.sort((a, b) => b.flux - a.flux);
  const kept = [];
  for (const s of out) {
    if (kept.some((k2) => { const d2 = (k2.x - s.x) ** 2 + (k2.y - s.y) ** 2; return d2 < 36 || (d2 < 400 && s.flux < 0.5 * k2.flux); })) continue;
    kept.push(s); if (kept.length >= maxStars) break;
  }
  return kept;
}

/** RGBA (canvas ImageData) -> luminance Float32Array image. */
export function luminance(rgba, width, height) {
  const data = new Float32Array(width * height);
  for (let i = 0, j = 0; i < data.length; i++, j += 4) data[i] = 0.2126 * rgba[j] + 0.7152 * rgba[j + 1] + 0.0722 * rgba[j + 2];
  return { data, width, height };
}
