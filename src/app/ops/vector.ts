import type { EditorEngine } from '../engine';
import type { DocSession } from '../session';
import type { GradientStop, ID, Paint, PathNode, SceneNode, Stroke, GroupNode, FormativeDocument } from '../../core/document/types';
import { type Mat, IDENTITY, apply, invert, multiply, translate, scaling, about, rotation, compose, isIdentity, decompose, recompose } from '../../core/geometry/matrix';
import type { Vec2 } from '../../core/geometry/vec';
import { booleanOp, dividePaths, unionGeometries, type BooleanOp } from '../../core/geometry/boolean';
import { hasArrowheads, strokeWithArrowheads } from '../../core/geometry/arrowheads';
import { offsetPath, outlineStroke, type LineJoin } from '../../core/geometry/offset';
import { calligraphicOutline } from '../../core/geometry/calligraphic';
import { transformGeometry, flattenGeometry, cleanGeometry, geometryBounds, joinOpenSubpaths, reverseSubPath, type PathGeometry } from '../../core/geometry/path';
import { displayGeometry, paintGeometry } from '../../core/document/pathEffects';
import { fitPolylineToSubPath } from '../../core/geometry/fit';
import { createGroup, createPath, makeFill, makeStroke, solid } from '../../core/document/factory';
import { insertNode, removeNodes, updateNode, worldMatrix, parentWorldMatrix, sortByRenderOrder, moveNode, topLevelOnly, groupNodes } from '../../core/document/tree';
import { selectionBounds } from '../../tools/common';
import { worldBounds } from '../../engine/render/bounds';
import { BoundsBuilder, type Rect } from '../../core/geometry/rect';
import { keepLinkIfSameColor } from './swatches';
import { scaleCornersOn, scaleStylesOn } from './transform';
import { keepCornerSize, keepStyleSize, styleScaleOf } from '../../core/document/styleScale';

const isPath = (n: SceneNode | undefined): n is PathNode => n?.type === 'path';

function selectedPaths(engine: EditorEngine, min = 1): { s: DocSession; ids: ID[] } {
  const s = engine.requireActive();
  const ids = sortByRenderOrder(s.doc, engine.editableSelection()).filter((id) => isPath(s.doc.nodes[id]));
  if (ids.length < min) throw new Error(min > 1 ? 'error.needTwoPaths' : 'error.needPath');
  return { s, ids };
}

/** Pathfinder (§6.6): result is a single valid path styled like the front-most (union) / back-most (others) input. */
export function pathfinder(engine: EditorEngine, op: BooleanOp): ID {
  const { s, ids } = selectedPaths(engine, 2);
  const inputs = ids.map((id) => ({ geometry: (s.doc.nodes[id] as PathNode).geometry, matrix: worldMatrix(s.doc, id) }));
  const world = booleanOp(op, inputs);
  if (!world.subpaths.length) throw new Error('error.booleanEmpty');
  const styleSrc = s.doc.nodes[op === 'subtract' ? ids[0] : ids[ids.length - 1]] as PathNode;
  const back = s.doc.nodes[ids[0]];
  const parent = back.parent ?? s.doc.rootId;
  const pinv = invert(parentWorldMatrix(s.doc, ids[0])) ?? IDENTITY;
  const node = createPath(transformGeometry(world, pinv), { name: styleSrc.name, fills: structuredClone(styleSrc.fills), strokes: structuredClone(styleSrc.strokes) });
  node.opacity = styleSrc.opacity;
  node.blendMode = styleSrc.blendMode;
  s.execute(`history.pathfinder.${op}`, (doc) => {
    const p = doc.nodes[parent] as GroupNode;
    const idx = p.children.indexOf(ids[ids.length - 1]);
    let d = insertNode(doc, node, parent, idx + 1);
    d = removeNodes(d, ids);
    return d;
  });
  s.setSelection([node.id]);
  return node.id;
}

/** Divide: every overlap region becomes its own path, coloured like its front-most source (§6.6). */
export function dividePathsOp(engine: EditorEngine): ID[] {
  const { s, ids } = selectedPaths(engine, 2);
  const inputs = ids.map((id) => ({ geometry: (s.doc.nodes[id] as PathNode).geometry, matrix: worldMatrix(s.doc, id) }));
  const pieces = dividePaths(inputs);
  if (!pieces.length) throw new Error('error.booleanEmpty');
  const parent = s.doc.nodes[ids[0]].parent ?? s.doc.rootId;
  const pinv = invert(parentWorldMatrix(s.doc, ids[0])) ?? IDENTITY;
  const group = createGroup('Divided');
  const nodes = pieces.map((p, i) => {
    const src = s.doc.nodes[ids[p.sources[p.sources.length - 1]]] as PathNode;
    const n = createPath(transformGeometry(p.geometry, pinv), { name: `${src.name} ${i + 1}`, fills: structuredClone(src.fills), strokes: structuredClone(src.strokes) });
    return n;
  });
  s.execute('history.pathfinder.divide', (doc) => {
    const p = doc.nodes[parent] as GroupNode;
    let d = insertNode(doc, group, parent, p.children.indexOf(ids[ids.length - 1]) + 1);
    for (const n of nodes) d = insertNode(d, n, group.id);
    return removeNodes(d, ids);
  });
  s.setSelection([group.id]);
  return nodes.map((n) => n.id);
}

