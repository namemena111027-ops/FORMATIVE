import type { DocSession } from '../session';
import type { FormativeDocument, SceneNode } from '../../core/document/types';
import { newId } from '../../core/document/ids';

/**
 * Give cloned nodes their own pixel surfaces so editing a duplicate never
 * changes the original (§50: no shared mutable data). Image assets are
 * immutable and stay shared (content-addressed).
 */
export function cloneRasterResources(s: DocSession, doc: FormativeDocument, nodes: SceneNode[]): FormativeDocument {
  const rasters = { ...doc.rasters };
  for (const n of nodes) {
    if (n.type === 'raster') {
      const src = s.res.rasters.get(n.rasterId);
      const id = newId('r');
      if (src) s.res.rasters.set(id, src.clone());
      rasters[id] = { ...(doc.rasters[n.rasterId] ?? { width: n.width, height: n.height, channels: 4 }), id };
      n.rasterId = id;
    }
    if (n.mask) {
      const src = s.res.rasters.get(n.mask.rasterId);
      const id = newId('r');
      if (src) s.res.rasters.set(id, src.clone());
      rasters[id] = { ...(doc.rasters[n.mask.rasterId] ?? { width: n.mask.width, height: n.mask.height, channels: 1 }), id };
      n.mask = { ...n.mask, rasterId: id };
    }
  }
  return { ...doc, rasters };
}
