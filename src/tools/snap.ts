import type { EditorEngine } from '../app/engine';
import { gridStep, pathGuideWorld } from '../app/ops/guides';
import type { DocSession } from '../app/session';
import type { GroupNode, ID } from '../core/document/types';
import type { Rect } from '../core/geometry/rect';
import type { Vec2 } from '../core/geometry/vec';
import { TOL } from '../core/geometry/tolerance';
import { worldBounds } from '../engine/render/bounds';
import { worldMatrix, isEffectivelyLocked } from '../core/document/tree';
import { apply } from '../core/geometry/matrix';

export interface SnapLine {
  axis: 'x' | 'y';
  pos: number;
  from: number;
  to: number;
}

/** Smart guides drawn by the overlay for the current drag. */
export const snapState: { lines: SnapLine[] } = { lines: [] };

interface Cands {
  xs: Array<{ v: number; span: [number, number] }>;
  ys: Array<{ v: number; span: [number, number] }>;
  points: Vec2[];
}

function collect(engine: EditorEngine, s: DocSession, exclude: Set<ID>, near: Rect): Cands {
  const snap = engine.state.view.snap;
  const xs: Cands['xs'] = [];
  const ys: Cands['ys'] = [];
  const points: Vec2[] = [];
  if (snap.artboards)
    for (const ab of s.doc.artboards) {
      for (const x of [ab.x, ab.x + ab.width / 2, ab.x + ab.width]) xs.push({ v: x, span: [ab.y, ab.y + ab.height] });
      for (const y of [ab.y, ab.y + ab.height / 2, ab.y + ab.height]) ys.push({ v: y, span: [ab.x, ab.x + ab.width] });
    }
  if (snap.guides && engine.state.view.guides)
    for (const g of s.doc.guides) {
      if (g.axis === 'path') {
        // a path guide: its anchor points
        for (const sp of pathGuideWorld(g).subpaths) for (const p of sp.points) points.push({ x: p.x, y: p.y });
        continue;
      }
      (g.axis === 'x' ? xs : ys).push({ v: g.position, span: [-1e6, 1e6] });
    }
  if (snap.objects) {
    const root = s.doc.nodes[s.doc.rootId] as GroupNode;
    let count = 0;
    const margin = Math.max(near.width, near.height) * 4 + 2000 / s.viewport.zoom;
    for (const id of root.children) {
      if (exclude.has(id) || count > 400) continue;
      const n = s.doc.nodes[id];
      if (!n || !n.visible || n.type === 'adjustment' || isEffectivelyLocked(s.doc, id)) continue;
      const b = worldBounds(s.doc, id, s.res.measurer, false);
      if (!b) continue;
      if (b.x > near.x + near.width + margin || b.x + b.width < near.x - margin || b.y > near.y + near.height + margin || b.y + b.height < near.y - margin) continue;
      count++;
      for (const x of [b.x, b.x + b.width / 2, b.x + b.width]) xs.push({ v: x, span: [b.y, b.y + b.height] });
      for (const y of [b.y, b.y + b.height / 2, b.y + b.height]) ys.push({ v: y, span: [b.x, b.x + b.width] });
      if (snap.points && n.type === 'path') {
        const m = worldMatrix(s.doc, id);
        for (const sp of n.geometry.subpaths) for (const p of sp.points) points.push(apply(m, p));
      }
    }
  }
  return { xs, ys, points };
}

function best(vals: number[], cands: Array<{ v: number; span: [number, number] }>, tol: number): { d: number; v: number; span: [number, number] } | null {
  let r: { d: number; v: number; span: [number, number] } | null = null;
  for (const v of vals)
    for (const c of cands) {
      const d = c.v - v;
      if (Math.abs(d) <= tol && (!r || Math.abs(d) < Math.abs(r.d))) r = { d, v: c.v, span: c.span };
    }
  return r;
}

function gridSnap(engine: EditorEngine, s: DocSession, v: number, tol: number): number | null {
  if (!engine.state.view.snap.grid) return null;
  const g = gridStep(s.doc.grid);
  const r = Math.round(v / g) * g;
  return Math.abs(r - v) <= tol ? r - v : null;
}

/** Snap a moving rectangle (edges and centre) to candidates. Returns the correction. */
export function snapRect(engine: EditorEngine, s: DocSession, r: Rect, exclude: ID[]): { dx: number; dy: number } {
  snapState.lines = [];
  if (!engine.state.view.snap.enabled) return { dx: 0, dy: 0 };
  const tol = TOL.snapScreenPx / s.viewport.zoom;
  const c = collect(engine, s, new Set(exclude), r);
  const xv = [r.x, r.x + r.width / 2, r.x + r.width];
  const yv = [r.y, r.y + r.height / 2, r.y + r.height];
  const bx = best(xv, c.xs, tol);
  const by = best(yv, c.ys, tol);
  let dx = bx?.d ?? 0;
  let dy = by?.d ?? 0;
  if (!bx) {
    const g = gridSnap(engine, s, r.x, tol);
    if (g !== null) dx = g;
  }
  if (!by) {
    const g = gridSnap(engine, s, r.y, tol);
    if (g !== null) dy = g;
  }
  if (bx) snapState.lines.push({ axis: 'x', pos: bx.v, from: Math.min(bx.span[0], r.y + dy), to: Math.max(bx.span[1], r.y + r.height + dy) });
  if (by) snapState.lines.push({ axis: 'y', pos: by.v, from: Math.min(by.span[0], r.x + dx), to: Math.max(by.span[1], r.x + r.width + dx) });
  return { dx, dy };
}

/** Snap a single point (pen, shape corners, anchors). */
export function snapPoint(engine: EditorEngine, s: DocSession, p: Vec2, exclude: ID[] = []): Vec2 {
  snapState.lines = [];
  if (!engine.state.view.snap.enabled) return p;
  const tol = TOL.snapScreenPx / s.viewport.zoom;
  const c = collect(engine, s, new Set(exclude), { x: p.x, y: p.y, width: 0, height: 0 });
  for (const q of c.points)
    if (Math.hypot(q.x - p.x, q.y - p.y) <= tol) {
      snapState.lines.push({ axis: 'x', pos: q.x, from: q.y - 4 / s.viewport.zoom, to: q.y + 4 / s.viewport.zoom });
      return q;
    }
  const bx = best([p.x], c.xs, tol);
  const by = best([p.y], c.ys, tol);
  const out = { x: p.x + (bx?.d ?? gridSnap(engine, s, p.x, tol) ?? 0), y: p.y + (by?.d ?? gridSnap(engine, s, p.y, tol) ?? 0) };
  if (bx) snapState.lines.push({ axis: 'x', pos: bx.v, from: Math.min(bx.span[0], out.y), to: Math.max(bx.span[1], out.y) });
  if (by) snapState.lines.push({ axis: 'y', pos: by.v, from: Math.min(by.span[0], out.x), to: Math.max(by.span[1], out.x) });
  return out;
}

export function clearSnap(): void {
  snapState.lines = [];
}

/** Constrain a vector to multiples of 45° (Shift). */
export function constrain45(from: Vec2, to: Vec2): Vec2 {
  const dx = to.x - from.x, dy = to.y - from.y;
  const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
  const l = Math.hypot(dx, dy);
  return { x: from.x + Math.cos(a) * l, y: from.y + Math.sin(a) * l };
}