// ── Pathfinder: Trim, Merge, Crop, Outline, Minus Back (Illustrator definitions) ──

export type PathfinderExtra = 'trim' | 'merge' | 'crop' | 'outline' | 'minusBack';

const solidKey = (n: PathNode): string => JSON.stringify(n.fills.filter((f) => f.enabled).map((f) => [f.paint, f.opacity]));

/**
 * Trim: each object loses what the objects in front of it cover; strokes are
 * removed. Merge: like Trim, then pieces with the same fill are united.
 * Crop: the front-most object cuts everything below it (and is removed);
 * strokes are removed. Outline: the boundaries of every visible region become
 * stroke-only paths in the region's fill colour. Minus Back: the front-most
 * object minus everything behind it.
 */
export function pathfinderExtra(engine: EditorEngine, op: PathfinderExtra): ID[] {
  const { s, ids } = selectedPaths(engine, 2);
  const nodes = ids.map((id) => s.doc.nodes[id] as PathNode);
  const inputs = ids.map((id) => ({ geometry: (s.doc.nodes[id] as PathNode).geometry, matrix: worldMatrix(s.doc, id) }));
  const parent = s.doc.nodes[ids[0]].parent ?? s.doc.rootId;
  const pinv = invert(parentWorldMatrix(s.doc, ids[0])) ?? IDENTITY;
  const local = (g: PathGeometry) => transformGeometry(g, pinv);
  const nonEmpty = (g: PathGeometry) => g.subpaths.some((sp) => sp.points.length >= 3);
  /** world geometry of input i minus everything in front of it (empty when fully covered) */
  const visible = (i: number): PathGeometry => (i === ids.length - 1 ? transformGeometry(inputs[i].geometry, inputs[i].matrix) : booleanOp('subtract', [inputs[i], ...inputs.slice(i + 1)]));
  const fillOnly = (src: PathNode, g: PathGeometry, name = src.name) => {
    const n = createPath(local(g), { name, fills: structuredClone(src.fills), strokes: [] });
    n.opacity = src.opacity;
    n.blendMode = src.blendMode;
    return n;
  };

  let out: PathNode[] = [];
  if (op === 'minusBack') {
    const front = nodes[nodes.length - 1];
    const g = booleanOp('subtract', [inputs[inputs.length - 1], ...inputs.slice(0, -1)]);
    if (!nonEmpty(g)) throw new Error('error.booleanEmpty');
    const n = createPath(local(g), { name: front.name, fills: structuredClone(front.fills), strokes: structuredClone(front.strokes) });
    n.opacity = front.opacity;
    n.blendMode = front.blendMode;
    out = [n];
  } else if (op === 'trim' || op === 'merge') {
    const pieces: Array<{ src: PathNode; g: PathGeometry }> = [];
    for (let i = 0; i < ids.length; i++) {
      const g = visible(i);
      if (nonEmpty(g)) pieces.push({ src: nodes[i], g });
    }
    if (op === 'merge') {
      // unite the visible pieces that share the same fill (keeps the back-most piece's place in the stack)
      const groups = new Map<string, Array<{ src: PathNode; g: PathGeometry }>>();
      for (const p of pieces) groups.set(solidKey(p.src), [...(groups.get(solidKey(p.src)) ?? []), p]);
      const merged: Array<{ src: PathNode; g: PathGeometry; at: number }> = [];
      for (const list of groups.values()) {
        const g = list.length > 1 ? booleanOp('union', list.map((p) => ({ geometry: p.g }))) : list[0].g;
        merged.push({ src: list[0].src, g, at: pieces.indexOf(list[0]) });
      }
      merged.sort((a, b) => a.at - b.at);
      out = merged.map((p) => fillOnly(p.src, p.g));
    } else out = pieces.map((p) => fillOnly(p.src, p.g));
  } else if (op === 'crop') {
    const top = inputs[inputs.length - 1];
    for (let i = 0; i < ids.length - 1; i++) {
      // what is visible of object i below the cropping object, inside the cropping object
      const vis = i === ids.length - 2 ? transformGeometry(inputs[i].geometry, inputs[i].matrix) : booleanOp('subtract', [inputs[i], ...inputs.slice(i + 1, -1)]);
      if (!nonEmpty(vis)) continue;
      const g = booleanOp('intersect', [{ geometry: vis }, top]);
      if (nonEmpty(g)) out.push(fillOnly(nodes[i], g));
    }
  } else {
    // outline: the boundary of every face of the arrangement, stroked in the colour of its front-most source
    for (const piece of dividePaths(inputs)) {
      const src = nodes[piece.sources[piece.sources.length - 1]];
      const fill = src.fills.find((f) => f.enabled);
      const color = fill && fill.paint.type === 'solid' ? fill.paint.color : { r: 0, g: 0, b: 0, a: 1 };
      out.push(createPath(local(piece.geometry), { name: `${src.name} outline`, fills: [], strokes: [makeStroke(solid(color), 1)] }));
    }
  }
  if (!out.length) throw new Error('error.booleanEmpty');
  const single = op === 'minusBack';
  const group = single ? null : createGroup(op === 'trim' ? 'Trimmed' : op === 'merge' ? 'Merged' : op === 'crop' ? 'Cropped' : 'Outline');
  s.execute(`history.pathfinder.${op}`, (doc) => {
    const p = doc.nodes[parent] as GroupNode;
    const at = p.children.indexOf(ids[ids.length - 1]) + 1;
    let d = doc;
    if (group) {
      d = insertNode(d, group, parent, at);
      for (const n of out) d = insertNode(d, n, group.id);
    } else d = insertNode(d, out[0], parent, at);
    return removeNodes(d, ids);
  });
  s.setSelection([group ? group.id : out[0].id]);
  return out.map((n) => n.id);
}

