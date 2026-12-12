import type { Vec2 } from './vec';
import { distToSegment } from './vec';
import type { Cubic, FlatPoint } from './bezier';
import { cubicBounds, cubicLength, cubicNearest, cubicPoint, cubicTAtLength, cubicTangent, flattenCubic, isLineLike, splitCubic } from './bezier';
import type { Mat } from './matrix';
import { apply } from './matrix';
import { BoundsBuilder, type Rect } from './rect';
import { TOL } from './tolerance';

/**
 * Anchor behaviour when one handle moves:
 * - corner: handles independent
 * - smooth: opposite handle stays collinear, keeps its own length
 * - symmetric: opposite handle mirrored (same length)
 */
export type AnchorKind = 'corner' | 'smooth' | 'symmetric';

/** Anchor with absolute in/out handle positions (local coordinates). Handle == anchor means "no handle". */
export interface PathPoint {
  x: number;
  y: number;
  inX: number;
  inY: number;
  outX: number;
  outY: number;
  kind: AnchorKind;
}

export interface SubPath {
  points: PathPoint[];
  closed: boolean;
}

export type FillRule = 'nonzero' | 'evenodd';

export interface PathGeometry {
  subpaths: SubPath[];
  fillRule: FillRule;
}

export const corner = (x: number, y: number): PathPoint => ({ x, y, inX: x, inY: y, outX: x, outY: y, kind: 'corner' });

export function smooth(x: number, y: number, inX: number, inY: number, outX: number, outY: number, kind: AnchorKind = 'smooth'): PathPoint {
  return { x, y, inX, inY, outX, outY, kind };
}

export const emptyGeometry = (): PathGeometry => ({ subpaths: [], fillRule: 'nonzero' });

export function polygonGeometry(points: Vec2[], closed = true): PathGeometry {
  return { subpaths: [{ points: points.map((p) => corner(p.x, p.y)), closed }], fillRule: 'nonzero' };
}

export const hasIn = (p: PathPoint): boolean => Math.abs(p.inX - p.x) > 1e-9 || Math.abs(p.inY - p.y) > 1e-9;
export const hasOut = (p: PathPoint): boolean => Math.abs(p.outX - p.x) > 1e-9 || Math.abs(p.outY - p.y) > 1e-9;

export function segmentCount(sp: SubPath): number {
  const n = sp.points.length;
  if (n < 2) return 0;
  return sp.closed ? n : n - 1;
}

export function getSegment(sp: SubPath, i: number): Cubic {
  const a = sp.points[i];
  const b = sp.points[(i + 1) % sp.points.length];
  return { p0: { x: a.x, y: a.y }, p1: { x: a.outX, y: a.outY }, p2: { x: b.inX, y: b.inY }, p3: { x: b.x, y: b.y } };
}

export function* segments(geom: PathGeometry): Generator<{ cubic: Cubic; sub: number; seg: number }> {
  for (let s = 0; s < geom.subpaths.length; s++) {
    const sp = geom.subpaths[s];
    const n = segmentCount(sp);
    for (let i = 0; i < n; i++) yield { cubic: getSegment(sp, i), sub: s, seg: i };
  }
}

export function clonePoint(p: PathPoint): PathPoint {
  return { ...p };
}

export function cloneGeometry(g: PathGeometry): PathGeometry {
  return { fillRule: g.fillRule, subpaths: g.subpaths.map((sp) => ({ closed: sp.closed, points: sp.points.map(clonePoint) })) };
}

export function transformPoint(p: PathPoint, m: Mat): PathPoint {
  const a = apply(m, p);
  const i = apply(m, { x: p.inX, y: p.inY });
  const o = apply(m, { x: p.outX, y: p.outY });
  return { x: a.x, y: a.y, inX: i.x, inY: i.y, outX: o.x, outY: o.y, kind: p.kind };
}

export function transformGeometry(g: PathGeometry, m: Mat): PathGeometry {
  return { fillRule: g.fillRule, subpaths: g.subpaths.map((sp) => ({ closed: sp.closed, points: sp.points.map((p) => transformPoint(p, m)) })) };
}

