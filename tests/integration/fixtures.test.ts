import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createDocument, createPath, createShape, createText, createRaster, createGroup, createAdjustmentLayer, createImage, createSymbolInstance, makeFill, makeStroke, solid, rgba } from '../../src/core/document/factory';
import { insertNode, updateNode, groupNodes, validateDocument } from '../../src/core/document/tree';
import { parseSvgPathData } from '../../src/core/geometry/svgPath';
import { readPackage, writePackage, PackageError } from '../../src/core/serialization/format';
import { FORMAT_VERSION } from '../../src/core/document/types';
import { Surface } from '../../src/engine/raster/surface';
import { sha256Hex } from '../../src/core/serialization/hash';
import { encodePng } from '../../src/engine/raster/png';
import { booleanOp } from '../../src/core/geometry/boolean';
import { shapeToGeometry } from '../../src/core/geometry/shapes';
import type { FormativeDocument } from '../../src/core/document/types';
import { worldBounds } from '../../src/engine/render/bounds';
import { monoMeasurer } from '../../src/engine/text/layout';
import { displayGeometry } from '../../src/core/document/pathEffects';
import type { AssetMeta, PathEffect, PathNode } from '../../src/core/document/types';
import { buildTestFont, TEST_FAMILY, G } from '../helpers/otTestFont';
import { OTFace } from '../../src/engine/text/opentype';
import { ARROW_SHAPES, hasArrowheads, strokeWithArrowheads, type Arrowhead } from '../../src/core/geometry/arrowheads';
import { corner, geometryBounds, subPathLength, type PathGeometry } from '../../src/core/geometry/path';
import opentype from 'opentype.js';
import { pathGuideWorld } from '../../src/app/ops/guides';
import { hasAppearance } from '../../src/app/ops/graphicStyles';
import type { GraphicStyle, Paint } from '../../src/core/document/types';
import { gradientColorAt, hasMidpoints } from '../../src/core/document/gradients';
import { calligraphicOutline } from '../../src/core/geometry/calligraphic';
import { alignedDashes, hasAlignedDashes } from '../../src/core/geometry/dashAlign';
import { tintedColor } from '../../src/app/ops/swatches';
import { paintStack } from '../../src/core/document/appearance';
import { paintGeometry } from '../../src/core/document/pathEffects';

/**
 * Standard fixtures (§68) and backward compatibility (§82.3). Fixtures are
 * committed .formative files (the first five were written by format v1,
 * `symbols-v2` by v2, `live-v3` by v3, `styles-v4` by v4, `print-v5` by v5, `vfx-v6` by v6, `swatches-v7` by v7, `effects-v8` by v8, `warp-v9` by v9, `opentype-v10` by v10, `arrowheads-v11` by v11, `guides-v12` by v12, `opacity-mask-v13` by v13, `graphic-styles-v14` by v14, `live-corners-v15` by v15, `gradient-midpoints-v16` by v16, `calligraphic-v17` by v17, `dash-align-v18` by v18, `swatch-tint-v19` by v19, `appearance-stack-v20` by v20); every future build must keep
 * reading them.
 * Missing fixtures are generated. UPDATE_FIXTURES=1 regenerates only
 * fixtures already at the current format version: files written by an older
 * version are never overwritten, because they are the backward-compatibility
 * test (never use it to paper over a reading regression).
 */
const DIR = 'tests/fixtures';
const update = !!process.env.UPDATE_FIXTURES;

interface Built {
  doc: FormativeDocument;
  rasters: Map<string, Surface>;
  assets: Map<string, Uint8Array>;
}