function replaceGeometry(engine: EditorEngine, label: string, fn: (g: PathGeometry, n: PathNode) => PathGeometry, opts: { asFill?: boolean } = {}): void {
  const { s, ids } = selectedPaths(engine);
  s.execute(label, (doc) => {
    let d = doc;
    for (const id of ids) {
      const n = d.nodes[id] as PathNode;
      const g = fn(n.geometry, n);
      if (!g.subpaths.length) continue;
      const patch: Partial<PathNode> = { geometry: g, shape: null };
      if (opts.asFill) {
        const st = n.strokes.find((x) => x.enabled);
        patch.fills = st ? [makeFill(structuredClone(st.paint), st.opacity)] : n.fills;
        patch.strokes = [];
        patch.appearance = undefined;
      }
      d = updateNode<PathNode>(d, id, patch);
    }
    return d;
  });
}

export function offsetPathOp(engine: EditorEngine, distance: number, join: LineJoin = 'miter', miterLimit = 4): void {
  const { s, ids } = selectedPaths(engine);
  // Illustrator semantics: offset creates a new path behind... here: a new path above the original
  const created: ID[] = [];
  s.execute('history.offsetPath', (doc) => {
    let d = doc;
    for (const id of ids) {
      const n = d.nodes[id] as PathNode;
      const g = offsetPath(n.geometry, distance, join, miterLimit);
      if (!g.subpaths.length) continue;
      const copy = { ...createPath(g, { name: `${n.name} offset`, fills: structuredClone(n.fills), strokes: structuredClone(n.strokes), transform: n.transform }), ...(n.appearance ? { appearance: structuredClone(n.appearance) } : {}) };
      const p = d.nodes[n.parent ?? d.rootId] as GroupNode;
      d = insertNode(d, copy, p.id, p.children.indexOf(id) + 1);
      created.push(copy.id);
    }
    return d;
  });
  s.setSelection(created);
}

export function outlineStrokeOp(engine: EditorEngine): void {
  replaceGeometry(engine, 'history.outlineStroke', (g, n) => {
    const st = n.strokes.find((x: Stroke) => x.enabled);
    if (!st) throw new Error('error.noStroke');
    // a calligraphic brush: the area its nib sweeps, as drawn
    const outline = (line: PathGeometry) => (st.brush ? calligraphicOutline(line, st.width, st.brush) : outlineStroke(line, st.width, st.join, st.cap, st.miterLimit, st.align));
    if (!hasArrowheads(st)) return outline(g);
    // the arrowheads become part of the outline (the line is shortened under them, as drawn)
    const { line, heads } = strokeWithArrowheads(g, st);
    const parts = [line.subpaths.length ? outline(line) : null, heads].filter((x): x is PathGeometry => !!x && x.subpaths.length > 0);
    return parts.length > 1 ? unionGeometries(parts) : parts[0] ?? heads;
  }, { asFill: true });
}

/** Simplify: refit curves through the path with a tolerance (fewer anchors, §6.10). */
export function simplifyOp(engine: EditorEngine, tolerance = 1): void {
  replaceGeometry(engine, 'history.simplify', (g) => ({
    fillRule: g.fillRule,
    subpaths: flattenGeometry(g, 0.1).map((pl) => fitPolylineToSubPath(pl.points, pl.closed, tolerance)),
  }));
}

export function reversePathOp(engine: EditorEngine): void {
  replaceGeometry(engine, 'history.reverse', (g) => ({ ...g, subpaths: g.subpaths.map(reverseSubPath) }));
}

