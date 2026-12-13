/**
 * Rotate, Reflect, Scale and Shear tools (Illustrator-style). Click sets the
 * origin (default: the centre of the selection); drag transforms about it;
 * Shift constrains (45° steps, uniform scale); Shear follows the main drag
 * direction (horizontal or vertical);
 * holding Alt when releasing transforms a copy; Alt-click sets the origin and
 * opens the numeric dialog. Each drag is one undo step and is remembered for
 * Object ▸ Transform ▸ Transform Again.
 */
import type { Tool, ToolCtx, ToolPointer } from './types';
import type { FormativeDocument, ID } from '../core/document/types';
import { transformWorld } from '../core/document/styleScale';
import type { Vec2 } from '../core/geometry/vec';
import { type Mat, IDENTITY, about, rotation, scaling } from '../core/geometry/matrix';
import { sortByRenderOrder, topLevelOnly, worldMatrix } from '../core/document/tree';
import { selectionBounds } from './common';
import { duplicateInDoc } from '../app/ops/layers';
import { reflectAcross, scaleCornersOn, scaleStylesOn } from '../app/ops/transform';
import { ACCENT } from './draw';

export type TransformToolId = 'rotate' | 'reflect' | 'scale' | 'shear';

const LABEL: Record<TransformToolId, string> = { rotate: 'history.rotate', reflect: 'history.reflect', scale: 'history.scale', shear: 'history.shear' };
const STEP = Math.PI / 4;
const snap45 = (a: number) => Math.round(a / STEP) * STEP;

type Drag = { start: Vec2; origin: Vec2; ids: ID[]; orig: Map<ID, Mat>; base: FormativeDocument; D: Mat; moved: boolean; alt: boolean };

/** The origin the user placed, kept while the selection stays the same. */
let placed: { key: string; at: Vec2 } | null = null;
let drag: Drag | null = null;

const selKey = (ctx: ToolCtx) => (ctx.session ? ctx.session.selection.join(',') : '');
function targets(ctx: ToolCtx): ID[] {
  const s = ctx.session;
  return s ? sortByRenderOrder(s.doc, topLevelOnly(s.doc, ctx.engine.editableSelection())) : [];
}
/** The transform origin: the placed point, or the centre of the selection. */
export function transformOrigin(ctx: ToolCtx): { at: Vec2; placed: boolean } | null {
  const s = ctx.session;
  if (!s) return null;
  if (placed && placed.key === selKey(ctx)) return { at: placed.at, placed: true };
  const b = selectionBounds(s, targets(ctx));
  return b ? { at: { x: b.x + b.width / 2, y: b.y + b.height / 2 }, placed: false } : null;
}

/** The world-space change for a drag from `start` to `p` about `o`. */
export function dragMatrix(kind: TransformToolId, o: Vec2, start: Vec2, p: Vec2, shift: boolean): Mat {
  const a0 = Math.atan2(start.y - o.y, start.x - o.x);
  const a1 = Math.atan2(p.y - o.y, p.x - o.x);
  switch (kind) {
    case 'rotate': {
      const a = shift ? snap45(a1 - a0) : a1 - a0;
      return about(rotation(a), o);
    }
    case 'reflect': {
      // the mirror axis runs through the origin and the pointer
      const axis = shift ? snap45(a1) : a1;
      return about(reflectAcross((axis * 180) / Math.PI), o);
    }
    case 'scale': {
      const dx0 = start.x - o.x, dy0 = start.y - o.y;
      let sx = Math.abs(dx0) > 1e-6 ? (p.x - o.x) / dx0 : 1;
      let sy = Math.abs(dy0) > 1e-6 ? (p.y - o.y) / dy0 : 1;
      if (shift) {
        const k = Math.abs(sx - 1) > Math.abs(sy - 1) ? sx : sy;
        sx = sy = k;
      }
      const clamp = (v: number) => (Math.abs(v) < 1e-3 ? (v < 0 ? -1e-3 : 1e-3) : v);
      return about(scaling(clamp(sx), clamp(sy)), o);
    }
    case 'shear': {
      const dx = p.x - start.x, dy = p.y - start.y;
      const horizontal = Math.abs(dx) >= Math.abs(dy);
      if (horizontal) {
        const h = start.y - o.y;
        if (Math.abs(h) < 1e-6) return IDENTITY;
        return about([1, 0, dx / h, 1, 0, 0], o); // the grabbed point follows the pointer
      }
      const w = start.x - o.x;
      if (Math.abs(w) < 1e-6) return IDENTITY;
      return about([1, dy / w, 0, 1, 0, 0], o);
    }
  }
}

