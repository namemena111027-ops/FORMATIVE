import type { Tool, ToolCtx, ToolPointer } from './types';
import type { DocSession } from '../app/session';
import type { ID, PathNode, SceneNode, TextNode } from '../core/document/types';
import { type Mat, apply, applyLinear, invert, multiply } from '../core/geometry/matrix';
import {
  type PathGeometry, type PathPoint, type SubPath, corner, insertPointAt, deletePoint, moveAnchors, moveHandle, convertAnchor, nearestOnGeometry,
  reverseSubPath, hasIn, hasOut, getSegment, segmentCount, reshapeSegment, deleteAnchorsSplitting, transformGeometry,
} from '../core/geometry/path';
import type { Vec2 } from '../core/geometry/vec';
import { rectFromPoints, rectContainsPoint } from '../core/geometry/rect';
import * as tree from '../core/document/tree';
import { worldMatrix, updateNode, parentWorldMatrix } from '../core/document/tree';
import { createPath, makeFill, makeStroke, solid } from '../core/document/factory';
import { TOL } from '../core/geometry/tolerance';
import { hitTest, keyStep } from './common';
import { isolationScope } from '../app/ops/isolation';
import { snapPoint, clearSnap, constrain45 } from './snap';
import { ACCENT, drawCircleHandle, drawDashedRect, drawSquareHandle, strokeGeometry } from './draw';
import { cubicPoint } from '../core/geometry/bezier';
import { closeCurvature, extendCurvature, insertCurvaturePoint, moveCurvaturePoint, toggleCurvatureCorner, withSubPath } from '../core/geometry/curvatureEdit';

// ── shared path-editing helpers ────────────────────────────────────────────

/** Editable geometry of a node: path geometry, or the baseline of path text. */
export function editableGeometry(n: SceneNode | undefined): PathGeometry | null {
  if (!n) return null;
  if (n.type === 'path') return n.geometry;
  if (n.type === 'text' && n.mode === 'path' && n.path) return n.path;
  return null;
}

function setGeometry(doc: Parameters<typeof updateNode>[0], id: ID, g: PathGeometry) {
  const n = doc.nodes[id];
  if (n.type === 'text') return updateNode<TextNode>(doc, id, { path: g });
  // editing anchors turns a live shape into a plain path
  return updateNode<PathNode>(doc, id, { geometry: g, shape: null });
}

export interface AnchorHit {
  sub: number;
  index: number;
  part: 'anchor' | 'in' | 'out';
}

export function anchorAt(s: DocSession, nodeId: ID, e: ToolPointer, includeHandles: boolean): AnchorHit | null {
  const g = editableGeometry(s.doc.nodes[nodeId]);
  if (!g) return null;
  const v = multiply(s.viewMatrix(), worldMatrix(s.doc, nodeId));
  const r = TOL.anchorScreenPx;
  const sel = new Set((s.pathEdit?.nodeId === nodeId ? s.pathEdit.points : []).map((p) => `${p.sub}:${p.index}`));
  let best: AnchorHit | null = null;
  let bestD = Infinity;
  g.subpaths.forEach((sp, si) =>
    sp.points.forEach((p, i) => {
      const cand: Array<[AnchorHit['part'], Vec2]> = [['anchor', p]];
      const near = sel.has(`${si}:${i}`) || sel.has(`${si}:${i - 1}`) || sel.has(`${si}:${i + 1}`) || (sp.closed && (sel.has(`${si}:${(i + 1) % sp.points.length}`) || sel.has(`${si}:${(i - 1 + sp.points.length) % sp.points.length}`)));
      if (includeHandles && near) {
        if (hasIn(p)) cand.push(['in', { x: p.inX, y: p.inY }]);
        if (hasOut(p)) cand.push(['out', { x: p.outX, y: p.outY }]);
      }
      for (const [part, q] of cand) {
        const sp2 = apply(v, q);
        const d = Math.hypot(sp2.x - e.screen.x, sp2.y - e.screen.y);
        if (d <= r && d < bestD) {
          bestD = d;
          best = { sub: si, index: i, part };
        }
      }
    }),
  );
  return best;
}

export function segmentAt(s: DocSession, nodeId: ID, e: ToolPointer): { sub: number; seg: number; t: number } | null {
  const g = editableGeometry(s.doc.nodes[nodeId]);
  if (!g) return null;
  const m = worldMatrix(s.doc, nodeId);
  const inv = invert(m);
  if (!inv) return null;
  const lp = apply(inv, e.world);
  const near = nearestOnGeometry(g, lp);
  if (!near) return null;
  const wp = apply(m, near.point);
  const sp = s.worldToScreen(wp);
  if (Math.hypot(sp.x - e.screen.x, sp.y - e.screen.y) > TOL.hitScreenPx) return null;
  return { sub: near.sub, seg: near.seg, t: near.t };
}

function toLocal(s: DocSession, id: ID, w: Vec2): Vec2 {
  const inv = invert(worldMatrix(s.doc, id));
  return inv ? apply(inv, w) : w;
}

function localDelta(s: DocSession, id: ID, dw: Vec2): Vec2 {
  const inv = invert(worldMatrix(s.doc, id));
  return inv ? applyLinear(inv, dw) : dw;
}

/** Draw anchors + handles of an editable path in screen space. */
export function drawPathEdit(g: CanvasRenderingContext2D, s: DocSession, nodeId: ID, selected: Set<string>, showAllHandles = false): void {
  const geom = editableGeometry(s.doc.nodes[nodeId]);
  if (!geom) return;
  const m = worldMatrix(s.doc, nodeId);
  strokeGeometry(g, s, geom, m, ACCENT, 1);
  const v = multiply(s.viewMatrix(), m);
  geom.subpaths.forEach((sp, si) => {
    const n = sp.points.length;
    sp.points.forEach((p, i) => {
      const isSel = selected.has(`${si}:${i}`);
      const neighborSel = selected.has(`${si}:${i - 1}`) || selected.has(`${si}:${i + 1}`) || (sp.closed && (selected.has(`${si}:${(i + 1) % n}`) || selected.has(`${si}:${(i - 1 + n) % n}`)));
      const a = apply(v, p);
      if (isSel || neighborSel || showAllHandles) {
        for (const [has, hx, hy] of [[hasIn(p), p.inX, p.inY], [hasOut(p), p.outX, p.outY]] as Array<[boolean, number, number]>) {
          if (!has) continue;
          const h = apply(v, { x: hx, y: hy });
          g.beginPath();
          g.moveTo(a.x, a.y);
          g.lineTo(h.x, h.y);
          g.strokeStyle = ACCENT;
          g.lineWidth = 1;
          g.stroke();
          drawCircleHandle(g, h, 3);
        }
      }
      drawSquareHandle(g, a, 7, isSel ? ACCENT : '#fff', ACCENT);
    });
  });
}

// ── Direct Selection ───────────────────────────────────────────────────────

type DState =
  | { kind: 'idle' }
  | { kind: 'anchors'; start: Vec2; orig: PathGeometry; nodeId: ID; moved: boolean }
  | { kind: 'handle'; nodeId: ID; sub: number; index: number; which: 'in' | 'out'; orig: PathGeometry }
  | { kind: 'segment'; nodeId: ID; sub: number; seg: number; t: number; start: Vec2; orig: PathGeometry }
  | { kind: 'marquee'; a: Vec2; b: Vec2; add: boolean; nodeId: ID | null };

let dstate: DState = { kind: 'idle' };

