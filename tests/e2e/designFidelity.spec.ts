import { test, expect, type Page } from '@playwright/test';
import { engineEval } from './helpers';

/**
 * The owner's design (1440 × 878 at 100 %): the measured boxes of its regions, its A3 artboard at
 * 59.12 %, and the custom drop-down lists that replace the browser's own pop-ups. Then the same
 * layout at the six window sizes of the brief: no sideways scrolling, no bar over another bar, and
 * the artboard keeps its proportions and stays clear of the scroll bar.
 */

async function openLink(page: Page): Promise<void> {
  await page.goto('./favicon.svg');
  await page.evaluate(async () => {
    localStorage.clear();
    await new Promise<void>((res) => {
      const r = indexedDB.deleteDatabase('formative');
      r.onsuccess = r.onerror = r.onblocked = () => res();
    });
  });
  await page.goto('./');
  await expect(page.getByTestId('viewport')).toBeVisible();
  await page.waitForFunction(() => !!(window as unknown as { __formative?: unknown }).__formative);
  // the start-up fit runs a frame after the document opens: wait for two frames, then for a view that holds still
  await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
  let last = '';
  await expect.poll(async () => {
    const v = JSON.stringify(await engineEval(page, '(e) => e.active().viewport'));
    const same = v === last;
    last = v;
    return same;
  }, { intervals: [100] }).toBe(true);
}

type Box = [number, number, number, number];
async function box(page: Page, selector: string): Promise<Box> {
  const b = await page.locator(selector).first().boundingBox();
  expect(b, selector).not.toBeNull();
  return [b!.x, b!.y, b!.width, b!.height];
}
function near(actual: Box, expected: Box, label: string, tol = 2): void {
  for (let i = 0; i < 4; i++) expect(Math.abs(actual[i] - expected[i]), `${label} [${i}] ${actual[i]} vs ${expected[i]}`).toBeLessThanOrEqual(tol);
}

test.describe('Design fidelity at 1440 × 878', () => {
  test.use({ viewport: { width: 1440, height: 878 } });

  test('regions, menu titles and the A3 artboard sit where the design has them (± 2 px)', async ({ page }) => {
    await openLink(page);
    near(await box(page, '.menubar'), [0, 0, 1440, 30], 'menu bar');
    near(await box(page, '[data-testid=optionsbar]'), [0, 30, 1440, 36], 'control bar');
    near(await box(page, '.toolbar'), [0, 66, 82, 812], 'toolbar');
    near(await box(page, '[data-testid=viewport]'), [82, 98, 1046, 732], 'canvas');
    near(await box(page, '.statusbar'), [82, 830, 1046, 48], 'status bar');
    near(await box(page, '[data-testid=panel-strip]'), [1128, 66, 47, 812], 'icon strip');
    near(await box(page, '.dock'), [1175, 66, 265, 812], 'dock');
    const tab = await box(page, '[data-testid=doc-tab]');
    near([tab[0], tab[1], 0, tab[3]], [82, 66, 0, 30], 'document tab');
    // the nine titles start where the design's words start (each title has 7 px before its word)
    const lefts = await page.locator('.menus > .menu > .menu-title').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().left + 7));
    expect(lefts).toHaveLength(9);
    [99, 155, 214, 275, 332, 390, 449, 508, 571].forEach((x, i) => expect(Math.abs(lefts[i] - x), `title ${i + 1}`).toBeLessThanOrEqual(2));
    // A3 at 59.12 %: the artboard's border runs 356.6–853.9 × 118.7–821.7 in the design
    const v = await engineEval<{ zoom: number; panX: number; panY: number }>(page, '(e) => e.active().viewport');
    expect(v.zoom).toBeCloseTo(0.5912, 4);
    const ab: Box = [82 + v.panX, 98 + v.panY, 842 * v.zoom, 1191 * v.zoom];
    near(ab, [356.6, 118.7, 853.9 - 356.6, 821.7 - 118.7], 'artboard');
    await expect(page.getByTestId('doc-tab-meta')).toHaveText(/^59\.12 % /);
  });

  test('the first visit has one unread notice: where the work is kept', async ({ page }) => {
    await openLink(page);
    const bell = page.getByTestId('menubar-notices');
    await expect(bell.locator('.notice-dot')).toBeVisible();
    await bell.click();
    await expect(page.getByTestId('notices-pop')).toContainText(/IndexedDB/);
    await page.keyboard.press('Escape');
    await expect(bell.locator('.notice-dot')).toHaveCount(0);
  });
});

