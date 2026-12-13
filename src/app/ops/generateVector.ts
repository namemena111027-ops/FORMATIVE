import type { EditorEngine } from '../engine';
import type { GroupNode, ID, PathNode, SceneNode } from '../../core/document/types';
import { createGroup, createPath, makeFill, solid } from '../../core/document/factory';
import { insertSubtree } from '../../core/document/tree';
import { nodePixels } from './raster';
import { traceImage, type TraceOptions } from '../../features/imageTrace';
import { tr } from '../i18n';
import { isIdentity } from '../../core/geometry/matrix';

/** at most this many source pixels are traced (larger images are read at a reduced scale) */
export const TRACE_MAX_PIXELS = 1_000_000;

/** The image or pixel layer Generate Vector would trace, or why there is none (an i18n key). */
export function traceSource(engine: EditorEngine): ID | string {
  const s = engine.active();
  if (!s) return 'reason.noDocument';
  const ids = engine.editableSelection();
  if (ids.length !== 1) return 'reason.traceSource';
  const n = s.doc.nodes[ids[0]];
  if (!n || (n.type !== 'image' && n.type !== 'raster')) return 'reason.traceSource';
  return n.id;
}

/**
 * Object ▸ Generate Vector: trace the selected image or pixel layer into
 * filled paths (one compound path per colour) in a group above it, selected.
 * The source stays (hide or delete it when the paths are right). One undo step.
 */
export function generateVector(engine: EditorEngine, o: TraceOptions): { group: ID; paths: number; truncated: boolean } {
  const s = engine.requireActive();
  const src = traceSource(engine);
  if (src.startsWith('reason.')) throw new Error(src);
  const n = s.doc.nodes[src];
  // read the pixels as they appear (effects, masks and transform included), at most TRACE_MAX_PIXELS
  const probe = nodePixels(s, src, 1, true);
  if (!probe) throw new Error('error.traceEmpty');
  const area = probe.buf.width * probe.buf.height;
  const scale = area > TRACE_MAX_PIXELS ? Math.sqrt(TRACE_MAX_PIXELS / area) : 1;
  const px = scale === 1 ? probe : nodePixels(s, src, scale, true);
  if (!px) throw new Error('error.traceEmpty');
  const { layers, truncated } = traceImage(px.buf, o);
  if (!layers.length) throw new Error('error.traceEmpty');
  const ox = px.worldRect.x, oy = px.worldRect.y;
  const k = px.worldRect.width / px.buf.width;
  const group: GroupNode = createGroup(tr(engine.state.lang, 'trace.groupName', n.name));
  const paths: PathNode[] = layers.map((l, i) => {
    const geometry = {
      fillRule: l.geometry.fillRule,
      subpaths: l.geometry.subpaths.map((sp) => ({
        closed: true,
        points: sp.points.map((p) => ({ ...p, x: ox + p.x * k, y: oy + p.y * k, inX: ox + p.inX * k, inY: oy + p.inY * k, outX: ox + p.outX * k, outY: oy + p.outY * k })),
      })),
    };
    const hex = `#${[l.color.r, l.color.g, l.color.b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
    const node = createPath(geometry, { name: `${tr(engine.state.lang, 'trace.pathName', i + 1)} ${hex}`, fills: [makeFill(solid(l.color))], strokes: [] });
    node.parent = group.id;
    return node;
  });
  group.children = paths.map((p) => p.id);
  // above the source, in its parent; world-space geometry needs a parent without a transform of its own,
  // so a source inside a transformed group gets the new group at the top level instead
  const parent = n.parent && s.doc.nodes[n.parent];
  const plain = parent && parent.type === 'group' && isIdentity(parent.transform) && ancestorsPlain(s.doc.nodes, parent.id);
  const target = plain ? parent.id : s.doc.rootId;
  const index = plain ? (parent as GroupNode).children.indexOf(n.id) + 1 : undefined;
  s.execute('history.generateVector', (doc) => insertSubtree(doc, [group as SceneNode, ...paths], target, index));
  s.setSelection([group.id]);
  return { group: group.id, paths: paths.length, truncated };
}

function ancestorsPlain(nodes: Record<ID, SceneNode>, id: ID): boolean {
  for (let cur: SceneNode | undefined = nodes[id]; cur; cur = cur.parent ? nodes[cur.parent] : undefined) if (!isIdentity(cur.transform)) return false;
  return true;
}
