import type { Tool, ToolCtx, ToolPointer } from './types';
import type { ToolId, ToolOptions } from '../app/types';
import type { GroupNode, ID, PathNode, RGBA, SceneNode } from '../core/document/types';
import { createGroup, createPath, makeFill, makeStroke, solid } from '../core/document/factory';
import { insertSubtree, removeNodes, worldMatrix } from '../core/document/tree';
import { apply, invert } from '../core/geometry/matrix';
import type { Vec2 } from '../core/geometry/vec';
import { MAX_DIVIDERS, polarGrid, rectGrid, type GridPiece } from '../core/geometry/grids';
import { clearSnap, snapPoint } from './snap';
import { label } from './draw';

/**
 * Rectangular Grid and Polar Grid tools (takeover §6). Drag out the grid's
 * bounds (Shift: square / circle, Alt: from the centre); while dragging,
 * ↑ / ↓ add or remove horizontal (concentric) dividers and → / ← vertical
 * (radial) ones. A click without a drag draws a 100 px grid centred there.
 * The grid is a group of ordinary paths with the current stroke (1 px black
 * when there is none, so the lines show) and, with Fill Grid, the current
 * fill. One undo step per grid.
 */

type Kind = 'rectGrid' | 'polarGrid';

const BLACK: RGBA = { r: 0, g: 0, b: 0, a: 1 };
const NAMES: Record<Kind, string> = { rectGrid: 'Rectangular Grid', polarGrid: 'Polar Grid' };
const PIECE_NAMES: Record<GridPiece['role'], string> = {
  frame: 'Grid Frame', backdrop: 'Grid Fill', line: 'Grid Line', ellipse: 'Grid Ellipse', rings: 'Grid Rings', radial: 'Radial Line',
};

interface Drag {
  start: Vec2;
  last: ToolPointer | null;
  groupId: ID | null;
  parent: ID;
  index: number | undefined;
  clipped?: boolean;
}
let drag: Drag | null = null;

/** arrow key → [which count (0: horizontal / concentric, 1: vertical / radial), change] */
const ARROWS: Record<string, [0 | 1, number]> = { ArrowUp: [0, 1], ArrowDown: [0, -1], ArrowRight: [1, 1], ArrowLeft: [1, -1] };

function toParentSpace(ctx: ToolCtx, w: Vec2, parent: ID): Vec2 {
  const s = ctx.session!;
  const inv = invert(parent === s.doc.rootId ? s.doc.nodes[s.doc.rootId].transform : worldMatrix(s.doc, parent));
  return inv ? apply(inv, w) : w;
}

/** the grid's box from the drag (parent coordinates), with Shift / Alt as for the shape tools */
export function gridBox(a: Vec2, b: Vec2, shift: boolean, alt: boolean): { x: number; y: number; width: number; height: number } {
  let x1 = b.x, y1 = b.y;
  if (shift) {
    const d = Math.max(Math.abs(x1 - a.x), Math.abs(y1 - a.y));
    x1 = a.x + Math.sign(x1 - a.x || 1) * d;
    y1 = a.y + Math.sign(y1 - a.y || 1) * d;
  }
  const x0 = alt ? a.x - (x1 - a.x) : a.x;
  const y0 = alt ? a.y - (y1 - a.y) : a.y;
  return { x: Math.min(x0, x1), y: Math.min(y0, y1), width: Math.abs(x1 - x0), height: Math.abs(y1 - y0) };
}

/** the pieces of a grid in this box with these options */
export function gridPieces(kind: Kind, box: { x: number; y: number; width: number; height: number }, o: ToolOptions): GridPiece[] {
  if (kind === 'rectGrid') return rectGrid({ ...box, ...o.rectGrid });
  const g = o.polarGrid;
  return polarGrid({ cx: box.x + box.width / 2, cy: box.y + box.height / 2, rx: box.width / 2, ry: box.height / 2, ...g });
}

/** a group (with this id, when given) holding the pieces as paths; `nodes[0]` is the group */
export function gridNodes(kind: Kind, pieces: GridPiece[], style: { fill: RGBA | null; stroke: RGBA | null; strokeWidth: number }, groupId?: ID): SceneNode[] {
  const group: GroupNode = createGroup(NAMES[kind]);
  if (groupId) group.id = groupId;
  const stroke = style.stroke ? makeStroke(solid(style.stroke), style.strokeWidth) : makeStroke(solid(BLACK), 1);
  const kids: PathNode[] = pieces.map((p) => {
    const n = createPath(p.geometry, {
      name: PIECE_NAMES[p.role],
      fills: p.filled && style.fill ? [makeFill(solid(style.fill))] : [],
      strokes: p.stroked ? [{ ...stroke }] : [],
    });
    n.parent = group.id;
    return n;
  });
  group.children = kids.map((k) => k.id);
  return [group, ...kids];
}

