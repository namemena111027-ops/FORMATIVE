/**
 * The Control bar (under the menu bar): it follows the selection and the
 * tool, and every control in it changes the document; Document Setup and
 * Preferences are real dialogs.
 */
import { test, expect } from '@playwright/test';
import { command, doc, dragWorld, engineEval, freshApp, newDocument, nodesOfType, tool } from './helpers';

type Node = { opacity: number; fills: Array<{ paint: { type: string; color?: { r: number; g: number; b: number } } }>; strokes: Array<{ width: number }>; transform: number[] };

test.describe('Control bar', () => {
  test('follows the selection: No Selection → Rectangle; opacity, weight, fill, align and size change the object', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Control');
    const bar = page.getByTestId('optionsbar');
    await expect(page.getByTestId('ctl-selection')).toHaveAttribute('data-kind', 'ctl.noSelection');
    await expect(bar.getByTestId('ctl-doc-setup')).toBeVisible();
    await expect(bar.getByTestId('ctl-preferences')).toBeVisible();

    // a drawing tool: fill, stroke and weight first, then the tool's own description
    await tool(page, 'rect');
    await expect(bar).toHaveAttribute('data-mode', 'draw');
    await expect(bar.getByTestId('ctl-stroke-weight')).toBeVisible();
    await dragWorld(page, 100, 100, 200, 160);
    await tool(page, 'select');
    await expect(page.getByTestId('ctl-selection')).toHaveAttribute('data-kind', 'ctl.sel.rect');
    const [id] = nodesOfType(await doc(page), 'path').map((n) => n.id);
    const node = () => engineEval<Node>(page, `(e) => e.active().doc.nodes['${id}']`);

    await bar.getByTestId('ctl-opacity').fill('40');
    await bar.getByTestId('ctl-opacity').press('Enter');
    expect((await node()).opacity).toBeCloseTo(0.4, 5);

    await bar.getByTestId('ctl-stroke-weight').fill('6');
    await bar.getByTestId('ctl-stroke-weight').press('Enter');
    expect((await node()).strokes[0].width).toBe(6);

    // fill drop-down: a swatch fills the rectangle; None removes the fill
    await bar.getByTestId('ctl-fill').click();
    const pop = page.getByTestId('ctl-fill-pop');
    await expect(pop).toBeVisible();
    const swatch = pop.locator('[data-testid^="ctl-fill-swatch-"]').nth(4);
    await swatch.click();
    const f = (await node()).fills[0].paint;
    expect(f.type).toBe('solid');
    expect(f.color).not.toEqual({ r: 255, g: 255, b: 255, a: 1 });
    await pop.getByTestId('ctl-fill-none').click();
    expect((await node()).fills.filter((x) => x.paint.type !== 'none')).toHaveLength(0);
    await page.keyboard.press('Escape');
    await expect(pop).toBeHidden();

    // one object aligns to the artboard
    await bar.getByTestId('ctl-align-left').click();
    const left = await engineEval<number>(page, `(e) => { const s = e.active(); const n = s.doc.nodes['${id}']; return Math.min(...n.geometry.subpaths[0].points.map((p) => p.x * n.transform[0] + n.transform[4])); }`);
    expect(left).toBeCloseTo(0, 1);

    // width with the proportions locked: the height follows
    const w0 = await bar.getByTestId('ctl-w').inputValue();
    const h0 = await bar.getByTestId('ctl-h').inputValue();
    await bar.getByTestId('ctl-w').fill(String(Number(w0) * 2));
    await bar.getByTestId('ctl-w').press('Enter');
    // (the fields show two decimals, so compare as numbers)
    await expect.poll(async () => Math.abs(Number(await bar.getByTestId('ctl-h').inputValue()) - Number(h0) * 2)).toBeLessThan(0.02);

    // undo walks back through those edits one by one
    await command(page, 'edit.undo');
    await expect(bar.getByTestId('ctl-w')).toHaveValue(w0);
  });

  test('pixel tools show only their own options', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Brush');
    await tool(page, 'brush');
    const bar = page.getByTestId('optionsbar');
    await expect(bar).toHaveAttribute('data-mode', 'tool');
    await expect(bar.getByTestId('opt-brush-size')).toBeVisible();
    await expect(bar.getByTestId('ctl-fill')).toHaveCount(0);
    // the status bar describes the current tool
    await expect(page.getByTestId('status-hint')).not.toBeEmpty();
  });

  test('Document Setup changes units, resolution and bleed', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Setup');
    await page.getByTestId('ctl-doc-setup').click();
    const dlg = page.getByTestId('dialog-document-setup');
    await expect(dlg).toBeVisible();
    await dlg.getByTestId('docsetup-units').selectOption('mm');
    await dlg.getByTestId('docsetup-ppi').fill('300');
    await dlg.getByTestId('docsetup-ppi').press('Enter');
    await dlg.getByTestId('docsetup-bleed').fill('3');
    await dlg.getByTestId('docsetup-bleed').press('Enter');
    await dlg.getByTestId('docsetup-ok').click();
    await expect(dlg).toBeHidden();
    const d = await engineEval<{ units: string; ppi: number; bleed: Record<string, number> }>(page, `(e) => { const d = e.active().doc; return { units: d.units, ppi: d.ppi, bleed: d.bleed }; }`);
    expect(d.units).toBe('mm');
    expect(d.ppi).toBe(300);
    // 3 mm at 300 ppi
    for (const k of ['top', 'right', 'bottom', 'left']) expect(d.bleed[k]).toBeCloseTo((3 / 25.4) * 300, 3);
    // the same dialog from the File menu (Alt+Ctrl+P)
    await command(page, 'file.documentSetup');
    await expect(dlg).toBeVisible();
    await dlg.getByRole('button', { name: /cancel|取消/i }).click();
  });

  test('Preferences: Keyboard Increment sets how far the arrow keys move the selection', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Prefs');
    await tool(page, 'rect');
    await dragWorld(page, 100, 100, 200, 160);
    await tool(page, 'select');
    const [id] = nodesOfType(await doc(page), 'path').map((n) => n.id);
    const tx = () => engineEval<number>(page, `(e) => e.active().doc.nodes['${id}'].transform[4]`);
    await command(page, 'edit.preferences');
    const dlg = page.getByTestId('dialog-preferences');
    await dlg.getByTestId('prefs-key-increment').fill('5');
    await dlg.getByTestId('prefs-key-increment').press('Enter');
    await dlg.getByTestId('prefs-ok').click();
    await expect(dlg).toBeHidden();
    const x0 = await tx();
    await page.getByTestId('viewport').focus();
    await page.keyboard.press('ArrowRight');
    expect((await tx()) - x0).toBeCloseTo(5, 5);
    await page.keyboard.press('Shift+ArrowRight');
    expect((await tx()) - x0).toBeCloseTo(55, 5);
  });
});