test.describe('Drop-down lists use the app pop-up, not the browser one', () => {
  test.use({ viewport: { width: 1440, height: 878 } });

  test('mouse, keyboard, Escape, outside click; the choice reaches the document; no tool keys leak', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await openLink(page);
    const units = page.getByTestId('props-units');
    const pop = page.getByTestId('select-pop');
    const docUnits = () => engineEval<string>(page, '(e) => e.active().doc.units');
    expect(await units.inputValue()).toBe('mm');

    // a click opens the list under the field, with focus in it and the current value marked
    await units.click();
    await expect(pop).toBeVisible();
    await expect(pop).toHaveAttribute('role', 'listbox');
    await expect(pop).toBeFocused();
    const opts = pop.getByRole('option');
    await expect(opts).toHaveCount(5);
    await expect(pop.locator('[aria-selected=true]')).toHaveCount(1);
    const [sb, pb] = [await units.boundingBox(), await pop.boundingBox()];
    expect(pb!.y).toBeGreaterThanOrEqual(sb!.y + sb!.height - 1);
    // rows are at least 24 px tall (WCAG 2.2 target size)
    expect((await opts.first().boundingBox())!.height).toBeGreaterThanOrEqual(24);

    // arrows and Enter choose; focus returns to the field; the document follows
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(pop).toHaveCount(0);
    await expect(units).toBeFocused();
    expect(await units.inputValue()).toBe('pt');
    expect(await docUnits()).toBe('pt');

    // Space opens from the keyboard, Escape closes without a change
    await page.keyboard.press(' ');
    await expect(pop).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Escape');
    await expect(pop).toHaveCount(0);
    expect(await units.inputValue()).toBe('pt');
    await expect(units).toBeFocused();

    // a mouse choice
    await units.click();
    await opts.first().click();
    await expect(pop).toHaveCount(0);
    expect(await units.inputValue()).toBe('px');
    expect(await docUnits()).toBe('px');

    // typing in the open list moves to an option; it does not switch tools
    const tool0 = await engineEval<string>(page, '(e) => e.state.tool');
    await units.click();
    await page.keyboard.press('p');
    await page.keyboard.press('Escape');
    expect(await engineEval<string>(page, '(e) => e.state.tool')).toBe(tool0);

    // a click elsewhere closes the list
    await units.click();
    await expect(pop).toBeVisible();
    await page.mouse.click(700, 400);
    await expect(pop).toHaveCount(0);

    // the field is still a real select: forms and assistive tools can set it directly
    await units.selectOption('in');
    expect(await docUnits()).toBe('in');

    // near the bottom of the window the list opens upwards
    const zoom = page.getByTestId('zoom-presets');
    await zoom.click();
    await expect(pop).toBeVisible();
    const [zb, zp] = [await zoom.boundingBox(), await pop.boundingBox()];
    expect(zp!.y + zp!.height).toBeLessThanOrEqual(zb!.y + 1);
    await page.keyboard.press('Escape');
    expect(errors).toEqual([]);
  });
});

for (const [w, h] of [[1440, 878], [1366, 768], [1280, 800], [1024, 768], [768, 1024], [390, 844]] as const) {
  test(`window ${w} × ${h}: no sideways scrolling, no bar over another, the artboard keeps its shape in view`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await openLink(page);
    const r = await page.evaluate(() => {
      const q: Record<string, string> = { menu: '.menubar', control: '[data-testid=optionsbar]', tools: '.toolbar', canvas: '[data-testid=viewport]', status: '.statusbar', strip: '[data-testid=panel-strip]', dock: '.dock' };
      const boxes: Record<string, [number, number, number, number]> = {};
      for (const [k, s] of Object.entries(q)) {
        const e = document.querySelector(s);
        if (!e) continue;
        const b = e.getBoundingClientRect();
        if (b.width && b.height && getComputedStyle(e).visibility !== 'hidden') boxes[k] = [b.x, b.y, b.width, b.height];
      }
      const bar = document.querySelector('.canvas-scroll.y')?.getBoundingClientRect();
      return { boxes, sw: document.documentElement.scrollWidth, bw: document.body.scrollWidth, iw: innerWidth, sh: document.documentElement.scrollHeight, ih: innerHeight, bar: bar ? [bar.x, bar.y, bar.width, bar.height] : null };
    });
    expect(r.sw).toBeLessThanOrEqual(r.iw);
    expect(r.bw).toBeLessThanOrEqual(r.iw);
    expect(r.sh).toBeLessThanOrEqual(r.ih);
    for (const k of ['menu', 'tools', 'canvas', 'status', 'strip']) expect(r.boxes[k], k).toBeTruthy();
    const keys = Object.keys(r.boxes);
    for (let i = 0; i < keys.length; i++)
      for (let j = i + 1; j < keys.length; j++) {
        const [a, b] = [r.boxes[keys[i]], r.boxes[keys[j]]];
        const ix = Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]);
        const iy = Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]);
        expect(ix > 0.5 && iy > 0.5, `${keys[i]} overlaps ${keys[j]}`).toBe(false);
      }
    for (const [k, b] of Object.entries(r.boxes)) expect(b[0] + b[2], `${k} right edge`).toBeLessThanOrEqual(w + 0.5);
    // the artboard: A3's proportions, fully inside the canvas and clear of the vertical scroll bar
    const v = await engineEval<{ zoom: number; panX: number; panY: number }>(page, '(e) => e.active().viewport');
    const c = r.boxes.canvas;
    const ab = [c[0] + v.panX, c[1] + v.panY, 842 * v.zoom, 1191 * v.zoom];
    expect(ab[2] / ab[3]).toBeCloseTo(842 / 1191, 4);
    expect(ab[0]).toBeGreaterThanOrEqual(c[0]);
    expect(ab[1]).toBeGreaterThanOrEqual(c[1]);
    expect(ab[1] + ab[3]).toBeLessThanOrEqual(c[1] + c[3]);
    const right = r.bar && r.bar[0] < c[0] + c[2] && r.bar[0] + r.bar[2] > c[0] ? r.bar[0] : c[0] + c[2];
    expect(ab[0] + ab[2]).toBeLessThanOrEqual(right);
  });
}