async function build(name: string): Promise<Built> {
  const rasters = new Map<string, Surface>();
  const assets = new Map<string, Uint8Array>();
  let doc = createDocument({ width: 400, height: 300, name });
  const addRaster = (id: string, s: Surface) => {
    rasters.set(id, s);
    doc = { ...doc, rasters: { ...doc.rasters, [id]: { id, width: s.width, height: s.height, channels: s.channels } } };
  };
  switch (name) {
    case 'vector-basic':
      doc = insertNode(doc, createShape({ kind: 'rect', x: 20, y: 20, width: 120, height: 80, radius: 12 }));
      doc = insertNode(doc, createShape({ kind: 'ellipse', cx: 260, cy: 150, rx: 80, ry: 60 }, { fills: [makeFill(solid(rgba(47, 140, 255)))] }));
      doc = insertNode(doc, createPath(parseSvgPathData('M40 250C80 180 160 300 200 230'), { fills: [], strokes: [makeStroke(solid(rgba(0, 0, 0)), 4, { cap: 'round', dash: [8, 4] })] }));
      break;
    case 'vector-complex': {
      const star = shapeToGeometry({ kind: 'star', cx: 150, cy: 150, outer: 120, inner: 50, points: 9, rotation: 0 });
      const circle = shapeToGeometry({ kind: 'ellipse', cx: 220, cy: 150, rx: 90, ry: 90 });
      doc = insertNode(doc, createPath(booleanOp('exclude', [{ geometry: star }, { geometry: circle }]), { name: 'Exclusion', fills: [makeFill({ type: 'radial', cx: 180, cy: 150, r: 150, fx: 180, fy: 150, stops: [{ offset: 0, color: rgba(255, 79, 154) }, { offset: 1, color: rgba(58, 12, 163) }] })] }));
      doc = insertNode(doc, createPath({ ...parseSvgPathData('M10 10H390V290H10Z M60 60V240H340V60Z'), fillRule: 'evenodd' }, { name: 'Frame' }));
      break;
    }
    case 'raster-masks': {
      const s = new Surface(400, 300);
      s.writeRect(0, 0, 400, 300, new Uint8ClampedArray(400 * 300 * 4).map((_, i) => (i % 4 === 3 ? 255 : (i * 7) % 256)));
      addRaster('px', s);
      const m = new Surface(400, 300, 1, 255);
      m.writeRect(100, 50, 200, 200, new Uint8ClampedArray(200 * 200));
      addRaster('mk', m);
      const r = createRaster('px', 400, 300, { name: 'Pixels' });
      doc = insertNode(doc, r);
      doc = updateNode(doc, r.id, { mask: { rasterId: 'mk', x: 0, y: 0, width: 400, height: 300, enabled: true, inverted: false, outside: 255 }, blendMode: 'multiply', opacity: 0.8 });
      doc = insertNode(doc, createAdjustmentLayer({ kind: 'curves', points: [[0, 0], [100, 140], [255, 255]] }));
      break;
    }
    case 'typography-cjk':
      doc = insertNode(doc, createText('繁體中文排版：「標點」不在行首。Mixed 中英混排 text.', { mode: 'area', boxWidth: 300, boxHeight: 200, style: { fontSize: 24, tracking: 40 }, paragraph: { align: 'justify', leading: 34 } }));
      doc = insertNode(doc, { ...createText('直排文字'), writingMode: 'vertical' });
      doc = insertNode(doc, { ...createText('沿著路徑排列的文字'), mode: 'path', path: parseSvgPathData('M20 280C120 200 280 200 380 280') });
      break;
    case 'hybrid-document': {
      const png = encodePng(2, 2, new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 128]));
      const sha = await sha256Hex(png);
      assets.set('img', png);
      doc = { ...doc, artboards: [...doc.artboards, { id: 'ab2', name: 'Artboard 2', x: 480, y: 0, width: 300, height: 300, background: null }], assets: { img: { id: 'img', kind: 'image', mime: 'image/png', sha256: sha, byteLength: png.length, name: 'tiny.png', width: 2, height: 2 } } };
      const g = createGroup('Nested');
      doc = insertNode(doc, g);
      const inner = createGroup('Inner');
      doc = insertNode(doc, inner, g.id);
      const im = createImage('img', 2, 2, { transform: [50, 0, 0, 50, 10, 10] });
      doc = insertNode(doc, im, inner.id);
      const clip = createShape({ kind: 'rect', x: 0, y: 0, width: 60, height: 60, radius: 0 }, { fills: [makeFill(solid(rgba(255, 209, 102)))] });
      doc = insertNode(doc, clip, inner.id);
      doc = updateNode(doc, clip.id, { clipped: true, blendMode: 'overlay', effects: [{ id: 'fx1', enabled: true, type: 'dropShadow', dx: 4, dy: 4, blur: 6, color: rgba(0, 0, 0), opacity: 0.5 }] });
      doc = updateNode(doc, inner.id, { vectorMask: { geometry: parseSvgPathData('M0 0H200V200H0Z'), enabled: true, inverted: false } });
      doc = insertNode(doc, createText('Hybrid 混合', { transform: [1, 0, 0, 1, 520, 40] }));
      break;
    }
    case 'styles-v4': {
      // every layer style on vector shapes (format v4)
      const stops = [{ offset: 0, color: rgba(20, 40, 160) }, { offset: 1, color: rgba(120, 220, 255) }];
      const style = (id: string, body: Record<string, unknown>) => ({ id, enabled: true, ...body });
      const a = createShape({ kind: 'rect', x: 30, y: 30, width: 140, height: 100, radius: 16 }, { fills: [makeFill(solid(rgba(200, 120, 60)))], strokes: [] });
      doc = insertNode(doc, a);
      doc = updateNode(doc, a.id, { effects: [
        style('s1', { type: 'bevel', style: 'inner', direction: 'up', depth: 120, size: 8, soften: 1, angle: 120, altitude: 30, highlight: rgba(255, 255, 255), highlightOpacity: 0.8, shadow: rgba(0, 0, 0), shadowOpacity: 0.6 }),
        style('s2', { type: 'layerStroke', size: 4, position: 'outside', color: rgba(30, 30, 30), opacity: 1 }),
        style('s3', { type: 'innerShadow', dx: 3, dy: 3, blur: 5, choke: 0, color: rgba(0, 0, 0), opacity: 0.5 }),
      ] as never });
      const b = createShape({ kind: 'ellipse', cx: 290, cy: 90, rx: 70, ry: 60 }, { fills: [makeFill(solid(rgba(90, 90, 90)))], strokes: [] });
      doc = insertNode(doc, b);
      doc = updateNode(doc, b.id, { effects: [
        style('s4', { type: 'gradientOverlay', stops, angle: 90, style: 'linear', reverse: false, opacity: 1 }),
        style('s5', { type: 'innerGlow', blur: 10, choke: 0, source: 'edge', color: rgba(255, 240, 190), opacity: 0.7 }),
        style('s6', { type: 'satin', dx: 8, dy: 8, blur: 10, invert: true, color: rgba(0, 0, 0), opacity: 0.4 }),
        style('s7', { type: 'colorOverlay', color: rgba(255, 0, 80), opacity: 0.2 }),
        style('s8', { type: 'dropShadow', dx: 6, dy: 8, blur: 8, color: rgba(0, 0, 0), opacity: 0.45 }),
      ] as never });
      break;
    }
    case 'live-v3': {
      // live Repeat (grid and radial) and a live Blend, each holding its editable sources
      const a = createShape({ kind: 'rect', x: 10, y: 10, width: 30, height: 20, radius: 4 }, { fills: [makeFill(solid(rgba(47, 140, 255)))], strokes: [] });
      doc = insertNode(doc, a);
      const g1 = groupNodes(doc, [a.id], 'Repeat');
      doc = updateNode(g1.doc, g1.groupId, { live: { kind: 'repeatGrid', cols: 4, rows: 3, gapX: 8, gapY: 6 } });
      const star = createShape({ kind: 'star', cx: 300, cy: 40, outer: 14, inner: 6, points: 5, rotation: 0 }, { fills: [makeFill(solid(rgba(255, 209, 102)))], strokes: [] });
      doc = insertNode(doc, star);
      const g2 = groupNodes(doc, [star.id], 'Radial Repeat');
      doc = updateNode(g2.doc, g2.groupId, { live: { kind: 'repeatRadial', count: 10, radius: 70, angle: 360 } });
      const p = createShape({ kind: 'rect', x: 20, y: 220, width: 40, height: 40, radius: 0 }, { fills: [makeFill(solid(rgba(255, 79, 154)))], strokes: [] });
      const q = createShape({ kind: 'ellipse', cx: 340, cy: 240, rx: 25, ry: 25 }, { fills: [makeFill(solid(rgba(58, 12, 163)))], strokes: [] });
      doc = insertNode(insertNode(doc, p), q);
      const g3 = groupNodes(doc, [p.id, q.id], 'Blend');
      doc = updateNode(g3.doc, g3.groupId, { live: { kind: 'blend', steps: 6 } });
      break;
    }
    case 'print-v5': {
      // print setup (format v5): a document bleed and a second, landscape artboard; the red background runs into the bleed
      doc = { ...doc, bleed: { top: 9, right: 9, bottom: 9, left: 9 }, artboards: [...doc.artboards, { id: 'abLetter', name: 'Letter 橫向', x: 480, y: 0, width: 792, height: 612, background: null }] };
      doc = insertNode(doc, createShape({ kind: 'rect', x: -9, y: -9, width: 418, height: 318, radius: 0 }, { fills: [makeFill(solid(rgba(230, 57, 70)))], strokes: [] }));
      doc = insertNode(doc, createText('Trim 裁切', { transform: [1, 0, 0, 1, 520, 40] }));
      break;
    }
    case 'vfx-v6': {
      // vector effects (format v6) on four paths, one of them scaled (effect sizes are in the parent's units)
      const add = (n: PathNode, fx: PathEffect[]) => {
        doc = insertNode(doc, n);
        doc = updateNode<PathNode>(doc, n.id, { pathEffects: fx });
      };
      add(createShape({ kind: 'rect', x: 20, y: 20, width: 120, height: 80, radius: 0 }, { fills: [makeFill(solid(rgba(46, 134, 222)))], strokes: [] }), [{ id: 'v1', enabled: true, type: 'roundCorners', radius: 16 }]);
      add(createShape({ kind: 'star', cx: 240, cy: 70, outer: 50, inner: 25, points: 5, rotation: 0 }, { fills: [makeFill(solid(rgba(255, 159, 67)))], strokes: [] }), [{ id: 'v2', enabled: true, type: 'zigZag', size: 4, ridges: 3, smooth: true }]);
      const ell = createShape({ kind: 'ellipse', cx: 0, cy: 0, rx: 30, ry: 20 }, { fills: [], strokes: [makeStroke(solid(rgba(16, 172, 132)), 2)] });
      ell.transform = [2, 0, 0, 2, 100, 200];
      add(ell, [{ id: 'v3', enabled: true, type: 'roughen', size: 3, detail: 15, smooth: false, seed: 20261205 }]);
      add(createShape({ kind: 'rect', x: 260, y: 160, width: 100, height: 100, radius: 0 }, { fills: [makeFill(solid(rgba(238, 82, 83)))], strokes: [] }), [
        { id: 'v4', enabled: true, type: 'puckerBloat', amount: -60 },
        { id: 'v5', enabled: false, type: 'roundCorners', radius: 30 },
      ]);
      break;
    }
    case 'swatches-v7': {
      // global swatches (format v7): two shapes linked to a global swatch, one to a plain swatch's colour, one stroke linked
      const brand = rgba(0, 122, 204), accent = rgba(255, 196, 0);
      doc = {
        ...doc,
        swatches: [
          ...doc.swatches,
          { id: 'swBrand', name: '品牌藍 Brand', color: brand, global: true },
          { id: 'swAccent', name: 'Accent', color: accent },
        ],
      };
      const linked = { type: 'solid' as const, color: brand, swatchId: 'swBrand' };
      doc = insertNode(doc, createShape({ kind: 'rect', x: 20, y: 20, width: 100, height: 80, radius: 8 }, { fills: [makeFill(linked)], strokes: [] }));
      doc = insertNode(doc, createShape({ kind: 'ellipse', cx: 200, cy: 60, rx: 40, ry: 40 }, { fills: [makeFill(linked)], strokes: [] }));
      doc = insertNode(doc, createShape({ kind: 'rect', x: 280, y: 20, width: 100, height: 80, radius: 0 }, { fills: [makeFill(solid(accent))], strokes: [makeStroke(linked, 6)] }));
      break;
    }
    case 'effects-v8': {
      // format v8: the Transform vector effect (copies, rotation, reflection) and the Feather effect
      const add = (n: PathNode, fx: PathEffect[]) => {
        doc = insertNode(doc, n);
        doc = updateNode<PathNode>(doc, n.id, { pathEffects: fx });
      };
      add(createShape({ kind: 'star', cx: 90, cy: 90, outer: 40, inner: 18, points: 5, rotation: 0 }, { fills: [makeFill(solid(rgba(108, 92, 231)))], strokes: [] }), [
        { id: 't1', enabled: true, type: 'transform', scaleX: 80, scaleY: 80, moveX: 30, moveY: 0, angle: 30, reflectX: false, reflectY: false, copies: 3 },
      ]);
      add(createShape({ kind: 'polygon', cx: 300, cy: 80, radius: 40, sides: 3, rotation: 0 }, { fills: [makeFill(solid(rgba(0, 184, 148)))], strokes: [] }), [
        { id: 't2', enabled: true, type: 'transform', scaleX: 100, scaleY: 100, moveX: 0, moveY: 70, angle: 0, reflectX: true, reflectY: false, copies: 1 },
      ]);
      const r = createShape({ kind: 'rect', x: 40, y: 190, width: 160, height: 80, radius: 0 }, { fills: [makeFill(solid(rgba(253, 121, 168)))], strokes: [] });
      doc = insertNode(doc, { ...r, effects: [{ id: 'f1', enabled: true, type: 'feather', radius: 12 }] });
      // text with All Caps, Small Caps, Superscript and Subscript (Character panel options)
      const tx = createText('', { transform: [1, 0, 0, 1, 240, 220], style: { fontSize: 24 } });
      const st = tx.runs[0].style;
      doc = insertNode(doc, {
        ...tx,
        runs: [
          { text: 'H', style: st },
          { text: '2', style: { ...st, position: 'subscript' } },
          { text: 'O e=mc', style: st },
          { text: '2', style: { ...st, position: 'superscript' } },
          { text: ' caps', style: { ...st, caps: 'allCaps' } },
          { text: ' Small', style: { ...st, caps: 'smallCaps' } },
        ],
      });
      break;
    }
    case 'warp-v9': {
      // format v9: Warp styles on rectangles and an ellipse, and a Transform effect scaled about its top-left corner
      const add = (n: PathNode, fx: PathEffect[]) => {
        doc = insertNode(doc, n);
        doc = updateNode<PathNode>(doc, n.id, { pathEffects: fx });
      };
      const box = (x: number, y: number, rgb: [number, number, number]) => createShape({ kind: 'rect', x, y, width: 100, height: 50, radius: 0 }, { fills: [makeFill(solid(rgba(...rgb)))], strokes: [] });
      const w = (id: string, style: string, bend: number, extra: Partial<Record<'vertical' | 'distortH' | 'distortV', unknown>> = {}) => ({ id, enabled: true, type: 'warp', style, vertical: false, bend, distortH: 0, distortV: 0, ...extra }) as PathEffect;
      add(box(20, 40, [225, 112, 85]), [w('w1', 'arc', 50)]);
      add(box(150, 40, [0, 184, 148]), [w('w2', 'flag', 60)]);
      add(box(280, 40, [9, 132, 227]), [w('w3', 'twist', 80)]);
      add(box(20, 160, [108, 92, 231]), [w('w4', 'bulge', 50, { vertical: true })]);
      add(createShape({ kind: 'ellipse', cx: 200, cy: 185, rx: 50, ry: 30 }, { fills: [makeFill(solid(rgba(253, 203, 110)))], strokes: [] }), [w('w5', 'fisheye', 70, { distortH: 30 })]);
      add(box(280, 160, [214, 48, 49]), [{ id: 't1', enabled: true, type: 'transform', scaleX: 60, scaleY: 60, moveX: 0, moveY: 0, angle: 0, reflectX: false, reflectY: false, copies: 2, originX: 0, originY: 0 }]);
      break;
    }
    case 'opentype-v10': {
      // format v10: OpenType features on text runs, set in an embedded font (the rectangle test font) and in the bundled Inter
      const bytes = new Uint8Array(buildTestFont());
      const sha = await sha256Hex(bytes);
      const meta: AssetMeta = { id: 'otfont', kind: 'font', mime: 'font/otf', sha256: sha, byteLength: bytes.length, name: `${TEST_FAMILY}.otf`, fontFamily: TEST_FAMILY, fontWeight: 400, fontStyle: 'normal' };
      assets.set('otfont', bytes);
      doc = { ...doc, assets: { ...doc.assets, otfont: meta } };
      const tx = createText('', { transform: [1, 0, 0, 1, 20, 100], style: { fontFamily: TEST_FAMILY, fontSize: 60 } });
      const st = tx.runs[0].style;
      doc = insertNode(doc, {
        ...tx,
        runs: [
          { text: 'fi', style: { ...st, features: ['liga'] } },
          { text: ' Th', style: { ...st, features: ['dlig'] } },
          { text: ' a', style: { ...st, features: ['ss02'] } },
          { text: 'a', style: { ...st, features: ['salt'] } },
          { text: 'o', style: { ...st, features: ['ordn'] } },
        ],
      });
      doc = insertNode(doc, createText('1/2 10', { transform: [1, 0, 0, 1, 20, 220], style: { fontSize: 48, features: ['frac', 'tnum'] } }));
      break;
    }
    case 'arrowheads-v11': {
      // format v11: stroke arrowheads — every shape at the end of a line, another at its start, both placements; one curve
      ARROW_SHAPES.forEach((shape, k) => {
        const y = 30 + 40 * k;
        const geo: PathGeometry = { fillRule: 'nonzero', subpaths: [{ closed: false, points: [corner(60, y), corner(300, y)] }] };
        const stroke = makeStroke(solid(rgba(40, 40 + 30 * k, 200)), 3, { arrowStart: { shape: ARROW_SHAPES[(k + 1) % ARROW_SHAPES.length], scale: 1.5 }, arrowEnd: { shape, scale: 1 }, arrowPlacement: k % 2 ? 'atEnd' : 'extend' });
        doc = insertNode(doc, createPath(geo, { name: `Arrow ${shape}`, fills: [], strokes: [stroke] }));
      });
      const curve: PathGeometry = { fillRule: 'nonzero', subpaths: [{ closed: false, points: [{ x: 330, y: 40, inX: 330, inY: 40, outX: 390, outY: 60, kind: 'corner' }, { x: 350, y: 260, inX: 400, inY: 200, outX: 350, outY: 260, kind: 'corner' }] }] };
      doc = insertNode(doc, createPath(curve, { name: 'Curve', fills: [], strokes: [makeStroke(solid(rgba(214, 48, 49)), 2, { arrowEnd: { shape: 'triangle', scale: 2 }, arrowPlacement: 'atEnd' })] }));
      break;
    }
    case 'guides-v12': {
      // format v12: path guides (made from a rotated, scaled rectangle with a gradient and a stroke, and from an open curve), with ruler guides
      const box = createPath(
        { fillRule: 'nonzero', subpaths: [{ closed: true, points: [corner(0, 0), corner(80, 0), corner(80, 40), corner(0, 40)] }] },
        { name: 'Panel 面板', fills: [makeFill({ type: 'linear', stops: [{ offset: 0, color: rgba(255, 200, 0) }, { offset: 1, color: rgba(0, 120, 255) }], x1: 0, y1: 0, x2: 80, y2: 0 })], strokes: [makeStroke(solid(rgba(20, 20, 20)), 2)] },
      );
      const curve: PathGeometry = { fillRule: 'nonzero', subpaths: [{ closed: false, points: [{ x: 40, y: 260, inX: 40, inY: 260, outX: 120, outY: 180, kind: 'corner' }, { x: 360, y: 250, inX: 280, inY: 320, outX: 360, outY: 250, kind: 'corner' }] }] };
      doc = insertNode(doc, createShape({ kind: 'rect', x: 20, y: 20, width: 60, height: 60, radius: 0 }, { fills: [makeFill(solid(rgba(230, 230, 230)))], strokes: [] }));
      doc = {
        ...doc,
        guides: [
          { id: 'gx', axis: 'x', position: 200 },
          { id: 'gy', axis: 'y', position: 150 },
          { id: 'gp1', axis: 'path', geometry: box.geometry, transform: [1.5 * Math.cos(0.3), 1.5 * Math.sin(0.3), -1.5 * Math.sin(0.3), 1.5 * Math.cos(0.3), 150, 40], name: box.name, fills: box.fills, strokes: box.strokes },
          { id: 'gp2', axis: 'path', geometry: curve, transform: [1, 0, 0, 1, 0, 0], name: 'Curve', fills: [], strokes: [makeStroke(solid(rgba(0, 0, 0)), 1)] },
        ],
      };
      break;
    }
    case 'opacity-mask-v13': {
      // format v13: opacity masks — a group faded by a radial gradient (Clip), and a rotated object masked by text and a shape (Invert, no Clip, off-centre)
      const a = createShape({ kind: 'rect', x: 20, y: 20, width: 160, height: 120, radius: 0 }, { fills: [makeFill(solid(rgba(220, 40, 60)))], strokes: [] });
      const b = createShape({ kind: 'ellipse', cx: 140, cy: 110, rx: 50, ry: 40 }, { fills: [makeFill(solid(rgba(30, 90, 220)))], strokes: [] });
      doc = insertNode(insertNode(doc, a), b);
      const g = groupNodes(doc, [a.id, b.id], 'Faded 淡出');
      doc = g.doc;
      const fade = createShape({ kind: 'ellipse', cx: 100, cy: 80, rx: 90, ry: 70 }, { fills: [makeFill({ type: 'radial', cx: 100, cy: 80, r: 90, fx: 100, fy: 80, stops: [{ offset: 0, color: rgba(255, 255, 255) }, { offset: 1, color: rgba(0, 0, 0) }] })], strokes: [] });
      const m1 = createGroup('Opacity Mask');
      doc = updateNode(doc, g.groupId, { opacityMask: { rootId: m1.id, nodes: { [m1.id]: { ...m1, children: [fade.id] }, [fade.id]: { ...fade, parent: m1.id } }, enabled: true, clip: true, inverted: false } });
      const c = createShape({ kind: 'rect', x: 0, y: 0, width: 120, height: 80, radius: 10 }, { fills: [makeFill(solid(rgba(20, 160, 90)))], strokes: [], transform: [Math.cos(0.2), Math.sin(0.2), -Math.sin(0.2), Math.cos(0.2), 230, 150] });
      doc = insertNode(doc, c);
      const m2 = createGroup('Opacity Mask');
      const word = { ...createText('MASK 遮色', { transform: [1, 0, 0, 1, 10, 50], style: { fontSize: 36, color: rgba(255, 255, 255) } }), parent: m2.id };
      const bar = { ...createShape({ kind: 'rect', x: 0, y: 60, width: 120, height: 10, radius: 0 }, { fills: [makeFill(solid(rgba(128, 128, 128)))], strokes: [] }), parent: m2.id };
      doc = updateNode(doc, c.id, { opacityMask: { rootId: m2.id, nodes: { [m2.id]: { ...m2, children: [word.id, bar.id] }, [word.id]: word, [bar.id]: bar }, enabled: true, clip: false, inverted: true } });
      break;
    }
    case 'graphic-styles-v14': {
      // format v14: graphic styles — two styles; a rectangle and a star still showing the first, an ellipse given it and then edited, a text object given the second
      const badge: GraphicStyle = {
        id: 'gsBadge', name: 'Badge 徽章',
        fills: [makeFill({ type: 'linear', x1: 0, y1: 0, x2: 100, y2: 0, stops: [{ offset: 0, color: rgba(255, 200, 40) }, { offset: 1, color: rgba(230, 60, 40) }] }), makeFill(solid(rgba(255, 255, 255)), 0.2)],
        strokes: [makeStroke(solid(rgba(40, 30, 90)), 3, { cap: 'round', dash: [6, 3] })],
        pathEffects: [{ id: 'gv1', enabled: true, type: 'roundCorners', radius: 8 }],
        effects: [{ id: 'gfx1', enabled: true, type: 'dropShadow', dx: 3, dy: 4, blur: 5, color: rgba(0, 0, 0), opacity: 0.4 }],
        opacity: 0.9, blendMode: 'multiply', fillOpacity: 0.8,
      };
      const soft: GraphicStyle = { id: 'gsSoft', name: 'Soft', fills: [], strokes: [], pathEffects: [], effects: [{ id: 'gfx2', enabled: true, type: 'outerGlow', blur: 6, color: rgba(80, 160, 255), opacity: 0.7 }], opacity: 0.75, blendMode: 'normal', fillOpacity: 1 };
      doc = { ...doc, graphicStyles: [badge, soft] };
      const as = (n: PathNode, st: GraphicStyle): PathNode => ({ ...n, fills: st.fills, strokes: st.strokes, pathEffects: st.pathEffects, effects: st.effects, opacity: st.opacity, blendMode: st.blendMode, fillOpacity: st.fillOpacity, graphicStyle: st.id });
      doc = insertNode(doc, as(createShape({ kind: 'rect', x: 20, y: 20, width: 140, height: 90, radius: 0 }, { name: 'Card' }), badge));
      doc = insertNode(doc, as(createShape({ kind: 'star', cx: 260, cy: 70, outer: 50, inner: 22, points: 5, rotation: 0 }, { name: 'Star 星' }), badge));
      const edited = as(createShape({ kind: 'ellipse', cx: 90, cy: 190, rx: 60, ry: 35 }, { name: 'Edited' }), badge);
      doc = insertNode(doc, { ...edited, fills: [makeFill(solid(rgba(20, 140, 90)))] });
      const word = createText('Style 樣式', { transform: [1, 0, 0, 1, 200, 200], style: { fontSize: 32, color: rgba(30, 30, 30) } });
      doc = insertNode(doc, { ...word, effects: soft.effects, opacity: soft.opacity, graphicStyle: soft.id });
      break;
    }
    case 'live-corners-v15': {
      // format v15: live rectangle corners — mixed radii, the three corner types, radii too big for the sides, a rotated rectangle of chamfers
      const red = { fills: [makeFill(solid(rgba(214, 48, 49)))], strokes: [makeStroke(solid(rgba(30, 30, 60)), 2)] };
      doc = insertNode(doc, createShape({ kind: 'rect', x: 20, y: 20, width: 160, height: 100, radius: 0, radii: [0, 12, 30, 6] }, { ...red, name: 'Mixed 混合' }));
      doc = insertNode(doc, createShape({ kind: 'rect', x: 220, y: 20, width: 160, height: 100, radius: 24, cornerTypes: ['round', 'inverted', 'chamfer', 'round'] }, { ...red, name: 'Types' }));
      doc = insertNode(doc, createShape({ kind: 'rect', x: 20, y: 160, width: 100, height: 60, radius: 0, radii: [80, 80, 10, 10] }, { ...red, name: 'Clamped' }));
      doc = insertNode(doc, createShape({ kind: 'rect', x: -50, y: -30, width: 100, height: 60, radius: 15, cornerTypes: ['chamfer', 'chamfer', 'chamfer', 'chamfer'] }, { ...red, name: 'Rotated', transform: [Math.cos(0.4), Math.sin(0.4), -Math.sin(0.4), Math.cos(0.4), 290, 200] }));
      break;
    }
    case 'gradient-midpoints-v16': {
      // format v16: gradient midpoints — a linear fill with two off-centre midpoints, a radial one, and a stroke
      const black = rgba(0, 0, 0), white = rgba(255, 255, 255);
      const lin: Paint = { type: 'linear', x1: 20, y1: 0, x2: 380, y2: 0, stops: [{ offset: 0, color: black, midpoint: 0.2 }, { offset: 0.5, color: rgba(230, 40, 40), midpoint: 0.8 }, { offset: 1, color: white }] };
      doc = insertNode(doc, createShape({ kind: 'rect', x: 20, y: 20, width: 360, height: 80, radius: 0 }, { name: 'Linear 線性', fills: [makeFill(lin)], strokes: [] }));
      const rad: Paint = { type: 'radial', cx: 100, cy: 200, r: 70, fx: 100, fy: 200, stops: [{ offset: 0, color: rgba(255, 220, 0), midpoint: 0.13 }, { offset: 1, color: rgba(20, 40, 160) }] };
      doc = insertNode(doc, createShape({ kind: 'ellipse', cx: 100, cy: 200, rx: 70, ry: 70 }, { name: 'Radial', fills: [makeFill(rad)], strokes: [] }));
      const strokePaint: Paint = { type: 'linear', x1: 220, y1: 0, x2: 380, y2: 0, stops: [{ offset: 0, color: rgba(0, 150, 140), midpoint: 0.87 }, { offset: 1, color: rgba(250, 140, 0) }] };
      doc = insertNode(doc, createPath({ fillRule: 'nonzero', subpaths: [{ closed: false, points: [corner(220, 200), corner(380, 200)] }] }, { name: 'Stroke', fills: [], strokes: [makeStroke(strokePaint, 12)] }));
      break;
    }
    case 'calligraphic-v17': {
      // format v17: calligraphic brushes — a flat nib on a wave, a round-ish nib on a closed shape, an upright nib with an arrowhead
      const ink = solid(rgba(20, 30, 90));
      const brushed = (angle: number, roundness: number, width: number) => ({ ...makeStroke(ink, width), brush: { type: 'calligraphic' as const, angle, roundness } });
      doc = insertNode(doc, createPath({ fillRule: 'nonzero', subpaths: [{ closed: false, points: [corner(30, 80), { x: 130, y: 20, inX: 90, inY: 20, outX: 170, outY: 20, kind: 'smooth' }, corner(230, 80)] }] }, { name: 'Wave 波浪', fills: [], strokes: [brushed(45, 0.1, 24)] }));
      doc = insertNode(doc, createShape({ kind: 'ellipse', cx: 320, cy: 70, rx: 50, ry: 40 }, { name: 'Oval', fills: [makeFill(solid(rgba(250, 220, 120)))], strokes: [brushed(-30, 0.5, 16)] }));
      doc = insertNode(doc, createPath({ fillRule: 'nonzero', subpaths: [{ closed: false, points: [corner(40, 200), corner(300, 240)] }] }, { name: 'Arrow', fills: [], strokes: [{ ...brushed(90, 0.25, 14), arrowEnd: { shape: 'triangle', scale: 1 } }] }));
      break;
    }
    case 'dash-align-v18': {
      // format v18: dashes aligned to corners and path ends — a square, an open zigzag, a dotted ellipse, and the same square dashed exactly for comparison
      const ink = solid(rgba(30, 60, 140));
      const dashed = (dash: number[], align: 'exact' | 'corners', width = 4, cap: 'butt' | 'round' = 'butt') => ({ ...makeStroke(ink, width), dash, cap, dashAlign: align });
      doc = insertNode(doc, createShape({ kind: 'rect', x: 20, y: 20, width: 120, height: 100, radius: 0 }, { name: 'Square 方形', fills: [], strokes: [dashed([12, 6], 'corners')] }));
      doc = insertNode(doc, createPath({ fillRule: 'nonzero', subpaths: [{ closed: false, points: [corner(180, 120), corner(230, 30), corner(280, 120), corner(330, 30)] }] }, { name: 'Zigzag', fills: [], strokes: [dashed([10, 8], 'corners', 3)] }));
      doc = insertNode(doc, createShape({ kind: 'ellipse', cx: 90, cy: 220, rx: 70, ry: 40 }, { name: 'Dots', fills: [], strokes: [dashed([0, 9], 'corners', 5, 'round')] }));
      doc = insertNode(doc, createShape({ kind: 'rect', x: 200, y: 170, width: 120, height: 100, radius: 0 }, { name: 'Exact', fills: [], strokes: [dashed([12, 6], 'exact')] }));
      break;
    }
    case 'swatch-tint-v19': {
      // format v19: tints of global swatches — a 100 % fill, a 50 % fill, a 20 % stroke of one swatch, and a 70 % fill of a second one
      const brand = rgba(0, 122, 204), coral = rgba(240, 80, 60);
      doc = { ...doc, swatches: [...doc.swatches, { id: 'swBrand', name: '品牌藍 Brand', color: brand, global: true }, { id: 'swCoral', name: 'Coral', color: coral, global: true }] };
      const at = (sw: string, c: typeof brand, tint?: number) => ({ type: 'solid' as const, color: tintedColor(c, tint), swatchId: sw, ...(tint !== undefined ? { tint } : {}) });
      doc = insertNode(doc, createShape({ kind: 'rect', x: 20, y: 20, width: 100, height: 80, radius: 0 }, { name: 'Full 100%', fills: [makeFill(at('swBrand', brand))], strokes: [] }));
      doc = insertNode(doc, createShape({ kind: 'rect', x: 140, y: 20, width: 100, height: 80, radius: 0 }, { name: 'Half 50%', fills: [makeFill(at('swBrand', brand, 50))], strokes: [makeStroke(at('swBrand', brand, 20), 8)] }));
      doc = insertNode(doc, createShape({ kind: 'ellipse', cx: 320, cy: 60, rx: 50, ry: 40 }, { name: 'Coral 70%', fills: [makeFill(at('swCoral', coral, 70))], strokes: [] }));
      break;
    }
    case 'appearance-stack-v20': {
      // format v20: the Appearance stack — a fill drawn between two strokes, a stroke on top in Multiply, a roughened outer
      // stroke (fixed seed), a fill with its own Round Corners, and an object in the default order for comparison
      const fill = { ...makeFill(solid(rgba(240, 200, 60))), id: 'fA' };
      const outer = { ...makeStroke(solid(rgba(30, 60, 160)), 24), id: 'sOuter', pathEffects: [{ id: 'vR', enabled: true, type: 'roughen' as const, size: 6, detail: 8, smooth: false, seed: 12345 }] };
      const inner = { ...makeStroke(solid(rgba(200, 40, 90)), 8), id: 'sInner', blendMode: 'multiply' as const };
      const stacked = createShape({ kind: 'rect', x: 40, y: 40, width: 140, height: 110, radius: 0 }, { name: 'Stack 外觀堆疊', fills: [fill], strokes: [outer, inner] });
      doc = insertNode(doc, { ...stacked, appearance: [{ kind: 'stroke', id: 'sOuter' }, { kind: 'fill', id: 'fA' }, { kind: 'stroke', id: 'sInner' }] });
      const rounded = { ...makeFill(solid(rgba(60, 170, 120))), id: 'fR', pathEffects: [{ id: 'vC', enabled: true, type: 'roundCorners' as const, radius: 18 }] };
      doc = insertNode(doc, createShape({ kind: 'rect', x: 230, y: 40, width: 130, height: 110, radius: 0 }, { name: 'Rounded fill', fills: [rounded], strokes: [{ ...makeStroke(solid(rgba(20, 20, 20)), 3), id: 'sR' }] }));
      doc = insertNode(doc, createShape({ kind: 'ellipse', cx: 200, cy: 230, rx: 80, ry: 45 }, { name: 'Default order', fills: [makeFill(solid(rgba(250, 250, 250)))], strokes: [makeStroke(solid(rgba(0, 0, 0)), 4)] }));
      break;
    }
    case 'symbols-v2': {
      // a definition holding a vector shape and a pixel layer, placed three times
      const s = new Surface(20, 20);
      s.writeRect(0, 0, 20, 20, new Uint8ClampedArray(20 * 20 * 4).map((_, i) => (i % 4 === 3 ? 255 : i % 4 === 0 ? 30 : 160)));
      addRaster('symPx', s);
      const root = createGroup('Symbol Root');
      const badge = { ...createShape({ kind: 'ellipse', cx: 30, cy: 30, rx: 30, ry: 30 }, { fills: [makeFill(solid(rgba(255, 79, 154)))], strokes: [] }), parent: root.id };
      const px = { ...createRaster('symPx', 20, 20, { transform: [1, 0, 0, 1, 20, 20] }), parent: root.id };
      root.children = [badge.id, px.id];
      doc = { ...doc, symbols: { symBadge: { id: 'symBadge', name: 'Badge 徽章', rootId: root.id, nodes: { [root.id]: root, [badge.id]: badge, [px.id]: px } } } };
      doc = insertNode(doc, createSymbolInstance('symBadge', { name: 'Badge 1', transform: [1, 0, 0, 1, 20, 20] }));
      doc = insertNode(doc, createSymbolInstance('symBadge', { name: 'Badge 2', transform: [2, 0, 0, 2, 120, 40] }));
      const third = createSymbolInstance('symBadge', { name: 'Badge 3', transform: [1, 0, 0, 1, 300, 200] });
      doc = insertNode(doc, third);
      doc = updateNode(doc, third.id, { opacity: 0.5, blendMode: 'multiply', effects: [{ id: 'fx1', enabled: true, type: 'dropShadow', dx: 3, dy: 3, blur: 4, color: rgba(0, 0, 0), opacity: 0.6 }] });
      break;
    }
  }
  return { doc, rasters, assets };
}

