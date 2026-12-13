import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, tool, dragWorld, clickWorld, command, engineEval, mod, waitForApp } from './helpers';

/**
 * The first-run arrangement is a desktop illustration editor's: menu bar,
 * Control bar, document tabs over the canvas, the toolbar to the LEFT of the
 * canvas, the panels (icon strip and dock) to the RIGHT, the status bar under
 * the canvas (the panels run down beside it, as in the supplied design) — at
 * every desktop size and also on tablets and phones, where nothing is stacked
 * above or below the canvas.
 */

type Box = { x: number; y: number; w: number; h: number };
async function box(page: Page, sel: string): Promise<Box | null> {
  return page.evaluate((s) => {
    const e = document.querySelector(s);
    if (!e) return null;
    const r = e.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  }, sel);
}

async function start(page: Page) {
  await freshApp(page, { defaults: true });
  await newDocument(page, 800, 600, 'Layout');
}

/** toolbar left of the canvas, panels right of it, nothing between the canvas and the status bar */
async function expectDesktopArrangement(page: Page, opts: { dock: boolean }) {
  const tb = (await box(page, '[data-testid="toolbar"]'))!;
  const vp = (await box(page, '[data-testid="viewport"]'))!;
  const strip = (await box(page, '[data-testid="panel-strip"]'))!;
  const status = (await box(page, '[data-testid="statusbar"]'))!;
  const control = (await box(page, '.controlbar'))!;
  // the toolbar is a column beside the canvas, under the Control bar, not a row above the canvas
  expect(tb.x).toBe(0);
  expect(tb.h).toBeGreaterThan(tb.w);
  expect(tb.x + tb.w).toBeLessThanOrEqual(vp.x + 1);
  expect(tb.y).toBeGreaterThanOrEqual(control.y + control.h - 1);
  expect(tb.y + tb.h).toBeGreaterThan(vp.y + vp.h / 2);
  // the icon strip (and the dock) are to the right of the canvas
  expect(strip.x).toBeGreaterThanOrEqual(vp.x + vp.w - 1);
  expect(strip.h).toBeGreaterThan(strip.w);
  const dock = await box(page, '[data-testid="dock"]');
  if (opts.dock) {
    expect(dock).not.toBeNull();
    expect(dock!.x).toBeGreaterThanOrEqual(strip.x + strip.w - 1);
    expect(dock!.x + dock!.w).toBeLessThanOrEqual(page.viewportSize()!.width + 1);
    expect(dock!.y + dock!.h).toBeLessThanOrEqual(page.viewportSize()!.height + 1);
  } else expect(dock).toBeNull();
  // the status bar runs under the canvas only: the panels are beside it, not over it
  expect(status.x + status.w).toBeLessThanOrEqual(strip.x + 1);
  expect(strip.y + strip.h).toBeLessThanOrEqual(page.viewportSize()!.height + 1);
  // nothing under the canvas but the status bar; the page does not scroll
  expect(Math.abs(vp.y + vp.h - status.y)).toBeLessThanOrEqual(1);
  expect(await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.scrollHeight])).toEqual([page.viewportSize()!.width, page.viewportSize()!.height]);
}

for (const [w, h] of [[1920, 1080], [1600, 900], [1440, 900], [1366, 768]] as const) {
  test(`desktop ${w}×${h}: Essentials — tools left, Properties docked on the right, the other panels (Layers too) as icons`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await start(page);
    expect(await engineEval<string>(page, '(e) => e.state.workspace')).toBe('essentials');
    await expectDesktopArrangement(page, { dock: true });
    // the nine menus of a desktop illustration editor, in order
    const menus = await page.locator('.menus > .menu > [data-testid^="menu-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
    expect(menus).toEqual(['menu-file', 'menu-edit', 'menu-object', 'menu-type', 'menu-select', 'menu-effect', 'menu-view', 'menu-window', 'menu-help']);
    // Properties alone in the dock; Layers is one of the icons beside it
    const dock = page.getByTestId('dock');
    await expect(dock.getByTestId('properties-panel')).toBeVisible();
    await expect(dock.getByTestId('panel-layers')).toHaveCount(0);
    // the owner's design: five icon groups (colour; swatches, brushes, symbols; stroke, gradient,
    // transparency; appearance, graphic styles; layers, asset export, artboards)
    for (const id of ['color', 'colorGuide', 'swatches', 'brush', 'symbols', 'stroke', 'gradient', 'transparency', 'appearance', 'graphicStyles', 'layers', 'assetExport', 'artboards'])
      await expect(page.getByTestId(`strip-${id}`)).toBeVisible();
    expect(await page.locator('[data-testid=panel-strip] .strip-group').count()).toBe(5);
  });
}

