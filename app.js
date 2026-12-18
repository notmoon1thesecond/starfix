// Starfix UI: record tilt readings, import star photos, compute a position — all offline.
import exifr from './vendor/exifr.js';
import { exifTimeToMs } from './lib/astro.js';
import { kmBetween } from './lib/locate.js';
import { pairShots, formatLatLon, tiltStats } from './lib/session.js';

const $ = (id) => document.getElementById(id);
const STORE = 'starfix.session.v1';

// ---------- state ----------
const state = load() ?? { tilts: [], photos: [], fix: null, gps: null };
function load() { try { return JSON.parse(localStorage.getItem(STORE)); } catch { return null; } }
function save() {
  // photos keep only their small solved summary (no pixels) so storage stays tiny
  const photos = state.photos.map(({ thumb, ...p }) => p);
  localStorage.setItem(STORE, JSON.stringify({ ...state, photos }));
}

// ---------- worker ----------
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
let seq = 0; const pending = new Map();
worker.onmessage = ({ data }) => { const p = pending.get(data.id); if (!p) return; pending.delete(data.id); data.ok ? p.res(data) : p.rej(new Error(data.error)); };
const call = (msg, transfer = []) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); worker.postMessage({ ...msg, id }, transfer); });

// ---------- offline status ----------
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').then(() => navigator.serviceWorker.ready).then(() => { $('offline').textContent = 'works offline'; })
    .catch(() => { $('offline').textContent = 'online only'; });
} else $('offline').textContent = 'online only';

// ---------- 1. tilt readings ----------
async function motionPermission() {
  if (typeof DeviceMotionEvent === 'undefined') throw new Error('This device has no motion sensor (use a phone, or try the demo).');
  if (typeof DeviceMotionEvent.requestPermission === 'function') {
    const r = await DeviceMotionEvent.requestPermission();
    if (r !== 'granted') throw new Error('Motion access was denied. Allow it in Settings → Safari → Motion & Orientation Access.');
  }
}
function recordMotion(settleMs = 1200, recordMs = 4000) {
  return new Promise((resolve, reject) => {
    const samples = []; const t0 = performance.now();
    const onMotion = (e) => {
      const g = e.accelerationIncludingGravity; if (!g || g.x == null) return;
      if (performance.now() - t0 > settleMs) samples.push([g.x, g.y, g.z]);
    };
    window.addEventListener('devicemotion', onMotion);
    const tick = setInterval(() => {
      const el = performance.now() - t0;
      setStatus(el < settleMs ? 'Hands off… settling' : `Recording ${Math.min(100, Math.round(((el - settleMs) / recordMs) * 100))}%`);
    }, 150);
    setTimeout(() => {
      window.removeEventListener('devicemotion', onMotion); clearInterval(tick);
      samples.length < 20 ? reject(new Error('No motion data arrived. Is motion access allowed?')) : resolve(samples);
    }, settleMs + recordMs);
  });
}
function setStatus(text, cls = '') { const el = $('tiltStatus'); el.textContent = text; el.className = `status ${cls}`; }

$('recordTilt').addEventListener('click', async () => {
  const btn = $('recordTilt'); btn.disabled = true;
  try {
    await motionPermission();
    const samples = await recordMotion();
    const st = tiltStats(samples);
    if (st.moving) { setStatus(`The phone moved (jitter ${st.jitterDeg.toFixed(3)}°). Let it rest and record again.`, 'bad'); return; }
    if (st.tiltDeg > 25) setStatus(`Saved — but the phone is tilted ${st.tiltDeg.toFixed(0)}°. Flat is best.`, 'warn');
    else setStatus(`Saved. Now turn the phone ~70° and take the next photo.`);
    state.tilts.push({ t: Date.now(), up: st.mean, upStdRad: st.stdErrRad, jitterDeg: st.jitterDeg, tiltDeg: st.tiltDeg, n: samples.length });
    save(); render();
  } catch (e) { setStatus(e.message, 'bad'); }
  finally { btn.disabled = false; }
});

// ---------- 2. photos ----------
$('photoInput').addEventListener('change', async (ev) => {
  const files = [...ev.target.files]; ev.target.value = '';
  for (const file of files) await addPhoto(file);
});

