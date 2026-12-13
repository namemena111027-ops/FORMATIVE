import { annotatorCancel, annotatorDown, annotatorHover, annotatorKey, annotatorMove, annotatorUp, drawAnnotator } from './gradientAnnotator';
import type { Tool, ToolCtx, ToolPointer } from './types';
import type { ToolId } from '../app/types';
import type { Vec2 } from '../core/geometry/vec';
import { apply, meanScale } from '../core/geometry/matrix';
import { StrokeSession, type StrokeMode, gradientFill } from '../engine/raster/brush';
import { paintTarget, reportPaintError, selectionSampler, canvasBounds, layerPixels, maskToWorldSelection, mergedPixels } from '../app/ops/raster';
import { luma } from '../engine/raster/color';
import { SelectionMask, type SelectionOp } from '../core/selections/selectionMask';
import { rectFromPoints } from '../core/geometry/rect';
import { magicWand } from '../engine/raster/select';
import { ACCENT, drawDashedRect, screenPoly } from './draw';
import { DisplacementField } from '../engine/raster/warp';
import { TileRecorder } from '../engine/raster/surface';
import type { BrushSettings } from '../engine/raster/brush';
import { setPixelSelection } from '../app/ops/selection';
import { magicErase, paintBucket } from '../app/ops/bucket';

// ── painting ───────────────────────────────────────────────────────────────

let stroke: { session: StrokeSession; target: ReturnType<typeof paintTarget>; last: ToolPointer } | null = null;
let cursorAt: Vec2 | null = null;

function brushFor(ctx: ToolCtx, mode: StrokeMode): BrushSettings {
  const o = ctx.engine.state.options;
  if (mode === 'erase') return o.eraser;
  if (mode === 'clone' || mode === 'heal') return o.clone;
  if (mode === 'dodge' || mode === 'burn' || mode === 'sponge') return o.tone;
  if (mode === 'smudge') return { ...o.smudge, color: o.brush.color };
  return o.brush;
}

