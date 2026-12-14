import type { Tool, ToolCtx, ToolPointer } from './types';
import type { ID, PathNode, Artboard } from '../core/document/types';
import { type Rect, rectFromPoints, rectContainsPoint } from '../core/geometry/rect';
import type { Vec2 } from '../core/geometry/vec';
import { shapeBuilderRegions, polygonHit, booleanOp } from '../core/geometry/boolean';
import { worldMatrix, parentWorldMatrix, insertNode, removeNodes, nextRev } from '../core/document/tree';
import { invert, IDENTITY } from '../core/geometry/matrix';
import { transformGeometry } from '../core/geometry/path';
import { artboardSizeOk, createPath } from '../core/document/factory';
import { activeArtboard } from '../app/ops/raster';
import { cropToRect } from '../app/ops/document';
import { ACCENT, drawSquareHandle, label, strokeGeometry } from './draw';
import { snapRect, clearSnap } from './snap';

// ── Crop ───────────────────────────────────────────────────────────────────

let crop: { rect: Rect; drag: null | { mode: 'move' | 'nw' | 'ne' | 'sw' | 'se' | 'new'; start: Vec2; orig: Rect } } | null = null;

const RATIOS: Record<string, number | null> = { free: null, '1:1': 1, '4:3': 4 / 3, '3:2': 3 / 2, '16:9': 16 / 9 };

function cropHandle(ctx: ToolCtx, e: ToolPointer): 'nw' | 'ne' | 'sw' | 'se' | 'move' | null {
  const s = ctx.session!;
  if (!crop) return null;
  const r = crop.rect;
  const pts: Array<['nw' | 'ne' | 'sw' | 'se', Vec2]> = [['nw', { x: r.x, y: r.y }], ['ne', { x: r.x + r.width, y: r.y }], ['sw', { x: r.x, y: r.y + r.height }], ['se', { x: r.x + r.width, y: r.y + r.height }]];
  for (const [k, p] of pts) {
    const sp = s.worldToScreen(p);
    if (Math.hypot(sp.x - e.screen.x, sp.y - e.screen.y) < 9) return k;
  }
  return rectContainsPoint(r, e.world) ? 'move' : null;
}

