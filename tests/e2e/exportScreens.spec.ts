import { test, expect, type Page, type Download } from '@playwright/test';
import { unzipSync } from 'fflate';
import { freshApp, newDocument, doc, mod } from './helpers';

/**
 * File ▸ Export for Screens (takeover §2.3, §16) with the keyboard and the
 * dialog: the iOS preset for one of two artboards, a prefix and sub-folders
 * give one zip with three PNGs of 1×, 2× and 3× the artboard size; a single
 * SVG format downloads one SVG file; nothing chosen disables Export.
 */

async function bytes(d: Download): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const c of await d.createReadStream()) parts.push(c as Buffer);
  return Buffer.concat(parts);
}
const pngSize = (b: Uint8Array) => [new DataView(b.buffer, b.byteOffset).getUint32(16), new DataView(b.buffer, b.byteOffset).getUint32(20)];
async function artboardsMenu(page: Page, id: string) {
  await page.getByTestId('menu-object').click();
  await page.locator('.menu-sub', { has: page.getByTestId(`cmd-${id}`) }).locator('.has-sub').hover();
  await page.getByTestId(`cmd-${id}`).click();
}

test('Export for Screens: iOS preset, one of two artboards, prefix and sub-folders in a zip; one SVG alone', async ({ page }) => {
  await freshApp(page);
  await newDocument(page, 400, 300, 'Screens');
  await artboardsMenu(page, 'object.artboard.new');
  const [first, second] = (await doc(page)).artboards;

  await page.keyboard.press(`${mod}+Alt+e`);
  const dlg = page.getByTestId('dialog-export-screens');
  await expect(dlg).toBeVisible();
  await dlg.getByTestId('screens-preset').selectOption('ios');
  await expect(dlg.getByTestId('screens-suffix-2')).toHaveValue('@3x');
  await dlg.getByTestId('screens-ab-1').uncheck();
  await expect(dlg.getByTestId('screens-all')).not.toBeChecked();
  await dlg.getByTestId('screens-prefix').fill('ic-');
  await dlg.getByTestId('screens-subfolders').check();
  await expect(dlg.getByTestId('screens-summary')).toContainText('3');
  await expect(dlg.getByTestId('screens-summary')).toContainText(`PNG 2x/ic-${first.name}@2x.png`);

  const dl = page.waitForEvent('download');
  await dlg.getByTestId('screens-export').click();
  const zip = await dl;
  expect(zip.suggestedFilename()).toMatch(/\.zip$/);
  const files = unzipSync(new Uint8Array(await bytes(zip)));
  expect(Object.keys(files).sort()).toEqual([`PNG 1x/ic-${first.name}.png`, `PNG 2x/ic-${first.name}@2x.png`, `PNG 3x/ic-${first.name}@3x.png`]);
  expect(pngSize(files[`PNG 1x/ic-${first.name}.png`])).toEqual([400, 300]);
  expect(pngSize(files[`PNG 2x/ic-${first.name}@2x.png`])).toEqual([800, 600]);
  expect(pngSize(files[`PNG 3x/ic-${first.name}@3x.png`])).toEqual([1200, 900]);
  await expect(dlg).toBeHidden();

  // one format (SVG) for the second artboard: a single SVG file, not a zip
  await page.getByTestId('menu-file').click();
  await page.getByTestId('cmd-file.exportScreens').click();
  await dlg.getByTestId('screens-ab-0').uncheck();
  await dlg.getByTestId('screens-type-0').selectOption('svg');
  await expect(dlg.getByTestId('screens-remove-0')).toBeDisabled();
  const dl2 = page.waitForEvent('download');
  await dlg.getByTestId('screens-export').click();
  const svg = await dl2;
  // WebKit turns spaces in download names into underscores
  expect(svg.suggestedFilename().replace(/_/g, ' ')).toBe(`${second.name}.svg`);
  const text = (await bytes(svg)).toString('utf8');
  expect(text).toContain('<svg');
  expect(text).toContain('width="400"');

  // nothing chosen: Export is disabled
  await page.keyboard.press(`${mod}+Alt+e`);
  await dlg.getByTestId('screens-all').uncheck();
  await expect(dlg.getByTestId('screens-export')).toBeDisabled();
  await expect(dlg.getByTestId('screens-summary')).toContainText('0');
});
