import type { Fill, FormativeDocument, GroupNode, ID, LiveGenerator, Paint, PathNode, RGBA, SceneNode, Stroke } from './types';
import type { Rect } from '../geometry/rect';
import { compose, multiply, rotation, translate, IDENTITY, type Mat } from '../geometry/matrix';
import { transformGeometry } from '../geometry/path';
import { matchGeometries, lerpGeometry } from '../geometry/blend';

/**
 * Live Repeat / Blend (VEC-24). A group with `live` set draws its real
 * children (the sources, which stay editable) plus generated nodes:
 *  - repeatGrid / repeatRadial: copies of every source, placed in the group's
 *    local space from the sources' current bounds;
 *  - blend: `steps` interpolated paths between the group's two source paths.
 * `liveView` returns a document in which the group lists those generated
 * nodes as children (ids `<groupId>~<k>~<nodeId>` / `<groupId>~<k>`), so the
 * renderer, bounds and hit-testing treat them as ordinary nodes. The view is
 * cached per document object.
 */
export const LIVE_SEP = '~';
/** generated nodes per live group are capped; the rest is reported, not drawn */
export const MAX_LIVE_NODES = 100_000;

export type LiveStatus = 'ok' | 'blendNeedsTwoPaths' | 'blendSubpaths' | 'truncated' | 'empty';
export interface LiveView {
  doc: FormativeDocument;
  group: GroupNode;
  status: LiveStatus;
  generated: number;
}

const views = new WeakMap<FormativeDocument, Map<ID, LiveView>>();

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const lerpColor = (a: RGBA, b: RGBA, t: number): RGBA => ({ r: lerp(a.r, b.r, t), g: lerp(a.g, b.g, t), b: lerp(a.b, b.b, t), a: lerp(a.a, b.a, t) });
export function lerpPaint(a: Paint, b: Paint, t: number): Paint {
  if (a.type === 'solid' && b.type === 'solid') return { type: 'solid', color: lerpColor(a.color, b.color, t) };
  return structuredClone(t < 0.5 ? a : b);
}

/** Interpolated appearance of a blend step (fills, strokes, opacity). `id` names the k-th fill/stroke. */
export function lerpAppearance(A: PathNode, B: PathNode, t: number, id: (kind: 'f' | 's', i: number) => string): { fills: Fill[]; strokes: Stroke[]; opacity: number } {
  const fills: Fill[] = A.fills.map((f, i) => ({ ...f, id: id('f', i), paint: B.fills[i] ? lerpPaint(f.paint, B.fills[i].paint, t) : structuredClone(f.paint), opacity: lerp(f.opacity, B.fills[i]?.opacity ?? f.opacity, t) }));
  const strokes: Stroke[] = A.strokes.map((st, i) => {
    const o = B.strokes[i];
    return { ...structuredClone(st), id: id('s', i), paint: o ? lerpPaint(st.paint, o.paint, t) : structuredClone(st.paint), width: lerp(st.width, o?.width ?? st.width, t), opacity: lerp(st.opacity, o?.opacity ?? st.opacity, t) };
  });
  return { fills, strokes, opacity: lerp(A.opacity, B.opacity, t) };
}

/** Group-local placement of copy k (k ≥ 1) for a repeat generator around the sources' bounds `tile`. */
export function repeatPlacement(gen: Extract<LiveGenerator, { kind: 'repeatGrid' | 'repeatRadial' }>, tile: Rect, k: number): Mat {
  if (gen.kind === 'repeatGrid') {
    const c = k % gen.cols, r = Math.floor(k / gen.cols);
    return translate(c * (tile.width + gen.gapX), r * (tile.height + gen.gapY));
  }
  const cx = tile.x + tile.width / 2, cy = tile.y + tile.height / 2 + gen.radius;
  const full = Math.abs(Math.abs(gen.angle) - 360) < 1e-9;
  const step = ((gen.angle * Math.PI) / 180) / (full ? gen.count : Math.max(1, gen.count - 1));
  return compose(translate(cx, cy), rotation(step * k), translate(-cx, -cy));
}

