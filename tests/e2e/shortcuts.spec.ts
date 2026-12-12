import { test, expect, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { freshApp, newDocument, tool, dragWorld, doc, nodesOfType, engineEval, mod } from './helpers';

/** Customisable keyboard shortcuts: every binding of both presets, the settings dialog, persistence, import/export. */

const CODE_OF: Record<string, string> = { '[': 'BracketLeft', ']': 'BracketRight', '=': 'Equal', '-': 'Minus', ';': 'Semicolon', "'": 'Quote', '/': 'Slash', '\\': 'Backslash', '`': 'Backquote', ',': 'Comma', '.': 'Period' };
/** our canonical combo → a Playwright key chord (physical key codes, so layouts do not matter) */
function chord(combo: string): string {
  const parts = combo.split('+');
  const key = parts.pop() || '=';
  const code = CODE_OF[key] ?? (/^[A-Z]$/.test(key) ? `Key${key}` : /^[0-9]$/.test(key) ? `Digit${key}` : key);
  return [...parts.map((p) => (p === 'Mod' ? mod : p)), code].join('+');
}
const bindings = (page: Page) => page.evaluate(() => (window as unknown as { __formative: { keymap(): Record<string, string[]> } }).__formative.keymap());
const toolId = (page: Page) => engineEval<string>(page, '(e) => e.state.tool');

test.describe('Keyboard shortcuts (takeover §shortcuts)', () => {
  for (const preset of ['formative', 'illustrator'] as const)
    test(`every ${preset} binding reaches its command or tool through the real keyboard`, async ({ page }) => {
      test.setTimeout(180_000);
      await freshApp(page);
      await newDocument(page, 400, 300, `Keys ${preset}`);
      await engineEval(page, `(e) => e.store.set({ keymap: { preset: '${preset}', overrides: {} } })`);
      // copy something first: with nothing copied here, Ctrl/⌘+V is left to the browser's paste event (system clipboard)
      await tool(page, 'rect');
      await dragWorld(page, 50, 50, 100, 100);
      await page.keyboard.press(chord('Mod+C'));
      await expect.poll(() => page.evaluate(() => (window as unknown as { __formative: { commands(): { id: string; enabled: boolean }[] } }).__formative.commands().find((c) => c.id === 'edit.paste')?.enabled)).toBe(true);
      await engineEval(page, '(e) => e.select([])'); // keys like Alt+arrows act on a selection first
      await page.evaluate(() => (window as unknown as { __formative: { recordCommands(on: boolean): void } }).__formative.recordCommands(true));
      const all = await bindings(page);
      let n = 0;
      for (const [action, keys] of Object.entries(all))
        for (const k of keys) {
          await engineEval(page, `(e) => { e.setTool('select'); e.store.set({ groupTool: {}, dialog: null, palette: false }); document.activeElement?.blur?.(); }`);
          await page.keyboard.press(chord(k));
          if (action.startsWith('tool:')) expect(await toolId(page), `${k} → ${action}`).toBe(action.slice(5));
          else expect(await page.evaluate(() => (window as unknown as { __formative: { commandLog(): string[] } }).__formative.commandLog()), `${k} → ${action}`).toEqual([action.slice(4)]);
          n++;
        }
      expect(n).toBeGreaterThan(60);
    });

  test('settings dialog: preset, search, rebind with conflict, remove, reset, persistence, export and import', async ({ page }, info) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Keys UI');
    await page.mouse.move(5, 5);
    await page.keyboard.press(chord('Mod+Alt+Shift+K'));
    const dlg = page.getByTestId('dialog-shortcuts');
    await expect(dlg).toBeVisible();

    // Illustrator-style preset: M is the Rectangle tool, U is unbound
    await dlg.getByTestId('km-preset').selectOption('illustrator');
    await expect(dlg.getByTestId('km-row-tool:rect')).toContainText('M');
    // search narrows the list
    await dlg.getByTestId('km-search').fill('scissors');
    await expect(dlg.locator('.km-row')).toHaveCount(1);
    await expect(dlg.getByTestId('km-row-tool:scissors')).toContainText('C');
    await dlg.getByTestId('km-search').fill('');

    // record F2 for the pen
    await dlg.getByTestId('km-add-tool:pen').click();
    await expect(dlg.getByTestId('km-recording')).toBeVisible();
    await page.keyboard.press('F2');
    await expect(dlg.getByTestId('km-row-tool:pen')).toContainText('F2');
    // Escape while recording cancels without closing the dialog
    await dlg.getByTestId('km-add-tool:pen').click();
    await page.keyboard.press('Escape');
    await expect(dlg).toBeVisible();
    await expect(dlg.getByTestId('km-recording')).toHaveCount(0);
    // a key already in use asks first; Replace moves it
    await dlg.getByTestId('km-add-tool:pen').click();
    await page.keyboard.press('KeyV');
    await expect(dlg.getByTestId('km-pending')).toBeVisible();
    await dlg.getByTestId('km-replace').click();
    await expect(dlg.getByTestId('km-row-tool:select')).not.toContainText('V');
    await expect(dlg.getByTestId('km-conflicts')).toHaveCount(0);
    // remove the pen's P
    await dlg.getByTestId('km-remove-tool:pen-P').click();
    await expect(dlg.getByTestId('km-row-tool:pen').locator('kbd')).toHaveText(['F2', 'V']);
    // customised filter
    await dlg.getByTestId('km-category').selectOption('custom');
    await expect(dlg.locator('.km-row')).toHaveCount(2); // pen and select
    await dlg.getByTestId('km-category').selectOption('all');

    // export
    const dl = page.waitForEvent('download');
    await dlg.getByTestId('km-export').click();
    const file = info.outputPath('keys.json');
    await (await dl).saveAs(file);
    const exported = JSON.parse(readFileSync(file, 'utf8'));
    expect(exported).toMatchObject({ format: 'formative-keymap', version: 1, preset: 'illustrator' });
    expect(exported.overrides['tool:pen']).toEqual(['F2', 'V']);

    await page.keyboard.press('Escape'); // closes the dialog
    await expect(dlg).toHaveCount(0);
    // the new keys work, the old ones do not
    await page.keyboard.press('KeyP');
    expect(await toolId(page)).toBe('select');
    await page.keyboard.press('F2');
    expect(await toolId(page)).toBe('pen');
    await page.keyboard.press('KeyM');
    expect(await toolId(page)).toBe('rect');
    // menus and tooltips show the user's keys
    await expect(page.getByTestId('tool-pen')).toHaveAttribute('title', /\(F2\)/);

    // survives a reload (saved with the preferences)
    await page.reload();
    // wait for the app to start again (WebKit can run the next evaluate before the app script has run)
    await expect(page.getByTestId('home')).toBeVisible();
    await engineEval(page, '(e) => e.state.keymap.preset').then((p) => expect(p).toBe('illustrator'));
    expect((await bindings(page))['tool:pen']).toEqual(['F2', 'V']);

    // restore defaults, then import the exported file
    await page.mouse.move(5, 5);
    await page.keyboard.press(chord('Mod+Alt+Shift+K'));
    await dlg.getByTestId('km-reset-all').click();
    expect((await bindings(page))['tool:pen']).toEqual(['P']);
    await dlg.getByTestId('km-import').setInputFiles(file);
    await expect(dlg.getByTestId('km-message')).toBeVisible();
    expect((await bindings(page))['tool:pen']).toEqual(['F2', 'V']);
    // a malformed file is refused and changes nothing
    const bad = info.outputPath('bad.json');
    writeFileSync(bad, '{"format":"formative-keymap","version":1,"preset":"evil","overrides":{}}');
    await dlg.getByTestId('km-import').setInputFiles(bad);
    await expect(dlg.getByTestId('km-message')).toContainText(/FORMATIVE/);
    expect((await bindings(page))['tool:pen']).toEqual(['F2', 'V']);
  });

  test('Paste in Front / Back put the copy in place directly above / below the selection', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Paste stack');
    await tool(page, 'rect');
    await dragWorld(page, 20, 20, 80, 80);
    await dragWorld(page, 120, 20, 180, 80);
    const [a, b] = nodesOfType(await doc(page), 'path').map((n) => n.id);
    await engineEval(page, `(e) => e.select(['${a}'])`);
    await page.mouse.move(5, 5);
    await page.keyboard.press(chord('Mod+C'));
    await engineEval(page, `(e) => e.select(['${b}'])`);
    await page.keyboard.press(chord('Mod+F'));
    let d = await doc(page);
    let kids = d.nodes[d.rootId].children!.map((id) => d.nodes[id]);
    expect(kids.map((k) => k.id === a || k.id === b ? k.id : 'copy')).toEqual([a, b, 'copy']);
    expect(kids[2].transform).toEqual(d.nodes[a].transform);
    await engineEval(page, `(e) => e.select(['${a}'])`);
    await page.keyboard.press(chord('Mod+B'));
    d = await doc(page);
    kids = d.nodes[d.rootId].children!.map((id) => d.nodes[id]);
    expect(kids.map((k) => k.id === a || k.id === b ? k.id : 'copy')).toEqual(['copy', a, b, 'copy']);
    // Select All on Active Artboard
    await engineEval(page, `(e) => e.select([])`);
    await page.keyboard.press(chord('Mod+Alt+A'));
    expect(await engineEval<number>(page, '(e) => e.active().selection.length')).toBe(4);
  });
});
