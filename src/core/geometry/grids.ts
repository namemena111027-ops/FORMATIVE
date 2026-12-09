import type { PathGeometry } from './path';
import { corner } from './path';
import { ellipseSubPath, rectSubPath } from './shapes';

/**
 * Rectangular and polar grids (Illustrator's Rectangular Grid and Polar Grid
 * tools, takeover §6). A grid is drawn as ordinary paths that the tools put
 * in one group, so nothing new is stored in the file.
 *
 * Skew (−100…100 %) moves the dividers towards one side: 0 spaces them
 * evenly; at 100 % a divider at fraction t of the way across sits at t⁴
 * (bunched at the start), at −100 % at 1 − (1 − t)⁴ (bunched at the end).
 * In between the exponent is 2^(|skew| / 50). This curve is FORMATIVE's own:
 * it is not claimed to match Illustrator's numbers.
 */

export const MAX_DIVIDERS = 200;

export interface RectGridParams {
  x: number;
  y: number;
  width: number;
  height: number;
  /** lines across, between the top and bottom edges */
  hDividers: number;
  /** lines down, between the left and right edges */
  vDividers: number;
  /** + bunches horizontal dividers towards the top, − towards the bottom */
  hSkew: number;
  /** + bunches vertical dividers towards the left, − towards the right */
  vSkew: number;
  /** the outer edges are one closed rectangle (otherwise four separate lines) */
  frame: boolean;
  /** fill the grid area with the current fill colour */
  fill: boolean;
}

export interface PolarGridParams {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  /** ellipses inside the outer one */
  concentric: number;
  /** lines from the centre to the outer ellipse */
  radial: number;
  /** + bunches the ellipses towards the centre, − towards the edge */
  concentricSkew: number;
  /** + bunches the radial lines towards the start (the top, going clockwise), − towards the end */
  radialSkew: number;
  /** the ellipses are one compound path (even-odd: filled rings alternate) */
  compound: boolean;
  fill: boolean;
}

export type GridRole = 'frame' | 'backdrop' | 'line' | 'ellipse' | 'rings' | 'radial';

export interface GridPiece {
  role: GridRole;
  geometry: PathGeometry;
  /** takes the fill colour (only when the grid is filled) */
  filled: boolean;
  /** takes the stroke */
  stroked: boolean;
}

const clampCount = (n: number) => Math.max(0, Math.min(MAX_DIVIDERS, Math.round(Number.isFinite(n) ? n : 0)));

/** where a divider at fraction t (0…1) goes with this skew */
export function skewed(t: number, skew: number): number {
  const s = Math.max(-100, Math.min(100, Number.isFinite(skew) ? skew : 0));
  if (!s) return t;
  const k = Math.pow(2, Math.abs(s) / 50);
  return s > 0 ? Math.pow(t, k) : 1 - Math.pow(1 - t, k);
}

/** the n divider fractions strictly between 0 and 1 */
export function dividerFractions(n: number, skew: number): number[] {
  const c = clampCount(n);
  const out: number[] = [];
  for (let i = 1; i <= c; i++) out.push(skewed(i / (c + 1), skew));
  return out;
}

const line = (x1: number, y1: number, x2: number, y2: number): PathGeometry => ({
  fillRule: 'nonzero',
  subpaths: [{ closed: false, points: [corner(x1, y1), corner(x2, y2)] }],
});

/** Bottom to top: the frame (or a fill backdrop / the outer edges), the horizontal lines, the vertical lines. */
export function rectGrid(p: RectGridParams): GridPiece[] {
  const { x, y, width: w, height: h } = p;
  const out: GridPiece[] = [];
  if (p.frame) out.push({ role: 'frame', geometry: { fillRule: 'nonzero', subpaths: [rectSubPath(x, y, w, h)] }, filled: p.fill, stroked: true });
  else if (p.fill) out.push({ role: 'backdrop', geometry: { fillRule: 'nonzero', subpaths: [rectSubPath(x, y, w, h)] }, filled: true, stroked: false });
  const hs = dividerFractions(p.hDividers, p.hSkew);
  // vertical skew: + is towards the left, so the fractions run from the left edge
  const vs = dividerFractions(p.vDividers, p.vSkew);
  const rows = p.frame ? hs : [0, ...hs, 1];
  const cols = p.frame ? vs : [0, ...vs, 1];
  for (const t of rows) out.push({ role: 'line', geometry: line(x, y + t * h, x + w, y + t * h), filled: false, stroked: true });
  for (const t of cols) out.push({ role: 'line', geometry: line(x + t * w, y, x + t * w, y + h), filled: false, stroked: true });
  return out;
}

/** Bottom to top: the ellipses (outermost first) or one compound path of them, then the radial lines. */
export function polarGrid(p: PolarGridParams): GridPiece[] {
  const { cx, cy, rx, ry } = p;
  const out: GridPiece[] = [];
  // concentric skew: + is towards the centre, so the fractions run outwards from it
  const radii = [...dividerFractions(p.concentric, p.concentricSkew), 1].reverse();
  if (p.compound) {
    out.push({ role: 'rings', geometry: { fillRule: 'evenodd', subpaths: radii.map((f) => ellipseSubPath(cx, cy, rx * f, ry * f)) }, filled: p.fill, stroked: true });
  } else {
    for (const f of radii) out.push({ role: 'ellipse', geometry: { fillRule: 'nonzero', subpaths: [ellipseSubPath(cx, cy, rx * f, ry * f)] }, filled: p.fill, stroked: true });
  }
  const n = clampCount(p.radial);
  for (let i = 0; i < n; i++) {
    // from the top, clockwise on screen (y points down); evenly spaced unless skewed
    const a = -Math.PI / 2 + 2 * Math.PI * skewed(i / n, p.radialSkew);
    out.push({ role: 'radial', geometry: line(cx, cy, cx + rx * Math.cos(a), cy + ry * Math.sin(a)), filled: false, stroked: true });
  }
  return out;
}
