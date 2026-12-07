// @vitest-environment happy-dom
/**
 * Opacity masks (takeover §12.3–12.4, format v13): Make / Release with the
 * mask artwork kept in the masked object's local coordinates, Clip and
 * Invert, the luminance arithmetic, SVG export, the file format.
 */
import { describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createPath, createRaster, makeFill, solid, rgba } from '../../src/core/document/factory';
import { insertNode, validateDocument, worldMatrix } from '../../src/core/document/tree';
import type { FormativeDocument, GroupNode, PathNode } from '../../src/core/document/types';
import { FORMAT_VERSION } from '../../src/core/document/types';
import { rectSubPath } from '../../src/core/geometry/shapes';
import { apply, compose, rotation, scaling, translate } from '../../src/core/geometry/matrix';
import { makeOpacityMask, patchOpacityMask, releaseOpacityMask } from '../../src/app/ops/opacityMask';
import { luminance, multiplyByLuminance } from '../../src/engine/render/opacityMask';
import { checkDocumentSchema } from '../../src/core/serialization/schema';
import { migrate } from '../../src/core/serialization/migrations';
import { exportSvg } from '../../src/engine/render/svgExport';
import { runCommand } from '../../src/app/commands';
import { RasterStore } from '../../src/engine/raster/surface';

const box = (x: number, y: number, w: number, h: number, color = rgba(200, 40, 40), name = 'Box') =>
  createPath({ fillRule: 'nonzero', subpaths: [rectSubPath(x, y, w, h)] }, { name, fills: [makeFill(solid(color))], strokes: [] });

function setup() {
  const e = new EditorEngine();
  let doc: FormativeDocument = createDocument({ width: 400, height: 300 });
  const art = box(50, 50, 200, 100);
  // the mask: a horizontal white → black gradient over the art, in a rotated, scaled group
  const mask = createPath({ fillRule: 'nonzero', subpaths: [rectSubPath(0, 0, 100, 50)] }, {
    name: 'Fade',
    fills: [makeFill({ type: 'linear', stops: [{ offset: 0, color: rgba(255, 255, 255) }, { offset: 1, color: rgba(0, 0, 0) }], x1: 0, y1: 0, x2: 100, y2: 0 })],
    strokes: [],
    transform: compose(translate(60, 40), rotation(0.1), scaling(2)),
  });
  doc = insertNode(insertNode(doc, art), mask);
  const s = e.openDocument(doc, new RenderResources(monoMeasurer));
  const steps = () => s.history.entries().past.length;
  return { e, s, art, mask, steps };
}

describe('Make and Release Opacity Mask', () => {
  it('the topmost object becomes the mask of the one below, in its local coordinates; one undo step', () => {
    const { e, s, art, mask, steps } = setup();
    const maskWorld = worldMatrix(s.doc, mask.id);
    s.setSelection([art.id, mask.id]);
    const n0 = steps();
    expect(makeOpacityMask(e)).toBe(art.id);
    expect(steps()).toBe(n0 + 1);
    expect(s.doc.nodes[mask.id]).toBeUndefined();
    expect(s.selection).toEqual([art.id]);
    const om = s.doc.nodes[art.id].opacityMask!;
    expect(om).toMatchObject({ enabled: true, clip: true, inverted: false });
    const root = om.nodes[om.rootId] as GroupNode;
    expect(root.children).toEqual([mask.id]);
    // drawn at the same place: art world · mask local = the mask's old world matrix
    const local = om.nodes[mask.id].transform;
    const p = apply(worldMatrix(s.doc, art.id), apply(local, { x: 10, y: 20 }));
    const q = apply(maskWorld, { x: 10, y: 20 });
    expect(p.x).toBeCloseTo(q.x, 9);
    expect(p.y).toBeCloseTo(q.y, 9);
    expect(validateDocument(s.doc)).toEqual([]);
    s.undo();
    expect(s.doc.nodes[mask.id]).toBeDefined();
    expect(s.doc.nodes[art.id].opacityMask ?? null).toBeNull();
  });

  it('several objects under the mask are grouped and the group is masked', () => {
    const { e, s, art, mask } = setup();
    const two = box(300, 200, 40, 40, rgba(0, 0, 200), 'Two');
    s.execute('t', (d) => insertNode(d, two));
    // move the mask to the top again
    s.execute('t', (d) => ({ ...d, nodes: { ...d.nodes, [d.rootId]: { ...(d.nodes[d.rootId] as GroupNode), children: [art.id, two.id, mask.id] } } }));
    s.setSelection([art.id, two.id, mask.id]);
    const g = makeOpacityMask(e);
    const grp = s.doc.nodes[g] as GroupNode;
    expect(grp.type).toBe('group');
    expect(grp.children).toEqual([art.id, two.id]);
    expect(grp.opacityMask).toBeTruthy();
  });

  it('Release puts the mask artwork back above the object at the same place, with fresh ids, selected', () => {
    const { e, s, art, mask } = setup();
    const maskWorld = worldMatrix(s.doc, mask.id);
    s.setSelection([art.id, mask.id]);
    makeOpacityMask(e);
    // move the masked object: the mask moves with it
    s.execute('move', (d) => ({ ...d, nodes: { ...d.nodes, [art.id]: { ...d.nodes[art.id], transform: translate(30, 5) } } }));
    const released = releaseOpacityMask(e);
    expect(released).toHaveLength(1);
    expect(released[0]).not.toBe(mask.id);
    expect(s.doc.nodes[art.id].opacityMask).toBeNull();
    const root = s.doc.nodes[s.doc.rootId] as GroupNode;
    expect(root.children).toEqual([art.id, released[0]]);
    const back = s.doc.nodes[released[0]] as PathNode;
    expect(back.name).toBe('Fade');
    expect(back.fills).toEqual(mask.fills);
    const p = apply(worldMatrix(s.doc, back.id), { x: 10, y: 20 });
    const q = apply(compose(translate(30, 5), maskWorld), { x: 10, y: 20 });
    expect(p.x).toBeCloseTo(q.x, 9);
    expect(p.y).toBeCloseTo(q.y, 9);
    expect(s.selection).toEqual([art.id, released[0]]);
    expect(validateDocument(s.doc)).toEqual([]);
  });

  it('Clip, Invert and Disable are one undo step each; the commands need the right selection', () => {
    const { e, s, art, mask, steps } = setup();
    s.setSelection([art.id]);
    expect(() => makeOpacityMask(e)).toThrow('error.opacityMaskNeedsTwo');
    expect(() => releaseOpacityMask(e)).toThrow('error.noOpacityMask');
    s.setSelection([art.id, mask.id]);
    runCommand(e, 'object.opacityMask.make');
    const n0 = steps();
    patchOpacityMask(e, { clip: false });
    patchOpacityMask(e, { inverted: true });
    patchOpacityMask(e, { enabled: false });
    expect(steps()).toBe(n0 + 3);
    expect(s.doc.nodes[art.id].opacityMask).toMatchObject({ enabled: false, clip: false, inverted: true });
    runCommand(e, 'object.opacityMask.release');
    expect(s.doc.nodes[art.id].opacityMask).toBeNull();
  });

  it('pixel layers and images cannot be mask artwork (vector only)', () => {
    const { e, s, art } = setup();
    const px = createRaster('r1', 10, 10);
    s.execute('t', (d) => insertNode({ ...d, rasters: { ...d.rasters, r1: { id: 'r1', width: 10, height: 10, channels: 4 } as never } }, px));
    s.setSelection([art.id, px.id]);
    expect(() => makeOpacityMask(e)).toThrow('error.opacityMaskVectorOnly');
  });
});

