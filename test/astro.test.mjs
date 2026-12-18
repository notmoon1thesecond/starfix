import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as A from '../web/vendor/astronomy.js';
import { Sky, loadCatalog, raDecFromUnit, refract, exifTimeToMs } from '../web/lib/astro.js';
import { angle, dot, R2D } from '../web/lib/linalg.js';

const catalog = loadCatalog(JSON.parse(readFileSync(new URL('../web/data/stars.json', import.meta.url))));
const T = Date.UTC(2026, 11, 18, 4, 30, 0);
const arcsec = (rad) => rad * R2D * 3600;

test('catalog: Arcturus present with Hipparcos proper motion', () => {
  const arc = catalog.find((s) => s.name === 'Arcturus');
  assert.ok(arc && Math.abs(arc.pmra + 1093.45) < 0.1 && Math.abs(arc.mag + 0.05) < 0.02);
  assert.ok(catalog.length > 4500);
});

test('apparent place matches astronomy-engine (aberration + precession + nutation) to < 2"', () => {
  const sky = new Sky(T);
  const obs = new A.Observer(0, 0, 0);
  for (const name of ['Sirius', 'Polaris', 'Vega', 'Canopus', 'Betelgeuse']) {
    const s = { ...catalog.find((c) => c.name === name), pmra: 0, pmdec: 0 };
    A.DefineStar(A.Body.Star1, s.ra / 15, s.dec, 1000);
    const eq = A.Equator(A.Body.Star1, sky.time, obs, true, true);
    const ref = [eq.vec.x, eq.vec.y, eq.vec.z].map((v, _, a) => v / Math.hypot(...a));
    const err = arcsec(angle(sky.star(s), ref));
    assert.ok(err < 2, `${name}: ${err.toFixed(2)}"`);
  }
});

test('zenith vector is at altitude 90 for astronomy-engine Horizon, and round-trips lat/lon', () => {
  const sky = new Sky(T);
  for (const [lat, lon] of [[40.7, -74.0], [-33.9, 151.2], [64.1, -21.9], [0.1, 179.9]]) {
    const z = sky.zenith(lat, lon);
    const { ra, dec } = raDecFromUnit(z);
    const hor = A.Horizon(sky.time, new A.Observer(lat, lon, 0), ra / 15, dec, null);
    assert.ok(Math.abs(hor.altitude - 90) < 1 / 3600, `alt ${hor.altitude}`);
    const back = sky.latLonFromZenith(z);
    assert.ok(Math.abs(back.lat - lat) < 1e-9 && Math.abs(back.lon - lon) < 1e-9);
  }
});

test('refraction lifts a 45° star by ~1 arcmin toward the zenith and leaves the zenith alone', () => {
  const sky = new Sky(T); const z = sky.zenith(40, -75);
  const v = [0.7071, 0, 0.7071]; // arbitrary; build a 45° altitude vector from z
  const e = [z[1], -z[0], 0].map((c, _, a) => c / Math.hypot(...a));
  const s = z.map((c, i) => Math.SQRT1_2 * c + Math.SQRT1_2 * e[i]);
  const r = refract(s, z);
  const lift = (Math.asin(dot(r, z)) - Math.asin(dot(s, z))) * R2D * 60;
  assert.ok(lift > 0.9 && lift < 1.1, `lift ${lift}'`);
  assert.ok(angle(refract(z, z), z) < 1e-12);
  void v;
});

test('EXIF time parsing with offset, subseconds and fallback', () => {
  assert.equal(exifTimeToMs('2026:12:18 21:03:05', '250', '-05:00'), Date.UTC(2026, 11, 19, 2, 3, 5, 250));
  assert.equal(exifTimeToMs('2026:12:18 21:03:05', null, null, 60), Date.UTC(2026, 11, 18, 20, 3, 5));
  assert.equal(exifTimeToMs('2026:12:18 21:03:05', null, null), null);
  assert.equal(exifTimeToMs('garbage', null, '+00:00'), null);
});
