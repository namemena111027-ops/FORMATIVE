import { test, expect } from '@playwright/test';
import { freshApp, newDocument, doc, nodesOfType, tool, clickWorld, dragWorld, command, mod } from './helpers';

/**
 * Pen tool acceptance (gap audit §A): the ten checks of a professional pen
 * tool, each through the real UI — straight path, continuous curves, one
 * anchor edited, handles adjusted independently and linked again, smooth →
 * corner, middle anchor deleted, two paths joined, open → closed, undo / redo
 * of an edit, and save → reload keeping every anchor and handle.
 */

type Pt = { x: number; y: number; inX: number; inY: number; outX: number; outY: number; kind: string };
type Sub = { closed: boolean; points: Pt[] };

const TOL = 1.5; // pointer input lands on whole screen pixels
function near(a: number, b: number, tol = TOL) {
  expect(Math.abs(a - b), `${a} ≈ ${b}`).toBeLessThanOrEqual(tol);
}
function at(p: Pt, x: number, y: number) {
  near(p.x, x);
  near(p.y, y);
}
const retracted = (p: Pt) => Math.hypot(p.inX - p.x, p.inY - p.y) < 1e-6 && Math.hypot(p.outX - p.x, p.outY - p.y) < 1e-6;

async function paths(page: import('@playwright/test').Page): Promise<Array<{ id: string; subs: Sub[] }>> {
  const d = await doc(page);
  return nodesOfType(d, 'path').map((n) => ({ id: n.id as string, subs: n.geometry!.subpaths as Sub[] }));
}

