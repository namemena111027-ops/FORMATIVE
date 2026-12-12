import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { freshApp } from './helpers';

/**
 * Phase 1 UI foundation (docs/design-system.md, docs/phase1-ui-report.md):
 * the workspace fits every width in the spec without sideways scrolling, every menu can be
 * reached and opens inside the window, panel headers hold their buttons, the design tokens
 * exist in both themes, reduced motion turns transitions off, and controls meet the
 * WCAG 2.2 AA target size (2.5.8) with a mouse and with touch.
 */
const WIDTHS: Array<[number, number]> = [[320, 640], [375, 812], [390, 844], [430, 932], [768, 1024], [1024, 768], [1280, 800], [1440, 900], [1920, 1080]];

async function openHybrid(page: Page) {
  await freshApp(page);
  await page.getByTestId('home-template-hybrid').click();
  await expect(page.getByTestId('home')).toBeHidden();
  await expect(page.getByTestId('viewport')).toBeVisible();
}

async function selectFirstPath(page: Page) {
  await page.evaluate(() => {
    const e = (window as unknown as { __formative: { engine: { active(): { doc: { nodes: Record<string, { id: string; type: string }> } }; select(ids: string[]): void } } }).__formative.engine;
    const ids = Object.values(e.active().doc.nodes).filter((n) => n.type === 'path').map((n) => n.id);
    e.select([ids[0]]);
  });
}

/** WCAG 2.5.8: a target under 24 × 24 passes only if a 24 px circle on its centre touches no other target
 *  (nor the circle of another small target). A checkbox inside a label of at least 24 × 24 counts as that label. */
function targetSizeFailures(page: Page) {
  return page.evaluate(() => {
    const all = [...document.querySelectorAll<HTMLElement>('button, input, select, textarea, [role=button], [role=tab], [role=menuitem]')];
    const rects = all
      .map((e) => ({ e, r: e.getBoundingClientRect() }))
      .filter(({ e, r }) => {
        if (!(r.width > 0 && r.height > 0)) return false;
        const x = Math.min(innerWidth - 1, Math.max(0, r.x + r.width / 2));
        const y = Math.min(innerHeight - 1, Math.max(0, r.y + r.height / 2));
        const top = document.elementFromPoint(x, y);
        return !!top && (top === e || e.contains(top) || top.contains(e));
      });
    const small = rects.filter(({ r }) => r.width < 24 || r.height < 24);
    const centre = (r: DOMRect) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
    const touches = (c: { x: number; y: number }, r: DOMRect) => {
      const dx = Math.max(r.x - c.x, 0, c.x - (r.x + r.width));
      const dy = Math.max(r.y - c.y, 0, c.y - (r.y + r.height));
      return dx * dx + dy * dy < 144;
    };
    return small
      .filter(({ e, r }) => {
        const label = e.closest('label');
        if (label) {
          const l = label.getBoundingClientRect();
          if (l.width >= 24 && l.height >= 24) return false;
        }
        const c = centre(r);
        return rects.some((o) => o.e !== e && !(label && label.contains(o.e)) && (small.includes(o) ? Math.hypot(centre(o.r).x - c.x, centre(o.r).y - c.y) < 24 : touches(c, o.r)));
      })
      .map(({ e, r }) => `${e.dataset.testid || e.getAttribute('aria-label') || e.className} ${Math.round(r.width)}×${Math.round(r.height)}`);
  });
}

