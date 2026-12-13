import type { Tool, ToolCtx, ToolPointer } from './types';
import type { ToolId } from '../app/types';
import type { ID } from '../core/document/types';
import type { ShapeParams } from '../core/geometry/shapes';
import { shapeToGeometry } from '../core/geometry/shapes';
import { createShape, makeFill, makeStroke, solid } from '../core/document/factory';
import { insertNode, updateNode, worldMatrix } from '../core/document/tree';
import { apply, invert } from '../core/geometry/matrix';
import type { Vec2 } from '../core/geometry/vec';
import { snapPoint, clearSnap, constrain45 } from './snap';
import { label } from './draw';

type Kind = ShapeParams['kind'] | 'roundRect';

let drag: { start: Vec2; nodeId: ID | null; kind: Kind } | null = null;

function params(ctx: ToolCtx, kind: Kind, a: Vec2, b: Vec2, e: ToolPointer): ShapeParams {
  const o = ctx.engine.state.options.shape;
  let x0 = a.x, y0 = a.y, x1 = b.x, y1 = b.y;
  if (kind === 'line') {
    const p = e.shift ? constrain45(a, b) : b;
    return { kind: 'line', x1: a.x, y1: a.y, x2: p.x, y2: p.y };
  }
  if (e.shift) {
    const d = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
    x1 = x0 + Math.sign(x1 - x0 || 1) * d;
    y1 = y0 + Math.sign(y1 - y0 || 1) * d;
  }
  if (e.alt) {
    x0 = a.x - (x1 - a.x);
    y0 = a.y - (y1 - a.y);
  }
  const x = Math.min(x0, x1), y = Math.min(y0, y1), w = Math.abs(x1 - x0), h = Math.abs(y1 - y0);
  const cx = x + w / 2, cy = y + h / 2;
  const r = Math.max(w, h) / 2;
  switch (kind) {
    case 'rect':
      return { kind: 'rect', x, y, width: w, height: h, radius: 0 };
    case 'roundRect':
      return { kind: 'rect', x, y, width: w, height: h, radius: o.cornerRadius };
    case 'ellipse':
      return { kind: 'ellipse', cx, cy, rx: w / 2, ry: h / 2 };
    case 'polygon':
      return { kind: 'polygon', cx, cy, radius: r, sides: o.sides, rotation: 0 };
    case 'star':
      return { kind: 'star', cx, cy, outer: r, inner: r * o.starInner, points: o.starPoints, rotation: 0 };
    case 'arc': {
      const sweep = (o.arcSweep * Math.PI) / 180;
      return { kind: 'arc', cx: x0 < x1 ? x0 : x1, cy: y0 < y1 ? y1 : y0, rx: w, ry: h, start: -Math.PI / 2, sweep, closed: o.arcClosed };
    }
    case 'spiral':
      return { kind: 'spiral', cx: a.x, cy: a.y, radius: Math.hypot(b.x - a.x, b.y - a.y), turns: o.spiralTurns, decay: o.spiralDecay };
    default:
      return { kind: 'rect', x, y, width: w, height: h, radius: 0 };
  }
}

/** Shape params are local to the node; nodes are created with an identity transform in the parent's space. */
function toParentSpace(ctx: ToolCtx, w: Vec2, parent: ID): Vec2 {
  const s = ctx.session!;
  const inv = invert(parent === s.doc.rootId ? s.doc.nodes[s.doc.rootId].transform : worldMatrix(s.doc, parent));
  return inv ? apply(inv, w) : w;
}

