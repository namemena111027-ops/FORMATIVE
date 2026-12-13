/**
 * Panel layout: which panels are docked (in what order, grouped as tabs) and
 * which float, per workspace. The layout is user state (saved with the
 * preferences); `panels[id].collapsed / visible` keep their meaning.
 */
import type { PanelState, Workspace } from './types';

export const PANEL_IDS = ['properties', 'appearance', 'color', 'swatches', 'symbols', 'typography', 'effects', 'layers', 'history', 'align', 'brush', 'adjustments', 'artboards', 'opentype', 'glyphs', 'graphicStyles', 'stroke', 'gradient', 'transparency', 'transform', 'pathfinder', 'character', 'paragraph', 'colorGuide', 'assetExport'] as const;
export type PanelId = (typeof PANEL_IDS)[number];
export const isPanelId = (x: unknown): x is PanelId => typeof x === 'string' && (PANEL_IDS as readonly string[]).includes(x);

/**
 * Each workspace's default dock, top to bottom: one entry per docked group,
 * its tabs in order (the first tab is the one shown). Layers alone in a group
 * is pinned: at the top of the dock when it is the first group, otherwise at
 * the bottom. The other panels of a workspace are icons in the strip beside
 * the dock (WORKSPACE_STRIPS); an icon opens its group next to the strip.
 *
 * - Essentials (the default) is laid out like a desktop illustration editor's
 *   Essentials workspace (the design mock-up): Properties alone, expanded;
 *   every other panel, Layers included, as an icon in the strip.
 * - Illustration ("Essentials Classic"): the classic docked groups — Color and
 *   Align; Swatches, Brush, Symbols, Character and Paragraph; Pathfinder,
 *   Appearance and Graphic Styles; Stroke, Gradient and Transparency; Layers
 *   and Artboards.
 * - Vector: Properties above Layers, the vector panels as icons.
 * - Raster: Brush, Adjustments, Color and Layers in front; Properties,
 *   Effects and Swatches behind them; History as an icon.
 * - Hybrid: Layers first (pinned at the top), then the vector set, then the
 *   raster set, then the rest — every panel its own group, so all of them can
 *   be open at once.
 */
export const WORKSPACE_LAYOUTS: Record<Workspace, PanelId[][]> = {
  essentials: [['properties']],
  vector: [['properties'], ['layers']],
  raster: [['brush', 'properties'], ['adjustments', 'effects'], ['color', 'swatches'], ['layers']],
  photo: [['properties'], ['adjustments'], ['effects'], ['color'], ['brush'], ['layers'], ['history']],
  hybrid: [['layers'], ['properties'], ['appearance'], ['swatches'], ['brush'], ['adjustments'], ['color'], ['typography'], ['effects'], ['align'], ['pathfinder'], ['symbols'], ['history']],
  typography: [['properties'], ['typography'], ['color'], ['swatches'], ['layers']],
  illustration: [['color', 'align'], ['swatches', 'brush', 'symbols', 'character', 'paragraph'], ['pathfinder', 'appearance', 'graphicStyles'], ['stroke', 'gradient', 'transparency'], ['layers', 'artboards']],
};

/**
 * Essentials' icon strip, top to bottom: each group opens as one tabbed panel. Exactly the design
 * mock-up's thirteen icons in five groups — colour, colour guide; swatches, brushes, symbols; stroke,
 * gradient, transparency; appearance, graphic styles; layers, asset export, artboards. The other
 * panels open from the Window menu (and then join the strip).
 */
const ESSENTIALS_STRIP: PanelId[][] = [
  ['color', 'colorGuide'],
  ['swatches', 'brush', 'symbols'],
  ['stroke', 'gradient', 'transparency'],
  ['appearance', 'graphicStyles'],
  ['layers', 'assetExport', 'artboards'],
];

