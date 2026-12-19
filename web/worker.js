// Heavy lifting off the UI thread: star detection, plate solving, position fit, demo synthesis.
import { loadCatalog, Sky } from './lib/astro.js';
import { solveImage, solveSession } from './lib/pipeline.js';
import { skyEntries } from './lib/plate.js';
import { demoSession } from './lib/sim.js';
import { parseTLE } from './lib/sats.js';

let catalogP = null;
const getCatalog = () => (catalogP ??= fetch(new URL('./data/stars.json', import.meta.url)).then((r) => r.json()).then(loadCatalog));

// ---- satellite elements: downloaded from CelesTrak while online, kept in Cache Storage for the field ----
const SAT_CACHE = 'starfix-sats';
const satKey = (g) => new URL(`./satellites-${g}.tle`, import.meta.url).href;
const CELESTRAK = (g) => `https://celestrak.org/NORAD/elements/gp.php?GROUP=${g}&FORMAT=tle`;
const SAT_GROUPS = ['visual', 'active'];          // the bright list (incl. rocket bodies) + every working satellite
let satMemo = { key: null, sats: [] };
/** Each group is stored separately, so one failed download never throws away the other. */
async function satStore() {
  const cache = await caches.open(SAT_CACHE); const parts = [];
  for (const g of SAT_GROUPS) {
    const res = await cache.match(satKey(g));
    if (res) parts.push({ group: g, text: await res.text(), fetchedAt: Number(res.headers.get('x-fetched-at')) || 0 });
  }
  if (!parts.length) return null;
  return { text: parts.map((p) => p.text).join('\n'), fetchedAt: Math.min(...parts.map((p) => p.fetchedAt)), key: parts.map((p) => p.fetchedAt).join(',') };
}
function satSummary(sats, fetchedAt) {
  const epochs = sats.map((s) => s.epochMs).sort((a, b) => a - b);
  return { count: sats.length, fetchedAt, medianEpochMs: epochs.length ? epochs[epochs.length >> 1] : null };
}
async function getSats(source) {
  if (source === 'demo') {
    if (satMemo.key !== 'demo') satMemo = { key: 'demo', sats: parseTLE(await (await fetch(new URL('./data/sats-demo.tle', import.meta.url))).text()) };
    return satMemo.sats;
  }
  const st = await satStore(); if (!st) return [];
  if (satMemo.key !== st.key) satMemo = { key: st.key, sats: parseTLE(st.text) };
  return satMemo.sats;
}
async function satUpdate() {
  const cache = await caches.open(SAT_CACHE); const errors = [];
  for (const g of SAT_GROUPS) {
    try {
      const r = await fetch(CELESTRAK(g), { cache: 'no-store' });
      if (r.status === 403) throw new Error('CelesTrak allows one download every 2 hours — try again later');
      if (!r.ok) throw new Error(`CelesTrak answered ${r.status}`);
      const text = await r.text(); const n = parseTLE(text).length;
      // CelesTrak sends a short notice instead of data when asked again too soon: keep what we have
      if (n < 20) throw new Error(`no usable data (${text.slice(0, 80).trim()})`);
      await cache.put(satKey(g), new Response(text, { headers: { 'content-type': 'text/plain', 'x-fetched-at': String(Date.now()) } }));
    } catch (e) { errors.push(`${g}: ${e.message}`); }
  }
  const st = await satStore();
  if (errors.length === SAT_GROUPS.length) throw new Error(errors[0].replace(/^\w+: /, ''));
  return { ...satSummary(await getSats('live'), st.fetchedAt), partial: errors.length ? errors.join('; ') : null };
}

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
    streaks: (plate.streaks ?? []).map((t) => ({ pts: t.pts, ends: t.ends, len: t.len, width: t.width })),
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
      const shots = msg.shots.map((s) => ({ plate: { ...s.plate, cam: s.plate.cam }, sky: new Sky(s.timeMs), up: s.up, upStdRad: s.upStdRad, expMs: s.expMs ?? null }));
      const sats = await getSats(msg.satSource);
      reply({ ok: true, fix: solveSession(shots, { camera: msg.camera ?? 'front', sats }), satCount: sats.length });
    } else if (msg.type === 'satStatus') {
      const st = await satStore();
      reply({ ok: true, status: st ? satSummary(await getSats('live'), st.fetchedAt) : null });
    } else if (msg.type === 'satUpdate') {
      reply({ ok: true, status: await satUpdate() });
    } else if (msg.type === 'demo') {
      const catalog = await getCatalog();
      const sats = msg.options?.satellites ? await getSats('demo') : null;
      const shots = demoSession((sky) => skyEntries(sky, catalog, 5.5), { ...msg.options, sats });
      // send each synthetic photo back as 8-bit grey RGBA so the UI treats it like a real photo
      const out = shots.map((s) => {
        const { data, width, height } = s.img; const rgba = new Uint8ClampedArray(width * height * 4);
        for (let i = 0; i < data.length; i++) { const v = data[i]; rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = v; rgba[i * 4 + 3] = 255; }
        return { rgba: rgba.buffer, width, height, timeMs: s.timeMs, expMs: s.expMs, trails: s.trails, up: s.up, upStdRad: s.upStdRad, fGuess: s.fGuess };
      });
      self.postMessage({ id: msg.id, ok: true, shots: out }, out.map((s) => s.rgba));
    }
  } catch (e) {
    reply({ ok: false, error: e?.message ?? String(e) });
  }
};
