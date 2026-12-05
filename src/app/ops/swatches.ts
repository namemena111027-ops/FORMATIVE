import type { EditorEngine } from '../engine';
import type { FormativeDocument, ID, Paint, PathNode, RGBA, SceneNode, Swatch } from '../../core/document/types';
import { updateNode } from '../../core/document/tree';
import { newId } from '../../core/document/ids';
import { makeStroke } from '../../core/document/factory';

/**
 * Swatches (takeover §9.6). A global swatch keeps a link with the fills and
 * strokes painted from it (`swatchId` on the solid paint): editing its colour
 * recolours all of them in one undo step. Paints always store the colour they
 * draw, so a link never changes what a file looks like by itself.
 */

const sameColor = (a: RGBA, b: RGBA) => a.r === b.r && a.g === b.g && a.b === b.b && a.a === b.a;

function swatchOf(doc: FormativeDocument, id: ID): Swatch {
  const sw = doc.swatches.find((x) => x.id === id);
  if (!sw) throw new Error('error.noSwatch');
  return sw;
}

/** the paths (in the scene, not in symbol definitions) with a fill or stroke linked to the swatch */
export function swatchUsers(doc: FormativeDocument, id: ID): ID[] {
  const linked = (p: Paint) => p.type === 'solid' && p.swatchId === id;
  return Object.values(doc.nodes)
    .filter((n): n is PathNode => n.type === 'path' && (n.fills.some((f) => linked(f.paint)) || n.strokes.some((s) => linked(s.paint))))
    .map((n) => n.id);
}

/** applies `f` to every solid paint linked to swatch `id`, in the scene and in symbol definitions */
function mapLinked(doc: FormativeDocument, id: ID, f: (p: Extract<Paint, { type: 'solid' }>) => Paint): FormativeDocument {
  const fix = <T extends SceneNode>(n: T): T => {
    if (n.type !== 'path') return n;
    let changed = false;
    const map = <X extends { paint: Paint }>(xs: X[]) =>
      xs.map((x) => {
        if (x.paint.type !== 'solid' || x.paint.swatchId !== id) return x;
        changed = true;
        return { ...x, paint: f(x.paint) };
      });
    const fills = map(n.fills), strokes = map(n.strokes);
    return changed ? { ...n, fills, strokes, rev: n.rev + 1 } : n;
  };
  let nodesChanged = false;
  const nodes: Record<ID, SceneNode> = {};
  for (const [k, n] of Object.entries(doc.nodes)) {
    const m = fix(n);
    if (m !== n) nodesChanged = true;
    nodes[k] = m;
  }
  let symbolsChanged = false;
  const symbols = { ...doc.symbols };
  for (const [k, def] of Object.entries(doc.symbols)) {
    let changed = false;
    const dn: Record<ID, SceneNode> = {};
    for (const [nk, n] of Object.entries(def.nodes)) {
      const m = fix(n);
      if (m !== n) changed = true;
      dn[nk] = m;
    }
    if (changed) {
      symbols[k] = { ...def, nodes: dn };
      symbolsChanged = true;
    }
  }
  if (!nodesChanged && !symbolsChanged) return doc;
  return { ...doc, ...(nodesChanged ? { nodes } : {}), ...(symbolsChanged ? { symbols } : {}) };
}

export function addSwatch(engine: EditorEngine, color: RGBA, opts: { name?: string; global?: boolean } = {}): ID {
  const s = engine.requireActive();
  const id = newId('sw');
  s.execute('history.swatch', (d) => ({ ...d, swatches: [...d.swatches, { id, name: opts.name?.trim() || `Swatch ${d.swatches.length + 1}`, color: { ...color }, ...(opts.global ? { global: true } : {}) }] }));
  return id;
}

/**
 * Rename, recolour or make a swatch global / not global. A new colour of a
 * global swatch goes to every linked paint; turning global off unlinks them
 * (they keep their colour). Colour edits of the same swatch in a row (a
 * drag in the colour picker) are one undo step.
 */