export function geometryIsFinite(g: PathGeometry): boolean {
  for (const sp of g.subpaths)
    for (const p of sp.points)
      if (![p.x, p.y, p.inX, p.inY, p.outX, p.outY].every(Number.isFinite)) return false;
  return true;
}

/** Tight bounds of the geometry, optionally after transform m (affine maps Béziers to Béziers). */
export function geometryBounds(g: PathGeometry, m?: Mat): Rect | null {
  // rotation/shear: the box of the transformed curves, not the transformed box
  if (m && (m[1] !== 0 || m[2] !== 0)) return curveBounds(transformGeometry(g, m));
  const r = cachedCurveBounds(g);
  if (!r || !m) return r && { ...r };
  // translate/scale (also mirrored) maps the box exactly
  const x0 = m[0] * r.x + m[4], x1 = m[0] * (r.x + r.width) + m[4];
  const y0 = m[3] * r.y + m[5], y1 = m[3] * (r.y + r.height) + m[5];
  return { x: Math.min(x0, x1), y: Math.min(y0, y1), width: Math.abs(x1 - x0), height: Math.abs(y1 - y0) };
}

function curveBounds(g: PathGeometry): Rect | null {
  const bb = new BoundsBuilder();
  for (const sp of g.subpaths) {
    if (sp.points.length === 1) bb.add(sp.points[0].x, sp.points[0].y);
    const n = segmentCount(sp);
    for (let i = 0; i < n; i++) bb.addRect(cubicBounds(getSegment(sp, i)));
  }
  return bb.rect();
}

/**
 * Geometry is immutable in the document (edits copy), so its curve bounds are
 * cached per object. Moving 1000 paths re-asked these bounds for every path on
 * every pointer step. The subpath array and point counts are checked too, in
 * case a geometry is still being built when it is measured.
 */
const boundsCache = new WeakMap<PathGeometry, { subpaths: SubPath[]; points: number; rect: Rect | null }>();
function cachedCurveBounds(g: PathGeometry): Rect | null {
  let points = 0;
  for (const sp of g.subpaths) points += sp.points.length;
  const c = boundsCache.get(g);
  if (c && c.subpaths === g.subpaths && c.points === points) return c.rect;
  const rect = curveBounds(g);
  boundsCache.set(g, { subpaths: g.subpaths, points, rect });
  return rect;
}

const fmt = (v: number, precision: number): string => {
  const r = +v.toFixed(precision);
  return Object.is(r, -0) ? '0' : String(r);
};

/** SVG path data string. */
export function toSvgPathData(g: PathGeometry, precision = 3): string {
  const parts: string[] = [];
  for (const sp of g.subpaths) {
    if (!sp.points.length) continue;
    const p0 = sp.points[0];
    parts.push(`M${fmt(p0.x, precision)} ${fmt(p0.y, precision)}`);
    const n = segmentCount(sp);
    for (let i = 0; i < n; i++) {
      const c = getSegment(sp, i);
      if (sp.closed && i === n - 1 && isLineLike(c)) break; // Z draws the closing line
      if (isLineLike(c)) parts.push(`L${fmt(c.p3.x, precision)} ${fmt(c.p3.y, precision)}`);
      else
        parts.push(
          `C${fmt(c.p1.x, precision)} ${fmt(c.p1.y, precision)} ${fmt(c.p2.x, precision)} ${fmt(c.p2.y, precision)} ${fmt(c.p3.x, precision)} ${fmt(c.p3.y, precision)}`,
        );
    }
    if (sp.closed) parts.push('Z');
  }
  return parts.join('');
}

/** Build a canvas path in the given context (local coordinates). */
export function tracePath(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | Path2D, g: PathGeometry): void {
  for (const sp of g.subpaths) {
    if (!sp.points.length) continue;
    ctx.moveTo(sp.points[0].x, sp.points[0].y);
    const n = segmentCount(sp);
    for (let i = 0; i < n; i++) {
      const c = getSegment(sp, i);
      if (isLineLike(c)) ctx.lineTo(c.p3.x, c.p3.y);
      else ctx.bezierCurveTo(c.p1.x, c.p1.y, c.p2.x, c.p2.y, c.p3.x, c.p3.y);
    }
    if (sp.closed) ctx.closePath();
  }
}