export function repeatTotal(gen: LiveGenerator): number {
  return gen.kind === 'repeatGrid' ? gen.cols * gen.rows : gen.kind === 'repeatRadial' ? gen.count : gen.steps + 2;
}

function subtree(doc: FormativeDocument, id: ID, out: SceneNode[]): void {
  const n = doc.nodes[id];
  if (!n) return;
  out.push(n);
  if (n.type === 'group') for (const c of n.children) subtree(doc, c, out);
}

/**
 * View of a live group with its generated nodes. `tile` gives the sources'
 * combined geometric bounds in the group's local space (only called on a
 * cache miss). Returns null for an ordinary group.
 */
export function liveView(doc: FormativeDocument, g: GroupNode, tile: () => Rect | null): LiveView | null {
  const gen = g.live;
  if (!gen) return null;
  let perDoc = views.get(doc);
  if (!perDoc) views.set(doc, (perDoc = new Map()));
  const hit = perDoc.get(g.id);
  if (hit) return hit;
  const nodes: Record<ID, SceneNode> = { ...doc.nodes };
  const children = g.children.filter((c) => doc.nodes[c]);
  let status: LiveStatus = 'ok';
  let generated = 0;
  let list: ID[] = children.slice();

  if (gen.kind === 'blend') {
    const src = children.map((c) => doc.nodes[c]);
    if (src.length !== 2 || src.some((n) => n.type !== 'path')) status = 'blendNeedsTwoPaths';
    else {
      const [A, B] = src as PathNode[];
      const pairs = matchGeometries(transformGeometry(A.geometry, A.transform), transformGeometry(B.geometry, B.transform));
      if (!pairs) status = 'blendSubpaths';
      else {
        const steps: ID[] = [];
        // a step keeps its id when the step count changes, so its revision must
        // change with everything it depends on (render caches compare id:rev)
        const stepRev = (((g.rev * 31 + A.rev) * 31 + B.rev) * 31 + gen.steps) % 2147483647;
        for (let k = 1; k <= gen.steps; k++) {
          const t = k / (gen.steps + 1);
          const id = `${g.id}${LIVE_SEP}${k}`;
          const look = lerpAppearance(A, B, t, (kind, i) => `${id}${LIVE_SEP}${kind}${i}`);
          nodes[id] = { ...A, id, parent: g.id, name: `${A.name} ↔ ${B.name} ${k}`, transform: IDENTITY, geometry: lerpGeometry(pairs, t, A.geometry.fillRule), shape: null, ...look, clipped: false, mask: null, vectorMask: null, rev: stepRev };
          steps.push(id);
        }
        generated = steps.length;
        list = [A.id, ...steps, B.id];
      }
    }
  } else {
    const r = tile();
    if (!r || !children.length) status = 'empty';
    else {
      const perCopy: SceneNode[][] = children.map((c) => {
        const out: SceneNode[] = [];
        subtree(doc, c, out);
        return out;
      });
      const size = perCopy.reduce((a, l) => a + l.length, 0);
      const total = repeatTotal(gen);
      for (let k = 1; k < total; k++) {
        if (generated + size > MAX_LIVE_NODES) {
          status = 'truncated';
          break;
        }
        const place = repeatPlacement(gen, r, k);
        const pre = (id: ID) => `${g.id}${LIVE_SEP}${k}${LIVE_SEP}${id}`;
        children.forEach((c, i) => {
          for (const n of perCopy[i]) {
            const copy: SceneNode = n.type === 'group' ? { ...n, id: pre(n.id), children: n.children.map(pre) } : { ...n, id: pre(n.id) };
            copy.parent = n.id === c ? g.id : pre(n.parent ?? g.id);
            if (n.id === c) copy.transform = multiply(place, n.transform);
            nodes[copy.id] = copy;
            generated++;
          }
          list.push(pre(c));
        });
      }
    }
  }
  const group: GroupNode = { ...g, live: null, children: list };
  nodes[g.id] = group;
  const v: LiveView = { doc: { ...doc, nodes }, group, status, generated };
  perDoc.set(g.id, v);
  return v;
}

/** Is this id one of the nodes a live group generates (not stored in the document)? */
export function isGenerated(id: ID): boolean {
  return id.includes(LIVE_SEP);
}
