import type { Tool, ToolCtx, ToolPointer } from './types';
import type { DocSession } from '../app/session';
import type { FormativeDocument, Guide, ID } from '../core/document/types';
import { transformWorld } from '../core/document/styleScale';
import { scaleCornersOn, scaleStylesOn } from '../app/ops/transform';
import { type Mat, apply, compose, invert, multiply, translate, rotation, scaling, about } from '../core/geometry/matrix';
import { rectCorners, rectFromPoints, type Rect } from '../core/geometry/rect';
import type { Vec2 } from '../core/geometry/vec';
import { worldMatrix, cloneSubtrees, insertSubtree, isEffectivelyLocked, isAncestor } from '../core/document/tree';
import { hitTest, keyStep, nodesInRect, selectionFrame, topLevelInScope, worldRectOfFrame } from './common';
import { snapRect, clearSnap } from './snap';
import { ACCENT, drawDashedRect, drawSquareHandle, frameScreenCorners, label, screenPoly, strokeGeometry } from './draw';
import { TOL } from '../core/geometry/tolerance';
import { cloneRasterResources } from '../app/ops/resources';
import { enterIsolation, exitIsolation, isolationScope } from '../app/ops/isolation';
import { beginTextEdit } from '../app/ops/text';
import { chosenGuide, deleteGuide, guidesEditable, movedGuide, nudgeGuide, replaceGuide } from '../app/ops/guides';
import { guideAt } from './guides';
import { cornerWidgetAt, cycleCornerType, dragRadius, drawCornerWidgets, radiusAt } from './liveCorners';

type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'rot';

type State =
  | { kind: 'idle' }
  | { kind: 'pending'; start: ToolPointer; hit: ID | null; alt: boolean; click?: () => void; deep: boolean }
  | { kind: 'marquee'; a: Vec2; b: Vec2; add: boolean; deep: boolean }
  | { kind: 'move'; start: Vec2; orig: Map<ID, Mat>; bounds: Rect; dup: boolean; delta?: Vec2 }
  | { kind: 'scale'; handle: Handle; frame: { local: Rect; matrix: Mat }; orig: Map<ID, Mat>; base: FormativeDocument; fixed: Vec2; moving: Vec2; fixedUV: [number, number]; last?: { sx: number; sy: number; centre: boolean } }
  | { kind: 'rotate'; center: Vec2; startAngle: number; orig: Map<ID, Mat>; angle: number }
  /** a guide chosen on the canvas: a drag moves it, dropping it on a ruler deletes it */
  | { kind: 'guide'; orig: Guide; start: ToolPointer; started: boolean }
  /** a live corner widget of a selected rectangle: a drag sets the radius, Alt-click the corner type */
  | { kind: 'corner'; id: ID; index: number; start: ToolPointer; started: boolean; alt: boolean };

const HANDLES: Array<{ h: Handle; u: number; v: number }> = [
  { h: 'nw', u: 0, v: 0 }, { h: 'n', u: 0.5, v: 0 }, { h: 'ne', u: 1, v: 0 }, { h: 'e', u: 1, v: 0.5 },
  { h: 'se', u: 1, v: 1 }, { h: 's', u: 0.5, v: 1 }, { h: 'sw', u: 0, v: 1 }, { h: 'w', u: 0, v: 0.5 },
];

const CURSORS: Record<Handle, string> = { nw: 'nwse-resize', se: 'nwse-resize', ne: 'nesw-resize', sw: 'nesw-resize', n: 'ns-resize', s: 'ns-resize', e: 'ew-resize', w: 'ew-resize', rot: 'grab' };

let state: State = { kind: 'idle' };
let hover: ID | null = null;
let hoverHandle: Handle | null = null;
let hoverGuide: ID | null = null;
let hoverCorner = -1;
/** the guide under the pointer (drawn highlighted by the viewport) */
export const selectHoverGuide = (): ID | null => hoverGuide;

/** a guide under the pointer where there is no object (guides shown and not locked) */
function guideUnder(ctx: ToolCtx, s: DocSession, e: ToolPointer): Guide | null {
  if (!guidesEditable(ctx.engine) || hitTest(s, e.world, { deep: true })) return null;
  return guideAt(s, e.screen);
}

function localPoint(r: Rect, u: number, v: number): Vec2 {
  return { x: r.x + r.width * u, y: r.y + r.height * v };
}

