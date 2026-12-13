/**
 * The desktop-editor shell around the canvas: Properties with nothing
 * selected (rulers, guides, snapping, preferences, quick actions), Quick
 * Actions for a selection, the grouped right-click menu with Transform and
 * Arrange submenus, and the artboard navigator in the status bar. Every
 * control is checked by what it changes in the editor or the document.
 */
import { test, expect } from '@playwright/test';
import { command, doc, dragWorld, engineEval, freshApp, newDocument, nodesOfType, tool, toScreen } from './helpers';

type View = { rulers: boolean; grid: boolean; guides: boolean; guidesLocked: boolean; snap: { enabled: boolean; grid: boolean }; keyIncrement?: number; previewBounds?: boolean; scaleStrokes?: boolean; scaleCorners?: boolean; transparencyGrid?: boolean };
const view = (page: import('@playwright/test').Page) => engineEval<View>(page, '(e) => e.state.view');

test.describe('Desktop editor shell', () => {
  test('Properties with nothing selected: rulers, grid, guides, snapping, preferences and quick actions', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Shell');
    await page.getByTestId('workspace-select').selectOption('vector');
    const panel = page.getByTestId('panel-properties');
    await expect(panel).toBeVisible();

    const before = await view(page);
    await panel.getByTestId('props-rulers').click();
    expect((await view(page)).rulers).toBe(!before.rulers);
    await panel.getByTestId('props-grid').click();
    expect((await view(page)).grid).toBe(!before.grid);
    await panel.getByTestId('props-lock-guides').click();
    expect((await view(page)).guidesLocked).toBe(!before.guidesLocked);
    // showing the grid also turns on snapping to it (as View ▸ Show Grid does); the snap toggle turns it off again
    const snapGrid = (await view(page)).snap.grid;
    await panel.getByTestId('props-snap-grid').click();
    expect((await view(page)).snap.grid).toBe(!snapGrid);
    await expect(panel.getByTestId('props-snap-grid')).toHaveAttribute('aria-pressed', String(!snapGrid));
    // the same setting as the View menu: the menu item shows the new state
    await page.getByTestId('menu-view').click();
    await expect(page.getByTestId('cmd-view.grid')).toHaveAttribute('aria-checked', String(!before.grid));
    await page.keyboard.press('Escape');

    // keyboard increment in document units (px here)
    const inc = panel.getByTestId('props-key-increment');
    await inc.fill('4');
    await inc.press('Enter');
    expect((await view(page)).keyIncrement).toBe(4);
    await panel.getByTestId('props-preview-bounds').click();
    expect((await view(page)).previewBounds).toBe(true);
    // the transparency grid toggle (View ▸ Show Transparency Grid)
    const tg = !!(await view(page)).transparencyGrid;
    await panel.getByTestId('props-transparency-grid').click();
    expect(!!(await view(page)).transparencyGrid).toBe(!tg);
    // Scale Corners and Scale Strokes & Effects are off (as in the design) until turned on
    await expect(panel.getByTestId('props-scale-corners')).not.toBeChecked();
    await panel.getByTestId('props-scale-corners').click();
    expect((await view(page)).scaleCorners).toBe(true);

    // quick actions open the real dialogs and tools
    await panel.getByTestId('props-doc-setup').click();
    await expect(page.getByTestId('docsetup-ok')).toBeVisible();
    await page.keyboard.press('Escape');
    await panel.getByTestId('props-preferences').click();
    await expect(page.getByTestId('prefs-key-increment')).toBeVisible();
    await page.keyboard.press('Escape');
    await panel.getByTestId('props-edit-artboards').click();
    expect(await engineEval<string>(page, '(e) => e.state.tool')).toBe('artboard');

    // a new guide (View ▸ Guides ▸ New Guides) is a document change
    const guides0 = await engineEval<number>(page, '(e) => e.active().doc.guides.length');
    await tool(page, 'select');
    await command(page, 'view.newGuides');
    await expect(page.getByTestId('dialog-new-guides')).toBeVisible();
    await page.getByTestId('guides-ok').click();
    await expect.poll(async () => await engineEval<number>(page, '(e) => e.active().doc.guides.length')).toBeGreaterThan(guides0);
  });

  test('Quick Actions follow the selection: Group, then Ungroup; Arrange from the right-click submenu', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Shell');
    await page.getByTestId('workspace-select').selectOption('vector');
    await tool(page, 'rect');
    await dragWorld(page, 40, 40, 140, 120);
    await dragWorld(page, 100, 80, 220, 180);
    await tool(page, 'select');
    await command(page, 'select.allObjects');
    const panel = page.getByTestId('panel-properties');
    await expect(panel.getByTestId('props-quick-actions')).toBeVisible();
    const groups = async () => nodesOfType(await doc(page), 'group').filter((g) => g.parent !== null).length;
    await panel.getByTestId('qa-object.group').click();
    expect(await groups()).toBe(1);
    await expect(panel.getByTestId('qa-object.ungroup')).toBeVisible();
    await panel.getByTestId('qa-object.ungroup').click();
    expect(await groups()).toBe(0);

    // right-click on the front rectangle: Arrange ▸ Send to Back
    const ids = await engineEval<string[]>(page, '(e) => e.active().doc.nodes[e.active().doc.rootId].children');
    const front = ids[ids.length - 1];
    await engineEval(page, `(e) => e.select(['${front}'])`);
    const p = await toScreen(page, 200, 160);
    await page.mouse.click(p.x, p.y, { button: 'right' });
    const menu = page.getByTestId('context-menu');
    await expect(menu).toBeVisible();
    await expect(menu.getByTestId('ctx-edit.undo')).toBeVisible();
    await menu.getByTestId('ctx-sub-menu.arrange').hover();
    await menu.getByTestId('ctx-object.back').click();
    await expect(menu).toBeHidden();
    // stacking order is the root's children, back to front
    const order = await engineEval<string[]>(page, '(e) => e.active().doc.nodes[e.active().doc.rootId].children');
    expect(order[0]).toBe(front);

    // the Transform submenu opens the Move dialog
    await page.mouse.click(p.x, p.y, { button: 'right' });
    await menu.getByTestId('ctx-sub-menu.transform').hover();
    await menu.getByTestId('ctx-object.transform.move').click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
  });

  test('right-click with nothing selected shows view items; the keyboard moves through it and Escape closes it', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Shell');
    await command(page, 'select.deselect');
    const p = await toScreen(page, 380, 20);
    const rulers = (await view(page)).rulers;
    await page.mouse.click(p.x, p.y, { button: 'right' });
    const menu = page.getByTestId('context-menu');
    await expect(menu.getByTestId('ctx-view.rulers')).toBeVisible();
    await expect(menu.getByTestId('ctx-edit.cut')).toHaveCount(0);
    // the menu stays inside the window
    const box = (await menu.boundingBox())!;
    const vp = page.viewportSize()!;
    expect(box.x + box.width).toBeLessThanOrEqual(vp.width);
    expect(box.y + box.height).toBeLessThanOrEqual(vp.height);
    await menu.getByTestId('ctx-view.rulers').click();
    expect((await view(page)).rulers).toBe(!rulers);
    await page.mouse.click(p.x, p.y, { button: 'right' });
    await expect(menu).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await expect(menu.locator(':focus')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
  });

  test('status bar artboard navigator: next, previous, last, first and pick from the list', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Shell');
    await command(page, 'object.artboard.new');
    await command(page, 'object.artboard.new');
    const abs = await engineEval<string[]>(page, '(e) => e.active().doc.artboards.map((a) => a.id)');
    expect(abs).toHaveLength(3);
    const active = () => engineEval<string>(page, '(e) => e.active().artboardId');
    await page.getByTestId('ab-first').click();
    expect(await active()).toBe(abs[0]);
    await expect(page.getByTestId('ab-prev')).toBeDisabled();
    await page.getByTestId('ab-next').click();
    expect(await active()).toBe(abs[1]);
    await page.getByTestId('ab-last').click();
    expect(await active()).toBe(abs[2]);
    await expect(page.getByTestId('ab-next')).toBeDisabled();
    await page.getByTestId('ab-prev').click();
    expect(await active()).toBe(abs[1]);
    await page.getByTestId('ab-select').selectOption(abs[0]);
    expect(await active()).toBe(abs[0]);
    // the chosen artboard is fitted in the window: centred across, and down the room between the fit
    // margins (20 px under the tabs, 7.9 px over the status bar, as in the owner's design)
    const ab = await engineEval<{ x: number; y: number; width: number; height: number }>(page, `(e) => e.active().doc.artboards[0]`);
    const c = await toScreen(page, ab.x + ab.width / 2, ab.y + ab.height / 2);
    const vb = (await page.getByTestId('viewport').boundingBox())!;
    expect(Math.abs(c.x - (vb.x + vb.width / 2))).toBeLessThan(2);
    expect(Math.abs(c.y - (vb.y + 20 + (vb.height - 20 - 7.9) / 2))).toBeLessThan(2);
  });

  test('icon-strip flyout closes on a press elsewhere and on Esc; at phone width nothing runs under the status bar (the dock is icons)', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Shell');
    await page.getByTestId('workspace-select').selectOption('vector');
    await page.getByTestId('strip-swatches').click();
    await expect(page.getByTestId('strip-flyout')).toBeVisible();
    // a press on the canvas closes it (and the tool still gets the press)
    // (bottom-left of the artboard: the flyout covers the canvas's right side)
    const p = await toScreen(page, 20, 280);
    await page.mouse.click(p.x, p.y);
    await expect(page.getByTestId('strip-flyout')).toHaveCount(0);
    await page.getByTestId('strip-align').click();
    await expect(page.getByTestId('strip-flyout')).toBeVisible();
    await page.getByTestId('viewport').focus();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('strip-flyout')).toHaveCount(0);

    await page.setViewportSize({ width: 375, height: 812 });
    // the dock turns into icons once the narrow-window query reports the new width
    await expect(page.getByTestId('dock')).toHaveCount(0);
    const m = await page.evaluate(() => {
      const r = (s: string) => document.querySelector(s)!.getBoundingClientRect();
      // at phone width the dock is shown as icons on the right (no expanded dock)
      return { scroll: document.documentElement.scrollHeight, h: window.innerHeight, dock: !!document.querySelector('aside.dock'), strip: r('.panel-strip').bottom, stripLeft: r('.panel-strip').left, statusRight: r('.statusbar').right, statusBottom: r('.statusbar').bottom };
    });
    expect(m.scroll).toBeLessThanOrEqual(m.h);
    expect(m.dock).toBe(false);
    // the status bar runs under the canvas only; the icons are beside it, down to the window's bottom edge
    expect(m.strip).toBeLessThanOrEqual(m.h + 0.5);
    expect(m.statusRight).toBeLessThanOrEqual(m.stripLeft + 0.5);
    expect(m.statusBottom).toBeLessThanOrEqual(m.h + 0.5);
  });
});
