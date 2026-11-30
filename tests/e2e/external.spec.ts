import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freshApp, engineEval } from './helpers';
import { diffStats, has, parsePng } from '../helpers/images';

/**
 * Real documents (every built-in template: vectors, gradients, text, pixel
 * layers, masks, effects, blend modes) exported as PDF from the app and
 * rasterized by Poppler's Cairo backend (pdftocairo) must match the app's own
 * PNG export of the same artboard. This checks the PDF in software we did not
 * write (§87). Poppler's Splash backend (pdftoppm) is not used for the pixel
 * comparison: when it downsamples an embedded image it shifts it by about half
 * a device pixel (verified against the image data inside our PDF, whose edges
 * are where they should be), which would make the comparison measure Splash.
 */
async function exportBytes(page: Page, format: 'png' | 'pdf' | 'svg', scale = 1): Promise<Buffer> {
  await page.keyboard.press('Control+Shift+e');
  await page.getByTestId('export-format').selectOption(format);
  if (format === 'png') await page.getByTestId('export-scale').selectOption(String(scale));
  const dl = page.waitForEvent('download');
  await page.getByTestId('do-export').click();
  const file = await dl;
  return Buffer.concat(await (await file.createReadStream())!.toArray());
}

const TEMPLATES = ['poster', 'logo', 'photo', 'social', 'hybrid'];
const dir = process.env.EXT_DEBUG_DIR ?? mkdtempSync(join(tmpdir(), 'formative-e2e-ext-'));

test.describe('PDF export opened in Poppler', () => {
  test.skip(!has('pdftocairo'), 'pdftocairo (Poppler) is not installed');

  for (const id of TEMPLATES) {
    test(`template "${id}": Poppler rendering of the PDF matches the PNG export`, async ({ page }) => {
      await freshApp(page);
      await page.getByTestId(`home-template-${id}`).click();
      await expect(page.getByTestId('home')).toBeHidden();
      await page.waitForTimeout(300);
      const ppi = await engineEval<number>(page, `(e) => e.active().doc.ppi`);
      // compared at 2×: the PDF embeds rasterized parts (text included) at 2×, and
      // the browser hints glyphs differently at 1× and 2×
      const pngBytes = await exportBytes(page, 'png', 2);
      if (process.env.EXT_DEBUG_DIR) writeFileSync(join(dir, `${id}-app.png`), pngBytes);
      const png = parsePng(pngBytes);
      const pdf = await exportBytes(page, 'pdf');
      expect(pdf.subarray(0, 8).toString('latin1')).toBe('%PDF-1.4');
      const file = join(dir, `${id}.pdf`);
      writeFileSync(file, pdf);
      execFileSync('pdftocairo', ['-png', '-r', String(ppi * 2), '-singlefile', file, join(dir, id)], { stdio: ['ignore', 'ignore', 'pipe'] });
      const rendered = parsePng(readFileSync(join(dir, `${id}.png`)));
      const st = diffStats(png, rendered);
      const tol = diffStats(png, rendered, 1);
      test.info().annotations.push({ type: 'diff', description: `${id}: exact mean ${st.mean.toFixed(2)}, >48 ${(st.over48 * 100).toFixed(2)} %; 1-px tolerant mean ${tol.mean.toFixed(2)}, >48 ${(tol.over48 * 100).toFixed(3)} %` });
      console.log(test.info().annotations.at(-1)!.description);
      // Edges are antialiased by two different rasterizers and rasterized
      // parts are embedded at 2×, so a few edge pixels may differ; the image
      // as a whole must agree closely.
      // measured: mean 0.00–0.57 of 255, no pixel off by more than 48
      expect(st.mean).toBeLessThan(1.5);
      expect(st.over48).toBeLessThan(0.001);
      expect(tol.over48).toBeLessThan(0.0001);
    });
  }
});

/** Open a template with text and adjustment layers hidden, export it as PNG (1×) and SVG. */
async function templatePngAndSvg(page: Page, id: string) {
  await freshApp(page);
  await page.getByTestId(`home-template-${id}`).click();
  await expect(page.getByTestId('home')).toBeHidden();
  await page.waitForTimeout(300);
  // An SVG resolves font-family through the reader's own fonts (librsvg: the
  // system fontconfig; <img>: no web fonts at all), where the app's bundled
  // Inter is not available, so glyphs would legitimately differ; adjustment
  // layers cannot be expressed in SVG at all (reported on export).
  await engineEval(page, `(e) => { const s = e.active(); s.execute('hide', (d) => ({ ...d, nodes: Object.fromEntries(Object.entries(d.nodes).map(([k, n]) => [k, n.type === 'text' || n.type === 'adjustment' ? { ...n, visible: false } : n])) })); }`);
  const pngBytes = await exportBytes(page, 'png');
  if (process.env.EXT_DEBUG_DIR) writeFileSync(join(dir, `${id}-app-notext.png`), pngBytes);
  return { png: parsePng(pngBytes), svg: await exportBytes(page, 'svg') };
}

