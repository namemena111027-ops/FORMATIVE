/**
 * Panel layout: which panels are docked (in what order, grouped as tabs) and
 * which float, per workspace. The layout is user state (saved with the
 * preferences); `panels[id].collapsed / visible` keep their meaning.
 */
import type { PanelState, Workspace } from './types';

export const PANEL_IDS = ['properties', 'appearance', 'color', 'swatches', 'symbols', 'typography', 'effects', 'layers', 'history', 'align', 'brush', 'artboards', 'opentype', 'glyphs', 'graphicStyles'] as const;
export type PanelId = (typeof PANEL_IDS)[number];
export const isPanelId = (x: unknown): x is PanelId => typeof x === 'string' && (PANEL_IDS as readonly string[]).includes(x);

/** Which panels each workspace shows by default (§3, §60). */
export const WORKSPACE_PANELS: Record<Workspace, PanelId[]> = {
  essentials: ['properties', 'color', 'layers', 'history'],
  vector: ['properties', 'appearance', 'align', 'color', 'swatches', 'symbols', 'layers'],
  raster: ['properties', 'color', 'brush', 'effects', 'layers', 'history'],
  photo: ['properties', 'effects', 'color', 'brush', 'layers', 'history'],
  hybrid: ['properties', 'appearance', 'typography', 'effects', 'align', 'color', 'layers', 'history', 'brush', 'swatches', 'symbols'],
  typography: ['properties', 'typography', 'color', 'swatches', 'layers'],
  illustration: ['properties', 'appearance', 'color', 'swatches', 'symbols', 'brush', 'align', 'layers'],
};