test('tablet 820×1180 and phone 390×844: the same arrangement; on a phone the panels open as a drawer from the icons', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 1180 });
  await start(page);
  await expectDesktopArrangement(page, { dock: true });

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId('dock')).toHaveCount(0);
  await expectDesktopArrangement(page, { dock: false });
  // one tool column on a phone
  expect((await box(page, '[data-testid="toolbar"]'))!.w).toBeLessThan(56);
  // docked panels are icons too; one opens as a drawer between the toolbar and the icons
  await page.getByTestId('strip-layers').click();
  const drawer = page.getByTestId('strip-flyout');
  await expect(drawer.getByTestId('panel-layers')).toBeVisible();
  const d = (await box(page, '[data-testid="strip-flyout"]'))!;
  const strip = (await box(page, '[data-testid="panel-strip"]'))!;
  const tb = (await box(page, '[data-testid="toolbar"]'))!;
  expect(d.x + d.w).toBeLessThanOrEqual(strip.x + 1);
  expect(d.x).toBeGreaterThanOrEqual(tb.x + tb.w - 1);
  // no Expand button on a phone; the tabs of the group switch inside the drawer
  await expect(drawer.getByTestId('strip-expand')).toHaveCount(0);
  await drawer.getByTestId('strip-tab-artboards').click();
  await expect(drawer.getByTestId('panel-artboards')).toBeVisible();
  // Properties (docked on wider windows) is an icon of its own here
  await page.getByTestId('strip-properties').click();
  await expect(drawer.getByTestId('properties-panel')).toBeVisible();
  await page.getByTestId('strip-properties').click();
  await expect(drawer).toHaveCount(0);
  // back to a desktop width: the dock is back as it was
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.getByTestId('dock').getByTestId('properties-panel')).toBeVisible();
});

test('the dock collapses to icons from its bar and expands again; the choice is kept after a reload', async ({ page }) => {
  await start(page);
  const vp0 = (await box(page, '[data-testid="viewport"]'))!;
  await page.getByTestId('dock-collapse').click();
  await expect(page.getByTestId('dock')).toHaveCount(0);
  await expectDesktopArrangement(page, { dock: false });
  expect((await box(page, '[data-testid="viewport"]'))!.w).toBeGreaterThan(vp0.w + 200);
  // Properties and Layers are icons at the head of the strip and open beside it
  await page.getByTestId('strip-layers').click();
  await expect(page.getByTestId('strip-flyout').getByTestId('panel-layers')).toBeVisible();
  // the Window menu opens a docked panel there too
  await command(page, 'window.panel.properties');
  await expect(page.getByTestId('strip-flyout').getByTestId('properties-panel')).toBeVisible();
  // kept after a reload
  await page.reload();
  await waitForApp(page);
  await newDocument(page, 400, 300, 'Again');
  await expect(page.getByTestId('dock')).toHaveCount(0);
  expect(await engineEval<boolean>(page, '(e) => e.state.dockCollapsed')).toBe(true);
  await page.getByTestId('dock-expand').click();
  await expect(page.getByTestId('dock').getByTestId('properties-panel')).toBeVisible();
});

