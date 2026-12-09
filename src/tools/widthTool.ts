/**
 * Width tool (Illustrator Shift+W): variable stroke width by hand.
 *
 * - drag away from a stroked path: a new width point there; the stroke there
 *   is as wide as twice the distance to the pointer (both sides alike)
 * - drag a width point's handle (the ends of its cross line): its width
 * - drag the width point itself (on the path): it moves along the path,
 *   between its neighbours; the points at the very ends stay there
 * - click a width point: it is chosen; Delete / Backspace removes it
 *
 * Works on the first visible stroke of the path under the pointer (selected
 * or not; the selection does not change). Each drag is one undo step.
 * Not here (unlike Illustrator): one-sided widths (Alt-drag), moving several
 * points together, and the Width Point Edit dialog.
 */
import type { Tool, ToolCtx, ToolPointer } from './types';
import type { DocSession } from '../app/session';
import type { ID, PathNode, Stroke } from '../core/document/types';
import type { Vec2 } from '../core/geometry/vec';
import { type Mat, apply, invert, meanScale } from '../core/geometry/matrix';
import { updateNode, worldMatrix } from '../core/document/tree';
import { displayGeometry } from '../core/document/pathEffects';
import { hitTest } from './common';
import { ACCENT, drawCircleHandle, drawSquareHandle } from './draw';
import { type WidthPoint, halfWidthTo, insertWidthPoint, locateOnPath, movePoint, pointAtFraction, profileAt, removePoint, setPointWidth, sortedProfile } from '../core/geometry/widthPoints';

const HIT = 6; // screen px
const DRAG_START = 3; // screen px before a press on the path makes a width point

interface Target {
  id: ID;
  node: PathNode;
  si: number;
  stroke: Stroke;
  m: Mat;
  inv: Mat;
}

type Drag =
  | { kind: 'new'; t: Target; sub: number; at: number; start: Vec2; started: boolean }
  | { kind: 'width'; t: Target; index: number; sub: number }
  | { kind: 'move'; t: Target; index: number; sub: number };

let hover: { t: Target; sub: number; at: number } | null = null;
let drag: Drag | null = null;
let chosen: { id: ID; index: number } | null = null;

function targetOf(s: DocSession, id: ID | null): Target | null {
  const node = id ? s.doc.nodes[id] : null;
  if (!node || node.type !== 'path') return null;
  const si = node.strokes.findIndex((x) => x.enabled && x.width > 0);
  if (si < 0) return null;
  const m = worldMatrix(s.doc, node.id);
  const inv = invert(m);
  return inv ? { id: node.id, node, si, stroke: node.strokes[si], m, inv } : null;
}

/** the stroked path under the pointer: a selected one first */
function findTarget(s: DocSession, world: Vec2): Target | null {
  for (const id of s.selection) {
    const t = targetOf(s, id);
    if (!t) continue;
    const loc = locateOnPath(displayGeometry(t.node), apply(t.inv, world));
    if (loc && loc.distance * meanScale(t.m) * s.viewport.zoom <= Math.max(HIT, (t.stroke.width * maxW(t.stroke) * meanScale(t.m) * s.viewport.zoom) / 2 + 2)) return t;
  }
  return targetOf(s, hitTest(s, world, { deep: true, tolScreen: HIT }));
}

const maxW = (st: Stroke) => Math.max(1, ...(st.widthProfile ?? []).map((q) => q.w));

/** a width point's position on the screen: centre and the two handle ends */
function pointGeometry(s: DocSession, t: Target, sub: number, q: WidthPoint) {
  const g = displayGeometry(t.node);
  const at = pointAtFraction(g.subpaths[sub], q.t);
  if (!at) return null;
  const half = (q.w * t.stroke.width) / 2;
  const nrm = { x: -at.tangent.y, y: at.tangent.x };
  const S = (p: Vec2) => s.worldToScreen(apply(t.m, p));
  return { c: S(at.point), a: S({ x: at.point.x + nrm.x * half, y: at.point.y + nrm.y * half }), b: S({ x: at.point.x - nrm.x * half, y: at.point.y - nrm.y * half }) };
}

