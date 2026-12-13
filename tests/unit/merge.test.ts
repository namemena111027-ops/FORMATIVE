// @vitest-environment happy-dom
/** Which layers Merge Down / Merge Layers combine (the pixels are checked by the E2E test). */
import { describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createShape } from '../../src/core/document/factory';
import { insertNode } from '../../src/core/document/tree';
import { mergeCandidates } from '../../src/app/ops/merge';
import { isEnabled, commandById } from '../../src/app/commands';

function setup() {
  const e = new EditorEngine();
  const [a, b, c] = [0, 1, 2].map((i) => createShape({ kind: 'rect', x: i * 20, y: 0, width: 10, height: 10, radius: 0 }, { name: `R${i}` }));
  let d = createDocument({ width: 100, height: 100 });
  for (const n of [a, b, c]) d = insertNode(d, n);
  const s = e.openDocument(d, new RenderResources(monoMeasurer));
  return { e, s, a, b, c };
}

describe('merge candidates', () => {
  it('one layer: it and the layer directly below (bottom first)', () => {
    const { e, s, b, c } = setup();
    e.select([c.id]);
    expect(mergeCandidates(s)).toEqual([b.id, c.id]);
  });
  it('the bottom layer has nothing below: Merge is disabled with a reason', () => {
    const { e, s, a } = setup();
    e.select([a.id]);
    expect(mergeCandidates(s)).toBe('error.nothingBelow');
    expect(isEnabled(e, commandById.get('layer.merge')!)).toBe('error.nothingBelow');
  });
  it('several layers: those, in stacking order', () => {
    const { e, s, a, c } = setup();
    e.select([c.id, a.id]);
    expect(mergeCandidates(s)).toEqual([a.id, c.id]);
    expect(isEnabled(e, commandById.get('layer.merge')!)).toBe(true);
  });
  it('a locked layer is not merged', () => {
    const { e, s, b, c } = setup();
    s.execute('lock', (d) => ({ ...d, nodes: { ...d.nodes, [b.id]: { ...d.nodes[b.id], locked: true } } }));
    e.select([c.id]);
    expect(mergeCandidates(s)).toBe('error.layerLocked');
  });
});