test('Properties: with nothing selected the document, artboard and view toggles; the Artboard tool shows the artboard fields', async ({ page }) => {
  await start(page);
  const panel = page.getByTestId('dock').getByTestId('properties-panel');
  await expect(panel.getByTestId('props-units')).toBeVisible();
  await expect(panel.getByTestId('props-artboard')).toBeVisible();
  // icon toggles carry their state and name
  const rulers = panel.getByTestId('props-rulers');
  const before = await engineEval<boolean>(page, '(e) => e.state.view.rulers');
  await expect(rulers).toHaveAttribute('aria-pressed', String(before));
  await expect(rulers).toHaveAttribute('aria-label', /.+/);
  await rulers.click();
  expect(await engineEval<boolean>(page, '(e) => e.state.view.rulers')).toBe(!before);
  await expect(rulers).toHaveAttribute('aria-pressed', String(!before));
  // the artboard fields come with the Artboard tool
  await expect(panel.getByTestId('artboard-preset')).toHaveCount(0);
  await panel.getByTestId('props-edit-artboards').click();
  expect(await engineEval<string>(page, '(e) => e.state.tool')).toBe('artboard');
  await expect(panel.getByTestId('artboard-preset')).toBeVisible();
  await panel.getByTestId('props-exit-artboards').click();
  expect(await engineEval<string>(page, '(e) => e.state.tool')).toBe('select');
  await expect(panel.getByTestId('props-units')).toBeVisible();
});

test('Properties ▸ Appearance for a selection: fill, stroke, opacity; more opens the Appearance panel', async ({ page }) => {
  await start(page);
  await tool(page, 'rect');
  await dragWorld(page, 100, 100, 300, 250);
  await tool(page, 'select');
  const panel = page.getByTestId('dock').getByTestId('properties-panel');
  await expect(panel.getByTestId('props-appearance')).toBeVisible();
  await panel.getByTestId('prop-opacity').fill('40');
  await panel.getByTestId('prop-opacity').press('Enter');
  expect(await engineEval<number>(page, '(e) => e.selectedNodes()[0].opacity')).toBeCloseTo(0.4, 5);
  await panel.getByTestId('prop-fill').click();
  await page.getByTestId('prop-fill-none').click();
  expect(await engineEval<unknown[]>(page, '(e) => e.selectedNodes()[0].fills.filter((f) => f.enabled !== false)')).toEqual([]);
  await page.keyboard.press('Escape');
  await panel.getByTestId('prop-more-appearance').click();
  await expect(page.getByTestId('strip-flyout').getByTestId('panel-appearance')).toBeVisible();
});

test('contextual task bar: real next steps for the selection, moved by its grip, hidden and shown again from the Window menu', async ({ page }) => {
  await start(page);
  const bar = page.getByTestId('task-bar');
  await expect(bar).toBeVisible();
  // nothing selected: draw with the Pencil
  await bar.getByTestId('task-tool.pencil').click();
  expect(await engineEval<string>(page, '(e) => e.state.tool')).toBe('pencil');
  // a selected rectangle: lock it from the bar (the same command as Object ▸ Lock)
  await tool(page, 'rect');
  await dragWorld(page, 100, 100, 300, 250);
  await tool(page, 'select');
  await expect(bar.getByTestId('task-object.offsetPath')).toBeVisible();
  await bar.getByTestId('task-edit.duplicate').click();
  expect(await engineEval<number>(page, '(e) => Object.values(e.active().doc.nodes).filter((n) => n.type === "path").length')).toBe(2);
  await bar.getByTestId('task-object.lock').click();
  expect(await engineEval<boolean>(page, '(e) => Object.values(e.active().doc.nodes).some((n) => n.type === "path" && n.locked)')).toBe(true);
  // moved by the grip, and put back from its menu
  const b0 = (await box(page, '[data-testid="task-bar"]'))!;
  const g = (await box(page, '[data-testid="task-grip"]'))!;
  await page.mouse.move(g.x + g.w / 2, g.y + g.h / 2);
  await page.mouse.down();
  await page.mouse.move(g.x - 150, g.y - 200, { steps: 6 });
  await page.mouse.up();
  const b1 = (await box(page, '[data-testid="task-bar"]'))!;
  expect(b1.y).toBeLessThan(b0.y - 150);
  await bar.getByTestId('task-more').click();
  await page.getByTestId('task-reset').click();
  expect(Math.round((await box(page, '[data-testid="task-bar"]'))!.y)).toBe(Math.round(b0.y));
  // hidden, then shown again from Window ▸ Contextual Task Bar
  await bar.getByTestId('task-more').click();
  await page.getByTestId('task-hide').click();
  await expect(bar).toHaveCount(0);
  await command(page, 'window.taskBar');
  await expect(page.getByTestId('task-bar')).toBeVisible();
});