export const cropTool: Tool = {
  meta: { id: 'crop', icon: 'crop', shortcut: 'C', workspaces: ['raster', 'hybrid', 'photo', 'essentials'], maturity: 'stable' },
  cursor: () => 'crosshair',
  activate(ctx) {
    const s = ctx.session;
    const ab = s ? activeArtboard(s) : null;
    crop = ab ? { rect: { x: ab.x, y: ab.y, width: ab.width, height: ab.height }, drag: null } : null;
  },
  down(ctx, e) {
    const s = ctx.session;
    if (!s) return;
    if (!crop) cropTool.activate!(ctx);
    if (!crop) return;
    const h = cropHandle(ctx, e);
    crop.drag = { mode: h ?? 'new', start: e.world, orig: { ...crop.rect } };
  },
  move(ctx, e) {
    if (!crop?.drag || !e.buttons) return;
    const d = crop.drag;
    const o = d.orig;
    const dx = e.world.x - d.start.x, dy = e.world.y - d.start.y;
    const ratioKey = ctx.engine.state.options.crop.ratio;
    const ab = ctx.session ? activeArtboard(ctx.session) : null;
    const ratio = ratioKey === 'original' && ab ? ab.width / ab.height : RATIOS[ratioKey] ?? null;
    let r: Rect;
    if (d.mode === 'move') r = { ...o, x: o.x + dx, y: o.y + dy };
    else if (d.mode === 'new') r = rectFromPoints(d.start, e.world);
    else {
      let x0 = o.x, y0 = o.y, x1 = o.x + o.width, y1 = o.y + o.height;
      if (d.mode.includes('w')) x0 += dx;
      else x1 += dx;
      if (d.mode.includes('n')) y0 += dy;
      else y1 += dy;
      r = rectFromPoints({ x: x0, y: y0 }, { x: x1, y: y1 });
    }
    if (ratio && d.mode !== 'move') r = { ...r, height: r.width / ratio };
    crop.rect = r;
    ctx.engine.ui.requestRender();
  },
  up() {
    if (crop) crop.drag = null;
  },
  key(ctx, e) {
    if (!crop) return false;
    if (e.key === 'Enter') {
      const r = crop.rect;
      ctx.engine.guard(() => cropToRect(ctx.engine, { x: Math.round(r.x), y: Math.round(r.y), width: Math.max(1, Math.round(r.width)), height: Math.max(1, Math.round(r.height)) }, ctx.engine.state.options.crop.deletePixels));
      cropTool.activate!(ctx);
      ctx.engine.ui.requestRender();
      return true;
    }
    if (e.key === 'Escape') {
      cropTool.activate!(ctx);
      ctx.engine.ui.requestRender();
      return true;
    }
    return false;
  },
  deactivate() {
    crop = null;
  },
  overlay(ctx, g) {
    const s = ctx.session;
    if (!s || !crop) return;
    const r = crop.rect;
    const a = s.worldToScreen({ x: r.x, y: r.y });
    const b = s.worldToScreen({ x: r.x + r.width, y: r.y + r.height });
    const W = g.canvas.width, H = g.canvas.height;
    g.save();
    g.fillStyle = 'rgba(0,0,0,0.45)';
    g.beginPath();
    g.rect(-10, -10, W + 20, H + 20);
    g.rect(a.x, a.y, b.x - a.x, b.y - a.y);
    g.fill('evenodd');
    g.strokeStyle = '#fff';
    g.lineWidth = 1;
    g.strokeRect(a.x + 0.5, a.y + 0.5, b.x - a.x, b.y - a.y);
    // rule of thirds
    g.strokeStyle = 'rgba(255,255,255,0.35)';
    for (const k of [1 / 3, 2 / 3]) {
      g.beginPath();
      g.moveTo(a.x + (b.x - a.x) * k, a.y);
      g.lineTo(a.x + (b.x - a.x) * k, b.y);
      g.moveTo(a.x, a.y + (b.y - a.y) * k);
      g.lineTo(b.x, a.y + (b.y - a.y) * k);
      g.stroke();
    }
    g.restore();
    for (const p of [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }]) drawSquareHandle(g, p, 9);
    label(g, `${Math.round(r.width)} × ${Math.round(r.height)}  ⏎`, { x: a.x, y: b.y + 6 });
  },
};

// ── Shape Builder (§6.7) ───────────────────────────────────────────────────

let sb: { key: string; regions: ReturnType<typeof shapeBuilderRegions>; sources: ID[] } | null = null;
let sbHover = -1;
let sbDrag: { picked: Set<number>; alt: boolean } | null = null;

function regionsFor(ctx: ToolCtx) {
  const s = ctx.session!;
  const ids = ctx.engine.editableSelection().filter((id) => s.doc.nodes[id]?.type === 'path');
  const key = `${s.doc.rev}:${ids.join(',')}`;
  if (sb?.key === key) return sb;
  if (ids.length < 1) {
    sb = null;
    return null;
  }
  try {
    sb = { key, regions: shapeBuilderRegions(ids.map((id) => ({ geometry: (s.doc.nodes[id] as PathNode).geometry, matrix: worldMatrix(s.doc, id) }))), sources: ids };
  } catch {
    sb = null;
  }
  return sb;
}

function regionAt(ctx: ToolCtx, p: Vec2): number {
  const r = regionsFor(ctx);
  if (!r) return -1;
  return r.regions.findIndex((x) => polygonHit(x.polygon, p));
}

