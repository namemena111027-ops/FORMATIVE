/**
 * Object ▸ Transform (Illustrator-style): Move, Rotate, Reflect, Scale and
 * Shear by numbers (with Copy), Transform Each, and Transform Again, which
 * repeats the last transform — including a move made by dragging or with the
 * arrow keys — on the current selection.
 *
 * Angles follow the rest of this product: positive = clockwise on screen
 * (Illustrator counts counter-clockwise). Every operation is one undo step.
 */
import type { EditorEngine } from '../engine';
import type { DocSession } from '../session';
import type { ID } from '../../core/document/types';
import { type Mat, IDENTITY, about, apply, compose, invert, multiply, rotation, scaling, translate } from '../../core/geometry/matrix';
import type { Vec2 } from '../../core/geometry/vec';
import type { Rect } from '../../core/geometry/rect';
import { parentWorldMatrix, sortByRenderOrder, topLevelOnly, updateNode, worldMatrix } from '../../core/document/tree';
import { selectionBounds, selectionFrame } from '../../tools/common';
import { duplicateInDoc } from './layers';
import { keepCornerSize, keepStyleSize, styleScaleOf } from '../../core/document/styleScale';
import { mulberry32 } from '../../core/geometry/vectorEffects';

/** Scale Strokes & Effects (Properties panel, Scale dialog; on unless turned off) */
export const scaleStylesOn = (engine: EditorEngine): boolean => engine.state.view.scaleStrokes !== false;
/** Scale Corners (Properties ▸ Preferences; on unless turned off): live rectangle corners scale with the rectangle */
export const scaleCornersOn = (engine: EditorEngine): boolean => engine.state.view.scaleCorners !== false;

const RAD = Math.PI / 180;

/** What Transform Again repeats. */
export type TransformMemory =
  /** a move, or a transform about a point the user placed: the same world-space change again */
  | { kind: 'world'; D: Mat; copy: boolean; label: string }
  /** `L` in the selection frame's own axes, about its point (u, v): bounding-box scaling */
  | { kind: 'frame'; L: Mat; u: number; v: number; copy: boolean; label: string }
  /**
   * `L` in world axes about the selection's point (u, v): rotate / reflect / scale / shear about the centre.
   * The point is on the selection frame, or on the axis-aligned bounds with `box: 'bounds'` (Properties panel, flips)
   */
  | { kind: 'about'; L: Mat; u: number; v: number; box?: 'bounds'; copy: boolean; label: string }
  | { kind: 'each'; params: EachParams; copy: boolean; label: string };

export interface EachParams {
  /** percent */
  scaleX: number;
  scaleY: number;
  moveX: number;
  moveY: number;
  /** degrees, clockwise */
  angle: number;
  /** mirror across the horizontal axis (upside down) */
  reflectX: boolean;
  /** mirror across the vertical axis (left ↔ right) */
  reflectY: boolean;
  /** reference point within each object's bounds: 0, 0.5 or 1 */
  u: number;
  v: number;
  /**
   * Random (Illustrator: Transform Each ▸ Random): every object gets its own
   * values between no change and the ones given — scale between 100% and the
   * value (the same fraction for both directions, so proportions stay),
   * move and rotate between 0 and the value. Drawn from `seed` and the
   * object's ID, so the preview, the result and Transform Again agree.
   */
  random?: boolean;
  seed?: number;
}

/** a 32-bit hash of an object ID mixed with a seed (FNV-1a) */
function seedFor(seed: number, id: ID): number {
  let h = (0x811c9dc5 ^ seed) >>> 0;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193) >>> 0;
  return h;
}

/** the values Transform Each uses for one object (the given ones, or random ones within them) */
export function eachValuesFor(id: ID, p: EachParams): Pick<EachParams, 'scaleX' | 'scaleY' | 'moveX' | 'moveY' | 'angle'> {
  if (!p.random) return p;
  const r = mulberry32(seedFor(p.seed ?? 1, id));
  const ks = r(), kx = r(), ky = r(), ka = r();
  return { scaleX: 100 + (p.scaleX - 100) * ks, scaleY: 100 + (p.scaleY - 100) * ks, moveX: p.moveX * kx, moveY: p.moveY * ky, angle: p.angle * ka };
}

export const reflectAcross = (axisDeg: number): Mat => compose(rotation(axisDeg * RAD), scaling(1, -1), rotation(-axisDeg * RAD));
/** shear along an axis at `axisDeg`; positive angles lean clockwise */
export function shearAlong(angleDeg: number, axisDeg = 0): Mat {
  const k = Math.tan(angleDeg * RAD);
  return compose(rotation(axisDeg * RAD), [1, 0, -k, 1, 0, 0], rotation(-axisDeg * RAD));
}

const point = (r: Rect, u: number, v: number): Vec2 => ({ x: r.x + r.width * u, y: r.y + r.height * v });

