import { test, expect } from '@playwright/test';
import { freshApp, newDocument, tool, dragWorld, engineEval, command, mod } from './helpers';

/**
 * History panel timestamps (takeover §17): each step shows the time of day it
 * was made (24-hour, to the second) with the full date and time as its
 * tooltip; undone steps keep theirs; the language setting changes the format.
 */
test('History panel: every step shows when it was made; undone steps keep their time', async ({ page }) => {
  await freshApp(page);
  await newDocument(page, 400, 300, 'History time');
  const before = Date.now();
  await tool(page, 'rect');
  await dragWorld(page, 50, 50, 150, 120);
  await dragWorld(page, 200, 100, 300, 200);
  const after = Date.now();
  const panel = page.getByTestId('history-panel');
  // Window ▸ History: shows the panel (if it is listed but collapsed, the first toggle hides it, the second shows it open)
  for (let i = 0; i < 2 && !(await panel.isVisible()); i++) await command(page, 'window.panel.history');
  await expect(panel).toBeVisible();

  const items = panel.getByTestId('history-item');
  await expect(items).toHaveCount(2);
  const times = await engineEval<number[]>(page, '(e) => e.active().history.entries().past.map((x) => x.time)');
  expect(times).toHaveLength(2);
  for (const [i, t] of times.entries()) {
    expect(t).toBeGreaterThanOrEqual(before - 1000);
    expect(t).toBeLessThanOrEqual(after + 1000);
    const time = items.nth(i).locator('time');
    await expect(time).toHaveAttribute('datetime', new Date(t).toISOString());
    await expect(time).toHaveText(/^\d{2}:\d{2}:\d{2}$/);
    expect(await time.getAttribute('title')).toMatch(/\d{4}/); // the full date
    // the shown time is the step's own (in the browser's time zone)
    const shown = await time.textContent();
    const expected = await page.evaluate((ms) => new Date(ms).toTimeString().slice(0, 8), t);
    expect(shown).toBe(expected);
  }

  // undo: the step moves below the line, still with its time
  await page.keyboard.press(`${mod}+z`);
  await expect(items).toHaveCount(1);
  const future = panel.getByTestId('history-item-future');
  await expect(future).toHaveCount(1);
  await expect(future.locator('time')).toHaveAttribute('datetime', new Date(times[1]).toISOString());
});