test('pen acceptance: straight path, curves, anchor and handle edits, smooth → corner, delete, join, close, undo, save and reopen', async ({ page }) => {
  test.setTimeout(90_000);
  await freshApp(page);
  await newDocument(page, 800, 600, 'Pen acceptance');

  // 1 — a straight path: three clicks, Enter ends it; every anchor is a corner without handles
  await tool(page, 'pen');
  await clickWorld(page, 100, 100);
  await clickWorld(page, 250, 100);
  await clickWorld(page, 250, 250);
  await page.keyboard.press('Enter');
  let ps = await paths(page);
  expect(ps).toHaveLength(1);
  const straightId = ps[0].id;
  let sp = ps[0].subs[0];
  expect(sp.closed).toBe(false);
  expect(sp.points).toHaveLength(3);
  [[100, 100], [250, 100], [250, 250]].forEach(([x, y], i) => at(sp.points[i], x, y));
  expect(sp.points.every(retracted)).toBe(true);

  // 2 — continuous curves: three drags give smooth anchors whose handles are mirrored (G1 continuity)
  await dragWorld(page, 400, 300, 460, 300, 6);
  await dragWorld(page, 550, 400, 610, 400, 6);
  await dragWorld(page, 700, 300, 760, 300, 6);
  await page.keyboard.press('Enter');
  ps = await paths(page);
  expect(ps).toHaveLength(2);
  const curveId = ps.find((p) => p.id !== straightId)!.id;
  sp = ps.find((p) => p.id === curveId)!.subs[0];
  expect(sp.points).toHaveLength(3);
  for (const [i, [x, y]] of ([[400, 300], [550, 400], [700, 300]] as const).entries()) {
    const p = sp.points[i];
    at(p, x, y);
    near(p.outX, x + 60);
    near(p.outY, y);
    // the incoming handle mirrors the outgoing one
    near(p.inX, 2 * p.x - p.outX, 1e-6);
    near(p.inY, 2 * p.y - p.outY, 1e-6);
    expect(p.kind).not.toBe('corner');
  }
  const curveBefore = sp;

  // 3 — edit one anchor with Direct Selection: it moves with its handles; its neighbours stay
  await tool(page, 'direct');
  await dragWorld(page, 550, 400, 550, 450, 6);
  sp = (await paths(page)).find((p) => p.id === curveId)!.subs[0];
  at(sp.points[1], 550, 450);
  near(sp.points[1].outX - sp.points[1].x, curveBefore.points[1].outX - curveBefore.points[1].x);
  near(sp.points[1].inX - sp.points[1].x, curveBefore.points[1].inX - curveBefore.points[1].x);
  expect(sp.points[0]).toEqual(curveBefore.points[0]);
  expect(sp.points[2]).toEqual(curveBefore.points[2]);
  const p1 = sp.points[1];

  // 4a — handles independently: Alt-drag the outgoing handle; the incoming one stays and the anchor becomes a corner
  await dragWorld(page, p1.outX, p1.outY, 630, 500, 6, { modifiers: ['Alt'] });
  sp = (await paths(page)).find((p) => p.id === curveId)!.subs[0];
  near(sp.points[1].outX, 630);
  near(sp.points[1].outY, 500);
  expect(sp.points[1].inX).toBeCloseTo(p1.inX, 6);
  expect(sp.points[1].inY).toBeCloseTo(p1.inY, 6);
  expect(sp.points[1].kind).toBe('corner');

  // 4b — curve continuity: dragging a handle of a smooth anchor turns the other handle with it (collinear, opposite)
  const p2 = sp.points[2];
  await dragWorld(page, p2.inX, p2.inY, 640, 260, 6);
  sp = (await paths(page)).find((p) => p.id === curveId)!.subs[0];
  const q = sp.points[2];
  near(q.inX, 640);
  near(q.inY, 260);
  const vin = { x: q.inX - q.x, y: q.inY - q.y }, vout = { x: q.outX - q.x, y: q.outY - q.y };
  expect(Math.abs(vin.x * vout.y - vin.y * vout.x) / (Math.hypot(vin.x, vin.y) * Math.hypot(vout.x, vout.y))).toBeLessThan(1e-6);
  expect(vin.x * vout.x + vin.y * vout.y).toBeLessThan(0);

  // 4c — link the handles again: the Anchor Point tool dragged from the corner anchor pulls out mirrored handles
  await tool(page, 'convertAnchor');
  await dragWorld(page, 550, 450, 600, 450, 6);
  sp = (await paths(page)).find((p) => p.id === curveId)!.subs[0];
  near(sp.points[1].outX, 600);
  near(sp.points[1].outY, 450);
  near(sp.points[1].inX, 2 * sp.points[1].x - sp.points[1].outX, 1e-6);
  near(sp.points[1].inY, 2 * sp.points[1].y - sp.points[1].outY, 1e-6);
  expect(sp.points[1].kind).toBe('symmetric');

  // 5 — smooth → corner: a click with the Anchor Point tool retracts both handles
  await clickWorld(page, 700, 300);
  sp = (await paths(page)).find((p) => p.id === curveId)!.subs[0];
  at(sp.points[2], 700, 300);
  expect(retracted(sp.points[2])).toBe(true);
  expect(sp.points[2].kind).toBe('corner');

  // 6 — delete the middle anchor: the path stays one open path through its other anchors
  await tool(page, 'deleteAnchor');
  await clickWorld(page, 550, 450);
  sp = (await paths(page)).find((p) => p.id === curveId)!.subs[0];
  expect(sp.closed).toBe(false);
  expect(sp.points).toHaveLength(2);
  at(sp.points[0], 400, 300);
  at(sp.points[1], 700, 300);

  // 7 — join two paths (Object ▸ Path ▸ Join): one open path with all five anchors, joined at the nearest ends
  await tool(page, 'select');
  await page.keyboard.press(`${mod}+a`);
  await command(page, 'object.join');
  ps = await paths(page);
  expect(ps).toHaveLength(1);
  sp = ps[0].subs[0];
  expect(sp.closed).toBe(false);
  expect(sp.points).toHaveLength(5);
  const xs = sp.points.map((p) => `${Math.round(p.x)},${Math.round(p.y)}`);
  expect(new Set(xs)).toEqual(new Set(['100,100', '250,100', '250,250', '400,300', '700,300']));
  // nearest ends are joined: (250,250) next to (400,300)
  const i250 = xs.indexOf('250,250');
  expect(Math.abs(i250 - xs.indexOf('400,300'))).toBe(1);
  const openGeom = sp;

  // 8 — open → closed with the pen: continue from an end anchor, click the first one
  const last = sp.points[sp.points.length - 1], first = sp.points[0];
  await tool(page, 'pen');
  await clickWorld(page, last.x, last.y);
  await clickWorld(page, first.x, first.y);
  await page.keyboard.press('Escape');
  sp = (await paths(page))[0].subs[0];
  expect(sp.closed).toBe(true);
  expect(sp.points).toHaveLength(5);
  const closedGeom = sp;

  // 9 — undo the edit restores the open path exactly; redo closes it again
  await page.keyboard.press(`${mod}+z`);
  sp = (await paths(page))[0].subs[0];
  expect(sp).toEqual(openGeom);
  await page.keyboard.press(`${mod}+Shift+z`);
  sp = (await paths(page))[0].subs[0];
  expect(sp).toEqual(closedGeom);

  // 10 — save, reload the page, reopen: every anchor, handle and anchor type is still there, and still editable
  await page.keyboard.press(`${mod}+s`);
  await expect(page.getByTestId('save-state')).toHaveText(/Saved|已保存/);
  await page.reload();
  await expect(page.getByTestId('home')).toBeVisible();
  await page.getByTestId('project-card').first().locator('.project-thumb').click();
  await expect(page.getByTestId('home')).toBeHidden();
  sp = (await paths(page))[0].subs[0];
  expect(sp).toEqual(closedGeom);
  await tool(page, 'direct');
  await clickWorld(page, 250, 100);
  await dragWorld(page, 250, 100, 260, 80, 6);
  sp = (await paths(page))[0].subs[0];
  expect(sp.points.some((p) => Math.abs(p.x - 260) <= TOL && Math.abs(p.y - 80) <= TOL)).toBe(true);
});

