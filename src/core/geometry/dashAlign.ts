import { cubicLength, cubicTAtLength, isLineLike, type Cubic } from './bezier';
import { getSegment, segmentCount, type PathGeometry, type SubPath } from './path';
import { sliceSubPath } from './join';
import { concatSubPaths } from './pencilEdit';

/**
 * Stroke ▸ Dashed line ▸ "Align dashes to corners and path ends, adjusting
 * lengths to fit" (takeover §9.1). Each stretch of a sub-path between two
 * corners (or a corner and an end) holds a whole number of repeats of the
 * dash pattern, scaled to fit: a dash is centred on every corner, and an
 * open path starts and ends with a whole dash. A smooth closed path holds a
 * whole number of repeats. The dashes come back as open sub-paths cut
 * exactly from the curves, to be stroked solid; a dash that crosses a corner
 * is one piece, so it gets the stroke's join.
 *
 * Own rules (Illustrator does not publish its own): a corner is an anchor
 * whose two tangents differ by more than 1°; the number of repeats in a
 * stretch is the nearest whole number to its length over the pattern
 * length (at least one between two corners); the gaps scale with the dashes.
 */

/** an anchor where the path turns: its incoming and outgoing directions differ by more than this */
const CORNER_DEG = 1;
interface Table {
  /** the segments, and the length at the start of each anchor (index = anchor; also one for the end) */
  segs: Cubic[];
  at: number[];
}

function table(sp: SubPath): Table {
  const n = segmentCount(sp);
  const segs: Cubic[] = [], at: number[] = [0];
  for (let i = 0; i < n; i++) {
    segs.push(getSegment(sp, i));
    at.push(at[i] + cubicLength(segs[i]));
  }
  return { segs, at };
}

/** the parameter u (segment index + t) at arc length d, exact to the quadrature (no linear guess between samples) */
function uAt(T: Table, d: number): number {
  const { segs, at } = T;
  const n = segs.length;
  if (d <= 0) return 0;
  if (d >= at[n]) return n;
  let lo = 0, hi = n;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (at[mid] <= d) lo = mid;
    else hi = mid;
  }
  const len = at[lo + 1] - at[lo], c = segs[lo];
  if (!(len > 0)) return lo;
  // a straight segment with its handles on its anchors runs 3t² − 2t³ of the way along: invert that exactly
  if (isLineLike(c)) return lo + 0.5 - Math.sin(Math.asin(Math.max(-1, Math.min(1, 1 - (2 * (d - at[lo])) / len))) / 3);
  return lo + cubicTAtLength(c, d - at[lo], len);
}

/** does the path turn at anchor i (its handles, or the neighbouring anchors, are not in line)? */
function isCorner(sp: SubPath, i: number): boolean {
  const n = sp.points.length;
  const p = sp.points[i];
  const prev = sp.points[(i - 1 + n) % n], next = sp.points[(i + 1) % n];
  const dir = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.atan2(b.y - a.y, b.x - a.x);
  const near = (ax: number, ay: number) => Math.hypot(ax - p.x, ay - p.y) < 1e-9;
  const inFrom = !near(p.inX, p.inY) ? { x: p.inX, y: p.inY } : !near(prev.outX, prev.outY) ? { x: prev.outX, y: prev.outY } : prev;
  const outTo = !near(p.outX, p.outY) ? { x: p.outX, y: p.outY } : !near(next.inX, next.inY) ? { x: next.inX, y: next.inY } : next;
  if (near(inFrom.x, inFrom.y) || near(outTo.x, outTo.y)) return false;
  let d = Math.abs(dir(inFrom, p) - dir(p, outTo));
  if (d > Math.PI) d = 2 * Math.PI - d;
  return (d * 180) / Math.PI > CORNER_DEG;
}

/** the pattern as dash/gap pairs (an odd list repeats, as in SVG and canvas) */
function pairs(dash: ReadonlyArray<number>): number[] {
  const d = dash.filter((x) => Number.isFinite(x) && x >= 0);
  return d.length % 2 ? [...d, ...d] : d;
}

/**
 * The dash intervals [start, end] (arc length) along a stretch of length L
 * from `a`: starting mid-dash (corner) or with a whole dash (end), and
 * finishing likewise.
 */
function stretchDashes(a: number, L: number, P: number[], startCorner: boolean, endCorner: boolean): Array<[number, number]> {
  const total = P.reduce((x, y) => x + y, 0);
  const d0 = P[0];
  const extra = (startCorner ? 0 : d0 / 2) + (endCorner ? 0 : d0 / 2);
  const k = Math.max(startCorner && endCorner ? 1 : 0, Math.round((L - extra) / total));
  const units = k * total + extra;
  if (!(units > 0)) return [[a, a + L]];
  const scale = L / units;
  const out: Array<[number, number]> = [];
  // walk the pattern from its phase at the start of the stretch
  let pos = a - (startCorner ? (d0 / 2) * scale : 0);
  const end = a + L;
  for (let guard = 0; pos < end - 1e-9 && guard < 100000; guard++)
    for (let i = 0; i < P.length && pos < end - 1e-9; i++) {
      const len = P[i] * scale;
      if (i % 2 === 0) {
        const s0 = Math.max(a, pos), s1 = Math.min(end, pos + len);
        if (s1 >= s0 - 1e-9) out.push([s0, Math.max(s0, s1)]);
      }
      pos += len;
    }
  // the last dash of a stretch that ends at an end finishes exactly there
  if (!endCorner && out.length) out[out.length - 1][1] = end;
  return out;
}

