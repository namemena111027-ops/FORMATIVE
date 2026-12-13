import type { Tool, ToolCtx } from './types';
import type { ID, TextNode } from '../core/document/types';
import { createText } from '../core/document/factory';
import { worldMatrix, insertNode, removeNodes } from '../core/document/tree';
import { apply, invert, translate, multiply } from '../core/geometry/matrix';
import { rectFromPoints } from '../core/geometry/rect';
import type { Vec2 } from '../core/geometry/vec';
import { hitTest } from './common';
import { beginTextEdit, endTextEdit, setTextSelection } from '../app/ops/text';
import { cachedLayout } from '../engine/render/bounds';
import { offsetAtPoint, caretAt } from '../engine/text/layout';
import { ACCENT, drawDashedRect, screenPoly, frameScreenCorners } from './draw';
import { editableGeometry } from './pathTools';
import { rgba } from '../core/document/factory';

let drag: { a: Vec2; b: Vec2 } | null = null;
let selecting: { nodeId: ID; anchor: number } | null = null;

const photoLike = (ctx: ToolCtx) => ctx.engine.state.workspace === 'raster' || ctx.engine.state.workspace === 'photo';

function newTextStyle(ctx: ToolCtx) {
  const o = ctx.engine.state.options.text;
  // Photoshop-style workspaces type in the foreground (brush) colour; elsewhere the fill colour
  const fill = (photoLike(ctx) ? ctx.engine.state.options.brush.color : ctx.engine.state.fill) ?? rgba(0, 0, 0);
  return { fontFamily: o.fontFamily, fontSize: o.fontSize, fontWeight: o.fontWeight, color: { ...fill } };
}

/**
 * As in Illustrator, picking a Type tool with nothing selected sets the type
 * defaults — black fill, no stroke — so new text is not white on a white
 * artboard (the shape default fill is white). The user can change the colour
 * before clicking.
 */
function typeDefaults(ctx: ToolCtx): void {
  if (ctx.session?.selection.length || photoLike(ctx)) return;
  ctx.engine.setColors({ fill: rgba(0, 0, 0), stroke: null });
}

function localOffset(ctx: ToolCtx, id: ID, w: Vec2): number {
  const s = ctx.session!;
  const n = s.doc.nodes[id] as TextNode;
  const inv = invert(worldMatrix(s.doc, id));
  const lp = inv ? apply(inv, w) : w;
  return offsetAtPoint(cachedLayout(n, s.res.measurer), lp.x, lp.y);
}

function createAndEdit(ctx: ToolCtx, node: TextNode): void {
  const s = ctx.session!;
  const ip = ctx.engine.insertionPoint(s);
  const pinv = invert(ip.parent === s.doc.rootId ? s.doc.nodes[s.doc.rootId].transform : worldMatrix(s.doc, ip.parent));
  if (pinv) node.transform = multiply(pinv, node.transform);
  ctx.engine.guard(() => s.execute('history.newText', (doc) => insertNode(doc, ctx.engine.placed(ip, node), ip.parent, ip.index)));
  beginTextEdit(ctx.engine, node.id);
}

export const typeTool: Tool = {
  meta: { id: 'type', icon: 'type', shortcut: 'T', group: 'type', workspaces: 'all', maturity: 'stable' },
  cursor: () => 'text',
  activate: typeDefaults,
  down(ctx, e) {
    const s = ctx.session;
    if (!s || e.button !== 0) return;
    const editing = ctx.engine.state.activeTextNode;
    const hit = hitTest(s, e.world, { deep: true, tolScreen: 2 });
    if (editing && hit === editing) {
      const off = localOffset(ctx, editing, e.world);
      const te = s.textEdit!;
      if (e.shift) setTextSelection(ctx.engine, te.start, off);
      else setTextSelection(ctx.engine, off, off);
      selecting = { nodeId: editing, anchor: e.shift ? te.start : off };
      return;
    }
    if (editing) endTextEdit(ctx.engine);
    if (hit && s.doc.nodes[hit]?.type === 'text') {
      beginTextEdit(ctx.engine, hit, e.world);
      return;
    }
    drag = { a: e.world, b: e.world };
  },
  move(ctx, e) {
    if (!e.buttons) return;
    if (selecting) {
      setTextSelection(ctx.engine, selecting.anchor, localOffset(ctx, selecting.nodeId, e.world));
      return;
    }
    if (drag) {
      drag.b = e.world;
      ctx.engine.ui.requestRender();
    }
  },
  up(ctx) {
    const s = ctx.session;
    selecting = null;
    if (!s || !drag) return;
    const r = rectFromPoints(drag.a, drag.b);
    const style = newTextStyle(ctx);
    if (r.width * s.viewport.zoom > 8 && r.height * s.viewport.zoom > 8) {
      createAndEdit(ctx, createText('', { style, mode: 'area', boxWidth: r.width, boxHeight: r.height, transform: translate(r.x, r.y) }));
    } else {
      const m = s.res.measurer.metrics({ ...createText('').runs[0].style, ...style });
      // click point is the baseline of the first line
      createAndEdit(ctx, createText('', { style, transform: translate(drag.a.x, drag.a.y - m.ascent * style.fontSize) }));
    }
    drag = null;
  },
  key(ctx, e) {
    if (e.key === 'Escape' && ctx.engine.state.activeTextNode) {
      endTextEdit(ctx.engine);
      ctx.engine.setTool('select');
      return true;
    }
    return false;
  },
  cancel(ctx) {
    drag = null;
    selecting = null;
    void ctx;
  },
  deactivate(ctx) {
    if (ctx.engine.state.activeTextNode) endTextEdit(ctx.engine);
  },
  overlay(ctx, g) {
    const s = ctx.session;
    if (!s) return;
    if (drag) drawDashedRect(g, s.worldToScreen(drag.a), s.worldToScreen(drag.b));
    drawTextEditOverlay(ctx, g);
  },
};

