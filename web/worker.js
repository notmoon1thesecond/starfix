// Heavy lifting off the UI thread: star detection, plate solving, position fit, demo synthesis.
import { loadCatalog, Sky } from './lib/astro.js';
import { solveImage, solveSession } from './lib/pipeline.js';
import { skyEntries } from './lib/plate.js';
import { demoSession } from './lib/sim.js';

let catalogP = null;
const getCatalog = () => (catalogP ??= fetch(new URL('./data/stars.json', import.meta.url)).then((r) => r.json()).then(loadCatalog));

/** RGBA -> luminance with b×b binning (sums keep faint-star signal; 12 MP -> 3 MP). */
function binnedLuminance(rgba, w, h, b) {
  const W = Math.floor(w / b), H = Math.floor(h / b); const out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let s = 0;
    for (let dy = 0; dy < b; dy++) for (let dx = 0; dx < b; dx++) {
      const j = ((y * b + dy) * w + (x * b + dx)) * 4;
      s += 0.2126 * rgba[j] + 0.7152 * rgba[j + 1] + 0.0722 * rgba[j + 2];
    }
    out[y * W + x] = s / (b * b);
  }
  return { data: out, width: W, height: H };
}

const camOut = (cam) => ({ R: cam.R, f: cam.f, k1: cam.k1, mirrored: cam.mirrored, width: cam.width, height: cam.height, cx: cam.cx, cy: cam.cy });
function plateOut(plate, dets, bin) {
  return {
    ok: plate.ok, reason: plate.reason, nMatch: plate.nMatch, rmsPx: plate.rmsPx, rmsArcsec: plate.rmsArcsec, fovDeg: plate.fovDeg,
    ms: plate.ms, cam: plate.cam ? camOut(plate.cam) : null, bin, moon: plate.moon ?? null,
    matches: (plate.matches ?? []).map((m) => ({ x: m.x, y: m.y, v: m.v, name: m.name, mag: m.mag, planet: m.planet })),
    dets: dets.slice(0, 80).map((d) => ({ x: d.x, y: d.y })),
  };
}

async function solveOne({ img, timeMs, fGuess }) {
  const catalog = await getCatalog();
  const { dets, plate } = solveImage(img, catalog, { timeMs, fGuess });
  return { dets, plate };
}

self.onmessage = async ({ data: msg }) => {
  const reply = (body) => self.postMessage({ id: msg.id, ...body });
  try {
    if (msg.type === 'solve') {
      const b = Math.max(1, Math.round(Math.max(msg.width, msg.height) / 2100));
      const img = binnedLuminance(new Uint8ClampedArray(msg.rgba), msg.width, msg.height, b);
      const fGuess = msg.fGuess ? msg.fGuess / b : undefined;
      const { dets, plate } = await solveOne({ img, timeMs: msg.timeMs, fGuess });
      reply({ ok: true, plate: plateOut(plate, dets, b), gastDeg: new Sky(msg.timeMs).gastDeg });
    } else if (msg.type === 'locate') {
      const shots = msg.shots.map((s) => ({ plate: { ...s.plate, cam: s.plate.cam }, sky: new Sky(s.timeMs), up: s.up, upStdRad: s.upStdRad }));
      reply({ ok: true, fix: solveSession(shots, { camera: msg.camera ?? 'front' }) });
    } else if (msg.type === 'demo') {
      const catalog = await getCatalog();
      const shots = demoSession((sky) => skyEntries(sky, catalog, 5.5), msg.options);
      // send each synthetic photo back as 8-bit grey RGBA so the UI treats it like a real photo
      const out = shots.map((s) => {
        const { data, width, height } = s.img; const rgba = new Uint8ClampedArray(width * height * 4);
        for (let i = 0; i < data.length; i++) { const v = data[i]; rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = v; rgba[i * 4 + 3] = 255; }
        return { rgba: rgba.buffer, width, height, timeMs: s.timeMs, up: s.up, upStdRad: s.upStdRad, fGuess: s.fGuess };
      });
      self.postMessage({ id: msg.id, ok: true, shots: out }, out.map((s) => s.rgba));
    }
  } catch (e) {
    reply({ ok: false, error: String(e?.stack ?? e) });
  }
};