test('the separate panels work: Stroke, Gradient, Transparency from the icon strip; Transform, Pathfinder, Character from the Window menu', async ({ page }) => {
  await start(page);
  await tool(page, 'rect');
  await dragWorld(page, 100, 100, 300, 250);
  await dragWorld(page, 200, 150, 400, 300);
  await tool(page, 'select');
  const fly = page.getByTestId('strip-flyout');
  const sel = (expr: string) => engineEval<unknown>(page, `(e) => { const n = e.selectedNodes()[0]; return ${expr}; }`);
  // Stroke: the weight of the selected path
  await page.getByTestId('strip-stroke').click();
  await fly.getByTestId('stroke-weight').fill('7');
  await fly.getByTestId('stroke-weight').press('Enter');
  expect(await sel('n.strokes.find((s) => s.enabled !== false).width')).toBe(7);
  // Gradient: the fill becomes a linear gradient
  await page.getByTestId('strip-gradient').click();
  await fly.getByTestId('paint-type').selectOption('linear');
  expect(await sel('n.fills[0].paint.type')).toBe('linear');
  // Transparency: blend mode and opacity
  await page.getByTestId('strip-transparency').click();
  await fly.getByTestId('transparency-blend').selectOption('multiply');
  await fly.getByTestId('transparency-opacity').fill('55');
  await fly.getByTestId('transparency-opacity').press('Enter');
  expect(await sel('[n.blendMode, Math.round(n.opacity * 100)]')).toEqual(['multiply', 55]);
  // Transform (Window menu; it docks under Properties): width of the selection
  await page.keyboard.press('Escape');
  await command(page, 'window.panel.transform');
  const tf = page.getByTestId('dock').getByTestId('panel-transform');
  await tf.getByTestId('prop-w').fill('120');
  await tf.getByTestId('prop-w').press('Enter');
  // the Control bar shows the same selection's width
  await expect.poll(async () => Number(await page.getByTestId('ctl-w').inputValue())).toBeCloseTo(120, 1);
  // Pathfinder: unite both rectangles into one shape
  await command(page, 'select.allObjects');
  await command(page, 'window.panel.pathfinder');
  const before = await engineEval<number>(page, '(e) => Object.values(e.active().doc.nodes).filter((n) => n.type === "path").length');
  expect(before).toBe(2);
  await page.getByTestId('dock').getByTestId('panel-pathfinder').getByTestId('pathfinder-union').click();
  expect(await engineEval<number>(page, '(e) => Object.values(e.active().doc.nodes).filter((n) => n.type === "path").length')).toBe(1);
  // Character: the size of the selected text (the panel asks for text while a path is selected)
  await command(page, 'window.panel.character');
  const ch = page.getByTestId('dock').getByTestId('panel-character');
  await expect(ch).toBeVisible();
  await expect(ch.getByTestId('character-panel')).toHaveCount(0);
  await tool(page, 'type');
  await clickWorld(page, 60, 520);
  await page.keyboard.type('Hi');
  await page.keyboard.press(`${mod}+a`);
  await expect(ch.getByTestId('character-panel')).toBeVisible();
  await ch.getByTestId('font-size').fill('40');
  await ch.getByTestId('font-size').press('Enter');
  await expect.poll(() => engineEval<number[]>(page, '(e) => { const n = Object.values(e.active().doc.nodes).find((x) => x.type === "text"); return n.runs.map((r) => r.style.fontSize); }')).toEqual([40]);
});