function editTarget(s: DocSession): ID | null {
  if (s.pathEdit && editableGeometry(s.doc.nodes[s.pathEdit.nodeId])) return s.pathEdit.nodeId;
  const id = s.selection[s.selection.length - 1];
  return id && editableGeometry(s.doc.nodes[id]) ? id : null;
}

export const directTool: Tool = {
  meta: { id: 'direct', icon: 'direct', shortcut: 'A', group: 'direct', workspaces: ['vector', 'hybrid', 'essentials', 'illustration', 'typography'], maturity: 'stable' },
  cursor: () => (dstate.kind === 'anchors' || dstate.kind === 'handle' || dstate.kind === 'segment' ? 'move' : 'default'),
  down(ctx, e) {
    const s = ctx.session;
    if (!s || e.button !== 0) return;
    const target = editTarget(s);
    if (target) {
      const hit = anchorAt(s, target, e, true);
      if (hit) {
        const geom = editableGeometry(s.doc.nodes[target])!;
        if (hit.part === 'anchor') {
          const key = `${hit.sub}:${hit.index}`;
          const pts = s.pathEdit?.nodeId === target ? s.pathEdit.points : [];
          const isSel = pts.some((p) => `${p.sub}:${p.index}` === key);
          const next = e.shift ? (isSel ? pts.filter((p) => `${p.sub}:${p.index}` !== key) : [...pts, { sub: hit.sub, index: hit.index }]) : isSel ? pts : [{ sub: hit.sub, index: hit.index }];
          s.pathEdit = { nodeId: target, points: next };
          s.selection = [target];
          s.begin('history.editAnchors');
          dstate = { kind: 'anchors', start: e.world, orig: geom, nodeId: target, moved: false };
        } else {
          s.begin('history.editHandle');
          dstate = { kind: 'handle', nodeId: target, sub: hit.sub, index: hit.index, which: hit.part, orig: geom };
        }
        s.touch();
        return;
      }
      const seg = segmentAt(s, target, e);
      if (seg) {
        const geom = editableGeometry(s.doc.nodes[target])!;
        const sp = geom.subpaths[seg.sub];
        const b = (seg.seg + 1) % sp.points.length;
        s.pathEdit = { nodeId: target, points: [{ sub: seg.sub, index: seg.seg }, { sub: seg.sub, index: b }] };
        if (hasOut(sp.points[seg.seg]) || hasIn(sp.points[b])) {
          // a curved segment is reshaped: the curve follows the pointer, the anchors stay
          s.begin('history.reshapeSegment');
          dstate = { kind: 'segment', nodeId: target, sub: seg.sub, seg: seg.seg, t: seg.t, start: e.world, orig: geom };
        } else {
          // a straight segment moves with both of its anchors
          s.begin('history.editAnchors');
          dstate = { kind: 'anchors', start: e.world, orig: geom, nodeId: target, moved: false };
        }
        s.touch();
        return;
      }
    }
    const hit = hitTest(s, e.world, { deep: true });
    if (hit && editableGeometry(s.doc.nodes[hit])) {
      s.setSelection([hit]);
      s.pathEdit = { nodeId: hit, points: [] };
      const a = anchorAt(s, hit, e, false);
      if (a) {
        s.pathEdit.points = [{ sub: a.sub, index: a.index }];
        s.begin('history.editAnchors');
        dstate = { kind: 'anchors', start: e.world, orig: editableGeometry(s.doc.nodes[hit])!, nodeId: hit, moved: false };
      } else {
        // clicking a fill selects the whole path's anchors for dragging
        const g = editableGeometry(s.doc.nodes[hit])!;
        s.pathEdit.points = g.subpaths.flatMap((sp, si) => sp.points.map((_, i) => ({ sub: si, index: i })));
        s.begin('history.move');
        dstate = { kind: 'anchors', start: e.world, orig: g, nodeId: hit, moved: false };
      }
      s.touch();
      return;
    }
    if (hit) s.setSelection([hit]);
    dstate = { kind: 'marquee', a: e.world, b: e.world, add: e.shift, nodeId: target };
    if (!e.shift && !target) {
      s.pathEdit = null;
      s.setSelection([]);
    }
  },
  move(ctx, e) {
    const s = ctx.session;
    if (!s) return;
    if (!e.buttons) {
      ctx.engine.ui.requestRender();
      return;
    }
    if (dstate.kind === 'anchors') {
      const st = dstate;
      const snapped = snapPoint(ctx.engine, s, e.world, [st.nodeId]);
      let dw = { x: snapped.x - st.start.x, y: snapped.y - st.start.y };
      if (e.shift) dw = Math.abs(dw.x) > Math.abs(dw.y) ? { x: dw.x, y: 0 } : { x: 0, y: dw.y };
      const dl = localDelta(s, st.nodeId, dw);
      st.moved = true;
      s.update((doc) => setGeometry(doc, st.nodeId, moveAnchors(st.orig, s.pathEdit?.points ?? [], dl.x, dl.y)));
    } else if (dstate.kind === 'segment') {
      const st = dstate;
      const dl = localDelta(s, st.nodeId, { x: e.world.x - st.start.x, y: e.world.y - st.start.y });
      s.update((doc) => setGeometry(doc, st.nodeId, reshapeSegment(st.orig, st.sub, st.seg, st.t, dl.x, dl.y)));
    } else if (dstate.kind === 'handle') {
      const st = dstate;
      const lp = toLocal(s, st.nodeId, e.world);
      s.update((doc) => setGeometry(doc, st.nodeId, moveHandle(st.orig, st.sub, st.index, st.which, lp.x, lp.y, e.alt)));
    } else if (dstate.kind === 'marquee') {
      dstate.b = e.world;
      ctx.engine.ui.requestRender();
    }
  },
  up(ctx) {
    const s = ctx.session;
    clearSnap();
    if (!s) return;
    if (dstate.kind === 'anchors' || dstate.kind === 'handle' || dstate.kind === 'segment') ctx.engine.guard(() => s.commit());
    else if (dstate.kind === 'marquee') {
      const r = rectFromPoints(dstate.a, dstate.b);
      let target = dstate.nodeId;
      if (!target && r.width + r.height > 0) {
        // marquee over any path picks it up
        const g = s.doc.nodes[s.doc.rootId];
        if (g.type === 'group')
          for (const id of g.children.slice().reverse())
            if (editableGeometry(s.doc.nodes[id])) {
              const geom = editableGeometry(s.doc.nodes[id])!;
              const m = worldMatrix(s.doc, id);
              if (geom.subpaths.some((sp) => sp.points.some((p) => rectContainsPoint(r, apply(m, p))))) {
                target = id;
                break;
              }
            }
      }
      if (target) {
        const geom = editableGeometry(s.doc.nodes[target])!;
        const m = worldMatrix(s.doc, target);
        const pts: Array<{ sub: number; index: number }> = [];
        geom.subpaths.forEach((sp, si) => sp.points.forEach((p, i) => rectContainsPoint(r, apply(m, p)) && pts.push({ sub: si, index: i })));
        const prev = dstate.add && s.pathEdit?.nodeId === target ? s.pathEdit.points : [];
        const keys = new Set(prev.map((p) => `${p.sub}:${p.index}`));
        s.pathEdit = { nodeId: target, points: [...prev, ...pts.filter((p) => !keys.has(`${p.sub}:${p.index}`))] };
        s.selection = [target];
        s.touch();
      }
    }
    dstate = { kind: 'idle' };
    ctx.engine.ui.requestRender();
  },
  key(ctx, e) {
    const s = ctx.session;
    if (!s?.pathEdit?.points.length) return false;
    const step = keyStep(ctx.engine, e.shiftKey);
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (!d) return false;
    const pe = s.pathEdit;
    ctx.engine.guard(() =>
      s.execute('history.nudge', (doc) => {
        const dl = localDelta(s, pe.nodeId, { x: d[0], y: d[1] });
        return setGeometry(doc, pe.nodeId, moveAnchors(editableGeometry(doc.nodes[pe.nodeId])!, pe.points, dl.x, dl.y));
      }, 'nudge-anchors'),
    );
    return true;
  },
  cancel(ctx) {
    if (ctx.session?.inTransaction && (dstate.kind === 'anchors' || dstate.kind === 'handle' || dstate.kind === 'segment')) ctx.session.cancel();
    dstate = { kind: 'idle' };
  },
  activate(ctx) {
    const s = ctx.session;
    if (s) {
      const t = editTarget(s);
      s.pathEdit = t ? { nodeId: t, points: s.pathEdit?.nodeId === t ? s.pathEdit.points : [] } : null;
    }
  },
  deactivate(ctx) {
    directTool.cancel!(ctx);
  },
  overlay(ctx, g) {
    const s = ctx.session;
    if (!s) return;
    const t = editTarget(s);
    if (t) drawPathEdit(g, s, t, new Set((s.pathEdit?.points ?? []).map((p) => `${p.sub}:${p.index}`)));
    if (dstate.kind === 'marquee') drawDashedRect(g, s.worldToScreen(dstate.a), s.worldToScreen(dstate.b));
  },
};

