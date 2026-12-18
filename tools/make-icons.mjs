// Render the app icon (red reticle on a star field) to PNGs with a tiny zero-dep PNG encoder.
import { writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
}
function png(size, px) {
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) { raw[y * (size * 3 + 1)] = 0; px.copy(raw, y * (size * 3 + 1) + 1, y * size * 3, (y + 1) * size * 3); }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const STARS = [[0.22, 0.28, 1.0], [0.74, 0.2, 0.8], [0.8, 0.7, 0.9], [0.3, 0.78, 0.7], [0.55, 0.38, 0.5], [0.15, 0.55, 0.45], [0.88, 0.45, 0.4], [0.62, 0.86, 0.45], [0.42, 0.15, 0.4]];
function draw(size) {
  const px = Buffer.alloc(size * size * 3);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = (x + 0.5) / size, v = (y + 0.5) / size; let r = 6, g = 0, b = 0;
    // stars
    for (const [sx, sy, m] of STARS) { const d = Math.hypot(u - sx, v - sy) * size; r += 255 * m * Math.exp(-(d * d) / (2 * (0.012 * size) ** 2)); g += 120 * m * Math.exp(-(d * d) / (2 * (0.008 * size) ** 2)); b += 90 * m * Math.exp(-(d * d) / (2 * (0.006 * size) ** 2)); }
    // reticle: ring + cross hairs around the centre ("the zenith")
    const d = Math.hypot(u - 0.5, v - 0.5); const w = 0.018;
    const ring = Math.exp(-(((d - 0.2) / w) ** 2)); const hair = (Math.abs(u - 0.5) < w * 0.6 && Math.abs(v - 0.5) > 0.27 && Math.abs(v - 0.5) < 0.4) || (Math.abs(v - 0.5) < w * 0.6 && Math.abs(u - 0.5) > 0.27 && Math.abs(u - 0.5) < 0.4) ? 1 : 0;
    const dot = Math.exp(-((d / 0.03) ** 2));
    const red = Math.max(ring, hair, dot);
    r = Math.max(r, 255 * red); g = Math.max(g, 59 * red); b = Math.max(b, 47 * red);
    const i = (y * size + x) * 3; px[i] = Math.min(255, r); px[i + 1] = Math.min(255, g); px[i + 2] = Math.min(255, b);
  }
  return png(size, px);
}
const dir = new URL('../web/icons/', import.meta.url); mkdirSync(dir, { recursive: true });
for (const s of [180, 192, 512]) writeFileSync(new URL(`icon-${s}.png`, dir), draw(s));
console.log('icons written');