const NAMES = ['vector-basic', 'vector-complex', 'raster-masks', 'typography-cjk', 'hybrid-document', 'symbols-v2', 'live-v3', 'styles-v4', 'print-v5', 'vfx-v6', 'swatches-v7', 'effects-v8', 'warp-v9', 'opentype-v10', 'arrowheads-v11', 'guides-v12', 'opacity-mask-v13', 'graphic-styles-v14', 'live-corners-v15', 'gradient-midpoints-v16', 'calligraphic-v17', 'dash-align-v18', 'swatch-tint-v19', 'appearance-stack-v20'];

/** Stable semantic summary used as the golden expectation. */
function summary(doc: FormativeDocument) {
  const types: Record<string, number> = {};
  for (const n of Object.values(doc.nodes)) types[n.type] = (types[n.type] ?? 0) + 1;
  return {
    formatVersion: doc.formatVersion,
    artboards: doc.artboards.map((a) => [a.width, a.height]),
    types,
    anchors: Object.values(doc.nodes).reduce((s, n) => s + (n.type === 'path' ? n.geometry.subpaths.reduce((a, sp) => a + sp.points.length, 0) : 0), 0),
    text: Object.values(doc.nodes).filter((n) => n.type === 'text').map((n) => (n.type === 'text' ? n.runs.map((r) => r.text).join('') : '')).sort(),
    ...(Object.values(doc.nodes).some((n) => n.type === 'text' && n.runs.some((r) => r.style.features?.length))
      ? { features: Object.values(doc.nodes).flatMap((n) => (n.type === 'text' ? n.runs.filter((r) => r.style.features?.length).map((r) => `${r.text}:${r.style.features!.join('+')}`) : [])) }
      : {}),
    ...(Object.values(doc.nodes).some((n) => n.type === 'text' && n.runs.some((r) => r.style.caps || r.style.position))
      ? { textOptions: Object.values(doc.nodes).flatMap((n) => (n.type === 'text' ? n.runs.filter((r) => r.style.caps || r.style.position).map((r) => `${r.text}:${r.style.caps ?? ''}${r.style.position ?? ''}`) : [])) }
      : {}),
    masks: Object.values(doc.nodes).filter((n) => n.mask || n.vectorMask).length,
    effects: Object.values(doc.nodes).reduce((s, n) => s + n.effects.length, 0),
    blend: Object.values(doc.nodes).map((n) => n.blendMode).filter((b) => b !== 'normal').sort(),
    // only present when the document has them (keeps older golden files unchanged)
    ...(Object.keys(doc.symbols ?? {}).length ? { symbols: Object.values(doc.symbols).map((d) => [d.name, Object.keys(d.nodes).length]) } : {}),
    ...(doc.bleed && Object.values(doc.bleed).some((v) => v > 0) ? { bleed: doc.bleed } : {}),
    ...(Object.values(doc.nodes).some((n) => n.type === 'group' && n.live) ? { live: Object.values(doc.nodes).flatMap((n) => (n.type === 'group' && n.live ? [n.live] : [])) } : {}),
    // global swatches and how many paints are linked to each
    ...(doc.swatches.some((w) => w.global)
      ? {
          globalSwatches: doc.swatches.filter((w) => w.global).map((w) => [w.name, Object.values(doc.nodes).reduce((k, n) => k + (n.type === 'path' ? [...n.fills, ...n.strokes].filter((f) => f.paint.type === 'solid' && f.paint.swatchId === w.id).length : 0), 0)]),
        }
      : {}),
    // the Appearance stack (format v20): each object with a stored order or per-paint blend / effects — its paints bottom to top,
    // and the bounds of every outline a paint's own effects draw
    ...(Object.values(doc.nodes).some((n) => n.type === 'path' && (n.appearance || [...n.fills, ...n.strokes].some((p) => p.blendMode || p.pathEffects)))
      ? {
          appearanceStack: Object.values(doc.nodes).flatMap((n) =>
            n.type === 'path' && (n.appearance || [...n.fills, ...n.strokes].some((p) => p.blendMode || p.pathEffects))
              ? [
                  `${n.name}: ${paintStack(n)
                    .map((l) => {
                      const p = l.paint;
                      const b = p.pathEffects?.length ? geometryBounds(paintGeometry(n, p)) : null;
                      return `${l.kind}${l.kind === 'fill' ? n.fills.indexOf(p as never) : n.strokes.indexOf(p as never)}${p.blendMode ? `(${p.blendMode})` : ''}${p.pathEffects?.length ? `[${p.pathEffects.map((e) => e.type).join('+')} ${[b!.x, b!.y, b!.width, b!.height].map((v) => +v.toFixed(2)).join(' ')}]` : ''}`;
                    })
                    .join(' < ')}`,
                ]
              : [],
          ),
        }
      : {}),
    // swatch tints (format v19): each tinted paint's swatch, tint and the colour it draws
    ...(Object.values(doc.nodes).some((n) => n.type === 'path' && [...n.fills, ...n.strokes].some((f) => f.paint.type === 'solid' && f.paint.tint !== undefined))
      ? {
          tints: Object.values(doc.nodes).flatMap((n) =>
            n.type === 'path'
              ? [...n.fills, ...n.strokes].flatMap((f) => (f.paint.type === 'solid' && f.paint.tint !== undefined ? [`${n.name}: ${f.paint.swatchId} ${f.paint.tint}% → rgb(${f.paint.color.r}, ${f.paint.color.g}, ${f.paint.color.b})`] : []))
              : [],
          ),
        }
      : {}),
    // stroke arrowheads and the bounds of the heads they draw
    ...(Object.values(doc.nodes).some((n) => n.type === 'path' && n.strokes.some(hasArrowheads))
      ? {
          arrows: Object.values(doc.nodes).flatMap((n) =>
            n.type === 'path'
              ? n.strokes.filter(hasArrowheads).map((st) => {
                  const b = geometryBounds(strokeWithArrowheads(displayGeometry(n), st).heads)!;
                  const h = (a: Arrowhead | null | undefined) => (a ? `${a.shape}@${a.scale}` : '-');
                  return `${n.name}: ${h(st.arrowStart)} → ${h(st.arrowEnd)} ${st.arrowPlacement ?? 'extend'} [${[b.x, b.y, b.width, b.height].map((v) => +v.toFixed(3)).join(' ')}]`;
                })
              : [],
          ),
        }
      : {}),
    // aligned dashes (format v18): each stroke set to an alignment, the pieces it draws and their total length
    ...(Object.values(doc.nodes).some((n) => n.type === 'path' && n.strokes.some((st) => st.dashAlign))
      ? {
          dashAlign: Object.values(doc.nodes).flatMap((n) =>
            n.type === 'path'
              ? n.strokes.filter((st) => st.dashAlign).map((st) => {
                  const pieces = hasAlignedDashes(st) ? alignedDashes(displayGeometry(n), st.dash).subpaths : null;
                  return `${n.name}: ${st.dash.join(' ')} ${st.dashAlign}${pieces ? ` → ${pieces.length} dashes, ${+pieces.reduce((l, sp) => l + subPathLength(sp), 0).toFixed(3)} long` : ''}`;
                })
              : [],
          ),
        }
      : {}),
    // calligraphic brushes (format v17): each brushed stroke's nib and the bounds of the outline it paints
    ...(Object.values(doc.nodes).some((n) => n.type === 'path' && n.strokes.some((st) => st.brush))
      ? {
          brushes: Object.values(doc.nodes).flatMap((n) =>
            n.type === 'path'
              ? n.strokes.filter((st) => st.brush).map((st) => {
                  const b = geometryBounds(calligraphicOutline(displayGeometry(n), st.width, st.brush!))!;
                  return `${n.name}: ${st.width}px ${st.brush!.angle}° ${st.brush!.roundness} [${[b.x, b.y, b.width, b.height].map((v) => +v.toFixed(2)).join(' ')}]`;
                })
              : [],
          ),
        }
      : {}),
    // gradient midpoints (format v16): each gradient with a midpoint, its stops, and its colour (red channel) at a quarter, half and three quarters
    ...(Object.values(doc.nodes).some((n) => n.type === 'path' && [...n.fills, ...n.strokes].some((f) => (f.paint.type === 'linear' || f.paint.type === 'radial') && hasMidpoints(f.paint.stops)))
      ? {
          midpoints: Object.values(doc.nodes).flatMap((n) =>
            n.type === 'path'
              ? [...n.fills, ...n.strokes].flatMap((f) =>
                  (f.paint.type === 'linear' || f.paint.type === 'radial') && hasMidpoints(f.paint.stops)
                    ? [`${n.name}: ${f.paint.stops.map((s) => `${s.offset}${s.midpoint !== undefined ? `~${s.midpoint}` : ''}`).join(' ')} → ${[0.25, 0.5, 0.75].map((t) => +gradientColorAt((f.paint as Extract<Paint, { stops: unknown }>).stops, t).r.toFixed(3)).join(' ')}`]
                    : [],
                )
              : [],
          ),
        }
      : {}),
    // live corners (format v15): each rectangle's corners, its anchors and bounds, and whether the saved outline is the one its corners build
    ...(Object.values(doc.nodes).some((n) => n.type === 'path' && n.shape?.kind === 'rect' && (n.shape.radii || n.shape.cornerTypes))
      ? {
          corners: Object.values(doc.nodes).flatMap((n) => {
            if (n.type !== 'path' || n.shape?.kind !== 'rect' || !(n.shape.radii || n.shape.cornerTypes)) return [];
            const b = geometryBounds(n.geometry)!;
            const same = JSON.stringify(shapeToGeometry(n.shape)) === JSON.stringify(n.geometry);
            return [`${n.name}: r ${(n.shape.radii ?? [n.shape.radius]).join('/')} ${(n.shape.cornerTypes ?? ['round']).join('/')}, ${n.geometry.subpaths[0].points.length} anchors [${[b.x, b.y, b.width, b.height].map((v) => +v.toFixed(3)).join(' ')}] ${same ? 'rebuilds' : 'differs'}`];
          }),
        }
      : {}),
    // graphic styles (format v14): each style's parts, and each linked object with whether it still shows its style
    ...(doc.graphicStyles?.length
      ? {
          graphicStyles: [
            ...doc.graphicStyles.map((st) => `${st.name}: ${st.fills.length} fills, ${st.strokes.length} strokes, ${st.pathEffects.length} vfx, ${st.effects.map((e) => e.type).join('+') || 'no effects'}, ${st.opacity} ${st.blendMode} ${st.fillOpacity}`),
            ...Object.values(doc.nodes)
              .filter((n) => n.graphicStyle)
              .map((n) => `${n.name} → ${doc.graphicStyles!.find((st) => st.id === n.graphicStyle)?.name}: ${hasAppearance(n, doc.graphicStyles!.find((st) => st.id === n.graphicStyle)!) ? 'matches' : 'edited'}`)
              .sort(),
          ],
        }
      : {}),
    // opacity masks (format v13): options and the mask artwork's node types
    ...(Object.values(doc.nodes).some((n) => n.opacityMask)
      ? {
          opacityMasks: Object.values(doc.nodes).flatMap((n) =>
            n.opacityMask
              ? [`${n.name}: ${n.opacityMask.enabled ? 'on' : 'off'}${n.opacityMask.clip ? ' clip' : ''}${n.opacityMask.inverted ? ' inverted' : ''} [${Object.values(n.opacityMask.nodes).map((m) => m.type).sort().join(' ')}]`]
              : [],
          ),
        }
      : {}),
    // path guides (format v12): name, anchors and world bounds; ruler guides with them
    ...(doc.guides.some((g) => g.axis === 'path')
      ? {
          guides: doc.guides.map((g) => {
            if (g.axis !== 'path') return `${g.axis} ${g.position}`;
            const b = geometryBounds(pathGuideWorld(g))!;
            return `${g.name}: ${g.geometry.subpaths.reduce((a, sp) => a + sp.points.length, 0)} anchors, ${g.fills?.length ?? 0} fills, ${g.strokes?.length ?? 0} strokes [${[b.x, b.y, b.width, b.height].map((v) => +v.toFixed(3)).join(' ')}]`;
          }),
        }
      : {}),
    // vector effects and the anchors of the outlines they draw (Roughen's seeded randomness must not change)
    ...(Object.values(doc.nodes).some((n) => n.type === 'path' && n.pathEffects?.length)
      ? {
          pathEffects: Object.values(doc.nodes).flatMap((n) => (n.type === 'path' && n.pathEffects ? n.pathEffects.map((e) => `${e.type}${e.enabled ? '' : ' (off)'}`) : [])),
          drawn: Object.values(doc.nodes).flatMap((n) => (n.type === 'path' && n.pathEffects ? [displayGeometry(n).subpaths.map((sp) => [sp.points.length, +sp.points[0].x.toFixed(3), +sp.points[0].y.toFixed(3)])] : [])),
        }
      : {}),
  };
}