/**
 * Delete selected anchors (Delete key while direct-selecting). Returns true if handled.
 * With `split` (Illustrator behaviour) the segments on both sides go too, so the path
 * breaks there; otherwise the neighbours are joined by a new segment.
 */
export function deleteSelectedAnchors(s: DocSession, split = false): boolean {
  const pe = s.pathEdit;
  if (!pe?.points.length) return false;
  const n = s.doc.nodes[pe.nodeId];
  const g = editableGeometry(n);
  if (!g) return false;
  if (split && n.type === 'path') return deleteAnchorsBreaking(s, n, pe.points);
  s.execute('history.deleteAnchors', (doc) => {
    let geom = g;
    const sorted = pe.points.slice().sort((a, b) => b.sub - a.sub || b.index - a.index);
    for (const p of sorted) geom = deletePoint(geom, p.sub, p.index);
    if (!geom.subpaths.length || geom.subpaths.every((sp) => sp.points.length < 2)) {
      // nothing drawable left → delete the object
      return tree.removeNodes(doc, [pe.nodeId]);
    }
    return setGeometry(doc, pe.nodeId, geom);
  });
  s.pathEdit = s.doc.nodes[pe.nodeId] ? { nodeId: pe.nodeId, points: [] } : null;
  s.touch();
  return true;
}

/**
 * Illustrator's Delete: remove the anchors and the segments touching them. A path with
 * one subpath that falls apart becomes separate objects (the first piece keeps the
 * object, the others are copies stacked right above it, as Scissors does); pieces of a
 * compound path stay subpaths of it. Nothing drawable left → the object is deleted.
 */
function deleteAnchorsBreaking(s: DocSession, n: PathNode, points: ReadonlyArray<{ sub: number; index: number }>): boolean {
  const g = n.geometry;
  const bySub = new Map<number, number[]>();
  for (const p of points) bySub.set(p.sub, [...(bySub.get(p.sub) ?? []), p.index]);
  const subs = g.subpaths.flatMap((sp, i) => (bySub.has(i) ? deleteAnchorsSplitting(sp, bySub.get(i)!) : [sp]));
  const kept = subs.filter((sp) => sp.points.length >= 2);
  const copies: PathNode[] = [];
  if (g.subpaths.length === 1)
    for (const sp of kept.slice(1)) {
      const c = tree.cloneSubtrees(s.doc, [n.id]).roots[0][0] as PathNode;
      c.geometry = { ...g, subpaths: [sp] };
      copies.push(c);
    }
  s.execute('history.deleteAnchors', (doc) => {
    if (!kept.length) return tree.removeNodes(doc, [n.id]);
    let d = setGeometry(doc, n.id, { ...g, subpaths: g.subpaths.length === 1 ? [kept[0]] : kept });
    const parent = d.nodes[n.parent!] as { children: ID[] };
    const at = parent.children.indexOf(n.id) + 1;
    copies.forEach((c, k) => (d = tree.insertNode(d, c, n.parent!, at + k)));
    return d;
  });
  if (s.doc.nodes[n.id]) {
    s.setSelection([n.id, ...copies.map((c) => c.id)]);
    s.pathEdit = { nodeId: n.id, points: [] };
  } else {
    s.setSelection([]);
    s.pathEdit = null;
  }
  s.touch();
  return true;
}


// ── Pen ────────────────────────────────────────────────────────────────────

type PState =
  | { kind: 'idle' }
  /** handleOnly: dragging only the out-handle of the last anchor (after clicking it); spaceFrom: Space held — the drag moves the anchor */
  | { kind: 'drawing'; nodeId: ID; sub: number; dragging: boolean; anchor: Vec2; last: number; handleOnly?: boolean; spaceFrom?: Vec2 | null }
  | { kind: 'edit'; nodeId: ID; sub: number; index: number; orig: PathGeometry; anchor: Vec2 };

let pstate: PState = { kind: 'idle' };
let penHover: Vec2 | null = null;
let penHint: 'close' | 'join' | 'add' | 'delete' | 'continue' | null = null;

function newPathStyle(ctx: ToolCtx) {
  const st = ctx.engine.state;
  return {
    fills: st.fill ? [makeFill(solid(st.fill))] : [],
    strokes: st.stroke ? [makeStroke(solid(st.stroke), st.strokeWidth)] : [],
  };
}

function finishPen(ctx: ToolCtx): void {
  const s = ctx.session;
  if (pstate.kind === 'drawing' && s) {
    const n = s.doc.nodes[pstate.nodeId];
    const g = editableGeometry(n);
    if (g && g.subpaths[pstate.sub] && g.subpaths[pstate.sub].points.length < 2) {
      // a single click leaves no drawable path — remove it in one step
      const id = pstate.nodeId;
      const sub = pstate.sub;
      ctx.engine.guard(() =>
        s.execute('history.pen', (doc) => {
          if (g.subpaths.length === 1) return tree.removeNodes(doc, [id]);
          return setGeometry(doc, id, { ...g, subpaths: g.subpaths.filter((_, i) => i !== sub) });
        }),
      );
    }
    s.pathEdit = s.doc.nodes[pstate.nodeId] ? { nodeId: pstate.nodeId, points: [] } : null;
  }
  pstate = { kind: 'idle' };
  penHint = null;
  ctx.engine.ui.requestRender();
}

/**
 * The end of another open path (or of another open subpath of the path being drawn)
 * under the pointer: visible, unlocked paths only, the nearest within the anchor
 * tolerance. Path text is not a candidate.
 */
function openEndAt(s: DocSession, e: ToolPointer, drawing: { nodeId: ID; sub: number }): { nodeId: ID; sub: number; index: number } | null {
  let best: { nodeId: ID; sub: number; index: number } | null = null;
  let bestD: number = TOL.anchorScreenPx;
  tree.walk(s.doc, (n) => {
    if (!n.visible) return false;
    if (n.type !== 'path' || tree.isEffectivelyLocked(s.doc, n.id)) return;
    const v = multiply(s.viewMatrix(), worldMatrix(s.doc, n.id));
    n.geometry.subpaths.forEach((sp, si) => {
      if (sp.closed || !sp.points.length || (n.id === drawing.nodeId && si === drawing.sub)) return;
      for (const index of new Set([0, sp.points.length - 1])) {
        const q = apply(v, sp.points[index]);
        const d = Math.hypot(q.x - e.screen.x, q.y - e.screen.y);
        if (d <= bestD) {
          bestD = d;
          best = { nodeId: n.id, sub: si, index };
        }
      }
    });
  }, isolationScope(s));
  return best;
}

