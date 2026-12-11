import type { EditorEngine } from '../engine';
import type { FormativeDocument, GraphicStyle, ID, SceneNode } from '../../core/document/types';
import { sortByRenderOrder, updateNode, walk } from '../../core/document/tree';
import { newId } from '../../core/document/ids';
import { paintStack, renamedOrder } from '../../core/document/appearance';

/**
 * Graphic Styles (Illustrator's Graphic Styles panel, takeover §12.5): a
 * saved appearance — fills, strokes and vector effects (paths), effects,
 * opacity, blend mode and fill opacity — applied to objects in one step.
 *
 * Applying a style to a group applies it to every object inside (FORMATIVE
 * groups have no fills or strokes of their own). Text, images and other
 * objects take the effects, opacity and blend mode; only paths take fills,
 * strokes and vector effects.
 *
 * Objects remember the style last applied (`graphicStyle`). Redefine Graphic
 * Style updates the style and the objects that still have its old
 * appearance; an object whose appearance was edited since keeps its look,
 * as an object whose link Illustrator broke would.
 */

type Appearance = Omit<GraphicStyle, 'id' | 'name'>;

export const graphicStyles = (doc: FormativeDocument): GraphicStyle[] => doc.graphicStyles ?? [];

const noIds = <T extends { id: ID }>(xs: readonly T[]): Omit<T, 'id'>[] => xs.map(({ id: _id, ...rest }) => rest);
const freshIds = <T extends { id: ID }>(xs: readonly T[], prefix: string): T[] => xs.map((x) => ({ ...structuredClone(x), id: newId(prefix) }));
/** fills and strokes with fresh ids, and their drawing order (v20) following them */
const freshPaints = (x: Pick<Appearance, 'fills' | 'strokes' | 'appearance'>): Pick<Appearance, 'fills' | 'strokes' | 'appearance'> => {
  const fills = freshIds(x.fills, 'f');
  const strokes = freshIds(x.strokes, 's');
  return { fills, strokes, appearance: renamedOrder(x, fills, strokes) };
};
/** the drawing order without ids: each layer as its kind and index (fill 0, stroke 1, …) */
const orderKey = (x: Pick<Appearance, 'fills' | 'strokes' | 'appearance'>): string[] =>
  paintStack(x).map((l) => `${l.kind}${l.kind === 'fill' ? x.fills.indexOf(l.paint) : x.strokes.indexOf(l.paint)}`);

/** the appearance of an object, as a style would hold it */
export function appearanceOf(n: SceneNode): Appearance {
  const path = n.type === 'path';
  return {
    fills: path ? n.fills : [],
    strokes: path ? n.strokes : [],
    pathEffects: path ? (n.pathEffects ?? []) : [],
    ...(path && n.appearance ? { appearance: n.appearance } : {}),
    effects: n.effects,
    opacity: n.opacity,
    blendMode: n.blendMode,
    fillOpacity: n.fillOpacity ?? 1,
  };
}

/** whether the object has the style's appearance (the parts that apply to its kind; ids ignored) */
export function hasAppearance(n: SceneNode, st: Appearance): boolean {
  const a = appearanceOf(n);
  const key = (x: Appearance, path: boolean) =>
    JSON.stringify([path ? noIds(x.fills) : 0, path ? noIds(x.strokes) : 0, path ? noIds(x.pathEffects) : 0, path ? orderKey(x) : 0, noIds(x.effects), x.opacity, x.blendMode, x.fillOpacity]);
  return key(a, n.type === 'path') === key(st, n.type === 'path');
}

/** the objects a style goes on: the selected objects, with groups opened up (adjustment layers left out) */
export function styleTargets(doc: FormativeDocument, ids: ID[]): ID[] {
  const out = new Set<ID>();
  for (const id of ids)
    walk(doc, (n) => {
      if (n.type !== 'group' && n.type !== 'adjustment') out.add(n.id);
    }, id);
  return sortByRenderOrder(doc, [...out]);
}

/** the style's appearance on an object (fresh ids for the copied fills, strokes and effects) */
function styled(n: SceneNode, st: GraphicStyle): Partial<SceneNode> {
  const common = { effects: freshIds(st.effects, 'fx'), opacity: st.opacity, blendMode: st.blendMode, fillOpacity: st.fillOpacity, graphicStyle: st.id };
  if (n.type !== 'path') return common as Partial<SceneNode>;
  return { ...common, ...freshPaints(st), pathEffects: freshIds(st.pathEffects, 'pe') } as Partial<SceneNode>;
}

const find = (doc: FormativeDocument, id: ID): GraphicStyle => {
  const st = graphicStyles(doc).find((x) => x.id === id);
  if (!st) throw new Error('error.noGraphicStyle');
  return st;
};
const withStyles = (doc: FormativeDocument, list: GraphicStyle[]): FormativeDocument => ({ ...doc, graphicStyles: list });