/** Each workspace's default icon strip, top to bottom: one entry per group of icons (a group opens as one tabbed panel). */
export const WORKSPACE_STRIPS: Record<Workspace, PanelId[][]> = {
  essentials: ESSENTIALS_STRIP,
  vector: [['appearance', 'graphicStyles'], ['color', 'swatches'], ['symbols'], ['align', 'pathfinder', 'transform'], ['stroke', 'gradient', 'transparency'], ['character', 'paragraph'], ['artboards'], ['effects']],
  raster: [['history']],
  photo: [],
  hybrid: [['stroke', 'gradient', 'transparency'], ['transform']],
  typography: [['opentype', 'glyphs']],
  illustration: [['properties'], ['transform'], ['opentype', 'glyphs'], ['effects', 'adjustments'], ['history']],
};

export const isWorkspace = (x: unknown): x is Workspace => typeof x === 'string' && Object.prototype.hasOwnProperty.call(WORKSPACE_LAYOUTS, x);

/** Which panels each workspace shows by default (§3, §60): every tab of its default layout. */
export const WORKSPACE_PANELS: Record<Workspace, PanelId[]> = Object.fromEntries(
  Object.entries(WORKSPACE_LAYOUTS).map(([ws, groups]) => [ws, [...groups.flat(), ...(WORKSPACE_STRIPS[ws as Workspace] ?? []).flat()]]),
) as Record<Workspace, PanelId[]>;

/** Panels that start collapsed (only their title shows) in each workspace. */
const WORKSPACE_COLLAPSED: Record<Workspace, PanelId[]> = {
  essentials: [],
  vector: [],
  raster: ['history'],
  photo: ['history', 'swatches', 'brush', 'symbols'],
  hybrid: ['history', 'swatches', 'brush', 'adjustments', 'symbols'],
  typography: ['history', 'swatches', 'brush', 'symbols'],
  illustration: [],
};

/**
 * A workspace's panel states before the user changes anything. Panel states
 * (collapsed, hidden) are kept per workspace like the layout, so collapsing
 * or closing a panel in one workspace leaves the others as they were.
 */
export function defaultPanelStates(ws: Workspace): Record<string, PanelState> {
  const collapsed = WORKSPACE_COLLAPSED[ws] ?? [];
  return Object.fromEntries(PANEL_IDS.map((id) => [id, { collapsed: collapsed.includes(id), visible: true }]));
}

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
  /** collapsed to icons in the strip beside the dock (absent in layouts saved before the strip existed) */
  strip?: PanelGroup[];
}
export type Layouts = Partial<Record<Workspace, WorkspaceLayout>>;

export type GroupArea = 'dock' | 'floating' | 'strip';
export type GroupRef = { area: GroupArea; index: number };
export type DropTarget =
  | { kind: 'dock'; index: number } // a new docked group at this position
  | { kind: 'strip'; index: number } // a new group of icons in the strip at this position
  | { kind: 'tab'; group: GroupRef } // join a group as a tab
  | { kind: 'float'; x: number; y: number }; // a new floating window

export function defaultLayout(ws: Workspace): WorkspaceLayout {
  const groups = (list: PanelId[][]) => list.map((tabs) => ({ tabs: tabs.slice(), active: tabs[0] }));
  return { dock: groups(WORKSPACE_LAYOUTS[ws] ?? WORKSPACE_LAYOUTS.essentials), floating: [], strip: groups(WORKSPACE_STRIPS[ws] ?? []) };
}

const clone = (l: WorkspaceLayout): WorkspaceLayout => ({ dock: l.dock.map((g) => ({ ...g, tabs: g.tabs.slice() })), floating: l.floating.map((g) => ({ ...g, tabs: g.tabs.slice() })), strip: (l.strip ?? []).map((g) => ({ ...g, tabs: g.tabs.slice() })) });

/** The groups of one area of a layout. */
export const groupsIn = <L extends WorkspaceLayout>(l: L, area: GroupArea): PanelGroup[] => (area === 'dock' ? l.dock : area === 'floating' ? l.floating : (l.strip ?? []));