/**
 * Pen: join the path being drawn to the end of another open path. The other subpath is
 * appended (reversed when its last anchor was clicked), keeping its shape on the page;
 * the joined anchor's handle on the new segment is retracted. The other object goes
 * away when that was its only subpath. Returns the merged geometry and where the joined
 * anchor is, for the drag that may follow.
 */
function joinToOpenEnd(doc: Parameters<typeof updateNode>[0], st: { nodeId: ID; sub: number }, hit: { nodeId: ID; sub: number; index: number }) {
  const cur = doc.nodes[st.nodeId] as PathNode;
  const other = doc.nodes[hit.nodeId] as PathNode;
  const inv = invert(worldMatrix(doc, cur.id));
  const toCur = inv ? multiply(inv, worldMatrix(doc, other.id)) : worldMatrix(doc, other.id);
  let b = transformGeometry({ subpaths: [other.geometry.subpaths[hit.sub]], fillRule: 'nonzero' }, toCur).subpaths[0];
  if (hit.index !== 0) b = reverseSubPath(b);
  const e0 = b.points[0];
  b = { ...b, points: [{ ...e0, inX: e0.x, inY: e0.y, kind: 'corner' as const }, ...b.points.slice(1)] };
  const a = cur.geometry.subpaths[st.sub];
  const merged: SubPath = { closed: false, points: [...a.points, ...b.points] };
  const index = a.points.length;
  let subs = cur.geometry.subpaths.map((x, i) => (i === st.sub ? merged : x));
  let sub = st.sub;
  if (other.id === cur.id) {
    subs = subs.filter((_, i) => i !== hit.sub);
    if (hit.sub < st.sub) sub--;
  }
  const geometry: PathGeometry = { ...cur.geometry, subpaths: subs };
  let d = setGeometry(doc, cur.id, geometry);
  if (other.id !== cur.id) {
    const rest = other.geometry.subpaths.filter((_, i) => i !== hit.sub);
    d = rest.length ? updateNode<PathNode>(d, other.id, { geometry: { ...other.geometry, subpaths: rest }, shape: null }) : tree.removeNodes(d, [other.id]);
  }
  return { doc: d, geometry, sub, index };
}

/** Backspace while drawing: remove the last placed anchor (the whole path when it was the only one). */
function penBackspace(ctx: ToolCtx): void {
  const s = ctx.session;
  if (!s || pstate.kind !== 'drawing') return;
  const st = pstate;
  const g = editableGeometry(s.doc.nodes[st.nodeId]);
  const sp = g?.subpaths[st.sub];
  if (!g || !sp) return finishPen(ctx);
  if (sp.points.length <= 1) {
    ctx.engine.guard(() =>
      s.execute('history.deleteAnchor', (doc) => (g.subpaths.length === 1 ? tree.removeNodes(doc, [st.nodeId]) : setGeometry(doc, st.nodeId, { ...g, subpaths: g.subpaths.filter((_, i) => i !== st.sub) }))),
    );
    pstate = { kind: 'idle' };
    s.pathEdit = null;
    penHint = null;
    ctx.engine.ui.requestRender();
    return;
  }
  const pts = sp.points.slice(0, -1);
  ctx.engine.guard(() => s.execute('history.deleteAnchor', (doc) => setGeometry(doc, st.nodeId, { ...g, subpaths: g.subpaths.map((x, i) => (i === st.sub ? { ...x, points: pts } : x)) })));
  const nl = pts[pts.length - 1];
  pstate = { ...st, last: pts.length - 1, anchor: apply(worldMatrix(s.doc, st.nodeId), nl), handleOnly: false, spaceFrom: null };
  ctx.engine.ui.requestRender();
}