function handleAt(s: DocSession, e: ToolPointer): Handle | null {
  const f = selectionFrame(s);
  if (!f || !s.selection.length) return null;
  const v = multiply(s.viewMatrix(), f.matrix);
  for (const h of HANDLES) {
    const p = apply(v, localPoint(f.local, h.u, h.v));
    if (Math.abs(p.x - e.screen.x) <= 6 && Math.abs(p.y - e.screen.y) <= 6) return h.h;
  }
  // rotation zone just outside the corners
  const corners = frameScreenCorners(s, f.local, f.matrix);
  for (const c of corners) {
    const d = Math.hypot(c.x - e.screen.x, c.y - e.screen.y);
    if (d > 6 && d < 22) {
      const inv = invert(v);
      const lp = inv ? apply(inv, e.screen) : { x: 0, y: 0 };
      const inside = lp.x > f.local.x && lp.x < f.local.x + f.local.width && lp.y > f.local.y && lp.y < f.local.y + f.local.height;
      if (!inside) return 'rot';
    }
  }
  return null;
}

function origMatrices(s: DocSession, ids: ID[]): Map<ID, Mat> {
  return new Map(ids.map((id) => [id, worldMatrix(s.doc, id)]));
}

/**
 * Apply a world-space delta transform D to nodes given their original world
 * matrices; with "Scale Strokes & Effects" off (and the document before the
 * gesture as `base`) their strokes and effects keep their size on the page.
 */
function applyDelta(s: DocSession, orig: Map<ID, Mat>, D: Mat, base?: FormativeDocument, scaleStyles = true, scaleCorners = true): void {
  s.update((doc) => transformWorld(doc, base ?? doc, orig, D, scaleStyles || !base, scaleCorners || !base));
}

function scope(s: DocSession): ID {
  // entering a group: selected nodes that share a parent inside the isolated group (or the document) define the scope
  const base = isolationScope(s);
  const first = s.selection[0];
  const p = first ? s.doc.nodes[first]?.parent : null;
  return p && (p === base || isAncestor(s.doc, base, p)) && s.selection.every((id) => s.doc.nodes[id]?.parent === p) ? p : base;
}

/**
 * What a press picks: sets the selection and returns the object under the
 * pointer (null: none), and optionally what a click (a press without a drag)
 * does on release.
 */
type Pick = (s: DocSession, e: ToolPointer) => { hit: ID | null; click?: () => void };

/** Selection tool: the top-level object in the current scope (Ctrl / ⌘: the object itself); Shift adds or removes */
const pickForSelect: Pick = (s, e) => {
  const sc = scope(s);
  const raw = hitTest(s, e.world, { deep: e.mod });
  let hit = raw ? (e.mod ? raw : topLevelInScope(s.doc, raw, sc)) : null;
  if (!hit) hit = hitTest(s, e.world, { deep: false });
  if (hit) {
    if (e.shift) s.setSelection(s.selection.includes(hit) ? s.selection.filter((x) => x !== hit) : [...s.selection, hit]);
    else if (!s.selection.includes(hit)) s.setSelection([hit]);
    else if (s.selection.length > 1 && !e.alt && !e.mod) {
      // Illustrator: a click (not a drag) on an object of a multiple selection makes it the key
      // object for Align; clicking the key object again cancels it
      const id = hit;
      return {
        hit,
        click: () => {
          s.keyObject = s.validKeyObject() === id ? null : id;
          s.touch();
        },
      };
    }
  } else if (!e.shift) s.setSelection([]);
  return { hit };
};

/**
 * Group Selection tool (Illustrator): a click picks the object itself, even
 * inside groups; clicking it again selects its group, then that group's
 * group, one level per click, up to the top level of the current scope.
 * Shift-click adds an object. Dragging moves what is selected.
 */
export const pickForGroupSelect: Pick = (s, e) => {
  const raw = hitTest(s, e.world, { deep: true });
  if (!raw) {
    if (!e.shift) s.setSelection([]);
    return { hit: null };
  }
  const sc = isolationScope(s);
  const chain: ID[] = [];
  for (let id: ID | null = raw; id && id !== sc && id !== s.doc.rootId; id = s.doc.nodes[id]?.parent ?? null) chain.push(id);
  let top = -1;
  chain.forEach((id, i) => s.selection.includes(id) && (top = i));
  if (top < 0) {
    s.setSelection(e.shift ? [...s.selection, chain[0]] : [chain[0]]);
    return { hit: chain[0] };
  }
  // already selected: a drag moves it; a click goes one group up
  return {
    hit: chain[top],
    click: () => {
      const next = chain[Math.min(top + 1, chain.length - 1)];
      s.setSelection([...s.selection.filter((id) => !chain.includes(id)), next]);
    },
  };
};

