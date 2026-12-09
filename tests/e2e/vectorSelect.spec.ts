import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { freshApp, newDocument, tool, dragWorld, clickWorld, toScreen, engineEval, command, mod } from './helpers';

/** Illustrator's Magic Wand (Y), Lasso (Q) and Group Selection work on vector objects and anchors (takeover §4.1). */

const sel = (page: Page) => engineEval<string[]>(page, '(e) => e.active().selection.map((id) => e.active().doc.nodes[id].name).sort()');
const pathEdit = (page: Page) => engineEval<{ points: unknown[] } | null>(page, '(e) => e.active().pathEdit');
const xsOf = (page: Page, name: string) =>
  engineEval<number[]>(page, `(e) => { const d = e.active().doc; const n = Object.values(d.nodes).find((x) => x.name === '${name}'); return n.geometry.subpaths[0].points.map((p) => Math.round(p.x)); }`);

async function lasso(page: Page, pts: Array<[number, number]>, modifiers: string[] = []) {
  for (const m of modifiers) await page.keyboard.down(m);
  const first = await toScreen(page, ...pts[0]);
  await page.mouse.move(first.x, first.y);
  await page.mouse.down();
  for (const [x, y] of pts.slice(1)) {
    const p = await toScreen(page, x, y);
    await page.mouse.move(p.x, p.y, { steps: 4 });
  }
  await page.mouse.up();
  for (const m of modifiers) await page.keyboard.up(m);
}

test('vector Magic Wand, Lasso and Group Selection: through the Illustrator keys Y and Q, inside groups, with undo', async ({ page }) => {
  await freshApp(page);
  await newDocument(page, 400, 300);
  await page.getByTestId('workspace-select').selectOption('vector');
  await engineEval(page, `(e) => e.store.set({ keymap: { preset: 'illustrator', overrides: {} } })`);
  // A and B red (B 10 levels lighter), C blue; B and C grouped
  await tool(page, 'rect');
  const draw = async (name: string, x: number, color: string) => {
    await engineEval(page, `(e) => e.setColors({ fill: ${color} })`);
    await dragWorld(page, x, 60, x + 80, 140);
    await engineEval(page, `(e) => { const s = e.active(); s.execute('rename', (d) => ({ ...d, nodes: { ...d.nodes, [s.selection[0]]: { ...d.nodes[s.selection[0]], name: '${name}' } } })); }`);
  };
  await draw('A', 20, '{ r: 220, g: 30, b: 40, a: 1 }');
  await draw('B', 150, '{ r: 230, g: 30, b: 40, a: 1 }');
  await draw('C', 280, '{ r: 30, g: 60, b: 230, a: 1 }');
  await engineEval(page, `(e) => { const d = e.active().doc; e.select(Object.values(d.nodes).filter((n) => n.name === 'B' || n.name === 'C').map((n) => n.id)); }`);
  await command(page, 'object.group');
  await engineEval(page, '(e) => e.select([])');

  // Y: Magic Wand. Clicking A selects B too (inside the group), not C
  await page.mouse.move(5, 5);
  await page.keyboard.press('y');
  await expect.poll(() => engineEval<string>(page, '(e) => e.state.tool')).toBe('vectorWand');
  await clickWorld(page, 60, 100);
  expect(await sel(page)).toEqual(['A', 'B']);
  // Shift adds C; Alt takes away everything matching the clicked object (B also matches A: both go)
  await clickWorld(page, 320, 100, { modifiers: ['Shift'] });
  expect(await sel(page)).toEqual(['A', 'B', 'C']);
  await clickWorld(page, 190, 100, { modifiers: ['Alt'] });
  expect(await sel(page)).toEqual(['C']);
  // tolerance 0 in the options bar: B no longer matches A
  const tol = page.getByTestId('vw-fill-tol');
  await tol.fill('0');
  await tol.press('Enter');
  await clickWorld(page, 60, 100);
  expect(await sel(page)).toEqual(['A']);
  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).include('[data-testid="optionsbar"]').analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);

  // Group Selection: the object inside the group, then the group
  await tool(page, 'groupSelect');
  await clickWorld(page, 190, 100);
  expect(await sel(page)).toEqual(['B']);
  await clickWorld(page, 190, 100);
  expect(await engineEval<string[]>(page, '(e) => e.active().selection.map((id) => e.active().doc.nodes[id].type)')).toEqual(['group']);
  // the toolbar shows Group Selection in the Direct Selection slot
  await expect(page.getByTestId('tool-groupSelect')).toBeVisible();

  // Q: Lasso around A's two left corners selects those anchors; the arrow key moves only them; one undo puts them back
  await page.mouse.move(5, 5);
  await page.keyboard.press('q');
  await expect.poll(() => engineEval<string>(page, '(e) => e.state.tool')).toBe('vectorLasso');
  await lasso(page, [[10, 50], [40, 50], [40, 150], [10, 150]]);
  expect(await sel(page)).toEqual(['A']);
  expect((await pathEdit(page))?.points).toHaveLength(2);
  const before = await xsOf(page, 'A');
  await page.keyboard.press('ArrowRight');
  const after = await xsOf(page, 'A');
  expect(after.map((x, i) => x - before[i]).sort()).toEqual([0, 0, 1, 1]);
  await page.keyboard.press(`${mod}+z`);
  expect(await xsOf(page, 'A')).toEqual(before);
  // a lasso over A and B: both selected as objects; clicking empty canvas deselects
  await lasso(page, [[10, 50], [200, 50], [200, 70], [10, 70]]);
  expect(await sel(page)).toEqual(['A', 'B']);
  expect(await pathEdit(page)).toBeNull();
  await clickWorld(page, 200, 250);
  expect(await sel(page)).toEqual([]);
});