/** objects at D × their original matrices; with "Scale Strokes & Effects" off their appearance keeps the size it has in `base` */
function setTransforms(ctx: ToolCtx, orig: Map<ID, Mat>, D: Mat, base: FormativeDocument): void {
  ctx.session!.update((doc) => transformWorld(doc, base, orig, D, scaleStylesOn(ctx.engine), scaleCornersOn(ctx.engine)));
}

function makeTool(kind: TransformToolId, group: string, shortcut?: string): Tool {
  return {
    meta: { id: kind, icon: `tf${kind[0].toUpperCase()}${kind.slice(1)}`, shortcut, group, workspaces: ['vector', 'hybrid', 'illustration', 'typography'], maturity: 'stable', requires: 'vector' },
    cursor: () => (drag?.moved ? 'grabbing' : 'crosshair'),
    activate(ctx) {
      ctx.engine.ui.requestRender();
    },
    down(ctx, e: ToolPointer) {
      const s = ctx.session;
      if (!s || e.button !== 0) return;
      const ids = targets(ctx);
      if (!ids.length) {
        ctx.engine.toast('info', 'toast.transformNeedsSelection');
        return;
      }
      const o = transformOrigin(ctx)!;
      drag = { start: e.world, origin: o.at, ids, orig: new Map(ids.map((id) => [id, worldMatrix(s.doc, id)])), base: s.doc, D: IDENTITY, moved: false, alt: e.alt };
    },
    move(ctx, e) {
      const s = ctx.session;
      if (!s || !drag || !e.buttons) return;
      if (!drag.moved) {
        if (Math.hypot(e.world.x - drag.start.x, e.world.y - drag.start.y) * s.viewport.zoom < 3) return;
        drag.moved = true;
        s.begin(LABEL[kind]);
      }
      drag.D = dragMatrix(kind, drag.origin, drag.start, e.world, e.shift);
      setTransforms(ctx, drag.orig, drag.D, drag.base);
      ctx.engine.ui.requestRender();
    },
    up(ctx, e) {
      const s = ctx.session;
      const d = drag;
      drag = null;
      if (!s || !d) return;
      if (!d.moved) {
        // a click places the origin; Alt-click also opens the numeric dialog about it
        placed = { key: selKey(ctx), at: e.world };
        if (e.alt || d.alt) ctx.engine.store.set({ dialog: { kind: 'transform', op: kind, origin: e.world } });
        ctx.engine.ui.requestRender();
        return;
      }
      const copy = e.alt;
      ctx.engine.guard(() => {
        if (copy) {
          // Alt on release: the originals stay, transformed copies are added
          setTransforms(ctx, d.orig, IDENTITY, d.base);
          let copies: ID[] = [];
          let withCopies = s.doc;
          s.update((doc) => {
            const r = duplicateInDoc(s, doc, d.ids);
            copies = r.ids;
            withCopies = r.doc;
            return r.doc;
          });
          setTransforms(ctx, new Map(copies.map((id, i) => [id, d.orig.get(d.ids[i])!])), d.D, withCopies);
          s.selection = copies;
        }
        s.commit();
        ctx.engine.lastTransform = { kind: 'world', D: d.D, copy, label: LABEL[kind] };
      });
      // the origin stays where it was for the transformed objects
      if (placed) placed = { key: selKey(ctx), at: placed.at };
      ctx.engine.ui.requestRender();
    },
    cancel(ctx) {
      const s = ctx.session;
      if (drag?.moved && s?.inTransaction) s.cancel();
      drag = null;
      ctx.engine.ui.requestRender();
    },
    overlay(ctx, g) {
      const s = ctx.session;
      const o = transformOrigin(ctx);
      if (!s || !o || !targets(ctx).length) return;
      const c = s.worldToScreen(drag ? drag.origin : o.at);
      g.save();
      g.lineWidth = 1.5;
      g.strokeStyle = 'rgba(255,255,255,0.9)';
      g.beginPath();
      g.arc(c.x, c.y, 6, 0, Math.PI * 2);
      g.stroke();
      g.strokeStyle = ACCENT;
      g.lineWidth = 1;
      g.beginPath();
      g.arc(c.x, c.y, 6, 0, Math.PI * 2);
      g.moveTo(c.x - 10, c.y);
      g.lineTo(c.x + 10, c.y);
      g.moveTo(c.x, c.y - 10);
      g.lineTo(c.x, c.y + 10);
      g.stroke();
      g.restore();
    },
  };
}

export const rotateTool = makeTool('rotate', 'rotate', 'R');
export const reflectTool = makeTool('reflect', 'rotate');
export const scaleTool = makeTool('scale', 'scale');
export const shearTool = makeTool('shear', 'scale');

/** for tests: forget a placed origin */
export function resetTransformOrigin(): void {
  placed = null;
}