describe('the luminance arithmetic', () => {
  it('white keeps, black hides, grey scales alpha by its luminance; Invert reverses it', () => {
    expect(luminance(255, 255, 255)).toBeCloseTo(255, 6);
    expect(luminance(0, 255, 0)).toBeCloseTo(0.7154 * 255, 6);
    const layer = () => new Uint8ClampedArray([10, 20, 30, 200, 10, 20, 30, 200, 10, 20, 30, 200, 9, 9, 9, 0]);
    const mask = new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255, 128, 128, 128, 255, 255, 255, 255, 255]);
    const a = layer();
    multiplyByLuminance(a, mask, false);
    expect([a[3], a[7], a[11], a[15]]).toEqual([200, 0, 100, 0]);
    expect([a[0], a[1], a[2]]).toEqual([10, 20, 30]); // colour unchanged
    const b = layer();
    multiplyByLuminance(b, mask, true);
    expect([b[3], b[7], b[11]]).toEqual([0, 200, 100]);
  });
});

describe('opacity masks in SVG and in the file', () => {
  it('SVG: a luminance mask in the object’s local space; Clip off adds a white backdrop; Invert a colour-inverting filter', async () => {
    const { e, s, art, mask } = setup();
    s.setSelection([art.id, mask.id]);
    makeOpacityMask(e);
    const svg = async () => (await exportSvg(s.doc, { measurer: monoMeasurer, rasters: new RasterStore(), assetBytes: () => undefined }, { region: { x: 0, y: 0, width: 400, height: 300 }, backgrounds: false, adjustments: 'omit' })).svg;
    let out = await svg();
    expect(out).toMatch(/<mask id="[^"]+" maskUnits="userSpaceOnUse"[^>]*>/);
    expect(out).toContain('mask="url(#');
    expect(out).toContain('linearGradient');
    expect(out).toContain('fill="#000"/>'); // Clip: black outside the artwork
    patchOpacityMask(e, { clip: false, inverted: true });
    out = await svg();
    expect(out).toContain('fill="#fff"/>');
    expect(out).toContain('feColorMatrix');
    patchOpacityMask(e, { enabled: false });
    expect(await svg()).not.toContain('<mask id="om');
  });

  it('the schema checks opacity masks; masks cannot nest; format 13 and v12 files migrate unchanged', () => {
    const { e, s, art, mask } = setup();
    s.setSelection([art.id, mask.id]);
    makeOpacityMask(e);
    expect(checkDocumentSchema(s.doc)).toEqual([]);
    const om = s.doc.nodes[art.id].opacityMask!;
    const withMask = (o: unknown) => ({ ...s.doc, nodes: { ...s.doc.nodes, [art.id]: { ...s.doc.nodes[art.id], opacityMask: o } } });
    expect(checkDocumentSchema(withMask({ ...om, clip: 'yes' })).join()).toContain('opacityMask.clip');
    expect(checkDocumentSchema(withMask({ ...om, nodes: { ...om.nodes, [mask.id]: { ...om.nodes[mask.id], opacityMask: om } } })).join()).toContain('cannot contain opacity masks');
    expect(validateDocument(withMask({ ...om, rootId: 'nope' }) as FormativeDocument).map((i) => i.code)).toContain('root');
    expect(FORMAT_VERSION).toBeGreaterThanOrEqual(13);
    const raw = { ...createDocument({ width: 10, height: 10 }), formatVersion: 12 };
    const m = migrate(raw as never, 12);
    expect(m.applied[0]).toBe(12);
    expect({ ...m.doc, formatVersion: 12 }).toEqual(raw);
  });
});
