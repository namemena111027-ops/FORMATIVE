import type { EditorEngine } from '../engine';
import type { DocSession } from '../session';
import type { FormativeDocument, Guide, ID, PathGuide, PathNode } from '../../core/document/types';
import { insertNode, removeNodes, sortByRenderOrder, worldMatrix } from '../../core/document/tree';
import { createPath } from '../../core/document/factory';
import { transformGeometry, type PathGeometry } from '../../core/geometry/path';
import { multiply, translate } from '../../core/geometry/matrix';
import { newId } from '../../core/document/ids';

/**
 * Guides beyond the ruler guides (View ▸ Guides, takeover §14):
 * - Make Guides: selected paths become guides of the same shape; their
 *   geometry, world transform, name, fills and strokes are kept, so Release
 *   Guides gives the same paths back (gradients and stroke widths included)
 * - Release Guides: path guides become paths again (the chosen guide, or all
 *   of them); ruler guides stay guides (Clear Guides removes them)
 * - a guide can be chosen (click with the Selection tool), moved, nudged and
 *   deleted; Lock Guides stops that
 */

export const isPathGuide = (g: Guide): g is PathGuide => g.axis === 'path';

/** Guides can be chosen and moved when they are shown and not locked (View ▸ Guides). */
export function guidesEditable(engine: EditorEngine): boolean {
  return engine.state.view.guides && !engine.state.view.guidesLocked;
}

/** the chosen guide, if it still exists and guides can be edited (else the choice is forgotten) */
export function chosenGuide(engine: EditorEngine, s: DocSession): Guide | null {
  const g = s.selectedGuide ? s.doc.guides.find((x) => x.id === s.selectedGuide) ?? null : null;
  if (!g) s.selectedGuide = null;
  return g && guidesEditable(engine) ? g : null;
}

/** paths in the selection that can become guides */
export function guideablePaths(engine: EditorEngine): ID[] {
  const s = engine.active();
  if (!s) return [];
  return sortByRenderOrder(s.doc, engine.editableSelection()).filter((id) => s.doc.nodes[id]?.type === 'path');
}

export function makeGuides(engine: EditorEngine): number {
  const s = engine.requireActive();
  const ids = guideablePaths(engine);
  if (!ids.length) throw new Error('error.guidesNeedPaths');
  s.execute('history.makeGuides', (doc) => {
    const guides: Guide[] = ids.map((id) => {
      const n = doc.nodes[id] as PathNode;
      return { id: newId('g'), axis: 'path', geometry: n.geometry, transform: worldMatrix(doc, id), name: n.name, fills: n.fills, strokes: n.strokes };
    });
    return { ...removeNodes(doc, ids), guides: [...doc.guides, ...guides] };
  });
  s.setSelection([]);
  return ids.length;
}

export function releaseGuides(engine: EditorEngine): number {
  const s = engine.requireActive();
  const chosen = chosenGuide(engine, s);
  const which = (chosen ? [chosen] : s.doc.guides).filter(isPathGuide);
  if (!which.length) throw new Error('error.noPathGuides');
  const gone = new Set(which.map((g) => g.id));
  const created: ID[] = [];
  s.execute('history.releaseGuides', (doc) => {
    let d: FormativeDocument = { ...doc, guides: doc.guides.filter((g) => !gone.has(g.id)) };
    for (const g of which) {
      const p = createPath(g.geometry, { name: g.name, fills: g.fills ?? [], strokes: g.strokes ?? [], transform: g.transform });
      d = insertNode(d, p);
      created.push(p.id);
    }
    return d;
  });
  s.setSelection(created);
  return created.length;
}

export function deleteGuide(engine: EditorEngine, id: ID): void {
  const s = engine.requireActive();
  s.execute('history.deleteGuide', (doc) => ({ ...doc, guides: doc.guides.filter((g) => g.id !== id) }));
  if (s.selectedGuide === id) s.selectedGuide = null;
}

/** Arrow keys on a chosen guide: moves it (consecutive presses are one undo step). */
export function nudgeGuide(engine: EditorEngine, id: ID, dx: number, dy: number): void {
  const s = engine.requireActive();
  s.execute('history.moveGuide', (doc) => ({ ...doc, guides: doc.guides.map((g) => (g.id === id ? movedGuide(g, dx, dy) : g)) }), `nudge-guide:${id}`);
}

/** a guide moved by (dx, dy): a ruler guide only along its axis (rounded to whole units, as when it is dragged from a ruler) */
export function movedGuide(g: Guide, dx: number, dy: number): Guide {
  if (isPathGuide(g)) return { ...g, transform: multiply(translate(dx, dy), g.transform) };
  return { ...g, position: Math.round(g.position + (g.axis === 'x' ? dx : dy)) };
}

export function replaceGuide(doc: FormativeDocument, g: Guide): FormativeDocument {
  return { ...doc, guides: doc.guides.map((x) => (x.id === g.id ? g : x)) };
}

const worldCache = new WeakMap<PathGuide, PathGeometry>();
/** a path guide's outline in world coordinates */
export function pathGuideWorld(g: PathGuide): PathGeometry {
  let w = worldCache.get(g);
  if (!w) worldCache.set(g, (w = transformGeometry(g.geometry, g.transform)));
  return w;
}