export const penTool: Tool = {
  meta: { id: 'pen', icon: 'pen', shortcut: 'P', group: 'pen', workspaces: ['vector', 'hybrid', 'essentials', 'illustration', 'typography'], maturity: 'stable' },
  cursor: () => (penHint === 'close' || penHint === 'join' ? 'cell' : penHint === 'add' ? 'copy' : penHint === 'delete' ? 'not-allowed' : 'crosshair'),
  down(ctx, e) {
    const s = ctx.session;
    if (!s || e.button !== 0) return;
    let w = snapPoint(ctx.engine, s, e.world, []);
    if (pstate.kind === 'drawing') {
      const st = pstate;
      const n = s.doc.nodes[st.nodeId];
      const g = editableGeometry(n);
      if (!g) return finishPen(ctx);
      const sp = g.subpaths[st.sub];
      // Ctrl/⌘-click ends the open path without adding an anchor
      if (e.mod) return finishPen(ctx);
      // click (or drag) on the last anchor: retract its outgoing handle, then drag a new one independently
      const lastPt = sp.points[sp.points.length - 1];
      if (lastPt) {
        const lw = apply(worldMatrix(s.doc, st.nodeId), lastPt);
        const ls = s.worldToScreen(lw);
        if (Math.hypot(ls.x - e.screen.x, ls.y - e.screen.y) <= TOL.anchorScreenPx) {
          s.begin('history.pen');
          const li = sp.points.length - 1;
          s.update((doc) =>
            setGeometry(doc, st.nodeId, {
              ...g,
              subpaths: g.subpaths.map((x, i) => (i === st.sub ? { ...x, points: x.points.map((p, j) => (j === li ? { ...p, outX: p.x, outY: p.y, kind: 'corner' as const } : p)) } : x)),
            }),
          );
          pstate = { ...st, dragging: true, anchor: lw, last: li, handleOnly: true, spaceFrom: null };
          return;
        }
      }
      if (e.shift && sp.points.length) w = constrain45(apply(worldMatrix(s.doc, st.nodeId), sp.points[sp.points.length - 1]), w);
      // close on first anchor
      const first = sp.points[0];
      const fs = s.worldToScreen(apply(worldMatrix(s.doc, st.nodeId), first));
      if (sp.points.length >= 2 && Math.hypot(fs.x - e.screen.x, fs.y - e.screen.y) <= TOL.anchorScreenPx) {
        s.begin('history.closePath');
        s.update((doc) => setGeometry(doc, st.nodeId, { ...g, subpaths: g.subpaths.map((x, i) => (i === st.sub ? { ...x, closed: true } : x)) }));
        pstate = { kind: 'edit', nodeId: st.nodeId, sub: st.sub, index: 0, orig: editableGeometry(s.doc.nodes[st.nodeId])!, anchor: apply(worldMatrix(s.doc, st.nodeId), first) };
        return;
      }
      // join to the end of another open path (Illustrator); a drag then shapes the joined anchor like closing does
      const end = n.type === 'path' && sp.points.length ? openEndAt(s, e, st) : null;
      if (end) {
        const j = joinToOpenEnd(s.doc, st, end);
        s.begin('history.join');
        s.update(() => j.doc);
        s.selection = [st.nodeId];
        pstate = { kind: 'edit', nodeId: st.nodeId, sub: j.sub, index: j.index, orig: j.geometry, anchor: apply(worldMatrix(s.doc, st.nodeId), j.geometry.subpaths[j.sub].points[j.index]) };
        return;
      }
      const lp = toLocal(s, st.nodeId, w);
      s.begin('history.addAnchor');
      s.update((doc) => setGeometry(doc, st.nodeId, { ...g, subpaths: g.subpaths.map((x, i) => (i === st.sub ? { ...x, points: [...x.points, corner(lp.x, lp.y)] } : x)) }));
      pstate = { ...st, dragging: true, anchor: w, last: sp.points.length, handleOnly: false, spaceFrom: null };
      return;
    }
    // not drawing: continue / add / delete on the selected path
    const target = s.selection.length === 1 && editableGeometry(s.doc.nodes[s.selection[0]]) ? s.selection[0] : null;
    if (target) {
      const g = editableGeometry(s.doc.nodes[target])!;
      const a = anchorAt(s, target, e, false);
      if (a) {
        const sp = g.subpaths[a.sub];
        const isEnd = !sp.closed && (a.index === 0 || a.index === sp.points.length - 1);
        if (isEnd) {
          // continue an open path from its endpoint
          s.begin('history.pen');
          if (a.index === 0 && sp.points.length > 1) s.update((doc) => setGeometry(doc, target, { ...g, subpaths: g.subpaths.map((x, i) => (i === a.sub ? reverseSubPath(x) : x)) }));
          const g2 = editableGeometry(s.doc.nodes[target])!;
          s.commit();
          pstate = { kind: 'drawing', nodeId: target, sub: a.sub, dragging: false, anchor: e.world, last: g2.subpaths[a.sub].points.length - 1 };
          return;
        }
        ctx.engine.guard(() => s.execute('history.deleteAnchor', (doc) => setGeometry(doc, target, deletePoint(g, a.sub, a.index))));
        return;
      }
      const seg = segmentAt(s, target, e);
      if (seg) {
        ctx.engine.guard(() => s.execute('history.addAnchor', (doc) => setGeometry(doc, target, insertPointAt(g, seg.sub, seg.seg, seg.t).geometry)));
        return;
      }
    }
    // start a new path
    const ip = ctx.engine.insertionPoint(s);
    const pinv = invert(ip.parent === s.doc.rootId ? s.doc.nodes[s.doc.rootId].transform : worldMatrix(s.doc, ip.parent));
    const lp = pinv ? apply(pinv, w) : w;
    const node = createPath({ subpaths: [{ closed: false, points: [corner(lp.x, lp.y)] }], fillRule: 'nonzero' }, { name: 'Path', ...newPathStyle(ctx) });
    s.begin('history.pen');
    s.update((doc) => tree.insertNode(doc, ctx.engine.placed(ip, node), ip.parent, ip.index));
    s.selection = [node.id];
    pstate = { kind: 'drawing', nodeId: node.id, sub: 0, dragging: true, anchor: w, last: 0 };
  },
  move(ctx, e) {
    const s = ctx.session;
    if (!s) return;
    penHover = e.world;
    penHint = null;
    if (pstate.kind === 'drawing' && pstate.dragging && e.buttons) {
      const st = pstate;
      const g = editableGeometry(s.doc.nodes[st.nodeId]);
      if (!g) return;
      if (st.spaceFrom) {
        // Space held: reposition the anchor being placed (its handles move with it)
        const d = localDelta(s, st.nodeId, { x: e.world.x - st.spaceFrom.x, y: e.world.y - st.spaceFrom.y });
        s.update((doc) => setGeometry(doc, st.nodeId, moveAnchors(g, [{ sub: st.sub, index: st.last }], d.x, d.y)));
        pstate = { ...st, anchor: { x: st.anchor.x + e.world.x - st.spaceFrom.x, y: st.anchor.y + e.world.y - st.spaceFrom.y }, spaceFrom: e.world };
        return;
      }
      // Shift constrains the handle to 45° steps around the anchor
      const out = toLocal(s, st.nodeId, e.shift ? constrain45(st.anchor, e.world) : e.world);
      const a = toLocal(s, st.nodeId, st.anchor);
      if (st.handleOnly) {
        s.update((doc) => setGeometry(doc, st.nodeId, moveHandle(g, st.sub, st.last, 'out', out.x, out.y, true)));
        return;
      }
      s.update((doc) =>
        setGeometry(doc, st.nodeId, {
          ...g,
          subpaths: g.subpaths.map((sp, i) => {
            if (i !== st.sub) return sp;
            const pts = sp.points.slice();
            const p = { ...pts[st.last] };
            p.outX = out.x;
            p.outY = out.y;
            if (!e.alt) {
              p.inX = 2 * a.x - out.x;
              p.inY = 2 * a.y - out.y;
              p.kind = 'symmetric';
            } else p.kind = 'corner';
            pts[st.last] = p;
            return { ...sp, points: pts };
          }),
        }),
      );
      return;
    }
    if (pstate.kind === 'edit' && e.buttons) {
      // dragging after closing: the first anchor becomes smooth, its outgoing handle under the pointer and the
      // incoming one (shaping the closing segment) mirrored; with Alt only the incoming handle moves, so the first
      // segment keeps its shape and the anchor is a corner
      const st = pstate;
      const lp = toLocal(s, st.nodeId, e.world);
      const a = toLocal(s, st.nodeId, st.anchor);
      const inX = 2 * a.x - lp.x, inY = 2 * a.y - lp.y;
      if (e.alt) s.update((doc) => setGeometry(doc, st.nodeId, moveHandle(st.orig, st.sub, st.index, 'in', inX, inY, true)));
      else
        s.update((doc) =>
          setGeometry(doc, st.nodeId, {
            ...st.orig,
            subpaths: st.orig.subpaths.map((sp, i) => (i !== st.sub ? sp : { ...sp, points: sp.points.map((p, j) => (j === st.index ? { ...p, outX: lp.x, outY: lp.y, inX, inY, kind: 'symmetric' as const } : p)) })),
          }),
        );
      return;
    }
    if (pstate.kind === 'drawing') {
      const g = editableGeometry(s.doc.nodes[pstate.nodeId]);
      const sp = g?.subpaths[pstate.sub];
      if (sp && sp.points.length >= 2) {
        const fs = s.worldToScreen(apply(worldMatrix(s.doc, pstate.nodeId), sp.points[0]));
        if (Math.hypot(fs.x - e.screen.x, fs.y - e.screen.y) <= TOL.anchorScreenPx) penHint = 'close';
      }
      if (!penHint && sp?.points.length && s.doc.nodes[pstate.nodeId]?.type === 'path' && openEndAt(s, e, pstate)) penHint = 'join';
    } else {
      const target = s.selection.length === 1 && editableGeometry(s.doc.nodes[s.selection[0]]) ? s.selection[0] : null;
      if (target) {
        const a = anchorAt(s, target, e, false);
        const g = editableGeometry(s.doc.nodes[target])!;
        if (a) penHint = !g.subpaths[a.sub].closed && (a.index === 0 || a.index === g.subpaths[a.sub].points.length - 1) ? 'continue' : 'delete';
        else if (segmentAt(s, target, e)) penHint = 'add';
      }
    }
    ctx.engine.ui.requestRender();
  },
  up(ctx) {
    const s = ctx.session;
    clearSnap();
    if (!s) return;
    if (pstate.kind === 'drawing') {
      pstate.dragging = false;
      ctx.engine.guard(() => s.commit());
    } else if (pstate.kind === 'edit') {
      ctx.engine.guard(() => s.commit());
      const id = pstate.nodeId;
      pstate = { kind: 'idle' };
      s.pathEdit = { nodeId: id, points: [] };
    }
    ctx.engine.ui.requestRender();
  },
  dblclick(ctx) {
    finishPen(ctx);
  },
  key(ctx, e) {
    if (pstate.kind !== 'idle' && e.key === 'Escape') {
      penTool.cancel!(ctx);
      return true;
    }
    if (pstate.kind === 'drawing' && e.key === 'Enter' && !ctx.session?.inTransaction) {
      finishPen(ctx);
      return true;
    }
    if (pstate.kind === 'drawing' && e.code === 'Space' && pstate.dragging) {
      // Space during a handle drag moves the anchor instead (no spring-loaded hand tool)
      if (!pstate.spaceFrom) pstate = { ...pstate, spaceFrom: penHover ?? pstate.anchor };
      return true;
    }
    if (pstate.kind === 'drawing' && !pstate.dragging && (e.key === 'Backspace' || e.key === 'Delete')) {
      penBackspace(ctx);
      return true;
    }
    return false;
  },
  keyUp(_ctx, e) {
    if (pstate.kind === 'drawing' && e.code === 'Space' && pstate.spaceFrom) {
      pstate = { ...pstate, spaceFrom: null };
      return true;
    }
    return false;
  },
  cancel(ctx) {
    if (pstate.kind !== 'idle' && ctx.session?.inTransaction) ctx.session.cancel();
    finishPen(ctx);
  },
  deactivate(ctx) {
    penTool.cancel!(ctx);
  },
  // between clicks the path is committed, so Space → hand → back continues the same path
  suspendable: (ctx) => pstate.kind === 'drawing' && !pstate.dragging && !ctx.session?.inTransaction,
  overlay(ctx, g) {
    const s = ctx.session;
    if (!s) return;
    const id = pstate.kind !== 'idle' ? pstate.nodeId : s.selection.length === 1 ? s.selection[0] : null;
    if (id && editableGeometry(s.doc.nodes[id])) drawPathEdit(g, s, id, new Set(), pstate.kind === 'drawing');
    if (pstate.kind === 'drawing' && !pstate.dragging && penHover && ctx.engine.state.options.pen.rubberBand) {
      const geom = editableGeometry(s.doc.nodes[pstate.nodeId]);
      const sp = geom?.subpaths[pstate.sub];
      const last = sp?.points[sp.points.length - 1];
      if (last) {
        const m = worldMatrix(s.doc, pstate.nodeId);
        const v = multiply(s.viewMatrix(), m);
        const a = apply(v, last);
        const h = apply(v, { x: last.outX, y: last.outY });
        const b = s.worldToScreen(penHover);
        g.beginPath();
        g.moveTo(a.x, a.y);
        g.bezierCurveTo(h.x, h.y, b.x, b.y, b.x, b.y);
        g.strokeStyle = ACCENT;
        g.setLineDash([3, 3]);
        g.stroke();
        g.setLineDash([]);
      }
    }
  },
};

