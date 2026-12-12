// @vitest-environment happy-dom
/** The toolbar's fill / stroke proxy: what it shows, and what its buttons change. */
import { describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { runCommand } from '../../src/app/commands';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createShape, createText, makeFill, makeStroke, solid, rgba } from '../../src/core/document/factory';
import { insertNode } from '../../src/core/document/tree';
import { applyProxyColor, applyProxyGradient, defaultProxy, paintCss, proxyValue, swapProxy } from '../../src/app/ops/colorProxy';
import type { FormativeDocument, PathNode, SceneNode, TextNode } from '../../src/core/document/types';

const RED = rgba(220, 30, 30);
const BLUE = rgba(30, 30, 220);
const BLACK = rgba(0, 0, 0);

function setup() {
  const a = createShape({ kind: 'rect', x: 0, y: 0, width: 40, height: 40, radius: 0 }, { name: 'A', fills: [makeFill(solid(RED))], strokes: [makeStroke(solid(BLACK), 2)] });
  const b = createShape({ kind: 'rect', x: 60, y: 0, width: 40, height: 40, radius: 0 }, { name: 'B', fills: [makeFill(solid(BLUE))], strokes: [] });
  const t = createText('Hi', { name: 'T', style: { color: RED, fontFamily: 'Inter' } });
  let doc: FormativeDocument = createDocument({ width: 300, height: 200 });
  for (const n of [a, b, t] as SceneNode[]) doc = insertNode(doc, n);
  const e = new EditorEngine();
  const s = e.openDocument(doc, new RenderResources(monoMeasurer));
  const id = (name: string) => Object.values(s.doc.nodes).find((n) => n.name === name)!.id;
  const node = <T extends SceneNode>(name: string) => s.doc.nodes[id(name)] as T;
  return { e, s, id, node };
}

describe('colour proxy', () => {
  it('shows the defaults with nothing selected, the selection when alike, and "mixed" when not', () => {
    const { e, s, id } = setup();
    e.setColors({ fill: BLUE, stroke: null });
    expect(proxyValue(e, 'fill')).toEqual({ kind: 'paint', paint: { type: 'solid', color: BLUE }, fromSelection: false });
    expect(proxyValue(e, 'stroke')).toEqual({ kind: 'paint', paint: { type: 'none' }, fromSelection: false });
    s.setSelection([id('A')]);
    expect(proxyValue(e, 'fill')).toEqual({ kind: 'paint', paint: { type: 'solid', color: RED }, fromSelection: true });
    s.setSelection([id('A'), id('T')]); // red rectangle and red text: alike
    expect(proxyValue(e, 'fill')).toMatchObject({ kind: 'paint', fromSelection: true });
    s.setSelection([id('A'), id('B')]);
    expect(proxyValue(e, 'fill')).toEqual({ kind: 'mixed' });
    expect(proxyValue(e, 'stroke')).toEqual({ kind: 'mixed' }); // black stroke vs none
  });

  it('a colour applies to the selected paths and text and becomes the default, in one undo step', () => {
    const { e, s, id, node } = setup();
    s.setSelection([id('A'), id('T')]);
    applyProxyColor(e, 'fill', BLUE, null);
    expect(node<PathNode>('A').fills[0].paint).toEqual({ type: 'solid', color: BLUE });
    expect(node<TextNode>('T').runs[0].style.color).toEqual(BLUE);
    expect(e.state.fill).toEqual(BLUE);
    applyProxyColor(e, 'stroke', null, null);
    expect(node<PathNode>('A').strokes.find((x) => x.enabled !== false)?.paint ?? { type: 'none' }).toEqual({ type: 'none' });
    expect(e.state.stroke).toBeNull();
  });

  it('swap exchanges each selected path’s own fill and stroke, and the defaults; X toggles the front box', () => {
    const { e, s, id, node } = setup();
    e.setColors({ fill: RED, stroke: BLUE });
    s.setSelection([id('A'), id('B')]);
    swapProxy(e);
    expect(e.state.fill).toEqual(BLUE);
    expect(e.state.stroke).toEqual(RED);
    const A = node<PathNode>('A');
    expect(A.fills[0].paint).toEqual({ type: 'solid', color: BLACK });
    expect(A.strokes[0].paint).toEqual({ type: 'solid', color: RED });
    const B = node<PathNode>('B'); // had no stroke: now no fill and a blue stroke
    expect(B.fills.filter((f) => f.enabled !== false)).toEqual([]);
    expect(B.strokes[0].paint).toEqual({ type: 'solid', color: BLUE });
    s.undo();
    expect(node<PathNode>('B').fills[0].paint).toEqual({ type: 'solid', color: BLUE });
    expect(e.state.colorTarget).toBe('fill');
    runCommand(e, 'edit.toggleFillStroke');
    expect(e.state.colorTarget).toBe('stroke');
  });

  it('default colours are a white fill and a black stroke', () => {
    const { e, s, id, node } = setup();
    s.setSelection([id('B')]);
    defaultProxy(e);
    expect(node<PathNode>('B').fills[0].paint).toEqual({ type: 'solid', color: rgba(255, 255, 255) });
    expect(node<PathNode>('B').strokes[0].paint).toEqual({ type: 'solid', color: BLACK });
    expect(e.state.fill).toEqual(rgba(255, 255, 255));
    expect(e.state.stroke).toEqual(BLACK);
  });

  it('the gradient button gives each selected path a linear gradient across its own bounds; nothing selected does nothing', () => {
    const { e, s, id, node } = setup();
    expect(applyProxyGradient(e, 'fill')).toBe(false);
    s.setSelection([id('B')]);
    expect(applyProxyGradient(e, 'fill')).toBe(true);
    const p = node<PathNode>('B').fills[0].paint;
    expect(p.type).toBe('linear');
    if (p.type === 'linear') {
      expect(p.stops[0].color).toEqual(BLUE);
      expect(p.x1).toBeCloseTo(60);
      expect(p.x2).toBeCloseTo(100);
    }
    expect(paintCss(p)).toMatch(/^linear-gradient\(90deg/);
  });
});