function setProfile(s: DocSession, t: Target, profile: WidthPoint[] | null): void {
  s.update((doc) => updateNode<PathNode>(doc, t.id, (n) => ({ strokes: n.strokes.map((x, i) => (i === t.si ? { ...x, widthProfile: profile } : x)) })));
}

function down(ctx: ToolCtx, e: ToolPointer): void {
  const s = ctx.session;
  if (!s || e.button !== 0) return;
  const t = findTarget(s, e.world);
  if (!t) {
    chosen = null;
    ctx.engine.ui.requestRender();
    return;
  }
  const g = displayGeometry(t.node);
  const prof = sortedProfile(t.stroke.widthProfile);
  // a width point's handle or centre, on any subpath
  for (let sub = 0; sub < g.subpaths.length; sub++)
    for (let i = 0; i < prof.length; i++) {
      const pg = pointGeometry(s, t, sub, prof[i]);
      if (!pg) continue;
      const dist = (p: Vec2) => Math.hypot(e.screen.x - p.x, e.screen.y - p.y);
      const dh = Math.min(dist(pg.a), dist(pg.b));
      const dc = dist(pg.c);
      if (Math.min(dh, dc) > HIT) continue;
      // the nearer of handle and centre; the points at the very ends cannot move, so there it is the width
      const endPoint = prof[i].t <= 0 || prof[i].t >= 1;
      chosen = { id: t.id, index: i };
      s.begin('history.widthPoint');
      // the stored profile may be unsorted: store it sorted so indices match
      if (t.stroke.widthProfile && prof.some((q, k) => q !== t.stroke.widthProfile![k])) setProfile(s, t, prof);
      drag = { kind: dh < dc || endPoint ? 'width' : 'move', t: { ...t, stroke: { ...t.stroke, widthProfile: prof } }, index: i, sub };
      ctx.engine.ui.requestRender();
      return;
    }
  const loc = locateOnPath(g, apply(t.inv, e.world));
  if (!loc) return;
  chosen = null;
  s.begin('history.widthPoint');
  drag = { kind: 'new', t, sub: loc.sub, at: loc.t, start: e.screen, started: false };
}

function move(ctx: ToolCtx, e: ToolPointer): void {
  const s = ctx.session;
  if (!s) return;
  const d = drag;
  if (!d || !e.buttons) {
    if (d) return;
    // hover: where a new width point would go
    const t = findTarget(s, e.world);
    const loc = t ? locateOnPath(displayGeometry(t.node), apply(t.inv, e.world)) : null;
    hover = t && loc ? { t, sub: loc.sub, at: loc.t } : null;
    ctx.engine.ui.requestRender();
    return;
  }
  const g = displayGeometry(d.t.node);
  const local = apply(d.t.inv, e.world);
  const base = d.t.stroke.widthProfile;
  if (d.kind === 'new') {
    if (!d.started && Math.hypot(e.screen.x - d.start.x, e.screen.y - d.start.y) < DRAG_START) return;
    d.started = true;
    const at = pointAtFraction(g.subpaths[d.sub], d.at);
    if (!at) return;
    const { profile, index } = insertWidthPoint(base, d.at, (2 * halfWidthTo(at.point, at.tangent, local)) / d.t.stroke.width);
    setProfile(s, d.t, profile);
    chosen = { id: d.t.id, index };
  } else if (d.kind === 'width') {
    const q = base![d.index];
    const at = pointAtFraction(g.subpaths[d.sub], q.t);
    if (!at) return;
    setProfile(s, d.t, setPointWidth(base!, d.index, (2 * halfWidthTo(at.point, at.tangent, local)) / d.t.stroke.width));
  } else {
    const loc = locateOnPath(g, local);
    if (loc && loc.sub === d.sub) setProfile(s, d.t, movePoint(base!, d.index, loc.t));
  }
  ctx.engine.ui.requestRender();
}