export interface FlatPolyline {
  points: Array<FlatPoint & { seg: number }>;
  closed: boolean;
  sub: number;
}

/** Flatten every subpath to polylines; each vertex remembers (seg, t). */
export function flattenGeometry(g: PathGeometry, tol: number = TOL.flatten): FlatPolyline[] {
  const out: FlatPolyline[] = [];
  g.subpaths.forEach((sp, s) => {
    if (!sp.points.length) return;
    const pts: Array<FlatPoint & { seg: number }> = [];
    const n = segmentCount(sp);
    if (n === 0) {
      pts.push({ x: sp.points[0].x, y: sp.points[0].y, t: 0, seg: 0 });
    }
    for (let i = 0; i < n; i++) {
      const fp = flattenCubic(getSegment(sp, i), tol, [], i === 0);
      for (const p of fp) pts.push({ ...p, seg: i });
    }
    if (sp.closed && pts.length > 1) {
      const a = pts[0];
      const b = pts[pts.length - 1];
      if (Math.abs(a.x - b.x) < 1e-12 && Math.abs(a.y - b.y) < 1e-12) pts.pop();
    }
    out.push({ points: pts, closed: sp.closed, sub: s });
  });
  return out;
}

/** Winding number of p relative to a closed polyline. */
export function windingNumber(poly: ReadonlyArray<Vec2>, p: Vec2): number {
  let w = 0;
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    if (a.y <= p.y) {
      if (b.y > p.y && (b.x - a.x) * (p.y - a.y) - (p.x - a.x) * (b.y - a.y) > 0) w++;
    } else if (b.y <= p.y && (b.x - a.x) * (p.y - a.y) - (p.x - a.x) * (b.y - a.y) < 0) w--;
  }
  return w;
}

/**
 * Fill hit-test. Open subpaths are implicitly closed (as canvas/SVG do for fills).
 */
export function pointInGeometry(g: PathGeometry, p: Vec2, tol: number = TOL.flatten): boolean {
  let w = 0;
  for (const pl of flattenGeometry(g, tol)) {
    if (pl.points.length < 3) continue;
    const wn = windingNumber(pl.points, p);
    w += g.fillRule === 'evenodd' ? Math.abs(wn) : wn;
  }
  return g.fillRule === 'evenodd' ? w % 2 === 1 : w !== 0;
}

/** Minimum distance from p to the outline. */
export function distanceToOutline(g: PathGeometry, p: Vec2, tol: number = TOL.flatten): number {
  let best = Infinity;
  for (const pl of flattenGeometry(g, tol)) {
    const pts = pl.points;
    if (pts.length === 1) best = Math.min(best, Math.hypot(pts[0].x - p.x, pts[0].y - p.y));
    const n = pl.closed ? pts.length : pts.length - 1;
    for (let i = 0; i < n; i++) {
      const d = distToSegment(p, pts[i], pts[(i + 1) % pts.length]).d;
      if (d < best) best = d;
    }
  }
  return best;
}

export interface NearestHit {
  sub: number;
  seg: number;
  t: number;
  point: Vec2;
  distance: number;
}

export function nearestOnGeometry(g: PathGeometry, p: Vec2): NearestHit | null {
  let best: NearestHit | null = null;
  for (const { cubic, sub, seg } of segments(g)) {
    const r = cubicNearest(cubic, p);
    if (!best || r.distance < best.distance) best = { sub, seg, t: r.t, point: r.point, distance: r.distance };
  }
  return best;
}

function updateSub(g: PathGeometry, sub: number, fn: (sp: SubPath) => SubPath | null): PathGeometry {
  const subpaths: SubPath[] = [];
  g.subpaths.forEach((sp, i) => {
    if (i !== sub) subpaths.push(sp);
    else {
      const r = fn(sp);
      if (r) subpaths.push(r);
    }
  });
  return { fillRule: g.fillRule, subpaths };
}

