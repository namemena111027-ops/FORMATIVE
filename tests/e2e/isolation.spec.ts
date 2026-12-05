import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { freshApp, newDocument, tool, dragWorld, clickWorld, doc, engineEval, toScreen, mod, sample } from './helpers';

/** Isolation mode (takeover §selection / §layers): double-click a group, the bar above the canvas, faded surroundings, Esc. */

/** the colour drawn on the editor canvas (not the document) at a world point */
async function onScreen(page: Page, wx: number, wy: number): Promise<number[]> {
  const p = await toScreen(page, wx, wy);
  return page.evaluate(([x, y]) => {
    const c = document.querySelector<HTMLCanvasElement>('.canvas-main')!;
    const r = c.getBoundingClientRect();
    const k = c.width / r.width;
    return Array.from(c.getContext('2d')!.getImageData(Math.floor((x - r.left) * k), Math.floor((y - r.top) * k), 1, 1).data.slice(0, 3));
  }, [p.x, p.y]);
}
const state = (page: Page) => engineEval<{ isolated: string | null; selection: string[] }>(page, '(e) => ({ isolated: e.active().isolated, selection: e.active().selection })');
const differs = (a: number[], b: number[]) => a.some((v, i) => Math.abs(v - b[i]) > 20);

test.describe('Isolation mode', () => {
  test.beforeEach(async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300);
    await tool(page, 'rect');
    await dragWorld(page, 40, 40, 100, 100); // A
    await dragWorld(page, 140, 40, 200, 100); // B
    await dragWorld(page, 240, 40, 300, 100); // C (stays outside)
    await tool(page, 'select');
    // blue fills (the default white fill would look the same faded on a white artboard)
    await engineEval(page, `(e) => e.active().execute('paint', (d) => {
      const nodes = { ...d.nodes };
      for (const id of d.nodes[d.rootId].children) nodes[id] = { ...nodes[id], fills: nodes[id].fills.map((f) => ({ ...f, paint: { type: 'solid', color: { r: 30, g: 60, b: 200, a: 1 } } })) };
      return { ...d, nodes };
    })`);
  });

  test('double-click a group: the rest is faded and cannot be picked; Select All and new objects stay inside; Esc leaves', async ({ page }) => {
    const ids = await engineEval<string[]>(page, `(e) => e.active().doc.nodes[e.active().doc.rootId].children`);
    const [a, b, c] = ids;
    await engineEval(page, `(e) => e.select(['${a}', '${b}'])`);
    await page.keyboard.press(`${mod}+g`);
    const g = (await state(page)).selection[0];
    await page.keyboard.press('Escape'); // nothing to leave yet: harmless
    const cBefore = await onScreen(page, 270, 70);
    const cDoc = (await sample(page, 270, 70)).slice(0, 3);
    const aBefore = await onScreen(page, 70, 70);

    // double-click A: G is isolated, A is selected
    const pa = await toScreen(page, 70, 70);
    await page.mouse.dblclick(pa.x, pa.y);
    await expect.poll(async () => (await state(page)).isolated).toBe(g);
    expect((await state(page)).selection).toEqual([a]);
    const bar = page.getByTestId('isolation-bar');
    await expect(bar).toBeVisible();
    await expect(bar.getByTestId('isolation-current')).toBeVisible();
    // C is faded on the canvas (not in the document); A is drawn as before
    await expect.poll(async () => differs(await onScreen(page, 270, 70), cBefore)).toBe(true);
    expect(differs(await onScreen(page, 70, 70), aBefore)).toBe(false);
    // only the view is faded: the document (exports) is not
    expect((await sample(page, 270, 70)).slice(0, 3)).toEqual(cDoc);
    // the bar and the muted Layers rows pass the WCAG 2.1 AA checks
    const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).include('[data-testid="isolation-bar"]').include('[data-testid="layer-row"]').analyze();
    expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);
    // the Layers panel mutes C's row
    await expect(page.locator(`[data-testid="layer-row"].outside-isolation`)).toHaveCount(1);

    // clicking C picks nothing; Select All takes A and B only
    await clickWorld(page, 270, 70);
    expect((await state(page)).selection).toEqual([]);
    expect((await state(page)).isolated).toBe(g);
    await page.keyboard.press(`${mod}+a`);
    expect((await state(page)).selection.sort()).toEqual([a, b].sort());

    // a new rectangle goes into the group
    await page.keyboard.press(`${mod}+Shift+a`);
    await tool(page, 'rect');
    await dragWorld(page, 60, 160, 120, 220);
    await tool(page, 'select');
    const d = await doc(page);
    const children = (d.nodes[g] as unknown as { children: string[] }).children;
    expect(children).toHaveLength(3);
    expect((d.nodes[d.rootId] as unknown as { children: string[] }).children).toEqual([g, c]);

    // Esc leaves isolation: the group is selected, the bar goes, C is drawn normally again
    await page.keyboard.press('Escape');
    await expect(bar).toHaveCount(0);
    expect(await state(page)).toEqual({ isolated: null, selection: [g] });
    await expect.poll(async () => differs(await onScreen(page, 270, 70), cBefore)).toBe(false);
  });

  test('nested groups: the bar shows the way back; back button, outer level, double-click on empty canvas; Object menu', async ({ page }) => {
    const [a, b, c] = await engineEval<string[]>(page, `(e) => e.active().doc.nodes[e.active().doc.rootId].children`);
    await engineEval(page, `(e) => e.select(['${a}', '${b}'])`);
    await page.keyboard.press(`${mod}+g`);
    const inner = (await state(page)).selection[0];
    await engineEval(page, `(e) => e.select(['${inner}', '${c}'])`);
    await page.keyboard.press(`${mod}+g`);
    const outer = (await state(page)).selection[0];
    await engineEval(page, `(e) => { const s = e.active(); s.execute('names', (d) => ({ ...d, nodes: { ...d.nodes, ['${outer}']: { ...d.nodes['${outer}'], name: 'Outer 外層' }, ['${inner}']: { ...d.nodes['${inner}'], name: 'Inner 內層' } } })); }`);
    await page.keyboard.press(`${mod}+Shift+a`);

    // Object ▸ Isolate Selected Group, then double-click into the nested group
    await engineEval(page, `(e) => e.select(['${outer}'])`);
    await page.getByTestId('menu-object').click();
    await page.getByTestId('cmd-object.isolate').click();
    expect((await state(page)).isolated).toBe(outer);
    await clickWorld(page, 70, 70); // selects Inner (top level of Outer)
    expect((await state(page)).selection).toEqual([inner]);
    const pa = await toScreen(page, 70, 70);
    await page.mouse.dblclick(pa.x, pa.y);
    expect((await state(page)).isolated).toBe(inner);
    const bar = page.getByTestId('isolation-bar');
    await expect(bar).toContainText('Outer 外層');
    await expect(bar.getByTestId('isolation-current')).toHaveText('Inner 內層');

    // the back button: one level up
    await bar.getByTestId('isolation-back').click();
    expect(await state(page)).toEqual({ isolated: outer, selection: [inner] });
    // back in, then the outer crumb, then the document crumb
    await page.mouse.dblclick(pa.x, pa.y);
    expect((await state(page)).isolated).toBe(inner);
    await bar.getByTestId('isolation-crumb-0').click();
    expect((await state(page)).isolated).toBe(outer);
    await page.mouse.dblclick(pa.x, pa.y);
    await bar.getByTestId('isolation-crumb-root').click();
    expect(await state(page)).toEqual({ isolated: null, selection: [outer] });

    // double-click on empty canvas leaves one level; Object ▸ Exit Isolation Mode too
    await page.getByTestId('menu-object').click();
    await page.getByTestId('cmd-object.isolate').click();
    await clickWorld(page, 70, 70);
    await page.mouse.dblclick(pa.x, pa.y);
    expect((await state(page)).isolated).toBe(inner);
    const empty = await toScreen(page, 350, 250);
    await page.mouse.dblclick(empty.x, empty.y);
    expect((await state(page)).isolated).toBe(outer);
    await page.getByTestId('menu-object').click();
    await page.getByTestId('cmd-object.exitIsolation').click();
    expect((await state(page)).isolated).toBeNull();
    await page.getByTestId('menu-object').click();
    await expect(page.getByTestId('cmd-object.exitIsolation')).toBeDisabled();
  });
});
