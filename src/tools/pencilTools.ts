/**
 * Pencil (freehand path, curve-fitted) and Scissors (cut a path at a point).
 */
import type { Tool, ToolCtx } from './types';
import type { ID, PathNode } from '../core/document/types';
import { apply, invert } from '../core/geometry/matrix';
import type { Vec2 } from '../core/geometry/vec';
import { cutSubPathAt, insertPointAt, type PathGeometry, type SubPath } from '../core/geometry/path';
import { closeLoop, fitRuns, type PencilRun } from '../core/geometry/pencilEdit';
import { pencilEditSelected } from '../app/ops/pathEdit';
import { fitPolylineToSubPath } from '../core/geometry/fit';
import * as tree from '../core/document/tree';
import { worldMatrix } from '../core/document/tree';
import { createPath, makeFill, makeStroke, solid } from '../core/document/factory';
import { hitTest } from './common';
import { anchorAt, segmentAt, editableGeometry } from './pathTools';
import { ACCENT } from './draw';

// ── Pencil ─────────────────────────────────────────────────────────────────

/** the stroke while the button is down, in world space: freehand runs, and straight runs drawn with Alt held */
let runs: PencilRun[] | null = null;
/** screen position of the first sample (closing test is in screen px) */
let startScreen: Vec2 | null = null;
let endScreen: Vec2 | null = null;
const CLOSE_PX = 12;
/** Edit selected paths: how near (screen px) the stroke must start or end to a selected path */
export const PENCIL_EDIT_WITHIN_PX = 12;

const dedupe = (world: Vec2[]) => {
  const pts: Vec2[] = [];
  for (const p of world) if (!pts.length || Math.hypot(p.x - pts[pts.length - 1].x, p.y - pts[pts.length - 1].y) > 1e-6) pts.push(p);
  return pts;
};

/** Fit the drawn polyline and add it as a new path (exported for tests). */
export function pencilPath(ctx: ToolCtx, world: Vec2[], closed: boolean): ID | null {
  return pencilRunsPath(ctx, [{ straight: false, pts: world }], closed);
}

/** Fit the stroke's runs (freehand within the Fidelity, straight runs exactly) and add it as a new path. */
export function pencilRunsPath(ctx: ToolCtx, strokeRuns: PencilRun[], closed: boolean): ID | null {
  const s = ctx.session;
  if (!s) return null;
  const rs = strokeRuns.map((r) => ({ straight: r.straight, pts: dedupe(r.pts) })).filter((r) => r.pts.length >= 2 || (r.pts.length === 1 && strokeRuns.length === 1));
  if (!rs.length || rs.reduce((k, r) => k + r.pts.length, 0) < 2) return null;
  const ip = ctx.engine.insertionPoint(s);
  const pw = ip.parent === s.doc.rootId ? s.doc.nodes[s.doc.rootId].transform : worldMatrix(s.doc, ip.parent);
  const pinv = invert(pw);
  const toLocal = (p: Vec2) => (pinv ? apply(pinv, p) : p);
  // tolerance is given in screen px; convert to the parent's local units
  const scale = Math.sqrt(Math.abs(pw[0] * pw[3] - pw[1] * pw[2])) || 1;
  const o = ctx.engine.state.options.pencil;
  const tol = Math.max(0.05, o.fidelity / s.viewport.zoom / scale);
  let sp: SubPath | null;
  if (rs.length === 1 && !rs[0].straight) sp = fitPolylineToSubPath(rs[0].pts.map(toLocal), closed, tol);
  else {
    sp = fitRuns(rs.map((r) => ({ straight: r.straight, pts: r.pts.map(toLocal) })), tol);
    if (sp && closed) sp = closeLoop(sp) ?? sp;
  }
  if (!sp || sp.points.length < 2) return null;
  const st = ctx.engine.state;
  const geometry: PathGeometry = { subpaths: [sp], fillRule: 'nonzero' };
  const node = createPath(geometry, {
    name: 'Pencil',
    fills: o.fillNew && st.fill ? [makeFill(solid(st.fill))] : [],
    strokes: [makeStroke(solid(st.stroke ?? { r: 0, g: 0, b: 0, a: 1 }), st.strokeWidth || 1)],
  });
  s.execute('history.pencil', (doc) => tree.insertNode(doc, ctx.engine.placed(ip, node), ip.parent, ip.index));
  s.setSelection([node.id]);
  return node.id;
}

