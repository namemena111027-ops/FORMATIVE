/**
 * Full type check of a document read from untrusted data (§54, §86).
 *
 * `validateDocument` (tree.ts) checks the scene-graph invariants of a document
 * that is already well-typed. Data coming from a file must first be shown to
 * *be* well-typed: every field present, of the right type, finite, in range,
 * with enums restricted to known values. Fuzzing found that without this, a
 * hash-valid package with e.g. `"fills": 5` loaded and then crashed renderers.
 *
 * Returns a list of problems as `path: message` strings (empty = valid).
 */
import { MAX_TRANSFORM_COPIES, WARP_STYLES } from '../geometry/vectorEffects';
import { ARROW_SHAPES } from '../geometry/arrowheads';
import { CORNER_TYPES } from '../geometry/shapes';
import { BLEND_MODES, OT_FEATURES, PAINT_BLEND_MODES } from '../document/types';
import { ROUNDNESS_MIN } from '../geometry/calligraphic';

/** Pixel surfaces are limited by area (same limit as Surface), not by side. */
export const MAX_PIXEL_AREA = 16384 * 16384;
const MAX_PIXEL_DIM = MAX_PIXEL_AREA;
const MAX_ARRAY = 1_000_000;

type Obj = Record<string, unknown>;

class Checker {
  issues: string[] = [];
  constructor(private readonly limit = 20) {}
  get full() {
    return this.issues.length >= this.limit;
  }
  fail(path: string, msg: string): false {
    if (!this.full) this.issues.push(`${path}: ${msg}`);
    return false;
  }
  obj(v: unknown, path: string): v is Obj {
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? true : this.fail(path, 'expected an object');
  }
  arr(v: unknown, path: string, max = MAX_ARRAY): v is unknown[] {
    if (!Array.isArray(v)) return this.fail(path, 'expected an array');
    return v.length <= max ? true : this.fail(path, `more than ${max} items`);
  }
  str(v: unknown, path: string, max = 10_000_000): v is string {
    if (typeof v !== 'string') return this.fail(path, 'expected a string');
    return v.length <= max ? true : this.fail(path, 'string too long');
  }
  bool(v: unknown, path: string): v is boolean {
    return typeof v === 'boolean' ? true : this.fail(path, 'expected true/false');
  }
  num(v: unknown, path: string, min = -1e9, max = 1e9): v is number {
    if (typeof v !== 'number' || !Number.isFinite(v)) return this.fail(path, 'expected a finite number');
    return v >= min && v <= max ? true : this.fail(path, `out of range [${min}, ${max}]`);
  }
  int(v: unknown, path: string, min: number, max: number): v is number {
    if (!this.num(v, path, min, max)) return false;
    return Number.isInteger(v) ? true : this.fail(path, 'expected an integer');
  }
  oneOf<T extends string | number>(v: unknown, path: string, allowed: readonly T[]): v is T {
    return allowed.includes(v as T) ? true : this.fail(path, `expected one of ${allowed.join(', ')}`);
  }
}

function rgba(c: Checker, v: unknown, p: string) {
  if (!c.obj(v, p)) return;
  c.num(v.r, `${p}.r`, 0, 255);
  c.num(v.g, `${p}.g`, 0, 255);
  c.num(v.b, `${p}.b`, 0, 255);
  c.num(v.a, `${p}.a`, 0, 1);
}

function stops(c: Checker, v: unknown, p: string) {
  if (!c.arr(v, p, 1000)) return;
  if (v.length < 1) c.fail(p, 'a gradient needs at least one stop');
  v.forEach((s, i) => {
    if (!c.obj(s, `${p}[${i}]`)) return;
    c.num(s.offset, `${p}[${i}].offset`, 0, 1);
    rgba(c, s.color, `${p}[${i}].color`);
    // v16: the midpoint of the blend to the next stop
    if (s.midpoint !== undefined) c.num(s.midpoint, `${p}[${i}].midpoint`, 0.01, 0.99);
  });
}

function paint(c: Checker, v: unknown, p: string) {
  if (!c.obj(v, p)) return;
  switch (v.type) {
    case 'none':
      return;
    case 'solid':
      if (v.swatchId !== undefined) c.str(v.swatchId, `${p}.swatchId`, 200);
      // v19: a tint of the linked swatch
      if (v.tint !== undefined) c.num(v.tint, `${p}.tint`, 0, 100);
      return rgba(c, v.color, `${p}.color`);
    case 'linear':
      stops(c, v.stops, `${p}.stops`);
      for (const k of ['x1', 'y1', 'x2', 'y2']) c.num(v[k], `${p}.${k}`);
      return;
    case 'radial':
      stops(c, v.stops, `${p}.stops`);
      for (const k of ['cx', 'cy', 'fx', 'fy']) c.num(v[k], `${p}.${k}`);
      c.num(v.r, `${p}.r`, 0);
      return;
    case 'pattern':
      c.str(v.assetId, `${p}.assetId`, 200);
      c.num(v.scale, `${p}.scale`, 1e-6, 1e6);
      for (const k of ['rotation', 'offsetX', 'offsetY']) c.num(v[k], `${p}.${k}`);
      return;
    default:
      c.fail(`${p}.type`, 'unknown paint type');
  }
}