// ── Add / Delete / Convert anchor ──────────────────────────────────────────

function pathUnder(s: DocSession, e: ToolPointer): ID | null {
  const sel = s.selection.length === 1 && editableGeometry(s.doc.nodes[s.selection[0]]) ? s.selection[0] : null;
  if (sel && (anchorAt(s, sel, e, true) || segmentAt(s, sel, e))) return sel;
  const h = hitTest(s, e.world, { deep: true });
  return h && editableGeometry(s.doc.nodes[h]) ? h : null;
}

export const addAnchorTool: Tool = {
  meta: { id: 'addAnchor', icon: 'addAnchor', shortcut: '+', group: 'pen', workspaces: ['vector', 'hybrid', 'illustration'], maturity: 'stable' },
  cursor: () => 'copy',
  down(ctx, e) {
    const s = ctx.session;
    if (!s) return;
    const id = pathUnder(s, e);
    if (!id) return;
    const seg = segmentAt(s, id, e);
    if (!seg) {
      s.setSelection([id]);
      return;
    }
    const g = editableGeometry(s.doc.nodes[id])!;
    ctx.engine.guard(() => s.execute('history.addAnchor', (doc) => setGeometry(doc, id, insertPointAt(g, seg.sub, seg.seg, seg.t).geometry)));
    s.setSelection([id]);
  },
  overlay(ctx, g) {
    const s = ctx.session;
    if (s?.selection.length === 1 && editableGeometry(s.doc.nodes[s.selection[0]])) drawPathEdit(g, s, s.selection[0], new Set());
  },
};

export const deleteAnchorTool: Tool = {
  meta: { id: 'deleteAnchor', icon: 'deleteAnchor', shortcut: '-', group: 'pen', workspaces: ['vector', 'hybrid', 'illustration'], maturity: 'stable' },
  cursor: () => 'not-allowed',
  down(ctx, e) {
    const s = ctx.session;
    if (!s) return;
    const id = pathUnder(s, e);
    if (!id) return;
    const a = anchorAt(s, id, e, false);
    s.setSelection([id]);
    if (!a) return;
    const g = editableGeometry(s.doc.nodes[id])!;
    ctx.engine.guard(() => s.execute('history.deleteAnchor', (doc) => setGeometry(doc, id, deletePoint(g, a.sub, a.index))));
  },
  overlay: addAnchorTool.overlay,
};

let convertDrag: { nodeId: ID; sub: number; index: number; orig: PathGeometry; which: 'in' | 'out' | 'pull'; anchor: Vec2 } | null = null;

export const convertAnchorTool: Tool = {
  meta: { id: 'convertAnchor', icon: 'convertAnchor', shortcut: 'Shift+C', group: 'pen', workspaces: ['vector', 'hybrid', 'illustration'], maturity: 'stable' },
  cursor: () => 'pointer',
  down(ctx, e) {
    const s = ctx.session;
    if (!s) return;
    const id = pathUnder(s, e);
    if (!id) return;
    s.setSelection([id]);
    s.pathEdit = { nodeId: id, points: [] };
    const a = anchorAt(s, id, e, true);
    if (!a) return;
    const g = editableGeometry(s.doc.nodes[id])!;
    const p = g.subpaths[a.sub].points[a.index];
    s.begin('history.convertAnchor');
    if (a.part === 'anchor') {
      if (p.kind !== 'corner' || hasIn(p) || hasOut(p)) s.update((doc) => setGeometry(doc, id, convertAnchor(g, a.sub, a.index, 'corner')));
      convertDrag = { nodeId: id, sub: a.sub, index: a.index, orig: editableGeometry(s.doc.nodes[id])!, which: 'pull', anchor: apply(worldMatrix(s.doc, id), p) };
    } else convertDrag = { nodeId: id, sub: a.sub, index: a.index, orig: g, which: a.part, anchor: apply(worldMatrix(s.doc, id), p) };
  },
  move(ctx, e) {
    const s = ctx.session;
    if (!s || !convertDrag || !e.buttons) return;
    const cd = convertDrag;
    const lp = toLocal(s, cd.nodeId, e.world);
    if (cd.which === 'pull') {
      const a = toLocal(s, cd.nodeId, cd.anchor);
      const g = moveHandle(moveHandle(cd.orig, cd.sub, cd.index, 'out', lp.x, lp.y, true), cd.sub, cd.index, 'in', 2 * a.x - lp.x, 2 * a.y - lp.y, true);
      s.update((doc) => setGeometry(doc, cd.nodeId, { ...g, subpaths: g.subpaths.map((sp, i) => (i === cd.sub ? { ...sp, points: sp.points.map((p, j) => (j === cd.index ? { ...p, kind: 'symmetric' as PathPoint['kind'] } : p)) } : sp)) }));
    } else s.update((doc) => setGeometry(doc, cd.nodeId, moveHandle(cd.orig, cd.sub, cd.index, cd.which as 'in' | 'out', lp.x, lp.y, true)));
  },
  up(ctx) {
    if (convertDrag) ctx.engine.guard(() => ctx.session?.commit());
    convertDrag = null;
  },
  cancel(ctx) {
    if (convertDrag && ctx.session?.inTransaction) ctx.session.cancel();
    convertDrag = null;
  },
  overlay(ctx, g) {
    const s = ctx.session;
    if (s?.selection.length === 1 && editableGeometry(s.doc.nodes[s.selection[0]])) drawPathEdit(g, s, s.selection[0], new Set(), true);
  },
};