/**
 * What the pencil does with a finished stroke: with Edit selected paths on,
 * a stroke that starts near a selected path edits it; otherwise (or when it
 * starts near none) it becomes a new path.
 */
export function pencilStroke(ctx: ToolCtx, strokeRuns: PencilRun[], closed: boolean): ID | null {
  const s = ctx.session;
  if (!s) return null;
  const o = ctx.engine.state.options.pencil;
  if (o.editSelected !== false && s.selection.length) {
    const z = s.viewport.zoom;
    const S = fitRuns(strokeRuns.map((r) => ({ straight: r.straight, pts: dedupe(r.pts) })), Math.max(1e-3, o.fidelity / z));
    if (S && pencilEditSelected(ctx.engine, S, (o.within ?? PENCIL_EDIT_WITHIN_PX) / z)) return s.selection[0] ?? null;
  }
  return pencilRunsPath(ctx, strokeRuns, closed);
}

/** add a sample to the stroke: Alt held draws (or keeps drawing) a straight run from where it was pressed */
function addSample(p: Vec2, alt: boolean) {
  if (!runs) return;
  const cur = runs[runs.length - 1];
  const last = cur.pts[cur.pts.length - 1];
  if (alt) {
    if (cur.straight) cur.pts[1] = p;
    else runs.push({ straight: true, pts: [last, p] });
  } else if (cur.straight) runs.push({ straight: false, pts: [cur.pts[cur.pts.length - 1], p] });
  else cur.pts.push(p);
}

export const pencilTool: Tool = {
  meta: { id: 'pencil', icon: 'pencil', shortcut: 'N', group: 'pencil', workspaces: ['vector', 'hybrid', 'essentials', 'illustration'], maturity: 'stable' },
  cursor: () => 'crosshair',
  down(ctx, e) {
    if (!ctx.session || e.button !== 0) return;
    runs = [{ straight: false, pts: [e.world] }];
    startScreen = e.screen;
    endScreen = e.screen;
    ctx.engine.ui.requestRender();
  },
  move(ctx, e) {
    if (!runs || !e.buttons || !endScreen) return;
    // one sample per screen pixel of travel keeps the fit input small (a straight run follows every move)
    if (!e.alt && Math.hypot(e.screen.x - endScreen.x, e.screen.y - endScreen.y) < 1) return;
    addSample(e.world, e.alt);
    endScreen = e.screen;
    ctx.engine.ui.requestRender();
  },
  up(ctx, e) {
    if (!runs) return;
    const rs = runs;
    if (endScreen && (e.screen.x !== endScreen.x || e.screen.y !== endScreen.y)) addSample(e.world, e.alt);
    const count = rs.reduce((k, r) => k + r.pts.length, 0);
    const closeIt = ctx.engine.state.options.pencil.closeNearStart && count >= 4 && !!startScreen && Math.hypot(e.screen.x - startScreen.x, e.screen.y - startScreen.y) <= CLOSE_PX;
    runs = null;
    startScreen = endScreen = null;
    // a closed fit wants the end to meet the start, not overlap it
    if (closeIt) {
      const last = rs[rs.length - 1];
      if (!last.straight && last.pts.length > 1) last.pts.pop();
      else if (rs.length === 1) rs[0].pts.pop();
      else last.pts[last.pts.length - 1] = rs[0].pts[0];
    }
    ctx.engine.guard(() => pencilStroke(ctx, rs, closeIt));
    ctx.engine.ui.requestRender();
  },
  cancel(ctx) {
    runs = null;
    startScreen = endScreen = null;
    ctx.engine.ui.requestRender();
  },
  deactivate(ctx) {
    pencilTool.cancel!(ctx);
  },
  overlay(ctx, g) {
    const s = ctx.session;
    if (!s || !runs) return;
    const pts = runs.flatMap((r, i) => (i ? r.pts.slice(1) : r.pts));
    if (pts.length < 2) return;
    g.beginPath();
    pts.forEach((p, i) => {
      const q = s.worldToScreen(p);
      if (i) g.lineTo(q.x, q.y);
      else g.moveTo(q.x, q.y);
    });
    g.strokeStyle = ACCENT;
    g.lineWidth = 1;
    g.stroke();
  },
};