function build(ctx: ToolCtx, kind: Kind, e: ToolPointer, groupId?: ID): SceneNode[] {
  const s = ctx.session!;
  const st = ctx.engine.state;
  const d = drag!;
  const a = toParentSpace(ctx, d.start, d.parent);
  const b = toParentSpace(ctx, snapPoint(ctx.engine, s, e.world), d.parent);
  return gridNodes(kind, gridPieces(kind, gridBox(a, b, e.shift, e.alt), st.options), st, groupId);
}

function redraw(ctx: ToolCtx, kind: Kind, e: ToolPointer) {
  const s = ctx.session!;
  const d = drag!;
  const gid = d.groupId!;
  const nodes = build(ctx, kind, e, gid);
  s.update((doc) => {
    const parent = doc.nodes[d.parent] as GroupNode;
    const at = parent.children.indexOf(gid);
    return insertSubtree(removeNodes(doc, [gid]), nodes, d.parent, at < 0 ? undefined : at);
  });
}

function gridTool(id: ToolId, kind: Kind): Tool {
  const countKeys = kind === 'rectGrid' ? (['hDividers', 'vDividers'] as const) : (['concentric', 'radial'] as const);
  return {
    meta: { id, icon: id, group: 'line', workspaces: 'all', maturity: 'stable' },
    cursor: () => 'crosshair',
    down(ctx, e) {
      const s = ctx.session;
      if (!s || e.button !== 0) return;
      const ip = ctx.engine.insertionPoint(s);
      drag = { start: snapPoint(ctx.engine, s, e.world), last: e, groupId: null, parent: ip.parent, index: ip.index, clipped: ip.clipped };
    },
    move(ctx, e) {
      const s = ctx.session;
      if (!s || !drag || !e.buttons) return;
      drag.last = e;
      if (!drag.groupId) {
        const b = snapPoint(ctx.engine, s, e.world);
        if (Math.hypot(b.x - drag.start.x, b.y - drag.start.y) * s.viewport.zoom < 3) return;
        const nodes = build(ctx, kind, e);
        const d = drag;
        s.begin('history.grid');
        s.update((doc) => insertSubtree(doc, [ctx.engine.placed(d, nodes[0]), ...nodes.slice(1)], d.parent, d.index));
        s.selection = [nodes[0].id];
        drag.groupId = nodes[0].id;
        return;
      }
      redraw(ctx, kind, e);
    },
    up(ctx) {
      const s = ctx.session;
      clearSnap();
      if (!s || !drag) return;
      if (drag.groupId) ctx.engine.guard(() => s.commit());
      else {
        // click without a drag: a 100 px grid centred on the click
        const st = ctx.engine.state;
        const c = toParentSpace(ctx, drag.start, drag.parent);
        const nodes = gridNodes(kind, gridPieces(kind, { x: c.x - 50, y: c.y - 50, width: 100, height: 100 }, st.options), st);
        const d = drag;
        ctx.engine.guard(() => {
          s.execute('history.grid', (doc) => insertSubtree(doc, nodes, d.parent, d.index));
          s.setSelection([nodes[0].id]);
        });
      }
      drag = null;
    },
    key(ctx, e) {
      // while dragging: the arrow keys change the number of dividers
      if (!drag?.groupId || !drag.last || !ctx.session?.inTransaction) return false;
      const step = ARROWS[e.key];
      if (!step) return false;
      const [which, by] = step;
      const k = countKeys[which];
      const optKey = kind === 'rectGrid' ? 'rectGrid' : 'polarGrid';
      ctx.engine.setOptions((o) => {
        const cur = o[optKey] as Record<string, number | boolean>;
        return { [optKey]: { ...cur, [k]: Math.max(0, Math.min(MAX_DIVIDERS, (cur[k] as number) + by)) } } as Partial<ToolOptions>;
      });
      redraw(ctx, kind, drag.last);
      ctx.engine.ui.requestRender();
      return true;
    },
    cancel(ctx) {
      if (drag?.groupId && ctx.session?.inTransaction) ctx.session.cancel();
      drag = null;
    },
    overlay(ctx, g) {
      const s = ctx.session;
      if (!s || !drag?.groupId || !drag.last) return;
      const o = ctx.engine.state.options;
      const [a, b] = kind === 'rectGrid' ? [o.rectGrid.hDividers, o.rectGrid.vDividers] : [o.polarGrid.concentric, o.polarGrid.radial];
      const sp = s.worldToScreen(drag.start);
      label(g, kind === 'rectGrid' ? `${a} × ${b}` : `${a} ◎  ${b} ✳`, { x: sp.x + 10, y: sp.y - 24 });
    },
  };
}

export const rectGridTool = gridTool('rectGrid', 'rectGrid');
export const polarGridTool = gridTool('polarGrid', 'polarGrid');