/** Drop empty groups and fix active tabs. */
function tidy(l: WorkspaceLayout): WorkspaceLayout {
  const fix = <G extends PanelGroup>(g: G): G => ({ ...g, active: g.active && g.tabs.includes(g.active) ? g.active : g.tabs[0] });
  return { dock: l.dock.filter((g) => g.tabs.length).map(fix), floating: l.floating.filter((g) => g.tabs.length).map(fix), strip: (l.strip ?? []).filter((g) => g.tabs.length).map(fix) };
}

export function layoutFor(layouts: Layouts, ws: Workspace): WorkspaceLayout {
  return layouts[ws] ?? defaultLayout(ws);
}

/** Where a panel is in a layout (null when it is not placed). */
export function findPanel(l: WorkspaceLayout, id: PanelId): GroupRef | null {
  const d = l.dock.findIndex((g) => g.tabs.includes(id));
  if (d >= 0) return { area: 'dock', index: d };
  const f = l.floating.findIndex((g) => g.tabs.includes(id));
  if (f >= 0) return { area: 'floating', index: f };
  const st = (l.strip ?? []).findIndex((g) => g.tabs.includes(id));
  return st >= 0 ? { area: 'strip', index: st } : null;
}

/** Panels the user sees: placed in the layout and not hidden. */
export function isPanelShown(l: WorkspaceLayout, panels: Record<string, PanelState>, id: PanelId): boolean {
  return !!findPanel(l, id) && panels[id]?.visible !== false;
}

export function removePanel(l: WorkspaceLayout, id: PanelId): WorkspaceLayout {
  const out = clone(l);
  for (const g of [...out.dock, ...out.floating, ...(out.strip ?? [])]) g.tabs = g.tabs.filter((t) => t !== id);
  return tidy(out);
}

/**
 * Move a panel to a drop target. Indices in the target refer to the layout
 * before the panel was taken out; they are adjusted here.
 */
export function movePanel(l: WorkspaceLayout, id: PanelId, to: DropTarget, size = { w: 280, h: 360 }): WorkspaceLayout {
  const from = findPanel(l, id);
  const fromGroup = from ? groupsIn(l, from.area)[from.index] : null;
  // dropping a lone panel on its own group or right next to itself changes nothing
  if (from && to.kind === 'tab' && to.group.area === from.area && to.group.index === from.index) return l;
  if (from && from.area === to.kind && fromGroup?.tabs.length === 1 && (to.kind === 'dock' || to.kind === 'strip') && (to.index === from.index || to.index === from.index + 1)) return l;
  const out = clone(l);
  // take it out, remembering whether its group disappears (shifts later indices)
  let removed: GroupRef | null = null;
  if (from) {
    const arr = groupsIn(out, from.area);
    arr[from.index].tabs = arr[from.index].tabs.filter((t) => t !== id);
    if (!arr[from.index].tabs.length) removed = from;
  }
  const shift = (area: GroupArea, i: number) => i - (removed && removed.area === area && i > removed.index ? 1 : 0);
  const kept: WorkspaceLayout = { dock: out.dock.filter((g) => g.tabs.length), floating: out.floating.filter((g) => g.tabs.length), strip: (out.strip ?? []).filter((g) => g.tabs.length) };
  if (to.kind === 'dock' || to.kind === 'strip') {
    const arr = to.kind === 'dock' ? kept.dock : kept.strip!;
    const i = Math.max(0, Math.min(arr.length, shift(to.kind, to.index)));
    arr.splice(i, 0, { tabs: [id], active: id });
  } else if (to.kind === 'tab') {
    const arr = groupsIn(kept, to.group.area);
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
  groupsIn(out, at.area)[at.index].active = id;
  return out;
}

/**
 * The dock shown as icons (collapsed by its double-arrow bar, or always on a phone-narrow window): the
 * docked groups head the icon strip and open beside it. The saved layout itself does not change.
 */
export function iconicView(l: WorkspaceLayout): WorkspaceLayout {
  return { dock: [], floating: l.floating, strip: [...l.dock, ...(l.strip ?? [])] };
}

/** Collapse a whole group (docked or floating) to icons at the end of the strip. */
export function iconizeGroup(l: WorkspaceLayout, ref: GroupRef): WorkspaceLayout {
  if (ref.area === 'strip') return l;
  const out = clone(l);
  const g = groupsIn(out, ref.area).splice(ref.index, 1)[0];
  if (!g) return l;
  out.strip!.push({ tabs: g.tabs, active: g.active });
  return tidy(out);
}

/** Expand a group of icons into the dock (above Layers when that is docked last, as a panel shown from the Window menu). */
export function expandStripGroup(l: WorkspaceLayout, index: number): WorkspaceLayout {
  const out = clone(l);
  const g = out.strip!.splice(index, 1)[0];
  if (!g) return l;
  const last = out.dock[out.dock.length - 1];
  const at = last && last.tabs.length === 1 && last.tabs[0] === 'layers' ? out.dock.length - 1 : out.dock.length;
  out.dock.splice(at, 0, { tabs: g.tabs, active: g.active });
  return tidy(out);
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
  for (const ws of Object.keys(WORKSPACE_LAYOUTS) as Workspace[]) {
    const l = (v as Record<string, unknown>)[ws] as { dock?: unknown; floating?: unknown; strip?: unknown } | undefined;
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
    const strip = Array.isArray(l.strip) ? l.strip.slice(0, 20).map(group).filter((g): g is PanelGroup => !!g) : [];
    out[ws] = { dock, floating, strip };
  }
  return out;
}

/** Saved panel states are untrusted too: known panels, boolean flags. */
export function sanitizePanelStates(v: unknown): Record<string, PanelState> | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const out: Record<string, PanelState> = {};
  for (const [id, st] of Object.entries(v as Record<string, unknown>)) {
    if (!isPanelId(id) || !st || typeof st !== 'object') continue;
    const { collapsed, visible } = st as Partial<PanelState>;
    out[id] = { collapsed: collapsed === true, visible: visible !== false };
  }
  return out;
}