function pressDown(ctx: ToolCtx, e: ToolPointer, pick?: Pick): void {
  const s = ctx.session;
  if (!s || e.button !== 0) return;
  // a live corner widget of the selected rectangle comes before the frame's handles
  const corner = ctx.engine.state.tool === 'select' ? cornerWidgetAt(ctx, s, e) : -1;
  if (corner >= 0) {
    state = { kind: 'corner', id: ctx.engine.editableSelection()[0], index: corner, start: e, started: false, alt: e.alt };
    return;
  }
  const handle = handleAt(s, e);
  if (handle && ctx.engine.editableSelection().length) {
    const ids = ctx.engine.editableSelection();
    const f = selectionFrame(s, ids)!;
    s.begin(handle === 'rot' ? 'history.rotate' : 'history.scale');
    if (handle === 'rot') {
      const wr = worldRectOfFrame(f);
      const center = apply(f.matrix, localPoint(f.local, 0.5, 0.5));
      void wr;
      state = { kind: 'rotate', center, startAngle: Math.atan2(e.world.y - center.y, e.world.x - center.x), orig: origMatrices(s, ids), angle: 0 };
    } else {
      const hd = HANDLES.find((x) => x.h === handle)!;
      const opp = HANDLES.find((x) => x.u === 1 - hd.u && x.v === 1 - hd.v)!;
      state = { kind: 'scale', handle, frame: f, orig: origMatrices(s, ids), base: s.doc, fixed: localPoint(f.local, opp.u, opp.v), moving: localPoint(f.local, hd.u, hd.v), fixedUV: [opp.u, opp.v] };
    }
    return;
  }
  // a guide (where no object is): choose it; a drag moves it
  const guide = guideUnder(ctx, s, e);
  if (guide) {
    s.setSelection([]);
    s.selectedGuide = guide.id;
    s.touch();
    state = { kind: 'guide', orig: guide, start: e, started: false };
    ctx.engine.ui.requestRender();
    return;
  }
  const { hit, click } = (pick ?? pickForSelect)(s, e);
  state = { kind: 'pending', start: e, hit: hit && s.selection.includes(hit) ? hit : null, alt: e.alt, click, deep: pick === pickForGroupSelect };
}

