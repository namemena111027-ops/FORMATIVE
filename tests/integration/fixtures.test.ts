import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createDocument, createPath, createShape, createText, createRaster, createGroup, createAdjustmentLayer, createImage, makeFill, makeStroke, solid, rgba } from '../../src/core/document/factory';
import { insertNode, updateNode, validateDocument } from '../../src/core/document/tree';
import { parseSvgPathData } from '../../src/core/geometry/svgPath';
import { readPackage, writePackage, PackageError } from '../../src/core/serialization/format';
import { Surface } from '../../src/engine/raster/surface';
import { sha256Hex } from '../../src/core/serialization/hash';
import { encodePng } from '../../src/engine/raster/png';
import { booleanOp } from '../../src/core/geometry/boolean';
import { shapeToGeometry } from '../../src/core/geometry/shapes';
import type { FormativeDocument } from '../../src/core/document/types';

/**
 * Standard fixtures (§68) and backward compatibility (§82.3). Fixtures are
 * committed .formative files written by format v1; every future build must
 * keep reading them. Regenerate with UPDATE_FIXTURES=1 (only when adding new
 * fixtures — never to paper over a reading regression).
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
  }
  return { doc, rasters, assets };
}

const NAMES = ['vector-basic', 'vector-complex', 'raster-masks', 'typography-cjk', 'hybrid-document'];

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
    masks: Object.values(doc.nodes).filter((n) => n.mask || n.vectorMask).length,
    effects: Object.values(doc.nodes).reduce((s, n) => s + n.effects.length, 0),
    blend: Object.values(doc.nodes).map((n) => n.blendMode).filter((b) => b !== 'normal').sort(),
  };
}

describe('fixtures & golden files (§68, §82.3)', () => {
  for (const name of NAMES) {
    it(`${name}: committed v1 fixture still loads and matches its golden summary`, async () => {
      const file = `${DIR}/${name}.formative`;
      const gold = `${DIR}/${name}.golden.json`;
      if (update || !existsSync(file)) {
        const b = await build(name);
        expect(validateDocument(b.doc)).toEqual([]);
        const bytes = await writePackage({ doc: b.doc, rasters: (id) => b.rasters.get(id), assets: (id) => b.assets.get(id), appVersion: 'fixture', level: 9 });
        writeFileSync(file, bytes);
        writeFileSync(gold, JSON.stringify(summary(b.doc), null, 2) + '\n');
      }
      const pkg = await readPackage(new Uint8Array(readFileSync(file)));
      expect(pkg.warnings).toEqual([]);
      expect(validateDocument(pkg.doc)).toEqual([]);
      expect(summary(pkg.doc)).toEqual(JSON.parse(readFileSync(gold, 'utf8')));
      // save → load → save is stable (§69.3)
      const again = await writePackage({ doc: pkg.doc, rasters: (id) => pkg.rasters.get(id), assets: (id) => pkg.assets.get(id), appVersion: 'test' });
      const re = await readPackage(again);
      expect(re.doc).toEqual(pkg.doc);
      for (const [id, s] of pkg.rasters) expect(re.rasters.get(id)!.toBuffer().data).toEqual(s.toBuffer().data);
    });
  }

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
