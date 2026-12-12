// @vitest-environment happy-dom
/**
 * New text used the current fill, which is white by default (the shape
 * default), so it was white on a white artboard (found 2026-12-12).
 */
import { describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createShape } from '../../src/core/document/factory';
import { insertNode } from '../../src/core/document/tree';

function setup() {
  const e = new EditorEngine();
  const r = createShape({ kind: 'rect', x: 0, y: 0, width: 10, height: 10, radius: 0 });
  e.openDocument(insertNode(createDocument({ width: 200, height: 200 }), r), new RenderResources(monoMeasurer));
  return { e, r };
}
const black = { r: 0, g: 0, b: 0, a: 1 };

describe('type defaults', () => {
  it('picking the Type tool with nothing selected sets black fill and no stroke (as in Illustrator)', () => {
    const { e } = setup();
    expect(e.state.fill).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    e.setTool('type');
    expect(e.state.fill).toEqual(black);
    expect(e.state.stroke).toBeNull();
    // the user can still pick another colour before clicking
    e.setColors({ fill: { r: 200, g: 0, b: 0, a: 1 } });
    e.setTool('select');
    e.setTool('typePath');
    expect(e.state.fill).toEqual(black);
  });

  it('keeps the colours when something is selected (they show the selection)', () => {
    const { e, r } = setup();
    e.select([r.id]);
    e.setTool('type');
    expect(e.state.fill).toEqual({ r: 255, g: 255, b: 255, a: 1 });
  });

  it('Photoshop-style workspaces keep their colours (type uses the foreground colour)', () => {
    const { e } = setup();
    e.setWorkspace('raster');
    e.setTool('type');
    expect(e.state.fill).toEqual({ r: 255, g: 255, b: 255, a: 1 });
  });
});