// ── Scissors ───────────────────────────────────────────────────────────────

let scissorsHint = false;

/**
 * Cut the path under the pointer. On a segment a new anchor is inserted first.
 * A closed path opens at the cut; an open path splits in two (a separate object
 * when the path had one subpath, else a second subpath of the same compound).
 */
export function cutPathAt(ctx: ToolCtx, nodeId: ID, sub: number, at: { index: number } | { seg: number; t: number }): ID[] {
  const s = ctx.session!;
  const n = s.doc.nodes[nodeId] as PathNode;
  let g = n.geometry;
  let index: number;
  if ('index' in at) index = at.index;
  else {
    const r = insertPointAt(g, sub, at.seg, at.t);
    g = r.geometry;
    index = r.index;
  }
  const pieces = cutSubPathAt(g.subpaths[sub], index);
  if (!pieces) throw new Error('error.scissorsEnd');
  const subs = g.subpaths.slice();
  if (pieces.length === 1 || g.subpaths.length > 1) {
    subs.splice(sub, 1, ...pieces);
    s.execute('history.scissors', (doc) => tree.updateNode<PathNode>(doc, nodeId, { geometry: { ...g, subpaths: subs } }));
    s.setSelection([nodeId]);
    return [nodeId];
  }
  // one open subpath → two objects; the second piece is a copy of the node above the first
  const copy = tree.cloneSubtrees(s.doc, [nodeId]).roots[0][0] as PathNode;
  copy.geometry = { ...g, subpaths: [pieces[1]] };
  s.execute('history.scissors', (doc) => {
    const p = doc.nodes[n.parent!] as { children: ID[] };
    let d = tree.updateNode<PathNode>(doc, nodeId, { geometry: { ...g, subpaths: [pieces[0]] } });
    d = tree.insertNode(d, copy, n.parent!, p.children.indexOf(nodeId) + 1);
    return d;
  });
  s.setSelection([nodeId, copy.id]);
  return [nodeId, copy.id];
}

function scissorsTarget(ctx: ToolCtx, e: Parameters<NonNullable<Tool['down']>>[1]) {
  const s = ctx.session!;
  const sel = s.selection.find((id) => s.doc.nodes[id]?.type === 'path' && (anchorAt(s, id, e, false) || segmentAt(s, id, e)));
  const id = sel ?? hitTest(s, e.world, { deep: true });
  if (!id || s.doc.nodes[id]?.type !== 'path' || !editableGeometry(s.doc.nodes[id])) return null;
  const a = anchorAt(s, id, e, false);
  if (a) return { id, sub: a.sub, at: { index: a.index } as const };
  const seg = segmentAt(s, id, e);
  if (seg) return { id, sub: seg.sub, at: { seg: seg.seg, t: seg.t } as const };
  return null;
}

export const scissorsTool: Tool = {
  meta: { id: 'scissors', icon: 'scissors', group: 'scissors', workspaces: ['vector', 'hybrid', 'illustration'], maturity: 'stable' },
  cursor: () => (scissorsHint ? 'crosshair' : 'default'),
  down(ctx, e) {
    const s = ctx.session;
    if (!s || e.button !== 0) return;
    const hit = scissorsTarget(ctx, e);
    if (!hit) {
      ctx.engine.toast('info', 'toast.scissorsNeedPath');
      return;
    }
    ctx.engine.guard(() => cutPathAt(ctx, hit.id, hit.sub, hit.at));
    ctx.engine.ui.requestRender();
  },
  move(ctx, e) {
    if (!ctx.session || e.buttons) return;
    const was = scissorsHint;
    scissorsHint = !!scissorsTarget(ctx, e);
    if (was !== scissorsHint) ctx.engine.notify();
  },
};
