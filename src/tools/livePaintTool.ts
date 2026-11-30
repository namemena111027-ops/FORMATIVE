import type { Tool, ToolCtx, ToolPointer } from './types';
import type { GroupNode, ID } from '../core/document/types';
import { ancestors, worldMatrix } from '../core/document/tree';
import { apply, invert } from '../core/geometry/matrix';
import { livePaintRegions, livePaintSources, regionIndexAt } from '../core/document/live';
import { paintLiveRegion } from '../app/ops/live';
import { hitTest } from './common';
import { ACCENT, strokeGeometry } from './draw';

/*
 * Live Paint Bucket (VEC-25): click a region of a Live Paint group to fill it
 * with the current fill colour; Alt-click (or a "none" fill) removes the
 * colour. The region under the pointer is outlined while hovering.
 */

let hover: { gid: ID; index: number } | null = null;

const isLivePaint = (ctx: ToolCtx, id: ID | null | undefined): id is ID => {
  const n = id ? ctx.session?.doc.nodes[id] : null;
  return !!n && n.type === 'group' && n.live?.kind === 'livePaint';
};

/** The Live Paint group under the pointer (nested groups included), else a selected one. */
function targetAt(ctx: ToolCtx, e: ToolPointer): ID | null {
  const s = ctx.session!;
  const leaf = hitTest(s, e.world, { deep: true });
  if (leaf) {
    if (isLivePaint(ctx, leaf)) return leaf;
    const up = ancestors(s.doc, leaf).find((a) => isLivePaint(ctx, a));
    if (up) return up;
  }
  return s.selection.find((id) => isLivePaint(ctx, id)) ?? null;
}

function regionUnder(ctx: ToolCtx, gid: ID, e: ToolPointer): number {
  const s = ctx.session!;
  const g = s.doc.nodes[gid] as GroupNode;
  const inv = invert(worldMatrix(s.doc, gid));
  const regions = livePaintRegions(gid, livePaintSources(s.doc, g));
  return inv && regions ? regionIndexAt(regions, apply(inv, e.world)) : -1;
}

export const livePaintTool: Tool = {
  meta: { id: 'livePaint', icon: 'livePaint', shortcut: 'K', workspaces: ['vector', 'hybrid', 'illustration'], maturity: 'beta', requires: 'vector' },
  cursor: (_c, e) => (e?.alt ? 'not-allowed' : 'copy'),
  down(ctx, e) {
    const s = ctx.session;
    if (!s) return;
    const gid = targetAt(ctx, e);
    if (!gid) {
      ctx.engine.toast('info', 'toast.livePaintHint');
      return;
    }
    const color = e.alt ? null : ctx.engine.defaultFill();
    ctx.engine.guard(() => {
      if (!paintLiveRegion(ctx.engine, gid, e.world, color)) ctx.engine.toast('info', 'toast.livePaintOutside');
    });
    ctx.engine.ui.requestRender();
  },
  move(ctx, e) {
    if (!ctx.session) return;
    const gid = targetAt(ctx, e);
    const index = gid ? regionUnder(ctx, gid, e) : -1;
    const next = gid && index >= 0 ? { gid, index } : null;
    if (next?.gid !== hover?.gid || next?.index !== hover?.index) {
      hover = next;
      ctx.engine.ui.requestRender();
    }
  },
  deactivate() {
    hover = null;
  },
  overlay(ctx, g) {
    const s = ctx.session;
    if (!s || !hover || !isLivePaint(ctx, hover.gid)) return;
    const grp = s.doc.nodes[hover.gid] as GroupNode;
    const r = livePaintRegions(hover.gid, livePaintSources(s.doc, grp))?.[hover.index];
    if (r) strokeGeometry(g, s, r.geometry, worldMatrix(s.doc, hover.gid), ACCENT, 2);
  },
};