/** Join: connect two open paths' nearest endpoints, or close a single open path. */
export function joinOp(engine: EditorEngine): void {
  const { s, ids } = selectedPaths(engine);
  if (ids.length === 1) {
    replaceGeometry(engine, 'history.join', (g) => ({ ...g, subpaths: g.subpaths.map((sp) => (sp.points.length > 1 ? { ...sp, closed: true } : sp)) }));
    return;
  }
  const a = s.doc.nodes[ids[0]] as PathNode;
  const b = s.doc.nodes[ids[1]] as PathNode;
  const ma = worldMatrix(s.doc, a.id), mb = worldMatrix(s.doc, b.id);
  const ga = transformGeometry(a.geometry, ma), gb = transformGeometry(b.geometry, mb);
  const sa = ga.subpaths.find((x) => !x.closed), sb = gb.subpaths.find((x) => !x.closed);
  if (!sa || !sb) throw new Error('error.joinNeedsOpen');
  // choose endpoint orientation that minimizes the gap
  const ends = (sp: typeof sa) => [sp.points[0], sp.points[sp.points.length - 1]];
  const [a0, a1] = ends(sa), [b0, b1] = ends(sb);
  const opts = [
    { d: Math.hypot(a1.x - b0.x, a1.y - b0.y), A: sa, B: sb },
    { d: Math.hypot(a1.x - b1.x, a1.y - b1.y), A: sa, B: reverseSubPath(sb) },
    { d: Math.hypot(a0.x - b0.x, a0.y - b0.y), A: reverseSubPath(sa), B: sb },
    { d: Math.hypot(a0.x - b1.x, a0.y - b1.y), A: reverseSubPath(sa), B: reverseSubPath(sb) },
  ].sort((x, y) => x.d - y.d)[0];
  const joined = joinOpenSubpaths(opts.A, opts.B);
  const pinv = invert(parentWorldMatrix(s.doc, a.id)) ?? IDENTITY;
  const g = transformGeometry({ subpaths: [joined, ...ga.subpaths.filter((x) => x !== sa)], fillRule: a.geometry.fillRule }, pinv);
  s.execute('history.join', (doc) => removeNodes(updateNode<PathNode>(doc, a.id, { geometry: cleanGeometry(g), shape: null, transform: IDENTITY }), [b.id]));
  s.setSelection([a.id]);
}

/** Compound path: combine selected paths into one path with several subpaths (§6.10). */
export function makeCompound(engine: EditorEngine): void {
  const { s, ids } = selectedPaths(engine, 2);
  const top = s.doc.nodes[ids[ids.length - 1]] as PathNode;
  const pinv = invert(parentWorldMatrix(s.doc, top.id)) ?? IDENTITY;
  const subpaths = ids.flatMap((id) => transformGeometry((s.doc.nodes[id] as PathNode).geometry, multiply(pinv, worldMatrix(s.doc, id))).subpaths);
  const node = createPath({ subpaths, fillRule: 'evenodd' }, { name: 'Compound Path', fills: structuredClone(top.fills), strokes: structuredClone(top.strokes) });
  s.execute('history.compound', (doc) => {
    const p = doc.nodes[top.parent ?? doc.rootId] as GroupNode;
    return removeNodes(insertNode(doc, node, p.id, p.children.indexOf(top.id) + 1), ids);
  });
  s.setSelection([node.id]);
}

export function releaseCompound(engine: EditorEngine): void {
  const { s, ids } = selectedPaths(engine);
  const created: ID[] = [];
  s.execute('history.releaseCompound', (doc) => {
    let d = doc;
    for (const id of ids) {
      const n = d.nodes[id] as PathNode;
      if (n.geometry.subpaths.length < 2) continue;
      const p = d.nodes[n.parent ?? d.rootId] as GroupNode;
      let idx = p.children.indexOf(id);
      for (const sp of n.geometry.subpaths) {
        const c = createPath({ subpaths: [sp], fillRule: 'nonzero' }, { name: n.name, fills: structuredClone(n.fills), strokes: structuredClone(n.strokes), transform: n.transform });
        d = insertNode(d, c, p.id, ++idx);
        created.push(c.id);
      }
      d = removeNodes(d, [id]);
    }
    return d;
  });
  s.setSelection(created);
}

/** Clipping path (Illustrator-style): the top-most selected path masks the others, kept editable as a vector mask. */
export function makeClippingPath(engine: EditorEngine): ID {
  const s = engine.requireActive();
  const ids = sortByRenderOrder(s.doc, topLevelOnly(s.doc, engine.editableSelection()));
  if (ids.length < 2) throw new Error('error.clipNeedsTwo');
  const clip = s.doc.nodes[ids[ids.length - 1]];
  if (!isPath(clip)) throw new Error('error.clipTopMustBePath');
  let groupId = '';
  s.execute('history.makeClip', (doc) => {
    const g = groupNodes(doc, ids.slice(0, -1), 'Clip Group');
    groupId = g.groupId;
    const gm = worldMatrix(g.doc, groupId);
    const inv = invert(gm) ?? IDENTITY;
    const geom = transformGeometry(clip.geometry, multiply(inv, worldMatrix(g.doc, clip.id)));
    const d = updateNode(g.doc, groupId, { vectorMask: { geometry: geom, enabled: true, inverted: false } });
    return removeNodes(d, [clip.id]);
  });
  s.setSelection([groupId]);
  return groupId;
}

