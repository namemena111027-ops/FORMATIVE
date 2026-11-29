import { test } from 'vitest';
import { writeFileSync, mkdirSync } from 'node:fs';
import { Surface } from '../../src/engine/raster/surface';
import { StrokeSession, defaultBrush } from '../../src/engine/raster/brush';
import { gaussianBlur } from '../../src/engine/filters/filters';
import { booleanOp } from '../../src/core/geometry/boolean';
import { shapeToGeometry } from '../../src/core/geometry/shapes';
import { writePackage, readPackage } from '../../src/core/serialization/format';
import { createDocument, createRaster } from '../../src/core/document/factory';
import { insertNode } from '../../src/core/document/tree';
import { resample } from '../../src/engine/raster/resample';

const time = async (fn: () => unknown | Promise<unknown>) => {
  const t = performance.now();
  await fn();
  return Math.round((performance.now() - t) * 10) / 10;
};

test('engine benchmarks (Node, single thread)', async () => {
  const r: Record<string, number> = {};
  const s = new Surface(4096, 4096);
  r.brushStroke4096_200dabs_size100 = await time(() => {
    const st = new StrokeSession(s, { ...defaultBrush({ r: 255, g: 0, b: 0, a: 1 }), size: 100, spacing: 0.25, smoothing: 0 }, { mode: 'paint' });
    for (let i = 0; i <= 200; i++) st.addPoint({ x: 100 + i * 19, y: 2048 + Math.sin(i / 10) * 400, pressure: 1 });
    st.end();
  });
  const buf2k = new Surface(2048, 2048);
  buf2k.writeRect(0, 0, 2048, 2048, new Uint8ClampedArray(2048 * 2048 * 4).fill(128));
  const b = buf2k.toBuffer();
  r.gaussianBlur2048_r4 = await time(() => gaussianBlur(b, 4));
  r.gaussianBlur2048_r30_recursive = await time(() => gaussianBlur(b, 30));
  r.bicubicResample2048to3000 = await time(() => resample(b, 3000, 3000, 'bicubic'));
  const star = shapeToGeometry({ kind: 'star', cx: 0, cy: 0, outer: 500, inner: 200, points: 40, rotation: 0 });
  const circle = shapeToGeometry({ kind: 'ellipse', cx: 100, cy: 50, rx: 450, ry: 300 });
  r.booleanUnionStar40Ellipse = await time(() => booleanOp('union', [{ geometry: star }, { geometry: circle }]));
  let doc = createDocument({ width: 4096, height: 4096 });
  doc = { ...doc, rasters: { r: { id: 'r', width: 4096, height: 4096, channels: 4 } } };
  doc = insertNode(doc, createRaster('r', 4096, 4096));
  let bytes: Uint8Array = new Uint8Array();
  r.savePackage4096Painted = await time(async () => {
    bytes = await writePackage({ doc, rasters: () => s, assets: () => undefined, appVersion: 'bench', level: 6 });
  });
  r.packageMB = Math.round((bytes.byteLength / 1048576) * 10) / 10;
  r.loadPackage4096 = await time(() => readPackage(bytes));
  mkdirSync('test-results', { recursive: true });
  writeFileSync('test-results/perf-engine.json', JSON.stringify(r, null, 2));
  console.log(JSON.stringify(r, null, 2));
});