function geometry(c: Checker, v: unknown, p: string) {
  if (!c.obj(v, p)) return;
  c.oneOf(v.fillRule, `${p}.fillRule`, ['nonzero', 'evenodd'] as const);
  if (!c.arr(v.subpaths, `${p}.subpaths`)) return;
  v.subpaths.forEach((sp, i) => {
    const sp_ = `${p}.subpaths[${i}]`;
    if (!c.obj(sp, sp_)) return;
    c.bool(sp.closed, `${sp_}.closed`);
    if (!c.arr(sp.points, `${sp_}.points`)) return;
    sp.points.forEach((pt, j) => {
      const pp = `${sp_}.points[${j}]`;
      if (c.full || !c.obj(pt, pp)) return;
      for (const k of ['x', 'y', 'inX', 'inY', 'outX', 'outY']) c.num(pt[k], `${pp}.${k}`);
      c.oneOf(pt.kind, `${pp}.kind`, ['corner', 'smooth', 'symmetric'] as const);
    });
  });
}

function shape(c: Checker, v: unknown, p: string) {
  if (v === null) return;
  if (!c.obj(v, p)) return;
  const fields: Record<string, string[]> = {
    rect: ['x', 'y', 'width', 'height', 'radius'],
    ellipse: ['cx', 'cy', 'rx', 'ry'],
    line: ['x1', 'y1', 'x2', 'y2'],
    polygon: ['cx', 'cy', 'radius', 'sides', 'rotation'],
    star: ['cx', 'cy', 'outer', 'inner', 'points', 'rotation'],
    arc: ['cx', 'cy', 'rx', 'ry', 'start', 'sweep'],
    spiral: ['cx', 'cy', 'radius', 'turns', 'decay'],
  };
  const f = fields[v.kind as string];
  if (!f) return void c.fail(`${p}.kind`, 'unknown shape');
  for (const k of f) c.num(v[k], `${p}.${k}`);
  if (v.kind === 'polygon') c.int(v.sides, `${p}.sides`, 3, 1000);
  if (v.kind === 'star') c.int(v.points, `${p}.points`, 2, 1000);
  if (v.kind === 'spiral') c.num(v.turns, `${p}.turns`, 0, 1000);
  if (v.kind === 'arc') c.bool(v.closed, `${p}.closed`);
  if (v.kind === 'rect') {
    // v15: each corner's radius and type (top-left, top-right, bottom-right, bottom-left)
    if (v.radii != null && c.arr(v.radii, `${p}.radii`, 4)) {
      if (v.radii.length !== 4) c.fail(`${p}.radii`, 'four corners');
      v.radii.forEach((r, i) => c.num(r, `${p}.radii[${i}]`, 0, 1e9));
    }
    if (v.cornerTypes != null && c.arr(v.cornerTypes, `${p}.cornerTypes`, 4)) {
      if (v.cornerTypes.length !== 4) c.fail(`${p}.cornerTypes`, 'four corners');
      v.cornerTypes.forEach((t, i) => c.oneOf(t, `${p}.cornerTypes[${i}]`, CORNER_TYPES));
    }
  }
}

function adjustment(c: Checker, v: unknown, p: string) {
  if (!c.obj(v, p)) return;
  const n = (k: string, min = -1e6, max = 1e6) => c.num(v[k], `${p}.${k}`, min, max);
  const curve = (k: string, optional: boolean) => {
    if (optional && v[k] === undefined) return;
    if (!c.arr(v[k], `${p}.${k}`, 256)) return;
    (v[k] as unknown[]).forEach((pt, i) => {
      if (!c.arr(pt, `${p}.${k}[${i}]`, 2) || (pt as unknown[]).length !== 2) return void c.fail(`${p}.${k}[${i}]`, 'expected [x, y]');
      c.num((pt as number[])[0], `${p}.${k}[${i}][0]`, 0, 255);
      c.num((pt as number[])[1], `${p}.${k}[${i}][1]`, 0, 255);
    });
  };
  const triple = (k: string) => {
    if (!c.arr(v[k], `${p}.${k}`, 3) || (v[k] as unknown[]).length !== 3) return void c.fail(`${p}.${k}`, 'expected 3 numbers');
    (v[k] as unknown[]).forEach((x, i) => c.num(x, `${p}.${k}[${i}]`, -100, 100));
  };
  switch (v.kind) {
    case 'brightnessContrast':
      n('brightness');
      n('contrast');
      return;
    case 'exposure':
      n('exposure');
      n('offset');
      n('gamma', 0.01, 100);
      return;
    case 'levels':
      n('inBlack', 0, 255);
      n('inWhite', 0, 255);
      n('gamma', 0.01, 100);
      n('outBlack', 0, 255);
      n('outWhite', 0, 255);
      return;
    case 'curves':
      curve('points', false);
      curve('r', true);
      curve('g', true);
      curve('b', true);
      return;
    case 'hueSaturation':
      n('hue');
      n('saturation');
      n('lightness');
      c.bool(v.colorize, `${p}.colorize`);
      return;
    case 'vibrance':
      n('vibrance');
      n('saturation');
      return;
    case 'colorBalance':
      triple('shadows');
      triple('midtones');
      triple('highlights');
      c.bool(v.preserveLuminosity, `${p}.preserveLuminosity`);
      return;
    case 'blackWhite':
      for (const k of ['reds', 'yellows', 'greens', 'cyans', 'blues', 'magentas']) n(k);
      return;
    case 'invert':
      return;
    case 'threshold':
      n('level', 0, 255);
      return;
    case 'posterize':
      c.int(v.levels, `${p}.levels`, 2, 255);
      return;
    default:
      c.fail(`${p}.kind`, 'unknown adjustment');
  }
}