export const selectTool: Tool = {
  meta: { id: 'select', icon: 'select', shortcut: 'V', workspaces: 'all', maturity: 'stable' },
  cursor(_ctx, e) {
    if (state.kind === 'move') return 'move';
    if (state.kind === 'rotate') return 'grabbing';
    if (state.kind === 'corner' || hoverCorner >= 0) return 'pointer';
    if (hoverHandle) return CURSORS[hoverHandle];
    if (state.kind === 'guide' || (hoverGuide && !hover)) return 'move';
    if (e?.alt && hover) return 'copy';
    return 'default';
  },
  move(ctx, e) {
    const s = ctx.session;
    if (!s) return;
    if (!e.buttons) {
      hoverCorner = ctx.engine.state.tool === 'select' ? cornerWidgetAt(ctx, s, e) : -1;
      hoverHandle = hoverCorner >= 0 ? null : handleAt(s, e);
      const h = hitTest(s, e.world, { deep: e.mod });
      hover = h ? (e.mod ? h : topLevelInScope(s.doc, h, scope(s))) : null;
      hoverGuide = !hoverHandle && !h ? guideUnder(ctx, s, e)?.id ?? null : null;
      ctx.engine.ui.requestRender();
      return;
    }
    switch (state.kind) {
      case 'corner': {
        const st = state;
        if (!st.started) {
          if (st.alt || Math.hypot(e.screen.x - st.start.screen.x, e.screen.y - st.start.screen.y) < 3) return;
          st.started = true;
          s.begin('history.cornerRadius');
        }
        dragRadius(s, st.id, radiusAt(s, st.id, st.index, e.world));
        ctx.engine.ui.requestRender();
        return;
      }
      case 'guide': {
        const st = state;
        if (!st.started) {
          if (Math.hypot(e.screen.x - st.start.screen.x, e.screen.y - st.start.screen.y) < 3) return;
          st.started = true;
          s.begin('history.moveGuide');
        }
        let dx = e.world.x - st.start.world.x;
        let dy = e.world.y - st.start.world.y;
        if (e.shift) {
          if (Math.abs(dx) > Math.abs(dy)) dy = 0;
          else dx = 0;
        }
        s.update((doc) => replaceGuide(doc, movedGuide(st.orig, dx, dy)));
        ctx.engine.ui.requestRender();
        return;
      }
      case 'pending': {
        const d = Math.hypot(e.screen.x - state.start.screen.x, e.screen.y - state.start.screen.y);
        if (d < 3) return;
        const hit = state.hit;
        if (hit && !isEffectivelyLocked(s.doc, hit)) {
          if (!s.selection.includes(hit)) s.setSelection([hit]);
          let ids = ctx.engine.editableSelection();
          if (!ids.length) {
            state = { kind: 'idle' };
            return;
          }
          s.begin(state.alt ? 'history.duplicate' : 'history.move');
          if (state.alt) {
            // Alt-drag duplicates and moves the copies
            const { roots } = cloneSubtrees(s.doc, ids);
            const newIds: ID[] = [];
            s.update((doc) => {
              let d = doc;
              roots.forEach((list, i) => {
                const src = d.nodes[ids[i]];
                const parent = src.parent ?? d.rootId;
                const pnode = d.nodes[parent];
                const idx = pnode.type === 'group' ? pnode.children.indexOf(src.id) + 1 : undefined;
                d = cloneRasterResources(s, d, list);
                d = insertSubtree(d, list, parent, idx);
                newIds.push(list[0].id);
              });
              return d;
            });
            s.selection = newIds;
            ids = newIds;
          }
          const f = selectionFrame(s, ids)!;
          state = { kind: 'move', start: state.start.world, orig: origMatrices(s, ids), bounds: worldRectOfFrame(f), dup: state.alt };
        } else {
          state = { kind: 'marquee', a: state.start.world, b: e.world, add: state.start.shift, deep: state.deep };
        }
        ctx.engine.ui.requestRender();
        return;
      }
      case 'marquee':
        state.b = e.world;
        ctx.engine.ui.requestRender();
        return;
      case 'move': {
        let dx = e.world.x - state.start.x;
        let dy = e.world.y - state.start.y;
        if (e.shift) {
          if (Math.abs(dx) > Math.abs(dy)) dy = 0;
          else dx = 0;
        }
        const moved = { ...state.bounds, x: state.bounds.x + dx, y: state.bounds.y + dy };
        const sn = snapRect(ctx.engine, s, moved, [...state.orig.keys()]);
        state.delta = { x: dx + sn.dx, y: dy + sn.dy };
        applyDelta(s, state.orig, translate(dx + sn.dx, dy + sn.dy));
        return;
      }
      case 'scale': {
        const f = state.frame;
        const inv = invert(f.matrix);
        if (!inv) return;
        const lp = apply(inv, e.world);
        const fixed = e.alt ? localPoint(f.local, 0.5, 0.5) : state.fixed;
        const h = state.handle;
        const dxL = state.moving.x - fixed.x;
        const dyL = state.moving.y - fixed.y;
        let sx = h === 'n' || h === 's' ? 1 : Math.abs(dxL) > 1e-9 ? (lp.x - fixed.x) / dxL : 1;
        let sy = h === 'e' || h === 'w' ? 1 : Math.abs(dyL) > 1e-9 ? (lp.y - fixed.y) / dyL : 1;
        if (e.alt) {
          sx = h === 'n' || h === 's' ? 1 : Math.abs(dxL) > 1e-9 ? (lp.x - fixed.x) / (state.moving.x - fixed.x) : 1;
          sy = h === 'e' || h === 'w' ? 1 : Math.abs(dyL) > 1e-9 ? (lp.y - fixed.y) / (state.moving.y - fixed.y) : 1;
        }
        if (e.shift) {
          const k = h === 'n' || h === 's' ? sy : h === 'e' || h === 'w' ? sx : Math.abs(sx) > Math.abs(sy) ? sx : sy;
          sx = Math.sign(sx || 1) * Math.abs(k);
          sy = Math.sign(sy || 1) * Math.abs(k);
        }
        // never collapse to zero (degenerate matrices are rejected, §84.4)
        const minS = 1e-4;
        if (Math.abs(sx) < minS) sx = sx < 0 ? -minS : minS;
        if (Math.abs(sy) < minS) sy = sy < 0 ? -minS : minS;
        const D = compose(f.matrix, translate(fixed.x, fixed.y), scaling(sx, sy), translate(-fixed.x, -fixed.y), inv);
        state.last = { sx, sy, centre: !!e.alt };
        applyDelta(s, state.orig, D, state.base, scaleStylesOn(ctx.engine), scaleCornersOn(ctx.engine));
        return;
      }
      case 'rotate': {
        let a = Math.atan2(e.world.y - state.center.y, e.world.x - state.center.x) - state.startAngle;
        if (e.shift) a = Math.round(a / (Math.PI / 12)) * (Math.PI / 12);
        state.angle = a;
        applyDelta(s, state.orig, about(rotation(a), state.center));
        return;
      }
    }
  },
  down(ctx, e) {
    pressDown(ctx, e);
  },
  up(ctx, e) {
    const s = ctx.session;
    clearSnap();
    if (!s) return;
    switch (state.kind) {
      case 'corner': {
        const st = state;
        ctx.engine.guard(() => {
          if (st.started) s.commit();
          else if (st.alt) cycleCornerType(s, st.id, st.index);
        });
        break;
      }
      case 'guide': {
        const st = state;
        // dropped on a ruler (or anywhere left of / above the canvas): the guide is deleted
        if (st.started)
          ctx.engine.guard(() => {
            if (e.screen.x < 0 || e.screen.y < 0) {
              s.cancel();
              deleteGuide(ctx.engine, st.orig.id);
            } else s.commit();
          });
        break;
      }
      case 'pending':
        // Alt-click on a selected object selects the object beneath it (overlap cycling)
        if (state.click) state.click();
        else if (state.alt && state.hit) {
          const below = hitTest(s, e.world, { below: state.hit });
          if (below) s.setSelection([below]);
        }
        break;
      case 'marquee': {
        const r = rectFromPoints(state.a, state.b);
        const ids = nodesInRect(s, r, 'intersect', undefined, state.deep);
        s.setSelection(state.add ? Array.from(new Set([...s.selection, ...ids])) : ids);
        break;
      }
      case 'move':
      case 'scale':
      case 'rotate': {
        const st = state;
        ctx.engine.guard(() => {
          s.commit();
          // remember it for Object ▸ Transform ▸ Transform Again
          if (st.kind === 'move' && st.delta && (st.delta.x || st.delta.y)) ctx.engine.lastTransform = { kind: 'world', D: translate(st.delta.x, st.delta.y), copy: st.dup, label: 'history.move' };
          if (st.kind === 'scale' && st.last) ctx.engine.lastTransform = { kind: 'frame', L: scaling(st.last.sx, st.last.sy), u: st.last.centre ? 0.5 : st.fixedUV[0], v: st.last.centre ? 0.5 : st.fixedUV[1], copy: false, label: 'history.scale' };
          if (st.kind === 'rotate' && st.angle) ctx.engine.lastTransform = { kind: 'about', L: rotation(st.angle), u: 0.5, v: 0.5, copy: false, label: 'history.rotate' };
        });
        break;
      }
    }
    state = { kind: 'idle' };
    ctx.engine.ui.requestRender();
  },
  dblclick(ctx, e) {
    const s = ctx.session;
    if (!s) return;
    const deep = hitTest(s, e.world, { deep: true });
    if (!deep) {
      // double-click on empty canvas leaves isolation mode one level
      if (s.isolated) exitIsolation(ctx.engine, 'up');
      return;
    }
    const n = s.doc.nodes[deep];
    if (n.type === 'text') {
      beginTextEdit(ctx.engine, deep, e.world);
      return;
    }
    const top = topLevelInScope(s.doc, deep, scope(s));
    if (top !== deep && s.doc.nodes[top]?.type === 'group' && !isEffectivelyLocked(s.doc, top)) {
      // isolate the group and select the next level down under the cursor
      ctx.engine.guard(() => enterIsolation(ctx.engine, top, [topLevelInScope(s.doc, deep, top)]));
      return;
    }
    if (n.type === 'path') {
      s.setSelection([deep]);
      ctx.engine.setTool('direct');
    }
  },
  key(ctx, e) {
    const s = ctx.session;
    if (!s) return false;
    const step = keyStep(ctx.engine, e.shiftKey);
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    // arrow keys move a chosen guide (when no object is selected)
    const guide = !s.selection.length && d ? chosenGuide(ctx.engine, s) : null;
    if (guide && d) {
      ctx.engine.guard(() => nudgeGuide(ctx.engine, guide.id, d[0], d[1]));
      return true;
    }
    if (!s.selection.length || !d) return false;
    const ids = ctx.engine.editableSelection();
    if (!ids.length) return true;
    ctx.engine.guard(() => {
      s.begin('history.nudge', 'nudge');
      applyDelta(s, origMatrices(s, ids), translate(d[0], d[1]));
      s.commit();
      ctx.engine.lastTransform = { kind: 'world', D: translate(d[0], d[1]), copy: false, label: 'history.move' };
    });
    return true;
  },
  cancel(ctx) {
    const s = ctx.session;
    if (s && s.inTransaction && (state.kind === 'move' || state.kind === 'scale' || state.kind === 'rotate' || (state.kind === 'guide' && state.started) || (state.kind === 'corner' && state.started))) s.cancel();
    state = { kind: 'idle' };
    clearSnap();
  },
  deactivate(ctx) {
    selectTool.cancel!(ctx);
    hover = null;
    hoverHandle = null;
    hoverGuide = null;
    hoverCorner = -1;
  },
  overlay(ctx, g) {
    const s = ctx.session;
    if (!s) return;
    if (hover && !s.selection.includes(hover) && state.kind === 'idle') {
      const n = s.doc.nodes[hover];
      if (n?.type === 'path') strokeGeometry(g, s, n.geometry, worldMatrix(s.doc, hover), ACCENT, 1.5);
      else {
        const f = selectionFrame(s, [hover]);
        if (f) {
          screenPoly(g, frameScreenCorners(s, f.local, f.matrix));
          g.strokeStyle = ACCENT;
          g.lineWidth = 1;
          g.stroke();
        }
      }
    }
    if (state.kind === 'marquee') drawDashedRect(g, s.worldToScreen(state.a), s.worldToScreen(state.b));
    drawSelectionFrame(ctx, g);
    if ((state.kind === 'idle' || state.kind === 'corner') && ctx.engine.state.tool === 'select') drawCornerWidgets(ctx, s, g, state.kind === 'corner' ? state.index : -1, hoverCorner);
    if (state.kind === 'rotate') {
      const p = s.worldToScreen(state.center);
      label(g, `${((state.angle * 180) / Math.PI).toFixed(1)}°`, { x: p.x + 12, y: p.y + 12 });
    }
  },
};