function paintTool(id: ToolId, mode: StrokeMode, shortcut?: string, group?: string): Tool {
  return {
    meta: { id, icon: id, shortcut, group, workspaces: ['raster', 'hybrid', 'essentials', 'photo', 'illustration'], maturity: mode === 'heal' || mode === 'smudge' ? 'beta' : 'stable', requires: 'pixels' },
    cursor: () => 'none',
    down(ctx, e) {
      const s = ctx.session;
      if (!s || e.button !== 0) return;
      if ((mode === 'clone' || mode === 'heal') && e.alt) {
        s.cloneSource = { ...e.world };
        ctx.engine.toast('info', 'toast.cloneSource');
        return;
      }
      let target;
      try {
        target = paintTarget(s);
      } catch (err) {
        reportPaintError(ctx.engine, err);
        return;
      }
      if ((mode === 'clone' || mode === 'heal') && !s.cloneSource) {
        ctx.engine.toast('warning', 'toast.cloneNeedsSource');
        return;
      }
      const b = brushFor(ctx, mode);
      const k = meanScale(target.worldToSurface);
      const o = ctx.engine.state.options;
      let effMode: StrokeMode = mode;
      let maskValue: number | undefined;
      if (target.isMask) {
        effMode = 'mask';
        // black hides, white reveals; the eraser restores (reveals) the mask
        maskValue = mode === 'erase' ? 255 : Math.round(luma(b.color.r, b.color.g, b.color.b));
      }
      const local = apply(target.worldToSurface, e.world);
      let cloneOffset;
      if (s.cloneSource) {
        const src = apply(target.worldToSurface, s.cloneSource);
        cloneOffset = { dx: src.x - local.x, dy: src.y - local.y };
        if (o.clone.aligned) s.cloneSource = { x: s.cloneSource.x, y: s.cloneSource.y };
      }
      try {
        const session = new StrokeSession(target.surface, { ...b, size: b.size * k }, {
          mode: effMode,
          maskValue,
          lockAlpha: target.node.type === 'raster' && target.node.lockAlpha && !target.isMask,
          selection: selectionSampler(s, target.surfaceToWorld),
          cloneOffset,
          toneRange: o.tone.range,
          exposure: o.tone.exposure,
          spongeSaturate: o.tone.saturate,
          smudgeStrength: o.smudge.strength,
          fingerPainting: o.smudge.fingerPainting,
          smudgeSample: mode === 'smudge' && o.smudge.sampleAll && !target.isMask ? compositeSampler(s, target.surfaceToWorld) : undefined,
          cloneSample: (mode === 'clone' || mode === 'heal') && o.clone.sampleAll && !target.isMask ? compositeSampler(s, target.surfaceToWorld) : undefined,
        });
        s.begin(`history.${mode}`);
        session.addPoint({ x: local.x, y: local.y, pressure: e.pointerType === 'pen' ? e.pressure : 1 });
        stroke = { session, target, last: e };
        ctx.engine.ui.requestRender();
      } catch (err) {
        if (s.inTransaction) s.cancel();
        reportPaintError(ctx.engine, err);
      }
    },
    move(ctx, e) {
      cursorAt = e.world;
      if (stroke && e.buttons) {
        const p = apply(stroke.target.worldToSurface, e.world);
        stroke.session.addPoint({ x: p.x, y: p.y, pressure: e.pointerType === 'pen' ? e.pressure : 1 });
        stroke.last = e;
      }
      ctx.engine.ui.requestRender();
    },
    up(ctx, e) {
      const s = ctx.session;
      if (!stroke || !s) return;
      const p = apply(stroke.target.worldToSurface, e.world);
      stroke.session.flush({ x: p.x, y: p.y, pressure: e.pointerType === 'pen' ? e.pressure : 1 });
      const patch = stroke.session.end();
      if (patch) s.addEffect(patch);
      if ((mode === 'clone' || mode === 'heal') && s.cloneSource && ctx.engine.state.options.clone.aligned) {
        // aligned: the source follows the brush for the next stroke
        const st = stroke.target.surfaceToWorld;
        const startLocal = apply(stroke.target.worldToSurface, e.world);
        void st;
        void startLocal;
      }
      ctx.engine.guard(() => s.commit());
      stroke = null;
      ctx.engine.ui.requestRender();
    },
    cancel(ctx) {
      if (stroke) {
        stroke.session.cancel();
        if (ctx.session?.inTransaction) ctx.session.cancel();
        stroke = null;
      }
    },
    deactivate(ctx) {
      this.cancel!(ctx);
      cursorAt = null;
    },
    overlay(ctx, g) {
      const s = ctx.session;
      if (!s || !cursorAt) return;
      const b = brushFor(ctx, mode);
      const c = s.worldToScreen(cursorAt);
      const r = Math.max(1, (b.size / 2) * s.viewport.zoom);
      g.beginPath();
      g.arc(c.x, c.y, r, 0, Math.PI * 2);
      g.strokeStyle = 'rgba(0,0,0,0.7)';
      g.lineWidth = 1.5;
      g.stroke();
      g.beginPath();
      g.arc(c.x, c.y, r, 0, Math.PI * 2);
      g.strokeStyle = 'rgba(255,255,255,0.9)';
      g.lineWidth = 0.75;
      g.stroke();
      if (b.hardness < 0.95) {
        g.beginPath();
        g.arc(c.x, c.y, r * Math.max(0.05, b.hardness), 0, Math.PI * 2);
        g.setLineDash([2, 2]);
        g.stroke();
        g.setLineDash([]);
      }
      if ((mode === 'clone' || mode === 'heal') && s.cloneSource) {
        const sc = s.worldToScreen(s.cloneSource);
        g.beginPath();
        g.moveTo(sc.x - 6, sc.y);
        g.lineTo(sc.x + 6, sc.y);
        g.moveTo(sc.x, sc.y - 6);
        g.lineTo(sc.x, sc.y + 6);
        g.strokeStyle = ACCENT;
        g.stroke();
      }
    },
  };
}

export const brushTool = paintTool('brush', 'paint', 'B');
export const eraserTool = paintTool('eraser', 'erase', 'E');
export const cloneTool = paintTool('clone', 'clone', 'S', 'retouch');
export const healTool = paintTool('heal', 'heal', 'J', 'retouch');
export const dodgeTool = paintTool('dodge', 'dodge', 'O', 'tone');
export const burnTool = paintTool('burn', 'burn', undefined, 'tone');
export const spongeTool = paintTool('sponge', 'sponge', undefined, 'tone');
export const smudgeTool = paintTool('smudge', 'smudge', undefined, 'smudge');