/** Live Repeat / Blend parameters (format v3): bounded so a file cannot ask for millions of copies. */
function live(c: Checker, v: unknown, p: string): void {
  if (!c.obj(v, p)) return;
  if (!c.oneOf(v.kind, `${p}.kind`, ['repeatGrid', 'repeatRadial', 'blend', 'livePaint'] as const)) return;
  if (v.kind === 'repeatGrid') {
    const okC = c.int(v.cols, `${p}.cols`, 1, 100);
    const okR = c.int(v.rows, `${p}.rows`, 1, 100);
    if (okC && okR && (v.cols as number) * (v.rows as number) > 2500) c.fail(p, 'too many copies');
    c.num(v.gapX, `${p}.gapX`, -1e5, 1e5);
    c.num(v.gapY, `${p}.gapY`, -1e5, 1e5);
  } else if (v.kind === 'repeatRadial') {
    c.int(v.count, `${p}.count`, 2, 360);
    c.num(v.radius, `${p}.radius`, -1e5, 1e5);
    c.num(v.angle, `${p}.angle`, -360, 360);
  } else if (v.kind === 'livePaint') {
    if (c.arr(v.fills, `${p}.fills`, 10_000))
      v.fills.forEach((f, i) => {
        if (!c.obj(f, `${p}.fills[${i}]`)) return;
        c.num(f.x, `${p}.fills[${i}].x`);
        c.num(f.y, `${p}.fills[${i}].y`);
        rgba(c, f.color, `${p}.fills[${i}].color`);
      });
  } else c.int(v.steps, `${p}.steps`, 1, 200);
}

/** vector effects on a path (format v6) */
function pathEffect(c: Checker, v: unknown, p: string) {
  if (!c.obj(v, p)) return;
  c.str(v.id, `${p}.id`, 200);
  c.bool(v.enabled, `${p}.enabled`);
  switch (v.type) {
    case 'roundCorners':
      return void c.num(v.radius, `${p}.radius`, 0, 1e5);
    case 'zigZag':
      c.num(v.size, `${p}.size`, -1e4, 1e4);
      c.int(v.ridges, `${p}.ridges`, 0, 1000);
      return void c.bool(v.smooth, `${p}.smooth`);
    case 'roughen':
      c.num(v.size, `${p}.size`, 0, 1e4);
      c.num(v.detail, `${p}.detail`, 0, 1000);
      c.bool(v.smooth, `${p}.smooth`);
      return void c.int(v.seed, `${p}.seed`, 0, 0xffffffff);
    case 'puckerBloat':
      return void c.num(v.amount, `${p}.amount`, -1000, 1000);
    case 'transform':
      c.num(v.scaleX, `${p}.scaleX`, -1e4, 1e4);
      c.num(v.scaleY, `${p}.scaleY`, -1e4, 1e4);
      c.num(v.moveX, `${p}.moveX`, -1e6, 1e6);
      c.num(v.moveY, `${p}.moveY`, -1e6, 1e6);
      c.num(v.angle, `${p}.angle`, -3600, 3600);
      c.bool(v.reflectX, `${p}.reflectX`);
      c.bool(v.reflectY, `${p}.reflectY`);
      c.int(v.copies, `${p}.copies`, 0, MAX_TRANSFORM_COPIES);
      if (v.originX !== undefined) c.num(v.originX, `${p}.originX`, 0, 1);
      if (v.originY !== undefined) c.num(v.originY, `${p}.originY`, 0, 1);
      return;
    case 'warp':
      c.oneOf(v.style, `${p}.style`, WARP_STYLES);
      c.bool(v.vertical, `${p}.vertical`);
      c.num(v.bend, `${p}.bend`, -100, 100);
      c.num(v.distortH, `${p}.distortH`, -100, 100);
      return void c.num(v.distortV, `${p}.distortV`, -100, 100);
    default:
      c.fail(`${p}.type`, 'unknown vector effect');
  }
}

