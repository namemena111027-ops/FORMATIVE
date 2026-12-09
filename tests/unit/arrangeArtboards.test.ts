// @vitest-environment happy-dom
/**
 * Object ▸ Artboards ▸ Rearrange (takeover §4.1): grid by row / column, a
 * single row or column, right to left, spacing from the widest / tallest
 * artboard in each column / row, the top-left corner kept; the artwork on
 * each artboard moves with it (also inside a transformed group); one undo
 * step; unavailable with one artboard.
 */
import { describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { COMMANDS, isEnabled } from '../../src/app/commands';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createShape } from '../../src/core/document/factory';
import { insertNode, updateNode } from '../../src/core/document/tree';
import { worldBounds } from '../../src/engine/render/bounds';
import { groupSelection } from '../../src/app/ops/layers';
import { arrangeArtboards, arrangedPositions, DEFAULT_ARRANGE, type ArrangeOptions } from '../../src/app/ops/arrangeArtboards';
import type { FormativeDocument } from '../../src/core/document/types';

const o = (p: Partial<ArrangeOptions>): ArrangeOptions => ({ ...DEFAULT_ARRANGE, ...p });
/** five artboards of different sizes, scattered, the leftmost at x 10 and the highest at y 20 */
const boards = [
  { x: 500, y: 20, width: 100, height: 50 },
  { x: 10, y: 300, width: 200, height: 80 },
  { x: 900, y: 900, width: 60, height: 120 },
  { x: 40, y: 600, width: 150, height: 40 },
  { x: 300, y: 300, width: 90, height: 90 },
];

describe('Rearrange Artboards', () => {
  it('grid by row: rows of N, each column as wide as its widest artboard, the top-left corner kept', () => {
    const p = arrangedPositions(boards, o({ layout: 'gridByRow', count: 2, spacing: 10 }));
    // columns: max(100, 60, 90) = 100 and max(200, 150) = 200; rows: 80, 120, 90
    expect(p).toEqual([
      { x: 10, y: 20 },
      { x: 120, y: 20 },
      { x: 10, y: 110 },
      { x: 120, y: 110 },
      { x: 10, y: 240 },
    ]);
  });

  it('grid by column, a single row, a single column, right to left; negative spacing is 0', () => {
    expect(arrangedPositions(boards, o({ layout: 'gridByCol', count: 2, spacing: 10 }))).toEqual([
      { x: 10, y: 20 },
      { x: 10, y: 150 },
      { x: 220, y: 20 },
      { x: 220, y: 150 },
      { x: 380, y: 20 },
    ]);
    expect(arrangedPositions(boards, o({ layout: 'row', spacing: 5 })).map((q) => q.x)).toEqual([10, 115, 320, 385, 540]);
    expect(arrangedPositions(boards, o({ layout: 'row', spacing: 5 })).every((q) => q.y === 20)).toBe(true);
    expect(arrangedPositions(boards, o({ layout: 'column', spacing: 0 })).map((q) => q.y)).toEqual([20, 70, 150, 270, 310]);
    // right to left: the first artboard is in the rightmost column
    const rtl = arrangedPositions(boards, o({ layout: 'gridByRow', count: 2, spacing: 10, rtl: true }));
    expect(rtl[0]).toEqual({ x: 220, y: 20 });
    expect(rtl[1]).toEqual({ x: 10, y: 20 });
    expect(arrangedPositions(boards, o({ layout: 'row', spacing: -50 })).map((q) => q.x)).toEqual([10, 110, 310, 370, 520]);
    expect(arrangedPositions([], o({}))).toEqual([]);
  });

  it('moves the artboards and the artwork on them (also a transformed group), not the artwork off them; one undo step', () => {
    let doc: FormativeDocument = createDocument({ width: 200, height: 100 });
    doc = { ...doc, artboards: [{ ...doc.artboards[0], x: 0, y: 0 }, { ...doc.artboards[0], id: 'ab2', name: 'B', x: 0, y: 400 }] };
    const onA = createShape({ kind: 'rect', x: 20, y: 20, width: 40, height: 40, radius: 0 });
    const onB = createShape({ kind: 'rect', x: 20, y: 420, width: 40, height: 40, radius: 0 });
    const off = createShape({ kind: 'rect', x: 600, y: 600, width: 10, height: 10, radius: 0 });
    for (const n of [onA, onB, off]) doc = insertNode(doc, n);
    const e = new EditorEngine();
    const s = e.openDocument(doc, new RenderResources(monoMeasurer));
    // put the second square in a scaled group
    s.setSelection([onB.id]);
    const g = groupSelection(e);
    s.execute('scale', (d) => updateNode(d, g, { transform: [2, 0, 0, 2, -20, -420] }));
    const before = (id: string) => worldBounds(s.doc, id, monoMeasurer, false)!;
    const gb = before(g), ab = before(onA.id), ob = before(off.id);
    const n0 = s.history.entries().past.length;
    arrangeArtboards(e, o({ layout: 'row', spacing: 40 }));
    expect(s.history.entries().past.length).toBe(n0 + 1);
    expect(s.doc.artboards.map((a) => [a.x, a.y])).toEqual([[0, 0], [240, 0]]);
    expect(before(onA.id)).toEqual(ab);
    const moved = before(g);
    expect(moved.x).toBeCloseTo(gb.x + 240, 9);
    expect(moved.y).toBeCloseTo(gb.y - 400, 9);
    expect(moved.width).toBeCloseTo(gb.width, 9);
    expect(before(off.id)).toEqual(ob);
    // without "Move Artwork" only the artboards move
    s.undo();
    arrangeArtboards(e, o({ layout: 'row', spacing: 40, moveArtwork: false }));
    expect(s.doc.artboards[1].x).toBe(240);
    expect(before(g)).toEqual(gb);
  });

  it('the command opens the dialog with two or more artboards, and says why not with one', () => {
    const e = new EditorEngine();
    const doc = createDocument({ width: 200, height: 100 });
    e.openDocument(doc, new RenderResources(monoMeasurer));
    const cmd = COMMANDS.find((c) => c.id === 'object.artboard.arrange')!;
    expect(isEnabled(e, cmd)).toBe('reason.oneArtboard');
    e.active()!.execute('add', (d) => ({ ...d, artboards: [...d.artboards, { ...d.artboards[0], id: 'ab2', x: 300 }] }));
    expect(isEnabled(e, cmd)).toBe(true);
  });
});