async function readExif(file) {
  try {
    const x = await exifr.parse(file, { reviveValues: false, translateValues: false, mergeOutput: true });
    return x ?? {};
  } catch { return {}; }
}

async function addPhoto(file) {
  const id = `${file.name}-${file.size}-${file.lastModified}`;
  if (state.photos.some((p) => p.id === id)) return;
  const exif = await readExif(file);
  let timeMs = exifTimeToMs(exif.DateTimeOriginal, exif.SubSecTimeOriginal, exif.OffsetTimeOriginal);
  let timeNote = '';
  if (timeMs == null) {
    const guessOffset = -new Date(file.lastModified).getTimezoneOffset();
    timeMs = exifTimeToMs(exif.DateTimeOriginal, exif.SubSecTimeOriginal, null, guessOffset);
    timeNote = timeMs != null ? 'time zone assumed from this phone' : '';
  }
  if (timeMs == null) { timeMs = file.lastModified; timeNote = 'no EXIF time — using file time (less accurate)'; }
  if (typeof exif.ExposureTime === 'number' && exif.ExposureTime > 0.2) timeMs += (exif.ExposureTime * 1000) / 2; // mid-exposure
  const bmp = await createImageBitmap(file);
  const f35 = Number(exif.FocalLengthIn35mmFormat) || null;
  const fGuess = f35 ? (f35 * Math.hypot(bmp.width, bmp.height)) / 43.267 : null;
  await solvePhoto({ id, name: file.name, timeMs, timeNote, fGuess, lens: exif.LensModel ?? '' }, bmp);
}

async function solvePhoto(meta, bmp, rgbaBuffer = null) {
  const photo = { ...meta, status: 'solving', width: bmp.width, height: bmp.height };
  photo.thumb = makeThumb(bmp); state.photos.push(photo); render();
  try {
    let buffer = rgbaBuffer;
    if (!buffer) {
      const c = new OffscreenCanvas(bmp.width, bmp.height); const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(bmp, 0, 0); buffer = ctx.getImageData(0, 0, bmp.width, bmp.height).data.buffer;
    }
    const r = await call({ type: 'solve', rgba: buffer, width: bmp.width, height: bmp.height, timeMs: meta.timeMs, fGuess: meta.fGuess }, [buffer]);
    Object.assign(photo, { status: r.plate.ok ? 'solved' : 'failed', plate: r.plate, gastDeg: r.gastDeg });
    drawOverlay(photo);
  } catch (e) { Object.assign(photo, { status: 'failed', plate: { ok: false, reason: e.message } }); }
  save(); render();
}

function makeThumb(bmp) {
  const w = 336, h = Math.round((bmp.height / bmp.width) * w);
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d'); ctx.filter = 'grayscale(1) contrast(1.6) brightness(1.4)'; ctx.drawImage(bmp, 0, 0, w, h);
  return c;
}
function drawOverlay(photo) {
  if (!photo.thumb || !photo.plate?.matches) return;
  const c = photo.thumb, ctx = c.getContext('2d'); const s = (c.width / photo.width) * (photo.plate.bin ?? 1);
  ctx.filter = 'none'; ctx.strokeStyle = '#ff3b2f'; ctx.fillStyle = '#ff6a5c'; ctx.lineWidth = 1.5; ctx.font = '11px system-ui';
  for (const m of photo.plate.matches) {
    ctx.beginPath(); ctx.arc(m.x * s, m.y * s, 5, 0, Math.PI * 2); ctx.stroke();
    if (m.name && m.mag < 2.6) ctx.fillText(m.name, m.x * s + 7, m.y * s + 4);
  }
}

// ---------- 3. compute ----------
$('compute').addEventListener('click', async () => {
  const pairs = pairShots(state.photos.filter((p) => p.status === 'solved'), state.tilts);
  if (pairs.length < 1) return;
  $('compute').disabled = true; $('result').innerHTML = '<p class="sub">Solving…</p>';
  try {
    const shots = pairs.map(({ photo, tilt }) => ({ plate: photo.plate, timeMs: photo.timeMs, up: tilt.up, upStdRad: tilt.upStdRad }));
    const r = await call({ type: 'locate', shots });
    state.fix = { ...r.fix, at: Date.now(), pairs: pairs.length };
    save(); render();
  } catch (e) { $('result').innerHTML = `<p class="warnbox">${escapeHtml(e.message)}</p>`; }
  finally { $('compute').disabled = false; }
});

