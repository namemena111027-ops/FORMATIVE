import type { Effect, Fill, FormativeDocument, ID, PathEffect, SceneNode, Stroke } from './types';
import { determinant, invert, multiply, type Mat } from '../geometry/matrix';
import { batchUpdate, parentWorldMatrix } from './tree';
import { rectRadii, shapeToGeometry, type Corners4 } from '../geometry/shapes';

/**
 * "Scale Strokes & Effects" (Illustrator's General preference and the
 * Transform panel / Scale dialog option). Objects here are scaled by their
 * matrix, so a stroke, an effect and a vector effect normally grow and
 * shrink with the object. With the option off, a scale of the objects by D
 * divides every length in their appearance by D's scale k = √|det D|: stroke
 * width and dashes, effect distances and radii, vector-effect sizes — so they
 * look as before on the page. Percentages, angles, counts and colours do not
 * change. For a scale that is not the same in x and y the drawn stroke is
 * still stretched by the matrix (k is the mean scale), unlike Illustrator,
 * which rewrites the path points.
 */

/** the mean scale of a transform (1 for moves, rotations and reflections) */
export function styleScaleOf(D: Mat): number {
  const k = Math.sqrt(Math.abs(determinant(D)));
  return Number.isFinite(k) && k > 1e-9 ? k : 1;
}

const r = (v: number, f: number) => v * f;

export function scaleStroke(s: Stroke, f: number): Stroke {
  const out = { ...s, width: r(s.width, f), dash: s.dash.map((d) => r(d, f)), dashOffset: r(s.dashOffset, f) };
  // v20: the stroke's own vector effects scale with it
  if (s.pathEffects) out.pathEffects = s.pathEffects.map((e) => scalePathEffect(e, f));
  return out;
}

/** a fill with its own vector effects (v20) scaled by f */
export function scaleFill(fl: Fill, f: number): Fill {
  return fl.pathEffects ? { ...fl, pathEffects: fl.pathEffects.map((e) => scalePathEffect(e, f)) } : fl;
}

/** an effect with its lengths multiplied by f */
export function scaleEffect(e: Effect, f: number): Effect {
  switch (e.type) {
    case 'gaussianBlur':
    case 'feather':
      return { ...e, radius: r(e.radius, f) };
    case 'unsharpMask':
      return { ...e, radius: r(e.radius, f) };
    case 'motionBlur':
      return { ...e, distance: r(e.distance, f) };
    case 'dropShadow':
    case 'innerShadow':
    case 'satin':
      return { ...e, dx: r(e.dx, f), dy: r(e.dy, f), blur: r(e.blur, f) };
    case 'outerGlow':
    case 'innerGlow':
      return { ...e, blur: r(e.blur, f) };
    case 'bevel':
      return { ...e, size: r(e.size, f), soften: r(e.soften, f) };
    case 'layerStroke':
      return { ...e, size: r(e.size, f) };
    default:
      // noise, adjustments, colour / gradient overlays: nothing measured in length
      return e;
  }
}

/** a vector effect with its lengths (in the object's own units) multiplied by f */
export function scalePathEffect(e: PathEffect, f: number): PathEffect {
  switch (e.type) {
    case 'roundCorners':
      return { ...e, radius: r(e.radius, f) };
    case 'zigZag':
    case 'roughen':
      return { ...e, size: r(e.size, f) };
    case 'transform':
      return { ...e, moveX: r(e.moveX, f), moveY: r(e.moveY, f) };
    default:
      return e;
  }
}

type Styled = SceneNode & { fills?: Fill[]; strokes?: Stroke[]; effects?: Effect[]; pathEffects?: PathEffect[] };
const KEYS = ['fills', 'strokes', 'effects', 'pathEffects'] as const;

/** the appearance of `b` with its lengths multiplied by f (f = 1: the same arrays) */
function scaledStyle(b: Styled, f: number): Partial<Styled> {
  const p: Partial<Styled> = {};
  if (b.fills?.some((x) => x.pathEffects?.length)) p.fills = f === 1 ? b.fills : b.fills.map((x) => scaleFill(x, f));
  if (b.strokes) p.strokes = f === 1 ? b.strokes : b.strokes.map((s) => scaleStroke(s, f));
  if (b.effects) p.effects = f === 1 ? b.effects : b.effects.map((e) => scaleEffect(e, f));
  if (b.pathEffects) p.pathEffects = f === 1 ? b.pathEffects : b.pathEffects.map((e) => scalePathEffect(e, f));
  return p;
}

