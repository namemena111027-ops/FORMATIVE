import type { DocSession } from '../session';
import { isEffectivelyLocked } from '../../core/document/tree';
/**
 * Draw Inside needs exactly one selected object to draw into (an object drawn
 * inside one keeps the mode going for the next): not a group or an adjustment,
 * and not locked.
 */
export function canDrawInside(s: DocSession): boolean {
  if (s.selection.length !== 1) return false;
  const n = s.doc.nodes[s.selection[0]];
  if (!n || !n.parent || n.type === 'group' || n.type === 'adjustment') return false;
  return !isEffectivelyLocked(s.doc, n.id);
}