/**
 * Sample All Layers for the Smudge, Clone Stamp and Healing tools: the visible document as it was when
 * the stroke started, read through the layer's surface→world transform
 * (nearest pixel, straight RGBA).
 */
function compositeSampler(s: NonNullable<ToolCtx['session']>, surfaceToWorld: Parameters<typeof apply>[0]) {
  const r = canvasBounds(s.doc);
  const buf = mergedPixels(s, r);
  return (x: number, y: number, out: number[]) => {
    const w = apply(surfaceToWorld, { x: x + 0.5, y: y + 0.5 });
    const bx = Math.floor(w.x - r.x), by = Math.floor(w.y - r.y);
    if (bx < 0 || by < 0 || bx >= buf.width || by >= buf.height) {
      out[0] = out[1] = out[2] = out[3] = 0;
      return;
    }
    const o = (by * buf.width + bx) * 4;
    out[0] = buf.data[o]; out[1] = buf.data[o + 1]; out[2] = buf.data[o + 2]; out[3] = buf.data[o + 3];
  };
}

// ── liquify ────────────────────────────────────────────────────────────────

let liq: { field: DisplacementField; src: ReturnType<ReturnType<typeof paintTarget>['surface']['toBuffer']>; target: ReturnType<typeof paintTarget>; last: Vec2; rec: TileRecorder } | null = null;

export const liquifyTool: Tool = {
  meta: { id: 'liquify', icon: 'liquify', workspaces: ['raster', 'photo', 'hybrid'], maturity: 'beta', requires: 'pixels' },
  cursor: () => 'none',
  down(ctx, e) {
    const s = ctx.session;
    if (!s) return;
    try {
      const target = paintTarget(s);
      if (target.isMask) throw new Error('error.liquifyMask');
      const rec = new TileRecorder();
      target.surface.record(rec);
      s.begin('history.liquify');
      liq = { field: new DisplacementField(target.surface.width, target.surface.height), src: target.surface.toBuffer(), target, last: apply(target.worldToSurface, e.world), rec };
    } catch (err) {
      reportPaintError(ctx.engine, err);
    }
  },
  move(ctx, e) {
    cursorAt = e.world;
    if (liq && e.buttons) {
      const o = ctx.engine.state.options.liquify;
      const p = apply(liq.target.worldToSurface, e.world);
      const r = (o.size / 2) * meanScale(liq.target.worldToSurface);
      const rect = o.mode === 'push' ? liq.field.push(p.x, p.y, r, p.x - liq.last.x, p.y - liq.last.y, o.pressure) : liq.field.restore(p.x, p.y, r, o.pressure);
      liq.last = p;
      // only the brush rectangle changes: resample and write just that region
      if (rect) liq.target.surface.writeRect(rect.x, rect.y, rect.width, rect.height, liq.field.applyRect(liq.src, rect));
    }
    ctx.engine.ui.requestRender();
  },
  up(ctx) {
    const s = ctx.session;
    if (!liq || !s) return;
    liq.target.surface.record(null);
    s.addEffect(liq.rec.finish());
    ctx.engine.guard(() => s.commit());
    liq = null;
  },
  cancel(ctx) {
    if (liq) {
      liq.target.surface.record(null);
      liq.rec.rollback();
      ctx.session?.cancel();
      liq = null;
    }
  },
  overlay(ctx, g) {
    const s = ctx.session;
    if (!s || !cursorAt) return;
    const c = s.worldToScreen(cursorAt);
    g.beginPath();
    g.arc(c.x, c.y, (ctx.engine.state.options.liquify.size / 2) * s.viewport.zoom, 0, Math.PI * 2);
    g.strokeStyle = ACCENT;
    g.stroke();
  },
};

// ── pixel selection tools ──────────────────────────────────────────────────

function opFor(ctx: ToolCtx, e: ToolPointer): SelectionOp {
  if (e.shift && e.alt) return 'intersect';
  if (e.shift) return 'add';
  if (e.alt) return 'subtract';
  return ctx.engine.state.options.selection.mode;
}

let marquee: { a: Vec2; b: Vec2; op: SelectionOp; shift: boolean; alt: boolean } | null = null;
let lasso: { pts: Vec2[]; op: SelectionOp; poly: boolean } | null = null;

