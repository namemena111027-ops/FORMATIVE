/**
 * "Scale Strokes & Effects" off (takeover §7): the lengths in an object's
 * appearance are divided by the mean scale of the transform — strokes,
 * dashes, effect distances, vector-effect sizes — and nothing else; values
 * come from the document before the scale, so a drag that updates many
 * times stays exact (and back at 100% they are the same as before); groups
 * pass it on to their contents.
 */
// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { scaleAbout, transformAgain, rotateAbout } from '../../src/app/ops/transform';
import { setFrame } from '../../src/app/ops/vector';
import { keepStyleSize, scaleEffect, scalePathEffect, styleScaleOf } from '../../src/core/document/styleScale';
import { createDocument, createGroup, createShape, makeStroke, solid, rgba } from '../../src/core/document/factory';
import { insertNode } from '../../src/core/document/tree';
import type { Effect, FormativeDocument, PathEffect, PathNode } from '../../src/core/document/types';

const sq = (strokeW: number, extra: Partial<PathNode> = {}) => ({ ...createShape({ kind: 'rect', x: 0, y: 0, width: 50, height: 50, radius: 0 }, { strokes: [makeStroke(solid(rgba(0, 0, 0)), strokeW, { dash: [6, 2], dashOffset: 1 })] }), ...extra });

describe('Scale Strokes & Effects off', () => {
  it('the scale of a transform: √|det|; 1 for moves, rotations, reflections and degenerate ones', () => {
    expect(styleScaleOf([2, 0, 0, 2, 5, 5])).toBe(2);
    expect(styleScaleOf([4, 0, 0, 1, 0, 0])).toBe(2);
    expect(styleScaleOf([-1, 0, 0, 1, 0, 0])).toBe(1);
    expect(styleScaleOf([Math.cos(1), Math.sin(1), -Math.sin(1), Math.cos(1), 0, 0])).toBeCloseTo(1, 12);
    expect(styleScaleOf([0, 0, 0, 0, 0, 0])).toBe(1);
  });

  it('effects: distances and radii change, percentages, angles and colours do not', () => {
    const shadow: Effect = { id: 'e', enabled: true, type: 'dropShadow', dx: 4, dy: -2, blur: 6, color: rgba(0, 0, 0), opacity: 0.5 };
    expect(scaleEffect(shadow, 0.5)).toEqual({ ...shadow, dx: 2, dy: -1, blur: 3 });
    const bevel = { id: 'b', enabled: true, type: 'bevel', style: 'inner', direction: 'up', depth: 100, size: 10, soften: 2, angle: 120, altitude: 30, highlight: rgba(255, 255, 255), highlightOpacity: 0.75, shadow: rgba(0, 0, 0), shadowOpacity: 0.75 } as Effect;
    expect(scaleEffect(bevel, 2)).toEqual({ ...bevel, size: 20, soften: 4 });
    const noise: Effect = { id: 'n', enabled: true, type: 'noise', amount: 10, monochrome: false, seed: 1 };
    expect(scaleEffect(noise, 3)).toBe(noise);
    const motion: Effect = { id: 'm', enabled: true, type: 'motionBlur', angle: 30, distance: 8 };
    expect(scaleEffect(motion, 0.25)).toEqual({ ...motion, distance: 2 });
    const zz: PathEffect = { id: 'z', enabled: true, type: 'zigZag', size: 8, ridges: 4, smooth: false };
    expect(scalePathEffect(zz, 0.5)).toEqual({ ...zz, size: 4 });
    const tr: PathEffect = { id: 't', enabled: true, type: 'transform', scaleX: 90, scaleY: 90, moveX: 10, moveY: -4, angle: 15, reflectX: false, reflectY: false, copies: 3 };
    expect(scalePathEffect(tr, 2)).toEqual({ ...tr, moveX: 20, moveY: -8 });
  });

  it('a group and its contents keep their look, from the values before the scale (repeat-safe)', () => {
    let doc: FormativeDocument = createDocument({ width: 200, height: 200 });
    const a = sq(4, { effects: [{ id: 'g', enabled: true, type: 'gaussianBlur', radius: 3 }], pathEffects: [{ id: 'r', enabled: true, type: 'roundCorners', radius: 5 }] });
    const b = sq(2);
    const g = createGroup('G');
    doc = insertNode(doc, g);
    doc = insertNode(doc, { ...a, parent: g.id }, g.id);
    doc = insertNode(doc, { ...b, parent: g.id }, g.id);
    const base = doc;
    // a drag: the same base each time
    let d = keepStyleSize(doc, base, g.id, 0.5);
    d = keepStyleSize(d, base, g.id, 0.25);
    const A = d.nodes[a.id] as PathNode, B = d.nodes[b.id] as PathNode;
    expect(A.strokes[0].width).toBe(1);
    expect(A.strokes[0].dash).toEqual([1.5, 0.5]);
    expect(A.strokes[0].dashOffset).toBe(0.25);
    expect(A.effects[0]).toMatchObject({ radius: 0.75 });
    expect(A.pathEffects![0]).toMatchObject({ radius: 1.25 });
    expect(B.strokes[0].width).toBe(0.5);
    expect(A.rev).toBeGreaterThan((base.nodes[a.id] as PathNode).rev);
    // f = 1 is no change at all, and back at 100% in a drag the sizes are those of before
    expect(keepStyleSize(doc, base, g.id, 1)).toBe(doc);
    const back = keepStyleSize(d, base, g.id, 1);
    expect((back.nodes[a.id] as PathNode).strokes).toBe((base.nodes[a.id] as PathNode).strokes);
    expect((back.nodes[b.id] as PathNode).strokes[0].width).toBe(2);
  });

  it('the commands: Scale dialog, Transform Again and the W field keep the look when off; rotation never changes it; on as before', () => {
    let doc: FormativeDocument = createDocument({ width: 400, height: 300 });
    const a = sq(8);
    doc = insertNode(doc, a);
    const e = new EditorEngine();
    const s = e.openDocument(doc, new RenderResources(monoMeasurer));
    s.setSelection([a.id]);
    const w = () => (s.doc.nodes[a.id] as PathNode).strokes[0].width;
    // on (the design starts with it off)
    expect(e.state.view.scaleStrokes).toBe(false);
    e.store.set((st) => ({ view: { ...st.view, scaleStrokes: true } }));
    scaleAbout(e, 200, 200);
    expect(w()).toBe(8);
    s.undo();
    e.store.set((st) => ({ view: { ...st.view, scaleStrokes: false } }));
    scaleAbout(e, 200, 200);
    expect(w()).toBe(4);
    transformAgain(e);
    expect(w()).toBe(2);
    rotateAbout(e, 30);
    expect(w()).toBeCloseTo(2, 12);
    s.undo();
    s.undo();
    s.undo();
    expect(w()).toBe(8);
    setFrame(e, { width: 25 }, true);
    expect(w()).toBe(16);
  });
});