test('pen joins the end of another open path; Direct Selection Delete breaks the path when the option is on (spec 1.1)', async ({ page }) => {
  test.setTimeout(60_000);
  await freshApp(page);
  await newDocument(page, 800, 600, 'Pen join');
  const key = (p: Pt) => `${Math.round(p.x)},${Math.round(p.y)}`;

  // two open paths: A, then B, and while drawing B click an end of A — one path, A is gone, B keeps its identity
  await tool(page, 'pen');
  await clickWorld(page, 100, 100);
  await clickWorld(page, 300, 100);
  await page.keyboard.press('Enter');
  const aGeom = (await paths(page))[0].subs[0];
  await clickWorld(page, 100, 300);
  await clickWorld(page, 300, 300);
  let ps = await paths(page);
  expect(ps).toHaveLength(2);
  const bId = ps.find((p) => p.subs[0].points.length === 2 && Math.round(p.subs[0].points[0].y) === 300)!.id;
  const bBefore = ps.find((p) => p.id === bId)!.subs[0];
  await clickWorld(page, 300, 100);
  ps = await paths(page);
  expect(ps).toHaveLength(1);
  expect(ps[0].id).toBe(bId);
  let sp = ps[0].subs[0];
  expect(sp.closed).toBe(false);
  expect(sp.points.map(key)).toEqual(['100,300', '300,300', '300,100', '100,100']);
  // a click (no drag) leaves the joining segment straight
  expect(retracted(sp.points[2])).toBe(true);
  const joined = sp;

  // the join is one undo step: undo gives back both paths unchanged; redo joins again
  await page.keyboard.press(`${mod}+z`);
  ps = await paths(page);
  expect(ps).toHaveLength(2);
  expect(ps.find((p) => p.id === bId)!.subs[0]).toEqual(bBefore);
  expect(ps.find((p) => p.id !== bId)!.subs[0]).toEqual(aGeom);
  await page.keyboard.press(`${mod}+Shift+z`);
  ps = await paths(page);
  expect(ps).toHaveLength(1);
  expect(ps[0].subs[0]).toEqual(joined);

  // a drag on the end being joined makes it a smooth anchor (like closing a path)
  await clickWorld(page, 500, 100);
  await clickWorld(page, 500, 300);
  await dragWorld(page, 100, 100, 60, 100, 6);
  ps = await paths(page);
  expect(ps).toHaveLength(1);
  sp = ps[0].subs[0];
  expect(sp.points.map(key)).toEqual(['500,100', '500,300', '100,100', '300,100', '300,300', '100,300']);
  near(sp.points[2].outX, 60);
  near(sp.points[2].outY, 100);
  near(sp.points[2].inX, 2 * sp.points[2].x - sp.points[2].outX, 1e-6);
  near(sp.points[2].inY, 2 * sp.points[2].y - sp.points[2].outY, 1e-6);
  expect(sp.points[2].kind).toBe('symmetric');
  const six = sp;
  await page.keyboard.press('Escape');

  // Direct Selection: with the FORMATIVE preset the option starts off; turn it on in the options bar
  await tool(page, 'direct');
  const opt = page.getByTestId('opt-delete-splits');
  await expect(opt).not.toBeChecked();
  await opt.check();
  await clickWorld(page, 300, 100);
  await page.keyboard.press('Delete');
  ps = await paths(page);
  expect(ps.map((p) => p.subs[0].points.map(key)).sort((a, b) => b.length - a.length)).toEqual([['500,100', '500,300', '100,100'], ['300,300', '100,300']]);
  expect(ps.every((p) => !p.subs[0].closed)).toBe(true);
  const d = await doc(page);
  const styles = nodesOfType(d, 'path').map((n) => JSON.stringify([(n as unknown as { fills: unknown }).fills, n.strokes]));
  expect(new Set(styles).size).toBe(1);
  // one undo step back to the single path
  await page.keyboard.press(`${mod}+z`);
  ps = await paths(page);
  expect(ps).toHaveLength(1);
  expect(ps[0].subs[0]).toEqual(six);

  // option off: Delete bridges the gap and the path stays one piece
  await opt.uncheck();
  await clickWorld(page, 300, 100);
  await page.keyboard.press('Delete');
  ps = await paths(page);
  expect(ps).toHaveLength(1);
  expect(ps[0].subs[0].points.map(key)).toEqual(['500,100', '500,300', '100,100', '300,300', '100,300']);
});