function commitShape(ctx: ToolCtx, build: (m: SelectionMask) => SelectionMask, op: SelectionOp) {
  const s = ctx.session!;
  const base = SelectionMask.fromBounds(canvasBounds(s.doc));
  let mask = build(base);
  const f = ctx.engine.state.options.selection.feather;
  if (f > 0) mask = mask.feather(f);
  setPixelSelection(ctx.engine, mask, op);
}

function marqueeTool(id: ToolId, ellipse: boolean): Tool {
  return {
    meta: { id, icon: id, shortcut: ellipse ? undefined : 'M', group: 'marquee', workspaces: ['raster', 'hybrid', 'essentials', 'photo'], maturity: 'stable' },
    cursor: () => 'crosshair',
    down(ctx, e) {
      if (!ctx.session || e.button !== 0) return;
      marquee = { a: e.world, b: e.world, op: opFor(ctx, e), shift: false, alt: false };
    },
    move(ctx, e) {
      if (!marquee || !e.buttons) return;
      marquee.b = e.world;
      marquee.shift = e.shift && marquee.op !== 'add';
      marquee.alt = e.alt && marquee.op !== 'subtract';
      ctx.engine.ui.requestRender();
    },
    up(ctx) {
      const s = ctx.session;
      if (!s || !marquee) return;
      const m = marquee;
      marquee = null;
      let { a, b } = m;
      if (m.shift) {
        const d = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y));
        b = { x: a.x + Math.sign(b.x - a.x || 1) * d, y: a.y + Math.sign(b.y - a.y || 1) * d };
      }
      if (m.alt) a = { x: 2 * a.x - b.x, y: 2 * a.y - b.y };
      const r = rectFromPoints(a, b);
      if (r.width * s.viewport.zoom < 2 && r.height * s.viewport.zoom < 2) {
        if (m.op === 'replace') setPixelSelection(ctx.engine, null, 'replace');
        return;
      }
      const aa = ctx.engine.state.options.selection.antialias;
      commitShape(ctx, (base) => (ellipse ? base.ellipse(r, aa) : base.rect(r, false)), m.op);
    },
    cancel() {
      marquee = null;
    },
    overlay(ctx, g) {
      const s = ctx.session;
      if (!s || !marquee) return;
      const a = s.worldToScreen(marquee.a), b = s.worldToScreen(marquee.b);
      if (!ellipse) drawDashedRect(g, a, b);
      else {
        g.beginPath();
        g.ellipse((a.x + b.x) / 2, (a.y + b.y) / 2, Math.abs(b.x - a.x) / 2, Math.abs(b.y - a.y) / 2, 0, 0, Math.PI * 2);
        g.setLineDash([4, 3]);
        g.strokeStyle = ACCENT;
        g.stroke();
        g.setLineDash([]);
      }
    },
  };
}

export const marqueeRectTool = marqueeTool('marqueeRect', false);
export const marqueeEllipseTool = marqueeTool('marqueeEllipse', true);

function finishLasso(ctx: ToolCtx) {
  const l = lasso;
  lasso = null;
  if (!l || l.pts.length < 3) {
    ctx.engine.ui.requestRender();
    return;
  }
  commitShape(ctx, (base) => base.polygon(l.pts, ctx.engine.state.options.selection.antialias), l.op);
}

export const lassoTool: Tool = {
  meta: { id: 'lasso', icon: 'lasso', shortcut: 'L', group: 'lasso', workspaces: ['raster', 'hybrid', 'essentials', 'photo'], maturity: 'stable' },
  cursor: () => 'crosshair',
  down(ctx, e) {
    if (e.button !== 0) return;
    lasso = { pts: [e.world], op: opFor(ctx, e), poly: false };
  },
  move(ctx, e) {
    if (!lasso || !e.buttons) return;
    const last = lasso.pts[lasso.pts.length - 1];
    if (Math.hypot(e.world.x - last.x, e.world.y - last.y) * (ctx.session?.viewport.zoom ?? 1) > 1.5) lasso.pts.push(e.world);
    ctx.engine.ui.requestRender();
  },
  up: (ctx) => finishLasso(ctx),
  cancel() {
    lasso = null;
  },
  overlay(ctx, g) {
    const s = ctx.session;
    if (!s || !lasso) return;
    screenPoly(g, lasso.pts.map((p) => s.worldToScreen(p)), false);
    g.setLineDash([4, 3]);
    g.strokeStyle = ACCENT;
    g.stroke();
    g.setLineDash([]);
  },
};

