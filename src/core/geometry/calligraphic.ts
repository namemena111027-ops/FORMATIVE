import { type Mat, apply, invert } from './matrix';
import { flattenGeometry, type PathGeometry } from './path';
import { robustUnion, strokePieces } from './offset';
import { regionToGeometry } from './boolean';

/**
 * Calligraphic brushes (takeover §10): the stroke is what an elliptical nib
 * leaves when it is dragged along the path without turning — thick where the
 * path runs across the nib, thin where it runs along it.
 *
 * The nib is an ellipse as long as the stroke width, turned by `angle`
 * degrees, `roundness` times as wide as it is long. An ellipse is a circle
 * pushed through a linear map A (turn × squash), and dragging a shape along
 * a path commutes with linear maps, so the area swept is A applied to what a
 * round pen of the stroke width sweeps along A⁻¹·path: an ordinary stroke
 * outline with round caps and joins. Exact up to the outline's own curve
 * fitting. The pieces of that outline are mapped back to the page before
 * they are united, where they are well-shaped; the union cannot fail (see
 * robustUnion).
 */

export interface CalligraphicBrush {
  type: 'calligraphic';
  /** the nib's long axis, degrees counter-clockwise from the x axis (−180 … 180) */
  angle: number;
  /** short axis ÷ long axis (0.01 … 1; 1 is a round nib) */
  roundness: number;
}

export const ROUNDNESS_MIN = 0.01;

/** the linear map that turns a circle into the nib (y axis down: a positive angle turns counter-clockwise on screen) */
export function nibMatrix(angleDeg: number, roundness: number): Mat {
  const a = (-angleDeg * Math.PI) / 180;
  const r = Math.max(ROUNDNESS_MIN, Math.min(1, Number.isFinite(roundness) ? roundness : 1));
  const c = Math.cos(a), s = Math.sin(a);
  return [c, s, -s * r, c * r, 0, 0];
}

/** the filled outline a calligraphic stroke of this width paints along `g` */
export function calligraphicOutline(g: PathGeometry, width: number, brush: Pick<CalligraphicBrush, 'angle' | 'roundness'>): PathGeometry {
  const A = nibMatrix(brush.angle, brush.roundness);
  const inv = invert(A);
  if (!inv || !(width > 0)) return { fillRule: 'nonzero', subpaths: [] };
  // flattened on the page (A only shrinks lengths, so the error stays within the tolerance), then into the round pen's space
  const lines = flattenGeometry(g, 0.02).map((pl) => ({ points: pl.points.map((p) => apply(inv, p)), closed: pl.closed }));
  const pieces = strokePieces(lines, width / 2, 'round', 'round').map((poly) => poly.map((ring) => ring.map(([x, y]) => [A[0] * x + A[2] * y, A[1] * x + A[3] * y] as [number, number])));
  return regionToGeometry(robustUnion(pieces), 0.05);
}

const cache = new WeakMap<object, { src: PathGeometry; out: PathGeometry }>();

/** calligraphicOutline, remembered per stroke object (strokes are immutable) and source line */
export function cachedCalligraphicOutline(g: PathGeometry, stroke: { width: number; brush?: CalligraphicBrush | null }): PathGeometry {
  const hit = cache.get(stroke);
  if (hit && hit.src === g) return hit.out;
  const out = stroke.brush ? calligraphicOutline(g, stroke.width, stroke.brush) : { fillRule: 'nonzero' as const, subpaths: [] };
  cache.set(stroke, { src: g, out });
  return out;
}
