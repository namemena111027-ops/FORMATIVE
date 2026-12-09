import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, tool, dragWorld, command, engineEval } from './helpers';

/** Properties ▸ Transform: the 9-point reference point and the shear field (takeover §panels / §transform). */

const props = (page: Page) => page.getByTestId('properties-panel');
async function typeInto(page: Page, id: string, value: string) {
  const f = props(page).getByTestId(id);
  await f.fill(value);
  await f.press('Enter');
}
const value = async (page: Page, id: string) => Number(await props(page).getByTestId(id).inputValue());

test.describe('Properties: reference point and shear', () => {
  test.beforeEach(async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300);
    await tool(page, 'rect');
    await dragWorld(page, 100, 100, 180, 140);
    await tool(page, 'select');
  });

  test('the grid picks the point that X / Y show and that W / H and rotation keep in place; it is remembered after a reload', async ({ page }) => {
    const panel = props(page);
    await expect(panel.getByTestId('prop-ref-0.5-0.5')).toHaveAttribute('aria-pressed', 'true');
    const x0 = await value(page, 'prop-x');
    const y0 = await value(page, 'prop-y');
    const w0 = await value(page, 'prop-w');
    const h0 = await value(page, 'prop-h');
    // bottom-right: X / Y show that corner
    await panel.getByTestId('prop-ref-1-1').click();
    await expect(panel.getByTestId('prop-ref-1-1')).toHaveAttribute('aria-pressed', 'true');
    await expect(panel.getByTestId('prop-ref-0.5-0.5')).toHaveAttribute('aria-pressed', 'false');
    expect(await value(page, 'prop-x')).toBeCloseTo(x0 + w0 / 2, 0);
    expect(await value(page, 'prop-y')).toBeCloseTo(y0 + h0 / 2, 0);
    const right = await value(page, 'prop-x');
    const bottom = await value(page, 'prop-y');
    // W doubles to the left (and H upwards: the aspect lock is on by default); the bottom-right corner stays
    await typeInto(page, 'prop-w', String(w0 * 2));
    await expect.poll(() => value(page, 'prop-w')).toBeCloseTo(w0 * 2, 1);
    expect(await value(page, 'prop-h')).toBeCloseTo(h0 * 2, 1);
    expect(await value(page, 'prop-x')).toBeCloseTo(right, 0);
    expect(await value(page, 'prop-y')).toBeCloseTo(bottom, 0);
    // rotate 90° about the corner: it stays where it was
    await typeInto(page, 'prop-rotation', '90');
    await expect.poll(() => value(page, 'prop-rotation')).toBeCloseTo(90, 1); // once, not twice (debug-log #69)
    expect(await value(page, 'prop-w')).toBeCloseTo(h0 * 2, 0); // a quarter turn swaps the sides
    expect(await value(page, 'prop-h')).toBeCloseTo(w0 * 2, 0);
    // the old bottom-right corner (the pivot) is now the bottom-left of the bounds (clockwise)
    await panel.getByTestId('prop-ref-0-1').click();
    expect(await value(page, 'prop-x')).toBeCloseTo(right, 0);
    expect(await value(page, 'prop-y')).toBeCloseTo(bottom, 0);
    // the choice is a preference: it survives a reload
    await page.waitForTimeout(400);
    await page.reload();
    await page.getByTestId('home-new').click();
    await page.getByTestId('create-document').click();
    await tool(page, 'rect');
    await dragWorld(page, 50, 50, 90, 90);
    await tool(page, 'select');
    await expect(props(page).getByTestId('prop-ref-0-1')).toHaveAttribute('aria-pressed', 'true');
  });

  test('shear: typed for one object, shown back, one undo step; repeated by Transform Again', async ({ page }) => {
    const panel = props(page);
    await expect(panel.getByTestId('prop-shear')).toHaveValue('0');
    const w0 = await value(page, 'prop-w');
    const h0 = await value(page, 'prop-h');
    await panel.getByTestId('prop-ref-0.5-1').click(); // the bottom edge stays
    const bottom = await value(page, 'prop-y');
    await typeInto(page, 'prop-shear', '30');
    await expect.poll(() => value(page, 'prop-shear')).toBeCloseTo(30, 1);
    // the bounds widen by h·tan 30°; the bottom stays
    expect(await value(page, 'prop-w')).toBeCloseTo(w0 + h0 * Math.tan(Math.PI / 6), 0);
    expect(await value(page, 'prop-h')).toBeCloseTo(h0, 1);
    expect(await value(page, 'prop-y')).toBeCloseTo(bottom, 0);
    // Transform Again applies the same change once more: tan θ = 2·tan 30°
    await command(page, 'object.transformAgain');
    const twice = (Math.atan(2 * Math.tan(Math.PI / 6)) * 180) / Math.PI;
    await expect.poll(() => value(page, 'prop-shear')).toBeCloseTo(twice, 1);
    await command(page, 'edit.undo');
    await expect.poll(() => value(page, 'prop-shear')).toBeCloseTo(30, 1);
    // typing a new value replaces the shear (not added to it); one undo step back
    await typeInto(page, 'prop-shear', '10');
    await expect.poll(() => value(page, 'prop-shear')).toBeCloseTo(10, 1);
    await command(page, 'edit.undo');
    await expect.poll(() => value(page, 'prop-shear')).toBeCloseTo(30, 1);
    await command(page, 'edit.undo');
    await expect.poll(() => value(page, 'prop-shear')).toBe(0);
    expect(await value(page, 'prop-w')).toBeCloseTo(w0, 1);
    // Escape cancels the typed value; leaving a field untouched adds no undo step
    const steps = () => engineEval<number>(page, '(e) => e.active().history.entries().past.length');
    const before = await steps();
    await panel.getByTestId('prop-shear').fill('45');
    await panel.getByTestId('prop-shear').press('Escape');
    await expect(panel.getByTestId('prop-shear')).toHaveValue('0');
    await panel.getByTestId('prop-rotation').focus();
    await panel.getByTestId('prop-x').focus();
    await panel.getByTestId('prop-x').blur();
    expect(await steps()).toBe(before);
  });
});
