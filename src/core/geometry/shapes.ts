import { KAPPA, arcToCubics } from './bezier';
import type { PathGeometry, PathPoint, SubPath } from './path';
import { corner } from './path';

/** four values, one per rectangle corner: top-left, top-right, bottom-right, bottom-left */
export type Corners4<T> = [T, T, T, T];
/** Illustrator's live-corner types: round, inverted round (a concave quarter circle), chamfer (a straight cut) */
export type CornerType = 'round' | 'inverted' | 'chamfer';
export const CORNER_TYPES: readonly CornerType[] = ['round', 'inverted', 'chamfer'];

/** Parametric "live shape" definitions; regenerated into path geometry on edit. */
export type ShapeParams =
  | {
      kind: 'rect';
      x: number;
      y: number;
      width: number;
      height: number;
      /** the corner radius when all four are the same */
      radius: number;
      /** v15: each corner's radius (top-left, top-right, bottom-right, bottom-left); null or absent: `radius` for all four */
      radii?: Corners4<number> | null;
      /** v15: each corner's type, same order; null or absent: all round */
      cornerTypes?: Corners4<CornerType> | null;
    }
  | { kind: 'ellipse'; cx: number; cy: number; rx: number; ry: number }
  | { kind: 'line'; x1: number; y1: number; x2: number; y2: number }
  | { kind: 'polygon'; cx: number; cy: number; radius: number; sides: number; rotation: number }
  | { kind: 'star'; cx: number; cy: number; outer: number; inner: number; points: number; rotation: number }
  | { kind: 'arc'; cx: number; cy: number; rx: number; ry: number; start: number; sweep: number; closed: boolean }
  | { kind: 'spiral'; cx: number; cy: number; radius: number; turns: number; decay: number };

export function rectSubPath(x: number, y: number, w: number, h: number, r = 0): SubPath {
  return rectCornersSubPath(x, y, w, h, [r, r, r, r]);
}

/**
 * The radii a rectangle can hold: negative or non-finite radii are 0; when
 * two corners on one side ask for more than the side's length, every radius
 * is scaled down by the same factor (as CSS border-radius does). Four equal
 * radii are each limited to half the shorter side.
 */
export function clampRadii(w: number, h: number, radii: readonly number[]): Corners4<number> {
  const r = [0, 1, 2, 3].map((i) => (Number.isFinite(radii[i]) ? Math.max(0, radii[i]) : 0)) as Corners4<number>;
  if (r[0] === r[1] && r[1] === r[2] && r[2] === r[3]) {
    const rr = Math.max(0, Math.min(r[0], w / 2, h / 2));
    return [rr, rr, rr, rr];
  }
  let f = 1;
  for (const [a, b, len] of [[0, 1, w], [3, 2, w], [0, 3, h], [1, 2, h]] as const) if (r[a] + r[b] > len) f = Math.min(f, len / (r[a] + r[b]));
  return r.map((v) => v * f) as Corners4<number>;
}

const unit = (dx: number, dy: number) => {
  const l = Math.hypot(dx, dy);
  return { x: dx / l, y: dy / l };
};

/**
 * A rectangle with its own radius and type at each corner (top-left,
 * top-right, bottom-right, bottom-left). Each rounded corner adds two
 * anchors, where the corner meets the sides; a round corner is a quarter
 * circle bulging out, an inverted one a quarter circle centred on the
 * corner, a chamfer a straight cut. Four equal round corners give exactly
 * the points `rectSubPath` always gave, starting where the top-left corner
 * meets the top side.
 */
