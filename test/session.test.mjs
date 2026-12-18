import test from 'node:test';
import assert from 'node:assert/strict';
import { tiltStats, pairShots, formatLatLon } from '../web/lib/session.js';
import { rng } from '../web/lib/linalg.js';

test('tiltStats: still phone, slightly tilted, iOS-style negative z', () => {
  const r = rng(3); const g = 9.81; const tilt = 3 * Math.PI / 180;
  const samples = Array.from({ length: 240 }, () => [g * Math.sin(tilt) + 0.01 * r.normal(), 0.01 * r.normal(), -g * Math.cos(tilt) + 0.01 * r.normal()]);
  const s = tiltStats(samples);
  assert.ok(Math.abs(s.tiltDeg - 3) < 0.05, `${s.tiltDeg}`);
  assert.equal(s.moving, false);
  assert.ok(s.jitterDeg < 0.2 && s.stdErrRad < 1e-3);
});

test('tiltStats flags a phone that was moved', () => {
  const samples = Array.from({ length: 200 }, (_, i) => [3 * Math.sin(i / 5), 0, 9.81]);
  assert.equal(tiltStats(samples).moving, true);
});

test('pairShots pairs each photo with the nearest tilt reading, one-to-one', () => {
  const photos = [{ timeMs: 0 }, { timeMs: 100000 }, { timeMs: 200000 }];
  const tilts = [{ t: 15000 }, { t: 118000 }, { t: 900000 }, { t: 212000 }];
  const p = pairShots(photos, tilts);
  assert.deepEqual(p.map((x) => x.tilt.t), [15000, 118000, 212000]);
});

test('formatLatLon renders degrees/minutes/seconds with hemispheres', () => {
  assert.equal(formatLatLon(41.30833, -72.92794).text, '41°18′30″ N  72°55′41″ W');
  assert.equal(formatLatLon(-33.8688, 151.2093).text, '33°52′08″ S  151°12′33″ E');
  assert.equal(formatLatLon(10.99999, 0).text, '11°00′00″ N  0°00′00″ E');
});
