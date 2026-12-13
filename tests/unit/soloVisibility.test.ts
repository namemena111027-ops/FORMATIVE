// @vitest-environment happy-dom
/** Alt+click on a layer's eye: show only that layer; again to restore. */
import { describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createGroup, createShape } from '../../src/core/document/factory';
import { insertNode } from '../../src/core/document/tree';
import { soloVisibility } from '../../src/app/ops/layers';

function setup() {
  const e = new EditorEngine();
  const r = (name: string) => createShape({ kind: 'rect', x: 0, y: 0, width: 10, height: 10, radius: 0 }, { name });
  const [a, b, c, d] = [r('A'), r('B'), r('C'), r('D')];
  const g = createGroup('G');
  let doc = createDocument({ width: 100, height: 100 });
  doc = insertNode(doc, a);
  doc = insertNode(doc, g);
  doc = insertNode(doc, b, g.id);
  doc = insertNode(doc, c, g.id);
  doc = insertNode(doc, d);
  doc = { ...doc, nodes: { ...doc.nodes, [d.id]: { ...doc.nodes[d.id], visible: false } } }; // D starts hidden
  const s = e.openDocument(doc, new RenderResources(monoMeasurer));
  return { e, s, a, b, c, d, g };
}

describe('Alt+click on the eye', () => {
  it('shows only that layer (and its group), then restores exactly what it hid; one undo step each', () => {
    const { e, s, a, b, c, d, g } = setup();
    const vis = () => [a, b, c, d, g].map((n) => s.doc.nodes[n.id].visible);
    soloVisibility(e, b.id);
    expect(vis()).toEqual([false, true, false, false, true]);
    soloVisibility(e, b.id);
    expect(vis()).toEqual([true, true, true, false, true]); // D was hidden before and stays hidden
    s.undo();
    expect(vis()).toEqual([false, true, false, false, true]);
  });

  it('on a hidden layer: shows it', () => {
    const { e, s, a, d } = setup();
    soloVisibility(e, d.id);
    expect(s.doc.nodes[d.id].visible).toBe(true);
    expect(s.doc.nodes[a.id].visible).toBe(false);
  });
});
