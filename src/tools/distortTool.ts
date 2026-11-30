import type { Tool, ToolCtx, ToolPointer } from './types';
import type { ID } from '../core/document/types';
import type { Vec2 } from '../core/geometry/vec';
import { createCanvas, ctx2d, type AnyCanvas } from '../engine/render/canvas';
import { homographyFromPoints, applyHomography } from '../engine/raster/warp';
import { distortRaster, isValidQuad, rasterWorldCorners } from '../app/ops/distort';
import { drawSquareHandle, label, screenPoly, ACCENT } from './draw';
import { tr } from '../app/i18n';

/**
 * Distort / Perspective (RAS-18): drag the four corners of a pixel layer.
 * Distort moves corners freely; Perspective moves the opposite corner of the
 * same edge symmetrically (keystone). Enter applies (one undo step), Esc resets.
 */
interface State {
  id: ID;
  src: Vec2[];
  corners: Vec2[];
  drag: null | { kind: number | 'move'; start: Vec2; orig: Vec2[] };
  preview: AnyCanvas;
  pw: number;
  ph: number;
}
let st: State | null = null;

const HORIZONTAL_PARTNER = [1, 0, 3, 2]; // TL↔TR, BR↔BL (same horizontal edge)
const VERTICAL_PARTNER = [3, 2, 1, 0]; // TL↔BL, TR↔BR (same vertical edge)

function setup(ctx: ToolCtx): void {
  st = null;
  const s = ctx.session;
  if (!s) return;
  const id = s.activeLayer ?? s.selection[s.selection.length - 1];
  const n = id ? s.doc.nodes[id] : undefined;
  if (!n || n.type !== 'raster') return;
  const corners = rasterWorldCorners(s, n.id);
  const surf = s.res.rasters.get(n.rasterId);
  if (!corners || !surf) return;
  // preview texture: the layer pixels, at most 1024 px on the long side
  const k = Math.min(1, 1024 / Math.max(n.width, n.height));
  const pw = Math.max(1, Math.round(n.width * k)), ph = Math.max(1, Math.round(n.height * k));
  const full = createCanvas(n.width, n.height);
  const buf = surf.toBuffer();
  ctx2d(full).putImageData(new ImageData(new Uint8ClampedArray(buf.data), buf.width, buf.height), 0, 0);
  const preview = createCanvas(pw, ph);
  ctx2d(preview).drawImage(full as CanvasImageSource, 0, 0, pw, ph);
  st = { id: n.id, src: corners, corners: corners.map((p) => ({ ...p })), drag: null, preview, pw, ph };
}

/** Draw `img` triangle (s0,s1,s2) onto the screen triangle (d0,d1,d2) with an affine map. */
export function drawTriangle(g: CanvasRenderingContext2D, img: CanvasImageSource, s: Vec2[], d: Vec2[]): void {
  const [s0, s1, s2] = s, [d0, d1, d2] = d;
  const den = (s1.x - s0.x) * (s2.y - s0.y) - (s2.x - s0.x) * (s1.y - s0.y);
  if (Math.abs(den) < 1e-9) return;
  const a = ((d1.x - d0.x) * (s2.y - s0.y) - (d2.x - d0.x) * (s1.y - s0.y)) / den;
  const b = ((d1.y - d0.y) * (s2.y - s0.y) - (d2.y - d0.y) * (s1.y - s0.y)) / den;
  const c = ((d2.x - d0.x) * (s1.x - s0.x) - (d1.x - d0.x) * (s2.x - s0.x)) / den;
  const dd = ((d2.y - d0.y) * (s1.x - s0.x) - (d1.y - d0.y) * (s2.x - s0.x)) / den;
  const e = d0.x - a * s0.x - c * s0.y, f = d0.y - b * s0.x - dd * s0.y;
  // clip slightly outside the triangle so neighbouring triangles do not leave seams
  const cx = (d0.x + d1.x + d2.x) / 3, cy = (d0.y + d1.y + d2.y) / 3;
  const grow = (p: Vec2) => {
    const l = Math.hypot(p.x - cx, p.y - cy) || 1;
    return { x: p.x + ((p.x - cx) / l) * 0.6, y: p.y + ((p.y - cy) / l) * 0.6 };
  };
  g.save();
  g.beginPath();
  const [g0, g1, g2] = [grow(d0), grow(d1), grow(d2)];
  g.moveTo(g0.x, g0.y);
  g.lineTo(g1.x, g1.y);
  g.lineTo(g2.x, g2.y);
  g.closePath();
  g.clip();
  g.transform(a, b, c, dd, e, f);
  g.drawImage(img, 0, 0);
  g.restore();
}

