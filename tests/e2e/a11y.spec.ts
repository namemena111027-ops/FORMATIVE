import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { freshApp, newDocument, command, engineEval } from './helpers';

/**
 * §25 accessibility: automated WCAG 2.1 A/AA checks (axe-core) on every main
 * screen and dialog. Automated checks find only part of the problems; screen
 * reader testing with real users is still listed as not done.
 *
 * The canvas itself is excluded: it is a drawing surface whose content is
 * exposed through the Layers panel, not through the DOM.
 */
async function audit(page: Page, label: string) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).exclude('[data-testid="viewport"] canvas').analyze();
  const summary = r.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.length} × — ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
  if (summary.length) console.log(`${label}\n  ${summary.join('\n  ')}`);
  expect(summary, label).toEqual([]);
}

test.describe('Accessibility (axe-core, WCAG 2.1 AA)', () => {
  test('home screen', async ({ page }) => {
    await freshApp(page);
    await audit(page, 'home');
  });

  for (const theme of ['medium', 'dark', 'light'] as const) {
    test(`editor with a document, panels and status bar (${theme} theme)`, async ({ page }) => {
      await freshApp(page);
      await page.getByTestId('home-template-hybrid').click();
      await expect(page.getByTestId('home')).toBeHidden();
      await page.evaluate((th) => (window as unknown as { __formative: { engine: { store: { set(p: unknown): void } } } }).__formative.engine.store.set({ theme: th }), theme);
      await page.waitForTimeout(100);
      await audit(page, `editor (${theme})`);
    });
  }

  test('dialogs: new document, export, export for screens, image size, shortcuts, about, transform', async ({ page }) => {
    await freshApp(page);
    await page.getByTestId('home-new').click();
    await expect(page.getByTestId('dialog-new')).toBeVisible();
    await audit(page, 'new document dialog');
    await page.getByTestId('create-document').click();
    for (const [cmd, id] of [['file.export', 'dialog-export'], ['file.exportScreens', 'dialog-export-screens'], ['image.imageSize', 'dialog-image-size'], ['help.shortcuts', 'dialog-shortcuts'], ['help.about', 'dialog-about']] as const) {
      await command(page, cmd);
      await expect(page.getByTestId(id)).toBeVisible();
      await audit(page, id);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId(id)).toBeHidden();
    }
    // Object ▸ Transform dialogs (the Transform Each one has the most controls: reference-point grid, checkboxes)
    for (const op of ['each', 'scale', 'reflect']) {
      await engineEval(page, `(e) => e.store.set({ dialog: { kind: 'transform', op: '${op}', origin: null } })`);
      await expect(page.getByTestId('dialog-transform')).toBeVisible();
      await audit(page, `transform ${op} dialog`);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('dialog-transform')).toBeHidden();
    }
  });

  test('command palette and menus', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 300, 200, 'A11y');
    await page.keyboard.press('Control+k');
    await expect(page.getByTestId('palette-input')).toBeFocused();
    await page.keyboard.type('export');
    await audit(page, 'command palette');
    await page.keyboard.press('Escape');
    await page.getByRole('menubar').getByRole('menuitem').first().click();
    await audit(page, 'open menu');
  });
});
