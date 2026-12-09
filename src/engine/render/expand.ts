import type { FormativeDocument, GroupNode, ID, SceneNode } from '../../core/document/types';
import { expandSymbols } from '../../core/document/symbols';
import { LIVE_SEP } from '../../core/document/live';
import { liveViewOf } from './bounds';
import type { Measurer } from '../text/layout';

/**
 * The document as exporters see it: symbol instances and live Repeat / Blend
 * groups are replaced by ordinary objects (ids of generated nodes are kept as
 * they appear in the views). Repeats inside symbols, symbols inside repeats
 * and nested repeats are all resolved; the loop stops when nothing is left.
 */
export function expandForExport(docIn: FormativeDocument, m: Measurer): FormativeDocument {
  let doc = foldFillOpacity(docIn);
  for (let pass = 0; pass < 16; pass++) {
    doc = expandSymbols(doc);
    const live = Object.values(doc.nodes).filter((n): n is GroupNode => n.type === 'group' && !!n.live);
    if (!live.length) return doc;
    const nodes: Record<ID, SceneNode> = { ...doc.nodes };
    for (const g of live) {
      const v = liveViewOf(doc, g, m);
      if (!v) continue;
      const pre = g.id + LIVE_SEP;
      for (const [id, n] of Object.entries(v.doc.nodes)) if (id === g.id || (id.startsWith(pre) && !doc.nodes[id])) nodes[id] = n;
      // sources drawn differently in the view (Live Paint: without fills)
      for (const c of v.group.children) if (doc.nodes[c] && v.doc.nodes[c] !== doc.nodes[c]) nodes[c] = v.doc.nodes[c];
    }
    doc = { ...doc, nodes };
  }
  return doc;
}

/**
 * Fill opacity without effects looks exactly like opacity, which every format
 * can express: fold it in. With effects it stays, and exporters that cannot
 * express it rasterize the object (SVG) or render it (PDF/PNG).
 */
export function foldFillOpacity(doc: FormativeDocument): FormativeDocument {
  let nodes: Record<ID, SceneNode> | null = null;
  for (const n of Object.values(doc.nodes)) {
    const f = n.fillOpacity ?? 1;
    if (f >= 1 || n.effects.some((e) => e.enabled)) continue;
    nodes ??= { ...doc.nodes };
    nodes[n.id] = { ...n, opacity: n.opacity * f, fillOpacity: 1 };
  }
  return nodes ? { ...doc, nodes } : doc;
}