/** Insert an anchor on segment `seg` at parameter t, preserving curve shape exactly. */
export function insertPointAt(g: PathGeometry, sub: number, seg: number, t: number): { geometry: PathGeometry; index: number } {
  let index = seg + 1;
  const geometry = updateSub(g, sub, (sp) => {
    const pts = sp.points.map(clonePoint);
    const c = getSegment(sp, seg);
    const [l, r] = splitCubic(c, t);
    const ia = seg;
    const ib = (seg + 1) % pts.length;
    pts[ia].outX = l.p1.x;
    pts[ia].outY = l.p1.y;
    pts[ib].inX = r.p2.x;
    pts[ib].inY = r.p2.y;
    const line = isLineLike(c);
    const np: PathPoint = line
      ? corner(l.p3.x, l.p3.y)
      : { x: l.p3.x, y: l.p3.y, inX: l.p2.x, inY: l.p2.y, outX: r.p1.x, outY: r.p1.y, kind: 'smooth' };
    pts.splice(seg + 1, 0, np);
    index = seg + 1;
    return { closed: sp.closed, points: pts };
  });
  return { geometry, index };
}

/** Remove an anchor. Subpaths that drop below 1 point are removed. */
export function deletePoint(g: PathGeometry, sub: number, index: number): PathGeometry {
  return updateSub(g, sub, (sp) => {
    const pts = sp.points.filter((_, i) => i !== index).map(clonePoint);
    if (pts.length === 0) return null;
    return { closed: sp.closed && pts.length > 2, points: pts };
  });
}

/** Translate selected anchors (with their handles). */
export function moveAnchors(g: PathGeometry, selection: ReadonlyArray<{ sub: number; index: number }>, dx: number, dy: number): PathGeometry {
  const sel = new Set(selection.map((s) => `${s.sub}:${s.index}`));
  return {
    fillRule: g.fillRule,
    subpaths: g.subpaths.map((sp, s) => ({
      closed: sp.closed,
      points: sp.points.map((p, i) =>
        sel.has(`${s}:${i}`) ? { ...p, x: p.x + dx, y: p.y + dy, inX: p.inX + dx, inY: p.inY + dy, outX: p.outX + dx, outY: p.outY + dy } : p,
      ),
    })),
  };
}

/**
 * Move one handle to (hx, hy). With `breakHandles`, the anchor becomes a corner.
 * Otherwise the opposite handle follows the anchor's kind.
 */
export function moveHandle(g: PathGeometry, sub: number, index: number, which: 'in' | 'out', hx: number, hy: number, breakHandles = false): PathGeometry {
  return updateSub(g, sub, (sp) => {
    const pts = sp.points.slice();
    const p = { ...pts[index] };
    if (which === 'in') {
      p.inX = hx;
      p.inY = hy;
    } else {
      p.outX = hx;
      p.outY = hy;
    }
    if (breakHandles) p.kind = 'corner';
    if (p.kind !== 'corner') {
      const vx = hx - p.x;
      const vy = hy - p.y;
      const l = Math.hypot(vx, vy);
      if (l > 1e-9) {
        const ox = which === 'in' ? p.outX : p.inX;
        const oy = which === 'in' ? p.outY : p.inY;
        const ol = p.kind === 'symmetric' ? l : Math.hypot(ox - p.x, oy - p.y);
        const nx = p.x - (vx / l) * ol;
        const ny = p.y - (vy / l) * ol;
        if (which === 'in') {
          p.outX = nx;
          p.outY = ny;
        } else {
          p.inX = nx;
          p.inY = ny;
        }
      }
    }
    pts[index] = p;
    return { closed: sp.closed, points: pts };
  });
}

/**
 * Reshape a curved segment by dragging the point at parameter t by (dx, dy):
 * the two handles of the segment move so that the curve passes through the
 * dragged point (weights favour the nearer handle, as in Inkscape/Illustrator);
 * the anchors stay put and smooth anchors stay smooth (their other handle
 * rotates with them).
 */