/**
 * `doc` with the appearance of `id` and everything inside it taken from
 * `base` (the document before the scale) and multiplied by f. Taking the
 * values from `base` keeps a drag that updates many times exact, and f = 1
 * puts back what `base` had. Nodes that are not in `base` are left alone.
 */
export function keepStyleSize(doc: FormativeDocument, base: FormativeDocument, id: ID, f: number): FormativeDocument {
  const nodes = { ...doc.nodes };
  return keepStyleSizeIn(nodes, base, id, f) ? { ...doc, nodes } : doc;
}

/** keepStyleSize writing into a node map the caller owns (one copy for a whole batch); true if anything changed. */
function keepStyleSizeIn(nodes: FormativeDocument['nodes'], base: FormativeDocument, id: ID, f: number): boolean {
  let changed = false;
  const visit = (nid: ID) => {
    const b = base.nodes[nid] as Styled | undefined;
    const cur = nodes[nid] as Styled | undefined;
    if (!b || !cur) return;
    const p = scaledStyle(b, f);
    if (KEYS.some((k) => p[k] !== undefined && p[k] !== cur[k])) {
      nodes[nid] = { ...cur, ...p, rev: cur.rev + 1 } as SceneNode;
      changed = true;
    }
    const kids = (b as { children?: ID[] }).children;
    if (kids) for (const k of kids) visit(k);
  };
  visit(id);
  return changed;
}

/**
 * Put each object at D × its original world matrix (`orig`; D may differ per
 * object, null leaves it at its original matrix) and — when strokes and
 * effects are not to scale — keep its appearance the size it had in `base`.
 * Every transform gesture and command goes through this.
 */
export function transformWorld(doc: FormativeDocument, base: FormativeDocument, orig: ReadonlyMap<ID, Mat>, D: Mat | ((id: ID) => Mat | null), scaleStyles: boolean, scaleCorners = true): FormativeDocument {
  if (!orig.size) return doc;
  return batchUpdate(doc, (draft, set) => {
    for (const [id, wm] of orig) {
      const m = typeof D === 'function' ? D(id) : D;
      // the draft already holds the objects moved so far (a parent before its child)
      const pinv = invert(parentWorldMatrix(draft, id));
      if (!pinv) continue;
      const t = multiply(pinv, m ? multiply(m, wm) : wm);
      if (!t.every(Number.isFinite)) continue;
      set(id, { transform: t });
      if (!scaleStyles) keepStyleSizeIn(draft.nodes, base, id, m ? 1 / styleScaleOf(m) : 1);
      if (!scaleCorners) keepCornerSizeIn(draft.nodes, base, id, m ? 1 / styleScaleOf(m) : 1);
    }
  });
}

/**
 * "Scale Corners" off (Properties ▸ Preferences, as Illustrator's General
 * preference): a live rectangle scaled by D keeps its corner radii the size
 * they were on the page — each radius is divided by D's mean scale and the
 * outline rebuilt — instead of growing and shrinking with the rectangle.
 */
export function keepCornerSize(doc: FormativeDocument, base: FormativeDocument, id: ID, f: number): FormativeDocument {
  const nodes = { ...doc.nodes };
  keepCornerSizeIn(nodes, base, id, f);
  return { ...doc, nodes };
}

function keepCornerSizeIn(nodes: FormativeDocument['nodes'], base: FormativeDocument, id: ID, f: number): void {
  const visit = (nid: ID) => {
    const b = base.nodes[nid];
    const cur = nodes[nid];
    if (!b || !cur) return;
    if (b.type === 'path' && cur.type === 'path' && b.shape?.kind === 'rect' && cur.shape?.kind === 'rect') {
      const radii = rectRadii(b.shape).map((r) => r * f) as Corners4<number>;
      if (radii.some((r) => r > 0)) {
        const shape = { ...cur.shape, radius: radii[0], radii: b.shape.radii ? radii : null };
        nodes[nid] = { ...cur, shape, geometry: shapeToGeometry(shape), rev: cur.rev + 1 };
      }
    }
    const kids = (b as { children?: ID[] }).children;
    if (kids) for (const k of kids) visit(k);
  };
  visit(id);
}
