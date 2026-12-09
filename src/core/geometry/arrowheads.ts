import { cubicLength, cubicPoint, cubicTAtLength, cubicTangent, isLineLike, subCubic, type Cubic } from './bezier';
import { cubicsToSubPath } from './fit';
import { getSegment, segmentCount, type PathGeometry, type SubPath } from './path';
import { ellipseSubPath } from './shapes';
import type { Vec2 } from './vec';

/**
 * Stroke arrowheads (Stroke panel, takeover §9). Our own small set of
 * geometric shapes — not a copy of any other program's arrowhead library.
 *
 * Each shape is defined in units of the stroke width (times its scale), with
 * the tip at the origin pointing along +x. `attach` is how far behind the tip
 * the line joins the head: with the tip placed at the end of the path the line
 * is shortened by that much; with the tip extended beyond the end, the head is
 * moved forward by that much and the line is left whole. Either way the line
 * ends inside the head, so its end (and any round or square cap) is covered.
 *
 * Heads go on both ends of every open subpath; closed subpaths have none.
 */
export const ARROW_SHAPES = ['triangle', 'open', 'circle', 'square', 'diamond', 'bar'] as const;
export type ArrowShape = (typeof ARROW_SHAPES)[number];
export interface Arrowhead {
  shape: ArrowShape;
  /** size relative to the stroke width; 1 = 100 % */
  scale: number;
}
/** 'extend': the tip goes beyond the end of the path; 'atEnd': the tip is at the end */
export type ArrowPlacement = 'extend' | 'atEnd';

export interface ArrowStroke {
  width: number;
  arrowStart?: Arrowhead | null;
  arrowEnd?: Arrowhead | null;
  arrowPlacement?: ArrowPlacement;
}

interface ShapeDef {
  attach: number;
  /** closed outlines in unit coordinates */
  outline: () => SubPath[];
}

const poly = (pts: Array<[number, number]>): SubPath => ({ closed: true, points: pts.map(([x, y]) => ({ x, y, inX: x, inY: y, outX: x, outY: y, kind: 'corner' as const })) });

const SHAPES: Record<ArrowShape, ShapeDef> = {
  triangle: { attach: 4, outline: () => [poly([[0, 0], [-5, -2.5], [-5, 2.5]])] },
  // a chevron one unit thick: its arms are parallel bands, the notch at x = −1/sin(38.66°)
  open: { attach: 1, outline: () => [poly([[0, 0], [-4, -3.2], [-4.6247, -2.4191], [-1.6008, 0], [-4.6247, 2.4191], [-4, 3.2]])] },
  circle: { attach: 2, outline: () => [ellipseSubPath(-2, 0, 2, 2)] },
  square: { attach: 2, outline: () => [poly([[0, -2], [0, 2], [-4, 2], [-4, -2]])] },
  diamond: { attach: 3, outline: () => [poly([[0, 0], [-3, -2.5], [-6, 0], [-3, 2.5]])] },
  bar: { attach: 0.5, outline: () => [poly([[0, -3], [0, 3], [-1, 3], [-1, -3]])] },
};

/** No head reaches further than this many units from the end of the path (for paint bounds). */
export const ARROW_REACH = 6;

export function hasArrowheads(s: ArrowStroke): boolean {
  return !!(s.arrowStart || s.arrowEnd);
}

/** The largest head size of a stroke in document units (0 without heads). */
export function arrowReach(s: ArrowStroke): number {
  const k = Math.max(s.arrowStart?.scale ?? 0, s.arrowEnd?.scale ?? 0);
  return k > 0 ? ARROW_REACH * Math.max(s.width, 1e-3) * k : 0;
}

function segs(sp: SubPath): Cubic[] {
  const out: Cubic[] = [];
  for (let i = 0; i < segmentCount(sp); i++) out.push(getSegment(sp, i));
  return out;
}

/** Position on a chain of cubics at arc length s: segment index and parameter. */
function locate(cs: Cubic[], lens: number[], s: number): { i: number; t: number } {
  let acc = 0;
  for (let i = 0; i < cs.length; i++) {
    if (s <= acc + lens[i] || i === cs.length - 1) return { i, t: lens[i] > 0 ? cubicTAtLength(cs[i], Math.max(0, s - acc), lens[i]) : 0 };
    acc += lens[i];
  }
  return { i: 0, t: 0 };
}

/** Part of a cubic; a straight piece keeps its handles on its anchors (it stays a plain line). */
function piece(c: Cubic, t0: number, t1: number): Cubic {
  if (!isLineLike(c)) return subCubic(c, t0, t1);
  const a = cubicPoint(c, t0);
  const b = cubicPoint(c, t1);
  return { p0: a, p1: a, p2: b, p3: b };
}

