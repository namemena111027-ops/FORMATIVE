import { KAPPA, arcToCubics } from './bezier';
import type { PathGeometry, PathPoint, SubPath } from './path';
import { corner } from './path';

/** Parametric "live shape" definitions; regenerated into path geometry on edit. */
export type ShapeParams =
  | { kind: 'rect'; x: number; y: number; width: number; height: number; radius: number }
  | { kind: 'ellipse'; cx: number; cy: number; rx: number; ry: number }
  | { kind: 'line'; x1: number; y1: number; x2: number; y2: number }
  | { kind: 'polygon'; cx: number; cy: number; radius: number; sides: number; rotation: number }
  | { kind: 'star'; cx: number; cy: number; outer: number; inner: number; points: number; rotation: number }
  | { kind: 'arc'; cx: number; cy: number; rx: number; ry: number; start: number; sweep: number; closed: boolean }
  | { kind: 'spiral'; cx: number; cy: number; radius: number; turns: number; decay: number };

export function rectSubPath(x: number, y: number, w: number, h: number, r = 0): SubPath {
  const rr = Math.max(0, Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2));
  if (rr <= 1e-9) {
    return { closed: true, points: [corner(x, y), corner(x + w, y), corner(x + w, y + h), corner(x, y + h)] };
  }
  const k = rr * KAPPA;
  const pts: PathPoint[] = [
    { x: x + rr, y, inX: x + rr - k, inY: y, outX: x + rr, outY: y, kind: 'corner' },
    { x: x + w - rr, y, inX: x + w - rr, inY: y, outX: x + w - rr + k, outY: y, kind: 'corner' },
    { x: x + w, y: y + rr, inX: x + w, inY: y + rr - k, outX: x + w, outY: y + rr, kind: 'corner' },
    { x: x + w, y: y + h - rr, inX: x + w, inY: y + h - rr, outX: x + w, outY: y + h - rr + k, kind: 'corner' },
    { x: x + w - rr, y: y + h, inX: x + w - rr + k, inY: y + h, outX: x + w - rr, outY: y + h, kind: 'corner' },
    { x: x + rr, y: y + h, inX: x + rr, inY: y + h, outX: x + rr - k, outY: y + h, kind: 'corner' },
    { x, y: y + h - rr, inX: x, inY: y + h - rr + k, outX: x, outY: y + h - rr, kind: 'corner' },
    { x, y: y + rr, inX: x, inY: y + rr, outX: x, outY: y + rr - k, kind: 'corner' },
  ];
  return { closed: true, points: pts };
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
      return geom(rectSubPath(s.x, s.y, s.width, s.height, s.radius));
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