// ── Curvature ──────────────────────────────────────────────────────────────

interface CurvePt {
  x: number;
  y: number;
  corner: boolean;
}

let curve: { nodeId: ID; pts: CurvePt[]; closed: boolean } | null = null;
let curveHover: Vec2 | null = null;
/** editing the selected path with the Curvature tool: an anchor being dragged (in an open transaction) */
let cedit: { nodeId: ID; sub: number; index: number; orig: PathGeometry; from: Vec2; moved: boolean } | null = null;
/** how far (screen px) the pointer moves before a press on an anchor becomes a drag */
const CURVE_DRAG_PX = 2;
/** continuing the selected open path from one of its ends (a click on the end anchor starts it) */
let ccont: { nodeId: ID; sub: number; atStart: boolean } | null = null;

/** the open sub-path being continued, or null (and the mode ends) when it is gone, closed or no longer selected */
function continuedSubPath(s: DocSession): SubPath | null {
  const c = ccont;
  const n = c ? s.doc.nodes[c.nodeId] : null;
  const sp = c && n?.type === 'path' && s.selection.length === 1 && s.selection[0] === c.nodeId ? n.geometry.subpaths[c.sub] : undefined;
  if (!sp || sp.closed || !sp.points.length) {
    ccont = null;
    return null;
  }
  return sp;
}

/** a press while continuing: the other end closes the path, the end itself does nothing, anywhere else adds the next anchor (Alt: a corner) */
function curvatureContinueDown(s: DocSession, e: ToolPointer, w: Vec2): boolean {
  const sp = continuedSubPath(s);
  const c = ccont;
  if (!sp || !c) return false;
  const g = (s.doc.nodes[c.nodeId] as PathNode).geometry;
  const last = sp.points.length - 1;
  const end = c.atStart ? 0 : last, other = c.atStart ? last : 0;
  const hit = anchorAt(s, c.nodeId, e, false);
  if (hit && hit.sub === c.sub && hit.index === end) return true;
  if (hit && hit.sub === c.sub && hit.index === other && sp.points.length >= 3) {
    s.execute('history.closePath', (doc) => setGeometry(doc, c.nodeId, withSubPath(g, c.sub, closeCurvature(sp))));
    ccont = null;
    s.pathEdit = null;
    return true;
  }
  const ext = extendCurvature(sp, c.atStart, toLocal(s, c.nodeId, w), e.alt);
  s.execute('history.curvature', (doc) => setGeometry(doc, c.nodeId, withSubPath(g, c.sub, ext)));
  s.pathEdit = { nodeId: c.nodeId, points: [{ sub: c.sub, index: c.atStart ? 0 : ext.points.length - 1 }] };
  return true;
}

/** the selected path the Curvature tool edits (not while drawing a new curve) */
function curvatureTarget(s: DocSession): ID | null {
  const id = editTarget(s);
  const n = id ? s.doc.nodes[id] : null;
  return n && n.type === 'path' && !tree.isEffectivelyLocked(s.doc, n.id) ? n.id : null;
}

/** press on the selected path: on an anchor → ready to drag it; on a segment → a new point there (shape unchanged), ready to drag */
function curvatureEditDown(ctx: ToolCtx, s: DocSession, e: ToolPointer): boolean {
  const id = curvatureTarget(s);
  if (!id) return false;
  const g = (s.doc.nodes[id] as PathNode).geometry;
  const hit = anchorAt(s, id, e, false);
  if (hit) {
    s.begin('history.curvature');
    cedit = { nodeId: id, sub: hit.sub, index: hit.index, orig: g, from: e.screen, moved: false };
  } else {
    const seg = segmentAt(s, id, e);
    if (!seg) return false;
    const r = insertCurvaturePoint(g, seg.sub, seg.seg, seg.t);
    s.begin('history.curvature');
    s.update((doc) => setGeometry(doc, id, r.geometry));
    cedit = { nodeId: id, sub: seg.sub, index: r.index, orig: r.geometry, from: e.screen, moved: true };
  }
  s.pathEdit = { nodeId: id, points: [{ sub: cedit.sub, index: cedit.index }] };
  s.touch();
  ctx.engine.ui.requestRender();
  return true;
}

/** Catmull–Rom style automatic handles (1/6 of neighbour chord) — still a normal editable Bézier path. */
export function curvatureGeometry(pts: CurvePt[], closed: boolean): PathGeometry {
  const n = pts.length;
  const out: PathPoint[] = pts.map((p, i) => {
    const prev = closed ? pts[(i - 1 + n) % n] : pts[i - 1];
    const next = closed ? pts[(i + 1) % n] : pts[i + 1];
    if (p.corner || !prev || !next) {
      const pp: PathPoint = corner(p.x, p.y);
      // ends get a handle toward the neighbour so the first/last segments curve smoothly
      if (!p.corner && next && !prev && n > 2) {
        const nn = pts[i + 2] ?? next;
        pp.outX = p.x + (next.x - p.x) / 3 + (next.x - nn.x) / 12;
        pp.outY = p.y + (next.y - p.y) / 3 + (next.y - nn.y) / 12;
      }
      if (!p.corner && prev && !next && n > 2) {
        const pp2 = pts[i - 2] ?? prev;
        pp.inX = p.x + (prev.x - p.x) / 3 + (prev.x - pp2.x) / 12;
        pp.inY = p.y + (prev.y - p.y) / 3 + (prev.y - pp2.y) / 12;
      }
      return pp;
    }
    const dx = (next.x - prev.x) / 6;
    const dy = (next.y - prev.y) / 6;
    return { x: p.x, y: p.y, inX: p.x - dx, inY: p.y - dy, outX: p.x + dx, outY: p.y + dy, kind: 'smooth' };
  });
  return { subpaths: [{ closed, points: out }], fillRule: 'nonzero' };
}

function finishCurve(ctx: ToolCtx) {
  const s = ctx.session;
  if (curve && s && curve.pts.length < 2 && s.doc.nodes[curve.nodeId]) {
    const id = curve.nodeId;
    ctx.engine.guard(() => s.execute('history.curvature', (doc) => tree.removeNodes(doc, [id])));
  }
  curve = null;
  ctx.engine.ui.requestRender();
}

