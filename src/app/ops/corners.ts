import type { EditorEngine } from '../engine';
import type { FormativeDocument, ID, PathNode } from '../../core/document/types';
import { updateNode } from '../../core/document/tree';
import { CORNER_TYPES, type CornerType, type Corners4, type ShapeParams, rectCornerTypes, rectRadii, shapeToGeometry } from '../../core/geometry/shapes';

/**
 * Live corners of rectangles (Illustrator: Properties ▸ Rectangle, the
 * corner widgets): a radius and a type (round, inverted round, chamfer) for
 * each corner. Four equal radii are stored as the one `radius`, four round
 * corners as no `cornerTypes`, so plain rounded rectangles stay as they were.
 */

export type RectShape = Extract<ShapeParams, { kind: 'rect' }>;

/** the live rectangle with this id, or null */
export function liveRect(doc: FormativeDocument, id: ID): { node: PathNode; shape: RectShape } | null {
  const n = doc.nodes[id];
  return n?.type === 'path' && n.shape?.kind === 'rect' ? { node: n, shape: n.shape } : null;
}

const same = <T>(xs: readonly T[]) => xs.every((x) => x === xs[0]);

/** the rectangle's shape with these radii and corner types, stored in the compact form when they are all alike */
export function withCorners(sh: RectShape, radii: readonly number[], types: readonly CornerType[]): RectShape {
  const r = radii.map((v) => (Number.isFinite(v) ? Math.max(0, v) : 0)) as Corners4<number>;
  const t = types.map((x) => (CORNER_TYPES.includes(x) ? x : 'round')) as Corners4<CornerType>;
  return {
    ...sh,
    radius: same(r) ? r[0] : sh.radius,
    radii: same(r) ? null : r,
    cornerTypes: same(t) && t[0] === 'round' ? null : t,
  };
}

/**
 * Change a live rectangle's corners: `radius` or `type` with `corner` null
 * changes all four, with a corner index (0 top-left … 3 bottom-left) only
 * that one. Typing in a field merges into one undo step.
 */
export function setRectCorner(engine: EditorEngine, id: ID, corner: number | null, patch: { radius?: number; type?: CornerType }): void {
  const s = engine.requireActive();
  const lr = liveRect(s.doc, id);
  if (!lr) throw new Error('error.notLiveRect');
  const radii = rectRadii(lr.shape);
  const types = rectCornerTypes(lr.shape);
  for (let i = 0; i < 4; i++) {
    if (corner !== null && corner !== i) continue;
    if (patch.radius !== undefined) radii[i] = patch.radius;
    if (patch.type !== undefined) types[i] = patch.type;
  }
  const next = withCorners(lr.shape, radii, types);
  s.execute('history.cornerRadius', (d) => updateNode<PathNode>(d, id, { shape: next, geometry: shapeToGeometry(next) }), `shape:${id}`);
}

/** the next corner type in Illustrator's Alt-click order: round → inverted round → chamfer → round */
export const nextCornerType = (t: CornerType): CornerType => CORNER_TYPES[(CORNER_TYPES.indexOf(t) + 1) % CORNER_TYPES.length];