export interface PanelGroup {
  tabs: PanelId[];
  /** the tab shown (defaults to the first) */
  active?: PanelId;
}
export interface FloatingGroup extends PanelGroup {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface WorkspaceLayout {
  dock: PanelGroup[];
  floating: FloatingGroup[];
}
export type Layouts = Partial<Record<Workspace, WorkspaceLayout>>;

export type GroupRef = { area: 'dock' | 'floating'; index: number };
export type DropTarget =
  | { kind: 'dock'; index: number } // a new docked group at this position
  | { kind: 'tab'; group: GroupRef } // join a group as a tab
  | { kind: 'float'; x: number; y: number }; // a new floating window

export function defaultLayout(ws: Workspace): WorkspaceLayout {
  return { dock: WORKSPACE_PANELS[ws].map((id) => ({ tabs: [id] })), floating: [] };
}

const clone = (l: WorkspaceLayout): WorkspaceLayout => ({ dock: l.dock.map((g) => ({ ...g, tabs: g.tabs.slice() })), floating: l.floating.map((g) => ({ ...g, tabs: g.tabs.slice() })) });

/** Drop empty groups and fix active tabs. */
function tidy(l: WorkspaceLayout): WorkspaceLayout {
  const fix = <G extends PanelGroup>(g: G): G => ({ ...g, active: g.active && g.tabs.includes(g.active) ? g.active : g.tabs[0] });
  return { dock: l.dock.filter((g) => g.tabs.length).map(fix), floating: l.floating.filter((g) => g.tabs.length).map(fix) };
}

export function layoutFor(layouts: Layouts, ws: Workspace): WorkspaceLayout {
  return layouts[ws] ?? defaultLayout(ws);
}

/** Where a panel is in a layout (null when it is not placed). */
export function findPanel(l: WorkspaceLayout, id: PanelId): GroupRef | null {
  const d = l.dock.findIndex((g) => g.tabs.includes(id));
  if (d >= 0) return { area: 'dock', index: d };
  const f = l.floating.findIndex((g) => g.tabs.includes(id));
  return f >= 0 ? { area: 'floating', index: f } : null;
}

/** Panels the user sees: placed in the layout and not hidden. */
export function isPanelShown(l: WorkspaceLayout, panels: Record<string, PanelState>, id: PanelId): boolean {
  return !!findPanel(l, id) && panels[id]?.visible !== false;
}

export function removePanel(l: WorkspaceLayout, id: PanelId): WorkspaceLayout {
  const out = clone(l);
  for (const g of [...out.dock, ...out.floating]) g.tabs = g.tabs.filter((t) => t !== id);
  return tidy(out);
}

/**
 * Move a panel to a drop target. Indices in the target refer to the layout
 * before the panel was taken out; they are adjusted here.
 */
export function movePanel(l: WorkspaceLayout, id: PanelId, to: DropTarget, size = { w: 280, h: 360 }): WorkspaceLayout {
  const from = findPanel(l, id);
  const fromGroup = from ? (from.area === 'dock' ? l.dock : l.floating)[from.index] : null;
  // dropping a lone panel on its own group or right next to itself changes nothing
  if (from && to.kind === 'tab' && to.group.area === from.area && to.group.index === from.index) return l;
  if (from?.area === 'dock' && fromGroup?.tabs.length === 1 && to.kind === 'dock' && (to.index === from.index || to.index === from.index + 1)) return l;
  const out = clone(l);
  // take it out, remembering whether its group disappears (shifts later indices)
  let removedDockIndex = -1;
  let removedFloatIndex = -1;
  if (from) {
    const arr = from.area === 'dock' ? out.dock : out.floating;
    arr[from.index].tabs = arr[from.index].tabs.filter((t) => t !== id);
    if (!arr[from.index].tabs.length) {
      if (from.area === 'dock') removedDockIndex = from.index;
      else removedFloatIndex = from.index;
    }
  }
  const shift = (area: 'dock' | 'floating', i: number) => i - ((area === 'dock' ? removedDockIndex : removedFloatIndex) >= 0 && i > (area === 'dock' ? removedDockIndex : removedFloatIndex) ? 1 : 0);
  const kept: WorkspaceLayout = { dock: out.dock.filter((g) => g.tabs.length), floating: out.floating.filter((g) => g.tabs.length) };
  if (to.kind === 'dock') {
    const i = Math.max(0, Math.min(kept.dock.length, shift('dock', to.index)));
    kept.dock.splice(i, 0, { tabs: [id], active: id });
  } else if (to.kind === 'tab') {
    const arr = to.group.area === 'dock' ? kept.dock : kept.floating;
    const g = arr[shift(to.group.area, to.group.index)];
    if (!g) return tidy({ ...kept, dock: [...kept.dock, { tabs: [id], active: id }] });
    g.tabs.push(id);
    g.active = id;
  } else {
    kept.floating.push({ tabs: [id], active: id, x: Math.round(to.x), y: Math.round(to.y), w: size.w, h: size.h });
  }
  return tidy(kept);
}

/** Show a panel that is not placed: docked as its own group (above Layers when that is docked last). */
export function placePanel(l: WorkspaceLayout, id: PanelId): WorkspaceLayout {
  if (findPanel(l, id)) return l;
  const out = clone(l);
  const last = out.dock[out.dock.length - 1];
  const at = last && last.tabs.length === 1 && last.tabs[0] === 'layers' ? out.dock.length - 1 : out.dock.length;
  out.dock.splice(at, 0, { tabs: [id], active: id });
  return tidy(out);
}

export function setActiveTab(l: WorkspaceLayout, id: PanelId): WorkspaceLayout {
  const at = findPanel(l, id);
  if (!at) return l;
  const out = clone(l);
  (at.area === 'dock' ? out.dock : out.floating)[at.index].active = id;
  return out;
}

export function moveFloating(l: WorkspaceLayout, index: number, rect: Partial<Pick<FloatingGroup, 'x' | 'y' | 'w' | 'h'>>): WorkspaceLayout {
  const out = clone(l);
  const g = out.floating[index];
  if (!g) return l;
  out.floating[index] = { ...g, ...rect };
  return out;
}

/** Dock a whole floating window (all its tabs) at the end of the dock. */
export function dockFloating(l: WorkspaceLayout, index: number): WorkspaceLayout {
  const out = clone(l);
  const g = out.floating.splice(index, 1)[0];
  if (!g) return l;
  out.dock.push({ tabs: g.tabs, active: g.active });
  return tidy(out);
}

/** Keep floating windows reachable after the window shrinks. */
export function clampFloating(g: FloatingGroup, vw: number, vh: number): FloatingGroup {
  const w = Math.max(200, Math.min(g.w, vw));
  const h = Math.max(120, Math.min(g.h, vh));
  return { ...g, w, h, x: Math.max(0, Math.min(g.x, vw - Math.min(w, 120))), y: Math.max(0, Math.min(g.y, vh - 40)) };
}

/** Saved layouts are untrusted: keep only well-formed entries with known panels. */
export function sanitizeLayouts(v: unknown): Layouts {
  if (!v || typeof v !== 'object') return {};
  const out: Layouts = {};
  const num = (x: unknown, lo: number, hi: number, d: number) => (typeof x === 'number' && Number.isFinite(x) ? Math.max(lo, Math.min(hi, x)) : d);
  for (const ws of Object.keys(WORKSPACE_PANELS) as Workspace[]) {
    const l = (v as Record<string, unknown>)[ws] as { dock?: unknown; floating?: unknown } | undefined;
    if (!l || typeof l !== 'object' || !Array.isArray(l.dock) || !Array.isArray(l.floating)) continue;
    const seen = new Set<PanelId>();
    const group = (g: unknown): PanelGroup | null => {
      if (!g || typeof g !== 'object' || !Array.isArray((g as PanelGroup).tabs)) return null;
      const tabs = (g as PanelGroup).tabs.filter((t): t is PanelId => isPanelId(t) && !seen.has(t) && !!seen.add(t));
      const active = (g as PanelGroup).active;
      return tabs.length ? { tabs, active: isPanelId(active) && tabs.includes(active) ? active : tabs[0] } : null;
    };
    const dock = l.dock.slice(0, 20).map(group).filter((g): g is PanelGroup => !!g);
    const floating = l.floating
      .slice(0, 20)
      .map((g) => {
        const base = group(g);
        if (!base) return null;
        const f = g as FloatingGroup;
        return { ...base, x: num(f.x, -2000, 10000, 80), y: num(f.y, -2000, 10000, 80), w: num(f.w, 200, 2000, 280), h: num(f.h, 120, 2000, 360) };
      })
      .filter((g): g is FloatingGroup => !!g);
    out[ws] = { dock, floating };
  }
  return out;
}