function renderFix() {
  const f = state.fix; if (!f) return '';
  const ll = formatLatLon(f.lat, f.lon);
  const sig = f.sigmaKm.radius;
  const warn = [];
  if (f.nShots < 3) warn.push('Fewer than 3 shots: the tilt sensor error could not be calibrated out — expect tens of km error.');
  else if (!f.observable) warn.push(`The phone was only turned through ${f.rollSpreadDeg.toFixed(0)}° — turn it further between shots (aim for 180°+) so the sensor error can be separated.`);
  if (f.moon && f.moon.altDeg > 0 && f.moon.illum > 0.25) warn.push(`The Moon is up (${Math.round(f.moon.illum * 100)}% lit, ${f.moon.altDeg.toFixed(0)}° high). It washes out fainter stars — a moonless night gives more stars and a steadier fix.`);
  if (f.rmsArcmin > 10) warn.push(`Shots disagree by ${f.rmsArcmin.toFixed(0)}′ — a photo/tilt pairing may be wrong or the phone moved.`);
  const gps = state.gps;
  return `<div class="fix">
    <div class="coords">${ll.text}</div>
    <div class="sub">${f.lat.toFixed(4)}, ${f.lon.toFixed(4)} · ±${sig < 10 ? sig.toFixed(1) : sig.toFixed(0)} km (1σ) · ${f.usedShots} shots</div>
    ${warn.map((w) => `<div class="warnbox">${escapeHtml(w)}</div>`).join('')}
    <div class="kv">
      <span>Fit residual</span><b>${f.rmsArcmin.toFixed(2)}′ rms</b>
      <span>Sensor offset found</span><b>${f.offsetArcmin.map((v) => v.toFixed(1) + '′').join(', ')}</b>
      <span>Phone turned through</span><b>${f.rollSpreadDeg.toFixed(0)}°</b>
      <span>Single raw shot would say</span><b>${f.uncalibrated.lat.toFixed(3)}, ${f.uncalibrated.lon.toFixed(3)}</b>
      ${gps ? `<span>${gps.demo ? 'True position (demo)' : 'GPS (for comparison)'}</span><b>${gps.lat.toFixed(4)}, ${gps.lon.toFixed(4)}${gps.demo ? '' : ` ±${Math.round(gps.acc)} m`}</b>
      <span>Starfix error</span><b>${kmBetween(f, gps).toFixed(2)} km</b>
      <span>Raw single shot error</span><b>${kmBetween(f.uncalibrated, gps).toFixed(1)} km</b>` : ''}
    </div>
    <div class="row wrap"><button id="copy" class="ghost">Copy</button><button id="gps" class="ghost">Compare with GPS</button></div>
  </div>`;
}

