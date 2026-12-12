import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, tool, dragWorld, engineEval, sample, doc, nodesOfType, mod } from './helpers';

/**
 * Layer ▸ Release to Layers (takeover §12.1) through the menu bar: a group of
 * a yellow square and a cyan square set to Multiply; Sequence keeps the
 * drawing exactly (the new groups pass through, so Multiply still darkens
 * the yellow beneath); Build adds a copy of the lower square under the upper
 * one; undo; the items are disabled without a group.
 */

const steps = (page: Page) => engineEval<number>(page, '(e) => e.active().history.entries().past.length');
const children = (page: Page, id: string) => engineEval<string[]>(page, `(e) => e.active().doc.nodes['${id}'].children`);
// Object ▸ Layer ▸ … (Illustrator has no Layer menu: FORMATIVE's layer commands are a submenu of Object)
async function openLayerSubmenu(page: Page) {
  await page.getByTestId('menu-object').click();
  await page.getByTestId('submenu-menu.layer').hover();
}
async function layerMenu(page: Page, id: string) {
  await openLayerSubmenu(page);
  await page.getByTestId(`cmd-${id}`).click();
}

test('Release to Layers: Sequence keeps the drawing, Build adds copies below, undo; disabled without a group', async ({ page }) => {
  await freshApp(page);
  await newDocument(page, 400, 300, 'Release');
  await tool(page, 'rect');
  await dragWorld(page, 40, 40, 160, 160);
  await dragWorld(page, 100, 100, 220, 220);
  await tool(page, 'select');
  const [a, b] = nodesOfType(await doc(page), 'path').map((n) => n.id);
  await engineEval(page, `(e) => { const s = e.active(); s.execute('k', (d) => { const fill = (r, g, b) => [{ id: 'f' + r, enabled: true, opacity: 1, paint: { type: 'solid', color: { r, g, b, a: 1 } } }]; const A = d.nodes['${a}'], B = d.nodes['${b}']; return { ...d, nodes: { ...d.nodes, [A.id]: { ...A, fills: fill(240, 220, 0), strokes: [], rev: A.rev + 1 }, [B.id]: { ...B, fills: fill(0, 200, 240), strokes: [], blendMode: 'multiply', rev: B.rev + 1 } } }; }); }`);
  await page.keyboard.press(`${mod}+a`);
  await page.keyboard.press(`${mod}+g`);
  const g = await engineEval<string>(page, '(e) => e.active().selection[0]');
  expect(await children(page, g)).toEqual([a, b]);
  const overlap = await sample(page, 130, 130);
  expect(overlap[0]).toBeLessThan(40); // Multiply: yellow × cyan is green
  expect(overlap[1]).toBeGreaterThan(140);
  const yellow = await sample(page, 60, 60);

  // Sequence: two groups, one object each, one undo step; the drawing is unchanged
  const n0 = await steps(page);
  await layerMenu(page, 'layer.release.sequence');
  const groups = await children(page, g);
  expect(groups).toHaveLength(2);
  expect(await children(page, groups[0])).toEqual([a]);
  expect(await children(page, groups[1])).toEqual([b]);
  expect(await engineEval<string[]>(page, `(e) => ${JSON.stringify(groups)}.map((id) => e.active().doc.nodes[id].name)`)).toEqual(['Layer 1', 'Layer 2']);
  expect(await engineEval<string[]>(page, '(e) => e.active().selection')).toEqual(groups);
  expect(await steps(page)).toBe(n0 + 1);
  await expect.poll(() => sample(page, 130, 130)).toEqual(overlap);
  expect(await sample(page, 60, 60)).toEqual(yellow);

  // undo, then Build: the second group holds a copy of the yellow square under the cyan one
  await page.keyboard.press(`${mod}+z`);
  expect(await children(page, g)).toEqual([a, b]);
  await engineEval(page, `(e) => e.select(['${g}'])`);
  await layerMenu(page, 'layer.release.build');
  const built = await children(page, g);
  expect(await children(page, built[0])).toEqual([a]);
  const second = await children(page, built[1]);
  expect(second).toHaveLength(2);
  expect(second[1]).toBe(b);
  expect(second[0]).not.toBe(a);
  expect(nodesOfType(await doc(page), 'path')).toHaveLength(3);
  await expect.poll(() => sample(page, 130, 130)).toEqual(overlap);

  // without a group selected the items are unavailable
  await engineEval(page, `(e) => e.select(['${a}'])`);
  await openLayerSubmenu(page);
  await expect(page.getByTestId('cmd-layer.release.sequence')).toBeDisabled();
  await expect(page.getByTestId('cmd-layer.release.build')).toBeDisabled();
  await page.keyboard.press('Escape');
});
