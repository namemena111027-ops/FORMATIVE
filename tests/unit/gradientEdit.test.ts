// @vitest-environment happy-dom
/** On-canvas gradient editing (takeover §9.3): the gradient annotator of the Gradient tool. */
import { describe, expect, it, vi } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createShape, makeFill, rgba } from '../../src/core/document/factory';
import { insertNode } from '../../src/core/document/tree';
import { colorAt, gradientEnds, insertStop, moveStop, removeStop, withEnds, type GradientPaint } from '../../src/app/ops/gradientEdit';
import { gradientTool } from '../../src/tools/rasterTools';
import { annotatorHover, chosenStop } from '../../src/tools/gradientAnnotator';
import type { ToolPointer } from '../../src/tools/types';
import type { PathNode } from '../../src/core/document/types';
import type { Vec2 } from '../../src/core/geometry/vec';

const RED = rgba(255, 0, 0), BLUE = rgba(0, 0, 255);
const LIN: GradientPaint = { type: 'linear', stops: [{ offset: 0, color: RED }, { offset: 1, color: BLUE }], x1: 0, y1: 50, x2: 200, y2: 50 };

describe('gradient helpers', () => {
  it('colour at a location, new stops keep the look, moving keeps the order, two stops stay', () => {
    expect(colorAt(LIN.stops, 0.5)).toEqual({ r: 128, g: 0, b: 128, a: 1 });
    expect(colorAt(LIN.stops, -1)).toEqual(RED);
    expect(colorAt(LIN.stops, 2)).toEqual(BLUE);
    const ins = insertStop(LIN.stops, 0.25);
    expect(ins.index).toBe(1);
    expect(ins.stops[1]).toEqual({ offset: 0.25, color: { r: 191, g: 0, b: 64, a: 1 } });
    // moving the first stop past the middle one: it is now second
    const mv = moveStop(ins.stops, 0, 0.6);
    expect(mv.index).toBe(1);
    expect(mv.stops.map((s) => s.offset)).toEqual([0.25, 0.6, 1]);
    expect(moveStop(LIN.stops, 1, 7).stops[1].offset).toBe(1);
    expect(removeStop(ins.stops, 1)).toEqual(LIN.stops);
    expect(removeStop(LIN.stops, 0)).toBeNull();
  });

  it('ends of linear and radial gradients; a radial focal point follows its centre', () => {
    expect(gradientEnds(LIN)).toEqual({ a: { x: 0, y: 50 }, b: { x: 200, y: 50 } });
    const rad: GradientPaint = { type: 'radial', stops: LIN.stops, cx: 50, cy: 50, r: 40, fx: 60, fy: 50 };
    expect(gradientEnds(rad)).toEqual({ a: { x: 50, y: 50 }, b: { x: 90, y: 50 } });
    expect(withEnds(rad, { x: 70, y: 40 }, { x: 70, y: 100 })).toMatchObject({ cx: 70, cy: 40, fx: 80, fy: 40, r: 60 });
  });
});

