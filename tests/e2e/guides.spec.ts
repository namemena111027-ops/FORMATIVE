import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, tool, clickWorld, dragWorld, engineEval, sample, doc, nodesOfType, toScreen, mod } from './helpers';

/**
 * Guides (takeover §14): a ruler guide is chosen with the Selection tool,
 * moved, nudged, deleted (Delete, or dropped on a ruler); Lock Guides stops
 * that; View ▸ Make Guides turns a path into a guide and Release Guides
 * gives it back. Checked in the document, through undo and on the overlay.
 */

type G = { id: string; axis: string; position?: number };
const guides = (page: Page) => engineEval<G[]>(page, '(e) => e.active().doc.guides.map((g) => ({ id: g.id, axis: g.axis, position: g.position }))');
const chosen = (page: Page) => engineEval<string | null>(page, '(e) => e.active().selectedGuide');
const steps = (page: Page) => engineEval<number>(page, '(e) => e.active().history.entries().past.length');

/** overlay pixels (guides are drawn there) within ±2 device px of a world point */
const overlayNear = (page: Page, x: number, y: number) =>
  page.evaluate(([wx, wy]) => {
    const f = (window as unknown as { __formative: { engine: { active(): { worldToScreen(p: { x: number; y: number }): { x: number; y: number } } } } }).__formative;
    const p = f.engine.active().worldToScreen({ x: wx, y: wy });
    const c = document.querySelector('.canvas-overlay') as HTMLCanvasElement;
    const k = c.width / c.clientWidth;
    const d = c.getContext('2d')!.getImageData(Math.round(p.x * k) - 2, Math.round(p.y * k) - 2, 5, 5).data;
    const out: number[][] = [];
    for (let i = 0; i < d.length; i += 4) out.push([d[i], d[i + 1], d[i + 2], d[i + 3]]);
    return out;
  }, [x, y]);
/** the chosen guide colour (#0070d0) is drawn there */
const chosenColourAt = async (page: Page, x: number, y: number) => (await overlayNear(page, x, y)).some(([r, g, b, a]) => a > 200 && r < 40 && g > 80 && g < 150 && b > 170);
/** any guide colour (cyan or the chosen blue) is drawn there */
const guideAt = async (page: Page, x: number, y: number) => (await overlayNear(page, x, y)).some(([r, , b, a]) => a > 50 && r < 60 && b > 170);

async function viewMenu(page: Page, id: string) {
  await page.getByTestId('menu-view').click();
  await page.getByTestId(`cmd-${id}`).click();
}

test('guides: choose, move, nudge and delete with the Selection tool; Lock Guides; Make and Release Guides', async ({ page }) => {
  test.setTimeout(120_000);
  await freshApp(page);
  await newDocument(page, 400, 300, 'Guides');
  // rulers start hidden (View ▸ Rulers, Ctrl+R shows them)
  await page.keyboard.press(`${mod}+r`);
  await expect(page.locator('.ruler-y')).toBeVisible();

  // a vertical guide dragged out of the left ruler to x ≈ 60
  const rb = (await page.locator('.ruler-y').boundingBox())!;
  const target = await toScreen(page, 60, 150);
  await page.mouse.move(rb.x + rb.width / 2, target.y);
  await page.mouse.down();
  await page.mouse.move(target.x, target.y, { steps: 6 });
  await page.mouse.up();
  let gs = await guides(page);
  expect(gs).toHaveLength(1);
  expect(gs[0].axis).toBe('x');
  const x0 = gs[0].position!;
  expect(Math.abs(x0 - 60)).toBeLessThan(1.5);

  // Selection tool: a click on the guide (no object there) chooses it — drawn darker
  await tool(page, 'select');
  await clickWorld(page, x0, 200);
  await expect.poll(() => chosen(page)).toBe(gs[0].id);
  await expect.poll(() => chosenColourAt(page, x0, 250)).toBe(true);

  // a drag moves it (one undo step)
  const n0 = await steps(page);
  await dragWorld(page, x0, 200, 100, 215);
  gs = await guides(page);
  expect(Math.abs(gs[0].position! - 100)).toBeLessThanOrEqual(1.5);
  expect(await steps(page)).toBe(n0 + 1);
  await expect.poll(() => guideAt(page, gs[0].position!, 250)).toBe(true);
  expect(await guideAt(page, x0, 250)).toBe(false);

  // Shift+→ nudges it by 10; Delete removes it; undo brings it back
  const x1 = gs[0].position!;
  await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(async () => (await guides(page))[0]?.position).toBe(x1 + 10);
  await page.keyboard.press('Delete');
  await expect.poll(() => guides(page)).toEqual([]);
  await page.keyboard.press(`${mod}+z`);
  await expect.poll(async () => (await guides(page))[0]?.position).toBe(x1 + 10);

  // View ▸ Lock Guides: a click no longer chooses it and a drag does not move it
  await viewMenu(page, 'view.lockGuides');
  await expect.poll(() => engineEval<boolean>(page, '(e) => e.state.view.guidesLocked')).toBe(true);
  await clickWorld(page, 300, 280); // empty canvas: nothing chosen
  await dragWorld(page, x1 + 10, 200, 200, 200);
  expect(await chosen(page)).toBeNull();
  expect((await guides(page))[0].position).toBe(x1 + 10);
  // Ctrl/⌘+Alt+; unlocks
  await page.keyboard.press(`${mod}+Alt+;`);
  await expect.poll(() => engineEval<boolean>(page, '(e) => e.state.view.guidesLocked')).toBe(false);

  // dropped on the left ruler, the guide is deleted
  const g = await toScreen(page, x1 + 10, 200);
  await page.mouse.move(g.x, g.y);
  await page.mouse.down();
  await page.mouse.move(rb.x + rb.width / 2, g.y, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => guides(page)).toEqual([]);

  // View ▸ Make Guides: a rectangle becomes a guide of the same outline …
  await tool(page, 'rect');
  await dragWorld(page, 150, 100, 250, 180);
  await tool(page, 'select');
  const before = nodesOfType(await doc(page), 'path');
  expect(before).toHaveLength(1);
  // paint it a colour the paper is not
  await engineEval(page, `(e) => { const s = e.active(); const n = s.doc.nodes['${before[0].id}']; s.execute('k', (d) => ({ ...d, nodes: { ...d.nodes, [n.id]: { ...n, fills: n.fills.map((f) => ({ ...f, paint: { type: 'solid', color: { r: 200, g: 40, b: 40, a: 1 } } })), rev: n.rev + 1 } } })); }`);
  const paper = await sample(page, 350, 250);
  await expect.poll(() => sample(page, 200, 140)).not.toEqual(paper);
  await viewMenu(page, 'view.makeGuides');
  await expect.poll(async () => nodesOfType(await doc(page), 'path').length).toBe(0);
  gs = await guides(page);
  expect(gs.map((x) => x.axis)).toEqual(['path']);
  await expect.poll(() => sample(page, 200, 140)).toEqual(paper); // its paint is gone from the artwork
  await expect.poll(() => guideAt(page, 250, 140)).toBe(true); // its outline is a guide

  // … and View ▸ Release Guides gives the path back, selected
  await viewMenu(page, 'view.releaseGuides');
  await expect.poll(async () => nodesOfType(await doc(page), 'path').length).toBe(1);
  expect(await guides(page)).toEqual([]);
  const after = nodesOfType(await doc(page), 'path')[0];
  expect(await engineEval<string[]>(page, '(e) => e.active().selection')).toEqual([after.id]);
  await expect.poll(() => sample(page, 200, 140)).not.toEqual(paper);
});