function targets(engine: EditorEngine): { s: DocSession; ids: ID[] } {
  const s = engine.requireActive();
  const ids = sortByRenderOrder(s.doc, topLevelOnly(s.doc, engine.editableSelection()));
  if (!ids.length) throw new Error('error.nothingSelected');
  return { s, ids };
}

/** The world-space change a memory stands for, for this selection. */
export function resolveMemory(s: DocSession, ids: ID[], t: Exclude<TransformMemory, { kind: 'each' }>): Mat {
  if (t.kind === 'world') return t.D;
  if (t.kind === 'about' && t.box === 'bounds') {
    const b = selectionBounds(s, ids);
    if (!b) throw new Error('error.nothingSelected');
    return about(t.L, point(b, t.u, t.v));
  }
  const f = selectionFrame(s, ids);
  if (!f) throw new Error('error.nothingSelected');
  if (t.kind === 'about') return about(t.L, apply(f.matrix, point(f.local, t.u, t.v)));
  const inv = invert(f.matrix);
  if (!inv) throw new Error('error.sizeZero');
  return compose(f.matrix, about(t.L, point(f.local, t.u, t.v)), inv);
}

/** Apply a world-space change to the objects (or to copies of them, which become the selection) as one undo step. */
export function applyWorld(engine: EditorEngine, ids: ID[], D: Mat | ((id: ID, s: DocSession) => Mat), copy: boolean, label: string): ID[] {
  const s = engine.requireActive();
  let out = ids;
  s.execute(copy ? 'history.transformCopy' : label, (doc) => {
    let d = doc;
    if (copy) {
      const r = duplicateInDoc(s, d, ids);
      d = r.doc;
      out = r.ids;
    }
    const base = d;
    const scaleStyles = scaleStylesOn(engine);
    const scaleCorners = scaleCornersOn(engine);
    out.forEach((id, i) => {
      const m = typeof D === 'function' ? D(ids[i], s) : D;
      const pinv = invert(parentWorldMatrix(d, id));
      if (!pinv) return;
      const t = multiply(pinv, multiply(m, worldMatrix(d, id)));
      if (!t.every(Number.isFinite)) throw new Error('error.sizeZero');
      d = updateNode(d, id, { transform: t });
      if (!scaleStyles) d = keepStyleSize(d, base, id, 1 / styleScaleOf(m));
      if (!scaleCorners) d = keepCornerSize(d, base, id, 1 / styleScaleOf(m));
    });
    return d;
  });
  s.setSelection(out);
  return out;
}

export function remember(engine: EditorEngine, t: TransformMemory): void {
  engine.lastTransform = t;
}

/** Run a transform and remember it for Transform Again. */
export function applyMemory(engine: EditorEngine, t: TransformMemory): ID[] {
  return run(engine, t);
}
function run(engine: EditorEngine, t: TransformMemory): ID[] {
  const { s, ids } = targets(engine);
  const out = t.kind === 'each' ? applyWorld(engine, ids, (id, ss) => eachMatrix(ss, id, t.params), t.copy, t.label) : applyWorld(engine, ids, resolveMemory(s, ids, t), t.copy, t.label);
  remember(engine, t);
  return out;
}

export const moveBy = (engine: EditorEngine, dx: number, dy: number, copy = false) => run(engine, { kind: 'world', D: translate(dx, dy), copy, label: 'history.move' });

/** About a world point the user placed (`origin`), or the selection's centre when there is none. */
function linear(engine: EditorEngine, L: Mat, origin: Vec2 | null, copy: boolean, label: string): ID[] {
  return run(engine, origin ? { kind: 'world', D: about(L, origin), copy, label } : { kind: 'about', L, u: 0.5, v: 0.5, copy, label });
}
export const rotateAbout = (engine: EditorEngine, deg: number, origin: Vec2 | null = null, copy = false) => linear(engine, rotation(deg * RAD), origin, copy, 'history.rotate');
export const reflectAbout = (engine: EditorEngine, axisDeg: number, origin: Vec2 | null = null, copy = false) => linear(engine, reflectAcross(axisDeg), origin, copy, 'history.reflect');
export function scaleAbout(engine: EditorEngine, sxPct: number, syPct: number, origin: Vec2 | null = null, copy = false): ID[] {
  if (!(Math.abs(sxPct) >= 0.01 && Math.abs(syPct) >= 0.01)) throw new Error('error.sizeZero');
  return linear(engine, scaling(sxPct / 100, syPct / 100), origin, copy, 'history.scale');
}
export function shearAbout(engine: EditorEngine, angleDeg: number, axisDeg = 0, origin: Vec2 | null = null, copy = false): ID[] {
  if (!(Math.abs(angleDeg) < 89.5)) throw new Error('error.shearRange');
  return linear(engine, shearAlong(angleDeg, axisDeg), origin, copy, 'history.shear');
}

