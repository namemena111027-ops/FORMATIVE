import type { PaintAppearance, PathNode } from './types';
import { applyPathEffects } from '../geometry/vectorEffects';
import { transformGeometry, type PathGeometry } from '../geometry/path';
import { invert, type Mat } from '../geometry/matrix';

export const hasPathEffects = (n: PathNode): boolean => !!n.pathEffects?.some((e) => e.enabled);

const cache = new WeakMap<PathGeometry, { fx: PathNode['pathEffects']; lin: string; out: PathGeometry }>();

/**
 * The outline that is drawn, exported and hit-tested for a path: its geometry
 * with the enabled vector effects applied in order. Effect sizes are measured
 * in the parent's units (the document's, for an object not inside a scaled
 * group): the effects run on the geometry after the object's own scale,
 * rotation and shear, and the result is mapped back. Moving the object does
 * not recompute them.
 */
export function displayGeometry(n: PathNode): PathGeometry {
  if (!hasPathEffects(n)) return n.geometry;
  const t = n.transform;
  const lin = `${t[0]},${t[1]},${t[2]},${t[3]}`;
  const c = cache.get(n.geometry);
  if (c && c.fx === n.pathEffects && c.lin === lin) return c.out;
  const L: Mat = [t[0], t[1], t[2], t[3], 0, 0];
  const inv = invert(L);
  const fx = n.pathEffects ?? [];
  const out = inv ? transformGeometry(applyPathEffects(transformGeometry(n.geometry, L), fx), inv) : applyPathEffects(n.geometry, fx);
  cache.set(n.geometry, { fx: n.pathEffects, lin, out });
  return out;
}

const paintCache = new WeakMap<object, { base: PathGeometry; lin: string; out: PathGeometry }>();

/**
 * The outline one fill or stroke is drawn on (format v20): the object's drawn
 * outline (`displayGeometry`) with that paint's own vector effects applied, in
 * the same units as the object's effects. Without paint effects it is the
 * object's outline itself.
 */
export function paintGeometry(n: PathNode, p: PaintAppearance): PathGeometry {
  const base = displayGeometry(n);
  const fx = p.pathEffects;
  if (!fx?.some((e) => e.enabled)) return base;
  const t = n.transform;
  const lin = `${t[0]},${t[1]},${t[2]},${t[3]}`;
  const c = paintCache.get(p);
  if (c && c.base === base && c.lin === lin) return c.out;
  const L: Mat = [t[0], t[1], t[2], t[3], 0, 0];
  const inv = invert(L);
  const out = inv ? transformGeometry(applyPathEffects(transformGeometry(base, L), fx), inv) : applyPathEffects(base, fx);
  paintCache.set(p, { base, lin, out });
  return out;
}