export function updateSwatch(engine: EditorEngine, id: ID, patch: { name?: string; color?: RGBA; global?: boolean }): void {
  const s = engine.requireActive();
  const sw = swatchOf(s.doc, id);
  const name = patch.name !== undefined ? patch.name.trim() || sw.name : sw.name;
  const color = patch.color ?? sw.color;
  const global = patch.global ?? !!sw.global;
  if (name === sw.name && sameColor(color, sw.color) && global === !!sw.global) return;
  const label = patch.global !== undefined && global !== !!sw.global ? 'history.swatchGlobal' : patch.color && !sameColor(color, sw.color) ? 'history.swatchColor' : 'history.swatchRename';
  s.execute(
    label,
    (doc) => {
      let d: FormativeDocument = { ...doc, swatches: doc.swatches.map((x) => (x.id === id ? { id, name, color: { ...color }, ...(global ? { global: true } : {}) } : x)) };
      if (sw.global && !global) d = mapLinked(d, id, (p) => ({ type: 'solid', color: p.color }));
      else if (global && !sameColor(color, sw.color)) d = mapLinked(d, id, (p) => ({ ...p, color: { ...color } }));
      return d;
    },
    label === 'history.swatchColor' ? `swc:${id}` : undefined,
  );
}

/** delete the swatch; linked paints keep their colour and lose the link */
export function deleteSwatch(engine: EditorEngine, id: ID): void {
  const s = engine.requireActive();
  swatchOf(s.doc, id);
  s.execute('history.swatchDelete', (doc) => mapLinked({ ...doc, swatches: doc.swatches.filter((x) => x.id !== id) }, id, (p) => ({ type: 'solid', color: p.color })));
}

/** paint the selected paths' fill (first fill) or stroke (first stroke) with the swatch, linked when it is global */
export function applySwatch(engine: EditorEngine, id: ID, target: 'fill' | 'stroke'): ID[] {
  const s = engine.requireActive();
  const sw = swatchOf(s.doc, id);
  const paint: Paint = { type: 'solid', color: { ...sw.color }, ...(sw.global ? { swatchId: sw.id } : {}) };
  engine.setColors(target === 'fill' ? { fill: sw.color } : { stroke: sw.color });
  const ids = engine.editableSelection().filter((n) => s.doc.nodes[n]?.type === 'path');
  if (!ids.length) return [];
  s.execute(target === 'fill' ? 'history.fill' : 'history.stroke', (doc) => {
    let d = doc;
    for (const nid of ids)
      d = updateNode<PathNode>(d, nid, (n) => {
        if (target === 'fill') return { fills: n.fills.length ? [{ ...n.fills[0], paint, enabled: true }, ...n.fills.slice(1)] : [{ id: newId('f'), paint, opacity: 1, enabled: true }] };
        // a path with no stroke gets a 1 px stroke (as Illustrator does)
        if (!n.strokes.length) return { strokes: [makeStroke(paint, 1)] };
        return { strokes: [{ ...n.strokes[0], paint, enabled: true }, ...n.strokes.slice(1)] };
      });
    return d;
  });
  return ids;
}

/** Select ▸ objects using the swatch (Illustrator: Select All Instances) */
export function selectSwatchUsers(engine: EditorEngine, id: ID): ID[] {
  const s = engine.requireActive();
  swatchOf(s.doc, id);
  const ids = swatchUsers(s.doc, id).filter((n) => !s.doc.nodes[n].locked && s.doc.nodes[n].visible);
  s.setSelection(ids);
  return ids;
}

/**
 * A solid paint about to be stored keeps its swatch link only while it still
 * has the swatch's colour (a colour picked by hand ends the link).
 */
export function keepLinkIfSameColor(doc: FormativeDocument, p: Paint): Paint {
  if (p.type !== 'solid' || !p.swatchId) return p;
  const sw = doc.swatches.find((x) => x.id === p.swatchId);
  return sw?.global && sameColor(sw.color, p.color) ? p : { type: 'solid', color: p.color };
}