export const curvatureTool: Tool = {
  meta: { id: 'curvature', icon: 'curvature', shortcut: 'Shift+`', group: 'curvature', workspaces: ['vector', 'hybrid', 'illustration'], maturity: 'beta' },
  cursor: () => 'crosshair',
  down(ctx, e) {
    const s = ctx.session;
    if (!s || e.button !== 0) return;
    const w = snapPoint(ctx.engine, s, e.world);
    if (curve && !s.doc.nodes[curve.nodeId]) curve = null;
    // continuing the selected path from an end
    if (!curve && ccont && ctx.engine.guard(() => curvatureContinueDown(s, e, w))) {
      ctx.engine.ui.requestRender();
      return;
    }
    // not drawing: a press on the selected path edits it
    if (!curve && ctx.engine.guard(() => curvatureEditDown(ctx, s, e))) return;
    if (curve) {
      const c = curve;
      const first = c.pts[0];
      const fs = s.worldToScreen(apply(worldMatrix(s.doc, c.nodeId), first));
      if (c.pts.length >= 3 && Math.hypot(fs.x - e.screen.x, fs.y - e.screen.y) <= TOL.anchorScreenPx) {
        c.closed = true;
        ctx.engine.guard(() => s.execute('history.closePath', (doc) => setGeometry(doc, c.nodeId, curvatureGeometry(c.pts, true))));
        finishCurve(ctx);
        return;
      }
      const lp = toLocal(s, c.nodeId, w);
      c.pts.push({ x: lp.x, y: lp.y, corner: e.alt });
      ctx.engine.guard(() => s.execute('history.curvature', (doc) => setGeometry(doc, c.nodeId, curvatureGeometry(c.pts, false))));
      return;
    }
    const ip = ctx.engine.insertionPoint(s);
    const pinv = invert(ip.parent === s.doc.rootId ? s.doc.nodes[s.doc.rootId].transform : worldMatrix(s.doc, ip.parent));
    const lp = pinv ? apply(pinv, w) : w;
    const pts = [{ x: lp.x, y: lp.y, corner: e.alt }];
    const node = createPath(curvatureGeometry(pts, false), { name: 'Curve', ...newPathStyle(ctx) });
    ctx.engine.guard(() => s.execute('history.curvature', (doc) => tree.insertNode(doc, ctx.engine.placed(ip, node), ip.parent, ip.index)));
    s.selection = [node.id];
    curve = { nodeId: node.id, pts, closed: false };
  },
  move(ctx, e) {
    curveHover = e.world;
    const s = ctx.session;
    if (cedit && s && s.doc.nodes[cedit.nodeId]) {
      const c = cedit;
      if (!c.moved && Math.hypot(e.screen.x - c.from.x, e.screen.y - c.from.y) < CURVE_DRAG_PX) return;
      c.moved = true;
      const lp = toLocal(s, c.nodeId, snapPoint(ctx.engine, s, e.world));
      const sp = moveCurvaturePoint(c.orig.subpaths[c.sub], c.index, lp);
      ctx.engine.guard(() => s.update((doc) => setGeometry(doc, c.nodeId, withSubPath(c.orig, c.sub, sp))));
    }
    ctx.engine.ui.requestRender();
  },
  up(ctx) {
    const s = ctx.session;
    if (!cedit || !s) return;
    const c = cedit;
    cedit = null;
    ctx.engine.guard(() => s.commit());
    // a click (no drag) on an end of an open sub-path: continue the path from there
    const n = s.doc.nodes[c.nodeId];
    const sp = n?.type === 'path' ? n.geometry.subpaths[c.sub] : undefined;
    if (!c.moved && sp && !sp.closed && (c.index === 0 || c.index === sp.points.length - 1)) ccont = { nodeId: c.nodeId, sub: c.sub, atStart: c.index === 0 && sp.points.length > 1 };
    ctx.engine.ui.requestRender();
  },
  dblclick(ctx, e) {
    const s = ctx.session;
    if (ccont) {
      // a double-click ends continuing (its first click may have added the last anchor)
      ccont = null;
      ctx.engine.ui.requestRender();
      return;
    }
    if (curve || !s) {
      finishCurve(ctx);
      return;
    }
    // double-click an anchor of the selected path: corner ↔ smooth
    const id = curvatureTarget(s);
    const hit = id ? anchorAt(s, id, e, false) : null;
    if (!id || !hit) return;
    const g = (s.doc.nodes[id] as PathNode).geometry;
    const sp = toggleCurvatureCorner(g.subpaths[hit.sub], hit.index);
    ctx.engine.guard(() => s.execute('history.curvature', (doc) => setGeometry(doc, id, withSubPath(g, hit.sub, sp))));
    s.pathEdit = { nodeId: id, points: [{ sub: hit.sub, index: hit.index }] };
    ctx.engine.ui.requestRender();
  },
  key(ctx, e) {
    if (curve && (e.key === 'Enter' || e.key === 'Escape')) {
      finishCurve(ctx);
      return true;
    }
    if (ccont && (e.key === 'Enter' || e.key === 'Escape')) {
      ccont = null;
      ctx.engine.ui.requestRender();
      return true;
    }
    return false;
  },
  cancel(ctx) {
    if (cedit) {
      cedit = null;
      ctx.session?.cancel();
    }
    ccont = null;
    finishCurve(ctx);
  },
  deactivate(ctx) {
    if (cedit) {
      cedit = null;
      ctx.engine.guard(() => ctx.session?.commit());
    }
    ccont = null;
    finishCurve(ctx);
  },
  overlay(ctx, g) {
    const s = ctx.session;
    const sp = s && !curve && ccont ? continuedSubPath(s) : null;
    if (s && sp && ccont && curveHover) {
      // continuing: the path's anchors and a preview of the next segment from the end to the cursor
      const c = ccont;
      drawPathEdit(g, s, c.nodeId, new Set([`${c.sub}:${c.atStart ? 0 : sp.points.length - 1}`]));
      const ext = extendCurvature(sp, c.atStart, toLocal(s, c.nodeId, curveHover), false);
      const v = multiply(s.viewMatrix(), worldMatrix(s.doc, c.nodeId));
      const n = segmentCount(ext);
      const segs = c.atStart ? [0, 1] : [n - 2, n - 1];
      g.beginPath();
      for (const i of segs) {
        if (i < 0 || i >= n) continue;
        const cb = getSegment(ext, i);
        for (let k = 0; k <= 16; k++) {
          const q = apply(v, cubicPoint(cb, k / 16));
          if (k === 0) g.moveTo(q.x, q.y);
          else g.lineTo(q.x, q.y);
        }
      }
      g.strokeStyle = ACCENT;
      g.setLineDash([3, 3]);
      g.stroke();
      g.setLineDash([]);
      return;
    }
    if (s && !curve) {
      // the selected path's anchors, to drag, add to and convert
      const id = curvatureTarget(s);
      if (id) drawPathEdit(g, s, id, new Set((s.pathEdit?.nodeId === id ? s.pathEdit.points : []).map((p) => `${p.sub}:${p.index}`)));
      return;
    }
    if (!s || !curve || !s.doc.nodes[curve.nodeId]) return;
    drawPathEdit(g, s, curve.nodeId, new Set());
    if (curveHover) {
      // preview the curve if the next point were placed at the cursor
      const lp = toLocal(s, curve.nodeId, curveHover);
      const geom = curvatureGeometry([...curve.pts, { x: lp.x, y: lp.y, corner: false }], false);
      const sp = geom.subpaths[0];
      const m = worldMatrix(s.doc, curve.nodeId);
      const v = multiply(s.viewMatrix(), m);
      g.beginPath();
      const n = segmentCount(sp);
      for (let i = Math.max(0, n - 2); i < n; i++) {
        const c = getSegment(sp, i);
        for (let k = 0; k <= 16; k++) {
          const q = apply(v, cubicPoint(c, k / 16));
          if (k === 0 && i === Math.max(0, n - 2)) g.moveTo(q.x, q.y);
          else g.lineTo(q.x, q.y);
        }
      }
      g.strokeStyle = ACCENT;
      g.setLineDash([3, 3]);
      g.stroke();
      g.setLineDash([]);
    }
  },
};

export { parentWorldMatrix };
export type { Mat };
