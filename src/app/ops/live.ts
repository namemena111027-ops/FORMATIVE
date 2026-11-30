import type { EditorEngine } from '../engine';
import type { FormativeDocument, GroupNode, ID, LiveGenerator, PathNode, SceneNode } from '../../core/document/types';
import { cloneSubtrees, groupNodes, sortByRenderOrder, topLevelOnly, updateNode, ungroup, nextRev } from '../../core/document/tree';
import { LIVE_SEP, livePaintRegions, livePaintSources, regionIndexAt } from '../../core/document/live';
import { interiorPoint } from '../../core/geometry/polyclip';
import { apply, invert } from '../../core/geometry/matrix';
import type { LivePaintFill, RGBA } from '../../core/document/types';
import { matchGeometries } from '../../core/geometry/blend';
import { transformGeometry } from '../../core/geometry/path';
import { worldMatrix } from '../../core/document/tree';
import { liveViewOf } from '../../engine/render/bounds';
import type { Measurer } from '../../engine/text/layout';

/*
 * Live Repeat / Blend (VEC-24): the selection is grouped and the group gets a
 * generator. The sources stay ordinary, editable objects inside the group;
 * copies / steps follow every edit. Expand turns the result into ordinary
 * objects, Release keeps only the sources.
 */

export function validGenerator(gen: LiveGenerator): boolean {
  switch (gen.kind) {
    case 'repeatGrid':
      return Number.isInteger(gen.cols) && Number.isInteger(gen.rows) && gen.cols >= 1 && gen.rows >= 1 && gen.cols <= 100 && gen.rows <= 100 && gen.cols * gen.rows >= 2 && gen.cols * gen.rows <= 2500 && Number.isFinite(gen.gapX) && Number.isFinite(gen.gapY) && Math.abs(gen.gapX) <= 1e5 && Math.abs(gen.gapY) <= 1e5;
    case 'repeatRadial':
      return Number.isInteger(gen.count) && gen.count >= 2 && gen.count <= 360 && Number.isFinite(gen.radius) && Math.abs(gen.radius) <= 1e5 && Number.isFinite(gen.angle) && Math.abs(gen.angle) <= 360;
    case 'blend':
      return Number.isInteger(gen.steps) && gen.steps >= 1 && gen.steps <= 200;
    case 'livePaint':
      return gen.fills.length <= 10_000 && gen.fills.every((f) => Number.isFinite(f.x) && Number.isFinite(f.y));
  }
}

const NAMES: Record<LiveGenerator['kind'], string> = { repeatGrid: 'Repeat', repeatRadial: 'Radial Repeat', blend: 'Blend', livePaint: 'Live Paint' };

/** Group the selection under a live generator. */
export function makeLive(engine: EditorEngine, gen: LiveGenerator): ID {
  const s = engine.requireActive();
  if (!validGenerator(gen)) throw new Error(gen.kind === 'blend' ? 'error.blendSteps' : 'error.repeatCount');
  const ids = sortByRenderOrder(s.doc, topLevelOnly(s.doc, engine.editableSelection()));
  if (!ids.length) throw new Error('error.nothingSelected');
  if (gen.kind === 'blend') {
    const paths = ids.map((id) => s.doc.nodes[id]).filter((n): n is PathNode => n?.type === 'path');
    if (paths.length !== 2 || ids.length !== 2) throw new Error('error.blendNeedsTwoPaths');
    if (!matchGeometries(transformGeometry(paths[0].geometry, worldMatrix(s.doc, paths[0].id)), transformGeometry(paths[1].geometry, worldMatrix(s.doc, paths[1].id)))) throw new Error('error.blendSubpaths');
  }
  let gid = '';
  s.execute(gen.kind === 'blend' ? 'history.blend' : 'history.repeat', (doc) => {
    const g = groupNodes(doc, ids, NAMES[gen.kind]);
    gid = g.groupId;
    return updateNode<GroupNode>(g.doc, gid, { live: gen });
  });
  s.setSelection([gid]);
  return gid;
}

/** Change a live group's parameters (consecutive edits of one field merge into one undo step). */
export function setLive(engine: EditorEngine, gid: ID, gen: LiveGenerator): void {
  const s = engine.requireActive();
  const g = s.doc.nodes[gid];
  if (!g || g.type !== 'group' || !g.live) throw new Error('error.notLive');
  if (g.live.kind !== gen.kind || !validGenerator(gen)) throw new Error(gen.kind === 'blend' ? 'error.blendSteps' : 'error.repeatCount');
  s.execute('history.liveParams', (doc) => updateNode<GroupNode>(doc, gid, { live: gen }), `live:${gid}`);
}

