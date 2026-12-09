import { test, expect, type Page } from '@playwright/test';
import { freshApp, newDocument, tool, clickWorld, doc, nodesOfType, engineEval, toScreen, mod } from './helpers';

/** Pen professional operations, Pencil (N) and Scissors — through real pointer and keyboard input. */
const pathPoints = async (page: Page) => nodesOfType(await doc(page), 'path').map((n) => n.geometry!.subpaths.map((sp) => ({ closed: sp.closed, pts: sp.points })));
const toolId = (page: Page) => engineEval<string>(page, '(e) => e.state.tool');

test.describe('Pen, Pencil and Scissors (takeover §pen, §pencil, §scissors)', () => {
  test('pen: Backspace removes the last anchor, Shift constrains the handle, Space moves the anchor, click on the last anchor retracts it, Ctrl/⌘-click ends the path', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 500, 400, 'Pen pro');
    await tool(page, 'pen');
    await clickWorld(page, 50, 100);
    await clickWorld(page, 150, 100);
    await clickWorld(page, 250, 100);
    expect((await pathPoints(page))[0][0].pts).toHaveLength(3);
    await page.keyboard.press('Backspace');
    expect((await pathPoints(page))[0][0].pts).toHaveLength(2);
    expect(nodesOfType(await doc(page), 'path')).toHaveLength(1); // the path itself survives
    await clickWorld(page, 250, 200);
    let pts = (await pathPoints(page))[0][0].pts;
    expect(pts.map((p) => [Math.round(p.x), Math.round(p.y)])).toEqual([[50, 100], [150, 100], [250, 200]]);

    // Shift-drag a smooth anchor: the handle snaps to 0°
    const a = await toScreen(page, 350, 200);
    const h = await toScreen(page, 400, 215);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.keyboard.down('Shift');
    await page.mouse.move(h.x, h.y, { steps: 6 });
    await page.mouse.up();
    await page.keyboard.up('Shift');
    pts = (await pathPoints(page))[0][0].pts;
    const smooth = pts[3];
    expect(Math.round(smooth.x)).toBe(350);
    expect(smooth.outY).toBeCloseTo(200, 1);
    expect(smooth.outX).toBeGreaterThan(380);
    expect(smooth.inX).toBeCloseTo(2 * smooth.x - smooth.outX, 3); // mirrored

    // Space during the drag moves the anchor being placed (and does not switch to the hand tool)
    const b = await toScreen(page, 300, 300);
    const b1 = await toScreen(page, 320, 310);
    const b2 = await toScreen(page, 340, 330);
    await page.mouse.move(b.x, b.y);
    await page.mouse.down();
    await page.mouse.move(b1.x, b1.y, { steps: 4 });
    await page.keyboard.down('Space');
    expect(await toolId(page)).toBe('pen');
    await page.mouse.move(b2.x, b2.y, { steps: 4 });
    await page.keyboard.up('Space');
    await page.mouse.up();
    pts = (await pathPoints(page))[0][0].pts;
    const moved = pts[4];
    expect(moved.x).toBeCloseTo(320, 0);
    expect(moved.y).toBeCloseTo(320, 0);
    expect(moved.outX - moved.x).toBeCloseTo(20, 0); // the handle moved with it

    // click the last anchor: its outgoing handle is retracted
    await clickWorld(page, moved.x, moved.y);
    pts = (await pathPoints(page))[0][0].pts;
    expect(pts).toHaveLength(5);
    expect(pts[4].outX).toBeCloseTo(pts[4].x, 6);
    expect(pts[4].outY).toBeCloseTo(pts[4].y, 6);
    expect(pts[4].inX).not.toBeCloseTo(pts[4].x, 1); // the incoming handle stays

    // Ctrl/⌘-click ends the open path; the next click starts a new one
    await clickWorld(page, 450, 50, { modifiers: [mod] });
    expect((await pathPoints(page))[0][0].pts).toHaveLength(5);
    await engineEval(page, '(e) => e.select([])');
    await clickWorld(page, 450, 350);
    await clickWorld(page, 480, 380);
    await page.keyboard.press('Enter');
    expect(nodesOfType(await doc(page), 'path')).toHaveLength(2);
    // one Backspace with a single anchor removes the whole new path
    await engineEval(page, '(e) => e.select([])');
    await clickWorld(page, 20, 380);
    await page.keyboard.press('Backspace');
    expect(nodesOfType(await doc(page), 'path')).toHaveLength(2);
  });

  test('direct selection: dragging a curved segment reshapes it through the pointer; a straight one moves its anchors', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 500, 400, 'Segment drag');
    await tool(page, 'pen');
    // A(100,200) with out-handle (150,150); B(300,200) with in-handle (250,150)
    const drag = async (x: number, y: number, hx: number, hy: number) => {
      const a = await toScreen(page, x, y);
      const h = await toScreen(page, hx, hy);
      await page.mouse.move(a.x, a.y);
      await page.mouse.down();
      await page.mouse.move(h.x, h.y, { steps: 5 });
      await page.mouse.up();
    };
    await drag(100, 200, 150, 150);
    await drag(300, 200, 350, 250);
    await page.keyboard.press('Enter');
    await tool(page, 'direct');
    const mid = (p: Array<{ x: number; y: number; outX: number; outY: number; inX: number; inY: number }>) => ({
      x: (p[0].x + 3 * p[0].outX + 3 * p[1].inX + p[1].x) / 8,
      y: (p[0].y + 3 * p[0].outY + 3 * p[1].inY + p[1].y) / 8,
    });
    let pts = (await pathPoints(page))[0][0].pts;
    const m0 = mid(pts);
    expect(m0.x).toBeCloseTo(200, 0);
    expect(m0.y).toBeCloseTo(162.5, 0);
    await drag(m0.x, m0.y, m0.x, m0.y - 40);
    pts = (await pathPoints(page))[0][0].pts;
    const m1 = mid(pts);
    expect(m1.y).toBeCloseTo(m0.y - 40, 0);
    expect(m1.x).toBeCloseTo(m0.x, 0);
    // the anchors did not move
    expect(pts.map((p) => [Math.round(p.x), Math.round(p.y)])).toEqual([[100, 200], [300, 200]]);
    await page.keyboard.press('Control+z');
    expect(mid((await pathPoints(page))[0][0].pts).y).toBeCloseTo(162.5, 0);

    // a straight segment still moves with its anchors
    await engineEval(page, '(e) => e.select([])');
    await tool(page, 'pen');
    await clickWorld(page, 100, 300);
    await clickWorld(page, 300, 300);
    await page.keyboard.press('Enter');
    await tool(page, 'direct');
    await drag(200, 300, 200, 330);
    const line = (await pathPoints(page))[1][0].pts;
    expect(line.map((p) => [Math.round(p.x), Math.round(p.y)])).toEqual([[100, 330], [300, 330]]);
  });

  test('pen: Space between clicks pans with the hand tool and the same path continues', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 500, 400, 'Pen space');
    await tool(page, 'pen');
    await clickWorld(page, 100, 100);
    await clickWorld(page, 200, 100);
    await page.keyboard.down('Space');
    expect(await toolId(page)).toBe('hand');
    await page.keyboard.up('Space');
    expect(await toolId(page)).toBe('pen');
    await clickWorld(page, 300, 150);
    const p = await pathPoints(page);
    expect(p).toHaveLength(1);
    expect(p[0][0].pts).toHaveLength(3);
  });

  test('pen: dragging on the first anchor closes the path with a smooth anchor; Alt-dragging shapes only the closing segment', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Pen close');
    for (const alt of [false, true]) {
      await tool(page, 'pen');
      const y = alt ? 200 : 60;
      await clickWorld(page, 100, y);
      await clickWorld(page, 200, y);
      await clickWorld(page, 150, y + 80);
      // press on the first anchor and drag down-left (Alt held during the drag in the second run)
      const a = await toScreen(page, 100, y), b = await toScreen(page, 70, y + 40);
      await page.mouse.move(a.x, a.y);
      await page.mouse.down();
      if (alt) await page.keyboard.down('Alt');
      await page.mouse.move(b.x, b.y, { steps: 6 });
      await page.mouse.up();
      if (alt) await page.keyboard.up('Alt');
      await page.keyboard.press('Escape');
      const p = (await pathPoints(page))[alt ? 1 : 0][0];
      expect(p.closed).toBe(true);
      expect(p.pts).toHaveLength(3);
      const f = p.pts[0] as (typeof p.pts)[0] & { kind?: string };
      // the closing segment is shaped by the incoming handle, mirrored from the pointer
      expect(f.inX).toBeCloseTo(130, 0);
      expect(f.inY).toBeCloseTo(y - 40, 0);
      if (!alt) {
        expect(f.kind).toBe('symmetric');
        expect(f.outX).toBeCloseTo(70, 0);
        expect(f.outY).toBeCloseTo(y + 40, 0);
      } else {
        // Alt: the first segment keeps its straight start (no outgoing handle); a corner
        expect(f.kind).toBe('corner');
        expect([f.outX, f.outY]).toEqual([f.x, f.y]);
      }
    }
    // each close is one undo step: undoing it reopens the path
    await page.keyboard.press(`${mod}+z`);
    expect((await pathPoints(page))[1][0].closed).toBe(false);
  });

  test('pencil (N): a freehand loop becomes a closed, fitted path; an open stroke stays open', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 500, 400, 'Pencil');
    await page.mouse.move(5, 5);
    await page.keyboard.press('n');
    expect(await toolId(page)).toBe('pencil');
    const loop = Array.from({ length: 61 }, (_, i) => ({ x: 250 + 100 * Math.cos((i / 60) * Math.PI * 2), y: 200 + 80 * Math.sin((i / 60) * Math.PI * 2) }));
    const start = await toScreen(page, loop[0].x, loop[0].y);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    for (const q of loop.slice(1)) {
      const s = await toScreen(page, q.x, q.y);
      await page.mouse.move(s.x, s.y);
    }
    await page.mouse.up();
    let p = await pathPoints(page);
    expect(p).toHaveLength(1);
    expect(p[0][0].closed).toBe(true);
    expect(p[0][0].pts.length).toBeLessThan(16);
    for (const q of p[0][0].pts) expect(Math.abs(Math.hypot((q.x - 250) / 100, (q.y - 200) / 80) - 1)).toBeLessThan(0.06);

    const s1 = await toScreen(page, 50, 350);
    await page.mouse.move(s1.x, s1.y);
    await page.mouse.down();
    for (let x = 50; x <= 450; x += 10) {
      const s = await toScreen(page, x, 350 + 20 * Math.sin(x / 30));
      await page.mouse.move(s.x, s.y);
    }
    await page.mouse.up();
    p = await pathPoints(page);
    expect(p).toHaveLength(2);
    expect(p[1][0].closed).toBe(false);
    const n = nodesOfType(await doc(page), 'path')[1];
    expect(n.strokes).toHaveLength(1);
  });

  test('scissors: the first cut opens a closed rectangle, the second splits it into two objects', async ({ page }) => {
    await freshApp(page);
    await newDocument(page, 400, 300, 'Scissors');
    await tool(page, 'rect');
    const a = await toScreen(page, 100, 100);
    const b = await toScreen(page, 200, 200);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 6 });
    await page.mouse.up();
    await tool(page, 'scissors');
    expect(await toolId(page)).toBe('scissors');
    await clickWorld(page, 150, 100);
    let p = await pathPoints(page);
    expect(p).toHaveLength(1);
    expect(p[0][0].closed).toBe(false);
    expect([Math.round(p[0][0].pts[0].x), Math.round(p[0][0].pts[0].y)]).toEqual([150, 100]);
    await clickWorld(page, 150, 200);
    p = await pathPoints(page);
    expect(p).toHaveLength(2);
    expect(p.every((x) => !x[0].closed)).toBe(true);
    // clicking empty canvas cuts nothing
    await clickWorld(page, 350, 280);
    expect(await pathPoints(page)).toHaveLength(2);
    await page.keyboard.press('Control+z');
    expect(await pathPoints(page)).toHaveLength(1);
  });
});
