// Small dense linear algebra: 3-vectors, 3x3 rotations, symmetric eigen, Horn attitude, Levenberg–Marquardt.
export const D2R = Math.PI / 180, R2D = 180 / Math.PI;

export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const norm = (a) => Math.hypot(a[0], a[1], a[2]);
export const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const normalize = (a) => scale(a, 1 / norm(a));
/** Angle between two vectors, radians (numerically stable at small angles). */
export const angle = (a, b) => Math.atan2(norm(cross(a, b)), dot(a, b));

// 3x3 matrices are arrays of 3 rows.
export const mulMV = (M, v) => [dot(M[0], v), dot(M[1], v), dot(M[2], v)];
export const transpose = (M) => [[M[0][0], M[1][0], M[2][0]], [M[0][1], M[1][1], M[2][1]], [M[0][2], M[1][2], M[2][2]]];
export const mulMM = (A, B) => { const Bt = transpose(B); return A.map((r) => Bt.map((c) => dot(r, c))); };
export const det3 = (a, b, c) => dot(a, cross(b, c));
export const identity = () => [[1, 0, 0], [0, 1, 0], [0, 0, 1]];

/** Rotation matrix for a right-handed rotation of `ang` radians about unit `axis`. */
export function axisAngle(axis, ang) {
  const [x, y, z] = normalize(axis); const c = Math.cos(ang), s = Math.sin(ang), t = 1 - c;
  return [[t * x * x + c, t * x * y - s * z, t * x * z + s * y],
          [t * x * y + s * z, t * y * y + c, t * y * z - s * x],
          [t * x * z - s * y, t * y * z + s * x, t * z * z + c]];
}
/** Rotation from a rotation vector (axis * angle). */
export function rotVec(w) { const a = norm(w); return a < 1e-15 ? identity() : axisAngle(w, a); }
export const rotZ = (a) => axisAngle([0, 0, 1], a);
export const rotX = (a) => axisAngle([1, 0, 0], a);

/** Jacobi eigen-decomposition of a symmetric n×n matrix. Returns {values, vectors} (vectors[k] = k-th eigenvector). */
export function jacobiEigen(Ain) {
  const n = Ain.length; const A = Ain.map((r) => r.slice());
  const V = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => +(i === j)));
  for (let sweep = 0; sweep < 100; sweep++) {
    let off = 0;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) off += A[p][q] ** 2;
    if (off < 1e-30) break;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) {
      if (Math.abs(A[p][q]) < 1e-300) continue;
      const theta = (A[q][q] - A[p][p]) / (2 * A[p][q]);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < n; k++) { const akp = A[k][p], akq = A[k][q]; A[k][p] = c * akp - s * akq; A[k][q] = s * akp + c * akq; }
      for (let k = 0; k < n; k++) { const apk = A[p][k], aqk = A[q][k]; A[p][k] = c * apk - s * aqk; A[q][k] = s * apk + c * aqk; }
      for (let k = 0; k < n; k++) { const vkp = V[k][p], vkq = V[k][q]; V[k][p] = c * vkp - s * vkq; V[k][q] = s * vkp + c * vkq; }
    }
  }
  return { values: A.map((r, i) => r[i]), vectors: Array.from({ length: n }, (_, k) => V.map((r) => r[k])) };
}

/**
 * Horn's closed-form absolute orientation: rotation R minimising sum w|b - R a|^2.
 * pairs: [{a:[3], b:[3], w?}] — here a = camera-frame ray, b = sky (EQD) unit vector.
 */
export function hornRotation(pairs) {
  let Sxx = 0, Sxy = 0, Sxz = 0, Syx = 0, Syy = 0, Syz = 0, Szx = 0, Szy = 0, Szz = 0;
  for (const { a, b, w = 1 } of pairs) {
    Sxx += w * a[0] * b[0]; Sxy += w * a[0] * b[1]; Sxz += w * a[0] * b[2];
    Syx += w * a[1] * b[0]; Syy += w * a[1] * b[1]; Syz += w * a[1] * b[2];
    Szx += w * a[2] * b[0]; Szy += w * a[2] * b[1]; Szz += w * a[2] * b[2];
  }
  const N = [
    [Sxx + Syy + Szz, Syz - Szy, Szx - Sxz, Sxy - Syx],
    [Syz - Szy, Sxx - Syy - Szz, Sxy + Syx, Szx + Sxz],
    [Szx - Sxz, Sxy + Syx, -Sxx + Syy - Szz, Syz + Szy],
    [Sxy - Syx, Szx + Sxz, Syz + Szy, -Sxx - Syy + Szz],
  ];
  const { values, vectors } = jacobiEigen(N);
  const [w, x, y, z] = vectors[values.indexOf(Math.max(...values))];
  return [[w * w + x * x - y * y - z * z, 2 * (x * y - w * z), 2 * (x * z + w * y)],
          [2 * (x * y + w * z), w * w - x * x + y * y - z * z, 2 * (y * z - w * x)],
          [2 * (x * z - w * y), 2 * (y * z + w * x), w * w - x * x - y * y + z * z]];
}