function expectClose(png: ReturnType<typeof parsePng>, rendered: ReturnType<typeof parsePng>, label: string) {
  const st = diffStats(png, rendered);
  const tol = diffStats(png, rendered, 1);
  console.log(`${label}: exact mean ${st.mean.toFixed(2)}, >48 ${(st.over48 * 100).toFixed(2)} %; 1-px tolerant mean ${tol.mean.toFixed(2)}, >48 ${(tol.over48 * 100).toFixed(3)} %`);
  expect(st.mean).toBeLessThan(1.5);
  expect(st.over48).toBeLessThan(0.001);
  expect(tol.over48).toBeLessThan(0.0001);
}

test.describe('SVG export opened in librsvg', () => {
  test.skip(!has('rsvg-convert'), 'rsvg-convert (librsvg) is not installed');
  for (const id of TEMPLATES) {
    test(`template "${id}": librsvg rendering of the SVG matches the PNG export (text hidden)`, async ({ page }) => {
      const { png, svg } = await templatePngAndSvg(page, id);
      const file = join(dir, `${id}.svg`);
      writeFileSync(file, svg);
      const out = execFileSync('rsvg-convert', ['-f', 'png', file], { maxBuffer: 256 * 1024 * 1024 });
      if (process.env.EXT_DEBUG_DIR) writeFileSync(join(dir, `${id}-rsvg.png`), out);
      expectClose(png, parsePng(out), `${id} svg in librsvg`);
    });
  }
});

test.describe('SVG export opened by the browser as an image', () => {
  for (const id of TEMPLATES) {
    test(`template "${id}": <img> rendering of the SVG matches the PNG export (text hidden)`, async ({ page }) => {
      const { png, svg } = await templatePngAndSvg(page, id);
      const dataUrl = await page.evaluate(async (text) => {
        const url = URL.createObjectURL(new Blob([text], { type: 'image/svg+xml' }));
        const img = new Image();
        img.src = url;
        await img.decode();
        const c = document.createElement('canvas');
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        c.getContext('2d')!.drawImage(img, 0, 0);
        URL.revokeObjectURL(url);
        return c.toDataURL('image/png');
      }, svg.toString('utf8'));
      expectClose(png, parsePng(Buffer.from(dataUrl.split(',')[1], 'base64')), `${id} svg in browser`);
    });
  }
});

test.describe('PDF import (IO-15)', () => {
  for (const id of ['logo', 'hybrid']) {
    test(`template "${id}": export PDF, import it again, and the import looks like the original`, async ({ page }) => {
      await freshApp(page);
      await page.getByTestId(`home-template-${id}`).click();
      await expect(page.getByTestId('home')).toBeHidden();
      await page.waitForTimeout(300);
      const original = parsePng(await exportBytes(page, 'png'));
      const pdf = await exportBytes(page, 'pdf');
      await page.getByTestId('file-open').setInputFiles({ name: `${id}.pdf`, mimeType: 'application/pdf', buffer: pdf });
      await expect(page.getByTestId('doc-tab')).toHaveCount(2);
      // the import report lists what was converted
      await expect(page.getByTestId('dialog-report')).toBeVisible();
      await page.keyboard.press('Escape');
      await page.waitForTimeout(500);
      const reimported = parsePng(await exportBytes(page, 'png'));
      const st = diffStats(original, reimported);
      const tol = diffStats(original, reimported, 1);
      console.log(`${id} pdf round trip: exact mean ${st.mean.toFixed(2)}, >48 ${(st.over48 * 100).toFixed(2)} %; 1-px tolerant >48 ${(tol.over48 * 100).toFixed(3)} %`);
      // vectors come back as vectors; rasterized parts (text, gradients, effects) as 2x images
      expect(st.mean).toBeLessThan(3);
      expect(tol.over48).toBeLessThan(0.005);
    });
  }

  test('a PDF-compatible .ai file opens through its PDF content, with an Illustrator note in the report', async ({ page }) => {
    await freshApp(page);
    await page.getByTestId('home-template-logo').click();
    await expect(page.getByTestId('home')).toBeHidden();
    const pdf = await exportBytes(page, 'pdf');
    await page.getByTestId('file-open').setInputFiles({ name: 'logo.ai', mimeType: 'application/postscript', buffer: pdf });
    await expect(page.getByTestId('doc-tab')).toHaveCount(2);
    await expect(page.getByTestId('dialog-report')).toContainText(/Illustrator/);
  });
});
