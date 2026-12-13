import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, tool, dragWorld, engineEval, doc, mod, exactView } from './helpers';

/**
 * Object ▸ Create Trim Marks (takeover §15): from the Object menu, around the
 * selected object and, with nothing selected, around the artboard; eight
 * open hairlines in a "Trim Marks" group; one undo step each.
 */

const steps = (page: Page) => engineEval<number>(page, '(e) => e.active().history.entries().past.length');
/** the end points of every trim mark, in world coordinates, rounded */
const marks = (page: Page) =>
  engineEval<number[][][]>(
    page,
    `(e) => { const d = e.active().doc;
      return Object.values(d.nodes).filter((n) => n.type === 'group' && n.name === 'Trim Marks').flatMap((g) => g.children.map((id) => {
        const n = d.nodes[id];
        return n.geometry.subpaths[0].points.map((p) => [Math.round(p.x * 100) / 100, Math.round(p.y * 100) / 100]);
      })); }`,
  );

test('Create Trim Marks: around the selection, then around the artboard; undo', async ({ page }) => {
  await freshApp(page);
  await newDocument(page, 400, 300, 'Trim');
  await exactView(page, 2);
  await tool(page, 'rect');
  await dragWorld(page, 100, 80, 300, 220);
  await expect.poll(async () => (await engineEval<string[]>(page, '(e) => e.active().selection')).length).toBe(1);

  const n0 = await steps(page);
  await page.getByTestId('menu-object').click();
  await page.getByTestId('cmd-object.createTrimMarks').click();
  await expect.poll(async () => (await marks(page)).length).toBe(8);
  expect(await steps(page)).toBe(n0 + 1);
  // 72 ppi: 18 px lines, 9 px out from each corner of the rectangle (its geometric bounds)
  const m = await marks(page);
  expect(m).toContainEqual([[100 - 27, 80], [100 - 9, 80]]);
  expect(m).toContainEqual([[100, 80 - 27], [100, 80 - 9]]);
  expect(m).toContainEqual([[300 + 9, 220], [300 + 27, 220]]);
  expect(m).toContainEqual([[300, 220 + 9], [300, 220 + 27]]);
  // the new group is selected and has eight open paths, black 0.3 px strokes, no fill
  const g = await engineEval<{ name: string; strokes: Array<{ width: number }>; fills: unknown[]; closed: boolean }[]>(
    page,
    `(e) => { const s = e.active(); const g = s.doc.nodes[s.selection[0]];
      return g.children.map((id) => { const n = s.doc.nodes[id]; return { name: n.name, strokes: n.strokes, fills: n.fills, closed: n.geometry.subpaths[0].closed }; }); }`,
  );
  expect(g).toHaveLength(8);
  for (const n of g) {
    expect(n.fills).toEqual([]);
    expect(n.strokes[0].width).toBeCloseTo(0.3, 6);
    expect(n.closed).toBe(false);
  }

  // nothing selected: around the artboard (0, 0, 400 × 300)
  await page.keyboard.press(`${mod}+Shift+a`);
  await expect.poll(async () => (await engineEval<string[]>(page, '(e) => e.active().selection')).length).toBe(0);
  await page.getByTestId('menu-object').click();
  await page.getByTestId('cmd-object.createTrimMarks').click();
  await expect.poll(async () => (await marks(page)).length).toBe(16);
  expect(await steps(page)).toBe(n0 + 2);
  const m2 = await marks(page);
  expect(m2).toContainEqual([[-27, 0], [-9, 0]]);
  expect(m2).toContainEqual([[400 + 9, 300], [400 + 27, 300]]);

  // each one undoes in one step
  await page.keyboard.press(`${mod}+z`);
  await expect.poll(async () => (await marks(page)).length).toBe(8);
  await page.keyboard.press(`${mod}+z`);
  await expect.poll(async () => (await marks(page)).length).toBe(0);
  expect(Object.values((await doc(page)).nodes).filter((n) => n.type === 'path')).toHaveLength(1);
});
