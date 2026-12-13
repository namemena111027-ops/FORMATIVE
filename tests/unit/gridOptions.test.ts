// @vitest-environment happy-dom
/**
 * View ▸ Grid Options: gridline spacing and subdivisions are saved in the
 * document (one undo step); snapping uses the subdivisions.
 */
import { describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument } from '../../src/core/document/factory';
import { gridStep, setGridOptions } from '../../src/app/ops/guides';
import { snapPoint } from '../../src/tools/snap';
import { checkDocumentSchema } from '../../src/core/serialization/schema';

function setup() {
  const e = new EditorEngine();
  const s = e.openDocument(createDocument({ width: 400, height: 300 }), new RenderResources(monoMeasurer));
  // snapping to the grid only (nothing else nearby)
  e.store.set((st) => ({ view: { ...st.view, grid: true, snap: { ...st.view.snap, enabled: true, grid: true, guides: false, objects: false, artboards: false, points: false } } }));
  return { e, s };
}

describe('grid options', () => {
  it('sets spacing and subdivisions in one undo step and keeps the document valid', () => {
    const { e, s } = setup();
    expect(s.doc.grid).toEqual({ size: 20, subdivisions: 4 });
    setGridOptions(e, 50, 5);
    expect(s.doc.grid).toEqual({ size: 50, subdivisions: 5 });
    expect(gridStep(s.doc.grid)).toBe(10);
    expect(() => checkDocumentSchema(s.doc)).not.toThrow();
    s.undo();
    expect(s.doc.grid).toEqual({ size: 20, subdivisions: 4 });
    s.redo();
    expect(s.doc.grid).toEqual({ size: 50, subdivisions: 5 });
    // unchanged values add no history step
    const steps = s.history.canUndo;
    setGridOptions(e, 50, 5);
    expect(s.history.canUndo).toBe(steps);
  });

  it('refuses values the document cannot hold', () => {
    const { e, s } = setup();
    for (const [size, sub] of [[0, 4], [-5, 4], [Number.NaN, 4], [20, 0], [20, 2.5], [20, 101]] as Array<[number, number]>)
      expect(() => setGridOptions(e, size, sub)).toThrow('error.invalidNumber');
    expect(s.doc.grid).toEqual({ size: 20, subdivisions: 4 });
  });

  it('snaps to the subdivisions', () => {
    const { e, s } = setup();
    s.viewport.zoom = 1;
    setGridOptions(e, 40, 4);
    // step 10: 31.5 → 30, 58.9 → 60
    expect(snapPoint(e, s, { x: 31.5, y: 58.9 })).toEqual({ x: 30, y: 60 });
    setGridOptions(e, 40, 1);
    // step 40: 38 → 40, 3 → 0
    expect(snapPoint(e, s, { x: 38, y: 3 })).toEqual({ x: 40, y: 0 });
  });
});
