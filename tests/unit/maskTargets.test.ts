// @vitest-environment happy-dom
/**
 * Layer ▸ Layer Mask commands act on the active layer when nothing is selected: Deselect
 * (Mod+Shift+A, or a click on empty canvas) clears the object selection but keeps the active
 * layer, and the brush keeps painting its mask, so Disable / Invert / Apply / Delete must still
 * reach it (Photoshop's Layer Mask commands always act on the active layer).
 */
import { describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument } from '../../src/core/document/factory';
import { newRasterLayer } from '../../src/app/ops/raster';
import { addLayerMask, applyLayerMask, deleteLayerMask, patchLayerMask } from '../../src/app/ops/layers';
import { COMMANDS } from '../../src/app/commands';
import type { RasterNode } from '../../src/core/document/types';

function setup() {
  const e = new EditorEngine();
  const s = e.openDocument(createDocument({ width: 100, height: 100 }), new RenderResources(monoMeasurer));
  const id = newRasterLayer(e);
  addLayerMask(e, 'hide');
  e.select([]);
  expect(s.selection).toEqual([]);
  expect(s.activeLayer).toBe(id);
  const node = () => s.doc.nodes[id] as RasterNode;
  return { e, s, id, node };
}
const enabled = (e: EditorEngine, id: string) => COMMANDS.find((c) => c.id === id)!.enabled?.(e);

describe('layer mask commands with no selection', () => {
  it('are enabled and act on the active layer', () => {
    const { e, s, node } = setup();
    for (const c of ['layer.mask.toggle', 'layer.mask.invert', 'layer.mask.apply', 'layer.mask.delete']) expect(enabled(e, c)).toBe(true);
    patchLayerMask(e, { enabled: false });
    expect(node().mask?.enabled).toBe(false);
    patchLayerMask(e, { inverted: true });
    expect(node().mask?.inverted).toBe(true);
    s.undo();
    s.undo();
    expect(node().mask?.enabled).toBe(true);
    deleteLayerMask(e);
    expect(node().mask).toBeNull();
    s.undo();
    applyLayerMask(e);
    expect(node().mask).toBeNull();
    s.undo();
    expect(node().mask).not.toBeNull();
  });

  it('skip a locked active layer', () => {
    const { e, s, id } = setup();
    s.execute('lock', (d) => ({ ...d, nodes: { ...d.nodes, [id]: { ...d.nodes[id], locked: true } } }));
    expect(e.layerTargets()).toEqual([]);
    expect(enabled(e, 'layer.mask.toggle')).toBe('reason.noMask');
  });
});
