/**
 * Smooth, Path Eraser (drag along selected paths) and Knife (drag across
 * filled shapes). The stroke is collected in world space while the button is
 * down and applied on release as one undo step.
 */
import type { Tool, ToolCtx, ToolPointer } from './types';
import type { ToolId } from '../app/types';
import type { Vec2 } from '../core/geometry/vec';
import { ACCENT } from './draw';
import { erasePathsAlong, knifeAlong, smoothPathsAlong } from '../app/ops/pathEdit';
import { simplifyPolyline } from '../core/geometry/knife';

/** brush radius in screen px: what counts as "under" the stroke */
export const SMOOTH_RADIUS_PX = 10;
export const PATH_ERASER_RADIUS_PX = 5;
/** how far the smoothed curve may stray from the original, screen px */
export const SMOOTH_ERROR_PX = 6;

let stroke: Vec2[] | null = null;
let lastScreen: Vec2 | null = null;
let startWorld: Vec2 | null = null;
/** Knife with Alt: a straight cut from where the drag started */
let straight = false;

function begin(ctx: ToolCtx, e: ToolPointer) {
  stroke = [e.world];
  startWorld = e.world;
  lastScreen = e.screen;
  straight = false;
  ctx.engine.ui.requestRender();
}
function extend(ctx: ToolCtx, e: ToolPointer, allowStraight: boolean) {
  if (!stroke || !e.buttons || !lastScreen) return;
  straight = allowStraight && e.alt;
  if (Math.hypot(e.screen.x - lastScreen.x, e.screen.y - lastScreen.y) < 1) return;
  stroke.push(e.world);
  lastScreen = e.screen;
  ctx.engine.ui.requestRender();
}
function finish(e: ToolPointer): Vec2[] | null {
  const pts = stroke;
  stroke = null;
  lastScreen = null;
  if (!pts) return null;
  if (pts[pts.length - 1] !== e.world) pts.push(e.world);
  return straight && startWorld ? [startWorld, e.world] : pts;
}
function reset(ctx: ToolCtx) {
  stroke = null;
  lastScreen = null;
  straight = false;
  ctx.engine.ui.requestRender();
}
function drawStroke(ctx: ToolCtx, g: CanvasRenderingContext2D, widthPx: number, color: string) {
  const s = ctx.session;
  if (!s || !stroke || !stroke.length) return;
  const pts = straight && startWorld && stroke.length ? [startWorld, stroke[stroke.length - 1]] : stroke;
  g.save();
  g.beginPath();
  pts.forEach((p, i) => {
    const q = s.worldToScreen(p);
    if (i) g.lineTo(q.x, q.y);
    else g.moveTo(q.x, q.y);
  });
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.strokeStyle = color;
  g.lineWidth = widthPx;
  g.stroke();
  g.restore();
}
const hasSelectedPath = (ctx: ToolCtx) => {
  const s = ctx.session;
  return !!s && ctx.engine.editableSelection().some((id) => s.doc.nodes[id]?.type === 'path');
};

function alongSelectedPaths(id: ToolId, icon: string, radiusPx: number, run: (ctx: ToolCtx, line: Vec2[], zoom: number) => void): Tool {
  const tool: Tool = {
    meta: { id, icon, group: 'pencil', workspaces: ['vector', 'hybrid', 'illustration'], maturity: 'beta', requires: 'vector' },
    cursor: () => 'crosshair',
    down(ctx, e) {
      if (!ctx.session || e.button !== 0) return;
      if (!hasSelectedPath(ctx)) {
        ctx.engine.toast('info', 'error.selectPath');
        return;
      }
      begin(ctx, e);
    },
    move: (ctx, e) => extend(ctx, e, false),
    up(ctx, e) {
      const line = finish(e);
      const s = ctx.session;
      if (line && s) ctx.engine.guard(() => run(ctx, line, s.viewport.zoom));
      ctx.engine.ui.requestRender();
    },
    cancel: reset,
    deactivate: reset,
    overlay: (ctx, g) => drawStroke(ctx, g, radiusPx * 2, 'rgba(47, 140, 255, 0.28)'),
  };
  return tool;
}

export const smoothTool = alongSelectedPaths('smooth', 'smooth', SMOOTH_RADIUS_PX, (ctx, line, zoom) => smoothPathsAlong(ctx.engine, line, SMOOTH_RADIUS_PX / zoom, SMOOTH_ERROR_PX / zoom));
export const pathEraserTool = alongSelectedPaths('pathEraser', 'pathEraser', PATH_ERASER_RADIUS_PX, (ctx, line, zoom) => erasePathsAlong(ctx.engine, line, PATH_ERASER_RADIUS_PX / zoom));

export const knifeTool: Tool = {
  meta: { id: 'knife', icon: 'knife', group: 'scissors', workspaces: ['vector', 'hybrid', 'illustration'], maturity: 'beta', requires: 'vector' },
  cursor: () => 'crosshair',
  down(ctx, e) {
    if (!ctx.session || e.button !== 0) return;
    begin(ctx, e);
  },
  move: (ctx, e) => extend(ctx, e, true),
  up(ctx, e) {
    const line = finish(e);
    const s = ctx.session;
    if (line && s && line.length >= 2) {
      const cut = ctx.engine.guard(() => knifeAlong(ctx.engine, simplifyPolyline(line, 0.5 / s.viewport.zoom)));
      if (cut && !cut.length) ctx.engine.toast('info', 'toast.knifeNothing');
    }
    ctx.engine.ui.requestRender();
  },
  cancel: reset,
  deactivate: reset,
  overlay: (ctx, g) => drawStroke(ctx, g, 1.5, ACCENT),
};
