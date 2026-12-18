// Sky geometry: apparent star directions "of date" and the zenith <-> (lat, lon) link.
//
// Frame used everywhere: EQD = true equator & equinox of date, geocentric, including annual
// aberration. In EQD the zenith of an observer at astronomical latitude φ, east longitude λ is
//   z = (cos φ cos θ, cos φ sin θ, sin φ),  θ = GAST + λ   (GAST = Greenwich apparent sidereal time)
// so finding the zenith among the stars *is* finding your position.
import * as A from '../vendor/astronomy.js';
import { D2R, R2D, dot, normalize, scale, add, sub } from './linalg.js';

const C_AU_PER_DAY = 173.1446326846693;
export const PLANETS = ['Venus', 'Jupiter', 'Mars', 'Saturn', 'Mercury'];

export const unitFromRaDec = (raDeg, decDeg) => {
  const a = raDeg * D2R, d = decDeg * D2R;
  return [Math.cos(d) * Math.cos(a), Math.cos(d) * Math.sin(a), Math.sin(d)];
};
export const raDecFromUnit = (v) => {
  let ra = Math.atan2(v[1], v[0]) * R2D; if (ra < 0) ra += 360;
  return { ra, dec: Math.asin(Math.max(-1, Math.min(1, v[2]))) * R2D };
};
export const wrap180 = (deg) => ((((deg + 180) % 360) + 360) % 360) - 180;

/** Parse web/data/stars.json into [{hip, ra, dec, pmra, pmdec, mag, name}] (J2000, mas/yr). */
export function loadCatalog(json) {
  return json.rows.map(([hip, ra, dec, pmra, pmdec, mag]) => ({ hip, ra, dec, pmra, pmdec, mag, name: json.names[hip] }));
}

/** Everything about the sky at one instant. */
export class Sky {
  constructor(timeMs) {
    this.timeMs = timeMs;
    this.time = A.MakeTime(new Date(timeMs));
    this.rot = A.Rotation_EQJ_EQD(this.time);
    const e = A.BaryState(A.Body.Earth, this.time);           // EQJ, AU/day
    this.beta = [e.vx / C_AU_PER_DAY, e.vy / C_AU_PER_DAY, e.vz / C_AU_PER_DAY];
    this.gastDeg = A.SiderealTime(this.time) * 15;
    this.years = this.time.tt / 365.25;                        // since J2000.0
  }
  eqjToEqd(v) { const r = A.RotateVector(this.rot, new A.Vector(v[0], v[1], v[2], this.time)); return [r.x, r.y, r.z]; }
  /** Apparent EQD unit vector of a catalog star: proper motion -> annual aberration -> precession+nutation. */
  star(s) {
    const cd = Math.cos(s.dec * D2R);
    const ra = s.ra + (s.pmra / 3.6e6) * this.years / Math.max(cd, 1e-6);
    const dec = s.dec + (s.pmdec / 3.6e6) * this.years;
    const u = unitFromRaDec(ra, dec);
    return this.eqjToEqd(normalize(add(u, this.beta)));        // first-order aberration (error ~1 mas)
  }
  /** Bright planets as pseudo-stars (geocentric apparent), so they don't break pattern matching. */
  planets() {
    return PLANETS.map((name) => {
      const g = A.GeoVector(A.Body[name], this.time, true);
      return { name, planet: true, mag: A.Illumination(A.Body[name], this.time).mag, v: this.eqjToEqd(normalize([g.x, g.y, g.z])) };
    });
  }
  /**
   * The Moon is NOT used as a reference point: it is close enough that where you see it shifts by up
   * to ~1° with your position on Earth (parallax). Instead it is masked out of the star matching, and
   * reported. v = geocentric direction; at(lat, lon) = where it really appears from that spot.
   */
  moon() {
    const g = A.GeoMoon(this.time); const distKm = Math.hypot(g.x, g.y, g.z) * 149597870.7;
    const illum = A.Illumination(A.Body.Moon, this.time).phase_fraction;
    return {
      v: this.eqjToEqd(normalize([g.x, g.y, g.z])), illum,
      radiusDeg: Math.asin(1737.4 / distKm) * R2D,
      at: (lat, lon) => {
        const obs = new A.Observer(lat, lon, 0);
        const eq = A.Equator(A.Body.Moon, this.time, obs, true, true);
        const hor = A.Horizon(this.time, obs, eq.ra, eq.dec, 'normal');
        return { v: normalize([eq.vec.x, eq.vec.y, eq.vec.z]), altDeg: hor.altitude, azDeg: hor.azimuth };
      },
    };
  }
  zenith(latDeg, lonDeg) {
    const th = (this.gastDeg + lonDeg) * D2R, ph = latDeg * D2R;
    return [Math.cos(ph) * Math.cos(th), Math.cos(ph) * Math.sin(th), Math.sin(ph)];
  }
  latLonFromZenith(z) {
    const { ra, dec } = raDecFromUnit(z);
    return { lat: dec, lon: wrap180(ra - this.gastDeg) };
  }
}

/** Atmospheric refraction: lift a true direction v toward zenith z by the standard-atmosphere amount. */
export function refract(v, z) {
  const c = dot(v, z); const altDeg = Math.asin(Math.max(-1, Math.min(1, c))) * R2D;
  const rDeg = A.Refraction('normal', altDeg);
  if (!(rDeg > 0)) return v;
  const w = sub(z, scale(v, c)); const wn = Math.hypot(...w);
  if (wn < 1e-12) return v;
  const r = rDeg * D2R;
  return add(scale(v, Math.cos(r)), scale(w, Math.sin(r) / wn));
}

/** Parse EXIF date strings ("YYYY:MM:DD HH:MM:SS", subsec "123", offset "-05:00") to UTC ms. */
export function exifTimeToMs(dateTimeOriginal, subSec, offset, fallbackOffsetMin = null) {
  const m = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(String(dateTimeOriginal ?? ''));
  if (!m) return null;
  let ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  if (subSec != null && /^\d+$/.test(String(subSec))) ms += Number(`0.${subSec}`) * 1000;
  let offMin = fallbackOffsetMin;
  const o = /^([+-])(\d{2}):?(\d{2})$/.exec(String(offset ?? ''));
  if (o) offMin = (o[1] === '-' ? -1 : 1) * (+o[2] * 60 + +o[3]);
  if (offMin == null) return null;
  return ms - offMin * 60000;
}
