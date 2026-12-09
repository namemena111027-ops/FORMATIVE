import type { Tool, ToolCtx } from './types';
import type { Vec2 } from '../core/geometry/vec';
import { hitTest } from './common';
import { ACCENT, screenPoly } from './draw';
import { directTool, drawPathEdit } from './pathTools';
import { drawSelectionFrame, selectTool } from './select';
import { lassoSelect, vectorWandSelect, type SelectMode } from '../app/ops/vectorSelect';

/** Illustrator's Magic Wand and Lasso work on vector objects and anchors (the pixel ones are separate tools). */
const VECTOR_WORKSPACES: Tool['meta']['workspaces'] = ['vector', 'hybrid', 'essentials', 'illustration', 'typography'];

const modeOf = (e: { shift: boolean; alt: boolean }): SelectMode => (e.alt ? 'subtract' : e.shift ? 'add' : 'new');

function clearSelection(ctx: ToolCtx) {
  const s = ctx.session;
  if (!s) return;
  s.pathEdit = null;
  s.setSelection([]);
}

/** selected anchors (one path), or the selected objects' frames */
function drawCurrent(ctx: ToolCtx, g: CanvasRenderingContext2D) {
  const s = ctx.session;
  if (!s) return;
  const pe = s.pathEdit;
  if (pe && s.doc.nodes[pe.nodeId] && s.selection.length === 1 && s.selection[0] === pe.nodeId) drawPathEdit(g, s, pe.nodeId, new Set(pe.points.map((p) => `${p.sub}:${p.index}`)));
  else drawSelectionFrame(ctx, g, false);
}

/** arrows nudge the selected anchors, or else the selected objects */
const nudge: Tool['key'] = (ctx, e) => directTool.key!(ctx, e) || selectTool.key!(ctx, e);

/**
 * Magic Wand (vector): click an object to select every object with a similar
 * fill colour, stroke colour, stroke weight, opacity and/or blend mode (the
 * attributes and tolerances are tool options). Shift adds, Alt subtracts.
 */
export const vectorWandTool: Tool = {
  meta: { id: 'vectorWand', icon: 'vectorWand', shortcut: 'Y', group: 'vectorWand', workspaces: VECTOR_WORKSPACES, maturity: 'stable' },
  cursor: () => 'crosshair',
  down(ctx, e) {
    const s = ctx.session;
    if (!s || e.button !== 0) return;
    const hit = hitTest(s, e.world, { deep: true });
    const mode = modeOf(e);
    if (!hit) {
      if (mode === 'new') clearSelection(ctx);
    } else ctx.engine.guard(() => void vectorWandSelect(ctx.engine, hit, ctx.engine.state.options.vectorWand, mode));
    ctx.engine.ui.requestRender();
  },
  key: nudge,
  overlay: (ctx, g) => drawCurrent(ctx, g),
};

let lasso: { pts: Vec2[]; mode: SelectMode; moved: boolean } | null = null;

/**
 * Lasso (vector): drag around anchor points to select them. Anchors of one
 * path become selected anchors (move them with Direct Selection or the
 * arrows, delete them with Delete); when the lasso catches several paths,
 * the paths are selected. Shift adds, Alt subtracts; a click on nothing
 * deselects.
 */
export const vectorLassoTool: Tool = {
  meta: { id: 'vectorLasso', icon: 'vectorLasso', shortcut: 'Q', group: 'vectorLasso', workspaces: VECTOR_WORKSPACES, maturity: 'stable' },
  cursor: () => 'crosshair',
  down(ctx, e) {
    if (!ctx.session || e.button !== 0) return;
    lasso = { pts: [e.world], mode: modeOf(e), moved: false };
  },
  move(ctx, e) {
    if (!lasso || !e.buttons) return;
    const last = lasso.pts[lasso.pts.length - 1];
    if (Math.hypot(e.world.x - last.x, e.world.y - last.y) * (ctx.session?.viewport.zoom ?? 1) > 1.5) {
      lasso.pts.push(e.world);
      lasso.moved = true;
    }
    ctx.engine.ui.requestRender();
  },
  up(ctx) {
    const l = lasso;
    lasso = null;
    if (!l || !ctx.session) return;
    if (!l.moved || l.pts.length < 3) {
      if (l.mode === 'new') clearSelection(ctx);
    } else ctx.engine.guard(() => void lassoSelect(ctx.engine, l.pts, l.mode));
    ctx.engine.ui.requestRender();
  },
  key: nudge,
  cancel() {
    lasso = null;
  },
  deactivate() {
    lasso = null;
  },
  overlay(ctx, g) {
    const s = ctx.session;
    if (!s) return;
    drawCurrent(ctx, g);
    if (!lasso) return;
    screenPoly(g, lasso.pts.map((p) => s.worldToScreen(p)), false);
    g.setLineDash([4, 3]);
    g.strokeStyle = ACCENT;
    g.lineWidth = 1;
    g.stroke();
    g.setLineDash([]);
  },
};