/** Release a vector mask back into an editable path above the content. */
export function releaseVectorMask(engine: EditorEngine): void {
  const s = engine.requireActive();
  const ids = engine.editableSelection().filter((id) => s.doc.nodes[id]?.vectorMask);
  if (!ids.length) throw new Error('error.noVectorMask');
  s.execute('history.releaseClip', (doc) => {
    let d = doc;
    for (const id of ids) {
      const n = d.nodes[id];
      const vm = n.vectorMask!;
      const path = createPath(vm.geometry, { name: 'Clipping Path', fills: [], strokes: [], transform: n.transform });
      const p = d.nodes[n.parent ?? d.rootId] as GroupNode;
      d = insertNode(d, path, p.id, p.children.indexOf(id) + 1);
      d = updateNode(d, id, { vectorMask: null });
    }
    return d;
  });
}

/** Bake the transform into path geometry (Object ▸ Transform ▸ Apply Transform). */
export function applyTransformOp(engine: EditorEngine): void {
  const { s, ids } = selectedPaths(engine);
  s.execute('history.applyTransform', (doc) => {
    let d = doc;
    for (const id of ids) {
      const n = d.nodes[id] as PathNode;
      if (isIdentity(n.transform)) continue;
      d = updateNode<PathNode>(d, id, { geometry: transformGeometry(n.geometry, n.transform), transform: IDENTITY, shape: null });
    }
    return d;
  });
}

export function convertToPath(engine: EditorEngine): void {
  const { s, ids } = selectedPaths(engine);
  s.execute('history.expandShape', (doc) => {
    let d = doc;
    for (const id of ids) d = updateNode<PathNode>(d, id, { shape: null });
    return d;
  });
}

// ── align & distribute (§11.3-4) ────────────────────────────────────────────

export type AlignOp = 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom';

function translateWorld(doc: FormativeDocument, id: ID, dx: number, dy: number): FormativeDocument {
  if (!dx && !dy) return doc;
  const pinv = invert(parentWorldMatrix(doc, id));
  if (!pinv) return doc;
  const t = multiply(pinv, multiply(translate(dx, dy), worldMatrix(doc, id)));
  return updateNode(doc, id, { transform: t });
}

/**
 * Align To (Illustrator's Align panel): the selection's bounds, the key
 * object (which does not move), or the artboard. A single object is always
 * aligned to its artboard. With View ▸ Use Preview Bounds (the Align panel's
 * option) objects are measured by what they paint — stroke width and effects
 * included — rather than by their paths.
 */
export type AlignTo = 'selection' | 'keyObject' | 'artboard';

/** the artboard under the centre of a rectangle (else the first one) */
function artboardFor(s: DocSession, r: Rect): Rect {
  const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
  return s.doc.artboards.find((a) => cx >= a.x && cx <= a.x + a.width && cy >= a.y && cy <= a.y + a.height) ?? s.doc.artboards[0];
}

/**
 * What an object paints, for Use Preview Bounds: a path's area together with
 * the outline of each enabled stroke (its width, alignment, joins and caps; a
 * variable-width stroke at its widest), through the object's transform; a
 * group, what its visible contents paint; anything else, its bounds.
 * Effects (shadows, glows) are not counted.
 */
export function paintedBounds(s: DocSession, doc: FormativeDocument, id: ID): Rect | null {
  const n = doc.nodes[id];
  if (!n) return null;
  if (n.type === 'group' && n.children.length && !n.live) {
    const bb = new BoundsBuilder();
    for (const c of n.children) if (doc.nodes[c]?.visible) bb.addRect(paintedBounds(s, doc, c));
    return bb.rect() ?? worldBounds(doc, id, s.res.measurer, false);
  }
  if (n.type !== 'path') return worldBounds(doc, id, s.res.measurer, false);
  const W = worldMatrix(doc, id);
  const g0 = displayGeometry(n);
  const bb = new BoundsBuilder();
  bb.addRect(geometryBounds(g0, W));
  // v20: fills with vector effects of their own paint their own outline
  for (const f of n.fills) if (f.enabled && f.paint.type !== 'none') bb.addRect(geometryBounds(paintGeometry(n, f), W));
  for (const st of n.strokes) {
    if (!st.enabled || !(st.width > 0)) continue;
    const g = paintGeometry(n, st);
    if (st.brush) {
      bb.addRect(geometryBounds(calligraphicOutline(g, st.width, st.brush), W));
      continue;
    }
    const k = st.widthProfile?.length ? Math.max(1, ...st.widthProfile.map((p) => p.w)) : 1;
    bb.addRect(geometryBounds(outlineStroke(g, st.width * k, st.join, st.cap, st.miterLimit, st.align), W));
  }
  return bb.rect();
}

/** an object's bounds for Align and Distribute: by its paths, or (Use Preview Bounds) by what it paints */
function alignBounds(engine: EditorEngine, s: DocSession, doc: FormativeDocument, id: ID): Rect | null {
  return engine.state.view.previewBounds ? paintedBounds(s, doc, id) : worldBounds(doc, id, s.res.measurer, false);
}