/** A live group → an ordinary group holding the sources and real copies of every generated node (same look). */
export function expandLiveGroup(doc: FormativeDocument, gid: ID, m: Measurer): FormativeDocument {
  const g = doc.nodes[gid];
  if (!g || g.type !== 'group' || !g.live) return doc;
  const v = liveViewOf(doc, g, m);
  if (!v) return doc;
  const generated = v.group.children.filter((c) => c.startsWith(gid + LIVE_SEP));
  const { roots, idMap } = cloneSubtrees(v.doc, generated);
  const nodes: Record<ID, SceneNode> = { ...doc.nodes };
  for (const list of roots) {
    list[0].parent = gid;
    for (const n of list) nodes[n.id] = n;
  }
  // sources the view draws differently (Live Paint draws them without fills) keep that look
  for (const c of v.group.children) if (!idMap.has(c) && v.doc.nodes[c] && v.doc.nodes[c] !== doc.nodes[c]) nodes[c] = { ...v.doc.nodes[c], rev: nextRev(v.doc.nodes[c].rev) };
  nodes[gid] = { ...g, live: null, children: v.group.children.map((c) => idMap.get(c) ?? c), rev: nextRev(g.rev) };
  return { ...doc, nodes };
}

function selectedLive(engine: EditorEngine): ID[] {
  const s = engine.requireActive();
  const ids = engine.editableSelection().filter((id) => {
    const n = s.doc.nodes[id];
    return n?.type === 'group' && !!n.live;
  });
  if (!ids.length) throw new Error('error.notLive');
  return ids;
}

export function expandLive(engine: EditorEngine): void {
  const s = engine.requireActive();
  const ids = selectedLive(engine);
  s.execute('history.liveExpand', (doc) => ids.reduce((d, id) => expandLiveGroup(d, id, s.res.measurer), doc));
}

export function releaseLive(engine: EditorEngine): void {
  const s = engine.requireActive();
  const ids = selectedLive(engine);
  s.execute('history.liveRelease', (doc) => ids.reduce((d, id) => updateNode<GroupNode>(d, id, { live: null }), doc));
}

/** Ungroup that keeps what is visible: live groups are expanded first. */
export function ungroupKeepingLive(doc: FormativeDocument, gid: ID, m: Measurer): { doc: FormativeDocument; childIds: ID[] } {
  return ungroup(expandLiveGroup(doc, gid, m), gid);
}

// ── Live Paint ─────────────────────────────────────────────────────────────

/**
 * Selected closed paths → a Live Paint group. Each region starts with the
 * solid fill of the front-most source covering it, so the artwork looks the
 * same; from then on regions are painted with the Live Paint Bucket.
 */
export function makeLivePaint(engine: EditorEngine): ID {
  const s = engine.requireActive();
  const ids = sortByRenderOrder(s.doc, topLevelOnly(s.doc, engine.editableSelection()));
  const closed = ids.filter((id) => {
    const n = s.doc.nodes[id];
    return n?.type === 'path' && n.geometry.subpaths.some((sp) => sp.closed);
  });
  if (!closed.length || closed.length !== ids.length) throw new Error('error.livePaintNeedsPaths');
  let gid = '';
  s.execute('history.livePaintMake', (doc) => {
    const g = groupNodes(doc, ids, NAMES.livePaint);
    gid = g.groupId;
    const grp = g.doc.nodes[gid] as GroupNode;
    const src = livePaintSources(g.doc, grp);
    const regions = livePaintRegions(gid, src);
    if (!regions) throw new Error('error.livePaintFailed');
    const fills: LivePaintFill[] = [];
    for (const r of regions) {
      const p = interiorPoint(r.polygon);
      const top = src[r.sources[r.sources.length - 1]];
      const f = top?.fills.find((x) => x.enabled);
      if (!p || !f || f.paint.type !== 'solid') continue;
      fills.push({ x: p.x, y: p.y, color: { ...f.paint.color, a: f.paint.color.a * f.opacity } });
    }
    return updateNode<GroupNode>(g.doc, gid, { live: { kind: 'livePaint', fills } });
  });
  s.setSelection([gid]);
  return gid;
}

/**
 * Paint (or with `color` null, unpaint) the region of a Live Paint group under
 * a world point. Returns false when the point is in no region.
 */
export function paintLiveRegion(engine: EditorEngine, gid: ID, world: { x: number; y: number }, color: RGBA | null): boolean {
  const s = engine.requireActive();
  const g = s.doc.nodes[gid];
  if (!g || g.type !== 'group' || g.live?.kind !== 'livePaint') throw new Error('error.notLive');
  const inv = invert(worldMatrix(s.doc, gid));
  if (!inv) return false;
  const p = apply(inv, world);
  const regions = livePaintRegions(gid, livePaintSources(s.doc, g));
  if (!regions) return false;
  const i = regionIndexAt(regions, p);
  if (i < 0) return false;
  // drop every earlier colour for this region, then add the new one
  const kept = g.live.fills.filter((f) => regionIndexAt(regions, f) !== i);
  if (!color && kept.length === g.live.fills.length) return true;
  const fills = color ? [...kept, { x: p.x, y: p.y, color }] : kept;
  s.execute(color ? 'history.livePaint' : 'history.livePaintClear', (doc) => updateNode<GroupNode>(doc, gid, { live: { kind: 'livePaint', fills } }));
  return true;
}
