import type { Tool, ToolCtx, ToolPointer } from './types';
import type { FormativeDocument, ID, PathNode } from '../core/document/types';
import type { Vec2 } from '../core/geometry/vec';
import type { Rect } from '../core/geometry/rect';
import { type Mat, about, apply, invert, multiply, rotation, scaling, translate } from '../core/geometry/matrix';
import { parentWorldMatrix, sortByRenderOrder, topLevelOnly, updateNode, walk, worldMatrix } from '../core/document/tree';
import { applyHomography, homographyFromPoints } from '../engine/raster/warp';
import { isValidQuad } from '../app/ops/distort';
import { mapGeometry } from '../core/geometry/projective';
import { selectionBounds } from './common';
import { constrain45 } from './snap';
import { ACCENT, drawSquareHandle, screenPoly } from './draw';

/**
 * Free Transform tool (E in the Illustrator preset; takeover §7). Around the
 * selection's bounding box:
 * - a corner scales (Shift: in proportion, Alt: about the centre);
 * - a side scales one way (Alt: about the centre); Ctrl/⌘ during the drag
 *   shears instead, the grabbed side following the pointer;
 * - inside moves (Shift: in steps of 45°), outside rotates about the centre
 *   (Shift: steps of 45°);
 * - Free Distort (the mode, or Ctrl/⌘ on a corner) moves one corner on its
 *   own; Perspective Distort (the mode, or Ctrl/⌘+Alt+Shift on a corner)
 *   moves the corner and the other end of its edge the opposite way. Both
 *   map path geometry through a projective transform (paths and groups of
 *   paths only: text has to be outlined first; live shapes become plain
 *   paths).
 * Each drag is one undo step.
 */

export type FreeTransformMode = 'free' | 'perspective' | 'distort';
type Hit = { kind: 'corner' | 'side'; index: number } | { kind: 'move' } | { kind: 'rotate' };
type Op = 'move' | 'rotate' | 'scale' | 'shear' | 'distort' | 'perspective';

interface Drag {
  hit: Hit;
  start: Vec2;
  box: Rect;
  ids: ID[];
  doc0: FormativeDocument;
  orig: Map<ID, Mat>;
  /** the paths a distort changes; null when something else is selected */
  leaves: ID[] | null;
  moved: boolean;
  quad: Vec2[] | null;
  op: Op | null;
  warned: boolean;
}
let drag: Drag | null = null;

const HANDLE = 6;
/** TL↔TR, BR↔BL: the other end of the corner's horizontal edge */
const HORIZONTAL_PARTNER = [1, 0, 3, 2];
/** TL↔BL, TR↔BR: the other end of the corner's vertical edge */
const VERTICAL_PARTNER = [3, 2, 1, 0];

function targets(ctx: ToolCtx): ID[] {
  const s = ctx.session;
  return s ? sortByRenderOrder(s.doc, topLevelOnly(s.doc, ctx.engine.editableSelection())) : [];
}

/** TL, TR, BR, BL */
export const corners = (b: Rect): Vec2[] => [
  { x: b.x, y: b.y }, { x: b.x + b.width, y: b.y }, { x: b.x + b.width, y: b.y + b.height }, { x: b.x, y: b.y + b.height },
];
/** top, right, bottom, left */
const sides = (b: Rect): Vec2[] => {
  const c = corners(b);
  return c.map((p, i) => ({ x: (p.x + c[(i + 1) % 4].x) / 2, y: (p.y + c[(i + 1) % 4].y) / 2 }));
};

function hitBox(ctx: ToolCtx, b: Rect, e: ToolPointer): Hit {
  const s = ctx.session!;
  const near = (w: Vec2) => {
    const p = s.worldToScreen(w);
    return Math.abs(p.x - e.screen.x) <= HANDLE && Math.abs(p.y - e.screen.y) <= HANDLE;
  };
  const ci = corners(b).findIndex(near);
  if (ci >= 0) return { kind: 'corner', index: ci };
  const si = sides(b).findIndex(near);
  if (si >= 0) return { kind: 'side', index: si };
  const w = e.world;
  return w.x >= b.x && w.x <= b.x + b.width && w.y >= b.y && w.y <= b.y + b.height ? { kind: 'move' } : { kind: 'rotate' };
}

/** the paths under these nodes; null when there is anything else (text, images, pixels, symbols, live groups) */
export function distortablePaths(doc: FormativeDocument, ids: ID[]): ID[] | null {
  const out: ID[] = [];
  let ok = true;
  for (const id of ids)
    walk(doc, (n) => {
      if (n.type === 'path') out.push(n.id);
      else if (n.type !== 'group' || n.live) ok = false;
    }, id);
  return ok && out.length ? out : null;
}