export function rectCornersSubPath(x: number, y: number, w: number, h: number, radii: readonly number[], types?: readonly CornerType[] | null): SubPath {
  const r = clampRadii(Math.abs(w), Math.abs(h), radii);
  if (r.every((v) => v <= 1e-9) || w === 0 || h === 0) {
    return { closed: true, points: [corner(x, y), corner(x + w, y), corner(x + w, y + h), corner(x, y + h)] };
  }
  const C = [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
  const pts: PathPoint[] = [];
  for (let i = 0; i < 4; i++) {
    const c = C[i];
    const ri = r[i];
    if (ri <= 1e-9) {
      pts.push(corner(c.x, c.y));
      continue;
    }
    const prev = C[(i + 3) % 4];
    const next = C[(i + 1) % 4];
    const u = unit(c.x - prev.x, c.y - prev.y); // along the side coming in
    const v = unit(next.x - c.x, next.y - c.y); // along the side going out
    const a = { x: c.x - u.x * ri, y: c.y - u.y * ri };
    const b = { x: c.x + v.x * ri, y: c.y + v.y * ri };
    const k = ri * KAPPA;
    const t = types?.[i] ?? 'round';
    // the handles: toward the corner (round), across it (inverted: the circle about the corner), none (chamfer)
    const ao = t === 'round' ? { x: a.x + u.x * k, y: a.y + u.y * k } : t === 'inverted' ? { x: a.x + v.x * k, y: a.y + v.y * k } : a;
    const bi = t === 'round' ? { x: b.x - v.x * k, y: b.y - v.y * k } : t === 'inverted' ? { x: b.x - u.x * k, y: b.y - u.y * k } : b;
    pts.push({ x: a.x, y: a.y, inX: a.x, inY: a.y, outX: ao.x, outY: ao.y, kind: 'corner' });
    pts.push({ x: b.x, y: b.y, inX: bi.x, inY: bi.y, outX: b.x, outY: b.y, kind: 'corner' });
  }
  // start where the top-left corner meets the top side (the order rounded rectangles always had)
  if (r[0] > 1e-9) pts.push(pts.shift()!);
  return { closed: true, points: pts };
}

/** a live rectangle's four radii (as stored, before clamping) */
export function rectRadii(s: Extract<ShapeParams, { kind: 'rect' }>): Corners4<number> {
  return s.radii ? [...s.radii] : [s.radius, s.radius, s.radius, s.radius];
}

/** a live rectangle's four corner types */
export function rectCornerTypes(s: Extract<ShapeParams, { kind: 'rect' }>): Corners4<CornerType> {
  return s.cornerTypes ? [...s.cornerTypes] : ['round', 'round', 'round', 'round'];
}

export function ellipseSubPath(cx: number, cy: number, rx: number, ry: number): SubPath {
  const kx = rx * KAPPA;
  const ky = ry * KAPPA;
  return {
    closed: true,
    points: [
      { x: cx + rx, y: cy, inX: cx + rx, inY: cy - ky, outX: cx + rx, outY: cy + ky, kind: 'symmetric' },
      { x: cx, y: cy + ry, inX: cx + kx, inY: cy + ry, outX: cx - kx, outY: cy + ry, kind: 'symmetric' },
      { x: cx - rx, y: cy, inX: cx - rx, inY: cy + ky, outX: cx - rx, outY: cy - ky, kind: 'symmetric' },
      { x: cx, y: cy - ry, inX: cx - kx, inY: cy - ry, outX: cx + kx, outY: cy - ry, kind: 'symmetric' },
    ],
  };
}

export function shapeToGeometry(s: ShapeParams): PathGeometry {
  const geom = (sp: SubPath): PathGeometry => ({ subpaths: [sp], fillRule: 'nonzero' });
  switch (s.kind) {
    case 'rect':
      return geom(rectCornersSubPath(s.x, s.y, s.width, s.height, rectRadii(s), s.cornerTypes));
    case 'ellipse':
      return geom(ellipseSubPath(s.cx, s.cy, s.rx, s.ry));
    case 'line':
      return geom({ closed: false, points: [corner(s.x1, s.y1), corner(s.x2, s.y2)] });
    case 'polygon': {
      const n = Math.max(3, Math.round(s.sides));
      const pts: PathPoint[] = [];
      for (let i = 0; i < n; i++) {
        const a = s.rotation - Math.PI / 2 + (i * 2 * Math.PI) / n;
        pts.push(corner(s.cx + s.radius * Math.cos(a), s.cy + s.radius * Math.sin(a)));
      }
      return geom({ closed: true, points: pts });
    }
    case 'star': {
      const n = Math.max(3, Math.round(s.points));
      const pts: PathPoint[] = [];
      for (let i = 0; i < n * 2; i++) {
        const r = i % 2 === 0 ? s.outer : s.inner;
        const a = s.rotation - Math.PI / 2 + (i * Math.PI) / n;
        pts.push(corner(s.cx + r * Math.cos(a), s.cy + r * Math.sin(a)));
      }
      return geom({ closed: true, points: pts });
    }
    case 'arc': {
      const cubics = arcToCubics(s.cx, s.cy, s.rx, s.ry, 0, s.start, s.sweep);
      const pts: PathPoint[] = [];
      if (s.closed) pts.push(corner(s.cx, s.cy));
      cubics.forEach((c, i) => {
        if (i === 0) {
          const p0 = corner(c.p0.x, c.p0.y);
          p0.outX = c.p1.x;
          p0.outY = c.p1.y;
          pts.push(p0);
        } else {
          const lp = pts[pts.length - 1];
          lp.outX = c.p1.x;
          lp.outY = c.p1.y;
          lp.kind = 'smooth';
        }
        pts.push({ x: c.p3.x, y: c.p3.y, inX: c.p2.x, inY: c.p2.y, outX: c.p3.x, outY: c.p3.y, kind: 'corner' });
      });
      return geom({ closed: s.closed, points: pts });
    }
    case 'spiral': {
      // Logarithmic-ish spiral built from quarter-turn arcs with decaying radius.
      const segs = Math.max(1, Math.round(s.turns * 4));
      const pts: PathPoint[] = [];
      let r = s.radius;
      let a = 0;
      for (let i = 0; i < segs; i++) {
        const r2 = r * s.decay;
        const c = arcToCubics(0, 0, 1, 1, 0, a, Math.PI / 2)[0];
        // scale start/end by radius r → r2 (interpolate along arc)
        const map = (p: { x: number; y: number }, rr: number) => ({ x: s.cx + p.x * rr, y: s.cy + p.y * rr });
        const p0 = map(c.p0, r);
        const p1 = map(c.p1, r);
        const p2 = map(c.p2, r2);
        const p3 = map(c.p3, r2);
        if (i === 0) {
          const st = corner(p0.x, p0.y);
          st.outX = p1.x;
          st.outY = p1.y;
          pts.push(st);
        } else {
          const lp = pts[pts.length - 1];
          lp.outX = p1.x;
          lp.outY = p1.y;
          lp.kind = 'smooth';
        }
        pts.push({ x: p3.x, y: p3.y, inX: p2.x, inY: p2.y, outX: p3.x, outY: p3.y, kind: 'corner' });
        r = r2;
        a += Math.PI / 2;
      }
      return geom({ closed: false, points: pts });
    }
  }
}

/** Bounding box of a live shape in local coordinates. */
export function shapeBoundsHint(s: ShapeParams): { x: number; y: number; width: number; height: number } {
  switch (s.kind) {
    case 'rect':
      return { x: s.x, y: s.y, width: s.width, height: s.height };
    case 'ellipse':
      return { x: s.cx - s.rx, y: s.cy - s.ry, width: 2 * s.rx, height: 2 * s.ry };
    case 'line':
      return { x: Math.min(s.x1, s.x2), y: Math.min(s.y1, s.y2), width: Math.abs(s.x2 - s.x1), height: Math.abs(s.y2 - s.y1) };
    case 'polygon':
      return { x: s.cx - s.radius, y: s.cy - s.radius, width: 2 * s.radius, height: 2 * s.radius };
    case 'star':
      return { x: s.cx - s.outer, y: s.cy - s.outer, width: 2 * s.outer, height: 2 * s.outer };
    case 'arc':
      return { x: s.cx - s.rx, y: s.cy - s.ry, width: 2 * s.rx, height: 2 * s.ry };
    case 'spiral':
      return { x: s.cx - s.radius, y: s.cy - s.radius, width: 2 * s.radius, height: 2 * s.radius };
  }
}
