import type { EditorEngine } from '../app/engine';
import { createShape, createText, createPath, makeFill, makeStroke, solid, rgba, createRaster, createGroup, createAdjustmentLayer } from '../core/document/factory';
import { insertNode, updateNode } from '../core/document/tree';
import { translate } from '../core/geometry/matrix';
import { parseSvgPathData } from '../core/geometry/svgPath';
import { Surface } from '../engine/raster/surface';
import { registerRaster } from '../app/ops/raster';
import { addNoise } from '../engine/filters/filters';
import type { FormativeDocument, Paint } from '../core/document/types';

/**
 * Built-in editable templates (§72). Everything is generated from native
 * FORMATIVE objects — no stock images or third-party artwork — so every part
 * stays editable and all content is original.
 */
export interface Template {
  id: string;
  icon: string;
  build(engine: EditorEngine): Promise<void>;
}

const lin = (stops: Array<[number, [number, number, number, number?]]>, x1: number, y1: number, x2: number, y2: number): Paint => ({
  type: 'linear', x1, y1, x2, y2, stops: stops.map(([offset, c]) => ({ offset, color: rgba(c[0], c[1], c[2], c[3] ?? 1) })),
});

function finish(engine: EditorEngine, fn: (doc: FormativeDocument) => FormativeDocument) {
  const s = engine.requireActive();
  s.execute('history.template', fn);
  s.markSaved(-1);
  s.saveState = 'unsaved';
  engine.fitToScreen();
}

/** Procedural landscape "photo" (original pixels) for photo templates. */
function landscape(w: number, h: number): Surface {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      const t = y / h;
      const ridge = h * (0.55 + 0.08 * Math.sin(x / 90) + 0.05 * Math.sin(x / 37 + 1.3));
      const ridge2 = h * (0.68 + 0.05 * Math.sin(x / 60 + 2) + 0.03 * Math.sin(x / 23));
      let r, g, b;
      if (y > ridge2) [r, g, b] = [40 + 30 * t, 70 + 40 * t, 60];
      else if (y > ridge) [r, g, b] = [70, 90, 120];
      else [r, g, b] = [250 - 140 * t, 170 - 60 * t, 120 + 100 * t];
      const sun = Math.hypot(x - w * 0.7, y - h * 0.38);
      if (sun < h * 0.09 && y < ridge) [r, g, b] = [255, 230, 170];
      data.set([r, g, b, 255], o);
    }
  const noisy = addNoise({ width: w, height: h, channels: 4, data }, 4, { monochrome: true, seed: 11 });
  const s = new Surface(w, h);
  s.fromBuffer(noisy);
  return s;
}