/** paths mapped through the projective transform taking the box's corners to `quad` (world coordinates) */
export function distortPaths(doc: FormativeDocument, leaves: ID[], box: Rect, quad: Vec2[]): FormativeDocument | null {
  if (!isValidQuad(quad)) return null;
  const H = homographyFromPoints(corners(box), quad);
  if (!H) return null;
  let d = doc;
  for (const id of leaves) {
    const n = doc.nodes[id] as PathNode;
    const W = worldMatrix(doc, id);
    const Wi = invert(W);
    if (!Wi) continue;
    const f = (p: Vec2) => apply(Wi, applyHomography(H, apply(W, p)));
    // a quarter of a pixel in world units, in the path's own units
    const tol = 0.25 / Math.sqrt(Math.abs(W[0] * W[3] - W[1] * W[2]) || 1);
    const g = mapGeometry(n.geometry, f, tol);
    if (!g) return null;
    d = updateNode(d, id, { geometry: g, shape: null });
  }
  return d;
}

/** the world-space matrix for an affine drag */
export function affineMatrix(op: Exclude<Op, 'distort' | 'perspective'>, hit: Hit, box: Rect, start: Vec2, p: Vec2, mods: { shift: boolean; alt: boolean }): Mat {
  const c = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const dx = p.x - start.x, dy = p.y - start.y;
  if (op === 'move') {
    const q = mods.shift ? constrain45(start, p) : p;
    return translate(q.x - start.x, q.y - start.y);
  }
  if (op === 'rotate') {
    let a = Math.atan2(p.y - c.y, p.x - c.x) - Math.atan2(start.y - c.y, start.x - c.x);
    if (mods.shift) a = Math.round(a / (Math.PI / 4)) * (Math.PI / 4);
    return about(rotation(a), c);
  }
  const clamp = (v: number) => (Math.abs(v) < 1e-3 ? (v < 0 ? -1e-3 : 1e-3) : v);
  if (hit.kind === 'corner') {
    const k = corners(box);
    const grabbed = k[hit.index];
    const o = mods.alt ? c : k[(hit.index + 2) % 4];
    const to = { x: grabbed.x + dx, y: grabbed.y + dy };
    let sx = Math.abs(grabbed.x - o.x) > 1e-9 ? (to.x - o.x) / (grabbed.x - o.x) : 1;
    let sy = Math.abs(grabbed.y - o.y) > 1e-9 ? (to.y - o.y) / (grabbed.y - o.y) : 1;
    if (mods.shift) {
      const m = Math.max(Math.abs(sx), Math.abs(sy));
      sx = Math.sign(sx || 1) * m;
      sy = Math.sign(sy || 1) * m;
    }
    return about(scaling(clamp(sx), clamp(sy)), o);
  }
  if (hit.kind !== 'side') return translate(0, 0);
  const sd = sides(box);
  const grabbed = sd[hit.index];
  const o = mods.alt ? c : sd[(hit.index + 2) % 4];
  const horizontalSide = hit.index % 2 === 0; // top or bottom
  if (op === 'shear') {
    // the grabbed side slides along itself; the opposite side (or the centre with Alt) stays
    if (horizontalSide) {
      const h = grabbed.y - o.y;
      return Math.abs(h) < 1e-9 ? translate(0, 0) : about([1, 0, dx / h, 1, 0, 0], o);
    }
    const w = grabbed.x - o.x;
    return Math.abs(w) < 1e-9 ? translate(0, 0) : about([1, dy / w, 0, 1, 0, 0], o);
  }
  if (horizontalSide) {
    const h = grabbed.y - o.y;
    return about(scaling(1, clamp(Math.abs(h) > 1e-9 ? (grabbed.y + dy - o.y) / h : 1)), o);
  }
  const w = grabbed.x - o.x;
  return about(scaling(clamp(Math.abs(w) > 1e-9 ? (grabbed.x + dx - o.x) / w : 1), 1), o);
}

/** where the box's corners go for a distort drag of corner `i` */
export function distortQuad(op: 'distort' | 'perspective', i: number, box: Rect, dx: number, dy: number): Vec2[] {
  const q = corners(box);
  if (op === 'distort') {
    q[i] = { x: q[i].x + dx, y: q[i].y + dy };
    return q;
  }
  if (Math.abs(dx) >= Math.abs(dy)) {
    q[i] = { ...q[i], x: q[i].x + dx };
    const j = HORIZONTAL_PARTNER[i];
    q[j] = { ...q[j], x: q[j].x - dx };
  } else {
    q[i] = { ...q[i], y: q[i].y + dy };
    const j = VERTICAL_PARTNER[i];
    q[j] = { ...q[j], y: q[j].y - dy };
  }
  return q;
}

