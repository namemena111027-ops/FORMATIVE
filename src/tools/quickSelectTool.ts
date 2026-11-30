import type { Tool, ToolCtx, ToolPointer } from './types';
import type { Vec2 } from '../core/geometry/vec';
import { type Mat, apply, invert, multiply } from '../core/geometry/matrix';
import { canvasBounds, layerPixels, maskToWorldSelection, mergedPixels } from '../app/ops/raster';
import { setPixelSelection } from '../app/ops/selection';
import { quickSelectDab } from '../engine/raster/select';
import type { PixelBuffer } from '../engine/raster/surface';
import { createCanvas, ctx2d, type AnyCanvas } from '../engine/render/canvas';
import { ACCENT } from './draw';

/**
 * Quick Selection (RAS-14): paint over an area and the selection grows to
 * neighbouring pixels of similar colour. Colour-based region growing — no
 * machine-learning model is involved (the ML-based Object Selection tool is
 * objectSelectTool). Shift adds, Alt subtracts; a stroke is one undo step.
 */
interface Stroke {
  buf: PixelBuffer;
  toWorld: Mat;
  fromWorld: Mat;
  mask: Uint8Array;
  last: Vec2 | null;
  subtract: boolean;
  add: boolean;
  tint: AnyCanvas;
}
let stroke: Stroke | null = null;
let cursorAt: Vec2 | null = null;

function begin(ctx: ToolCtx, e: ToolPointer): Stroke {
  const s = ctx.session!;
  const o = ctx.engine.state.options.quick;
  let buf: PixelBuffer, toWorld: Mat;
  if (o.sampleMerged) {
    const r = canvasBounds(s.doc);
    buf = mergedPixels(s, r);
    toWorld = [1, 0, 0, 1, r.x, r.y];
  } else {
    const id = s.activeLayer ?? s.selection[s.selection.length - 1];
    const n = id ? s.doc.nodes[id] : null;
    const px = n ? layerPixels(s, n) : null;
    if (!px) throw new Error('error.wandNeedsLayer');
    buf = px.buf;
    toWorld = px.toWorld;
  }
  return {
    buf,
    toWorld,
    fromWorld: invert(toWorld) ?? [1, 0, 0, 1, 0, 0],
    mask: new Uint8Array(buf.width * buf.height),
    last: null,
    subtract: e.alt,
    add: e.shift || (!!s.rasterSelection && !e.alt),
    tint: createCanvas(buf.width, buf.height),
  };
}

function dab(ctx: ToolCtx, world: Vec2): void {
  if (!stroke) return;
  const o = ctx.engine.state.options.quick;
  const p = apply(stroke.fromWorld, world);
  // brush size is in document units; the buffer may be scaled relative to them
  const k = Math.hypot(stroke.fromWorld[0], stroke.fromWorld[1]);
  const radius = Math.max(1, (o.size / 2) * k);
  const spacing = radius / 2;
  const from = stroke.last ?? p;
  const steps = Math.max(1, Math.ceil(Math.hypot(p.x - from.x, p.y - from.y) / spacing));
  let dirty: { x: number; y: number; width: number; height: number } | null = null;
  for (let i = stroke.last ? 1 : 0; i <= steps; i++) {
    const q = { x: from.x + ((p.x - from.x) * i) / steps, y: from.y + ((p.y - from.y) * i) / steps };
    const r = quickSelectDab(stroke.buf, stroke.mask, q.x, q.y, radius, o.tolerance);
    if (r) dirty = dirty ? { x: Math.min(dirty.x, r.x), y: Math.min(dirty.y, r.y), width: Math.max(dirty.x + dirty.width, r.x + r.width) - Math.min(dirty.x, r.x), height: Math.max(dirty.y + dirty.height, r.y + r.height) - Math.min(dirty.y, r.y) } : r;
  }
  stroke.last = p;
  if (dirty) {
    // update the tinted preview only where the mask changed
    const img = new ImageData(dirty.width, dirty.height);
    const col = stroke.subtract ? [255, 80, 80] : [47, 140, 255];
    for (let y = 0; y < dirty.height; y++)
      for (let x = 0; x < dirty.width; x++) {
        if (!stroke.mask[(y + dirty.y) * stroke.buf.width + x + dirty.x]) continue;
        const o2 = (y * dirty.width + x) * 4;
        img.data[o2] = col[0];
        img.data[o2 + 1] = col[1];
        img.data[o2 + 2] = col[2];
        img.data[o2 + 3] = 110;
      }
    ctx2d(stroke.tint).putImageData(img, dirty.x, dirty.y);
  }
  ctx.engine.ui.requestRender();
}

export const quickSelectTool: Tool = {
  meta: { id: 'quickSelect', icon: 'quickSelect', workspaces: ['raster', 'hybrid', 'essentials', 'photo'], maturity: 'beta' },
  cursor: () => 'crosshair',
  down(ctx, e) {
    if (!ctx.session || e.button !== 0) return;
    ctx.engine.guard(() => {
      stroke = begin(ctx, e);
      dab(ctx, e.world);
    });
  },
  move(ctx, e) {
    cursorAt = e.world;
    if (stroke && e.buttons) dab(ctx, e.world);
    else ctx.engine.ui.requestRender();
  },
  up(ctx) {
    const st = stroke;
    stroke = null;
    if (!st || !ctx.session) return;
    const s = ctx.session;
    ctx.engine.guard(() => {
      const sel = maskToWorldSelection(s.doc, st.mask, st.buf.width, st.buf.height, st.toWorld);
      setPixelSelection(ctx.engine, sel, st.subtract ? 'subtract' : st.add ? 'add' : 'replace', 'history.quickSelect');
    });
    ctx.engine.ui.requestRender();
  },
  cancel() {
    stroke = null;
  },
  deactivate() {
    stroke = null;
    cursorAt = null;
  },
  overlay(ctx, g) {
    const s = ctx.session;
    if (!s) return;
    if (stroke) {
      const m = multiply(s.viewMatrix(), stroke.toWorld);
      g.save();
      g.setTransform(g.getTransform().multiply(new DOMMatrix([m[0], m[1], m[2], m[3], m[4], m[5]])));
      g.imageSmoothingEnabled = false;
      g.drawImage(stroke.tint as CanvasImageSource, 0, 0);
      g.restore();
    }
    if (cursorAt) {
      const c = s.worldToScreen(cursorAt);
      const r = Math.max(1, (ctx.engine.state.options.quick.size / 2) * s.viewport.zoom);
      g.beginPath();
      g.arc(c.x, c.y, r, 0, Math.PI * 2);
      g.strokeStyle = 'rgba(0,0,0,0.6)';
      g.lineWidth = 1.5;
      g.stroke();
      g.beginPath();
      g.arc(c.x, c.y, r, 0, Math.PI * 2);
      g.strokeStyle = ACCENT;
      g.lineWidth = 1;
      g.stroke();
      g.beginPath();
      g.moveTo(c.x - 4, c.y);
      g.lineTo(c.x + 4, c.y);
      if (!stroke?.subtract) {
        g.moveTo(c.x, c.y - 4);
        g.lineTo(c.x, c.y + 4);
      }
      g.stroke();
    }
  },
};
