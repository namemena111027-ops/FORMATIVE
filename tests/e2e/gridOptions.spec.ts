import { test, expect } from '@playwright/test';
import { freshApp, newDocument, engineEval, tool, dragWorld, doc, nodesOfType, mod } from './helpers';

test('Grid Options from Properties: spacing and subdivisions are saved, drawn and snapped to; one undo step', async ({ page }) => {
  await freshApp(page);
  await newDocument(page, 400, 300, 'Grid');
  const props = page.getByTestId('dock').getByTestId('properties-panel');
  await props.getByTestId('props-grid-options').click();
  const dlg = page.getByTestId('dialog-grid-options');
  await expect(dlg).toBeVisible();
  await dlg.getByTestId('grid-size').fill('50');
  await dlg.getByTestId('grid-size').press('Tab');
  await dlg.getByTestId('grid-subdivisions').fill('5');
  await dlg.getByTestId('grid-subdivisions').press('Tab');
  await expect(dlg.getByTestId('grid-step')).toContainText('10');
  await dlg.getByTestId('grid-ok').click();
  await expect(dlg).toHaveCount(0);
  expect(await engineEval(page, '(e) => e.active().doc.grid')).toEqual({ size: 50, subdivisions: 5 });
  const view = await engineEval<{ grid: boolean; snap: { grid: boolean } }>(page, '(e) => e.state.view');
  expect(view.grid).toBe(true);
  expect(view.snap.grid).toBe(true);

  // only the grid to snap to: a rectangle drawn near 10-px steps lands on them
  await engineEval(page, `(e) => e.store.set((s) => ({ view: { ...s.view, snap: { ...s.view.snap, enabled: true, grid: true, guides: false, objects: false, artboards: false, points: false } } }))`);
  await tool(page, 'rect');
  await dragWorld(page, 61, 79, 139, 151);
  const r = nodesOfType(await doc(page), 'path')[0];
  const b = await engineEval<{ x: number; y: number; width: number; height: number }>(page, `(e) => {
    const n = e.active().doc.nodes['${r.id}'];
    const t = n.transform;
    const pts = n.geometry.subpaths[0].points;
    const xs = pts.map((p) => t[0] * p.x + t[2] * p.y + t[4]), ys = pts.map((p) => t[1] * p.x + t[3] * p.y + t[5]);
    return { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
  }`);
  for (const v of [b.x, b.y, b.x + b.width, b.y + b.height]) expect(Math.abs(v - Math.round(v / 10) * 10)).toBeLessThan(1e-6);

  // undo the rectangle, then the grid options
  await page.keyboard.press(`${mod}+z`);
  await page.keyboard.press(`${mod}+z`);
  expect(await engineEval(page, '(e) => e.active().doc.grid')).toEqual({ size: 20, subdivisions: 4 });
});