function effect(c: Checker, v: unknown, p: string) {
  if (!c.obj(v, p)) return;
  c.str(v.id, `${p}.id`, 200);
  c.bool(v.enabled, `${p}.enabled`);
  const n = (k: string, min = -1e9, max = 1e9) => c.num(v[k], `${p}.${k}`, min, max);
  switch (v.type) {
    case 'gaussianBlur':
      return void n('radius', 0, 1000);
    case 'feather':
      return void n('radius', 0, 1000);
    case 'motionBlur':
      n('angle');
      n('distance', 0, 2000);
      return;
    case 'dropShadow':
      n('dx');
      n('dy');
      n('blur', 0, 1000);
      n('opacity', 0, 1);
      rgba(c, v.color, `${p}.color`);
      return;
    case 'outerGlow':
      n('blur', 0, 1000);
      n('opacity', 0, 1);
      rgba(c, v.color, `${p}.color`);
      return;
    case 'innerShadow':
      n('dx', -10000, 10000);
      n('dy', -10000, 10000);
      n('blur', 0, 1000);
      n('choke', 0, 1);
      n('opacity', 0, 1);
      rgba(c, v.color, `${p}.color`);
      return;
    case 'innerGlow':
      n('blur', 0, 1000);
      n('choke', 0, 1);
      n('opacity', 0, 1);
      c.oneOf(v.source, `${p}.source`, ['edge', 'center'] as const);
      rgba(c, v.color, `${p}.color`);
      return;
    case 'bevel':
      c.oneOf(v.style, `${p}.style`, ['inner', 'outer', 'emboss', 'pillow'] as const);
      c.oneOf(v.direction, `${p}.direction`, ['up', 'down'] as const);
      n('depth', 0, 1000);
      n('size', 0, 250);
      n('soften', 0, 100);
      n('angle', -360, 360);
      n('altitude', 0, 90);
      n('highlightOpacity', 0, 1);
      n('shadowOpacity', 0, 1);
      rgba(c, v.highlight, `${p}.highlight`);
      rgba(c, v.shadow, `${p}.shadow`);
      return;
    case 'layerStroke':
      n('size', 0, 250);
      n('opacity', 0, 1);
      c.oneOf(v.position, `${p}.position`, ['outside', 'inside', 'center'] as const);
      rgba(c, v.color, `${p}.color`);
      return;
    case 'colorOverlay':
      n('opacity', 0, 1);
      rgba(c, v.color, `${p}.color`);
      return;
    case 'gradientOverlay':
      n('angle', -360, 360);
      n('opacity', 0, 1);
      c.oneOf(v.style, `${p}.style`, ['linear', 'radial'] as const);
      c.bool(v.reverse, `${p}.reverse`);
      if (c.arr(v.stops, `${p}.stops`, 64) && v.stops.length >= 1)
        v.stops.forEach((st, i) => {
          if (!c.obj(st, `${p}.stops[${i}]`)) return;
          c.num(st.offset, `${p}.stops[${i}].offset`, 0, 1);
          rgba(c, st.color, `${p}.stops[${i}].color`);
        });
      else c.fail(`${p}.stops`, 'needs at least one stop');
      return;
    case 'satin':
      n('dx', -10000, 10000);
      n('dy', -10000, 10000);
      n('blur', 0, 1000);
      n('opacity', 0, 1);
      c.bool(v.invert, `${p}.invert`);
      rgba(c, v.color, `${p}.color`);
      return;
    case 'noise':
      n('amount', 0, 1000);
      c.bool(v.monochrome, `${p}.monochrome`);
      n('seed', -1e12, 1e12);
      return;
    case 'unsharpMask':
      n('amount', 0, 10000);
      n('radius', 0, 1000);
      n('threshold', 0, 255);
      return;
    case 'adjustment':
      return adjustment(c, v.adjustment, `${p}.adjustment`);
    default:
      c.fail(`${p}.type`, 'unknown effect');
  }
}

/** v20: a fill's or stroke's own blend mode and vector effects */
function paintAppearance(c: Checker, v: Obj, p: string) {
  if (v.blendMode !== undefined) c.oneOf(v.blendMode, `${p}.blendMode`, PAINT_BLEND_MODES);
  if (v.pathEffects !== undefined && c.arr(v.pathEffects, `${p}.pathEffects`, 100)) v.pathEffects.forEach((e, i) => pathEffect(c, e, `${p}.pathEffects[${i}]`));
}

/** v20: the drawing order of fills and strokes (ids that name nothing are skipped when drawing) */
function appearanceStack(c: Checker, v: unknown, p: string) {
  if (v === undefined || !c.arr(v, p, 2000)) return;
  v.forEach((r, i) => {
    if (!c.obj(r, `${p}[${i}]`)) return;
    c.oneOf(r.kind, `${p}[${i}].kind`, ['fill', 'stroke'] as const);
    c.str(r.id, `${p}[${i}].id`, 200);
  });
}

function fill(c: Checker, v: unknown, p: string) {
  if (!c.obj(v, p)) return;
  c.str(v.id, `${p}.id`, 200);
  paint(c, v.paint, `${p}.paint`);
  c.num(v.opacity, `${p}.opacity`, 0, 1);
  c.bool(v.enabled, `${p}.enabled`);
  paintAppearance(c, v, p);
}

