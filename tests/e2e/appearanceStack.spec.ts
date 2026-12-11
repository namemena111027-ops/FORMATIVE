import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freshApp, newDocument, engineEval, sample, doc, mod, tool, dragWorld } from './helpers';
import { diffStats, has, parsePng } from '../helpers/images';

/**
 * Spec 1.2 — the Appearance stack (format v20), driven through the
 * Appearance panel: two strokes and a fill whose order changes the pixels,
 * a vector effect on the outer stroke alone, a blend mode on one stroke,
 * undo / redo, save and reopen, and the SVG export opened in librsvg
 * compared with the app's own PNG export.
 */

const RED = { r: 220, g: 30, b: 30, a: 1 };
const GREEN = { r: 30, g: 180, b: 30, a: 1 };
const BLUE = { r: 30, g: 30, b: 220, a: 1 };
type C = { r: number; g: number; b: number };
const near = (px: number[], c: C, tol = 24) => Math.abs(px[0] - c.r) + Math.abs(px[1] - c.g) + Math.abs(px[2] - c.b) <= tol;
const steps = (page: Page) => engineEval<number>(page, '(e) => e.active().history.entries().past.length');
const stackOf = (page: Page, id: string) => engineEval<string[]>(page, `(e) => { const n = e.active().doc.nodes['${id}']; const ids = n.appearance ? n.appearance.map((r) => r.kind + ':' + r.id) : [...n.fills.map((f) => 'fill:' + f.id), ...n.strokes.map((s) => 'stroke:' + s.id)]; return ids; }`);
/** the rows of the Appearance panel, top (drawn last) first, as kind-index */
const rows = (page: Page) => page.getByTestId('appearance-stack').locator(':scope > li').evaluateAll((els) => els.map((e) => (e.getAttribute('data-testid') ?? '').replace('appearance-', '')));

/** a 200 × 150 rectangle at (100, 100) with a red fill, a 40 px blue stroke and a 20 px green one, selected */
async function setup(page: Page): Promise<string> {
  await freshApp(page);
  await newDocument(page, 400, 350, 'Stack');
  await tool(page, 'rect');
  await dragWorld(page, 120, 120, 260, 220);
  return engineEval<string>(
    page,
    `(e) => {
      const s = e.active();
      const id = s.selection[0];
      const geo = { fillRule: 'nonzero', subpaths: [{ closed: true, points: [[100,100],[300,100],[300,250],[100,250]].map(([x, y]) => ({ x, y, inX: x, inY: y, outX: x, outY: y, kind: 'corner' })) }] };
      const st = (sid, color, width) => ({ id: sid, paint: { type: 'solid', color }, width, cap: 'butt', join: 'round', miterLimit: 10, dash: [], dashOffset: 0, align: 'center', opacity: 1, enabled: true, widthProfile: null });
      s.execute('setup', (d) => {
        const n = d.nodes[id];
        return { ...d, nodes: { ...d.nodes, [id]: { ...n, transform: [1,0,0,1,0,0], geometry: geo, shape: null,
          fills: [{ id: 'fRed', paint: { type: 'solid', color: ${JSON.stringify(RED)} }, opacity: 1, enabled: true }],
          strokes: [st('sWide', ${JSON.stringify(BLUE)}, 40), st('sNarrow', ${JSON.stringify(GREEN)}, 20)], rev: n.rev + 1 } } };
      });
      e.setTool('select');
      e.select([id]);
      return id;
    }`,
  );
}
type AnyNode = Record<string, unknown> & { fills: unknown[]; strokes: Array<Record<string, unknown>> };
const node = async (page: Page, id: string) => (await doc(page)).nodes[id] as unknown as AnyNode;

