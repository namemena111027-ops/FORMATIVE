// TEMPORARY diagnostic (removed again in the next commit): in each engine, does the forced state of
// a11y.spec.ts › "home screen, audited before the viewport has been sized" reproduce the old failure
// once the `inert` attributes are stripped (the DOM before the fix)?
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { freshApp } from './helpers';

test('forced state reproduces the old failure without inert', async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    (window as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  });
  await freshApp(page);
  const size = await page.evaluate(() => {
    for (const el of Array.from(document.querySelectorAll('[inert]'))) el.removeAttribute('inert');
    const c = document.querySelector('.canvas-main')!.getBoundingClientRect();
    return `${c.width}×${c.height}`;
  });
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).exclude('[data-testid="viewport"] canvas').analyze();
  const found = r.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.length} × — ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`);
  const data = r.violations.flatMap((v) => v.nodes.flatMap((n) => n.any.map((c) => JSON.stringify(c.data))));
  console.log(`DIAG2 ${testInfo.project.name}: canvas ${size}; ${JSON.stringify(found)} ${data.join(' ')}`);
  expect(found).toEqual(['color-contrast (serious): 1 × — .viewport-empty']);
});
