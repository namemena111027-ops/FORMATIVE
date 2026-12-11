import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { freshApp, newDocument, tool, dragWorld, engineEval, sample, command } from './helpers';

/**
 * Workspace default layouts (phase-1 plan item 3): Vector puts Properties,
 * Appearance, Swatches and Layers in front; Raster puts Brush, Adjustments,
 * Color and Layers in front; Hybrid has both sets with Layers first. Each
 * workspace keeps its own customisations (layout, collapsed and closed
 * panels) when switching and after a reload. The Adjustments panel adds
 * adjustment layers and edits the selected one.
 */

const workspace = (page: Page, w: string) => page.getByTestId('workspace-select').selectOption(w);
const panel = (page: Page, id: string) => page.getByTestId(`panel-${id}`);
const tab = (page: Page, id: string) => page.getByTestId(`panel-tab-${id}`);
const steps = (page: Page) => engineEval<number>(page, '(e) => e.active().history.entries().past.length');
const near = (a: number[], b: number[], tol = 2) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= tol);

async function start(page: Page) {
  await freshApp(page);
  await newDocument(page, 400, 300, 'Layouts');
}

test.describe('Workspace default layouts', () => {
  test.use({ viewport: { width: 1440, height: 1000 } });

  test('Vector, Raster and Hybrid open with their own panels in front', async ({ page }) => {
    await start(page);

    await workspace(page, 'vector');
    for (const id of ['properties', 'appearance', 'swatches', 'layers']) await expect(panel(page, id), id).toBeVisible();
    for (const id of ['align', 'artboards', 'graphicStyles', 'effects', 'color', 'symbols']) await expect(tab(page, id), id).toHaveAttribute('aria-selected', 'false');
    await expect(page.locator('.dock-bottom').getByTestId('panel-layers')).toBeVisible();
    await expect(panel(page, 'brush')).toHaveCount(0);
    await expect(panel(page, 'adjustments')).toHaveCount(0);

    await workspace(page, 'raster');
    for (const id of ['brush', 'adjustments', 'color', 'layers']) await expect(panel(page, id), id).toBeVisible();
    for (const id of ['properties', 'effects', 'swatches']) await expect(tab(page, id), id).toHaveAttribute('aria-selected', 'false');
    await expect(page.getByTestId('adjustments-panel')).toBeVisible();
    await expect(panel(page, 'appearance')).toHaveCount(0);

    await workspace(page, 'hybrid');
    await expect(page.locator('.dock-top').getByTestId('panel-layers')).toBeVisible();
    for (const id of ['properties', 'appearance', 'swatches', 'brush', 'adjustments', 'color']) await expect(panel(page, id), id).toBeVisible();
    const y = async (id: string) => (await panel(page, id).boundingBox())!.y;
    expect(await y('layers')).toBeLessThan(await y('properties'));
    expect(await y('appearance')).toBeLessThan(await y('brush'));

    // no horizontal overflow in the dock with the tabbed groups
    await workspace(page, 'vector');
    const overflow = await page.getByTestId('dock').evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test('each workspace keeps its own customisations when switching and after a reload; Reset Workspace resets only the current one', async ({ page }) => {
    await start(page);
    await workspace(page, 'vector');
    // Vector: bring Align to the front of its group, collapse the Swatches group
    await tab(page, 'align').click();
    await expect(tab(page, 'align')).toHaveAttribute('aria-selected', 'true');
    await expect(panel(page, 'align')).toBeVisible();
    const swatchGroup = page.getByTestId('panel-group-swatches-color-symbols');
    await swatchGroup.locator('.panel-toggle').click();
    await expect(swatchGroup.locator('.panel-toggle')).toHaveAttribute('aria-expanded', 'false');
    await expect(panel(page, 'swatches')).toHaveCount(0);

    // Raster starts from its own defaults; collapse its Brush group
    await workspace(page, 'raster');
    await expect(panel(page, 'brush')).toBeVisible();
    const brushGroup = page.getByTestId('panel-group-brush-properties');
    await brushGroup.locator('.panel-toggle').click();
    await expect(panel(page, 'brush')).toHaveCount(0);

    // back in Vector: both changes are still there
    await workspace(page, 'vector');
    await expect(tab(page, 'align')).toHaveAttribute('aria-selected', 'true');
    await expect(swatchGroup.locator('.panel-toggle')).toHaveAttribute('aria-expanded', 'false');
    await expect(panel(page, 'appearance')).toBeVisible();

    // saved with the preferences
    await page.waitForTimeout(400);
    await page.reload();
    await page.getByTestId('home-new').click();
    await page.getByTestId('create-document').click();
    await expect(page.getByTestId('workspace-select')).toHaveValue('vector');
    await expect(tab(page, 'align')).toHaveAttribute('aria-selected', 'true');
    await expect(swatchGroup.locator('.panel-toggle')).toHaveAttribute('aria-expanded', 'false');
    await workspace(page, 'raster');
    await expect(brushGroup.locator('.panel-toggle')).toHaveAttribute('aria-expanded', 'false');

    // Reset Workspace in Raster: Raster's defaults again, Vector untouched
    await command(page, 'window.resetPanels');
    await expect(panel(page, 'brush')).toBeVisible();
    await workspace(page, 'vector');
    await expect(tab(page, 'align')).toHaveAttribute('aria-selected', 'true');
    await expect(swatchGroup.locator('.panel-toggle')).toHaveAttribute('aria-expanded', 'false');
  });

  test('Adjustments panel: adds an adjustment layer in one undo step and edits the selected one', async ({ page }) => {
    await start(page);
    await workspace(page, 'raster');
    await engineEval(page, '(e) => e.setColors({ fill: { r: 200, g: 40, b: 60, a: 1 }, stroke: null })');
    await tool(page, 'rect');
    await dragWorld(page, 50, 50, 350, 250);
    await tool(page, 'select');
    const base = await sample(page, 200, 150);
    expect(near(base, [200, 40, 60, 255])).toBe(true);
    await expect(page.getByTestId('adjustments-panel')).toContainText(/adjustment layer|調整圖層/);

    // Invert: the pixels below invert; one undo step; the new layer is selected and shown in the panel
    const s0 = await steps(page);
    await page.getByTestId('adjustment-add-invert').click();
    await expect.poll(async () => near(await sample(page, 200, 150), [55, 215, 195, 255])).toBe(true);
    expect(await steps(page)).toBe(s0 + 1);
    await expect(page.getByTestId('adjustments-edit')).toContainText(/Invert|負片效果/);
    await expect(page.getByTestId('adjustment-add-invert')).toHaveClass(/current/);
    await command(page, 'edit.undo');
    await expect.poll(async () => near(await sample(page, 200, 150), base)).toBe(true);
    await expect(page.getByTestId('adjustments-edit')).toHaveCount(0);

    // Brightness/Contrast: brightness typed in the panel changes the pixels and the stored adjustment
    await page.getByTestId('adjustment-add-brightnessContrast').click();
    const field = page.getByTestId('adjustments-edit').getByTestId('adj-brightness');
    await field.fill('60');
    await field.press('Enter');
    const sum = (c: number[]) => c[0] + c[1] + c[2];
    await expect.poll(async () => sum(await sample(page, 200, 150))).toBeGreaterThan(sum(base) + 30);
    const adj = await engineEval<{ kind: string; brightness: number }>(page, '(e) => { const s = e.active(); return s.doc.nodes[s.selection[0]].adjustment; }');
    expect(adj).toMatchObject({ kind: 'brightnessContrast', brightness: 60 });

    const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).include('[data-testid="adjustments-panel"]').analyze();
    expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);
  });
});
