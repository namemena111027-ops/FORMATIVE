import { describe, expect, it } from 'vitest';
import { strToU8, unzipSync, zipSync, strFromU8 } from 'fflate';
import { createDocument, createImage, createRaster, createShape, createText } from '../../src/core/document/factory';
import { insertNode, updateNode } from '../../src/core/document/tree';
import { readPackage, writePackage, PackageError } from '../../src/core/serialization/format';
import { Surface } from '../../src/engine/raster/surface';
import { sha256Hex } from '../../src/core/serialization/hash';
import { FORMAT_VERSION, type FormativeDocument } from '../../src/core/document/types';
import { parseSvgPathData } from '../../src/core/geometry/svgPath';
import { createPath } from '../../src/core/document/factory';

async function hybridDoc() {
  let doc = createDocument({ width: 400, height: 300, name: '混合文件' });
  const rasters = new Map<string, Surface>();
  const assets = new Map<string, Uint8Array>();
  const path = createPath(parseSvgPathData('M10 10C40 0 80 40 100 100L10 100Z'));
  doc = insertNode(doc, path);
  doc = insertNode(doc, createText('繁體中文 Typography', { style: { fontWeight: 700 } }));
  const s = new Surface(400, 300);
  s.writeRect(10, 10, 50, 50, new Uint8ClampedArray(50 * 50 * 4).fill(180));
  rasters.set('r1', s);
  doc = { ...doc, rasters: { r1: { id: 'r1', width: 400, height: 300, channels: 4 } } };
  const raster = createRaster('r1', 400, 300);
  doc = insertNode(doc, raster);
  const mask = new Surface(400, 300, 1, 255);
  mask.writeRect(0, 0, 100, 100, new Uint8ClampedArray(100 * 100));
  rasters.set('m1', mask);
  doc = { ...doc, rasters: { ...doc.rasters, m1: { id: 'm1', width: 400, height: 300, channels: 1 } } };
  doc = updateNode(doc, raster.id, { mask: { rasterId: 'm1', x: 0, y: 0, width: 400, height: 300, enabled: true, inverted: false, outside: 255 }, blendMode: 'multiply', opacity: 0.5 });
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  const sha = await sha256Hex(png);
  doc = { ...doc, assets: { a1: { id: 'a1', kind: 'image', mime: 'image/png', sha256: sha, byteLength: png.length, name: 'p.png', width: 2, height: 2 } } };
  assets.set('a1', png);
  doc = insertNode(doc, createImage('a1', 2, 2));
  doc = insertNode(doc, createImage('a1', 2, 2, { name: 'same asset twice' }));
  doc = insertNode(doc, createShape({ kind: 'star', cx: 50, cy: 50, outer: 40, inner: 20, points: 5, rotation: 0 }));
  return { doc, rasters, assets };
}

const save = (h: Awaited<ReturnType<typeof hybridDoc>>) =>
  writePackage({ doc: h.doc, rasters: (id) => h.rasters.get(id), assets: (id) => h.assets.get(id), appVersion: 'test' });

describe('.formative package', () => {
  it('round-trips: save → load → save is semantically stable', async () => {
    const h = await hybridDoc();
    const bytes = await save(h);
    const loaded = await readPackage(bytes);
    expect(loaded.warnings).toEqual([]);
    expect(loaded.doc).toEqual(h.doc);
    for (const [id, s] of h.rasters) expect(loaded.rasters.get(id)!.toBuffer().data).toEqual(s.toBuffer().data);
    expect(loaded.assets.get('a1')).toEqual(h.assets.get('a1'));
    const bytes2 = await writePackage({ doc: loaded.doc, rasters: (id) => loaded.rasters.get(id), assets: (id) => loaded.assets.get(id), appVersion: 'test' });
    const again = await readPackage(bytes2);
    expect(again.doc).toEqual(loaded.doc);
  });

  it('deduplicates shared assets', async () => {
    const h = await hybridDoc();
    const files = unzipSync(await save(h));
    expect(Object.keys(files).filter((k) => k.startsWith('assets/')).length).toBe(1);
  });

  it('drops unreferenced rasters on save', async () => {
    const h = await hybridDoc();
    h.rasters.set('orphan', new Surface(10, 10));
    h.doc = { ...h.doc, rasters: { ...h.doc.rasters, orphan: { id: 'orphan', width: 10, height: 10, channels: 4 } } };
    const loaded = await readPackage(await save(h));
    expect(loaded.doc.rasters.orphan).toBeUndefined();
  });

  it('rejects non-packages and corrupted document data', async () => {
    await expect(readPackage(new Uint8Array([1, 2, 3, 4, 5]))).rejects.toThrow(PackageError);
    const h = await hybridDoc();
    const files = unzipSync(await save(h));
    files['document.json'] = strToU8(strFromU8(files['document.json']).replace('混合文件', '破損文件'));
    await expect(readPackage(zipSync(files))).rejects.toThrow(/integrity/);
  });

  it('recovers from a damaged raster with a warning instead of failing', async () => {
    const h = await hybridDoc();
    const files = unzipSync(await save(h));
    files['rasters/r1.bin'] = files['rasters/r1.bin'].slice(0, 100);
    const loaded = await readPackage(zipSync(files));
    expect(loaded.warnings.length).toBe(1);
    expect(loaded.rasters.get('r1')!.allocatedTiles).toBe(0);
  });

  it('refuses files from a newer format version', async () => {
    const h = await hybridDoc();
    const files = unzipSync(await save(h));
    const m = JSON.parse(strFromU8(files['manifest.json']));
    m.formatVersion = FORMAT_VERSION + 1;
    files['manifest.json'] = strToU8(JSON.stringify(m));
    await expect(readPackage(zipSync(files))).rejects.toMatchObject({ code: 'future-version' });
  });

  it('refuses to save an invalid document', async () => {
    const h = await hybridDoc();
    const bad: FormativeDocument = { ...h.doc, nodes: { ...h.doc.nodes, ghost: { ...Object.values(h.doc.nodes)[1], id: 'ghost', parent: 'missing' } } };
    await expect(writePackage({ doc: bad, rasters: (id) => h.rasters.get(id), assets: (id) => h.assets.get(id), appVersion: 't' })).rejects.toThrow(/invalid/);
  });

  it('blocks path traversal entries', async () => {
    const z = zipSync({ mimetype: strToU8('application/vnd.formative+zip'), '../evil': strToU8('x') });
    await expect(readPackage(z)).rejects.toThrow(/Unsafe/);
  });
});
