import { describe, expect, it } from 'vitest';
import { History } from '../../src/core/history/history';
import { createDocument, createShape } from '../../src/core/document/factory';
import { insertNode } from '../../src/core/document/tree';

describe('history', () => {
  it('undo returns before, redo returns after; new push clears redo', () => {
    const h = new History();
    const d0 = createDocument({ width: 10, height: 10 });
    const d1 = insertNode(d0, createShape({ kind: 'rect', x: 0, y: 0, width: 1, height: 1, radius: 0 }));
    h.push({ label: 'a', before: d0, after: d1, selectionBefore: [], selectionAfter: [], effects: [] });
    expect(h.canUndo).toBe(true);
    const u = h.undo()!;
    expect(u.before).toBe(d0);
    expect(h.canRedo).toBe(true);
    const r = h.redo()!;
    expect(r.after).toBe(d1);
    h.undo();
    h.push({ label: 'b', before: d0, after: d0, selectionBefore: [], selectionAfter: [], effects: [] });
    expect(h.canRedo).toBe(false);
  });

  it('runs side effects in reverse on undo and disposes trimmed entries', () => {
    const log: string[] = [];
    const h = new History({ maxEntries: 2 });
    const d = createDocument({ width: 10, height: 10 });
    const eff = (n: string) => ({ undo: () => log.push(`u${n}`), redo: () => log.push(`r${n}`), bytes: 10, dispose: () => log.push(`d${n}`) });
    h.push({ label: '1', before: d, after: d, selectionBefore: [], selectionAfter: [], effects: [eff('a'), eff('b')] });
    h.undo();
    expect(log).toEqual(['ub', 'ua']);
    h.redo();
    h.push({ label: '2', before: d, after: d, selectionBefore: [], selectionAfter: [], effects: [eff('c')] });
    h.push({ label: '3', before: d, after: d, selectionBefore: [], selectionAfter: [], effects: [eff('e')] });
    expect(log).toContain('da');
    expect(h.entries().past.length).toBe(2);
  });

  it('enforces byte budget', () => {
    const h = new History({ byteBudget: 100 });
    const d = createDocument({ width: 10, height: 10 });
    for (let i = 0; i < 10; i++) h.push({ label: String(i), before: d, after: d, selectionBefore: [], selectionAfter: [], effects: [{ undo() {}, redo() {}, bytes: 40 }] });
    expect(h.totalBytes).toBeLessThanOrEqual(100);
  });
});
