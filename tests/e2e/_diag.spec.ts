// TEMPORARY diagnostic for the WebKit-only flake of a11y.spec.ts › home screen (removed again in the next commit).
// Each iteration launches a fresh browser (the flake only ever hit the first test of a CI job, i.e. a cold browser)
// and audits the start screen right after it appears, as the real test does:
//  - "old": the `inert` attributes are stripped first, so axe sees the DOM as it was before the fix;
//  - "fixed": the DOM as rendered now.
// It logs the viewport canvases' size at audit time next to the colour-contrast result.
import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { freshApp } from './helpers';

const N = Number(process.env.DIAG_N ?? 25);

async function canvases(page: Page, stripInert: boolean) {
  return page.evaluate((strip) => {
    if (strip) for (const el of Array.from(document.querySelectorAll('[inert]'))) el.removeAttribute('inert');
    const c = document.querySelector('.canvas-main')?.getBoundingClientRect();
    return c ? `${Math.round(c.width)}×${Math.round(c.height)}` : 'none';
  }, stripInert);
}

async function audit(page: Page) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).exclude('[data-testid="viewport"] canvas').analyze();
  return r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => `${n.target.join(' ')} ${n.any.map((c) => (c.data as { contrastRatio?: number; bgColor?: string } | null)?.contrastRatio ? `${(c.data as { fgColor: string }).fgColor} on ${(c.data as { bgColor: string }).bgColor} ${(c.data as { contrastRatio: number }).contrastRatio}:1` : '').join('')}`).join(' | ')}`);
}

test('start-screen audit in fresh browsers: before and after the fix', async ({ playwright, browserName }, testInfo) => {
  test.setTimeout(N * 40_000 + 60_000);
  const u = testInfo.project.use;
  const ctxOpts = Object.fromEntries(Object.entries({ viewport: u.viewport, userAgent: u.userAgent, deviceScaleFactor: u.deviceScaleFactor, isMobile: u.isMobile, hasTouch: u.hasTouch, baseURL: u.baseURL }).filter(([, v]) => v !== undefined));
  const rows: string[] = [];
  const count = { old: 0, oldSmall: 0, oldSmallFail: 0, oldFullFail: 0, fixed: 0, fixedSmall: 0 };
  for (let i = 0; i < N; i++) {
    for (const mode of ['old', 'fixed'] as const) {
      const browser = await playwright[browserName].launch(u.launchOptions);
      try {
        const page = await (await browser.newContext(ctxOpts)).newPage();
        await freshApp(page);
        const size = await canvases(page, mode === 'old');
        const v = await audit(page);
        const after = await canvases(page, false);
        const small = size !== after;
        if (mode === 'old') {
          if (small) count.oldSmall++;
          if (v.length) count.old++;
          if (v.length && small) count.oldSmallFail++;
          if (v.length && !small) count.oldFullFail++;
        } else {
          if (small) count.fixedSmall++;
          if (v.length) count.fixed++;
        }
        rows.push(`${String(i + 1).padStart(2)} ${mode.padEnd(5)} canvas at audit ${size.padEnd(10)} (later ${after})  ${v.length ? v.join(' ; ') : 'no violations'}`);
      } finally {
        await browser.close();
      }
    }
  }
  console.log(`DIAG ${testInfo.project.name} × ${N}\n${rows.join('\n')}\nDIAG SUMMARY ${testInfo.project.name}: ${JSON.stringify(count)}`);
  expect(count.fixed, 'audits of the fixed start screen with violations').toBe(0);
});