export function reshapeSegment(g: PathGeometry, sub: number, seg: number, t: number, dx: number, dy: number): PathGeometry {
  const sp = g.subpaths[sub];
  const n = sp.points.length;
  const ia = seg;
  const ib = (seg + 1) % n;
  const a = sp.points[ia];
  const b = sp.points[ib];
  const u = Math.min(0.9, Math.max(0.1, t));
  let w: number;
  if (u <= 1 / 6) w = 0;
  else if (u <= 0.5) w = Math.pow((6 * u - 1) / 2, 3) / 2;
  else if (u <= 5 / 6) w = (1 - Math.pow((6 * (1 - u) - 1) / 2, 3)) / 2 + 0.5;
  else w = 1;
  const k0 = (1 - w) / (3 * u * (1 - u) * (1 - u));
  const k1 = w / (3 * u * u * (1 - u));
  let out = moveHandle(g, sub, ia, 'out', a.outX + k0 * dx, a.outY + k0 * dy);
  out = moveHandle(out, sub, ib, 'in', b.inX + k1 * dx, b.inY + k1 * dy);
  return out;
}

/** Convert anchor between corner (handles retracted) and smooth (handles auto-generated). */
export function convertAnchor(g: PathGeometry, sub: number, index: number, to: AnchorKind): PathGeometry {
  return updateSub(g, sub, (sp) => {
    const pts = sp.points.slice();
    const p = { ...pts[index] };
    if (to === 'corner') {
      p.inX = p.x;
      p.inY = p.y;
      p.outX = p.x;
      p.outY = p.y;
      p.kind = 'corner';
    } else {
      const n = pts.length;
      const prev = index > 0 ? pts[index - 1] : sp.closed ? pts[n - 1] : null;
      const next = index < n - 1 ? pts[index + 1] : sp.closed ? pts[0] : null;
      const a = prev ?? p;
      const b = next ?? p;
      let dx = b.x - a.x;
      let dy = b.y - a.y;
      const l = Math.hypot(dx, dy) || 1;
      dx /= l;
      dy /= l;
      const lin = prev ? Math.hypot(p.x - prev.x, p.y - prev.y) / 3 : 0;
      const lout = next ? Math.hypot(next.x - p.x, next.y - p.y) / 3 : 0;
      p.inX = p.x - dx * lin;
      p.inY = p.y - dy * lin;
      p.outX = p.x + dx * lout;
      p.outY = p.y + dy * lout;
      p.kind = to;
    }
    pts[index] = p;
    return { closed: sp.closed, points: pts };
  });
}

export function reverseSubPath(sp: SubPath): SubPath {
  const pts = sp.points
    .slice()
    .reverse()
    .map((p) => ({ ...p, inX: p.outX, inY: p.outY, outX: p.inX, outY: p.inY }));
  return { closed: sp.closed, points: pts };
}

/**
 * Cut a subpath at an anchor (Scissors). A closed subpath opens there and
 * becomes one open subpath that starts and ends at the cut; an open subpath
 * splits into two. Returns null when there is nothing to cut (an open end).
 */
export function cutSubPathAt(sp: SubPath, index: number): SubPath[] | null {
  const n = sp.points.length;
  if (index < 0 || index >= n || n < 2) return null;
  const retractIn = (p: PathPoint): PathPoint => ({ ...p, inX: p.x, inY: p.y, kind: 'corner' });
  const retractOut = (p: PathPoint): PathPoint => ({ ...p, outX: p.x, outY: p.y, kind: 'corner' });
  if (sp.closed) {
    const pts = [...sp.points.slice(index), ...sp.points.slice(0, index)].map(clonePoint);
    pts[0] = retractIn(pts[0]);
    pts.push(retractOut(clonePoint(sp.points[index])));
    return [{ closed: false, points: pts }];
  }
  if (index === 0 || index === n - 1) return null;
  const a = sp.points.slice(0, index + 1).map(clonePoint);
  a[a.length - 1] = retractOut(a[a.length - 1]);
  const b = sp.points.slice(index).map(clonePoint);
  b[0] = retractIn(b[0]);
  return [{ closed: false, points: a }, { closed: false, points: b }];
}

/**
 * Delete anchors together with the segments on both sides of each (Illustrator's
 * Direct Selection + Delete). An open subpath breaks into the runs of anchors left
 * between deleted ones; a closed subpath opens. The new ends lose the handles of the
 * removed segments. Runs of fewer than two anchors are dropped (no stray points).
 */
