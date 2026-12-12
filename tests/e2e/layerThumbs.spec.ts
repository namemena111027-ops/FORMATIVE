import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, engineEval, command, tool, dragWorld } from './helpers';

/** mean colour of the opaque pixels in a Layers row thumbnail */
const thumb = (page: Page, id: string) =>
  page.evaluate((id) => {
    const c = document.querySelector(`[data-testid="layer-row"][data-id="${id}"] canvas.thumb`) as HTMLCanvasElement | null;
    if (!c) return null;
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    let r = 0, g = 0, b = 0, n = 0;
    for (let i = 0; i < d.length; i += 4)
      if (d[i + 3] > 200) {
        r += d[i];
        g += d[i + 1];
        b += d[i + 2];
        n++;
      }
    return n ? { r: Math.round(r / n), g: Math.round(g / n), b: Math.round(b / n), n } : { r: 0, g: 0, b: 0, n: 0 };
  }, id);

const setFill = (page: Page, id: string, color: string) =>
  engineEval(page, `(e) => {
    const s = e.active();
    s.execute('fill', (d) => {
      const n = d.nodes['${id}'];
      return { ...d, nodes: { ...d.nodes, ['${id}']: { ...n, rev: n.rev + 1, fills: [{ id: 'f-${color}', paint: { type: 'solid', color: ${color} }, opacity: 1, enabled: true }] } } };
    });
  }`);

test('Layers thumbnails: a group follows its children; a move keeps the picture', async ({ page }) => {
  await freshApp(page);
  await newDocument(page, 400, 300, 'Thumbs');
  await tool(page, 'rect');
  await dragWorld(page, 60, 60, 180, 140);
  const rect = await engineEval<string>(page, '(e) => e.active().selection[0]');
  await setFill(page, rect, '{ r: 255, g: 0, b: 0, a: 1 }');
  await command(page, 'object.group');
  const group = await engineEval<string>(page, '(e) => e.active().selection[0]');
  expect(group).not.toBe(rect);

  await expect.poll(async () => (await thumb(page, group))?.r ?? 0).toBeGreaterThan(200);
  const red = (await thumb(page, group))!;
  expect(red.b).toBeLessThan(60);

  // recolour the child: the group's own node does not change, its thumbnail must
  await setFill(page, rect, '{ r: 0, g: 0, b: 255, a: 1 }');
  await expect.poll(async () => (await thumb(page, group))?.b ?? 0).toBeGreaterThan(200);
  await expect.poll(async () => (await thumb(page, rect))?.b ?? 0).toBeGreaterThan(200);

  // a pure move does not redraw, and the picture stays
  await engineEval(page, `(e) => { e.setTool('select'); }`);
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('Shift+ArrowDown');
  const moved = (await thumb(page, group))!;
  expect(moved.b).toBeGreaterThan(200);
  expect(moved.n).toBeGreaterThan(50);
});