function stroke(c: Checker, v: unknown, p: string) {
  if (!c.obj(v, p)) return;
  c.str(v.id, `${p}.id`, 200);
  paint(c, v.paint, `${p}.paint`);
  c.num(v.width, `${p}.width`, 0, 1e7);
  c.oneOf(v.cap, `${p}.cap`, ['butt', 'round', 'square'] as const);
  c.oneOf(v.join, `${p}.join`, ['miter', 'round', 'bevel'] as const);
  c.num(v.miterLimit, `${p}.miterLimit`, 1, 1000);
  if (c.arr(v.dash, `${p}.dash`, 1000)) v.dash.forEach((d, i) => c.num(d, `${p}.dash[${i}]`, 0, 1e6));
  c.num(v.dashOffset, `${p}.dashOffset`);
  c.oneOf(v.align, `${p}.align`, ['center', 'inside', 'outside'] as const);
  c.num(v.opacity, `${p}.opacity`, 0, 1);
  c.bool(v.enabled, `${p}.enabled`);
  if (v.widthProfile !== null && c.arr(v.widthProfile, `${p}.widthProfile`, 10000))
    v.widthProfile.forEach((w, i) => {
      if (!c.obj(w, `${p}.widthProfile[${i}]`)) return;
      c.num(w.t, `${p}.widthProfile[${i}].t`, 0, 1);
      c.num(w.w, `${p}.widthProfile[${i}].w`, 0, 1000);
    });
  for (const k of ['arrowStart', 'arrowEnd'] as const) {
    const h: unknown = v[k];
    if (h === undefined || h === null || !c.obj(h, `${p}.${k}`)) continue;
    c.oneOf(h.shape, `${p}.${k}.shape`, ARROW_SHAPES);
    c.num(h.scale, `${p}.${k}.scale`, 0.01, 100);
  }
  // v17: a calligraphic brush
  const b: unknown = v.brush;
  if (b !== undefined && b !== null && c.obj(b, `${p}.brush`)) {
    c.oneOf(b.type, `${p}.brush.type`, ['calligraphic'] as const);
    c.num(b.angle, `${p}.brush.angle`, -180, 180);
    c.num(b.roundness, `${p}.brush.roundness`, ROUNDNESS_MIN, 1);
  }
  if (v.arrowPlacement !== undefined) c.oneOf(v.arrowPlacement, `${p}.arrowPlacement`, ['extend', 'atEnd'] as const);
  // v18: dashes aligned to corners and path ends
  if (v.dashAlign !== undefined) c.oneOf(v.dashAlign, `${p}.dashAlign`, ['exact', 'corners'] as const);
  paintAppearance(c, v, p);
}

function textStyle(c: Checker, v: unknown, p: string) {
  if (!c.obj(v, p)) return;
  c.str(v.fontFamily, `${p}.fontFamily`, 1000);
  c.num(v.fontWeight, `${p}.fontWeight`, 1, 1000);
  c.oneOf(v.fontStyle, `${p}.fontStyle`, ['normal', 'italic'] as const);
  c.num(v.fontSize, `${p}.fontSize`, 1e-3, 1e7);
  rgba(c, v.color, `${p}.color`);
  for (const k of ['tracking', 'kerning', 'baselineShift']) c.num(v[k], `${p}.${k}`);
  c.num(v.horizontalScale, `${p}.horizontalScale`, 0.001, 1000);
  c.num(v.verticalScale, `${p}.verticalScale`, 0.001, 1000);
  c.bool(v.underline, `${p}.underline`);
  c.bool(v.strikethrough, `${p}.strikethrough`);
  if (v.caps !== undefined) c.oneOf(v.caps, `${p}.caps`, ['allCaps', 'smallCaps'] as const);
  if (v.position !== undefined) c.oneOf(v.position, `${p}.position`, ['superscript', 'subscript'] as const);
  if (v.features !== undefined && c.arr(v.features, `${p}.features`, OT_FEATURES.length)) {
    v.features.forEach((f, i) => c.oneOf(f, `${p}.features[${i}]`, OT_FEATURES));
    if (new Set(v.features).size !== v.features.length) c.fail(`${p}.features`, 'repeated feature');
  }
}

function paragraph(c: Checker, v: unknown, p: string) {
  if (!c.obj(v, p)) return;
  c.oneOf(v.align, `${p}.align`, ['left', 'center', 'right', 'justify'] as const);
  c.num(v.leading, `${p}.leading`, 0);
  for (const k of ['indentFirst', 'indentLeft', 'indentRight', 'spaceBefore', 'spaceAfter']) c.num(v[k], `${p}.${k}`);
  c.bool(v.autoKerning, `${p}.autoKerning`);
  c.bool(v.cjkLineBreak, `${p}.cjkLineBreak`);
}

const MASK_ART_TYPES = ['path', 'text', 'group'] as const;

