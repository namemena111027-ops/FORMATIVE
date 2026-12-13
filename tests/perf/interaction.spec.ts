import { test } from '@playwright/test';
import { freshApp, newDocument, engineEval } from '../e2e/helpers';

/**
 * Interaction costs in a 1000-object document, measured inside the page
 * (synthetic pointer events dispatched to the viewport, timed with
 * performance.now and two animation frames so React's commit and the canvas
 * paint are included). No Playwright round trip per event.
 */
test.skip(({ browserName }) => browserName !== 'chromium', 'one browser is enough for these numbers');

const ADD = (n: number) => `(e) => {
  const s = e.active();
  s.execute('bench', (d) => {
    const root = d.nodes[d.rootId];
    const nodes = { ...d.nodes };
    const kids = [];
    for (let i = 0; i < ${n}; i++) {
      const id = 'b' + i, x = (i * 37) % 1900 + 30, y = Math.floor(i / 50) * 30 + (i % 7) * 20 + 30;
      const pts = [[x + 12, y], [x, y + 12], [x - 12, y], [x, y - 12]].map(([px, py]) => ({ x: px, y: py, inX: px, inY: py, outX: px, outY: py, kind: 'corner' }));
      nodes[id] = { id, type: 'path', name: id, parent: d.rootId, transform: [1,0,0,1,0,0], visible: true, locked: false, opacity: 1, blendMode: 'normal', clipped: false, mask: null, vectorMask: null, effects: [], rev: 0, shape: null,
        geometry: { fillRule: 'nonzero', subpaths: [{ closed: true, points: pts }] }, fills: [{ id: id + 'f', paint: { type: 'solid', color: { r: i % 255, g: 120, b: 200, a: 1 } }, opacity: 1, enabled: true }], strokes: [] };
      kids.push(id);
    }
    nodes[d.rootId] = { ...root, children: kids, rev: root.rev + 1 };
    return { ...d, nodes };
  });
  e.fitToScreen();
}`;

for (const n of [1000, 3000])
test(`interaction costs with ${n} objects`, async ({ page }) => {
  await freshApp(page);
  await newDocument(page, 2000, 1500, 'Interaction');
  await engineEval(page, ADD(n));
  await engineEval(page, `(e) => e.setTool('select')`);
  const r = await page.evaluate(async () => {
    const vp = document.querySelector('[data-testid="viewport"]') as HTMLElement;
    const box = vp.getBoundingClientRect();
    const frames = () => new Promise<void>((res) => requestAnimationFrame(() => requestAnimationFrame(() => res())));
    const median = (xs: number[]) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)];
    const ev = (type: string, x: number, y: number, buttons: number) =>
      new PointerEvent(type, { clientX: box.left + x, clientY: box.top + y, bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0, buttons });
    const target = () => document.elementFromPoint(box.left + 300, box.top + 300) as HTMLElement;
    const t = target();
    // the floor: two animation frames with nothing to do
    const idle: number[] = [];
    for (let i = 0; i < 10; i++) {
      const t0 = performance.now();
      await frames();
      idle.push(performance.now() - t0);
    }
    // hover: handler time and handler + paint
    const hoverSync: number[] = [], hoverFrame: number[] = [];
    for (let i = 0; i < 30; i++) {
      const t0 = performance.now();
      t.dispatchEvent(ev('pointermove', 200 + i * 7, 200 + (i % 5) * 9, 0));
      hoverSync.push(performance.now() - t0);
      await frames();
      hoverFrame.push(performance.now() - t0);
    }
    // click-select one object: until React (panels, Control bar) and the canvas have updated
    const clicks: number[] = [];
    for (let i = 0; i < 8; i++) {
      const t0 = performance.now();
      t.dispatchEvent(ev('pointerdown', 260 + i * 40, 260, 1));
      t.dispatchEvent(ev('pointerup', 260 + i * 40, 260, 0));
      await frames();
      clicks.push(performance.now() - t0);
    }
    // select all, then drag-move: per pointer step (handler + frame)
    (window as unknown as { __formative: { run(id: string): void } }).__formative.run('select.allObjects');
    await frames();
    const sel = (window as unknown as { __formative: { engine: { active(): { selection: string[] } } } }).__formative.engine.active().selection.length;
    t.dispatchEvent(ev('pointerdown', 300, 300, 1));
    const drag: number[] = [];
    for (let i = 1; i <= 20; i++) {
      const t0 = performance.now();
      t.dispatchEvent(ev('pointermove', 300 + i * 3, 300 + i * 2, 1));
      await frames();
      drag.push(performance.now() - t0);
    }
    const t1 = performance.now();
    t.dispatchEvent(ev('pointerup', 360, 340, 0));
    await frames();
    const dragCommit = performance.now() - t1;
    const layerRows = document.querySelectorAll('[data-testid="layer-row"]').length;
    return {
      idleTwoFramesMs: +median(idle).toFixed(1),
      hoverHandlerMs: +median(hoverSync).toFixed(2),
      hoverWithFrameMs: +median(hoverFrame).toFixed(1),
      clickSelectWithFrameMs: +median(clicks).toFixed(1),
      selectedForDrag: sel,
      dragStepWithFrameMs: +median(drag).toFixed(1),
      dragStepMaxMs: +Math.max(...drag).toFixed(1),
      dragCommitMs: +dragCommit.toFixed(1),
      layerRowsInDom: layerRows,
    };
  });
  console.log(n, JSON.stringify(r));
  test.info().annotations.push({ type: 'interaction', description: JSON.stringify(r) });
});