describe('fixtures & golden files (§68, §82.3)', () => {
  for (const name of NAMES) {
    it(`${name}: committed fixture still loads and matches its golden summary`, async () => {
      const file = `${DIR}/${name}.formative`;
      const gold = `${DIR}/${name}.golden.json`;
      const writtenBy = existsSync(gold) ? (JSON.parse(readFileSync(gold, 'utf8')).formatVersion as number) : FORMAT_VERSION;
      if (!existsSync(file) || (update && writtenBy === FORMAT_VERSION)) {
        const b = await build(name);
        expect(validateDocument(b.doc)).toEqual([]);
        const bytes = await writePackage({ doc: b.doc, rasters: (id) => b.rasters.get(id), assets: (id) => b.assets.get(id), appVersion: 'fixture', level: 9 });
        writeFileSync(file, bytes);
        writeFileSync(gold, JSON.stringify(summary(b.doc), null, 2) + '\n');
      }
      const pkg = await readPackage(new Uint8Array(readFileSync(file)));
      expect(pkg.warnings).toEqual([]);
      expect(validateDocument(pkg.doc)).toEqual([]);
      // fixtures written by an older format version are migrated on load (§53.2) …
      const golden = JSON.parse(readFileSync(gold, 'utf8'));
      if (golden.formatVersion < FORMAT_VERSION) {
        expect(pkg.migratedFrom).toBe(golden.formatVersion);
        expect(pkg.doc.formatVersion).toBe(FORMAT_VERSION);
        if (golden.formatVersion === 1) expect(pkg.doc.symbols).toEqual({});
        if (golden.formatVersion < 5) expect(pkg.doc.bleed).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
      } else expect(pkg.migratedFrom).toBeNull();
      // … and their content is unchanged
      expect({ ...summary(pkg.doc), formatVersion: golden.formatVersion }).toEqual(golden);
      // save → load → save is stable (§69.3)
      const again = await writePackage({ doc: pkg.doc, rasters: (id) => pkg.rasters.get(id), assets: (id) => pkg.assets.get(id), appVersion: 'test' });
      const re = await readPackage(again);
      expect(re.doc).toEqual(pkg.doc);
      for (const [id, s] of pkg.rasters) expect(re.rasters.get(id)!.toBuffer().data).toEqual(s.toBuffer().data);
    });
  }

  it('symbols-v2: definition pixels and every instance placement survive loading the committed file', async () => {
    const pkg = await readPackage(new Uint8Array(readFileSync(`${DIR}/symbols-v2.formative`)));
    expect(pkg.migratedFrom).toBe(2); // written by format v2, migrated to the current version on load
    expect(pkg.rasters.get('symPx')!.getPixel(5, 5)).toEqual([30, 160, 160, 255]);
    const insts = Object.values(pkg.doc.nodes).filter((n) => n.type === 'symbol');
    const boxes = insts.map((n) => {
      const r = worldBounds(pkg.doc, n.id, monoMeasurer, false)!;
      return [n.name, r.x, r.y, r.width, r.height].map((v) => (typeof v === 'number' ? Math.round(v) : v));
    });
    expect(boxes).toEqual([
      ['Badge 1', 20, 20, 60, 60],
      ['Badge 2', 120, 40, 120, 120],
      ['Badge 3', 300, 200, 60, 60],
    ]);
  });

  it('opentype-v10: the embedded font file is kept, and the saved features choose the same glyphs from it', async () => {
    const pkg = await readPackage(new Uint8Array(readFileSync(`${DIR}/opentype-v10.formative`)));
    const meta = pkg.doc.assets.otfont;
    expect([meta.kind, meta.fontFamily]).toEqual(['font', TEST_FAMILY]);
    const bytes = pkg.assets.get('otfont')!;
    expect(await sha256Hex(bytes)).toBe(meta.sha256);
    const face = new OTFace('otfont', opentype.parse(bytes.slice().buffer as ArrayBuffer));
    const text = Object.values(pkg.doc.nodes).find((n) => n.type === 'text' && n.runs[0].style.fontFamily === TEST_FAMILY)!;
    if (text.type !== 'text') throw new Error('no text');
    const ids = text.runs.map((r) => face.shape(r.text, r.style.features ?? [], false)!.map((g) => g.id));
    expect(ids).toEqual([[G.f_i], [G.space, G.T_h], [G.space, G.a_ss02], [G.a_salt], [G.o_ordn]]);
  });

  it('live-v3: the committed file draws every copy and step (bounds of each live group)', async () => {
    const pkg = await readPackage(new Uint8Array(readFileSync(`${DIR}/live-v3.formative`)));
    const groups = Object.values(pkg.doc.nodes).filter((n) => n.type === 'group' && n.live);
    const boxes = groups.map((n) => {
      const r = worldBounds(pkg.doc, n.id, monoMeasurer, false)!;
      return [n.name, ...[r.x, r.y, r.width, r.height].map((v) => Math.round(v))];
    });
    expect(boxes).toEqual([
      ['Repeat', 10, 10, 4 * 30 + 3 * 8, 3 * 20 + 2 * 6],
      ['Radial Repeat', expect.any(Number), 26, expect.any(Number), expect.any(Number)],
      ['Blend', 20, 215, 345, 50],
    ]);
    // the radial ring is centred 70 px below the star's box centre
    const ring = worldBounds(pkg.doc, groups[1].id, monoMeasurer, false)!;
    expect(ring.x + ring.width / 2).toBeCloseTo(300, 0);
  });

  it('corrupted-file fixture is rejected with a clear error', async () => {
    const file = `${DIR}/corrupted-file.formative`;
    if (update || !existsSync(file)) {
      const good = readFileSync(`${DIR}/vector-basic.formative`);
      const bad = Buffer.from(good);
      // flip bytes in the middle of the archive (inside compressed document data)
      for (let i = Math.floor(bad.length / 2); i < Math.floor(bad.length / 2) + 64; i++) bad[i] ^= 0x5a;
      writeFileSync(file, bad);
    }
    await expect(readPackage(new Uint8Array(readFileSync(file)))).rejects.toBeInstanceOf(PackageError);
  });
});