function node(c: Checker, v: unknown, p: string, inMask = false) {
  if (!c.obj(v, p)) return;
  c.str(v.id, `${p}.id`, 200);
  c.str(v.name, `${p}.name`, 10000);
  if (v.parent !== null) c.str(v.parent, `${p}.parent`, 200);
  if (c.arr(v.transform, `${p}.transform`, 6)) {
    if (v.transform.length !== 6) c.fail(`${p}.transform`, 'expected 6 numbers');
    else v.transform.forEach((x, i) => c.num(x, `${p}.transform[${i}]`, -1e12, 1e12));
  }
  c.bool(v.visible, `${p}.visible`);
  c.bool(v.locked, `${p}.locked`);
  c.num(v.opacity, `${p}.opacity`, 0, 1);
  c.oneOf(v.blendMode, `${p}.blendMode`, BLEND_MODES);
  if (v.fillOpacity !== undefined) c.num(v.fillOpacity, `${p}.fillOpacity`, 0, 1);
  if (v.graphicStyle !== undefined && v.graphicStyle !== null) c.str(v.graphicStyle, `${p}.graphicStyle`, 200);
  c.bool(v.clipped, `${p}.clipped`);
  c.num(v.rev, `${p}.rev`, 0, Number.MAX_SAFE_INTEGER);
  if (v.mask !== null && c.obj(v.mask, `${p}.mask`)) {
    const m = v.mask;
    c.str(m.rasterId, `${p}.mask.rasterId`, 200);
    c.num(m.x, `${p}.mask.x`, -1e7, 1e7);
    c.num(m.y, `${p}.mask.y`, -1e7, 1e7);
    c.int(m.width, `${p}.mask.width`, 1, MAX_PIXEL_DIM);
    c.int(m.height, `${p}.mask.height`, 1, MAX_PIXEL_DIM);
    if (typeof m.width === 'number' && typeof m.height === 'number' && m.width * m.height > MAX_PIXEL_AREA) c.fail(`${p}.mask`, 'pixel area too large');
    c.bool(m.enabled, `${p}.mask.enabled`);
    c.bool(m.inverted, `${p}.mask.inverted`);
    c.oneOf(m.outside, `${p}.mask.outside`, [0, 255] as const);
  }
  if (v.vectorMask !== null && c.obj(v.vectorMask, `${p}.vectorMask`)) {
    geometry(c, v.vectorMask.geometry, `${p}.vectorMask.geometry`);
    c.bool(v.vectorMask.enabled, `${p}.vectorMask.enabled`);
    c.bool(v.vectorMask.inverted, `${p}.vectorMask.inverted`);
  }
  if (v.opacityMask !== undefined && v.opacityMask !== null) {
    const om: unknown = v.opacityMask;
    if (inMask) c.fail(`${p}.opacityMask`, 'opacity mask artwork cannot contain opacity masks');
    else if (c.obj(om, `${p}.opacityMask`)) {
      c.str(om.rootId, `${p}.opacityMask.rootId`, 200);
      c.bool(om.enabled, `${p}.opacityMask.enabled`);
      c.bool(om.clip, `${p}.opacityMask.clip`);
      c.bool(om.inverted, `${p}.opacityMask.inverted`);
      if (c.obj(om.nodes, `${p}.opacityMask.nodes`)) {
        const entries = Object.entries(om.nodes);
        if (entries.length > 100000) c.fail(`${p}.opacityMask.nodes`, 'too many nodes');
        else
          for (const [k, x] of entries) {
            if (c.full) break;
            node(c, x, `${p}.opacityMask.nodes.${k}`, true);
            if (x && typeof x === 'object') {
              const n = x as Obj;
              if (!(MASK_ART_TYPES as readonly unknown[]).includes(n.type)) c.fail(`${p}.opacityMask.nodes.${k}.type`, 'opacity mask artwork is vector only (path, text, group)');
              else if (n.type === 'group' && n.live) c.fail(`${p}.opacityMask.nodes.${k}.live`, 'opacity mask artwork cannot be live');
            }
          }
      }
    }
  }
  if (c.arr(v.effects, `${p}.effects`, 100)) v.effects.forEach((e, i) => effect(c, e, `${p}.effects[${i}]`));
  switch (v.type) {
    case 'group':
      if (c.arr(v.children, `${p}.children`)) v.children.forEach((id, i) => c.str(id, `${p}.children[${i}]`, 200));
      if (v.live !== undefined && v.live !== null) live(c, v.live, `${p}.live`);
      if (v.passThrough !== undefined) c.bool(v.passThrough, `${p}.passThrough`);
      return;
    case 'path':
      geometry(c, v.geometry, `${p}.geometry`);
      shape(c, v.shape, `${p}.shape`);
      if (c.arr(v.fills, `${p}.fills`, 1000)) v.fills.forEach((f, i) => fill(c, f, `${p}.fills[${i}]`));
      if (c.arr(v.strokes, `${p}.strokes`, 1000)) v.strokes.forEach((s, i) => stroke(c, s, `${p}.strokes[${i}]`));
      if (v.pathEffects !== undefined && c.arr(v.pathEffects, `${p}.pathEffects`, 100)) v.pathEffects.forEach((e, i) => pathEffect(c, e, `${p}.pathEffects[${i}]`));
      appearanceStack(c, v.appearance, `${p}.appearance`);
      return;
    case 'text':
      if (c.arr(v.runs, `${p}.runs`))
        v.runs.forEach((r, i) => {
          if (!c.obj(r, `${p}.runs[${i}]`)) return;
          c.str(r.text, `${p}.runs[${i}].text`);
          textStyle(c, r.style, `${p}.runs[${i}].style`);
        });
      paragraph(c, v.paragraph, `${p}.paragraph`);
      c.oneOf(v.mode, `${p}.mode`, ['point', 'area', 'path'] as const);
      c.num(v.boxWidth, `${p}.boxWidth`, 0, 1e7);
      c.num(v.boxHeight, `${p}.boxHeight`, 0, 1e7);
      if (v.path !== null) geometry(c, v.path, `${p}.path`);
      c.num(v.pathStartOffset, `${p}.pathStartOffset`);
      c.oneOf(v.writingMode, `${p}.writingMode`, ['horizontal', 'vertical'] as const);
      return;
    case 'image':
      c.str(v.assetId, `${p}.assetId`, 200);
      c.num(v.width, `${p}.width`, 1e-6, MAX_PIXEL_DIM);
      c.num(v.height, `${p}.height`, 1e-6, MAX_PIXEL_DIM);
      if (v.crop !== null && c.obj(v.crop, `${p}.crop`)) for (const k of ['x', 'y', 'width', 'height']) c.num(v.crop[k], `${p}.crop.${k}`, -1e7, 1e7);
      c.bool(v.smoothing, `${p}.smoothing`);
      return;
    case 'raster':
      c.str(v.rasterId, `${p}.rasterId`, 200);
      c.int(v.width, `${p}.width`, 1, MAX_PIXEL_DIM);
      c.int(v.height, `${p}.height`, 1, MAX_PIXEL_DIM);
      c.bool(v.lockAlpha, `${p}.lockAlpha`);
      return;
    case 'adjustment':
      return adjustment(c, v.adjustment, `${p}.adjustment`);
    case 'symbol':
      c.str(v.symbolId, `${p}.symbolId`, 200);
      return;
    default:
      c.fail(`${p}.type`, 'unknown node type');
  }
}