export function align(engine: EditorEngine, op: AlignOp, to: AlignTo = 'selection'): void {
  const s = engine.requireActive();
  const ids = topLevelOnly(s.doc, engine.editableSelection());
  if (!ids.length) throw new Error('error.nothingSelected');
  const key = to === 'keyObject' ? s.validKeyObject() : null;
  if (to === 'keyObject' && (!key || !ids.includes(key))) throw new Error('error.noKeyObject');
  let ref: Rect | null;
  if (key) ref = alignBounds(engine, s, s.doc, key);
  else if (to === 'artboard' || ids.length === 1) ref = artboardFor(s, selectionBounds(s, ids)!);
  else {
    const bb = new BoundsBuilder();
    for (const id of ids) bb.addRect(alignBounds(engine, s, s.doc, id));
    ref = bb.rect();
  }
  if (!ref) return;
  const R = ref;
  s.execute('history.align', (doc) => {
    let d = doc;
    for (const id of ids) {
      if (id === key) continue;
      const b = alignBounds(engine, s, d, id);
      if (!b) continue;
      let dx = 0, dy = 0;
      if (op === 'left') dx = R.x - b.x;
      if (op === 'right') dx = R.x + R.width - (b.x + b.width);
      if (op === 'hcenter') dx = R.x + R.width / 2 - (b.x + b.width / 2);
      if (op === 'top') dy = R.y - b.y;
      if (op === 'bottom') dy = R.y + R.height - (b.y + b.height);
      if (op === 'vcenter') dy = R.y + R.height / 2 - (b.y + b.height / 2);
      d = translateWorld(d, id, dx, dy);
    }
    return d;
  });
}

/**
 * Distribute Objects: the left edges, centres or right edges (top, centre,
 * bottom for 'y') evenly between the two outermost objects, which stay in
 * place. 'spacing' (Distribute Spacing) makes the gaps between neighbours
 * equal; with a key object and a gap, the gaps are exactly that and the key
 * object stays in place.
 */
export type DistributeMode = 'start' | 'center' | 'end' | 'spacing';

export function distribute(engine: EditorEngine, axis: 'x' | 'y', mode: DistributeMode = 'center', gap: number | null = null): void {
  const s = engine.requireActive();
  const ids = topLevelOnly(s.doc, engine.editableSelection());
  const key = mode === 'spacing' && gap !== null ? s.validKeyObject() : null;
  if (mode === 'spacing' && gap !== null && (!key || !ids.includes(key))) throw new Error('error.noKeyObject');
  if (!Number.isFinite(gap ?? 0)) throw new Error('error.invalidNumber');
  if (ids.length < (key ? 2 : 3)) throw new Error('error.distributeNeedsThree');
  const items = ids.map((id) => ({ id, b: alignBounds(engine, s, s.doc, id)! })).filter((x) => x.b);
  const pos = (b: Rect) => (axis === 'x' ? b.x : b.y);
  const size = (b: Rect) => (axis === 'x' ? b.width : b.height);
  const anchor = (b: Rect) => pos(b) + (mode === 'start' ? 0 : mode === 'end' ? size(b) : size(b) / 2);
  items.sort((a, b) => anchor(a.b) - anchor(b.b));
  const first = items[0].b, last = items[items.length - 1].b;
  const move = (d: FormativeDocument, id: ID, delta: number) => translateWorld(d, id, axis === 'x' ? delta : 0, axis === 'y' ? delta : 0);
  s.execute('history.distribute', (doc) => {
    let d = doc;
    if (mode !== 'spacing') {
      const c0 = anchor(first), c1 = anchor(last);
      items.forEach((it, i) => {
        d = move(d, it.id, c0 + ((c1 - c0) * i) / (items.length - 1) - anchor(it.b));
      });
    } else if (key) {
      // exact gaps, outwards from the key object
      const k = items.findIndex((it) => it.id === key);
      let cur = pos(items[k].b) + size(items[k].b) + gap!;
      for (let i = k + 1; i < items.length; i++) {
        d = move(d, items[i].id, cur - pos(items[i].b));
        cur += size(items[i].b) + gap!;
      }
      cur = pos(items[k].b) - gap!;
      for (let i = k - 1; i >= 0; i--) {
        d = move(d, items[i].id, cur - size(items[i].b) - pos(items[i].b));
        cur -= size(items[i].b) + gap!;
      }
    } else {
      const total = items.reduce((sum, it) => sum + size(it.b), 0);
      const g = (pos(last) + size(last) - pos(first) - total) / (items.length - 1);
      let cur = pos(first);
      for (const it of items) {
        d = move(d, it.id, cur - pos(it.b));
        cur += size(it.b) + g;
      }
    }
    return d;
  });
}

/** Flip / rotate about a point of the selection bounds (default: the centre), in world space. */
export function transformSelection(engine: EditorEngine, label: string, m: (c: Vec2) => Mat, ref: RefPoint = { u: 0.5, v: 0.5 }): void {
  const s = engine.requireActive();
  const ids = topLevelOnly(s.doc, engine.editableSelection());
  const b = selectionBounds(s, ids);
  if (!b) throw new Error('error.nothingSelected');
  const D = m(refPointOf(b, ref));
  s.execute(label, (doc) => {
    let d = doc;
    const keep = !scaleStylesOn(engine);
    const keepCorners = !scaleCornersOn(engine);
    for (const id of ids) {
      const pinv = invert(parentWorldMatrix(d, id));
      if (pinv) d = updateNode(d, id, { transform: multiply(pinv, multiply(D, worldMatrix(d, id))) });
      if (keep) d = keepStyleSize(d, doc, id, 1 / styleScaleOf(D));
      if (keepCorners) d = keepCornerSize(d, doc, id, 1 / styleScaleOf(D));
    }
    return d;
  });
}