/** Caret, selection highlight, composition preview and box outline while editing. */
export function drawTextEditOverlay(ctx: ToolCtx, g: CanvasRenderingContext2D): void {
  const s = ctx.session;
  const te = s?.textEdit;
  if (!s || !te) return;
  const n = s.doc.nodes[te.nodeId] as TextNode | undefined;
  if (!n) return;
  const m = worldMatrix(s.doc, te.nodeId);
  const v = multiply(s.viewMatrix(), m);
  const layout = cachedLayout(n, s.res.measurer);
  if (n.mode === 'area') {
    screenPoly(g, frameScreenCorners(s, { x: 0, y: 0, width: n.boxWidth, height: n.boxHeight }, m));
    g.strokeStyle = layout.overflow ? '#e5484d' : ACCENT;
    g.lineWidth = 1;
    g.stroke();
  }
  const [a, b] = te.start <= te.end ? [te.start, te.end] : [te.end, te.start];
  if (a !== b) {
    g.fillStyle = 'rgba(47,140,255,0.3)';
    for (const line of layout.lines)
      for (const gl of line.glyphs) {
        if (gl.start >= a && gl.end <= b) {
          const w = gl.advance || 4;
          const p0 = apply(v, { x: gl.x, y: line.top });
          const p1 = apply(v, { x: gl.x + w, y: line.top });
          const p2 = apply(v, { x: gl.x + w, y: line.baseline + line.descent });
          const p3 = apply(v, { x: gl.x, y: line.baseline + line.descent });
          screenPoly(g, [p0, p1, p2, p3]);
          g.fill();
        }
      }
  }
  const c = caretAt(layout, te.end);
  const top = apply(v, { x: c.x, y: c.top });
  const bottom = apply(v, { x: c.x, y: c.bottom });
  if (te.composing) {
    // IME composition preview (not yet part of the document)
    const st = n.runs[0].style;
    g.save();
    g.font = `${st.fontWeight} ${st.fontSize * s.viewport.zoom}px sans-serif`;
    g.fillStyle = ACCENT;
    g.fillText(te.composing, bottom.x, bottom.y - 4);
    const w = g.measureText(te.composing).width;
    g.fillRect(bottom.x, bottom.y - 1, w, 1.5);
    g.restore();
  }
  if (Math.floor(performance.now() / 530) % 2 === 0 || te.composing) {
    g.beginPath();
    g.moveTo(top.x, top.y);
    g.lineTo(bottom.x, bottom.y);
    g.strokeStyle = ACCENT;
    g.lineWidth = 1.5;
    g.stroke();
  }
}

export const typePathTool: Tool = {
  meta: { id: 'typePath', icon: 'typePath', group: 'type', workspaces: ['vector', 'hybrid', 'typography', 'illustration'], maturity: 'beta' },
  cursor: () => 'text',
  activate: typeDefaults,
  down(ctx, e) {
    const s = ctx.session;
    if (!s) return;
    if (ctx.engine.state.activeTextNode) endTextEdit(ctx.engine);
    const hit = hitTest(s, e.world, { deep: true });
    const n = hit ? s.doc.nodes[hit] : null;
    if (!n || n.type !== 'path' || !editableGeometry(n)) {
      ctx.engine.toast('info', 'toast.typePathHint');
      return;
    }
    const geom = n.geometry;
    const t = createText('', { style: newTextStyle(ctx), mode: 'path', path: { ...geom, subpaths: [geom.subpaths[0]] }, transform: n.transform });
    t.name = 'Path Text';
    const parent = n.parent ?? s.doc.rootId;
    const pnode = s.doc.nodes[parent];
    const idx = pnode.type === 'group' ? pnode.children.indexOf(n.id) : undefined;
    const pid = n.id;
    // the path becomes the text's baseline (converted, as in Illustrator)
    ctx.engine.guard(() => s.execute('history.pathText', (doc) => insertNode(removeNodes(doc, [pid]), t, parent, idx)));
    beginTextEdit(ctx.engine, t.id);
    ctx.engine.store.set({ tool: 'typePath' });
  },
  deactivate(ctx) {
    if (ctx.engine.state.activeTextNode) endTextEdit(ctx.engine);
  },
  overlay(ctx, g) {
    drawTextEditOverlay(ctx, g);
  },
};