/** The part of a chain of cubics between arc lengths a and b (a < b). */
function trimCubics(cs: Cubic[], lens: number[], a: number, b: number): Cubic[] {
  const p = locate(cs, lens, a);
  const q = locate(cs, lens, b);
  if (p.i === q.i) return [piece(cs[p.i], p.t, q.t)];
  const out: Cubic[] = [piece(cs[p.i], p.t, 1)];
  for (let i = p.i + 1; i < q.i; i++) out.push(cs[i]);
  out.push(piece(cs[q.i], 0, q.t));
  return out;
}

function placeHead(h: Arrowhead, u: number, tip: Vec2, dir: Vec2): SubPath[] {
  const k = u * h.scale;
  const tf = (x: number, y: number): [number, number] => [tip.x + (dir.x * x - dir.y * y) * k, tip.y + (dir.y * x + dir.x * y) * k];
  return SHAPES[h.shape].outline().map((sp) => ({
    closed: true,
    points: sp.points.map((p) => {
      const [x, y] = tf(p.x, p.y);
      const [inX, inY] = tf(p.inX, p.inY);
      const [outX, outY] = tf(p.outX, p.outY);
      return { ...p, x, y, inX, inY, outX, outY };
    }),
  }));
}

const unit = (v: Vec2): Vec2 | null => {
  const l = Math.hypot(v.x, v.y);
  return l > 1e-9 ? { x: v.x / l, y: v.y / l } : null;
};

/**
 * Split a stroked geometry into the line to stroke (open subpaths shortened
 * where a head sits on them) and the heads to fill with the stroke's paint.
 */
export function strokeWithArrowheads(g: PathGeometry, s: ArrowStroke): { line: PathGeometry; heads: PathGeometry } {
  const heads: SubPath[] = [];
  if (!hasArrowheads(s)) return { line: g, heads: { subpaths: [], fillRule: 'nonzero' } };
  const u = Math.max(s.width, 1e-3);
  const atEnd = s.arrowPlacement === 'atEnd';
  const subpaths: SubPath[] = [];
  for (const sp of g.subpaths) {
    const cs = sp.closed ? [] : segs(sp);
    const lens = cs.map((c) => cubicLength(c));
    const L = lens.reduce((a, b) => a + b, 0);
    if (sp.closed || L < 1e-9) {
      subpaths.push(sp);
      continue;
    }
    let a = 0;
    let b = L;
    // where each head goes: the tip and the direction it points
    const ends: Array<{ h: Arrowhead; at: 'start' | 'end' }> = [];
    if (s.arrowStart) ends.push({ h: s.arrowStart, at: 'start' });
    if (s.arrowEnd) ends.push({ h: s.arrowEnd, at: 'end' });
    for (const { h, at } of ends) {
      const back = SHAPES[h.shape].attach * u * h.scale;
      const endPt = at === 'start' ? cs[0].p0 : cs[cs.length - 1].p3;
      const endDir = at === 'start' ? (({ x, y }) => ({ x: -x, y: -y }))(cubicTangent(cs[0], 0)) : cubicTangent(cs[cs.length - 1], 1);
      if (atEnd) {
        // tip at the end of the path; it points from where the line now stops to the end
        const cut = Math.min(back, L);
        const pos = locate(cs, lens, at === 'start' ? cut : L - cut);
        const base = cubicPoint(cs[pos.i], pos.t);
        const dir = unit({ x: endPt.x - base.x, y: endPt.y - base.y }) ?? endDir;
        heads.push(...placeHead(h, u, endPt, dir));
        if (at === 'start') a = cut;
        else b = L - cut;
      } else {
        heads.push(...placeHead(h, u, { x: endPt.x + endDir.x * back, y: endPt.y + endDir.y * back }, endDir));
      }
    }
    if (b - a > 1e-6) subpaths.push(a > 0 || b < L ? cubicsToSubPath(trimCubics(cs, lens, a, b), false) : sp);
  }
  return { line: { subpaths, fillRule: g.fillRule }, heads: { subpaths: heads, fillRule: 'nonzero' } };
}

const partsCache = new WeakMap<object, { src: PathGeometry; parts: { line: PathGeometry; heads: PathGeometry } }>();

/** strokeWithArrowheads, remembered per stroke object and geometry. */
export function cachedArrowParts(g: PathGeometry, s: ArrowStroke & object): { line: PathGeometry; heads: PathGeometry } {
  const hit = partsCache.get(s);
  if (hit && hit.src === g) return hit.parts;
  const parts = strokeWithArrowheads(g, s);
  partsCache.set(s, { src: g, parts });
  return parts;
}
