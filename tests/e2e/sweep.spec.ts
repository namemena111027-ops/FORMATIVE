import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, tool, clickWorld, dragWorld, doc, nodesOfType, makePng, engineEval } from './helpers';

/**
 * Error sweep: in a hybrid document (vector, text, placed image, painted
 * pixel layer) use every tool on the canvas, then run every enabled command
 * in four selection contexts — and fail on any uncaught page error or
 * console error. Commands that leave the editor or need the operating
 * system (file pickers, full screen, the home screen) are skipped.
 */
const SKIP = /^(file\.(new|open|place|projects|templates|saveAs|close|closeAll|revert)|type\.importFont|view\.fullscreen|help\.)/;

type Hook = { __formative: { run(id: string): void; commands(): Array<{ id: string; enabled: boolean }> } };

function collect(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    // the on-device segmentation runtime (Object Selection) prints this INFO line on stderr, which becomes console.error
    if (m.type() === 'error' && !/^INFO: Created TensorFlow Lite XNNPACK delegate/.test(m.text())) errors.push(`console: ${m.text().slice(0, 300)}`);
  });
  return errors;
}

async function hybridDoc(page: Page) {
  await newDocument(page, 600, 400, 'Sweep');
  await tool(page, 'rect');
  await dragWorld(page, 40, 40, 220, 180);
  await tool(page, 'ellipse');
  await dragWorld(page, 160, 100, 320, 240);
  await tool(page, 'type');
  await clickWorld(page, 60, 320);
  await page.keyboard.type('Sweep 測試');
  await page.keyboard.press('Escape');
  await page.getByTestId('file-place').setInputFiles({ name: 'p.png', mimeType: 'image/png', buffer: await makePng(page, 120, 90, [40, 130, 90]) });
  await expect.poll(async () => nodesOfType(await doc(page), 'image').length).toBe(1);
  await page.evaluate(() => (window as unknown as Hook).__formative.run('layer.newPixel'));
  await tool(page, 'brush');
  await dragWorld(page, 350, 60, 560, 160, 8);
  await page.keyboard.press('Escape');
}

/** close whatever a command opened (dialog, popover, menu) and leave text editing */
async function settle(page: Page) {
  for (let i = 0; i < 3; i++) {
    const open = await page.locator('.overlay-backdrop, .menu-pop, [data-testid="palette"]').count();
    if (!open && !(await engineEval<boolean>(page, '(e) => !!e.state.activeTextNode'))) break;
    await page.keyboard.press('Escape');
  }
}

test('sweep: every tool and every enabled command in a hybrid document raise no runtime errors', async ({ page }) => {
  test.setTimeout(600_000);
  const errors = collect(page);
  await freshApp(page);
  await hybridDoc(page);
  const base = await doc(page);
  const ids = (kind: string) => Object.values(base.nodes).filter((n) => n.type === kind).map((n) => n.id);

  // ── every tool: a click and a drag on the canvas, then Escape ─────────────
  const tools = await page.evaluate(() => (window as unknown as { __formative: { tools(): string[] } }).__formative.tools());
  expect(tools.length).toBeGreaterThan(50);
  for (const t of tools) {
    const before = errors.length;
    await engineEval(page, `(e) => e.setTool(${JSON.stringify(t)})`);
    await clickWorld(page, 120, 110);
    await dragWorld(page, 130, 120, 260, 200, 4);
    await page.keyboard.press('Escape');
    await settle(page);
    if (errors.length > before) errors.push(`  ↑ while using tool ${t}`);
    if (!(await engineEval<boolean>(page, '(e) => !!e.active()'))) throw new Error(`tool ${t} closed the document`);
  }
  // back to the built document
  await engineEval(page, `(e) => { const s = e.active(); while (s.history.canUndo && Object.keys(s.doc.nodes).length !== ${Object.keys(base.nodes).length}) s.undo(); }`);

  // ── every enabled command, in four selection contexts ────────────────────
  const contexts: Array<[string, string[]]> = [
    ['nothing', []],
    ['two shapes', ids('path')],
    ['text', ids('text')],
    ['image', ids('image')],
    ['pixel layer', ids('raster')],
  ];
  let ran = 0;
  for (const [label, sel] of contexts) {
    await engineEval(page, `(e) => { e.setTool('select'); e.select(${JSON.stringify(sel)}); if (${JSON.stringify(label)} === 'pixel layer') e.active().activeLayer = ${JSON.stringify(sel[0] ?? null)}; }`);
    const cmds = (await page.evaluate(() => (window as unknown as Hook).__formative.commands())).filter((c) => c.enabled && !SKIP.test(c.id));
    for (const c of cmds) {
      const before = errors.length;
      const undoDepth = await engineEval<number>(page, `(e) => e.active()?.history.past.length ?? -1`);
      await page.evaluate((id) => (window as unknown as Hook).__formative.run(id), c.id);
      await page.waitForTimeout(20);
      await settle(page);
      ran++;
      if (errors.length > before) errors.push(`  ↑ while running ${c.id} (selection: ${label})`);
      if (!(await engineEval<boolean>(page, '(e) => !!e.active()'))) throw new Error(`${c.id} (selection: ${label}) closed the document; errors so far:\n${errors.join('\n')}`);
      // keep the document as built: undo what the command did, restore the selection
      await engineEval(page, `(e) => {
        let s = e.active();
        if (!s) return;
        if (s.inTransaction) s.cancel();
        const d = ${undoDepth};
        while (d >= 0 && s.history.past.length > d && s.history.canUndo) s.undo();
        if (document.querySelector('[data-testid="home"]') && getComputedStyle(document.querySelector('[data-testid="home"]')).display !== 'none') e.store.set({ home: false });
        e.setTool('select');
        e.select(${JSON.stringify(sel)});
      }`);
    }
  }
  console.log(`sweep: ${tools.length} tools, ${ran} command runs, ${errors.length} error lines`);
  expect(errors, errors.join('\n')).toEqual([]);
});
