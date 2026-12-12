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

/**
 * The editor chrome the start screen covers: each region is inert while the start screen is up
 * (none of its controls takes focus) and live otherwise. Focus is tried with `.focus()` rather than
 * Tab, because WebKit's Tab order for buttons depends on a platform setting.
 */
async function expectEditorInert(page: Page, inert: boolean) {
  const states = await page.evaluate(() =>
    ['.menubar', '.optionsbar', '.workarea', '.statusbar'].map((sel) => {
      const el = document.querySelector<HTMLElement>(sel);
      if (!el) return `${sel}: absent`;
      // an enabled control, a button where there is one (focusing and blurring a field could commit its value)
      const ctl = el.querySelector<HTMLElement>('button:not(:disabled)') ?? el.querySelector<HTMLElement>('select:not(:disabled), input:not(:disabled)');
      let focus = '';
      if (ctl) {
        // start from nothing focused: a control that had focus when its region turned inert (the menu
        // bar's Projects button, just clicked) keeps it until the browser's next focus fixup, which runs
        // with a rendering update; without this blur it would read as "takes focus" now and then
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        ctl.focus();
        focus = document.activeElement === ctl ? ', takes focus' : ', no focus';
        ctl.blur();
      }
      return `${sel}: ${el.inert ? 'inert' : 'live'}${focus}`;
    }),
  );
  const ok = inert ? /: inert(, no focus)?$/ : /: live(, takes focus)?$/;
  expect(states.filter((x) => !ok.test(x)), `editor chrome ${inert ? 'under' : 'without'} the start screen: ${states.join('; ')}`).toEqual([]);
  // the menu bar and the work area always hold buttons, so the focus check is never vacuous
  expect(states).toEqual(expect.arrayContaining([`.menubar: ${inert ? 'inert, no focus' : 'live, takes focus'}`, `.workarea: ${inert ? 'inert, no focus' : 'live, takes focus'}`]));
}

test.describe('Accessibility (axe-core, WCAG 2.1 AA)', () => {
  test('home screen', async ({ page }) => {
    await freshApp(page);
    // The start screen is a fixed layer over the editor. When axe works out what lies behind a text,
    // it leaves out fixed and sticky elements in front of it, so it used to measure the editor's
    // hidden "no document open" text through the start screen. The outcome depended on timing (seen
    // in WebKit only): before the viewport's ResizeObserver first ran, its canvases were still
    // 300 × 150 in a corner and the text sat on the bare viewport (#d0d0d0 on #606060, 4.07:1: a
    // violation); once they filled the viewport, axe met a canvas behind the text and left it
    // undecided. The covered editor is now inert while the start screen is up: axe skips inert
    // content, and so do Tab and screen readers.
    await expectEditorInert(page, true);
    await audit(page, 'home');
  });

  test('home screen, audited before the viewport has been sized', async ({ page }) => {
    // The state the WebKit failures pointed to, made certain: ResizeObserver callbacks are held back,
    // so the viewport canvases keep their default 300 × 150 and the hidden "no document open" text has
    // the bare viewport behind it. Without the inert editor this fails with the same single
    // color-contrast node (.viewport-empty) as those runs did, in Chromium, Firefox and WebKit alike.
    await page.addInitScript(() => {
      (window as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
    });
    await freshApp(page);
    const [canvasWidth, viewportWidth] = await page.evaluate(() => ['.canvas-main', '[data-testid="viewport"]'].map((s) => document.querySelector(s)!.getBoundingClientRect().width));
    expect(canvasWidth, 'canvas not yet sized to the viewport').toBeLessThan(viewportWidth);
    await audit(page, 'home (viewport not sized yet)');
  });

  test('the editor behind the start screen is inert only while the start screen is up', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 300, 200, 'Inert');
    await expect(page.getByTestId('home')).toBeHidden();
    await expectEditorInert(page, false);
    await page.getByTestId('menubar-home').click();
    await expect(page.getByTestId('home')).toBeVisible();
    await expectEditorInert(page, true);
    // dialogs open above the start screen and must stay usable
    await page.getByTestId('home-new').click();
    await expect(page.getByTestId('dialog-new')).toBeVisible();
    await page.getByTestId('new-name').fill('Second');
    await expect(page.getByTestId('new-name')).toBeFocused();
    await page.getByTestId('create-document').click();
    await expect(page.getByTestId('home')).toBeHidden();
    await expectEditorInert(page, false);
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

  test('dialogs: new document, export, export for screens, image size, canvas size, shortcuts, about, transform', async ({ page }) => {
    await freshApp(page);
    await page.getByTestId('home-new').click();
    await expect(page.getByTestId('dialog-new')).toBeVisible();
    await audit(page, 'new document dialog');
    await page.getByTestId('create-document').click();
    for (const [cmd, id] of [['file.export', 'dialog-export'], ['file.exportScreens', 'dialog-export-screens'], ['image.imageSize', 'dialog-image-size'], ['image.canvasSize', 'dialog-canvas-size'], ['help.shortcuts', 'dialog-shortcuts'], ['help.about', 'dialog-about']] as const) {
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
