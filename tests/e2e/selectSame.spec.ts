import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, tool, clickWorld, dragWorld, doc, nodesOfType, engineEval, toScreen, mod, sample } from './helpers';

/** Select ▸ Same, Reselect and View ▸ Outline (takeover §2.3 menus, §14 view) — through menus, keys and real viewport pixels. */

const RED = { r: 220, g: 30, b: 30, a: 1 };
const BLUE = { r: 30, g: 30, b: 220, a: 1 };
const selectedNames = async (page: Page) => (await engineEval<string[]>(page, '(e) => e.active().selection.map((id) => e.active().doc.nodes[id].name)')).sort();
/** RGBA of the editor's main canvas under a world point (what the user sees) */
async function screenPixel(page: Page, wx: number, wy: number): Promise<number[]> {
  const p = await toScreen(page, wx, wy);
  return page.evaluate(([x, y]) => {
    const c = document.querySelector<HTMLCanvasElement>('.canvas-main')!;
    const r = c.getBoundingClientRect();
    const k = c.width / r.width;
    return Array.from(c.getContext('2d')!.getImageData(Math.floor((x - r.left) * k), Math.floor((y - r.top) * k), 1, 1).data);
  }, [p.x, p.y]);
}
const isRed = (px: number[]) => px[0] > 180 && px[1] < 80 && px[2] < 80;
const isWhite = (px: number[]) => px[0] > 240 && px[1] > 240 && px[2] > 240;
/** a one-pixel line may be antialiased across two pixels (about 50 % grey each) */
const isDark = (px: number[]) => px[0] < 160 && px[1] < 160 && px[2] < 160;

async function openSame(page: Page, kind: string) {
  await page.getByTestId('menu-select').click();
  await page.locator('.menu-sub', { has: page.getByTestId(`cmd-select.same.${kind}`) }).locator('.has-sub').hover();
  await page.getByTestId(`cmd-select.same.${kind}`).click();
}

test.describe('Select Same and Outline view', () => {
  test.beforeEach(async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Same');
    await engineEval(page, `(e) => e.store.set({ fill: ${JSON.stringify(RED)}, stroke: null })`);
    await tool(page, 'rect');
    await dragWorld(page, 20, 20, 80, 80);
    await dragWorld(page, 120, 20, 180, 80);
    await engineEval(page, `(e) => e.store.set({ fill: ${JSON.stringify(BLUE)} })`);
    await dragWorld(page, 220, 20, 280, 80);
    await dragWorld(page, 20, 150, 80, 210);
    // name them in drawing order so assertions read clearly
    await engineEval(page, `(e) => { const s = e.active(); const ps = Object.values(s.doc.nodes).filter((n) => n.type === 'path'); s.execute('rename', (d) => { let out = d; ps.forEach((p, i) => { out = { ...out, nodes: { ...out.nodes, [p.id]: { ...out.nodes[p.id], name: ['R1', 'R2', 'B1', 'B2'][i] } } }; }); return out; }); }`);
    expect(nodesOfType(await doc(page), 'path')).toHaveLength(4);
    await tool(page, 'select');
  });

  test('Same ▸ Fill Color from the menu, then Reselect (Ctrl/⌘+6) for another colour', async ({ page }) => {
    await clickWorld(page, 50, 50);
    expect(await selectedNames(page)).toEqual(['R1']);
    await openSame(page, 'fillColor');
    expect(await selectedNames(page)).toEqual(['R1', 'R2']);
    await clickWorld(page, 250, 50);
    expect(await selectedNames(page)).toEqual(['B1']);
    await page.keyboard.press(`${mod}+6`);
    expect(await selectedNames(page)).toEqual(['B1', 'B2']);
    // the selection change is not an edit
    await expect(page.getByTestId('save-state')).not.toHaveClass(/dirty/);
  });

  test('Outline view (Ctrl/⌘+Y): hairlines on white, select by the path line only, back to Preview', async ({ page }) => {
    await page.getByTestId('viewport').click({ position: { x: 5, y: 5 } });
    await clickWorld(page, 330, 250); // empty: nothing selected
    await expect.poll(async () => isRed(await screenPixel(page, 50, 50))).toBe(true);
    await page.keyboard.press(`${mod}+Y`);
    await expect.poll(async () => isWhite(await screenPixel(page, 50, 50))).toBe(true); // no fill in Outline view
    // the rectangle's left edge is drawn as a dark line (look within ±2 world units of x = 20)
    const edge = await Promise.all([18, 19, 20, 21, 22].map((x) => screenPixel(page, x, 50)));
    expect(edge.some(isDark)).toBe(true);
    // only the view changes: the document still renders (and exports) with its fill
    expect(isRed(await sample(page, 50, 50))).toBe(true);
    // clicking inside the shape selects nothing; clicking its line selects it
    await clickWorld(page, 50, 50);
    expect(await selectedNames(page)).toEqual([]);
    await clickWorld(page, 20, 50);
    expect(await selectedNames(page)).toEqual(['R1']);
    // the View menu shows the check mark; the document itself is unchanged
    await page.getByTestId('menu-view').click();
    await expect(page.getByTestId('cmd-view.outline')).toHaveAttribute('aria-checked', 'true');
    await page.getByTestId('cmd-view.outline').click();
    await expect.poll(async () => isRed(await screenPixel(page, 50, 50))).toBe(true);
    expect(await engineEval<boolean>(page, '(e) => e.active().outlineView')).toBe(false);
  });
});
