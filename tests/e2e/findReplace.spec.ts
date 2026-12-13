import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, tool, clickWorld, engineEval, command } from './helpers';

/** plain text of every text object, top layer first */
const texts = (page: Page) => engineEval<string[]>(page, `(e) => { const d = e.active().doc; return Object.values(d.nodes).filter((n) => n.type === 'text').map((n) => n.runs.map((r) => r.text).join('')).sort(); }`);

async function addText(page: Page, x: number, y: number, text: string) {
  await tool(page, 'type');
  await clickWorld(page, x, y);
  await page.keyboard.type(text);
  await page.keyboard.press('Escape');
}

test.describe('Edit ▸ Find and Replace, Type ▸ Change Case', () => {
  test('find, replace one, replace all, options and undo — from the menus', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 600, 400, 'Find');
    await addText(page, 40, 80, 'Red apple, red car');
    await addText(page, 40, 200, 'Bored reader');
    await page.getByTestId('menu-edit').click();
    await page.getByTestId('cmd-edit.findReplace').click();
    const dlg = page.getByTestId('dialog-find');
    await expect(dlg).toBeVisible();
    await page.getByTestId('find-input').fill('red');
    // case-insensitive, inside words too: Red, red, Bored
    await expect(page.getByTestId('find-status')).toContainText(/3/);
    await page.getByTestId('find-whole-word').check();
    await expect(page.getByTestId('find-status')).toContainText(/2/);
    await page.getByTestId('find-match-case').check();
    await expect(page.getByTestId('find-status')).toContainText(/1/);
    await page.getByTestId('find-match-case').uncheck();
    // Find Next quotes the match and selects its object
    await page.getByTestId('find-next').click();
    await expect(page.getByTestId('find-quote').locator('mark')).toHaveText(/red/i);
    expect(await engineEval<number>(page, `(e) => e.active().selection.length`)).toBe(1);
    // Replace & Find: one replaced, the next one is found
    await page.getByTestId('find-replace-input').fill('green');
    await page.getByTestId('find-replace-next').click();
    await expect(page.getByTestId('find-status')).toContainText(/1/);
    // Replace All replaces the rest
    await page.getByTestId('find-replace-all').click();
    await expect(page.getByTestId('find-status')).toContainText(/0/);
    expect(await texts(page)).toEqual(['Bored reader', 'green apple, green car']);
    await page.getByTestId('find-done').click();
    await expect(dlg).toBeHidden();
    // each Replace is one undo step
    await page.keyboard.press('Escape');
    await command(page, 'edit.undo');
    expect(await texts(page)).toEqual(['Bored reader', 'green apple, red car']);
    await command(page, 'edit.undo');
    expect(await texts(page)).toEqual(['Bored reader', 'Red apple, red car']);
  });

  test('Change Case on whole objects and on selected characters while editing', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 600, 400, 'Case');
    await addText(page, 40, 80, 'the quick BROWN fox');
    await engineEval(page, `(e) => { const d = e.active().doc; e.select(Object.values(d.nodes).filter((n) => n.type === 'text').map((n) => n.id)); }`);
    await page.getByTestId('menu-type').click();
    await page.getByTestId('submenu-menu.changeCase').hover();
    await page.getByTestId('cmd-type.case.title').click();
    expect(await texts(page)).toEqual(['The Quick Brown Fox']);
    await command(page, 'type.case.upper');
    expect(await texts(page)).toEqual(['THE QUICK BROWN FOX']);
    await command(page, 'type.case.sentence');
    expect(await texts(page)).toEqual(['The quick brown fox']);
    // while editing: only the selected characters change
    await tool(page, 'type');
    await clickWorld(page, 60, 80);
    await engineEval(page, `(e) => { const s = e.active(); s.textEdit = { ...s.textEdit, start: 4, end: 9 }; s.touch(); }`);
    await command(page, 'type.case.upper');
    expect(await texts(page)).toEqual(['The QUICK brown fox']);
    await command(page, 'edit.undo');
    expect(await texts(page)).toEqual(['The quick brown fox']);
  });
});
