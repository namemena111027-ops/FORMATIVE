import type { EditorEngine } from '../app/engine';
import type { DocSession } from '../app/session';
import type { Fill, FormativeDocument, ID, SceneNode, GroupNode, Stroke } from '../core/document/types';
import { isEffectivelyLocked, worldMatrix, ancestors } from '../core/document/tree';
import { type Mat, apply, invert, meanScale, multiply } from '../core/geometry/matrix';
import { distanceToOutline, pointInGeometry, type PathGeometry } from '../core/geometry/path';
import { type Rect, BoundsBuilder, rectContainsPoint, rectsIntersect, rectContainsRect, transformRect } from '../core/geometry/rect';
import type { Vec2 } from '../core/geometry/vec';
import { TOL } from '../core/geometry/tolerance';
import { symbolView } from '../core/document/symbols';
import { isolationScope } from '../app/ops/isolation';
import { liveViewOf, localBounds, worldBounds } from '../engine/render/bounds';
import { displayGeometry, paintGeometry } from '../core/document/pathEffects';
import { hasPaintEffects } from '../core/document/appearance';
import { cachedArrowParts, hasArrowheads } from '../core/geometry/arrowheads';
import { locateOnPath, profileAt, sortedProfile } from '../core/geometry/widthPoints';
import { cachedCalligraphicOutline } from '../core/geometry/calligraphic';

/** does the point hit these fills / strokes drawn on outline `g` (local units)? */
function hitPaints(g: PathGeometry, fills: Fill[], strokes: Stroke[], lp: Vec2, ltol: number): boolean {
  const hasFill = fills.some((f) => f.enabled && f.paint.type !== 'none');
    if (hasFill && pointInGeometry(g, lp)) return true;
    const sw = Math.max(0, ...strokes.filter((x) => x.enabled && !x.widthProfile?.length && !x.brush).map((x) => x.width));
    if (distanceToOutline(g, lp) <= sw / 2 + ltol) return true;
    // a variable-width stroke: as wide as its width points make it where the pointer is closest
    const varying = strokes.filter((x) => x.enabled && x.width > 0 && x.widthProfile?.length);
    if (varying.length) {
      const loc = locateOnPath(g, lp);
      if (loc && varying.some((x) => loc.distance <= (x.width * profileAt(sortedProfile(x.widthProfile), loc.t)) / 2 + ltol)) return true;
    }
    // a calligraphic brush: inside the area its nib sweeps (or within the tolerance of the line)
    for (const x of strokes) {
      if (!x.enabled || x.width <= 0 || !x.brush) continue;
      const line = hasArrowheads(x) ? cachedArrowParts(g, x).line : g;
      if (distanceToOutline(line, lp) <= ltol || pointInGeometry(cachedCalligraphicOutline(line, x), lp)) return true;
    }
    // arrowheads are painted, so they can be clicked
    return strokes.some((x) => x.enabled && x.width > 0 && hasArrowheads(x) && pointInGeometry(cachedArrowParts(g, x).heads, lp));
}

/** Hit test a single (leaf) node at a world point. tol is in world units. */
export function hitNode(s: DocSession, n: SceneNode, wp: Vec2, tol: number, wm?: Mat, doc = s.doc): boolean {
  const m = wm ?? worldMatrix(doc, n.id);
  const inv = invert(m);
  if (!inv) return false;
  const lp = apply(inv, wp);
  const ltol = tol / Math.max(1e-9, meanScale(m));
  switch (n.type) {
    case 'path': {
      // Outline view shows no fill or stroke width: only the path line itself is hit
      if (s.outlineView) return distanceToOutline(n.geometry, lp) <= ltol;
      // v20: a fill or stroke with vector effects of its own is hit on its own outline
      if (n.fills.some(hasPaintEffects) || n.strokes.some(hasPaintEffects)) {
        const plain = { fills: n.fills.filter((p) => !hasPaintEffects(p)), strokes: n.strokes.filter((p) => !hasPaintEffects(p)) };
        if (hitPaints(displayGeometry(n), plain.fills, plain.strokes, lp, ltol)) return true;
        return n.fills.some((f) => hasPaintEffects(f) && hitPaints(paintGeometry(n, f), [f], [], lp, ltol)) || n.strokes.some((x) => hasPaintEffects(x) && hitPaints(paintGeometry(n, x), [], [x], lp, ltol));
      }
      return hitPaints(displayGeometry(n), n.fills, n.strokes, lp, ltol);
    }
    case 'text':
    case 'image': {
      const b = localBounds(doc, n, s.res.measurer);
      return !!b && rectContainsPoint({ x: b.x - ltol, y: b.y - ltol, width: b.width + 2 * ltol, height: b.height + 2 * ltol }, lp);
    }
    case 'raster': {
      if (lp.x < 0 || lp.y < 0 || lp.x >= n.width || lp.y >= n.height) return false;
      const surf = s.res.rasters.get(n.rasterId);
      if (!surf || s.outlineView) return true; // Outline view draws pixel layers as boxes
      // transparent pixels pass clicks through (§42)
      const r = Math.max(1, Math.ceil(ltol));
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if ((surf.getPixel(Math.floor(lp.x) + dx, Math.floor(lp.y) + dy)[3] ?? 0) > 8) return true;
      return false;
    }
    case 'group': {
      // a live Repeat / Blend is hit on its generated copies too
      const lv = liveViewOf(doc, n, s.res.measurer);
      if (lv) return hitNode(s, lv.group, wp, tol, m, lv.doc);
      return n.children.some((c) => {
        const cn = doc.nodes[c];
        return cn && cn.visible && hitNode(s, cn, wp, tol, multiply(m, cn.transform), doc);
      });
    }
    case 'symbol': {
      // an instance is hit where its definition's content is hit
      const v = symbolView(doc, n);
      return !!v && hitNode(s, v.group, wp, tol, m, v.doc);
    }
    case 'adjustment':
      return false;
  }
}

