import type { EditorEngine } from '../engine';
import type { DocSession } from '../session';
import type { ID } from '../../core/document/types';
import { ancestors, isEffectivelyLocked } from '../../core/document/tree';

/**
 * Isolation mode (Illustrator: double-click a group, or Isolate Selected
 * Group): the group is edited on its own. Other objects are dimmed and cannot
 * be picked, Select All and new objects stay inside the group, and the bar
 * above the canvas shows the way back. It is a view of this window: it is not
 * saved in the file and does not add undo steps.
 */

/** the isolated group and its ancestors below the document root, outermost first */
export function isolationPath(s: DocSession): ID[] {
  if (!s.isolated || !s.doc.nodes[s.isolated]) return [];
  return [...ancestors(s.doc, s.isolated).filter((id) => id !== s.doc.rootId).reverse(), s.isolated];
}

/** the group whose children are the top level for picking and Select All */
export const isolationScope = (s: DocSession): ID => (s.isolated && s.doc.nodes[s.isolated] ? s.isolated : s.doc.rootId);

export function enterIsolation(engine: EditorEngine, id: ID, select: ID[] = []): void {
  const s = engine.requireActive();
  const n = s.doc.nodes[id];
  if (!n || n.type !== 'group' || id === s.doc.rootId) throw new Error('error.noGroup');
  if (isEffectivelyLocked(s.doc, id)) throw new Error('error.locked');
  s.pathEdit = null;
  s.isolated = id;
  s.setSelection(select.filter((x) => s.isInsideIsolation(x)));
  s.touch();
}

/** Leave isolation mode: one level up (`'up'`), completely (`'all'`), or to an outer isolated group on the path. */
export function exitIsolation(engine: EditorEngine, to: 'up' | 'all' | ID = 'up'): void {
  const s = engine.active();
  if (!s || !s.isolated) return;
  const path = isolationPath(s);
  const left = s.isolated;
  let next: ID | null;
  if (to === 'all') next = null;
  else if (to === 'up') next = path.length > 1 ? path[path.length - 2] : null;
  else next = path.includes(to) ? to : null;
  s.isolated = next;
  // the group just left (at the new top level) becomes the selection
  const out = path[next === null ? 0 : path.indexOf(next) + 1] ?? left;
  s.setSelection(s.doc.nodes[out] ? [out] : []);
  s.touch();
}

/** how strongly other objects are faded in isolation mode (their opacity is multiplied by this) */
export const ISOLATION_DIM = 0.35;