test.describe('Appearance stack (spec 1.2)', () => {
  test('two strokes and a fill: the panel lists them in drawing order; moving a row changes the pixels; one undo step each', async ({ page }) => {
    const id = await setup(page);
    await expect(page.getByTestId('appearance-panel')).toBeVisible();
    // top row = drawn last: narrow green, wide blue, red fill
    expect(await rows(page)).toEqual(['stroke-1', 'stroke-0', 'fill-0']);
    // on the edge the narrow green stroke is on top; 15 px outside only the wide blue one reaches; inside: red
    await expect.poll(async () => near(await sample(page, 200, 100), GREEN)).toBe(true);
    expect(near(await sample(page, 200, 85), BLUE)).toBe(true);
    expect(near(await sample(page, 200, 108), GREEN)).toBe(true);
    expect(near(await sample(page, 200, 175), RED)).toBe(true);

    // Move up twice: the fill goes to the top and covers the inner half of both strokes
    const n0 = await steps(page);
    await page.getByTestId('appearance-up-fill-0').click();
    await page.getByTestId('appearance-up-fill-0').click();
    expect(await rows(page)).toEqual(['fill-0', 'stroke-1', 'stroke-0']);
    expect(await steps(page)).toBe(n0 + 2);
    await expect.poll(async () => near(await sample(page, 200, 108), RED)).toBe(true);
    expect(near(await sample(page, 200, 95), GREEN)).toBe(true);
    expect(near(await sample(page, 200, 85), BLUE)).toBe(true);
    // the move is announced for screen readers
    await expect(page.locator('.appearance [aria-live="polite"]')).toContainText(/3/);

    // drag the wide blue stroke's grip onto the top row: it hides the green one everywhere
    await page.getByTestId('appearance-grip-stroke-0').dragTo(page.getByTestId('appearance-fill-0'));
    expect(await rows(page)).toEqual(['stroke-0', 'fill-0', 'stroke-1']);
    expect(await stackOf(page, id)).toEqual(['stroke:sNarrow', 'fill:fRed', 'stroke:sWide']);
    expect(await steps(page)).toBe(n0 + 3);
    await expect.poll(async () => near(await sample(page, 200, 95), BLUE)).toBe(true);
    expect(near(await sample(page, 200, 105), BLUE)).toBe(true);
    expect(near(await sample(page, 200, 175), RED)).toBe(true);

    // undo walks back through each order exactly; redo goes forward again
    await page.keyboard.press(`${mod}+z`);
    expect(await stackOf(page, id)).toEqual(['stroke:sWide', 'stroke:sNarrow', 'fill:fRed']);
    await expect.poll(async () => near(await sample(page, 200, 95), GREEN)).toBe(true);
    await page.keyboard.press(`${mod}+z`);
    await page.keyboard.press(`${mod}+z`);
    expect(await stackOf(page, id)).toEqual(['fill:fRed', 'stroke:sWide', 'stroke:sNarrow']);
    expect((await node(page, id)).appearance).toBeUndefined();
    await expect.poll(async () => near(await sample(page, 200, 108), GREEN)).toBe(true);
    await page.keyboard.press(`${mod}+Shift+z`);
    await page.keyboard.press(`${mod}+Shift+z`);
    await page.keyboard.press(`${mod}+Shift+z`);
    expect(await stackOf(page, id)).toEqual(['stroke:sNarrow', 'fill:fRed', 'stroke:sWide']);
    await expect.poll(async () => near(await sample(page, 200, 95), BLUE)).toBe(true);
    // the first and last rows cannot move further
    await expect(page.getByTestId('appearance-up-stroke-0')).toBeDisabled();
    await expect(page.getByTestId('appearance-down-stroke-1')).toBeDisabled();
  });

  test('Roughen on the outer stroke alone: its outline changes, the fill and the other stroke are untouched; blend mode per stroke', async ({ page }) => {
    const id = await setup(page);
    // the narrow green stroke under the fill, the wide blue one at the bottom: only the outer halves of the strokes show
    await page.getByTestId('appearance-up-fill-0').click();
    await page.getByTestId('appearance-up-fill-0').click();
    const grid = () =>
      page.evaluate(() => {
        const f = (window as unknown as { __formative: { sample(x: number, y: number): number[] } }).__formative;
        const out: number[][] = [];
        for (let y = 60; y <= 290; y += 5) for (let x = 60; x <= 340; x += 5) out.push(f.sample(x, y).slice(0, 3));
        return out;
      });
    await page.waitForTimeout(100);
    const before = await grid();
    const geom = () => engineEval<{ fill: unknown; narrow: unknown; wide: unknown; node: unknown }>(page, `(e) => ({ fill: e.active().doc.nodes['${id}'].fills[0], narrow: e.active().doc.nodes['${id}'].strokes[1], wide: e.active().doc.nodes['${id}'].strokes[0], node: e.active().doc.nodes['${id}'].geometry })`);
    const g0 = await geom();

    // open the wide stroke's editor and add Roughen to it
    const n0 = await steps(page);
    await page.getByTestId('stroke-swatch-0').click();
    await page.getByTestId('paint-add-effect-stroke-0').selectOption('roughen');
    expect(await steps(page)).toBe(n0 + 1);
    const g1 = await geom();
    expect((g1.wide as { pathEffects: Array<{ type: string }> }).pathEffects.map((x) => x.type)).toEqual(['roughen']);
    // nothing else in the document changed: the fill, the narrow stroke and the path itself
    expect(g1.fill).toEqual(g0.fill);
    expect(g1.narrow).toEqual(g0.narrow);
    expect(g1.node).toEqual(g0.node);
    expect((await node(page, id)).pathEffects).toBeUndefined();
    // the summary shows on the row once the editor closes
    await page.getByTestId('stroke-swatch-0').click();
    await expect(page.getByTestId('appearance-stroke-0').locator('.appearance-summary')).toContainText(/Roughen|粗糙/);

    await page.waitForTimeout(100);
    const after = await grid();
    // pixels well inside (fill only) and far outside (nothing) are unchanged; along the edge the roughened blue stroke moved
    let changed = 0, insideChanged = 0, outsideChanged = 0;
    for (let k = 0, y = 60; y <= 290; y += 5)
      for (let x = 60; x <= 340; x += 5, k++) {
        const d = before[k].some((v, c) => Math.abs(v - after[k][c]) > 8);
        if (!d) continue;
        changed++;
        if (x > 130 && x < 270 && y > 130 && y < 220) insideChanged++;
        if (x < 70 || x > 330 || y < 70 || y > 280) outsideChanged++;
      }
    expect(changed).toBeGreaterThan(20);
    expect(insideChanged).toBe(0);
    expect(outsideChanged).toBe(0);

    // undo removes the effect and restores every pixel
    await page.keyboard.press(`${mod}+z`);
    expect((await geom()).wide).toEqual(g0.wide);
    await expect.poll(grid).toEqual(before);
    await page.keyboard.press(`${mod}+Shift+z`);

    // Multiply on the narrow green stroke: where it lies over the blue one, the colours multiply
    await page.getByTestId('stroke-swatch-1').click();
    await page.getByTestId('paint-blend-stroke-1').selectOption('multiply');
    expect((await node(page, id)).strokes[1].blendMode).toBe('multiply');
    // 5 px outside the edge: green (narrow) over blue (wide), multiplied: very dark
    await expect.poll(async () => (await sample(page, 200, 95)).slice(0, 3).every((v) => v < 40)).toBe(true);
  });

  test('save and reopen keeps the order, blend modes and effects, and draws the same pixels; SVG in librsvg matches the PNG export', async ({ page }) => {
    test.setTimeout(120_000);
    const id = await setup(page);
    await page.getByTestId('appearance-up-fill-0').click();
    await page.getByTestId('stroke-swatch-0').click();
    await page.getByTestId('paint-add-effect-stroke-0').selectOption('zigZag');
    await page.getByTestId('stroke-swatch-0').click();
    await page.getByTestId('stroke-swatch-1').click();
    await page.getByTestId('paint-blend-stroke-1').selectOption('multiply');
    const grid = () =>
      page.evaluate(() => {
        const f = (window as unknown as { __formative: { sample(x: number, y: number): number[] } }).__formative;
        const out: number[] = [];
        for (let y = 40; y <= 310; y += 6) for (let x = 40; x <= 360; x += 6) out.push(...f.sample(x, y));
        return out;
      });
    await page.waitForTimeout(150);
    const before = await node(page, id);
    const pixels = await grid();

    await page.keyboard.press(`${mod}+s`);
    await expect(page.getByTestId('save-state')).toHaveText(/Saved|已保存/);
    await page.reload();
    await expect(page.getByTestId('home')).toBeVisible();
    await page.getByTestId('project-card').first().locator('.project-thumb').click();
    await expect(page.getByTestId('viewport')).toBeVisible();
    // opening reads the project from IndexedDB: the editor frame can show before the document is there
    await expect.poll(() => engineEval<boolean>(page, '(e) => !!e.active()')).toBe(true);
    const after = await node(page, id);
    expect(after.appearance).toEqual(before.appearance);
    expect(after.fills).toEqual(before.fills);
    expect(after.strokes).toEqual(before.strokes);
    await expect.poll(grid, { timeout: 10_000 }).toEqual(pixels);

    // SVG export opened in librsvg vs the app's PNG export of the same artboard
    test.skip(!has('rsvg-convert'), 'rsvg-convert (librsvg) is not installed');
    const exportBytes = async (format: 'png' | 'svg') => {
      await page.keyboard.press('Control+Shift+e');
      await page.getByTestId('export-format').selectOption(format);
      const dl = page.waitForEvent('download');
      await page.getByTestId('do-export').click();
      const file = await dl;
      return Buffer.concat(await (await file.createReadStream())!.toArray());
    };
    const png = parsePng(await exportBytes('png'));
    const dir = mkdtempSync(join(tmpdir(), 'formative-stack-e2e-'));
    const svgFile = join(dir, 'stack.svg');
    const svg = await exportBytes('svg');
    expect(svg.toString('utf8')).toContain('mix-blend-mode:multiply');
    writeFileSync(svgFile, svg);
    const rendered = parsePng(execFileSync('rsvg-convert', ['-f', 'png', svgFile], { maxBuffer: 1 << 26 }));
    const st = diffStats(png, rendered);
    const tol = diffStats(png, rendered, 1);
    console.log(`appearance stack SVG vs PNG: exact mean ${st.mean.toFixed(2)}, >48 ${(st.over48 * 100).toFixed(3)} %; 1-px tolerant mean ${tol.mean.toFixed(2)}, >48 ${(tol.over48 * 100).toFixed(3)} %`);
    expect(tol.mean).toBeLessThan(1);
    expect(tol.over48).toBeLessThan(0.001);
  });

  test('PDF: an object whose stroke has its own blend mode is drawn as an image, and the export report says so', async ({ page }) => {
    await setup(page);
    await page.getByTestId('stroke-swatch-1').click();
    await page.getByTestId('paint-blend-stroke-1').selectOption('screen');
    await page.keyboard.press('Control+Shift+e');
    await page.getByTestId('export-format').selectOption('pdf');
    const dl = page.waitForEvent('download');
    await page.getByTestId('do-export').click();
    await dl;
    await expect(page.getByTestId('export-report')).toContainText('blend modes of their own');
  });
});