export const TEMPLATES: Template[] = [
  {
    id: 'poster',
    icon: 'type',
    async build(engine) {
      engine.newDocument({ name: 'Typography Poster', width: 1080, height: 1528, background: rgba(244, 240, 232) });
      finish(engine, (doc) => {
        let d = doc;
        d = insertNode(d, createShape({ kind: 'ellipse', cx: 760, cy: 520, rx: 380, ry: 380 }, { fills: [makeFill(lin([[0, [255, 94, 58]], [1, [255, 179, 71]]], 380, 140, 1140, 900))], strokes: [] }));
        d = insertNode(d, createShape({ kind: 'rect', x: 80, y: 980, width: 920, height: 6, radius: 0 }, { fills: [makeFill(solid(rgba(20, 20, 20)))], strokes: [] }));
        d = insertNode(d, createText('FORM\nFOLLOWS\nFEELING', { style: { fontFamily: 'Inter, sans-serif', fontSize: 150, fontWeight: 700, tracking: -20, color: rgba(20, 20, 20) }, paragraph: { leading: 150 }, transform: translate(80, 300) }));
        d = insertNode(d, createText('形隨感受而生 — 一場關於設計與直覺的展覽', { style: { fontFamily: '"Noto Sans TC", "PingFang TC", "Microsoft JhengHei", sans-serif', fontSize: 38, fontWeight: 500, color: rgba(40, 40, 40) }, mode: 'area', boxWidth: 920, boxHeight: 140, transform: translate(80, 1020) }));
        d = insertNode(d, createText('2026.12.01 — 12.31 · FORMATIVE GALLERY', { style: { fontFamily: 'Inter, sans-serif', fontSize: 26, fontWeight: 400, tracking: 120, color: rgba(90, 90, 90) }, transform: translate(80, 1400) }));
        return d;
      });
    },
  },
  {
    id: 'logo',
    icon: 'pen',
    async build(engine) {
      engine.newDocument({ name: 'Vector Logo', width: 800, height: 800 });
      finish(engine, (doc) => {
        let d = doc;
        const mark = createPath(parseSvgPathData('M400 140 C540 140 640 250 640 380 C640 520 520 640 400 660 C460 560 470 470 400 400 C330 470 340 560 400 660 C280 640 160 520 160 380 C160 250 260 140 400 140 Z'), {
          name: 'Mark', fills: [makeFill(lin([[0, [47, 140, 255]], [1, [114, 9, 183]]], 160, 140, 640, 660))], strokes: [],
        });
        d = insertNode(d, mark);
        d = insertNode(d, createShape({ kind: 'ellipse', cx: 400, cy: 330, rx: 46, ry: 46 }, { name: 'Dot', fills: [makeFill(solid(rgba(255, 255, 255)))], strokes: [] }));
        d = insertNode(d, createText('LUMEN', { style: { fontFamily: 'Inter, sans-serif', fontSize: 72, fontWeight: 700, tracking: 200, color: rgba(24, 24, 32) }, paragraph: { align: 'center' }, transform: translate(400, 690) }));
        return d;
      });
    },
  },
  {
    id: 'photo',
    icon: 'image',
    async build(engine) {
      engine.newDocument({ name: 'Photo Composition', width: 1200, height: 800 });
      const s = engine.requireActive();
      finish(engine, (doc) => {
        const r = registerRaster(s, doc, landscape(1200, 800));
        let d = insertNode(r.doc, createRaster(r.id, 1200, 800, { name: 'Landscape' }));
        const grade = createAdjustmentLayer({ kind: 'hueSaturation', hue: -8, saturation: 15, lightness: 0, colorize: false }, 'Color grade');
        d = insertNode(d, grade);
        const vignette = createShape({ kind: 'rect', x: 0, y: 0, width: 1200, height: 800, radius: 0 }, { name: 'Vignette', fills: [makeFill({ type: 'radial', cx: 600, cy: 400, r: 760, fx: 600, fy: 400, stops: [{ offset: 0.55, color: rgba(0, 0, 0, 0) }, { offset: 1, color: rgba(0, 0, 0, 0.55) }] })], strokes: [] });
        d = insertNode(d, vignette);
        d = updateNode(d, vignette.id, { blendMode: 'multiply' });
        d = insertNode(d, createText('黃昏 · Golden Hour', { style: { fontFamily: '"Noto Serif TC", Georgia, serif', fontSize: 64, fontWeight: 600, color: rgba(255, 246, 230) }, transform: translate(80, 620) }));
        return d;
      });
    },
  },
  {
    id: 'social',
    icon: 'rect',
    async build(engine) {
      engine.newDocument({ name: 'Social Post', width: 1080, height: 1080 });
      finish(engine, (doc) => {
        let d = doc;
        d = insertNode(d, createShape({ kind: 'rect', x: 0, y: 0, width: 1080, height: 1080, radius: 0 }, { name: 'Background', fills: [makeFill(lin([[0, [17, 138, 178]], [1, [6, 214, 160]]], 0, 0, 1080, 1080))], strokes: [] }));
        d = insertNode(d, createShape({ kind: 'rect', x: 90, y: 90, width: 900, height: 900, radius: 48 }, { name: 'Card', fills: [makeFill(solid(rgba(255, 255, 255, 0.92)))], strokes: [] }));
        d = insertNode(d, createShape({ kind: 'star', cx: 540, cy: 380, outer: 140, inner: 62, points: 5, rotation: 0 }, { name: 'Star', fills: [makeFill(solid(rgba(255, 209, 102)))], strokes: [makeStroke(solid(rgba(20, 20, 20)), 6, { join: 'round' })] }));
        d = insertNode(d, createText('新品上市', { style: { fontFamily: '"Noto Sans TC", "PingFang TC", sans-serif', fontSize: 110, fontWeight: 800, color: rgba(20, 20, 20) }, paragraph: { align: 'center' }, transform: translate(540, 600) }));
        d = insertNode(d, createText('NEW ARRIVAL · 限時 7 天', { style: { fontFamily: 'Inter, sans-serif', fontSize: 40, fontWeight: 500, tracking: 60, color: rgba(60, 60, 60) }, paragraph: { align: 'center' }, transform: translate(540, 780) }));
        return d;
      });
    },
  },
  {
    id: 'hybrid',
    icon: 'raster',
    async build(engine) {
      engine.newDocument({ name: 'Hybrid Artwork', width: 1200, height: 900 });
      const s = engine.requireActive();
      finish(engine, (doc) => {
        const r = registerRaster(s, doc, landscape(1200, 900));
        let d = insertNode(r.doc, createRaster(r.id, 1200, 900, { name: 'Painted base' }));
        const g = createGroup('Vector overlay');
        d = insertNode(d, g);
        const hex = createShape({ kind: 'polygon', cx: 600, cy: 450, radius: 300, sides: 6, rotation: 0 }, { name: 'Hexagon', fills: [makeFill(solid(rgba(255, 255, 255, 1)))], strokes: [makeStroke(solid(rgba(255, 255, 255)), 4)] });
        hex.opacity = 0.55;
        d = insertNode(d, hex, g.id);
        const clipped = createShape({ kind: 'rect', x: 300, y: 150, width: 600, height: 300, radius: 0 }, { name: 'Clipped tint', fills: [makeFill(solid(rgba(255, 79, 154)))], strokes: [] });
        d = insertNode(d, clipped, g.id);
        d = updateNode(d, clipped.id, { clipped: true, blendMode: 'multiply' });
        d = insertNode(d, createText('Hybrid · 向量 × 點陣', { style: { fontFamily: 'Inter, "Noto Sans TC", sans-serif', fontSize: 56, fontWeight: 700, color: rgba(255, 255, 255) }, paragraph: { align: 'center' }, transform: translate(600, 760) }));
        return d;
      });
    },
  },
];
