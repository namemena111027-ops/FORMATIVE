// @vitest-environment happy-dom
/** Panel layout model: reorder, tabs, floating, Window menu toggling, sanitising saved layouts. */
import { describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { runCommand, togglePanel } from '../../src/app/commands';
import {
  PANEL_IDS, SHELL_VERSION, WORKSPACE_LAYOUTS, WORKSPACE_PANELS, WORKSPACE_STRIPS, defaultLayout, iconicView, migrateShellPrefs, expandStripGroup, iconizeGroup, defaultPanelStates, dockFloating, sanitizePanelStates, sanitizeWorkspacePanelStates, findPanel, isPanelShown, layoutFor, moveFloating, movePanel, placePanel, removePanel, sanitizeLayouts, setActiveTab, clampFloating,
  type PanelId, type WorkspaceLayout,
} from '../../src/app/panelLayout';
import type { Workspace } from '../../src/app/types';

const tabs = (l: WorkspaceLayout) => l.dock.map((g) => g.tabs.join('+'));
const strip = (l: WorkspaceLayout) => (l.strip ?? []).map((g) => g.tabs.join('+'));

const single = (ids: PanelId[]): WorkspaceLayout => ({ dock: ids.map((id) => ({ tabs: [id], active: id })), floating: [] });
const fronts = (l: WorkspaceLayout) => l.dock.map((g) => g.active ?? g.tabs[0]);

describe('workspace default layouts', () => {
  it('Essentials (the default, as the design mock-up): Properties alone, every other panel — Layers too — an icon in the strip', () => {
    const l = defaultLayout('essentials');
    expect(l.dock).toEqual([{ tabs: ['properties'], active: 'properties' }]);
    // the design's thirteen icons in five groups
    expect(strip(l)).toEqual(['color+colorGuide', 'swatches+brush+symbols', 'stroke+gradient+transparency', 'appearance+graphicStyles', 'layers+assetExport+artboards']);
    expect(l.floating).toEqual([]);
    expect(new EditorEngine().state.workspace).toBe('essentials');
  });
  it('Essentials Classic: the stacked panel groups of a classic illustration workspace, Layers last', () => {
    const l = defaultLayout('illustration');
    expect(tabs(l)).toEqual(['color+align', 'swatches+brush+symbols+character+paragraph', 'pathfinder+appearance+graphicStyles', 'stroke+gradient+transparency', 'layers+artboards']);
    expect(strip(l)).toContain('properties');
  });
  it('every workspace has an icon strip except Photo', () => {
    for (const ws of Object.keys(WORKSPACE_LAYOUTS) as Workspace[]) {
      const l = defaultLayout(ws);
      if (ws !== 'photo') expect((l.strip ?? []).length, ws).toBeGreaterThan(0);
    }
  });
  it('Vector: Properties and Layers expanded, the other vector panels as icons in the strip', () => {
    const l = defaultLayout('vector');
    expect(tabs(l)).toEqual(['properties', 'layers']);
    expect(strip(l)).toEqual(['appearance+graphicStyles', 'color+swatches', 'symbols', 'align+pathfinder+transform', 'stroke+gradient+transparency', 'character+paragraph', 'artboards', 'effects']);
    expect(l.floating).toEqual([]);
    expect(WORKSPACE_PANELS.vector).toEqual(expect.arrayContaining(['appearance', 'swatches', 'align', 'artboards', 'graphicStyles', 'effects', 'color', 'symbols']));
  });
  it('Raster: Brush, Adjustments, Color and Layers in front; History as an icon', () => {
    const l = defaultLayout('raster');
    expect(fronts(l)).toEqual(['brush', 'adjustments', 'color', 'layers']);
    expect(strip(l)).toEqual(['history']);
    expect(WORKSPACE_PANELS.raster).toEqual(expect.arrayContaining(['properties', 'effects', 'swatches', 'history']));
  });
  it('Hybrid: Layers first, then both sets, every panel in its own group', () => {
    const l = defaultLayout('hybrid');
    expect(l.dock[0]).toEqual({ tabs: ['layers'], active: 'layers' });
    for (const id of ['properties', 'appearance', 'swatches', 'layers', ...fronts(defaultLayout('raster'))]) expect(WORKSPACE_PANELS.hybrid).toContain(id);
    expect(l.dock.every((g) => g.tabs.length === 1)).toBe(true);
    expect(fronts(l).slice(0, 7)).toEqual(['layers', 'properties', 'appearance', 'swatches', 'brush', 'adjustments', 'color']);
  });
  it('every workspace lists known panels, each once; WORKSPACE_PANELS is the flat list', () => {
    for (const [ws, groups] of Object.entries(WORKSPACE_LAYOUTS)) {
      const icons = WORKSPACE_STRIPS[ws as Workspace];
      const all = [...groups.flat(), ...icons.flat()];
      expect(new Set(all).size, ws).toBe(all.length);
      expect(all.every((id) => (PANEL_IDS as readonly string[]).includes(id)), ws).toBe(true);
      expect([...groups, ...icons].every((g) => g.length > 0), ws).toBe(true);
      expect(WORKSPACE_PANELS[ws as Workspace]).toEqual(all);
    }
  });
  it('the panels in front start expanded in Vector and Raster', () => {
    const v = defaultPanelStates('vector');
    for (const id of ['properties', 'layers']) expect(v[id], id).toEqual({ collapsed: false, visible: true });
    const r = defaultPanelStates('raster');
    for (const id of ['brush', 'adjustments', 'color', 'layers']) expect(r[id], id).toEqual({ collapsed: false, visible: true });
    expect(r.history.collapsed).toBe(true);
    expect(Object.keys(v).sort()).toEqual([...PANEL_IDS].sort());
  });
});

describe('panel layout operations', () => {
  const base = single(['properties', 'appearance', 'align', 'color', 'swatches', 'symbols', 'layers']);
  it('reorders a docked panel (indices refer to the layout before the move)', () => {
    expect(tabs(movePanel(base, 'color', { kind: 'dock', index: 0 }))).toEqual(['color', 'properties', 'appearance', 'align', 'swatches', 'symbols', 'layers']);
    expect(tabs(movePanel(base, 'properties', { kind: 'dock', index: 3 }))).toEqual(['appearance', 'align', 'properties', 'color', 'swatches', 'symbols', 'layers']);
    expect(tabs(movePanel(base, 'properties', { kind: 'dock', index: 7 }))).toEqual(['appearance', 'align', 'color', 'swatches', 'symbols', 'layers', 'properties']);
    // dropping right next to itself changes nothing
    expect(movePanel(base, 'align', { kind: 'dock', index: 2 })).toBe(base);
    expect(movePanel(base, 'align', { kind: 'dock', index: 3 })).toBe(base);
  });
  it('groups panels as tabs and separates them again', () => {
    let l = movePanel(base, 'swatches', { kind: 'tab', group: { area: 'dock', index: 3 } }); // onto color
    expect(tabs(l)).toEqual(['properties', 'appearance', 'align', 'color+swatches', 'symbols', 'layers']);
    expect(l.dock[3].active).toBe('swatches');
    l = setActiveTab(l, 'color');
    expect(l.dock[3].active).toBe('color');
    l = movePanel(l, 'symbols', { kind: 'tab', group: { area: 'dock', index: 3 } });
    expect(tabs(l)).toEqual(['properties', 'appearance', 'align', 'color+swatches+symbols', 'layers']);
    l = movePanel(l, 'swatches', { kind: 'dock', index: 4 });
    expect(tabs(l)).toEqual(['properties', 'appearance', 'align', 'color+symbols', 'swatches', 'layers']);
    // a panel appears only once
    const all = [...l.dock, ...l.floating].flatMap((g) => g.tabs);
    expect(new Set(all).size).toBe(all.length);
  });
  it('floats, moves, resizes and docks a panel window', () => {
    let l = movePanel(base, 'align', { kind: 'float', x: 300, y: 120 });
    expect(tabs(l)).not.toContain('align');
    expect(l.floating).toEqual([{ tabs: ['align'], active: 'align', x: 300, y: 120, w: 280, h: 360 }]);
    expect(findPanel(l, 'align')).toEqual({ area: 'floating', index: 0 });
    l = movePanel(l, 'color', { kind: 'tab', group: { area: 'floating', index: 0 } });
    expect(l.floating[0].tabs).toEqual(['align', 'color']);
    l = moveFloating(l, 0, { x: 50, w: 400 });
    expect(l.floating[0]).toMatchObject({ x: 50, y: 120, w: 400 });
    l = dockFloating(l, 0);
    expect(l.floating).toEqual([]);
    expect(tabs(l)[tabs(l).length - 1]).toBe('align+color');
    // a floating window keeps reachable when the browser window shrinks
    expect(clampFloating({ tabs: ['align'], x: 5000, y: 3000, w: 900, h: 900 }, 800, 600)).toMatchObject({ x: 680, y: 560, w: 800, h: 600 });
  });
  it('places a panel that is not in the layout above a docked Layers group; removing takes it out everywhere', () => {
    const l = placePanel(base, 'history');
    expect(tabs(l)).toEqual(['properties', 'appearance', 'align', 'color', 'swatches', 'symbols', 'history', 'layers']);
    expect(placePanel(l, 'history')).toBe(l);
    expect(findPanel(removePanel(l, 'history'), 'history')).toBeNull();
  });
});

describe('Window menu panel commands', () => {
  it('toggle hides a panel and shows it again in the same place, expanded', () => {
    const e = new EditorEngine({ workspace: 'raster' });
    const shown = () => isPanelShown(layoutFor(e.state.layouts, 'raster'), e.state.panels, 'color');
    expect(shown()).toBe(true);
    runCommand(e, 'window.panel.color');
    expect(shown()).toBe(false);
    runCommand(e, 'window.panel.color');
    expect(shown()).toBe(true);
    expect(e.state.panels.color.collapsed).toBe(false);
    expect(tabs(layoutFor(e.state.layouts, 'raster'))).toEqual(tabs(defaultLayout('raster')));
  });
  it('showing a panel that is a tab behind another brings it to the front, expanded', () => {
    const e = new EditorEngine({ workspace: 'raster' });
    togglePanel(e, 'properties', true);
    const l = layoutFor(e.state.layouts, 'raster');
    expect(l.dock[0]).toMatchObject({ tabs: ['brush', 'properties'], active: 'properties' });
    expect(e.state.panels.properties).toEqual({ collapsed: false, visible: true });
  });
  it('a panel collapsed to an icon opens beside the strip from the Window menu, and closes there again (staying an icon)', () => {
    const e = new EditorEngine({ workspace: 'vector' });
    runCommand(e, 'window.panel.swatches');
    expect(e.state.stripOpen).toBe('swatches');
    // its group shows it in front
    expect(layoutFor(e.state.layouts, 'vector').strip![1]).toMatchObject({ tabs: ['color', 'swatches'], active: 'swatches' });
    runCommand(e, 'window.panel.swatches');
    expect(e.state.stripOpen).toBeNull();
    expect(isPanelShown(layoutFor(e.state.layouts, 'vector'), e.state.panels, 'swatches')).toBe(true);
    // closing it from its panel menu hides it (and the flyout)
    runCommand(e, 'window.panel.align');
    togglePanel(e, 'align', false);
    expect(e.state.stripOpen).toBeNull();
    expect(isPanelShown(layoutFor(e.state.layouts, 'vector'), e.state.panels, 'align')).toBe(false);
  });
  it('a panel the workspace does not show by default is added to the dock', () => {
    const e = new EditorEngine({ workspace: 'essentials' });
    togglePanel(e, 'typography');
    expect(tabs(layoutFor(e.state.layouts, 'essentials'))).toContain('typography');
    // other workspaces are unaffected
    expect(layoutFor(e.state.layouts, 'vector')).toEqual(defaultLayout('vector'));
  });
  it('a panel shown as an icon opens beside the strip and closes there when chosen again', () => {
    const e = new EditorEngine({ workspace: 'essentials' });
    togglePanel(e, 'brush');
    expect(e.state.stripOpen).toBe('brush');
    expect(layoutFor(e.state.layouts, 'essentials')).toEqual(setActiveTab(defaultLayout('essentials'), 'brush'));
    togglePanel(e, 'brush');
    expect(e.state.stripOpen).toBeNull();
  });
  it('with the dock collapsed to icons (or a phone-narrow window) docked panels open beside the strip', () => {
    const l = defaultLayout('essentials');
    expect(iconicView(l)).toEqual({ dock: [], floating: [], strip: [...l.dock, ...(l.strip ?? [])] });
    for (const flag of ['dockCollapsed', 'narrow'] as const) {
      const e = new EditorEngine({ workspace: 'essentials' });
      e.store.set({ [flag]: true });
      togglePanel(e, 'layers');
      expect(e.state.stripOpen, flag).toBe('layers');
      expect(isPanelShown(layoutFor(e.state.layouts, 'essentials'), e.state.panels, 'layers')).toBe(true);
      togglePanel(e, 'layers');
      expect(e.state.stripOpen).toBeNull();
      // a panel not placed yet is docked and opened beside the strip
      togglePanel(e, 'typography');
      expect(e.state.stripOpen).toBe('typography');
    }
  });
  it('Reset Workspace restores the default layout and panel states of the current workspace only', () => {
    const e = new EditorEngine({ workspace: 'vector' });
    const custom = movePanel(defaultLayout('raster'), 'color', { kind: 'float', x: 10, y: 10 });
    e.store.set({ layouts: { vector: movePanel(defaultLayout('vector'), 'align', { kind: 'float', x: 10, y: 10 }), raster: custom } });
    e.store.set((s) => ({ panels: { ...s.panels, swatches: { collapsed: true, visible: false } } }));
    runCommand(e, 'window.resetPanels');
    expect(layoutFor(e.state.layouts, 'vector')).toEqual(defaultLayout('vector'));
    expect(e.state.panels).toEqual(defaultPanelStates('vector'));
    expect(e.state.layouts.raster).toEqual(custom);
  });
});

describe('icon strip', () => {
  it('collapses a docked group to icons and expands it back above a docked Layers', () => {
    const l0 = defaultLayout('raster');
    const l1 = iconizeGroup(l0, { area: 'dock', index: 2 }); // color + swatches
    expect(tabs(l1)).toEqual(['brush+properties', 'adjustments+effects', 'layers']);
    expect(strip(l1)).toEqual(['history', 'color+swatches']);
    expect(findPanel(l1, 'swatches')).toEqual({ area: 'strip', index: 1 });
    const l2 = expandStripGroup(l1, 1);
    expect(tabs(l2)).toEqual(['brush+properties', 'adjustments+effects', 'color+swatches', 'layers']);
    expect(strip(l2)).toEqual(['history']);
  });
  it('moves a single panel between the strip, the dock and a floating window; each panel appears once', () => {
    let l = defaultLayout('vector');
    l = movePanel(l, 'align', { kind: 'dock', index: 1 });
    expect(tabs(l)).toEqual(['properties', 'align', 'layers']);
    expect(strip(l)).toEqual(['appearance+graphicStyles', 'color+swatches', 'symbols', 'pathfinder+transform', 'stroke+gradient+transparency', 'character+paragraph', 'artboards', 'effects']);
    l = movePanel(l, 'properties', { kind: 'strip', index: 0 });
    expect(strip(l)[0]).toBe('properties');
    l = movePanel(l, 'swatches', { kind: 'tab', group: { area: 'strip', index: 0 } });
    expect(strip(l)[0]).toBe('properties+swatches');
    l = movePanel(l, 'symbols', { kind: 'float', x: 10, y: 10 });
    expect(l.floating.map((g) => g.tabs.join('+'))).toEqual(['symbols']);
    const all = [...l.dock, ...l.floating, ...(l.strip ?? [])].flatMap((g) => g.tabs);
    expect(new Set(all).size).toBe(all.length);
  });
});

describe('switching workspaces keeps the customisations of each workspace', () => {
  it('layout, collapsed and hidden panels come back when switching back', () => {
    const e = new EditorEngine({ workspace: 'vector' });
    expect(e.state.panels).toEqual(defaultPanelStates('vector'));
    // customise Vector: float Align, collapse Appearance, close Swatches
    e.store.set((s) => ({ layouts: { ...s.layouts, vector: movePanel(defaultLayout('vector'), 'align', { kind: 'float', x: 40, y: 50 }) } }));
    e.store.set((s) => ({ panels: { ...s.panels, appearance: { collapsed: true, visible: true } } }));
    togglePanel(e, 'swatches', false);
    const vectorLayout = e.state.layouts.vector;
    const vectorPanels = e.state.panels;

    // Raster starts from its own defaults, unaffected by Vector's changes
    e.setWorkspace('raster');
    expect(e.state.workspace).toBe('raster');
    expect(e.state.panels).toEqual(defaultPanelStates('raster'));
    expect(layoutFor(e.state.layouts, 'raster')).toEqual(defaultLayout('raster'));
    // customise Raster too: collapse Brush
    e.store.set((s) => ({ panels: { ...s.panels, brush: { collapsed: true, visible: true } } }));

    e.setWorkspace('vector');
    expect(e.state.layouts.vector).toEqual(vectorLayout);
    expect(e.state.panels).toEqual(vectorPanels);
    expect(e.state.panels.swatches.visible).toBe(false);
    expect(e.state.panels.appearance.collapsed).toBe(true);

    e.setWorkspace('raster');
    expect(e.state.panels.brush.collapsed).toBe(true);
    // switching to the workspace in use changes nothing
    const before = e.state.panels;
    e.setWorkspace('raster');
    expect(e.state.panels).toBe(before);
  });
  it('the engine starts with the panel states of its workspace', () => {
    expect(new EditorEngine().state.panels).toEqual(defaultPanelStates('essentials'));
    expect(new EditorEngine({ workspace: 'raster' }).state.panels).toEqual(defaultPanelStates('raster'));
  });
});

describe('saved preferences from an earlier arrangement', () => {
  it('start once from the new interface defaults and keep every other preference', () => {
    const old = { theme: 'light', lang: 'en', dockWidth: 340, workspace: 'hybrid', layouts: { hybrid: defaultLayout('hybrid') }, panels: { layers: { collapsed: true, visible: true } }, panelStates: {}, toolbarColumns: 1, dockCollapsed: true, taskBar: false, view: { rulers: true, grid: true, scaleCorners: true, snap: { enabled: true, objects: true, points: true } } };
    const m = migrateShellPrefs(old);
    // the arrangement, dock width, brightness, rulers, bars and the three options the design shows off start
    // from the design; language and the other view settings stay
    expect(m).toEqual({ lang: 'en', view: { rulers: false, grid: true, scaleCorners: false, scaleStrokes: false, snap: { enabled: true, objects: false, points: true } }, shell: SHELL_VERSION });
    // preferences saved in this arrangement are kept as they are
    const cur = { ...old, shell: SHELL_VERSION };
    expect(migrateShellPrefs(cur)).toBe(cur);
  });
});

describe('saved layouts are untrusted', () => {
  it('keeps well-formed entries with known panels only', () => {
    const raw = {
      vector: { dock: [{ tabs: ['properties', 'evil', 'properties'] }, { tabs: [] }, 'x', { tabs: ['layers'], active: 'nope' }], floating: [{ tabs: ['align'], x: 'a', y: 1e9, w: -5, h: 10 }] },
      raster: { dock: 'bad' },
      unknown: { dock: [], floating: [] },
    };
    const out = sanitizeLayouts(raw);
    expect(out.vector).toEqual({ dock: [{ tabs: ['properties'], active: 'properties' }, { tabs: ['layers'], active: 'layers' }], floating: [{ tabs: ['align'], active: 'align', x: 80, y: 10000, w: 200, h: 120 }], strip: [] });
    // a saved strip keeps known panels, each once across the whole layout
    expect(sanitizeLayouts({ vector: { dock: [{ tabs: ['layers'] }], floating: [], strip: [{ tabs: ['swatches', 'layers', 'evil'] }, 7] } }).vector!.strip).toEqual([{ tabs: ['swatches'], active: 'swatches' }]);
    expect(out.raster).toBeUndefined();
    expect('unknown' in out).toBe(false);
    expect(sanitizeLayouts(null)).toEqual({});
    expect(sanitizeLayouts('[]')).toEqual({});
  });
});

describe('saved panel states are untrusted', () => {
  it('keeps known panels with boolean flags', () => {
    expect(sanitizePanelStates({ layers: { collapsed: true, visible: false }, swatches: { collapsed: 'yes', visible: 0 }, evil: { collapsed: true }, color: null })).toEqual({
      layers: { collapsed: true, visible: false },
      swatches: { collapsed: false, visible: true },
    });
    expect(sanitizePanelStates([{ collapsed: true }])).toBeUndefined();
    expect(sanitizePanelStates('x')).toBeUndefined();
  });
  it('keeps known workspaces only', () => {
    const out = sanitizeWorkspacePanelStates({ vector: { adjustments: { collapsed: true, visible: true } }, nope: { layers: { collapsed: true, visible: true } }, raster: 5 });
    expect(out).toEqual({ vector: { adjustments: { collapsed: true, visible: true } } });
    expect(sanitizeWorkspacePanelStates(null)).toEqual({});
    expect(sanitizeWorkspacePanelStates([])).toEqual({});
  });
  it('a saved layout may use the Adjustments panel', () => {
    expect(sanitizeLayouts({ raster: { dock: [{ tabs: ['adjustments', 'effects'], active: 'effects' }], floating: [] } }).raster).toEqual({ dock: [{ tabs: ['adjustments', 'effects'], active: 'effects' }], floating: [], strip: [] });
  });
});