/** New Graphic Style: the appearance of the topmost selected object (inside a group: its topmost object); that object is linked to it */
export function newGraphicStyle(engine: EditorEngine, name?: string): ID {
  const s = engine.requireActive();
  const t = styleTargets(s.doc, engine.editableSelection());
  if (!t.length) throw new Error('error.selectObjectForStyle');
  const src = s.doc.nodes[t[t.length - 1]];
  const id = newId('gs');
  const count = graphicStyles(s.doc).length + 1;
  const st: GraphicStyle = { id, name: name?.trim() || `Graphic Style ${count}`, ...structuredClone(appearanceOf(src)) };
  Object.assign(st, freshPaints(st));
  if (!st.appearance) delete st.appearance;
  st.pathEffects = freshIds(st.pathEffects, 'pe');
  st.effects = freshIds(st.effects, 'fx');
  s.execute('history.newGraphicStyle', (doc) => updateNode(withStyles(doc, [...graphicStyles(doc), st]), src.id, { graphicStyle: id }));
  return id;
}

/** apply a style to the selection (groups: everything inside); one undo step */
export function applyGraphicStyle(engine: EditorEngine, styleId: ID): number {
  const s = engine.requireActive();
  const st = find(s.doc, styleId);
  const t = styleTargets(s.doc, engine.editableSelection());
  if (!t.length) throw new Error('error.selectObjectForStyle');
  s.execute('history.applyGraphicStyle', (doc) => {
    let d = doc;
    for (const id of t) d = updateNode(d, id, styled(d.nodes[id], st) as never);
    return d;
  });
  return t.length;
}

/** Redefine Graphic Style from the selected object; the objects still showing the old style change with it */
export function redefineGraphicStyle(engine: EditorEngine, styleId: ID): number {
  const s = engine.requireActive();
  const old = find(s.doc, styleId);
  const t = styleTargets(s.doc, engine.editableSelection());
  if (!t.length) throw new Error('error.selectObjectForStyle');
  const src = s.doc.nodes[t[t.length - 1]];
  const next: GraphicStyle = { ...structuredClone(appearanceOf(src)), id: old.id, name: old.name };
  const linked = Object.values(s.doc.nodes).filter((n) => n.graphicStyle === styleId && n.id !== src.id && hasAppearance(n, old)).map((n) => n.id);
  s.execute('history.redefineGraphicStyle', (doc) => {
    let d = withStyles(doc, graphicStyles(doc).map((x) => (x.id === styleId ? next : x)));
    for (const id of linked) d = updateNode(d, id, styled(d.nodes[id], next) as never);
    return updateNode(d, src.id, { graphicStyle: styleId });
  });
  return linked.length;
}

/** Break Link to Graphic Style: the selected objects keep their look and forget the style */
export function breakGraphicStyleLink(engine: EditorEngine): void {
  const s = engine.requireActive();
  const t = styleTargets(s.doc, engine.editableSelection()).filter((id) => s.doc.nodes[id].graphicStyle);
  if (!t.length) return;
  s.execute('history.breakGraphicStyle', (doc) => {
    let d = doc;
    for (const id of t) d = updateNode(d, id, { graphicStyle: null });
    return d;
  });
}

export function renameGraphicStyle(engine: EditorEngine, styleId: ID, name: string): void {
  const s = engine.requireActive();
  find(s.doc, styleId);
  const v = name.trim();
  if (!v) return;
  s.execute('history.renameGraphicStyle', (doc) => withStyles(doc, graphicStyles(doc).map((x) => (x.id === styleId ? { ...x, name: v } : x))), `gsname:${styleId}`);
}

export function duplicateGraphicStyle(engine: EditorEngine, styleId: ID, suffix = 'copy'): ID {
  const s = engine.requireActive();
  const st = find(s.doc, styleId);
  const id = newId('gs');
  const copy: GraphicStyle = { ...structuredClone(st), id, name: `${st.name} ${suffix}` };
  Object.assign(copy, freshPaints(copy));
  if (!copy.appearance) delete copy.appearance;
  copy.pathEffects = freshIds(copy.pathEffects, 'pe');
  copy.effects = freshIds(copy.effects, 'fx');
  s.execute('history.duplicateGraphicStyle', (doc) => {
    const list = graphicStyles(doc);
    const at = list.findIndex((x) => x.id === styleId) + 1;
    return withStyles(doc, [...list.slice(0, at), copy, ...list.slice(at)]);
  });
  return id;
}

/** delete a style; objects keep their look and lose the link */
export function deleteGraphicStyle(engine: EditorEngine, styleId: ID): void {
  const s = engine.requireActive();
  find(s.doc, styleId);
  s.execute('history.deleteGraphicStyle', (doc) => {
    let d = withStyles(doc, graphicStyles(doc).filter((x) => x.id !== styleId));
    for (const n of Object.values(d.nodes)) if (n.graphicStyle === styleId) d = updateNode(d, n.id, { graphicStyle: null });
    return d;
  });
}

/** the style the selection has, when every selected object has the same one and still looks like it */
export function selectionGraphicStyle(doc: FormativeDocument, ids: ID[]): ID | null {
  const t = styleTargets(doc, ids);
  if (!t.length) return null;
  const first = doc.nodes[t[0]].graphicStyle ?? null;
  if (!first) return null;
  const st = graphicStyles(doc).find((x) => x.id === first);
  if (!st) return null;
  return t.every((id) => doc.nodes[id].graphicStyle === first && hasAppearance(doc.nodes[id], st)) ? first : null;
}