/** Type check of a single scene node (used to sanitize imported content). */
export function checkNodeSchema(n: unknown): string[] {
  const c = new Checker(5);
  node(c, n, 'node');
  return c.issues;
}

export function checkDocumentSchema(doc: unknown): string[] {
  const c = new Checker();
  if (!c.obj(doc, 'document')) return c.issues;
  const d = doc;
  c.str(d.id, 'id', 200);
  c.str(d.name, 'name', 10000);
  c.int(d.formatVersion, 'formatVersion', 0, 1e6);
  c.str(d.created, 'created', 100);
  c.str(d.modified, 'modified', 100);
  c.oneOf(d.units, 'units', ['px', 'mm', 'cm', 'pt', 'in'] as const);
  c.num(d.ppi, 'ppi', 1, 100000);
  c.oneOf(d.colorSpace, 'colorSpace', ['srgb'] as const);
  c.str(d.rootId, 'rootId', 200);
  c.num(d.rev, 'rev', 0, Number.MAX_SAFE_INTEGER);
  if (c.obj(d.grid, 'grid')) {
    c.num(d.grid.size, 'grid.size', 1e-3, 1e6);
    c.int(d.grid.subdivisions, 'grid.subdivisions', 1, 1000);
  }
  if (c.obj(d.bleed, 'bleed')) for (const side of ['top', 'right', 'bottom', 'left'] as const) c.num(d.bleed[side], `bleed.${side}`, 0, 1e5);
  if (c.arr(d.artboards, 'artboards', 10000))
    d.artboards.forEach((a, i) => {
      const p = `artboards[${i}]`;
      if (!c.obj(a, p)) return;
      c.str(a.id, `${p}.id`, 200);
      c.str(a.name, `${p}.name`, 10000);
      c.num(a.x, `${p}.x`, -1e7, 1e7);
      c.num(a.y, `${p}.y`, -1e7, 1e7);
      c.num(a.width, `${p}.width`, 1e-3, 1e6);
      c.num(a.height, `${p}.height`, 1e-3, 1e6);
      if (a.background !== null) rgba(c, a.background, `${p}.background`);
    });
  if (c.arr(d.guides, 'guides', 100000))
    d.guides.forEach((g, i) => {
      if (!c.obj(g, `guides[${i}]`)) return;
      c.str(g.id, `guides[${i}].id`, 200);
      c.oneOf(g.axis, `guides[${i}].axis`, ['x', 'y', 'path'] as const);
      if (g.axis !== 'path') {
        c.num(g.position, `guides[${i}].position`);
        return;
      }
      geometry(c, g.geometry, `guides[${i}].geometry`);
      if (c.arr(g.transform, `guides[${i}].transform`, 6)) {
        if (g.transform.length !== 6) c.fail(`guides[${i}].transform`, 'expected 6 numbers');
        else g.transform.forEach((x, j) => c.num(x, `guides[${i}].transform[${j}]`, -1e12, 1e12));
      }
      if (g.name !== undefined) c.str(g.name, `guides[${i}].name`, 10000);
      if (g.fills !== undefined && c.arr(g.fills, `guides[${i}].fills`, 1000)) g.fills.forEach((f, j) => fill(c, f, `guides[${i}].fills[${j}]`));
      if (g.strokes !== undefined && c.arr(g.strokes, `guides[${i}].strokes`, 1000)) g.strokes.forEach((f, j) => stroke(c, f, `guides[${i}].strokes[${j}]`));
      appearanceStack(c, g.appearance, `guides[${i}].appearance`);
    });
  if (c.arr(d.swatches, 'swatches', 100000))
    d.swatches.forEach((s, i) => {
      if (!c.obj(s, `swatches[${i}]`)) return;
      c.str(s.id, `swatches[${i}].id`, 200);
      c.str(s.name, `swatches[${i}].name`, 10000);
      rgba(c, s.color, `swatches[${i}].color`);
      if (s.global !== undefined) c.bool(s.global, `swatches[${i}].global`);
    });
  if (d.graphicStyles !== undefined && c.arr(d.graphicStyles, 'graphicStyles', 100000))
    d.graphicStyles.forEach((s, i) => {
      const p = `graphicStyles[${i}]`;
      if (!c.obj(s, p)) return;
      c.str(s.id, `${p}.id`, 200);
      c.str(s.name, `${p}.name`, 10000);
      if (c.arr(s.fills, `${p}.fills`, 1000)) s.fills.forEach((f, j) => fill(c, f, `${p}.fills[${j}]`));
      if (c.arr(s.strokes, `${p}.strokes`, 1000)) s.strokes.forEach((f, j) => stroke(c, f, `${p}.strokes[${j}]`));
      if (c.arr(s.pathEffects, `${p}.pathEffects`, 100)) s.pathEffects.forEach((f, j) => pathEffect(c, f, `${p}.pathEffects[${j}]`));
      appearanceStack(c, s.appearance, `${p}.appearance`);
      if (c.arr(s.effects, `${p}.effects`, 100)) s.effects.forEach((f, j) => effect(c, f, `${p}.effects[${j}]`));
      c.num(s.opacity, `${p}.opacity`, 0, 1);
      c.oneOf(s.blendMode, `${p}.blendMode`, BLEND_MODES);
      c.num(s.fillOpacity, `${p}.fillOpacity`, 0, 1);
    });
  const record = (v: unknown, p: string, each: (x: unknown, key: string) => void) => {
    if (!c.obj(v, p)) return;
    for (const [k, x] of Object.entries(v)) {
      if (c.full) return;
      each(x, k);
    }
  };
  record(d.rasters, 'rasters', (r, k) => {
    const p = `rasters.${k}`;
    if (!c.obj(r, p)) return;
    if (r.id !== k) c.fail(`${p}.id`, 'does not match its key');
    c.int(r.width, `${p}.width`, 1, MAX_PIXEL_DIM);
    c.int(r.height, `${p}.height`, 1, MAX_PIXEL_DIM);
    c.oneOf(r.channels, `${p}.channels`, [1, 4] as const);
    if (typeof r.width === 'number' && typeof r.height === 'number' && r.width * r.height > MAX_PIXEL_AREA) c.fail(p, 'pixel area too large');
  });
  record(d.assets, 'assets', (a, k) => {
    const p = `assets.${k}`;
    if (!c.obj(a, p)) return;
    if (a.id !== k) c.fail(`${p}.id`, 'does not match its key');
    c.oneOf(a.kind, `${p}.kind`, ['image', 'font'] as const);
    c.str(a.mime, `${p}.mime`, 200);
    if (c.str(a.sha256, `${p}.sha256`, 64) && !/^[0-9a-f]{64}$/.test(a.sha256)) c.fail(`${p}.sha256`, 'expected a SHA-256 hex digest');
    c.int(a.byteLength, `${p}.byteLength`, 0, 2 ** 40);
    c.str(a.name, `${p}.name`, 10000);
    if (a.width !== undefined) c.num(a.width, `${p}.width`, 0, MAX_PIXEL_DIM);
    if (a.height !== undefined) c.num(a.height, `${p}.height`, 0, MAX_PIXEL_DIM);
    if (a.fontFamily !== undefined) c.str(a.fontFamily, `${p}.fontFamily`, 1000);
    if (a.fontWeight !== undefined) c.num(a.fontWeight, `${p}.fontWeight`, 1, 1000);
    if (a.fontStyle !== undefined) c.oneOf(a.fontStyle, `${p}.fontStyle`, ['normal', 'italic'] as const);
  });
  record(d.nodes, 'nodes', (n, k) => node(c, n, `nodes.${k}`));
  record(d.symbols, 'symbols', (def, k) => {
    const p = `symbols.${k}`;
    if (!c.obj(def, p)) return;
    if (def.id !== k) c.fail(`${p}.id`, 'does not match its key');
    c.str(def.name, `${p}.name`, 10000);
    c.str(def.rootId, `${p}.rootId`, 200);
    record(def.nodes, `${p}.nodes`, (n, nk) => {
      node(c, n, `${p}.nodes.${nk}`);
      if (n && typeof n === 'object' && (n as Obj).type === 'symbol') c.fail(`${p}.nodes.${nk}`, 'symbols cannot contain instances');
    });
  });
  return c.issues;
}
