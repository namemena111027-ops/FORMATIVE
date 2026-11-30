import type { Vec2 } from './vec';
import { TOL } from './tolerance';

/**
 * 2D affine matrix [a, b, c, d, e, f] — same layout as Canvas `setTransform(a,b,c,d,e,f)`
 * and SVG `matrix(a b c d e f)`:
 *   x' = a*x + c*y + e
 *   y' = b*x + d*y + f
 */
export type Mat = readonly [number, number, number, number, number, number];

export const IDENTITY: Mat = [1, 0, 0, 1, 0, 0];

export const translate = (tx: number, ty: number): Mat => [1, 0, 0, 1, tx, ty];
export const scaling = (sx: number, sy: number = sx): Mat => [sx, 0, 0, sy, 0, 0];
export const rotation = (rad: number): Mat => {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [c, s, -s, c, 0, 0];
};
export const skewing = (ax: number, ay: number): Mat => [1, Math.tan(ay), Math.tan(ax), 1, 0, 0];

/** m1 * m2 — applies m2 first, then m1. */
export function multiply(m1: Mat, m2: Mat): Mat {
  const [a1, b1, c1, d1, e1, f1] = m1;
  const [a2, b2, c2, d2, e2, f2] = m2;
  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1,
  ];
}

/** Compose left-to-right: compose(A, B, C) = A * B * C (C applied first). */
export function compose(...ms: Mat[]): Mat {
  return ms.reduce((acc, m) => multiply(acc, m), IDENTITY);
}

export const determinant = (m: Mat): number => m[0] * m[3] - m[1] * m[2];

export function isInvertible(m: Mat): boolean {
  return Number.isFinite(determinant(m)) && Math.abs(determinant(m)) > TOL.determinant && m.every(Number.isFinite);
}

/** Inverse; returns null for degenerate matrices instead of producing NaN/Infinity. */
export function invert(m: Mat): Mat | null {
  const det = determinant(m);
  if (!Number.isFinite(det) || Math.abs(det) <= TOL.determinant) return null;
  const [a, b, c, d, e, f] = m;
  const id = 1 / det;
  return [d * id, -b * id, -c * id, a * id, (c * f - d * e) * id, (b * e - a * f) * id];
}

export function apply(m: Mat, p: Vec2): Vec2 {
  return { x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] };
}

/** Apply only the linear part (for direction vectors / deltas). */
export function applyLinear(m: Mat, p: Vec2): Vec2 {
  return { x: m[0] * p.x + m[2] * p.y, y: m[1] * p.x + m[3] * p.y };
}

export function isIdentity(m: Mat, eps = 1e-12): boolean {
  return (
    Math.abs(m[0] - 1) < eps && Math.abs(m[1]) < eps && Math.abs(m[2]) < eps &&
    Math.abs(m[3] - 1) < eps && Math.abs(m[4]) < eps && Math.abs(m[5]) < eps
  );
}

export function isFiniteMat(m: Mat): boolean {
  return m.length === 6 && m.every((v) => Number.isFinite(v));
}

export function matEquals(m1: Mat, m2: Mat, eps: number = TOL.coord): boolean {
  for (let i = 0; i < 6; i++) if (Math.abs(m1[i] - m2[i]) > eps) return false;
  return true;
}

/** Transform about a pivot point: T(p) * M * T(-p). */
export function about(m: Mat, pivot: Vec2): Mat {
  return compose(translate(pivot.x, pivot.y), m, translate(-pivot.x, -pivot.y));
}

export interface Decomposed {
  tx: number;
  ty: number;
  /** radians */
  rotation: number;
  sx: number;
  sy: number;
  /** skew x in radians */
  skew: number;
}

/**
 * Decompose into translate * rotate * skewX * scale (QR-style). Recomposition via
 * `recompose` reproduces the original within floating tolerance.
 */
export function decompose(m: Mat): Decomposed {
  const [a, b, c, d, e, f] = m;
  const det = a * d - b * c;
  const sx = Math.hypot(a, b);
  const rot = Math.atan2(b, a);
  // shear and sy from the second column expressed in the rotated frame
  const cosR = Math.cos(rot);
  const sinR = Math.sin(rot);
  const c2 = cosR * c + sinR * d; // = sx-independent shear term * sy
  const d2 = -sinR * c + cosR * d; // = sy
  const sy = sx !== 0 ? det / sx : d2;
  const skew = Math.abs(sy) > 1e-15 ? Math.atan(c2 / sy) : 0;
  return { tx: e, ty: f, rotation: rot, sx, sy, skew };
}

export function recompose(dc: Decomposed): Mat {
  return compose(translate(dc.tx, dc.ty), rotation(dc.rotation), skewing(dc.skew, 0), scaling(dc.sx, dc.sy));
}

export function toCss(m: Mat): string {
  return `matrix(${m.map((v) => +v.toFixed(6)).join(' ')})`;
}

/** Average scale factor (geometric mean of axis scales) — used for converting screen tolerances. */
export function meanScale(m: Mat): number {
  return Math.sqrt(Math.abs(determinant(m)));
}