function shapeTool(id: ToolId, kind: Kind, shortcut?: string): Tool {
  return {
    // Illustrator's tool groups: Rectangle, Rounded Rectangle, Ellipse, Polygon, Star | Line, Arc, Spiral (and the grids)
    meta: { id, icon: id, shortcut, group: kind === 'line' || kind === 'arc' || kind === 'spiral' ? 'line' : 'shape', workspaces: 'all', maturity: 'stable' },
    cursor: () => 'crosshair',
    down(ctx, e) {
      const s = ctx.session;
      if (!s || e.button !== 0) return;
      drag = { start: snapPoint(ctx.engine, s, e.world), nodeId: null, kind };
    },
    move(ctx, e) {
      const s = ctx.session;
      if (!s || !drag || !e.buttons) return;
      const b = snapPoint(ctx.engine, s, e.world);
      const ip = ctx.engine.insertionPoint(s);
      if (!drag.nodeId) {
        if (Math.hypot(b.x - drag.start.x, b.y - drag.start.y) * s.viewport.zoom < 3) return;
        const st = ctx.engine.state;
        const p = params(ctx, kind, toParentSpace(ctx, drag.start, ip.parent), toParentSpace(ctx, b, ip.parent), e);
        const open = p.kind === 'line' || p.kind === 'spiral' || (p.kind === 'arc' && !p.closed);
        const node = createShape(p, {
          fills: open || !st.fill ? [] : [makeFill(solid(st.fill))],
          strokes: st.stroke ? [makeStroke(solid(st.stroke), st.strokeWidth)] : [],
        });
        if (kind === 'roundRect') node.name = 'Rounded Rectangle';
        s.begin('history.shape');
        s.update((doc) => insertNode(doc, ctx.engine.placed(ip, node), ip.parent, ip.index));
        s.selection = [node.id];
        drag.nodeId = node.id;
        return;
      }
      const nid = drag.nodeId;
      const parent = s.doc.nodes[nid].parent ?? s.doc.rootId;
      const p = params(ctx, kind, toParentSpace(ctx, drag.start, parent), toParentSpace(ctx, b, parent), e);
      s.update((doc) => updateNode(doc, nid, { shape: p, geometry: shapeToGeometry(p) } as never));
    },
    up(ctx, e) {
      const s = ctx.session;
      clearSnap();
      if (!s || !drag) return;
      if (drag.nodeId) ctx.engine.guard(() => s.commit());
      else {
        // click without drag: a 100 px shape centred on the click
        const st = ctx.engine.state;
        const ip = ctx.engine.insertionPoint(s);
        const c = toParentSpace(ctx, drag.start, ip.parent);
        const p = params(ctx, kind, { x: c.x - 50, y: c.y - 50 }, { x: c.x + 50, y: c.y + 50 }, { ...e, shift: false, alt: false });
        const open = p.kind === 'line' || p.kind === 'spiral' || (p.kind === 'arc' && !p.closed);
        const node = createShape(p, { fills: open || !st.fill ? [] : [makeFill(solid(st.fill))], strokes: st.stroke ? [makeStroke(solid(st.stroke), st.strokeWidth)] : [] });
        ctx.engine.guard(() => ctx.engine.addNodes('history.shape', [node], { parent: ip.parent, index: ip.index, clipped: ip.clipped }));
      }
      drag = null;
    },
    cancel(ctx) {
      if (drag?.nodeId && ctx.session?.inTransaction) ctx.session.cancel();
      drag = null;
    },
    overlay(ctx, g) {
      const s = ctx.session;
      if (!s || !drag?.nodeId) return;
      const n = s.doc.nodes[drag.nodeId];
      if (n?.type === 'path' && n.shape) {
        const sp = s.worldToScreen(drag.start);
        const sh = n.shape;
        const txt = sh.kind === 'rect' ? `${sh.width.toFixed(0)} × ${sh.height.toFixed(0)}` : sh.kind === 'ellipse' ? `${(sh.rx * 2).toFixed(0)} × ${(sh.ry * 2).toFixed(0)}` : sh.kind === 'line' ? `${Math.hypot(sh.x2 - sh.x1, sh.y2 - sh.y1).toFixed(0)} px` : '';
        if (txt) label(g, txt, { x: sp.x + 10, y: sp.y - 24 });
      }
    },
  };
}

export const rectTool = shapeTool('rect', 'rect', 'U');
export const roundRectTool = shapeTool('roundRect', 'roundRect');
export const ellipseTool = shapeTool('ellipse', 'ellipse', 'Shift+U');
export const lineTool = shapeTool('line', 'line', '\\');
export const polygonTool = shapeTool('polygon', 'polygon');
export const starTool = shapeTool('star', 'star');
export const arcTool = shapeTool('arc', 'arc');
export const spiralTool = shapeTool('spiral', 'spiral');