export const shapeBuilderTool: Tool = {
  meta: { id: 'shapeBuilder', icon: 'shapeBuilder', shortcut: 'Shift+M', workspaces: ['vector', 'hybrid', 'illustration'], maturity: 'beta', requires: 'vector' },
  cursor: (_c, e) => (e?.alt ? 'not-allowed' : 'copy'),
  down(ctx, e) {
    if (!ctx.session) return;
    if (!regionsFor(ctx)) {
      ctx.engine.toast('info', 'toast.shapeBuilderHint');
      return;
    }
    const i = regionAt(ctx, e.world);
    sbDrag = { picked: new Set(i >= 0 ? [i] : []), alt: e.alt };
  },
  move(ctx, e) {
    if (!ctx.session) return;
    sbHover = regionAt(ctx, e.world);
    if (sbDrag && e.buttons && sbHover >= 0) sbDrag.picked.add(sbHover);
    ctx.engine.ui.requestRender();
  },
  up(ctx) {
    const s = ctx.session;
    const r = sb;
    const d = sbDrag;
    sbDrag = null;
    if (!s || !r || !d || !d.picked.size) return;
    ctx.engine.guard(() => {
      const first = s.doc.nodes[r.sources[0]];
      const parent = first.parent ?? s.doc.rootId;
      const pinv = invert(parentWorldMatrix(s.doc, r.sources[0])) ?? IDENTITY;
      const style = (srcIdx: number) => s.doc.nodes[r.sources[srcIdx]] as PathNode;
      const created: ID[] = [];
      s.execute(d.alt ? 'history.shapeBuilderDelete' : 'history.shapeBuilderMerge', (doc) => {
        let dd = doc;
        const pnode = dd.nodes[parent];
        let idx = pnode.type === 'group' ? pnode.children.indexOf(r.sources[r.sources.length - 1]) + 1 : undefined;
        const add = (geom: Parameters<typeof transformGeometry>[0], srcIdx: number) => {
          const st = style(srcIdx);
          const n = createPath(transformGeometry(geom, pinv), { name: st.name, fills: structuredClone(st.fills), strokes: structuredClone(st.strokes) });
          dd = insertNode(dd, n, parent, idx);
          if (idx !== undefined) idx++;
          created.push(n.id);
        };
        // untouched regions stay as separate shapes (the inputs are divided)
        r.regions.forEach((reg, i) => {
          if (!d.picked.has(i)) add(reg.geometry, reg.sources[reg.sources.length - 1]);
        });
        if (!d.alt) {
          const picked = [...d.picked].map((i) => r.regions[i]);
          const merged = picked.length === 1 ? picked[0].geometry : booleanOp('union', picked.map((p) => ({ geometry: p.geometry })));
          add(merged, picked[0].sources[picked[0].sources.length - 1]);
        }
        return removeNodes(dd, r.sources);
      });
      s.setSelection(created);
      sb = null;
    });
  },
  deactivate() {
    sb = null;
    sbDrag = null;
  },
  overlay(ctx, g) {
    const s = ctx.session;
    if (!s) return;
    const r = regionsFor(ctx);
    if (!r) return;
    const show = new Set<number>(sbDrag ? [...sbDrag.picked] : []);
    if (sbHover >= 0) show.add(sbHover);
    for (const i of show) {
      const reg = r.regions[i];
      if (!reg) continue;
      g.save();
      g.beginPath();
      for (const ring of reg.polygon)
        ring.forEach(([x, y], k) => {
          const p = s.worldToScreen({ x, y });
          if (k) g.lineTo(p.x, p.y);
          else g.moveTo(p.x, p.y);
        });
      g.fillStyle = sbDrag?.alt ? 'rgba(229,72,77,0.35)' : 'rgba(47,140,255,0.3)';
      g.fill('evenodd');
      g.restore();
      strokeGeometry(g, s, reg.geometry, IDENTITY, ACCENT, 1.5);
    }
  },
};

// ── Artboard tool (§12.1) ──────────────────────────────────────────────────

let abDrag: { id: string; mode: 'move' | 'resize' | 'new'; start: Vec2; orig: Artboard } | null = null;

function artboardAt(ctx: ToolCtx, p: Vec2): Artboard | undefined {
  return ctx.session?.doc.artboards.slice().reverse().find((a) => rectContainsPoint(a, p));
}