/** TRIAD attitude from two vector pairs: R with b1 = R a1 exactly and b2 ≈ R a2. */
export function triad(a1, a2, b1, b2) {
  const ta = [normalize(a1)]; ta.push(normalize(cross(a1, a2))); ta.push(cross(ta[0], ta[1]));
  const tb = [normalize(b1)]; tb.push(normalize(cross(b1, b2))); tb.push(cross(tb[0], tb[1]));
  const R = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let k = 0; k < 3; k++) for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) R[i][j] += tb[k][i] * ta[k][j];
  return R;
}

/** Solve A x = b (small dense, partial pivoting). Returns null if singular. */
export function solve(A, b) {
  const n = b.length; const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-300) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
  }
  return M.map((r, i) => r[n] / r[i]);
}
export function invert(A) {
  const n = A.length; const cols = [];
  for (let j = 0; j < n; j++) { const e = Array(n).fill(0); e[j] = 1; const x = solve(A, e); if (!x) return null; cols.push(x); }
  return Array.from({ length: n }, (_, i) => cols.map((c) => c[i]));
}

/**
 * Levenberg–Marquardt with forward-difference Jacobian.
 * f(p) -> residual array. Returns {p, rss, cov (unscaled (J^T J)^-1), J, r, iters}.
 */
export function levenbergMarquardt(f, p0, { steps, maxIter = 100, tol = 1e-12 } = {}) {
  let p = p0.slice(); let r = f(p); let rss = r.reduce((s, v) => s + v * v, 0);
  const n = p.length; const h = steps ?? p.map((v) => 1e-7 * Math.max(1, Math.abs(v)));
  let lambda = 1e-3; let J = null; let iters = 0;
  const jac = (p, r) => {
    const Jt = [];
    for (let k = 0; k < n; k++) { const q = p.slice(); q[k] += h[k]; const rk = f(q); Jt.push(rk.map((v, i) => (v - r[i]) / h[k])); }
    return r.map((_, i) => Jt.map((col) => col[i]));
  };
  for (; iters < maxIter; iters++) {
    J = jac(p, r);
    const JtJ = Array.from({ length: n }, (_, a) => Array.from({ length: n }, (_, b) => J.reduce((s, row) => s + row[a] * row[b], 0)));
    const Jtr = Array.from({ length: n }, (_, a) => J.reduce((s, row, i) => s + row[a] * r[i], 0));
    let improved = false;
    for (let tries = 0; tries < 12; tries++) {
      const A = JtJ.map((row, a) => row.map((v, b) => (a === b ? v * (1 + lambda) + 1e-30 : v)));
      const d = solve(A, Jtr.map((v) => -v));
      if (!d) { lambda *= 10; continue; }
      const q = p.map((v, k) => v + d[k]); const rq = f(q); const rssq = rq.reduce((s, v) => s + v * v, 0);
      if (rssq < rss) {
        const rel = (rss - rssq) / Math.max(rss, 1e-300);
        p = q; r = rq; rss = rssq; lambda = Math.max(lambda / 10, 1e-12); improved = true;
        if (rel < tol) iters = maxIter;
        break;
      }
      lambda *= 10;
    }
    if (!improved) break;
  }
  J = jac(p, r);
  const JtJ = Array.from({ length: n }, (_, a) => Array.from({ length: n }, (_, b) => J.reduce((s, row) => s + row[a] * row[b], 0)));
  return { p, rss, r, J, cov: invert(JtJ), iters };
}

/** Deterministic PRNG (mulberry32) + normal deviates, for simulations/tests. */
export function rng(seed = 1) {
  let s = seed >>> 0;
  const u = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const normal = () => Math.sqrt(-2 * Math.log(u() + 1e-300)) * Math.cos(2 * Math.PI * u());
  return { u, normal };
}