/** Per-workspace panel states of the workspaces not in use (saved with the preferences). */
export function sanitizeWorkspacePanelStates(v: unknown): Partial<Record<Workspace, Record<string, PanelState>>> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const out: Partial<Record<Workspace, Record<string, PanelState>>> = {};
  for (const ws of Object.keys(WORKSPACE_LAYOUTS) as Workspace[]) {
    const p = sanitizePanelStates((v as Record<string, unknown>)[ws]);
    if (p) out[ws] = p;
  }
  return out;
}

/**
 * The workspace arrangement saved preferences belong to. Version 4 is the
 * desktop illustration editor's arrangement (Essentials by default, every
 * workspace with an icon strip): preferences saved before it start once from
 * the new defaults (workspace, panel layouts and panel states); every other
 * preference is kept.
 */
export const SHELL_VERSION = 6;

export function migrateShellPrefs<T extends object>(p: T & { shell?: number }): T & { shell?: number } {
  if (p.shell === SHELL_VERSION) return p;
  const out: Record<string, unknown> = { ...p };
  // v5: the interface follows the owner's design (medium grey, no rulers, Properties open, task bar on)
  // v6: the strip is the design's thirteen icons (Color Guide and Asset Export added); layouts start afresh,
  // and Scale Corners, Scale Strokes & Effects and snapping to objects start off, as the design shows them
  for (const k of ['workspace', 'layouts', 'panels', 'panelStates', 'theme', 'dockCollapsed', 'taskBar', 'toolbarColumns', 'dockWidth']) delete out[k];
  if (out.view && typeof out.view === 'object') {
    const v = out.view as { snap?: unknown };
    out.view = { ...v, rulers: false, scaleCorners: false, scaleStrokes: false, ...(v.snap && typeof v.snap === 'object' ? { snap: { ...v.snap, objects: false } } : {}) };
  }
  out.shell = SHELL_VERSION;
  return out as T & { shell?: number };
}
