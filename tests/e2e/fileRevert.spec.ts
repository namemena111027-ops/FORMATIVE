import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, tool, dragWorld, doc, nodesOfType, engineEval, mod } from './helpers';

/** File ▸ Revert and File ▸ Close All (takeover §menus). */

async function fileMenu(page: Page, id: string) {
  await page.getByTestId('menu-file').click();
  await page.getByTestId(`cmd-${id}`).click();
}
async function rect(page: Page, x1: number, y1: number, x2: number, y2: number) {
  await tool(page, 'rect');
  await dragWorld(page, x1, y1, x2, y2);
  await tool(page, 'select');
}
const saved = (page: Page) => expect(page.getByTestId('save-state')).toHaveText(/Saved|已保存/);
const sessions = (page: Page) => engineEval<string[]>(page, '(e) => e.allSessions().map((s) => s.doc.name)');

test.describe('File ▸ Revert and Close All', () => {
  test('Revert: only after changes; asks first; brings back the saved version in the same tab, writable, without the recovery snapshot', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'First');
    await newDocument(page, 400, 300, 'Reverted');
    await rect(page, 40, 40, 120, 100);
    await page.keyboard.press(`${mod}+s`);
    await saved(page);
    // nothing changed since saving: Revert is disabled
    await page.getByTestId('menu-file').click();
    await expect(page.getByTestId('cmd-file.revert')).toBeDisabled();
    await page.keyboard.press('Escape');
    // change, wait for the recovery snapshot, then revert (Cancel first)
    await rect(page, 200, 150, 300, 250);
    expect(nodesOfType(await doc(page), 'path')).toHaveLength(2);
    await expect.poll(() => engineEval<boolean>(page, '(e) => e.active().autosavedRev === e.active().doc.rev'), { timeout: 8000 }).toBe(true);
    await fileMenu(page, 'file.revert');
    await expect(page.getByTestId('dialog-confirm')).toContainText('Reverted');
    await page.getByRole('button', { name: /Cancel|取消/ }).click();
    expect(nodesOfType(await doc(page), 'path')).toHaveLength(2);
    await fileMenu(page, 'file.revert');
    await page.getByTestId('confirm-ok').click();
    await expect.poll(async () => nodesOfType(await doc(page), 'path').length).toBe(1);
    await saved(page);
    expect(await sessions(page)).toEqual(['First', 'Reverted']); // same tab position
    const st = await engineEval<{ readOnly: boolean; canUndo: boolean; dirty: boolean }>(page, '(e) => ({ readOnly: e.active().readOnly, canUndo: e.active().history.canUndo, dirty: e.active().dirty })');
    expect(st).toEqual({ readOnly: false, canUndo: false, dirty: false }); // this tab still holds the project lock
    // the dropped changes are not offered as a recovery after a reload
    await page.reload();
    await expect(page.getByTestId('home')).toBeVisible();
    await expect(page.getByTestId('recovery')).toHaveCount(0);
  });

  test('Revert on a document that was never saved reports it and changes nothing', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Never saved');
    await rect(page, 40, 40, 120, 100);
    await fileMenu(page, 'file.revert');
    await page.getByTestId('confirm-ok').click();
    await expect(page.locator('[data-testid^="toast-"]').filter({ hasText: /never been saved|還沒有保存過/ })).toBeVisible();
    expect(nodesOfType(await doc(page), 'path')).toHaveLength(1);
    expect(await sessions(page)).toEqual(['Never saved']);
  });

  test('Close All (Ctrl/⌘+Alt+W): closes saved documents at once; one question lists the unsaved ones; Save all, or Discard all', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 300, 200, 'Clean');
    await newDocument(page, 300, 200, 'Edited A');
    await rect(page, 20, 20, 80, 80);
    await newDocument(page, 300, 200, 'Edited B');
    await rect(page, 20, 20, 80, 80);
    await page.keyboard.press(`${mod}+Alt+w`);
    const dlg = page.getByTestId('dialog-confirm');
    await expect(dlg).toContainText('Edited A');
    await expect(dlg).toContainText('Edited B');
    await expect(dlg).not.toContainText('Clean');
    // Save all and close: everything closes, both edited documents are in the project list
    await page.getByTestId('confirm-ok').click();
    await expect(page.getByTestId('home')).toBeVisible();
    expect(await sessions(page)).toEqual([]);
    await expect(page.getByTestId('project-card').filter({ hasText: 'Edited A' })).toBeVisible();
    await expect(page.getByTestId('project-card').filter({ hasText: 'Edited B' })).toBeVisible();
    // Discard all
    await newDocument(page, 300, 200, 'Scratch');
    await rect(page, 20, 20, 80, 80);
    await page.keyboard.press(`${mod}+Alt+w`);
    await page.getByTestId('confirm-alt').click();
    await expect(page.getByTestId('home')).toBeVisible();
    await expect(page.getByTestId('project-card').filter({ hasText: 'Scratch' })).toHaveCount(0);
  });
});