/** about the selection centre (or another point of its bounds), remembered for Transform Again */
function aboutCentre(e: EditorEngine, label: string, L: Mat, ref: RefPoint = { u: 0.5, v: 0.5 }): void {
  transformSelection(e, label, (c) => about(L, c), ref);
  e.lastTransform = { kind: 'about', L, u: ref.u, v: ref.v, box: 'bounds', copy: false, label };
}
export const flipH = (e: EditorEngine) => aboutCentre(e, 'history.flipH', scaling(-1, 1));
export const flipV = (e: EditorEngine) => aboutCentre(e, 'history.flipV', scaling(1, -1));
export const rotateBy = (e: EditorEngine, deg: number, ref?: RefPoint) => aboutCentre(e, 'history.rotate', rotation((deg * Math.PI) / 180), ref);

/**
 * Properties ▸ Shear, degrees (positive leans clockwise, as in Object ▸
 * Transform ▸ Shear), about the reference point. One object: the value is its
 * shear, replaced while rotation and scale stay; several: a horizontal shear
 * by the value.
 */
export function shearTo(e: EditorEngine, deg: number, ref: RefPoint = { u: 0.5, v: 0.5 }): void {
  if (!(Number.isFinite(deg) && Math.abs(deg) < 89.5)) throw new Error('error.shearRange');
  const s = e.requireActive();
  const ids = topLevelOnly(s.doc, e.editableSelection());
  if (!ids.length) throw new Error('error.nothingSelected');
  let L: Mat;
  if (ids.length === 1) {
    const W = worldMatrix(s.doc, ids[0]);
    const dc = decompose(W);
    const lin = (m: Mat): Mat => [m[0], m[1], m[2], m[3], 0, 0];
    const inv = invert(lin(W));
    if (!inv) throw new Error('error.sizeZero');
    L = multiply(lin(recompose({ ...dc, skew: (-deg * Math.PI) / 180 })), inv);
  } else L = [1, 0, -Math.tan((deg * Math.PI) / 180), 1, 0, 0];
  aboutCentre(e, 'history.shear', L, ref);
}
/** the shear of one object as shown in Properties (degrees, positive leans clockwise) */
export const shearOf = (m: Mat): number => (-decompose(m).skew * 180) / Math.PI + 0; // no −0

/** A point of the selection bounds: (0, 0) top-left … (1, 1) bottom-right. */
export interface RefPoint {
  u: number;
  v: number;
}
export const refPointOf = (b: Rect, r: RefPoint): Vec2 => ({ x: b.x + b.width * r.u, y: b.y + b.height * r.v });
/** Saved preferences are untrusted: only the nine grid points are accepted. */
export function sanitizeRefPoint(v: unknown): RefPoint {
  const ok = (x: unknown): x is number => x === 0 || x === 0.5 || x === 1;
  const r = v as Partial<RefPoint> | null;
  return r && typeof r === 'object' && ok(r.u) && ok(r.v) ? { u: r.u, v: r.v } : { u: 0.5, v: 0.5 };
}

/**
 * Properties ▸ X / Y / W / H. X and Y are the position of the reference point
 * `ref` of the selection bounds; W and H scale about that point.
 */
export function setFrame(engine: EditorEngine, patch: { x?: number; y?: number; width?: number; height?: number }, lockAspect = false, ref: RefPoint = { u: 0, v: 0 }): void {
  const s = engine.requireActive();
  const ids = topLevelOnly(s.doc, engine.editableSelection());
  const b = selectionBounds(s, ids);
  if (!b) throw new Error('error.nothingSelected');
  let w = patch.width ?? b.width;
  let h = patch.height ?? b.height;
  if (lockAspect && b.width > 0 && b.height > 0) {
    if (patch.width !== undefined && patch.height === undefined) h = (w / b.width) * b.height;
    if (patch.height !== undefined && patch.width === undefined) w = (h / b.height) * b.width;
  }
  const sx = b.width > 1e-9 ? w / b.width : 1;
  const sy = b.height > 1e-9 ? h / b.height : 1;
  // the new size must be a real, positive size; how far it is from the old one does not matter
  // (a ratio limit refused 40 mm for an object that had been typed to 10⁹ mm, so it could not be brought back)
  if (!(Number.isFinite(sx) && Number.isFinite(sy) && Math.abs(sx) > 1e-12 && Math.abs(sy) > 1e-12)) throw new Error('error.sizeZero');
  const p = refPointOf(b, ref);
  const nx = patch.x ?? p.x, ny = patch.y ?? p.y;
  const D = compose(translate(nx, ny), scaling(sx, sy), translate(-p.x, -p.y));
  s.execute('history.transform', (doc) => {
    let d = doc;
    const keep = !scaleStylesOn(engine);
    const keepCorners = !scaleCornersOn(engine);
    for (const id of ids) {
      const pinv = invert(parentWorldMatrix(d, id));
      if (pinv) d = updateNode(d, id, { transform: multiply(pinv, multiply(D, worldMatrix(d, id))) });
      if (keep) d = keepStyleSize(d, doc, id, 1 / styleScaleOf(D));
      if (keepCorners) d = keepCornerSize(d, doc, id, 1 / styleScaleOf(D));
    }
    return d;
  }, 'frame');
}