test.describe('UI foundation (phase 1)', () => {
  test('no sideways scrolling at any spec width; the menubar keeps its right-hand controls in view', async ({ page }) => {
    await freshApp(page);
    for (const [w, h] of WIDTHS) {
      await page.setViewportSize({ width: w, height: h });
      const ovf = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      expect(ovf, `home ${w}×${h}`).toBeLessThanOrEqual(0);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByTestId('home-template-hybrid').click();
    await expect(page.getByTestId('viewport')).toBeVisible();
    await selectFirstPath(page);
    for (const [w, h] of WIDTHS) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(50);
      const m = await page.evaluate(() => {
        const right = document.querySelector('.menubar-right')!.getBoundingClientRect();
        return { ovf: document.documentElement.scrollWidth - innerWidth, rightEdge: right.right, W: innerWidth };
      });
      expect(m.ovf, `editor ${w}×${h}`).toBeLessThanOrEqual(0);
      expect(m.rightEdge, `workspace / language / theme in view at ${w}`).toBeLessThanOrEqual(m.W);
      await expect(page.getByTestId('workspace-select')).toBeInViewport();
    }
  });

  for (const [w, h] of [[375, 812], [768, 1024], [1280, 800]] as Array<[number, number]>) {
    test(`every menu opens inside the window and its items can be clicked (${w}×${h})`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await openHybrid(page);
      for (const m of ['file', 'edit', 'image', 'object', 'layer', 'type', 'select', 'filter', 'effect', 'view', 'window', 'help']) {
        const title = page.getByTestId(`menu-${m}`);
        await title.scrollIntoViewIfNeeded();
        await title.click();
        const pop = page.getByTestId(`menu-pop-${m}`);
        await expect(pop).toBeVisible();
        const box = (await pop.boundingBox())!;
        expect(box.x, `${m} left edge`).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width, `${m} right edge`).toBeLessThanOrEqual(w + 0.5);
        // the first item is the top-most element at its centre (not hidden behind panels or clipped)
        const hit = await pop.locator('.menu-item').first().evaluate((el) => {
          const r = el.getBoundingClientRect();
          const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          return !!top && (top === el || el.contains(top));
        });
        expect(hit, `${m}: first item reachable`).toBe(true);
        await page.keyboard.press('Escape');
        await expect(pop).toBeHidden();
      }
      // a command deep in a submenu still runs (Object ▸ Artboards ▸ Fit to Artwork Bounds)
      await page.getByTestId('menu-object').scrollIntoViewIfNeeded();
      await page.getByTestId('menu-object').click();
      const sub = page.locator('.menu-sub', { has: page.getByTestId('cmd-object.artboard.fitArtwork') }).locator('.has-sub');
      if (w <= 760) await sub.click();
      else await sub.hover();
      await expect(page.getByTestId('cmd-object.artboard.fitArtwork')).toBeInViewport();
      await page.getByTestId('cmd-object.artboard.fitArtwork').click();
      await expect(page.getByTestId('menu-pop-object')).toBeHidden();
    });
  }

  test('panel headers keep their actions on one row inside the header', async ({ page }) => {
    await openHybrid(page);
    const bad = await page.evaluate(() =>
      [...document.querySelectorAll('.panel-head')].flatMap((h) => {
        const hb = h.getBoundingClientRect();
        return [...h.querySelectorAll('.panel-actions > *')].filter((a) => {
          const r = a.getBoundingClientRect();
          return r.height > 0 && (r.top < hb.top - 0.5 || r.bottom > hb.bottom + 0.5);
        }).map(() => h.textContent?.trim().slice(0, 20));
      }),
    );
    expect(bad).toEqual([]);
  });

  test('Properties transform fields show whole values in the narrow (260 px) dock; Layers keeps the Opacity label', async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 1024 });
    await openHybrid(page);
    await selectFirstPath(page);
    for (const id of ['prop-x', 'prop-y', 'prop-w', 'prop-h', 'prop-rotation', 'prop-shear']) {
      const fit = await page.getByTestId(id).evaluate((el) => {
        const i = (el.tagName === 'INPUT' ? el : el.querySelector('input')) as HTMLInputElement;
        return { value: i.value, fits: i.scrollWidth <= i.clientWidth };
      });
      expect(fit.fits, `${id} = ${fit.value}`).toBe(true);
    }
    const label = page.getByTestId('layers-panel').locator('.layer-props .field-label').first();
    const cut = await label.evaluate((el) => el.scrollWidth > el.clientWidth);
    expect(cut, 'Opacity label not cut off').toBe(false);
  });

  test('status-bar zoom field: typing a value applies it (Enter, Tab), "%" is optional, Escape cancels', async ({ page }) => {
    await openHybrid(page);
    // let the first fit-to-window settle, then make animation frames come late, as on a slow machine: typing right
    // after Enter must not depend on the next frame (debug-log #118: the value used to be selected in the next
    // frame, so on CI the first typed key was lost)
    await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
    await page.evaluate(() => {
      const raf = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (cb) => raf(() => setTimeout(() => cb(performance.now()), 60));
    });
    const f = page.getByTestId('zoom-input');
    const zoom = () => page.evaluate(() => (window as unknown as { __formative: { engine: { active(): { viewport: { zoom: number } } } } }).__formative.engine.active().viewport.zoom);
    await f.fill('400');
    await f.press('Enter');
    expect(await zoom()).toBe(4);
    await expect(f).toHaveValue('400%');
    // the whole value is selected after Enter: the next typed number replaces it
    await page.keyboard.type('75%');
    await page.keyboard.press('Tab');
    expect(await zoom()).toBe(0.75);
    await expect(f).toHaveValue('75%');
    // clicking the field selects the value, so typing replaces rather than appends — also where the mouseup of the
    // focusing click puts the caret at the end, as WebKit does (debug-log #121); simulated here in every browser.
    // The field must not have focus before the click (in Firefox, Tab from the last control on the page keeps it)
    await f.blur();
    await page.evaluate(() => {
      const collapse = (e: MouseEvent) => {
        const el = e.target as HTMLInputElement;
        if (el?.dataset?.testid === 'zoom-input') el.setSelectionRange(el.value.length, el.value.length);
        document.removeEventListener('mouseup', collapse, true);
      };
      document.addEventListener('mouseup', collapse, true);
    });
    await f.click();
    await page.keyboard.type('250');
    await page.keyboard.press('Enter');
    expect(await zoom()).toBe(2.5);
    // Tab applies the value even when focus stays in the field (debug-log #120: Firefox, where the field is the
    // last control on the page); here the Tab's default action is cancelled so focus stays in every browser
    await page.evaluate(() => {
      const keep = (e: KeyboardEvent) => {
        if (e.key !== 'Tab') return;
        e.preventDefault();
        document.removeEventListener('keydown', keep, true);
      };
      document.addEventListener('keydown', keep, true);
    });
    await page.keyboard.type('300');
    await page.keyboard.press('Tab');
    expect(await zoom()).toBe(3);
    await expect(f).toBeFocused();
    await expect(f).toHaveValue('300%');
    // focus stayed: the new value is selected as after Enter, so typing replaces it
    await page.keyboard.type('250');
    await page.keyboard.press('Enter');
    expect(await zoom()).toBe(2.5);
    await f.fill('900');
    await f.press('Escape');
    expect(await zoom()).toBe(2.5);
    await expect(f).toHaveValue('250%');
    await expect(f).not.toBeFocused();
    // nonsense is ignored
    await f.fill('abc');
    await f.press('Enter');
    expect(await zoom()).toBe(2.5);
  });

  test('design tokens exist in both themes; colour tokens change with the theme', async ({ page }) => {
    await openHybrid(page);
    const read = () =>
      page.evaluate(() => {
        const cs = getComputedStyle(document.documentElement);
        const names = ['--bg', '--panel', '--panel-2', '--panel-elevated', '--input', '--border', '--border-strong', '--separator', '--text', '--muted', '--text-3', '--accent', '--accent-fill', '--accent-hover', '--accent-pressed', '--selection', '--focus-ring', '--hover', '--pressed', '--ok', '--warn', '--danger', '--pasteboard', '--sp-1', '--sp-2', '--sp-4', '--r-sm', '--r-lg', '--fs-sm', '--fs-md', '--ctl-md', '--hit-min', '--dur-fast', '--dur-std', '--ease-standard', '--ease-entrance', '--ease-exit', '--disabled-opacity'];
        return Object.fromEntries(names.map((n) => [n, cs.getPropertyValue(n).trim()]));
      });
    const set = (th: string) => page.evaluate((t) => (window as unknown as { __formative: { engine: { store: { set(p: unknown): void } } } }).__formative.engine.store.set({ theme: t }), th);
    await set('dark');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    const dark = await read();
    await set('light');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    const light = await read();
    for (const [k, v] of Object.entries(dark)) expect(v, `${k} (dark)`).not.toBe('');
    for (const [k, v] of Object.entries(light)) expect(v, `${k} (light)`).not.toBe('');
    for (const k of ['--bg', '--panel', '--panel-elevated', '--text', '--muted', '--text-3', '--border', '--selection', '--hover', '--pressed']) expect(light[k], k).not.toBe(dark[k]);
  });

  test('reduced motion: transitions are off; otherwise they are short', async ({ page }) => {
    await openHybrid(page);
    const dur = () => page.locator('.tool').first().evaluate((el) => getComputedStyle(el).transitionDuration);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const normal = await dur();
    expect(normal.split(',').some((d) => parseFloat(d) > 0)).toBe(true);
    expect(normal.split(',').every((d) => parseFloat(d) <= 0.25)).toBe(true);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    expect((await dur()).split(',').every((d) => parseFloat(d) === 0)).toBe(true);
  });

  test('target size (WCAG 2.2 AA 2.5.8) in the editor with a mouse', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openHybrid(page);
    await selectFirstPath(page);
    await page.waitForTimeout(100);
    expect(await targetSizeFailures(page)).toEqual([]);
  });

  test.describe('touch', () => {
    test.use({ hasTouch: true });
    test('target size with a coarse pointer: larger tools and controls', async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await openHybrid(page);
      const coarse = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);
      test.skip(!coarse, 'this browser does not report a coarse pointer for touch emulation');
      await selectFirstPath(page);
      await page.waitForTimeout(100);
      expect(await targetSizeFailures(page)).toEqual([]);
      const tool = (await page.locator('.tool').first().boundingBox())!;
      expect(tool.width).toBeGreaterThanOrEqual(40);
      expect(tool.height).toBeGreaterThanOrEqual(40);
    });
  });

  for (const theme of ['light', 'medium', 'dark'] as const) {
    test(`axe-core WCAG 2.2 AA (incl. target-size) on the editor, ${theme} theme`, async ({ page }) => {
      await openHybrid(page);
      await selectFirstPath(page);
      await page.evaluate((th) => (window as unknown as { __formative: { engine: { store: { set(p: unknown): void } } } }).__formative.engine.store.set({ theme: th }), theme);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).exclude('[data-testid="viewport"] canvas').analyze();
      const summary = r.violations.map((v) => `${v.id}: ${v.nodes.length} × ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
      expect(summary).toEqual([]);
    });
  }
});