/**
 * Top-most hit at a world point. `deep` returns the leaf; otherwise the
 * top-level child of `scope` (root or an entered group) is returned.
 */
export function hitTest(s: DocSession, wp: Vec2, opts: { deep?: boolean; scope?: ID; skipLocked?: boolean; tolScreen?: number; below?: ID } = {}): ID | null {
  const tol = (opts.tolScreen ?? TOL.hitScreenPx) / s.viewport.zoom;
  // in isolation mode nothing outside the isolated group can be picked
  const scope = opts.scope ?? isolationScope(s);
  let passedBelow = !opts.below;
  const visit = (gid: ID, wm: Mat): ID | null => {
    const g = s.doc.nodes[gid] as GroupNode;
    for (let i = g.children.length - 1; i >= 0; i--) {
      const n = s.doc.nodes[g.children[i]];
      if (!n || !n.visible) continue;
      const m = multiply(wm, n.transform);
      if (n.type === 'group' && opts.deep) {
        const r = visit(n.id, m);
        if (r) return r;
        continue;
      }
      if (opts.skipLocked !== false && isEffectivelyLocked(s.doc, n.id)) continue;
      if (hitNode(s, n, wp, tol, m)) {
        if (!passedBelow) {
          if (n.id === opts.below) passedBelow = true;
          continue;
        }
        return n.id;
      }
    }
    return null;
  };
  return visit(scope, scope === s.doc.rootId ? s.doc.nodes[scope].transform : worldMatrix(s.doc, scope));
}

/** All nodes (top-level in scope; with `deep`, the objects inside groups instead) whose bounds intersect / are contained in a world rect. */
export function nodesInRect(s: DocSession, r: Rect, mode: 'intersect' | 'contain' = 'intersect', scope?: ID, deep = false): ID[] {
  const out: ID[] = [];
  const visit = (gid: ID) => {
    for (const id of (s.doc.nodes[gid] as GroupNode).children) {
      const n = s.doc.nodes[id];
      if (!n || !n.visible || isEffectivelyLocked(s.doc, id) || n.type === 'adjustment') continue;
      if (deep && n.type === 'group') {
        visit(id);
        continue;
      }
      const b = worldBounds(s.doc, id, s.res.measurer, false);
      if (!b) continue;
      if (mode === 'contain' ? rectContainsRect(r, b) : rectsIntersect(r, b)) out.push(id);
    }
  };
  visit(scope ?? isolationScope(s));
  return out;
}

/** Axis-aligned world bounds of the selection (geometry only). */
export function selectionBounds(s: DocSession, ids = s.selection): Rect | null {
  const b = new BoundsBuilder();
  for (const id of ids) b.addRect(worldBounds(s.doc, id, s.res.measurer, false));
  return b.rect();
}

/**
 * Oriented selection frame: for a single node the frame follows its rotation
 * (local bounds × world matrix); for several nodes it is axis-aligned.
 */
export function selectionFrame(s: DocSession, ids = s.selection): { local: Rect; matrix: Mat } | null {
  if (ids.length === 1) {
    const n = s.doc.nodes[ids[0]];
    if (n && n.type !== 'adjustment') {
      const lb = localBounds(s.doc, n, s.res.measurer);
      if (lb) return { local: lb, matrix: worldMatrix(s.doc, n.id) };
    }
  }
  const r = selectionBounds(s, ids);
  return r ? { local: r, matrix: [1, 0, 0, 1, 0, 0] } : null;
}

export function topLevelInScope(doc: FormativeDocument, id: ID, scope: ID): ID {
  const chain = [id, ...ancestors(doc, id)];
  const idx = chain.indexOf(scope);
  return idx > 0 ? chain[idx - 1] : id;
}

export function worldRectOfFrame(f: { local: Rect; matrix: Mat }): Rect {
  return transformRect(f.local, f.matrix);
}

/** How far an arrow key moves the selection or anchors: Preferences ▸ Keyboard Increment (document px), ten times with Shift. */
export function keyStep(engine: EditorEngine, shift: boolean): number {
  const inc = engine.state.view.keyIncrement;
  const step = inc && Number.isFinite(inc) && inc > 0 ? inc : 1;
  return shift ? step * 10 : step;
}
