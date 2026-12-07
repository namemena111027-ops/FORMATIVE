/**
 * Select ▸ Same (Illustrator-style): select every visible, unlocked object in
 * the document whose attribute matches one of the selected objects, and
 * Select ▸ Reselect, which repeats the last such command for the current
 * selection. Groups are searched through; the objects themselves (paths,
 * text, images, pixel layers, symbol instances) are what gets selected.
 */
import type { EditorEngine } from '../engine';
import type { FormativeDocument, GroupNode, ID, Paint, RGBA, SceneNode } from '../../core/document/types';
import { descendants } from '../../core/document/tree';
import { midpointOf } from '../../core/document/gradients';

export const SAME_KINDS = ['fillColor', 'strokeColor', 'strokeWeight', 'fillAndStroke', 'opacity', 'blendingMode', 'appearance', 'symbolInstance', 'fontFamily'] as const;
export type SameKind = (typeof SAME_KINDS)[number];

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const colorKey = (c: RGBA) => `${Math.round(c.r)},${Math.round(c.g)},${Math.round(c.b)},${Math.round(c.a * 255)}`;

/** Paint identity: the same colour, the same gradient stops, or the same pattern (gradient coordinates are per object). */
export function paintKey(p: Paint): string {
  switch (p.type) {
    case 'none':
      return 'none';
    case 'solid':
      return `solid:${colorKey(p.color)}`;
    case 'linear':
    case 'radial':
      return `${p.type}:${p.stops.map((s, i) => `${r3(s.offset)}@${colorKey(s.color)}${i < p.stops.length - 1 && midpointOf(s) !== 0.5 ? `~${r3(midpointOf(s))}` : ''}`).join(';')}`;
    case 'pattern':
      return `pattern:${p.assetId}`;
  }
}

function fillKey(n: SceneNode): string | null {
  if (n.type === 'path') {
    const f = n.fills.find((x) => x.enabled);
    return f ? paintKey(f.paint) : 'none';
  }
  if (n.type === 'text') {
    const run = n.runs.find((r) => r.text.length) ?? n.runs[0];
    return run ? `solid:${colorKey(run.style.color)}` : null;
  }
  return null;
}
function activeStroke(n: SceneNode) {
  return n.type === 'path' ? n.strokes.find((s) => s.enabled && s.width > 0) : undefined;
}
function strokeKey(n: SceneNode): string | null {
  if (n.type !== 'path' && n.type !== 'text') return null;
  const s = activeStroke(n);
  return s ? paintKey(s.paint) : 'none';
}

/** Everything that makes up the look, without ids and per-object gradient coordinates. */
function appearanceKey(n: SceneNode): string {
  const strip = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(strip);
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      if (o.type === 'linear' || o.type === 'radial' || o.type === 'solid' || o.type === 'pattern' || o.type === 'none') return paintKey(o as Paint);
      return Object.fromEntries(Object.keys(o).filter((k) => k !== 'id').sort().map((k) => [k, strip(o[k])]));
    }
    return typeof v === 'number' ? r3(v) : v;
  };
  const look: Record<string, unknown> = { opacity: n.opacity, blend: n.blendMode, effects: n.effects, fillOpacity: n.fillOpacity ?? 1 };
  if (n.type === 'path') Object.assign(look, { fills: n.fills, strokes: n.strokes });
  if (n.type === 'text') look.color = fillKey(n);
  return JSON.stringify(strip(look));
}

/** The attribute compared by `kind`, or null when the object has none (it is then never selected). */
export function sameKey(n: SceneNode, kind: SameKind): string | null {
  switch (kind) {
    case 'fillColor':
      return fillKey(n);
    case 'strokeColor':
      return strokeKey(n);
    case 'strokeWeight': {
      const s = activeStroke(n);
      return s ? String(r3(s.width)) : null;
    }
    case 'fillAndStroke': {
      const f = fillKey(n);
      if (f === null) return null;
      const s = activeStroke(n);
      return `${f}|${s ? `${paintKey(s.paint)}/${r3(s.width)}` : 'none'}`;
    }
    case 'opacity':
      return String(r3(n.opacity));
    case 'blendingMode':
      return n.blendMode;
    case 'appearance':
      return appearanceKey(n);
    case 'symbolInstance':
      return n.type === 'symbol' ? n.symbolId : null;
    case 'fontFamily':
      return n.type === 'text' ? (n.runs.find((r) => r.text.length) ?? n.runs[0])?.style.fontFamily ?? null : null;
  }
}

/** Selectable objects: visible and unlocked (through every ancestor), not groups or adjustment layers; under `root` (default: the whole document). */
export function selectableObjects(doc: FormativeDocument, root: ID = doc.rootId): SceneNode[] {
  const out: SceneNode[] = [];
  const visit = (id: ID) => {
    const n = doc.nodes[id];
    if (!n || !n.visible || n.locked) return;
    if (n.type === 'group') (n as GroupNode).children.forEach(visit);
    else if (n.type !== 'adjustment') out.push(n);
  };
  (doc.nodes[root] as GroupNode).children.forEach(visit);
  return out;
}

/** The objects the comparison starts from: the selection, with groups standing for the objects inside them. */
function references(doc: FormativeDocument, ids: ID[]): SceneNode[] {
  const out: SceneNode[] = [];
  for (const id of ids) {
    const n = doc.nodes[id];
    if (!n) continue;
    if (n.type === 'group') for (const d of descendants(doc, id)) {
      const c = doc.nodes[d];
      if (c && c.type !== 'group' && c.type !== 'adjustment') out.push(c);
    }
    else if (n.type !== 'adjustment') out.push(n);
  }
  return out;
}

export function selectSame(engine: EditorEngine, kind: SameKind): ID[] {
  const s = engine.requireActive();
  const refs = references(s.doc, s.selection);
  if (!refs.length) throw new Error('error.selectSameNeedsObject');
  const wanted = new Set(refs.map((n) => sameKey(n, kind)).filter((k): k is string => k !== null));
  if (!wanted.size) throw new Error('error.selectSameNoValue');
  const ids = selectableObjects(s.doc)
    .filter((n) => {
      const k = sameKey(n, kind);
      return k !== null && wanted.has(k);
    })
    .map((n) => n.id);
  engine.lastSelectSame = kind;
  engine.select(ids);
  return ids;
}

/** Select ▸ Reselect: the last Select ▸ Same command again, for the current selection. */
export function reselect(engine: EditorEngine): ID[] {
  if (!engine.lastSelectSame) throw new Error('error.nothingToReselect');
  return selectSame(engine, engine.lastSelectSame);
}