describe('Gradient tool annotator', () => {
  function scene() {
    // a 200 × 100 rectangle moved to (100, 50), filled with a horizontal red → blue gradient
    const r = createShape({ kind: 'rect', x: 0, y: 0, width: 200, height: 100, radius: 0 }, { fills: [makeFill(LIN)], strokes: [], transform: [1, 0, 0, 1, 100, 50] });
    const doc = insertNode(createDocument({ width: 500, height: 300 }), r);
    const e = new EditorEngine();
    const s = e.openDocument(doc, new RenderResources(monoMeasurer));
    s.setSelection([r.id]);
    const ctx = { engine: e, session: s };
    /** the rectangle's gradient (linear in every case here) */
    const paint = () => (s.doc.nodes[r.id] as PathNode).fills[0].paint as Extract<GradientPaint, { type: 'linear' }>;
    /** pointer at a screen point */
    const at = (screen: Vec2, mods: Partial<ToolPointer> = {}): ToolPointer => ({
      screen, world: s.screenToWorld(screen), button: 0, buttons: 1, shift: false, alt: false, mod: false, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'mouse', time: 0, ...mods,
    });
    const scr = (x: number, y: number) => s.worldToScreen({ x, y });
    const zoom = s.viewport.zoom;
    /** the screen point of a stop: on the bar, 14 px below it */
    const stopAt = (offset: number) => {
      const p = scr(100 + 200 * offset, 100);
      return { x: p.x, y: p.y + 14 };
    };
    const dragScreen = (from: Vec2, to: Vec2, mods: Partial<ToolPointer> = {}) => {
      gradientTool.down!(ctx, at(from, mods));
      gradientTool.move!(ctx, at({ x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }, mods));
      gradientTool.move!(ctx, at(to, mods));
      gradientTool.up!(ctx, at(to, { ...mods, buttons: 0 }));
    };
    return { e, s, r, ctx, paint, at, scr, zoom, stopAt, dragScreen };
  }

  it('dragging the end changes the length and angle; dragging the start moves the gradient; each is one undo step', () => {
    const { s, paint, scr, dragScreen } = scene();
    const steps = s.history.entries().past.length;
    // end (world 300, 100) → (250, 150): local (150, 100)
    dragScreen(scr(300, 100), scr(250, 150));
    expect(paint()).toMatchObject({ x1: 0, y1: 50 });
    expect(paint().x2).toBeCloseTo(150);
    expect(paint().y2).toBeCloseTo(100);
    expect(s.history.entries().past.length).toBe(steps + 1);
    // Shift keeps 45° steps
    dragScreen(scr(250, 150), scr(300, 160), { shift: true });
    expect(paint().y2).toBeCloseTo(50);
    // start (world 100, 100) moved by (+20, −10): both ends move
    dragScreen(scr(100, 100), scr(120, 90));
    expect(paint().x1).toBeCloseTo(20);
    expect(paint().y1).toBeCloseTo(40);
    expect(paint().y2).toBeCloseTo(40);
    s.undo();
    expect(paint()).toMatchObject({ x1: 0, y1: 50 });
  });

  it('a click on the bar adds a stop with the colour there; a stop drags along the bar; dragged away it is removed; Delete removes the chosen one', () => {
    const { s, ctx, paint, at, scr, stopAt, dragScreen } = scene();
    // click the bar at a quarter
    const q = scr(150, 100);
    gradientTool.down!(ctx, at(q));
    gradientTool.up!(ctx, at(q, { buttons: 0 }));
    expect(paint().stops).toHaveLength(3);
    expect(paint().stops[1].offset).toBeCloseTo(0.25);
    expect(paint().stops[1].color).toEqual({ r: 191, g: 0, b: 64, a: 1 });
    expect(chosenStop(s)).toBe(1);
    // drag that stop to three quarters
    dragScreen(stopAt(0.25), stopAt(0.75));
    expect(paint().stops[1].offset).toBeCloseTo(0.75);
    expect(paint().stops[1].color).toEqual({ r: 191, g: 0, b: 64, a: 1 });
    // drag the first stop past it: the order follows
    dragScreen(stopAt(0), stopAt(0.9));
    expect(paint().stops.map((x) => x.offset.toFixed(2))).toEqual(['0.75', '0.90', '1.00']);
    expect(paint().stops[1].color).toEqual(RED);
    const steps = s.history.entries().past.length;
    // drag the stop at 0.9 far below the bar: removed, one step
    const from = stopAt(0.9);
    dragScreen(from, { x: from.x, y: from.y + 120 });
    expect(paint().stops.map((x) => x.offset.toFixed(2))).toEqual(['0.75', '1.00']);
    expect(s.history.entries().past.length).toBe(steps + 1);
    // two stops left: dragging one away does not remove it
    const last = stopAt(1);
    dragScreen(last, { x: last.x, y: last.y + 120 });
    expect(paint().stops).toHaveLength(2);
    // Delete: add one, choose it, delete it
    gradientTool.down!(ctx, at(scr(200, 100)));
    gradientTool.up!(ctx, at(scr(200, 100), { buttons: 0 }));
    expect(paint().stops).toHaveLength(3);
    expect(gradientTool.key!(ctx, new KeyboardEvent('keydown', { key: 'Delete' }))).toBe(true);
    expect(paint().stops).toHaveLength(2);
    s.undo();
    expect(paint().stops).toHaveLength(3);
  });

  it('elsewhere a drag sets a new gradient direction (keeping the stops); nothing is shown without a gradient', async () => {
    const { s, r, paint, scr, dragScreen } = scene();
    dragScreen(scr(150, 60), scr(150, 140));
    // the tool loads the vector operations on first use
    await vi.waitFor(() => expect(paint()).toMatchObject({ type: 'linear', x1: 50, y1: 10, x2: 50, y2: 90 }));
    expect(paint().stops).toHaveLength(2);
    s.setSelection([]);
    expect(chosenStop(s)).toBeNull();
    void r;
  });

  it('a midpoint diamond above the bar drags along it (13%–87% of the stretch), one undo step; hidden when the stops are close on screen', () => {
    const { s, ctx, paint, at, scr, zoom, dragScreen } = scene();
    /** the screen point of a diamond: on the bar, 9 px above it */
    const midAt = (t: number) => {
      const p = scr(100 + 200 * t, 100);
      return { x: p.x, y: p.y - 9 };
    };
    expect(annotatorHover(s, midAt(0.5))).toBe(true);
    const steps = s.history.entries().past.length;
    dragScreen(midAt(0.5), midAt(0.3));
    expect(paint().stops[0].midpoint).toBeCloseTo(0.3, 6);
    expect(paint().stops).toHaveLength(2);
    expect(s.history.entries().past.length).toBe(steps + 1);
    // the colour half way is now at 0.3
    expect(colorAt(paint().stops, 0.3)).toEqual({ r: 128, g: 0, b: 128, a: 1 });
    // clamped: dragged almost onto the first stop it stops at 13%
    dragScreen(midAt(0.3), midAt(0.02));
    expect(paint().stops[0].midpoint).toBeCloseTo(0.13, 6);
    s.undo();
    expect(paint().stops[0].midpoint).toBeCloseTo(0.3, 6);
    s.undo();
    expect(paint().stops[0].midpoint).toBeUndefined();
    // a stop close to the first one: that stretch has no diamond (a press there is on the bar), the other one still has
    const near = 12 / (200 * zoom); // 12 screen px from the start (past the start handle)
    gradientTool.down!(ctx, at(scr(100 + 200 * near, 100)));
    gradientTool.up!(ctx, at(scr(100 + 200 * near, 100), { buttons: 0 }));
    expect(paint().stops).toHaveLength(3);
    expect(annotatorHover(s, midAt(near / 2))).toBe(false);
    expect(annotatorHover(s, midAt((near + 1) / 2))).toBe(true);
    dragScreen(midAt((near + 1) / 2), midAt(near + (1 - near) * 0.75));
    expect(paint().stops[1].midpoint).toBeCloseTo(0.75, 6);
    expect(paint().stops[0].midpoint).toBeUndefined();
  });
});