// ---------- misc buttons ----------
$('reset').addEventListener('click', () => {
  if (!confirm('Start a new session? Tilt readings, photos and the fix will be cleared.')) return;
  state.tilts = []; state.photos = []; state.fix = null; state.gps = null; save(); render(); setStatus('');
});
$('export').addEventListener('click', () => {
  const photos = state.photos.map(({ thumb, plate, ...p }) => ({ ...p, plate: plate && { ok: plate.ok, reason: plate.reason, nMatch: plate.nMatch, rmsArcsec: plate.rmsArcsec, fovDeg: plate.fovDeg, R: plate.cam?.R, f: plate.cam?.f, k1: plate.cam?.k1, mirrored: plate.cam?.mirrored, stars: plate.matches?.map((m) => m.name).filter(Boolean) } }));
  const blob = new Blob([JSON.stringify({ app: 'starfix', exported: new Date().toISOString(), tilts: state.tilts, photos, fix: state.fix, gps: state.gps }, null, 2)], { type: 'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `starfix-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.json`; a.click();
});
$('result').addEventListener('click', (e) => {
  if (e.target.id === 'copy') navigator.clipboard?.writeText(`${state.fix.lat.toFixed(5)}, ${state.fix.lon.toFixed(5)}`);
  if (e.target.id === 'gps') navigator.geolocation?.getCurrentPosition(
    (p) => { state.gps = { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, t: p.timestamp }; save(); render(); },
    (err) => alert(`GPS unavailable: ${err.message}`), { enableHighAccuracy: true, timeout: 30000 });
});
$('demo').addEventListener('click', async () => {
  const btn = $('demo'); btn.disabled = true; btn.textContent = 'Simulating sky…';
  try {
    state.tilts = []; state.photos = []; state.fix = null; state.gps = null; render();
    const truth = { lat: 41.3083, lon: -72.9279 };            // a known spot to compare against
    const r = await call({ type: 'demo', options: { ...truth, t0: Date.now() - 6 * 60000 } });
    for (const [i, s] of r.shots.entries()) {
      state.tilts.push({ t: s.timeMs + 20000, up: s.up, upStdRad: s.upStdRad, jitterDeg: 0.002, tiltDeg: 2, n: 240, demo: true });
      const bmp = await createImageBitmap(new ImageData(new Uint8ClampedArray(s.rgba.slice(0)), s.width, s.height));
      await solvePhoto({ id: `demo-${i}`, name: `simulated-${i + 1}.png`, timeMs: s.timeMs, timeNote: 'simulated', fGuess: s.fGuess, demo: true }, bmp, s.rgba);
    }
    state.gps = { ...truth, acc: 0, t: Date.now(), demo: true };
    $('compute').click();
  } catch (e) { alert(e.message); }
  finally { btn.disabled = false; btn.textContent = 'Run demo (simulated sky)'; }
});

// ---------- render ----------
function render() {
  $('tiltCount').textContent = state.tilts.length;
  $('tiltList').innerHTML = state.tilts.map((t, i) => `<li><span><b>#${i + 1}</b> ${new Date(t.t).toLocaleTimeString()}</span>
    <span>tilt ${t.tiltDeg.toFixed(1)}° · jitter ${t.jitterDeg.toFixed(3)}°</span><button class="x" data-del-tilt="${i}" aria-label="delete">✕</button></li>`).join('');
  $('photoCount').textContent = state.photos.length;
  const list = $('photoList'); list.innerHTML = '';
  for (const [i, p] of state.photos.entries()) {
    const el = document.createElement('div'); el.className = 'photo';
    if (p.thumb) el.append(p.thumb); else el.append(Object.assign(document.createElement('div')));
    const info = document.createElement('div');
    const pl = p.plate;
    info.innerHTML = `<div><b>${escapeHtml(p.name)}</b> <button class="x" data-del-photo="${i}" aria-label="delete">✕</button></div>
      <div>${new Date(p.timeMs).toLocaleTimeString()}${p.timeNote ? ` · <span class="fail">${escapeHtml(p.timeNote)}</span>` : ''}</div>
      ${p.status === 'solving' ? '<div>Finding stars…</div><div class="bar"><i style="width:60%"></i></div>' : ''}
      ${p.status === 'solved' ? `<div class="ok">${pl.nMatch} stars matched · ${pl.rmsArcsec.toFixed(0)}″ fit · ${pl.fovDeg.toFixed(0)}° view${pl.cam?.mirrored ? ' · mirrored' : ''}${pl.moon?.inFrame ? ' · Moon in frame (masked)' : ''}</div>
        <div>${(pl.matches ?? []).filter((m) => m.name).slice(0, 4).map((m) => escapeHtml(m.name)).join(', ')}</div>` : ''}
      ${p.status === 'failed' ? `<div class="fail">${escapeHtml(pl?.reason ?? 'failed')}</div>` : ''}`;
    el.append(info); list.append(el);
  }
  const pairs = pairShots(state.photos.filter((p) => p.status === 'solved'), state.tilts);
  $('compute').disabled = pairs.length < 1;
  $('compute').textContent = pairs.length ? `Compute position (${pairs.length} shot${pairs.length > 1 ? 's' : ''})` : 'Compute position';
  $('result').innerHTML = renderFix();
}
document.addEventListener('click', (e) => {
  const t = e.target.dataset?.delTilt, p = e.target.dataset?.delPhoto;
  if (t != null) { state.tilts.splice(+t, 1); state.fix = null; save(); render(); }
  if (p != null) { state.photos.splice(+p, 1); state.fix = null; save(); render(); }
});
function escapeHtml(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

render();
window.starfix = { state, call }; // handy for debugging from the console