// ── paint (§6.8-6.9) ───────────────────────────────────────────────────────

/**
 * Change fill `index` of every selected path. Edits share one undo step while
 * they follow each other quickly (`coalesce`, e.g. dragging in the colour
 * picker); pass null for a discrete action that must be its own step
 * (reversing a gradient, adding or removing a stop).
 */
export function setFillPaint(engine: EditorEngine, paintIn: Paint, index = 0, coalesce: string | null = 'fill'): void {
  const s = engine.requireActive();
  const paint = keepLinkIfSameColor(s.doc, paintIn);
  const ids = engine.editableSelection().filter((id) => isPath(s.doc.nodes[id]));
  if (!ids.length) return;
  s.execute('history.fill', (doc) => {
    let d = doc;
    for (const id of ids)
      d = updateNode<PathNode>(d, id, (n) => {
        const fills = n.fills.slice();
        if (paint.type === 'none') return { fills: fills.filter((_, i) => i !== index) };
        if (fills[index]) fills[index] = { ...fills[index], paint, enabled: true };
        else fills.push(makeFill(paint));
        return { fills };
      });
    return d;
  }, coalesce ?? undefined);
}

/**
 * Change stroke `index` of every selected path. Edits share one undo step while
 * they follow each other quickly (`coalesce`, e.g. scrubbing a width); pass
 * null for a discrete choice that must be its own step (an arrowhead).
 */
export function setStrokePatch(engine: EditorEngine, patchIn: Partial<Stroke>, index = 0, coalesce: string | null = 'stroke'): void {
  const s = engine.requireActive();
  const patch = patchIn.paint ? { ...patchIn, paint: keepLinkIfSameColor(s.doc, patchIn.paint) } : patchIn;
  const ids = engine.editableSelection().filter((id) => isPath(s.doc.nodes[id]));
  if (!ids.length) return;
  s.execute('history.stroke', (doc) => {
    let d = doc;
    for (const id of ids)
      d = updateNode<PathNode>(d, id, (n) => {
        const strokes = n.strokes.slice();
        if (patch.paint?.type === 'none') return { strokes: strokes.filter((_, i) => i !== index) };
        if (strokes[index]) strokes[index] = { ...strokes[index], ...patch, enabled: true };
        else strokes.push({ ...(patch as Stroke), ...{ id: `s_${Date.now()}` }, ...defaultStroke(patch) });
        return { strokes };
      });
    return d;
  }, coalesce ?? undefined);
}

function defaultStroke(patch: Partial<Stroke>): Stroke {
  return {
    id: `s_${Math.random().toString(36).slice(2, 10)}`, paint: solid({ r: 0, g: 0, b: 0, a: 1 }), width: 1, cap: 'butt', join: 'miter', miterLimit: 10, dash: [], dashOffset: 0,
    align: 'center', opacity: 1, enabled: true, widthProfile: null, ...patch,
  };
}

/** Gradient tool on vector objects: gradient axis in each object's local space. */
export function applyGradientDrag(engine: EditorEngine, ids: ID[], a: Vec2, b: Vec2, kind: 'linear' | 'radial', stops: GradientStop[]): void {
  const s = engine.requireActive();
  s.execute('history.gradient', (doc) => {
    let d = doc;
    for (const id of ids) {
      const inv = invert(worldMatrix(d, id));
      if (!inv) continue;
      const la = apply(inv, a), lb = apply(inv, b);
      const n = d.nodes[id] as PathNode;
      const existing = n.fills[0]?.paint;
      const st = existing && (existing.type === 'linear' || existing.type === 'radial') ? existing.stops : stops;
      const paint: Paint = kind === 'linear' ? { type: 'linear', stops: st, x1: la.x, y1: la.y, x2: lb.x, y2: lb.y } : { type: 'radial', stops: st, cx: la.x, cy: la.y, r: Math.hypot(lb.x - la.x, lb.y - la.y), fx: la.x, fy: la.y };
      const fills = n.fills.length ? n.fills.map((f, i) => (i === 0 ? { ...f, paint, enabled: true } : f)) : [makeFill(paint)];
      d = updateNode<PathNode>(d, id, { fills });
    }
    return d;
  });
}

/** Move selection into a target group (used by drag & drop in the Layers panel). */
export function reparent(engine: EditorEngine, ids: ID[], parent: ID, index?: number): void {
  const s = engine.requireActive();
  s.execute('history.reorder', (doc) => {
    let d = doc;
    let i = index;
    for (const id of sortByRenderOrder(d, topLevelOnly(d, ids))) {
      d = moveNode(d, id, parent, i);
      if (i !== undefined) i = (d.nodes[parent] as GroupNode).children.indexOf(id) + 1;
    }
    return d;
  });
}