function opFor(ctx: ToolCtx, hit: Hit, e: ToolPointer): Op {
  if (hit.kind === 'move' || hit.kind === 'rotate') return hit.kind;
  if (hit.kind === 'side') return e.mod ? 'shear' : 'scale';
  const mode = ctx.engine.state.options.freeTransform.mode;
  if ((e.mod && e.alt && e.shift) || mode === 'perspective') return 'perspective';
  if (e.mod || mode === 'distort') return 'distort';
  return 'scale';
}

export const freeTransformTool: Tool = {
  meta: { id: 'freeTransform', icon: 'freeTransform', workspaces: ['vector', 'hybrid', 'illustration', 'typography'], maturity: 'stable', requires: 'vector' },
  cursor(ctx, e) {
    const s = ctx.session;
    if (!s || !e) return 'default';
    const b = selectionBounds(s, targets(ctx));
    if (!b) return 'default';
    const h = drag?.hit ?? hitBox(ctx, b, e);
    if (h.kind === 'move') return 'move';
    if (h.kind === 'rotate') return 'crosshair';
    if (h.kind === 'side') return h.index % 2 === 0 ? 'ns-resize' : 'ew-resize';
    return h.index % 2 === 0 ? 'nwse-resize' : 'nesw-resize';
  },
  activate(ctx) {
    ctx.engine.ui.requestRender();
  },
  down(ctx, e) {
    const s = ctx.session;
    if (!s || e.button !== 0) return;
    const ids = targets(ctx);
    const box = ids.length ? selectionBounds(s, ids) : null;
    if (!box) {
      ctx.engine.toast('info', 'toast.transformNeedsSelection');
      return;
    }
    drag = {
      hit: hitBox(ctx, box, e), start: e.world, box, ids, doc0: s.doc,
      orig: new Map(ids.map((id) => [id, worldMatrix(s.doc, id)])), leaves: distortablePaths(s.doc, ids),
      moved: false, quad: null, op: null, warned: false,
    };
  },
  move(ctx, e) {
    const s = ctx.session;
    const d = drag;
    if (!s || !d || !e.buttons) return;
    if (!d.moved) {
      if (Math.hypot(e.world.x - d.start.x, e.world.y - d.start.y) * s.viewport.zoom < 3) return;
      d.moved = true;
      s.begin('history.freeTransform');
    }
    const op = opFor(ctx, d.hit, e);
    d.op = op;
    d.quad = null;
    if ((op === 'distort' || op === 'perspective') && d.hit.kind === 'corner') {
      if (!d.leaves) {
        if (!d.warned) ctx.engine.toast('error', 'error.distortPathsOnly');
        d.warned = true;
        s.update(() => d.doc0);
        ctx.engine.ui.requestRender();
        return;
      }
      const q = distortQuad(op, d.hit.index, d.box, e.world.x - d.start.x, e.world.y - d.start.y);
      const next = distortPaths(d.doc0, d.leaves, d.box, q);
      // a folded quad keeps the last good shape
      if (next) {
        d.quad = q;
        s.update(() => next);
      }
      ctx.engine.ui.requestRender();
      return;
    }
    const D = affineMatrix(op as Exclude<Op, 'distort' | 'perspective'>, d.hit, d.box, d.start, e.world, e);
    s.update(() => {
      let doc = d.doc0;
      for (const [id, wm] of d.orig) {
        const pinv = invert(parentWorldMatrix(doc, id));
        if (!pinv) continue;
        const t = multiply(pinv, multiply(D, wm));
        if (t.every(Number.isFinite)) doc = updateNode(doc, id, { transform: t });
      }
      return doc;
    });
    ctx.engine.ui.requestRender();
  },
  up(ctx) {
    const s = ctx.session;
    const d = drag;
    drag = null;
    if (!s || !d?.moved) return;
    ctx.engine.guard(() => {
      if (s.doc === d.doc0) s.cancel();
      else s.commit();
    });
    ctx.engine.ui.requestRender();
  },
  cancel(ctx) {
    if (drag?.moved && ctx.session?.inTransaction) ctx.session.cancel();
    drag = null;
    ctx.engine.ui.requestRender();
  },
  overlay(ctx, g) {
    const s = ctx.session;
    if (!s) return;
    const ids = targets(ctx);
    const b = ids.length ? selectionBounds(s, ids) : null;
    if (!b) return;
    const quad = drag?.quad ?? corners(b);
    const sq = quad.map((p) => s.worldToScreen(p));
    g.save();
    g.strokeStyle = ACCENT;
    g.lineWidth = 1;
    screenPoly(g, sq);
    g.stroke();
    g.restore();
    for (const p of sq) drawSquareHandle(g, p);
    if (!drag?.quad) for (const p of sides(b)) drawSquareHandle(g, s.worldToScreen(p), 6);
  },
};