function hit(ctx: ToolCtx, e: ToolPointer): number | 'move' | null {
  const s = ctx.session!;
  if (!st) return null;
  for (let i = 0; i < 4; i++) {
    const p = s.worldToScreen(st.corners[i]);
    if (Math.hypot(p.x - e.screen.x, p.y - e.screen.y) < 10) return i;
  }
  // inside the quad (all edge cross products share a sign)
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = st.corners[i], b = st.corners[(i + 1) % 4];
    const cr = Math.sign((b.x - a.x) * (e.world.y - a.y) - (b.y - a.y) * (e.world.x - a.x));
    if (cr === 0) continue;
    if (sign && cr !== sign) return null;
    sign = cr;
  }
  return 'move';
}

export const distortTool: Tool = {
  meta: { id: 'distort', icon: 'distort', workspaces: ['raster', 'photo', 'hybrid', 'illustration'], maturity: 'beta', requires: 'pixels' },
  cursor: (ctx, e) => (e && st ? (typeof hit(ctx, e) === 'number' ? 'crosshair' : hit(ctx, e) === 'move' ? 'move' : 'default') : 'default'),
  activate(ctx) {
    setup(ctx);
    if (!st) ctx.engine.toast('info', 'distort.needsPixels');
  },
  deactivate() {
    st = null;
  },
  down(ctx, e) {
    if (!st) setup(ctx);
    if (!st) return;
    const h = hit(ctx, e);
    if (h === null) return;
    st.drag = { kind: h, start: e.world, orig: st.corners.map((p) => ({ ...p })) };
  },
  move(ctx, e) {
    if (!st?.drag || !e.buttons) return;
    const d = st.drag;
    const dx = e.world.x - d.start.x, dy = e.world.y - d.start.y;
    const next = d.orig.map((p) => ({ ...p }));
    if (d.kind === 'move')
      for (const p of next) {
        p.x += dx;
        p.y += dy;
      }
    else if (ctx.engine.state.options.distort.mode === 'perspective') {
      const i = d.kind;
      if (Math.abs(dx) >= Math.abs(dy)) {
        next[i].x += dx;
        next[HORIZONTAL_PARTNER[i]].x -= dx;
      } else {
        next[i].y += dy;
        next[VERTICAL_PARTNER[i]].y -= dy;
      }
    } else {
      next[d.kind].x += dx;
      next[d.kind].y += dy;
    }
    // never allow a folded or degenerate quad
    if (isValidQuad(next)) st.corners = next;
    ctx.engine.ui.requestRender();
  },
  up() {
    if (st) st.drag = null;
  },
  key(ctx, e) {
    if (!st) return false;
    if (e.key === 'Enter') {
      const { id, corners } = st;
      ctx.engine.guard(() => distortRaster(ctx.engine, id, corners));
      setup(ctx);
      ctx.engine.ui.requestRender();
      return true;
    }
    if (e.key === 'Escape') {
      st.corners = st.src.map((p) => ({ ...p }));
      ctx.engine.ui.requestRender();
      return true;
    }
    return false;
  },
  cancel() {
    if (st) {
      st.drag = null;
      st.corners = st.src.map((p) => ({ ...p }));
    }
  },
  overlay(ctx, g) {
    const s = ctx.session;
    if (!s || !st) return;
    const screen = st.corners.map((p) => s.worldToScreen(p));
    const moved = st.corners.some((p, i) => Math.hypot(p.x - st!.src[i].x, p.y - st!.src[i].y) > 1e-6);
    if (moved) {
      // live preview: the layer texture mapped through the homography on a mesh
      const H = homographyFromPoints([{ x: 0, y: 0 }, { x: st.pw, y: 0 }, { x: st.pw, y: st.ph }, { x: 0, y: st.ph }], screen);
      if (H) {
        // hide the original pixels under the preview area
        g.save();
        g.fillStyle = 'rgba(128,128,128,0.35)';
        screenPoly(g, st.src.map((p) => s.worldToScreen(p)));
        g.fill();
        g.restore();
        const N = 8;
        const P = (i: number, j: number) => ({ x: (st!.pw * i) / N, y: (st!.ph * j) / N });
        for (let j = 0; j < N; j++)
          for (let i = 0; i < N; i++) {
            const a = P(i, j), b = P(i + 1, j), c = P(i + 1, j + 1), d = P(i, j + 1);
            const [A, B, C, D] = [a, b, c, d].map((p) => applyHomography(H, p));
            drawTriangle(g, st.preview as CanvasImageSource, [a, b, c], [A, B, C]);
            drawTriangle(g, st.preview as CanvasImageSource, [a, c, d], [A, C, D]);
          }
      }
    }
    g.save();
    g.strokeStyle = ACCENT;
    g.lineWidth = 1;
    screenPoly(g, screen);
    g.stroke();
    g.restore();
    for (const p of screen) drawSquareHandle(g, p, 9);
    const minY = Math.max(...screen.map((p) => p.y));
    label(g, tr(ctx.engine.state.lang, 'distort.hint'), { x: Math.min(...screen.map((p) => p.x)), y: minY + 8 });
  },
};
