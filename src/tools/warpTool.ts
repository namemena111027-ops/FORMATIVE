import type { Tool, ToolCtx, ToolPointer } from './types';
import type { ID } from '../core/document/types';
import type { Vec2 } from '../core/geometry/vec';
import { createCanvas, ctx2d, type AnyCanvas } from '../engine/render/canvas';
import { meshWarpRaster, rasterWorldGrid } from '../app/ops/distort';
import { drawTriangle } from './distortTool';
import { drawCircleHandle, label, ACCENT } from './draw';
import { tr } from '../app/i18n';

/**
 * Mesh Warp (FLT-06): a grid over a pixel layer; drag any grid point.
 * The preview uses the same piecewise-affine triangles as the final warp,
 * so what you see is what Enter applies. Esc resets.
 */
interface State {
  id: ID;
  n: number;
  src: Vec2[];
  pts: Vec2[];
  drag: number | null;
  start: Vec2 | null;
  orig: Vec2 | null;
  preview: AnyCanvas;
  pw: number;
  ph: number;
}
let st: State | null = null;

function setup(ctx: ToolCtx): void {
  st = null;
  const s = ctx.session;
  if (!s) return;
  const id = s.activeLayer ?? s.selection[s.selection.length - 1];
  const node = id ? s.doc.nodes[id] : undefined;
  if (!node || node.type !== 'raster') return;
  const n = ctx.engine.state.options.warp.grid;
  const pts = rasterWorldGrid(s, node.id, n, n);
  const surf = s.res.rasters.get(node.rasterId);
  if (!pts || !surf) return;
  const k = Math.min(1, 1024 / Math.max(node.width, node.height));
  const pw = Math.max(1, Math.round(node.width * k)), ph = Math.max(1, Math.round(node.height * k));
  const full = createCanvas(node.width, node.height);
  const buf = surf.toBuffer();
  ctx2d(full).putImageData(new ImageData(new Uint8ClampedArray(buf.data), buf.width, buf.height), 0, 0);
  const preview = createCanvas(pw, ph);
  ctx2d(preview).drawImage(full as CanvasImageSource, 0, 0, pw, ph);
  st = { id: node.id, n, src: pts, pts: pts.map((p) => ({ ...p })), drag: null, start: null, orig: null, preview, pw, ph };
}

function hit(ctx: ToolCtx, e: ToolPointer): number | null {
  const s = ctx.session!;
  if (!st) return null;
  let best = -1, bd = 10;
  st.pts.forEach((p, i) => {
    const q = s.worldToScreen(p);
    const d = Math.hypot(q.x - e.screen.x, q.y - e.screen.y);
    if (d < bd) {
      bd = d;
      best = i;
    }
  });
  return best >= 0 ? best : null;
}

export const warpTool: Tool = {
  meta: { id: 'warp', icon: 'warp', workspaces: ['raster', 'photo', 'hybrid', 'illustration'], maturity: 'beta', requires: 'pixels' },
  cursor: (ctx, e) => (e && st && hit(ctx, e) !== null ? 'crosshair' : 'default'),
  activate(ctx) {
    setup(ctx);
    if (!st) ctx.engine.toast('info', 'distort.needsPixels');
  },
  deactivate() {
    st = null;
  },
  down(ctx, e) {
    if (!st || st.n !== ctx.engine.state.options.warp.grid) setup(ctx);
    if (!st) return;
    const h = hit(ctx, e);
    if (h === null) return;
    st.drag = h;
    st.start = e.world;
    st.orig = { ...st.pts[h] };
  },
  move(ctx, e) {
    if (!st || st.drag === null || !e.buttons || !st.start || !st.orig) return;
    st.pts[st.drag] = { x: st.orig.x + e.world.x - st.start.x, y: st.orig.y + e.world.y - st.start.y };
    ctx.engine.ui.requestRender();
  },
  up() {
    if (st) st.drag = null;
  },
  key(ctx, e) {
    if (!st) return false;
    if (e.key === 'Enter') {
      const { id, pts, n } = st;
      ctx.engine.guard(() => meshWarpRaster(ctx.engine, id, pts, n, n));
      setup(ctx);
      ctx.engine.ui.requestRender();
      return true;
    }
    if (e.key === 'Escape') {
      st.pts = st.src.map((p) => ({ ...p }));
      ctx.engine.ui.requestRender();
      return true;
    }
    return false;
  },
  cancel() {
    if (st) {
      st.drag = null;
      st.pts = st.src.map((p) => ({ ...p }));
    }
  },
  overlay(ctx, g) {
    const s = ctx.session;
    if (!s) return;
    if (st && st.n !== ctx.engine.state.options.warp.grid) setup(ctx);
    if (!st) return;
    const n = st.n;
    const P = (i: number, j: number) => s.worldToScreen(st!.pts[j * (n + 1) + i]);
    const moved = st.pts.some((p, i) => Math.hypot(p.x - st!.src[i].x, p.y - st!.src[i].y) > 1e-6);
    if (moved) {
      g.save();
      g.fillStyle = 'rgba(128,128,128,0.35)';
      const c = [st.src[0], st.src[n], st.src[(n + 1) * (n + 1) - 1], st.src[n * (n + 1)]].map((p) => s.worldToScreen(p));
      g.beginPath();
      c.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
      g.closePath();
      g.fill();
      g.restore();
      const T = (i: number, j: number) => ({ x: (st!.pw * i) / n, y: (st!.ph * j) / n });
      for (let j = 0; j < n; j++)
        for (let i = 0; i < n; i++) {
          drawTriangle(g, st.preview as CanvasImageSource, [T(i, j), T(i + 1, j), T(i + 1, j + 1)], [P(i, j), P(i + 1, j), P(i + 1, j + 1)]);
          drawTriangle(g, st.preview as CanvasImageSource, [T(i, j), T(i + 1, j + 1), T(i, j + 1)], [P(i, j), P(i + 1, j + 1), P(i, j + 1)]);
        }
    }
    g.save();
    g.strokeStyle = ACCENT;
    g.lineWidth = 1;
    g.beginPath();
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) {
      const p = P(i, j);
      if (i < n) {
        const q = P(i + 1, j);
        g.moveTo(p.x, p.y);
        g.lineTo(q.x, q.y);
      }
      if (j < n) {
        const q = P(i, j + 1);
        g.moveTo(p.x, p.y);
        g.lineTo(q.x, q.y);
      }
    }
    g.stroke();
    g.restore();
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) drawCircleHandle(g, P(i, j), 4);
    const bottom = Math.max(...st.pts.map((p) => s.worldToScreen(p).y));
    label(g, tr(ctx.engine.state.lang, 'distort.hint'), { x: Math.min(...st.pts.map((p) => s.worldToScreen(p).x)), y: bottom + 8 });
  },
};