/** Transform Each: every object about its own reference point. */
export function eachMatrix(s: DocSession, id: ID, p: EachParams): Mat {
  const b = selectionBounds(s, [id]);
  if (!b) return IDENTITY;
  const q = eachValuesFor(id, p);
  const L = compose(rotation(q.angle * RAD), scaling(p.reflectY ? -1 : 1, p.reflectX ? -1 : 1), scaling(q.scaleX / 100, q.scaleY / 100));
  return multiply(translate(q.moveX, q.moveY), about(L, point(b, p.u, p.v)));
}
export function transformEach(engine: EditorEngine, params: EachParams, copy = false): ID[] {
  if (!(Math.abs(params.scaleX) >= 0.01 && Math.abs(params.scaleY) >= 0.01)) throw new Error('error.sizeZero');
  return run(engine, { kind: 'each', params, copy, label: 'history.transformEach' });
}

/** Object ▸ Transform ▸ Transform Again (Illustrator Ctrl+D). */
export function transformAgain(engine: EditorEngine): ID[] {
  const t = engine.lastTransform;
  if (!t) throw new Error('error.nothingToTransformAgain');
  return run(engine, t);
}

/** Object ▸ Transform dialog values. */
export type DialogOp = 'move' | 'rotate' | 'reflect' | 'scale' | 'shear' | 'each';
export interface DialogValues {
  dx: number;
  dy: number;
  /** degrees, clockwise (rotate, shear) */
  angle: number;
  axis: 'horizontal' | 'vertical' | 'angle';
  /** degrees, clockwise from horizontal (axis = 'angle') */
  axisAngle: number;
  uniform: boolean;
  /** percent */
  scale: number;
  scaleX: number;
  scaleY: number;
  each: EachParams;
}
export const DEFAULT_DIALOG_VALUES = (): DialogValues => ({
  dx: 0, dy: 0, angle: 0, axis: 'vertical', axisAngle: 0, uniform: true, scale: 100, scaleX: 100, scaleY: 100,
  each: { scaleX: 100, scaleY: 100, moveX: 0, moveY: 0, angle: 0, reflectX: false, reflectY: false, u: 0.5, v: 0.5 },
});

const axisDeg = (v: DialogValues) => (v.axis === 'horizontal' ? 0 : v.axis === 'vertical' ? 90 : v.axisAngle);

/** The transform a dialog describes (about `origin`, or the selection's centre when null). Throws on impossible values. */
export function memoryFor(op: DialogOp, v: DialogValues, origin: Vec2 | null, copy: boolean): TransformMemory {
  const num = (...xs: number[]) => {
    if (!xs.every(Number.isFinite)) throw new Error('error.invalidNumber');
  };
  const lin = (L: Mat, label: string): TransformMemory => (origin ? { kind: 'world', D: about(L, origin), copy, label } : { kind: 'about', L, u: 0.5, v: 0.5, copy, label });
  switch (op) {
    case 'move':
      num(v.dx, v.dy);
      return { kind: 'world', D: translate(v.dx, v.dy), copy, label: 'history.move' };
    case 'rotate':
      num(v.angle);
      return lin(rotation(v.angle * RAD), 'history.rotate');
    case 'reflect':
      num(axisDeg(v));
      return lin(reflectAcross(axisDeg(v)), 'history.reflect');
    case 'scale': {
      const sx = v.uniform ? v.scale : v.scaleX;
      const sy = v.uniform ? v.scale : v.scaleY;
      num(sx, sy);
      if (!(Math.abs(sx) >= 0.01 && Math.abs(sy) >= 0.01)) throw new Error('error.sizeZero');
      return lin(scaling(sx / 100, sy / 100), 'history.scale');
    }
    case 'shear':
      num(v.angle, axisDeg(v));
      if (!(Math.abs(v.angle) < 89.5)) throw new Error('error.shearRange');
      return lin(shearAlong(v.angle, axisDeg(v)), 'history.shear');
    case 'each': {
      const e = v.each;
      num(e.scaleX, e.scaleY, e.moveX, e.moveY, e.angle);
      if (!(Math.abs(e.scaleX) >= 0.01 && Math.abs(e.scaleY) >= 0.01)) throw new Error('error.sizeZero');
      return { kind: 'each', params: { ...e }, copy, label: 'history.transformEach' };
    }
  }
}

/** World-space change per object for a memory (dialog preview uses it inside its own transaction). */
export function matricesFor(s: DocSession, ids: ID[], t: TransformMemory): Map<ID, Mat> {
  if (t.kind === 'each') return new Map(ids.map((id) => [id, eachMatrix(s, id, t.params)]));
  const D = resolveMemory(s, ids, t);
  return new Map(ids.map((id) => [id, D]));
}

/** The objects a transform acts on: the editable selection, top-level only. */
export function transformTargets(engine: EditorEngine): ID[] {
  return targets(engine).ids;
}