/**
 * A dash of no length is drawn as a dot by round or square caps. Canvas
 * drops a sub-path of no length altogether (Chromium draws nothing), so a
 * dot is a piece of the path this long, centred where the dash is: the caps
 * then draw it everywhere, turned along the path.
 */
const DOT = 0.002;

/** The dashes of one sub-path, aligned to its corners and ends. */
export function alignedDashesOfSubPath(sp: SubPath, dash: ReadonlyArray<number>): SubPath[] {
  const P = pairs(dash);
  const n = segmentCount(sp);
  if (!P.length || P.reduce((x, y) => x + y, 0) <= 0 || n < 1) return n >= 1 ? [sp] : [];
  const T = table(sp);
  const L = T.at[T.at.length - 1];
  // the breaks: corners, and the ends of an open path
  const m = sp.points.length;
  const breaks: number[] = [];
  for (let i = 0; i < m; i++) if ((!sp.closed && (i === 0 || i === m - 1)) || (sp.closed && isCorner(sp, i)) || (!sp.closed && i > 0 && i < m - 1 && isCorner(sp, i))) breaks.push(i);
  const intervals: Array<[number, number]> = [];
  if (sp.closed && !breaks.length) intervals.push(...stretchDashes(0, L, P, true, true));
  else if (sp.closed) {
    // stretches from corner to corner, the last one round past the start
    for (let k = 0; k < breaks.length; k++) {
      const a = T.at[breaks[k]];
      const b = k + 1 < breaks.length ? T.at[breaks[k + 1]] : L + T.at[breaks[0]];
      intervals.push(...stretchDashes(a, b - a, P, true, true));
    }
  } else
    for (let k = 0; k + 1 < breaks.length; k++) {
      const a = T.at[breaks[k]], b = T.at[breaks[k + 1]];
      intervals.push(...stretchDashes(a, b - a, P, breaks[k] !== 0, breaks[k + 1] !== m - 1));
    }
  // on a closed path, bring the dashes past the end back round to the start
  const ivs: Array<[number, number]> = [];
  for (const [s0, s1] of intervals) {
    if (!sp.closed || s1 <= L + 1e-9) ivs.push([s0, Math.min(s1, sp.closed ? L : s1)]);
    else if (s0 >= L - 1e-9) ivs.push([s0 - L, s1 - L]);
    else ivs.push([s0, L], [0, s1 - L]);
  }
  intervals.length = 0;
  intervals.push(...ivs);
  // dashes that meet at a corner are one dash
  intervals.sort((x, y) => x[0] - y[0]);
  const merged: Array<[number, number]> = [];
  for (const iv of intervals) {
    const last = merged[merged.length - 1];
    if (last && iv[0] <= last[1] + 1e-6) last[1] = Math.max(last[1], iv[1]);
    else merged.push([iv[0], iv[1]]);
  }
  // on a closed path a dash may run past the start: join it to the first dash
  if (sp.closed && merged.length > 1) {
    const last = merged[merged.length - 1];
    if (last[1] >= L - 1e-6 && merged[0][0] <= 1e-6) {
      merged[0] = [last[0], L + merged[0][1]];
      merged.pop();
    }
  }
  const out: SubPath[] = [];
  for (let [s0, s1] of merged) {
    if (s1 - s0 < DOT) {
      const c = (s0 + s1) / 2;
      // an open path's dot stays on the path; a closed path's may run across the start
      if (!sp.closed) [s0, s1] = c - DOT / 2 < 0 ? [0, DOT] : c + DOT / 2 > L ? [L - DOT, L] : [c - DOT / 2, c + DOT / 2];
      else [s0, s1] = c - DOT / 2 < 0 ? [c - DOT / 2 + L, c + DOT / 2 + L] : [c - DOT / 2, c + DOT / 2];
    }
    const piece = s1 <= L + 1e-9 ? sliceSubPath(sp, uAt(T, s0), uAt(T, Math.min(L, s1))) : concatSubPaths(sliceSubPath(sp, uAt(T, s0), n), sliceSubPath(sp, 0, uAt(T, s1 - L)));
    if (piece) out.push(piece);
  }
  return out;
}

/** The dashes of a geometry, aligned to corners and path ends, as open sub-paths to stroke solid. */
export function alignedDashes(g: PathGeometry, dash: ReadonlyArray<number>): PathGeometry {
  return { fillRule: 'nonzero', subpaths: g.subpaths.flatMap((sp) => alignedDashesOfSubPath(sp, dash)) };
}

/** does this stroke draw dashes fitted to corners and path ends (a pattern with some length, set to 'corners')? */
export function hasAlignedDashes(s: { dash: ReadonlyArray<number>; dashAlign?: string }): boolean {
  return s.dashAlign === 'corners' && pairs(s.dash).reduce((x, y) => x + y, 0) > 0;
}

const cache = new WeakMap<object, { src: PathGeometry; out: PathGeometry }>();

/** alignedDashes, remembered per stroke object (strokes are immutable) and source line */
export function cachedAlignedDashes(g: PathGeometry, stroke: { dash: ReadonlyArray<number> }): PathGeometry {
  const hit = cache.get(stroke);
  if (hit && hit.src === g) return hit.out;
  const out = alignedDashes(g, stroke.dash);
  cache.set(stroke, { src: g, out });
  return out;
}
