// @vitest-environment happy-dom
/** Panel layout model: reorder, tabs, floating, Window menu toggling, sanitising saved layouts. */
import { describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { runCommand, togglePanel } from '../../src/app/commands';
import {
  WORKSPACE_PANELS, defaultLayout, dockFloating, findPanel, isPanelShown, layoutFor, moveFloating, movePanel, placePanel, removePanel, sanitizeLayouts, setActiveTab, clampFloating,
  type WorkspaceLayout,
} from '../../src/app/panelLayout';

const tabs = (l: WorkspaceLayout) => l.dock.map((g) => g.tabs.join('+'));

describe('panel layout operations', () => {
  const base = defaultLayout('vector'); // properties, appearance, align, color, swatches, symbols, layers
  it('default layout is one docked group per workspace panel', () => {
    expect(tabs(base)).toEqual(WORKSPACE_PANELS.vector);
    expect(base.floating).toEqual([]);
  });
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
    const e = new EditorEngine({ workspace: 'vector' });
    const shown = () => isPanelShown(layoutFor(e.state.layouts, 'vector'), e.state.panels, 'swatches');
    expect(shown()).toBe(true);
    runCommand(e, 'window.panel.swatches');
    expect(shown()).toBe(false);
    runCommand(e, 'window.panel.swatches');
    expect(shown()).toBe(true);
    expect(e.state.panels.swatches.collapsed).toBe(false);
    expect(tabs(layoutFor(e.state.layouts, 'vector'))).toEqual(WORKSPACE_PANELS.vector);
  });
  it('a panel the workspace does not show by default is added to the dock', () => {
    const e = new EditorEngine({ workspace: 'essentials' });
    togglePanel(e, 'align');
    expect(tabs(layoutFor(e.state.layouts, 'essentials'))).toContain('align');
    // other workspaces are unaffected
    expect(layoutFor(e.state.layouts, 'vector')).toEqual(defaultLayout('vector'));
  });
  it('Reset Workspace restores the default layout of the current workspace', () => {
    const e = new EditorEngine({ workspace: 'vector' });
    e.store.set({ layouts: { vector: movePanel(defaultLayout('vector'), 'align', { kind: 'float', x: 10, y: 10 }) } });
    runCommand(e, 'window.resetPanels');
    expect(layoutFor(e.state.layouts, 'vector')).toEqual(defaultLayout('vector'));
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
    expect(out.vector).toEqual({ dock: [{ tabs: ['properties'], active: 'properties' }, { tabs: ['layers'], active: 'layers' }], floating: [{ tabs: ['align'], active: 'align', x: 80, y: 10000, w: 200, h: 120 }] });
    expect(out.raster).toBeUndefined();
    expect('unknown' in out).toBe(false);
    expect(sanitizeLayouts(null)).toEqual({});
    expect(sanitizeLayouts('[]')).toEqual({});
  });
});
