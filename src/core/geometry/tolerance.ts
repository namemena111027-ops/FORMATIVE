/**
 * Numeric tolerances. Different quantities use different tolerances (spec §84):
 * a single magic epsilon for everything hides bugs.
 */
export const TOL = {
  /** Document-space coordinate equality (px). */
  coord: 1e-6,
  /** Angles (radians). */
  angle: 1e-9,
  /** Matrix determinant below which a transform is considered degenerate. */
  determinant: 1e-12,
  /** Default curve flattening tolerance in document px (max chord deviation). */
  flatten: 0.25,
  /** Path length comparisons (relative). */
  lengthRel: 1e-4,
  /** Pixel channel difference allowed in rendering comparisons (0..255). */
  pixel: 2,
  /** Snapping distance in screen px (converted by zoom at use site). */
  snapScreenPx: 6,
  /** Hit-test distance in screen px for thin strokes / anchors. */
  hitScreenPx: 5,
  /** Anchor handle grab radius in screen px. */
  anchorScreenPx: 6,
} as const;

export const approxEq = (a: number, b: number, eps: number = TOL.coord): boolean => Math.abs(a - b) <= eps;

/** Clamp a number and replace NaN/Infinity with a fallback so bad math never enters a document. */
export function sanitizeNumber(v: number, fallback = 0, min = -1e9, max = 1e9): number {
  if (!Number.isFinite(v)) return fallback;
  return v < min ? min : v > max ? max : v;
}