export const artboardTool: Tool = {
  meta: { id: 'artboard', icon: 'artboard', shortcut: 'Shift+O', workspaces: 'all', maturity: 'stable' },
  cursor: () => (abDrag?.mode === 'resize' ? 'nwse-resize' : 'default'),
  down(ctx, e) {
    const s = ctx.session;
    if (!s) return;
    const sel = s.doc.artboards.find((a) => a.id === s.artboardId);
    if (sel) {
      const c = s.worldToScreen({ x: sel.x + sel.width, y: sel.y + sel.height });
      if (Math.hypot(c.x - e.screen.x, c.y - e.screen.y) < 10) {
        s.begin('history.resizeArtboard');
        abDrag = { id: sel.id, mode: 'resize', start: e.world, orig: { ...sel } };
        return;
      }
    }
    const ab = artboardAt(ctx, e.world);
    if (ab) {
      s.artboardId = ab.id;
      s.begin('history.moveArtboard');
      abDrag = { id: ab.id, mode: 'move', start: e.world, orig: { ...ab } };
      s.touch();
      return;
    }
    abDrag = { id: '', mode: 'new', start: e.world, orig: { id: '', name: '', x: e.world.x, y: e.world.y, width: 0, height: 0, background: { r: 255, g: 255, b: 255, a: 1 } } };
  },
  move(ctx, e) {
    const s = ctx.session;
    if (!s || !abDrag || !e.buttons) return;
    const d = abDrag;
    if (d.mode === 'new') {
      d.orig = { ...d.orig, ...rectFromPoints(d.start, e.world) };
      ctx.engine.ui.requestRender();
      return;
    }
    const dx = e.world.x - d.start.x, dy = e.world.y - d.start.y;
    let next: Artboard;
    if (d.mode === 'move') {
      const sn = snapRect(ctx.engine, s, { x: d.orig.x + dx, y: d.orig.y + dy, width: d.orig.width, height: d.orig.height }, []);
      next = { ...d.orig, x: Math.round(d.orig.x + dx + sn.dx), y: Math.round(d.orig.y + dy + sn.dy) };
    } else {
      next = { ...d.orig, width: Math.max(1, Math.round(d.orig.width + dx)), height: Math.max(1, Math.round(d.orig.height + dy)) };
      // stop at the largest artboard a pixel layer can cover (the Properties fields refuse the same)
      if (!artboardSizeOk(next.width, next.height)) return;
    }
    s.update((doc) => ({ ...doc, rev: nextRev(doc.rev), artboards: doc.artboards.map((a) => (a.id === d.id ? next : a)) }));
  },
  up(ctx) {
    const s = ctx.session;
    clearSnap();
    if (!s || !abDrag) return;
    if (abDrag.mode === 'new') {
      const r = abDrag.orig;
      if (r.width * s.viewport.zoom > 10 && r.height * s.viewport.zoom > 10)
        import('../app/ops/document').then((m) => ctx.engine.guard(() => m.addArtboard(ctx.engine, { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) })));
    } else ctx.engine.guard(() => s.commit());
    abDrag = null;
  },
  cancel(ctx) {
    if (abDrag && abDrag.mode !== 'new' && ctx.session?.inTransaction) ctx.session.cancel();
    abDrag = null;
  },
  overlay(ctx, g) {
    const s = ctx.session;
    if (!s) return;
    for (const a of s.doc.artboards) {
      const p = s.worldToScreen({ x: a.x, y: a.y });
      const q = s.worldToScreen({ x: a.x + a.width, y: a.y + a.height });
      const sel = a.id === s.artboardId;
      g.strokeStyle = sel ? ACCENT : 'rgba(47,140,255,0.5)';
      g.lineWidth = sel ? 2 : 1;
      g.strokeRect(p.x, p.y, q.x - p.x, q.y - p.y);
      if (sel) drawSquareHandle(g, q, 9);
    }
    if (abDrag?.mode === 'new') {
      const a = s.worldToScreen(abDrag.orig), b = s.worldToScreen({ x: abDrag.orig.x + abDrag.orig.width, y: abDrag.orig.y + abDrag.orig.height });
      g.setLineDash([4, 3]);
      g.strokeStyle = ACCENT;
      g.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
      g.setLineDash([]);
    }
  },
};