let polyHover: Vec2 | null = null;
export const polyLassoTool: Tool = {
  meta: { id: 'polyLasso', icon: 'polyLasso', group: 'lasso', workspaces: ['raster', 'hybrid', 'photo'], maturity: 'stable' },
  cursor: () => 'crosshair',
  down(ctx, e) {
    const s = ctx.session;
    if (!s || e.button !== 0) return;
    if (!lasso) {
      lasso = { pts: [e.world], op: opFor(ctx, e), poly: true };
      return;
    }
    const f = s.worldToScreen(lasso.pts[0]);
    if (lasso.pts.length >= 3 && Math.hypot(f.x - e.screen.x, f.y - e.screen.y) < 8) finishLasso(ctx);
    else lasso.pts.push(e.world);
    ctx.engine.ui.requestRender();
  },
  move(ctx, e) {
    polyHover = e.world;
    ctx.engine.ui.requestRender();
  },
  dblclick: (ctx) => finishLasso(ctx),
  key(ctx, e) {
    if (!lasso) return false;
    if (e.key === 'Enter') finishLasso(ctx);
    else if (e.key === 'Escape') lasso = null;
    else if (e.key === 'Backspace') lasso.pts.pop();
    else return false;
    ctx.engine.ui.requestRender();
    return true;
  },
  cancel() {
    lasso = null;
  },
  overlay(ctx, g) {
    const s = ctx.session;
    if (!s || !lasso) return;
    const pts = lasso.pts.map((p) => s.worldToScreen(p));
    if (polyHover) pts.push(s.worldToScreen(polyHover));
    screenPoly(g, pts, false);
    g.setLineDash([4, 3]);
    g.strokeStyle = ACCENT;
    g.stroke();
    g.setLineDash([]);
  },
};

export const magicWandTool: Tool = {
  meta: { id: 'magicWand', icon: 'magicWand', shortcut: 'W', workspaces: ['raster', 'hybrid', 'essentials', 'photo'], maturity: 'stable' },
  cursor: () => 'crosshair',
  down(ctx, e) {
    const s = ctx.session;
    if (!s || e.button !== 0) return;
    const o = ctx.engine.state.options.wand;
    ctx.engine.guard(() => {
      let buf, toWorld;
      if (o.sampleMerged) {
        const r = canvasBounds(s.doc);
        buf = mergedPixels(s, r);
        toWorld = [1, 0, 0, 1, r.x, r.y] as const;
      } else {
        const id = s.activeLayer ?? s.selection[s.selection.length - 1];
        const n = id ? s.doc.nodes[id] : null;
        const px = n ? layerPixels(s, n) : null;
        if (!px) throw new Error('error.wandNeedsLayer');
        buf = px.buf;
        toWorld = px.toWorld;
      }
      const inv = [toWorld[0], toWorld[1], toWorld[2], toWorld[3], toWorld[4], toWorld[5]] as const;
      const det = inv[0] * inv[3] - inv[1] * inv[2];
      const lx = (inv[3] * (e.world.x - inv[4]) - inv[2] * (e.world.y - inv[5])) / det;
      const ly = (-inv[1] * (e.world.x - inv[4]) + inv[0] * (e.world.y - inv[5])) / det;
      const mask = magicWand(buf, lx, ly, o.tolerance, o.contiguous, ctx.engine.state.options.selection.antialias);
      setPixelSelection(ctx.engine, maskToWorldSelection(s.doc, mask, buf.width, buf.height, toWorld), opFor(ctx, e));
    });
  },
};

// ── paint bucket / magic eraser ────────────────────────────────────────────

/** Paint Bucket: click to fill the area of similar colour with the foreground colour (inside the pixel selection). */
export const paintBucketTool: Tool = {
  meta: { id: 'paintBucket', icon: 'paintBucket', workspaces: ['raster', 'hybrid', 'essentials', 'photo'], maturity: 'beta', requires: 'pixels' },
  cursor: () => 'crosshair',
  down(ctx, e) {
    if (!ctx.session || e.button !== 0) return;
    try {
      paintBucket(ctx.engine, e.world, ctx.engine.state.options.brush.color, ctx.engine.state.options.bucket);
    } catch (err) {
      reportPaintError(ctx.engine, err);
    }
    ctx.engine.ui.requestRender();
  },
};

