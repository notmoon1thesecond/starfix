// Backyard photos: bare trees along the bottom of the frame, town glow, lit twigs. The gaps between
// branches look like stars to a naive detector (on the first real iPhone photos ~all of the 120
// brightest "stars" were tree gaps and roof edges). The detector must keep to open sky.
import test from 'node:test';
import assert from 'node:assert/strict';
import { solveImage } from '../web/lib/pipeline.js';
import { focalFromFovDiag, makeCamera, skyToPixel } from '../web/lib/plate.js';
import { normalize, cross, transpose, dot, D2R } from '../web/lib/linalg.js';
import { catalog, renderSky, Sky, skyEntries } from './sim.mjs';

const W = 1512, H = 2016, F = focalFromFovDiag(W, H, 75);

for (const seed of [3, 7]) {
  test(`trees in the frame (seed ${seed}): detections stay in open sky and the photo solves`, (t) => {
    const time = Date.UTC(2026, 11, 19, 5, 14); const sky = new Sky(time); const z = sky.zenith(41.3, -72.9);
    // portrait, aimed 40° up toward the south-east, horizon (and trees) at the bottom
    const e = normalize(cross([0, 0, 1], z)), n = cross(z, e); const az = 135 * D2R, el = 40 * D2R;
    const h = e.map((v, k) => Math.cos(az) * n[k] + Math.sin(az) * v);
    const bore = normalize(h.map((v, k) => Math.cos(el) * v + Math.sin(el) * z[k]));
    const down = normalize(z.map((v, k) => -(v - dot(z, bore) * bore[k])));
    const cam = makeCamera({ width: W, height: H, f: F, k1: 0.01, R: transpose([cross(down, bore), down, bore]) });
    const { img, truth } = renderSky(cam, skyEntries(sky, catalog, 5.5), { seed: 4, zenith: z, bg: 60, noise: 6, magLimit: 4.5, trees: { seed } });
    const { dets, plate } = solveImage(img, catalog, { timeMs: time, fGuess: F * 1.03 });
    const real = dets.filter((d) => truth.some((s) => Math.hypot(s.u - d.x, s.v - d.y) < 3)).length;
    t.diagnostic(`${dets.length} detections, ${real} real stars, solve: ${plate.ok ? `${plate.nMatch} matched` : plate.reason}`);
    assert.ok(plate.ok, plate.reason);
    assert.ok(real >= 0.75 * dets.length, `only ${real}/${dets.length} detections are stars`);
  });
}
