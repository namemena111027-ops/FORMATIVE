import { test, expect } from '@playwright/test';
import { freshApp, newDocument, doc, nodesOfType, tool, clickWorld, dragWorld, toScreen } from './helpers';

test.describe('Core acceptance (§30)', () => {
  test('A: closed Bézier path → edit anchor → save → reload → still editable', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 800, 600, 'Bezier A');
    await tool(page, 'pen');
    // corner, curve (drag), corner, then click the first anchor to close
    await clickWorld(page, 100, 100);
    await dragWorld(page, 400, 100, 500, 200, 6);
    await clickWorld(page, 300, 400);
    await clickWorld(page, 100, 100);
    await page.keyboard.press('Escape');
    let d = await doc(page);
    const paths = nodesOfType(d, 'path');
    expect(paths).toHaveLength(1);
    const sp = paths[0].geometry!.subpaths[0];
    expect(sp.closed).toBe(true);
    expect(sp.points).toHaveLength(3);
    // the dragged anchor has real Bézier handles
    const curved = sp.points[1];
    expect(Math.hypot(curved.outX - curved.x, curved.outY - curved.y)).toBeGreaterThan(50);

    // move the third anchor with Direct Selection
    // (clicking a fill would select every anchor, as in Illustrator — drag the anchor itself)
    await tool(page, 'direct');
    await dragWorld(page, 300, 400, 320, 450, 5);
    d = await doc(page);
    const moved = nodesOfType(d, 'path')[0].geometry!.subpaths[0].points[2];
    expect(moved.x).toBeCloseTo(320, 0);
    expect(moved.y).toBeCloseTo(450, 0);
    // only that anchor moved
    expect(nodesOfType(d, 'path')[0].geometry!.subpaths[0].points[0].x).toBeCloseTo(100, 0);

    // save, reload the page, reopen from the project list
    await page.keyboard.press('Control+s');
    await expect(page.getByTestId('save-state')).toHaveText(/Saved|已保存/);
    await page.reload();
    await expect(page.getByTestId('home')).toBeVisible();
    await page.getByTestId('project-card').first().locator('.project-thumb').click();
    await expect(page.getByTestId('home')).toBeHidden();
    await expect(page.getByTestId('doc-tab')).toHaveCount(1);
    d = await doc(page);
    const reopened = nodesOfType(d, 'path')[0].geometry!.subpaths[0];
    expect(reopened.closed).toBe(true);
    expect(reopened.points[2].x).toBeCloseTo(320, 0);
    expect(reopened.points[1].outX).toBeCloseTo(curved.outX, 3);

    // still editable after reload: move an anchor again
    await tool(page, 'direct');
    await dragWorld(page, 100, 100, 80, 60, 5);
    d = await doc(page);
    const p0 = nodesOfType(d, 'path')[0].geometry!.subpaths[0].points[0];
    expect(p0.x).toBeCloseTo(80, 0);
    expect(p0.y).toBeCloseTo(60, 0);
    void toScreen;
  });
});