/** Magic Eraser: click to erase the area of similar colour to transparency. */
export const magicEraserTool: Tool = {
  meta: { id: 'magicEraser', icon: 'magicEraser', workspaces: ['raster', 'hybrid', 'essentials', 'photo'], maturity: 'beta', requires: 'pixels' },
  cursor: () => 'crosshair',
  down(ctx, e) {
    if (!ctx.session || e.button !== 0) return;
    try {
      magicErase(ctx.engine, e.world, ctx.engine.state.options.bucket);
    } catch (err) {
      reportPaintError(ctx.engine, err);
    }
    ctx.engine.ui.requestRender();
  },
};

// ── eyedropper / gradient ──────────────────────────────────────────────────

export const eyedropperTool: Tool = {
  meta: { id: 'eyedropper', icon: 'eyedropper', shortcut: 'I', workspaces: 'all', maturity: 'stable' },
  cursor: () => 'crosshair',
  down(ctx, e) {
    const s = ctx.session;
    if (!s) return;
    ctx.engine.guard(() => {
      const r = { x: Math.floor(e.world.x), y: Math.floor(e.world.y), width: 1, height: 1 };
      const px = mergedPixels(s, r).data;
      const c = { r: px[0], g: px[1], b: px[2], a: px[3] / 255 };
      if (e.alt) ctx.engine.setColors({ stroke: c });
      else ctx.engine.setColors({ fill: c });
    });
  },
};

let grad: { a: Vec2; b: Vec2 } | null = null;
let gradHover = false;
export const gradientTool: Tool = {
  meta: { id: 'gradient', icon: 'gradient', shortcut: 'G', workspaces: 'all', maturity: 'stable' },
  cursor: () => (gradHover ? 'pointer' : 'crosshair'),
  down(ctx, e) {
    // the selected path's gradient: its handles and stops (gradient annotator)
    if (annotatorDown(ctx, e)) return;
    if (e.button === 0) grad = { a: e.world, b: e.world };
  },
  move(ctx, e) {
    if (!e.buttons) {
      const h = annotatorHover(ctx.session, e.screen);
      if (h !== gradHover) {
        gradHover = h;
        ctx.engine.ui.requestRender();
      }
      return;
    }
    if (annotatorMove(ctx, e)) return;
    if (grad && e.buttons) {
      grad.b = e.world;
      ctx.engine.ui.requestRender();
    }
  },
  up(ctx) {
    if (annotatorUp(ctx)) return;
    const s = ctx.session;
    const gr = grad;
    grad = null;
    if (!s || !gr || Math.hypot(gr.b.x - gr.a.x, gr.b.y - gr.a.y) * s.viewport.zoom < 3) return;
    const o = ctx.engine.state.options.gradient;
    const vectorIds = ctx.engine.editableSelection().filter((id) => s.doc.nodes[id]?.type === 'path');
    if (vectorIds.length) {
      import('../app/ops/vector').then((m) => ctx.engine.guard(() => m.applyGradientDrag(ctx.engine, vectorIds, gr.a, gr.b, o.kind, o.stops)));
      return;
    }
    try {
      const t = paintTarget(s);
      const a = apply(t.worldToSurface, gr.a), b = apply(t.worldToSurface, gr.b);
      s.begin('history.gradient');
      const stops = t.isMask ? o.stops.map((st) => ({ ...st, color: { r: luma(st.color.r, st.color.g, st.color.b), g: 0, b: 0, a: 1 } })) : o.stops;
      if (t.isMask) {
        // masks store gray in one channel: render the gray ramp directly
        const surf = t.surface;
        const rec = new TileRecorder();
        surf.record(rec);
        const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy || 1;
        const data = surf.toBuffer();
        const sel = selectionSampler(s, t.surfaceToWorld);
        for (let y = 0; y < surf.height; y++)
          for (let x = 0; x < surf.width; x++) {
            let tt = o.kind === 'linear' ? ((x + 0.5 - a.x) * dx + (y + 0.5 - a.y) * dy) / l2 : Math.hypot(x + 0.5 - a.x, y + 0.5 - a.y) / Math.sqrt(l2);
            tt = Math.max(0, Math.min(1, tt));
            let v = stops[0].color.r;
            for (let i = 0; i < stops.length - 1; i++)
              if (tt >= stops[i].offset && tt <= stops[i + 1].offset) v = stops[i].color.r + (stops[i + 1].color.r - stops[i].color.r) * ((tt - stops[i].offset) / Math.max(1e-9, stops[i + 1].offset - stops[i].offset));
            const k = sel ? sel(x, y) : 1;
            const i0 = y * surf.width + x;
            data.data[i0] = data.data[i0] + (v - data.data[i0]) * k;
          }
        surf.fromBuffer(data);
        surf.record(null);
        s.addEffect(rec.finish());
      } else s.addEffect(gradientFill(t.surface, stops, o.kind, a, b, selectionSampler(s, t.surfaceToWorld)));
      ctx.engine.guard(() => s.commit());
    } catch (err) {
      if (s.inTransaction) s.cancel();
      reportPaintError(ctx.engine, err);
    }
  },
  key: (ctx, e) => annotatorKey(ctx, e),
  cancel(ctx) {
    annotatorCancel(ctx);
    grad = null;
  },
  deactivate(ctx) {
    annotatorCancel(ctx);
    grad = null;
    gradHover = false;
  },
  overlay(ctx, g) {
    const s = ctx.session;
    if (!s) return;
    if (!grad) {
      drawAnnotator(ctx, g);
      return;
    }
    const a = s.worldToScreen(grad.a), b = s.worldToScreen(grad.b);
    g.beginPath();
    g.moveTo(a.x, a.y);
    g.lineTo(b.x, b.y);
    g.strokeStyle = '#fff';
    g.lineWidth = 3;
    g.stroke();
    g.strokeStyle = ACCENT;
    g.lineWidth = 1.5;
    g.stroke();
    for (const p of [a, b]) {
      g.beginPath();
      g.arc(p.x, p.y, 4, 0, Math.PI * 2);
      g.fillStyle = '#fff';
      g.fill();
      g.stroke();
    }
  },
};