/** Group Selection (Illustrator, under Direct Selection): objects inside groups, then their groups one click at a time. */
export const groupSelectTool: Tool = {
  ...selectTool,
  meta: { id: 'groupSelect', icon: 'groupSelect', group: 'direct', workspaces: ['vector', 'hybrid', 'essentials', 'illustration', 'typography'], maturity: 'stable' },
  move(ctx, e) {
    const s = ctx.session;
    if (s && !e.buttons) {
      hoverHandle = handleAt(s, e);
      hover = hitTest(s, e.world, { deep: true });
      ctx.engine.ui.requestRender();
      return;
    }
    selectTool.move!(ctx, e);
  },
  down(ctx, e) {
    pressDown(ctx, e, pickForGroupSelect);
  },
};

export function drawSelectionFrame(ctx: ToolCtx, g: CanvasRenderingContext2D, withHandles = true): void {
  const s = ctx.session;
  if (!s || !s.selection.length) return;
  // per-object outlines for multi-selection
  if (s.selection.length > 1) {
    const key = s.validKeyObject();
    for (const id of s.selection) {
      const f = selectionFrame(s, [id]);
      if (!f) continue;
      screenPoly(g, frameScreenCorners(s, f.local, f.matrix));
      // the key object (Align) has a thick outline
      g.strokeStyle = id === key ? ACCENT : 'rgba(47,140,255,0.6)';
      g.lineWidth = id === key ? 3 : 1;
      g.stroke();
    }
  }
  const f = selectionFrame(s);
  if (!f) return;
  const corners = frameScreenCorners(s, f.local, f.matrix);
  screenPoly(g, corners);
  g.strokeStyle = ACCENT;
  g.lineWidth = 1;
  g.stroke();
  const locked = s.selection.some((id) => isEffectivelyLocked(s.doc, id));
  if (!withHandles || locked) return;
  const v = multiply(s.viewMatrix(), f.matrix);
  for (const h of HANDLES) drawSquareHandle(g, apply(v, localPoint(f.local, h.u, h.v)));
  void rectCorners;
}

export function selectionWorldFrame(s: DocSession) {
  return selectionFrame(s);
}

export { TOL };