export function deleteAnchorsSplitting(sp: SubPath, indices: Iterable<number>): SubPath[] {
  const n = sp.points.length;
  const del = new Set([...indices].filter((i) => i >= 0 && i < n));
  if (!del.size) return [sp];
  let order = sp.points.map((_, i) => i);
  if (sp.closed) {
    // walk the loop starting just after a deleted anchor, so no run wraps around
    const d = [...del][0];
    order = order.map((k) => (d + 1 + k) % n);
  }
  const runs: number[][] = [];
  let run: number[] = [];
  for (const i of order) {
    if (del.has(i)) {
      if (run.length) runs.push(run);
      run = [];
    } else run.push(i);
  }
  if (run.length) runs.push(run);
  return runs
    .filter((r) => r.length >= 2)
    .map((r) => {
      const pts = r.map((i) => clonePoint(sp.points[i]));
      const fi = r[0], li = r[r.length - 1];
      // a run end whose neighbouring anchor was deleted lost that segment: retract its handle there
      const lostBefore = sp.closed || fi > 0;
      const lostAfter = sp.closed || li < n - 1;
      if (lostBefore) pts[0] = { ...pts[0], inX: pts[0].x, inY: pts[0].y, kind: 'corner' };
      const L = pts.length - 1;
      if (lostAfter) pts[L] = { ...pts[L], outX: pts[L].x, outY: pts[L].y, kind: 'corner' };
      return { closed: false, points: pts };
    });
}

export function subPathLength(sp: SubPath): number {
  let l = 0;
  const n = segmentCount(sp);
  for (let i = 0; i < n; i++) l += cubicLength(getSegment(sp, i));
  return l;
}

export function geometryLength(g: PathGeometry): number {
  return g.subpaths.reduce((a, sp) => a + subPathLength(sp), 0);
}

/** Point + unit tangent at arc length s along the first subpath (used by text on path). */
export function pointAtLength(sp: SubPath, s: number): { point: Vec2; tangent: Vec2 } | null {
  const n = segmentCount(sp);
  if (n === 0) return null;
  let acc = 0;
  for (let i = 0; i < n; i++) {
    const c = getSegment(sp, i);
    const l = cubicLength(c);
    if (s <= acc + l || i === n - 1) {
      const t = cubicTAtLength(c, Math.max(0, s - acc), l);
      return { point: cubicPoint(c, t), tangent: cubicTangent(c, t) };
    }
    acc += l;
  }
  return null;
}

/** Signed area of a closed polyline (positive = clockwise in y-down screen space). */
export function signedArea(poly: ReadonlyArray<Vec2>): number {
  let a = 0;
  for (let i = 0, n = poly.length; i < n; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % n];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

/** Remove zero-length segments and duplicate consecutive anchors (geometry hygiene, §43). */
export function cleanGeometry(g: PathGeometry, eps = 1e-7): PathGeometry {
  return {
    fillRule: g.fillRule,
    subpaths: g.subpaths
      .map((sp) => {
        const pts: PathPoint[] = [];
        for (const p of sp.points) {
          const last = pts[pts.length - 1];
          if (last && Math.abs(last.x - p.x) < eps && Math.abs(last.y - p.y) < eps && !hasOut(last) && !hasIn(p)) {
            pts[pts.length - 1] = { ...last, outX: p.outX, outY: p.outY };
            continue;
          }
          pts.push(p);
        }
        if (sp.closed && pts.length > 1) {
          const f = pts[0];
          const l = pts[pts.length - 1];
          if (Math.abs(f.x - l.x) < eps && Math.abs(f.y - l.y) < eps) {
            pts[0] = { ...f, inX: l.inX, inY: l.inY };
            pts.pop();
          }
        }
        return { closed: sp.closed && pts.length > 1, points: pts };
      })
      .filter((sp) => sp.points.length > 0),
  };
}

/** Join two open subpaths end-to-start (used by "Join" and pen continuation). */
export function joinOpenSubpaths(a: SubPath, b: SubPath): SubPath {
  const pts = a.points.map(clonePoint);
  const bp = b.points.map(clonePoint);
  const last = pts[pts.length - 1];
  const first = bp[0];
  if (Math.abs(last.x - first.x) < 1e-6 && Math.abs(last.y - first.y) < 1e-6) {
    last.outX = first.outX;
    last.outY = first.outY;
    bp.shift();
  }
  return { closed: false, points: [...pts, ...bp] };
}