function up(ctx: ToolCtx): void {
  const s = ctx.session;
  const d = drag;
  drag = null;
  if (!s || !d) return;
  ctx.engine.guard(() => s.commit());
  ctx.engine.ui.requestRender();
}

function cancel(ctx: ToolCtx): void {
  if (drag && ctx.session?.inTransaction) ctx.session.cancel();
  drag = null;
  hover = null;
  ctx.engine.ui.requestRender();
}

function key(ctx: ToolCtx, e: KeyboardEvent): boolean {
  const s = ctx.session;
  if (!s || !chosen || (e.key !== 'Delete' && e.key !== 'Backspace')) return false;
  const t = targetOf(s, chosen.id);
  const prof = t ? sortedProfile(t.stroke.widthProfile) : [];
  if (!t || !prof[chosen.index]) return false;
  const index = chosen.index;
  ctx.engine.guard(() => s.execute('history.widthPoint', (doc) => updateNode<PathNode>(doc, t.id, (n) => ({ strokes: n.strokes.map((x, i) => (i === t.si ? { ...x, widthProfile: removePoint(prof, index) } : x)) }))));
  chosen = null;
  ctx.engine.ui.requestRender();
  return true;
}

function overlay(ctx: ToolCtx, g: CanvasRenderingContext2D): void {
  const s = ctx.session;
  if (!s) return;
  const id = drag?.t.id ?? chosen?.id ?? hover?.t.id;
  const t = id ? targetOf(s, id) : null;
  if (!t) return;
  const geo = displayGeometry(t.node);
  const prof = sortedProfile(t.stroke.widthProfile);
  g.save();
  g.lineWidth = 1;
  g.strokeStyle = ACCENT;
  for (let sub = 0; sub < geo.subpaths.length; sub++)
    prof.forEach((q, i) => {
      const pg = pointGeometry(s, t, sub, q);
      if (!pg) return;
      g.beginPath();
      g.moveTo(pg.a.x, pg.a.y);
      g.lineTo(pg.b.x, pg.b.y);
      g.stroke();
      const on = chosen?.id === t.id && chosen.index === i;
      drawCircleHandle(g, pg.c, 3.5, on ? ACCENT : '#fff');
      drawSquareHandle(g, pg.a, 5, on ? ACCENT : '#fff');
      drawSquareHandle(g, pg.b, 5, on ? ACCENT : '#fff');
    });
  // where a drag would add a width point (and how wide the stroke is there)
  if (!drag && hover && hover.t.id === t.id) {
    const sp = geo.subpaths[hover.sub];
    const at = sp && pointAtFraction(sp, hover.at);
    if (at) {
      const half = (profileAt(prof, hover.at) * t.stroke.width) / 2;
      const nrm = { x: -at.tangent.y, y: at.tangent.x };
      const S = (p: Vec2) => s.worldToScreen(apply(t.m, p));
      const a = S({ x: at.point.x + nrm.x * half, y: at.point.y + nrm.y * half }), b = S({ x: at.point.x - nrm.x * half, y: at.point.y - nrm.y * half });
      g.setLineDash([3, 3]);
      g.beginPath();
      g.moveTo(a.x, a.y);
      g.lineTo(b.x, b.y);
      g.stroke();
      g.setLineDash([]);
      drawCircleHandle(g, S(at.point), 3, 'rgba(255,255,255,0.6)');
    }
  }
  g.restore();
}

export const widthTool: Tool = {
  meta: { id: 'width', icon: 'width', shortcut: 'Shift+W', workspaces: ['vector', 'hybrid', 'illustration'], maturity: 'beta', requires: 'vector' },
  cursor: () => 'crosshair',
  down,
  move,
  up,
  cancel,
  deactivate: (ctx) => {
    cancel(ctx);
    chosen = null;
  },
  key,
  overlay,
};

/** for tests: the chosen width point */
export const widthToolState = () => ({ chosen, dragging: !!drag });
