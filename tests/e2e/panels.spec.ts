import { test, expect, type Page, type Locator } from '@playwright/test';
import { freshApp, newDocument, command, engineEval } from './helpers';

/** Panel system (UI-04 / UI-11): tabs, floating windows, panel menu, Window menu, persistence. */

type Layout = { dock: Array<{ tabs: string[]; active?: string }>; floating: Array<{ tabs: string[]; x: number; y: number; w: number; h: number }> };
const layout = (page: Page) => engineEval<Layout | null>(page, `(e) => e.state.layouts[e.state.workspace] ?? null`);
const dockOrder = async (page: Page) => (await layout(page))!.dock.map((g) => g.tabs.join('+'));

async function center(l: Locator) {
  const b = (await l.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}
/** press on `from`, move in steps (past the drag threshold) to the point, release */
async function dragTo(page: Page, from: Locator, to: { x: number; y: number }, ghost?: RegExp) {
  const a = await center(from);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(a.x + 10, a.y + 10, { steps: 3 });
  await page.mouse.move(to.x, to.y, { steps: 10 });
  if (ghost) await expect(page.getByTestId('panel-drag-ghost')).toHaveText(ghost);
  await page.mouse.up();
}
const header = (page: Page, id: string) => page.getByTestId(`panel-${id}`).locator('.panel-head').first();

/**
 * Essentials with four single panels docked and no icon strip (the panel
 * mechanics are the same whatever the workspace's default arrangement is).
 */
async function essentials(page: Page) {
  await freshApp(page);
  await newDocument(page, 400, 300, 'Panels');
  await page.getByTestId('workspace-select').selectOption('essentials');
  await engineEval(
    page,
    `(e) => e.store.set((s) => ({
      layouts: { ...s.layouts, essentials: { dock: ['properties', 'color', 'layers', 'history'].map((id) => ({ tabs: [id], active: id })), floating: [], strip: [] } },
      panels: { ...s.panels, ...Object.fromEntries(['properties', 'color', 'layers', 'history'].map((id) => [id, { collapsed: false, visible: true }])) },
    }))`,
  );
  await expect(page.getByTestId('panel-history')).toBeVisible();
}

test.describe('Panel system', () => {
  // every docked panel fits without scrolling the dock, so drags start and end on visible headers
  test.use({ viewport: { width: 1440, height: 1600 } });
  test('drag a panel onto another to make tabs, out onto the canvas to float it, move, resize, reload, dock back', async ({ page }) => {
    await essentials(page);
    // 1. history onto the Color header → one group with two tabs
    await dragTo(page, page.getByTestId('panel-grip-history'), await center(header(page, 'color')), /History|歷史/);
    const group = page.getByTestId('panel-group-color-history');
    await expect(group).toBeVisible();
    await expect(page.getByTestId('panel-tab-history')).toHaveAttribute('aria-selected', 'true');
    await expect(group.getByTestId('panel-history')).toBeVisible();
    await page.getByTestId('panel-tab-color').click();
    await expect(page.getByTestId('panel-tab-color')).toHaveAttribute('aria-selected', 'true');
    await expect(group.getByTestId('panel-color')).toBeVisible();
    expect(await dockOrder(page)).toEqual(['properties', 'color+history', 'layers']);

    // 2. the History tab out onto the canvas → a floating window
    const vp = await center(page.getByTestId('viewport'));
    await dragTo(page, page.getByTestId('panel-tab-history'), vp, /History|歷史/);
    const win = page.getByTestId('floating-0');
    await expect(win).toBeVisible();
    await expect(win.getByTestId('panel-history')).toBeVisible();
    expect(await dockOrder(page)).toEqual(['properties', 'color', 'layers']);
    const b0 = (await win.boundingBox())!;
    expect(Math.abs(b0.x - (vp.x - 24))).toBeLessThan(3);

    // 3. move by the title bar, resize from the corner
    const bar = await center(page.getByTestId('floating-bar-0'));
    await page.mouse.move(bar.x, bar.y);
    await page.mouse.down();
    await page.mouse.move(bar.x - 120, bar.y + 40, { steps: 6 });
    await page.mouse.up();
    const b1 = (await win.boundingBox())!;
    expect(Math.round(b1.x - b0.x)).toBe(-120);
    expect(Math.round(b1.y - b0.y)).toBe(40);
    const rz = await center(page.getByTestId('floating-resize-0'));
    await page.mouse.move(rz.x, rz.y);
    await page.mouse.down();
    await page.mouse.move(rz.x + 60, rz.y + 50, { steps: 6 });
    await page.mouse.up();
    const b2 = (await win.boundingBox())!;
    const why = JSON.stringify({ rz, b1, b2, floating: (await layout(page))?.floating });
    expect(Math.round(b2.width - b1.width), why).toBe(60);
    expect(Math.round(b2.height - b1.height), why).toBe(50);

    // 4. the layout is part of the preferences: survives a reload
    await page.waitForTimeout(400);
    await page.reload();
    await page.getByTestId('home-new').click();
    await page.getByTestId('create-document').click();
    await expect(page.getByTestId('floating-0')).toBeVisible();
    const b3 = (await page.getByTestId('floating-0').boundingBox())!;
    expect([Math.round(b3.x), Math.round(b3.y), Math.round(b3.width), Math.round(b3.height)]).toEqual([Math.round(b2.x), Math.round(b2.y), Math.round(b2.width), Math.round(b2.height)]);

    // 5. dock it back (appended to the dock, Layers stays pinned at the bottom)
    await page.getByTestId('floating-dock-0').click();
    await expect(page.getByTestId('floating-0')).toHaveCount(0);
    expect(await dockOrder(page)).toEqual(['properties', 'color', 'layers', 'history']);
    await expect(page.locator('.dock-bottom').getByTestId('panel-layers')).toBeVisible();

    // 6. reorder by dropping on the upper half of another panel; Escape cancels a drag
    const props = (await page.getByTestId('panel-properties').boundingBox())!;
    await dragTo(page, page.getByTestId('panel-grip-history'), { x: props.x + props.width / 2, y: props.y + Math.min(props.height / 2 - 4, 60) });
    expect(await dockOrder(page)).toEqual(['history', 'properties', 'color', 'layers']);
    const g = await center(page.getByTestId('panel-grip-color'));
    await page.mouse.move(g.x, g.y);
    await page.mouse.down();
    await page.mouse.move(vp.x, vp.y, { steps: 8 });
    await expect(page.getByTestId('panel-drag-ghost')).toBeVisible();
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect(page.getByTestId('panel-drag-ghost')).toHaveCount(0);
    expect(await dockOrder(page)).toEqual(['history', 'properties', 'color', 'layers']);
  });

  test('panel menu: float, dock, move, group, ungroup, close; Window menu shows and hides panels', async ({ page }) => {
    await essentials(page);
    const menu = async (id: string, item: string) => {
      await page.getByTestId(`panel-menu-${id}`).first().click();
      await page.getByTestId(`panel-menu-${item}`).click();
    };
    await menu('color', 'float');
    await expect(page.getByTestId('floating-0').getByTestId('panel-color')).toBeVisible();
    await menu('color', 'dock');
    await expect(page.getByTestId('floating-0')).toHaveCount(0);
    expect(await dockOrder(page)).toEqual(['properties', 'layers', 'history', 'color']);
    await menu('color', 'moveUp');
    expect(await dockOrder(page)).toEqual(['properties', 'layers', 'color', 'history']);
    await menu('properties', 'moveDown');
    expect(await dockOrder(page)).toEqual(['layers', 'properties', 'color', 'history']);
    await menu('history', 'groupWithAbove');
    expect(await dockOrder(page)).toEqual(['layers', 'properties', 'color+history']);
    await expect(page.getByTestId('panel-group-color-history')).toBeVisible();
    await menu('history', 'ungroup');
    expect(await dockOrder(page)).toEqual(['layers', 'properties', 'color', 'history']);
    await menu('history', 'close');
    await expect(page.getByTestId('panel-history')).toHaveCount(0);

    // Window menu: checked state follows, and choosing it brings the panel back
    await page.getByTestId('menu-window').click();
    await expect(page.getByTestId('cmd-window.panel.history')).toHaveAttribute('aria-checked', 'false');
    await expect(page.getByTestId('cmd-window.panel.color')).toHaveAttribute('aria-checked', 'true');
    await page.getByTestId('cmd-window.panel.history').click();
    await expect(page.getByTestId('panel-history')).toBeVisible();
    // a panel this workspace does not show by default is added to the dock
    await expect(page.getByTestId('panel-align')).toHaveCount(0);
    await page.getByTestId('menu-window').click();
    await page.getByTestId('cmd-window.panel.align').click();
    await expect(page.getByTestId('panel-align')).toBeVisible();
    await page.getByTestId('menu-window').click();
    await expect(page.getByTestId('cmd-window.panel.align')).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('Escape');

    // Reset Workspace restores this workspace's default layout (Essentials, as in the owner's design: History
    // and Align are not among its thirteen icons; the Window menu brings them back)
    await command(page, 'window.resetPanels');
    expect(await layout(page)).toBeNull();
    await expect(page.getByTestId('panel-align')).toHaveCount(0);
    await expect(page.getByTestId('panel-history')).toHaveCount(0);
    await expect(page.getByTestId('strip-history')).toHaveCount(0);
    await expect(page.getByTestId('strip-align')).toHaveCount(0);
    await expect(page.getByTestId('strip-layers')).toBeVisible();
    await expect(page.getByTestId('strip-color')).toBeVisible();
  });

  test('Illustrator preset: F7 toggles Layers, Shift+F7 shows Align', async ({ page }) => {
    await essentials(page);
    await engineEval(page, `(e) => e.store.set({ keymap: { preset: 'illustrator', overrides: {} } })`);
    await page.getByTestId('viewport').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('F7');
    await expect(page.getByTestId('panel-layers')).toHaveCount(0);
    await page.keyboard.press('F7');
    await expect(page.getByTestId('panel-layers')).toBeVisible();
    await page.keyboard.press('Shift+F7');
    await expect(page.getByTestId('panel-align')).toBeVisible();
  });
});