// ── navigation ─────────────────────────────────────────────────────────────

let pan: { x: number; y: number; px: number; py: number } | null = null;
export const handTool: Tool = {
  meta: { id: 'hand', icon: 'hand', shortcut: 'H', workspaces: 'all', maturity: 'stable' },
  cursor: () => (pan ? 'grabbing' : 'grab'),
  down(ctx, e) {
    const s = ctx.session;
    if (s) pan = { x: e.screen.x, y: e.screen.y, px: s.viewport.panX, py: s.viewport.panY };
  },
  move(ctx, e) {
    const s = ctx.session;
    if (!s || !pan || !e.buttons) return;
    s.viewport = { ...s.viewport, panX: pan.px + e.screen.x - pan.x, panY: pan.py + e.screen.y - pan.y };
    s.touch();
  },
  up() {
    pan = null;
  },
  cancel() {
    pan = null;
  },
};

let zoomDrag: { a: Vec2; b: Vec2 } | null = null;
export const zoomTool: Tool = {
  meta: { id: 'zoom', icon: 'zoom', shortcut: 'Z', workspaces: 'all', maturity: 'stable' },
  cursor: (_c, e) => (e?.alt ? 'zoom-out' : 'zoom-in'),
  down(_ctx, e) {
    zoomDrag = { a: e.screen, b: e.screen };
  },
  move(ctx, e) {
    if (zoomDrag && e.buttons) {
      zoomDrag.b = e.screen;
      ctx.engine.ui.requestRender();
    }
  },
  up(ctx, e) {
    const s = ctx.session;
    const z = zoomDrag;
    zoomDrag = null;
    if (!s || !z) return;
    const w = Math.abs(z.b.x - z.a.x), h = Math.abs(z.b.y - z.a.y);
    if (w > 8 && h > 8 && !e.alt) {
      const vs = ctx.engine.ui.viewportSize;
      const k = Math.min(vs.width / w, vs.height / h);
      const c = s.screenToWorld({ x: (z.a.x + z.b.x) / 2, y: (z.a.y + z.b.y) / 2 });
      const zoom = Math.min(256, s.viewport.zoom * k);
      s.viewport = { ...s.viewport, zoom };
      const p = s.worldToScreen(c);
      s.viewport = { ...s.viewport, panX: s.viewport.panX + vs.width / 2 - p.x, panY: s.viewport.panY + vs.height / 2 - p.y };
      s.touch();
    } else ctx.engine.setZoom(s.viewport.zoom * (e.alt ? 0.5 : 2), e.screen);
  },
  overlay(_ctx, g) {
    if (zoomDrag) drawDashedRect(g, zoomDrag.a, zoomDrag.b);
  },
};
