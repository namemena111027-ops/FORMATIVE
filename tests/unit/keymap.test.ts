// @vitest-environment happy-dom
/**
 * Keyboard shortcut system: presets, edits, conflicts, import/export (untrusted
 * input), and dispatch of every binding of both presets through real
 * KeyboardEvents on Windows/Linux (Ctrl) and macOS (⌘).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { EditorEngine } from '../../src/app/engine';
import { COMMANDS } from '../../src/app/commands';
import { TOOLS } from '../../src/tools/registry';
import { installShortcuts, takePendingPaste } from '../../src/app/shortcuts';
import {
  DEFAULT_KEYMAP, ILLUSTRATOR_CHANGES, PRESETS, addBinding, allActions, bindingIndex, effectiveBindings, exportKeymap, importKeymap, isBrowserReserved,
  isCustomized, isKnownAction, isValidCombo, keymapConflicts, presetBindings, removeBinding, resetAction, sanitizeKeymap, setPreset, type KeymapState,
} from '../../src/app/keymap';
import type { ToolId } from '../../src/app/types';
import { RenderResources } from '../../src/engine/render/resources';
import { monoMeasurer } from '../../src/engine/text/layout';
import { createDocument, createShape } from '../../src/core/document/factory';
import { insertNode } from '../../src/core/document/tree';

describe('presets', () => {
  it('FORMATIVE preset is exactly the registry defaults', () => {
    const b = presetBindings('formative');
    for (const t of TOOLS) expect(b[`tool:${t.meta.id}`]?.[0], t.meta.id).toBe(t.meta.shortcut ? (t.meta.shortcut === '+' ? 'Shift+=' : t.meta.shortcut) : undefined);
    for (const c of COMMANDS) expect(b[`cmd:${c.id}`]?.[0] ?? null, c.id).toBe(c.shortcut ?? null);
  });

  it('neither preset has conflicts and every binding is a valid key for a known action', () => {
    for (const p of PRESETS) {
      const b = presetBindings(p);
      expect(keymapConflicts(b), p).toEqual([]);
      for (const [a, keys] of Object.entries(b)) {
        expect(isKnownAction(a), a).toBe(true);
        for (const k of keys) expect(isValidCombo(k), `${a} ${k}`).toBe(true);
      }
    }
    for (const a of Object.keys(ILLUSTRATOR_CHANGES)) expect(isKnownAction(a), a).toBe(true);
  });

  it('Illustrator preset uses Illustrator keys for implemented features', () => {
    const idx = bindingIndex(presetBindings('illustrator'));
    const expectKey = (k: string, a: string) => expect(idx.get(k), k).toEqual([a]);
    expectKey('V', 'tool:select');
    expectKey('A', 'tool:direct');
    expectKey('P', 'tool:pen');
    expectKey('Shift+`', 'tool:curvature');
    expectKey('Shift+=', 'tool:addAnchor');
    expectKey('-', 'tool:deleteAnchor');
    expectKey('Shift+C', 'tool:convertAnchor');
    expectKey('N', 'tool:pencil');
    expectKey('C', 'tool:scissors');
    expectKey('M', 'tool:rect');
    expectKey('L', 'tool:ellipse');
    expectKey('\\', 'tool:line');
    expectKey('T', 'tool:type');
    // Illustrator's Q and Y are its vector Lasso and Magic Wand, not the pixel ones
    expectKey('Q', 'tool:vectorLasso');
    expectKey('Y', 'tool:vectorWand');
    expect(presetBindings('illustrator')['tool:lasso']).toBeUndefined();
    expect(presetBindings('illustrator')['tool:magicWand']).toBeUndefined();
    expectKey('Shift+M', 'tool:shapeBuilder');
    expectKey('K', 'tool:livePaint');
    expectKey('Shift+O', 'tool:artboard');
    expectKey('G', 'tool:gradient');
    expectKey('I', 'tool:eyedropper');
    expectKey('H', 'tool:hand');
    expectKey('Z', 'tool:zoom');
    expectKey('B', 'tool:brush');
    expectKey('Shift+E', 'tool:eraser');
    expectKey('Mod+J', 'cmd:object.join');
    expectKey('Mod+F', 'cmd:edit.pasteInFront');
    expectKey('Mod+B', 'cmd:edit.pasteInBack');
    expectKey('Mod+Shift+V', 'cmd:edit.pasteInPlace');
    expectKey('Mod+Alt+A', 'cmd:select.allOnArtboard');
    expectKey('Mod+Shift+A', 'cmd:select.deselect');
    expectKey('Mod+G', 'cmd:object.group');
    expectKey('Mod+Shift+G', 'cmd:object.ungroup');
    expectKey('Mod+7', 'cmd:object.clipPath');
    expectKey('Mod+Alt+7', 'cmd:object.releaseClip');
    expectKey('Mod+8', 'cmd:object.compound');
    expectKey('Mod+Alt+Shift+8', 'cmd:object.releaseCompound');
    expectKey('Mod+2', 'cmd:object.lock');
    expectKey('Mod+Alt+2', 'cmd:object.unlockAll');
    expectKey('Mod+3', 'cmd:object.hide');
    expectKey('Mod+Alt+3', 'cmd:object.showAll');
    expectKey('Mod+Shift+O', 'cmd:type.outlines');
    expectKey('Mod+U', 'cmd:view.snap');
    expectKey('Mod+R', 'cmd:view.rulers');
    expectKey('Mod+;', 'cmd:view.guides');
    expectKey("Mod+'", 'cmd:view.grid');
    expectKey('Mod+0', 'cmd:view.fit');
    expectKey('Mod+1', 'cmd:view.actual');
    expectKey('F8', 'cmd:object.symbol.create');
    expectKey('Shift+X', 'cmd:edit.swapColors');
    expectKey('D', 'cmd:edit.defaultColors');
    expectKey('Mod+Alt+Shift+K', 'cmd:edit.keyboardShortcuts');
    expectKey('Mod+Shift+P', 'cmd:file.place');
    expectKey('Mod+Alt+E', 'cmd:file.exportScreens');
    expectKey('F7', 'cmd:window.panel.layers');
    expectKey('F6', 'cmd:window.panel.color');
    expectKey('Shift+F7', 'cmd:window.panel.align');
    expectKey('Mod+Shift+F9', 'cmd:window.panel.align');
    expectKey('Shift+F6', 'cmd:window.panel.appearance');
    expectKey('Mod+Shift+F11', 'cmd:window.panel.symbols');
    expectKey('Mod+T', 'cmd:window.panel.typography');
    expectKey('Mod+Y', 'cmd:view.outline');
    expectKey('Mod+Alt+Y', 'cmd:view.pixelPreview');
    expectKey('Mod+6', 'cmd:select.reselect');
    expectKey('R', 'tool:rotate');
    expectKey('O', 'tool:reflect');
    expectKey('S', 'tool:scale');
    expectKey('Mod+D', 'cmd:object.transformAgain');
    expectKey('Mod+Shift+M', 'cmd:object.transform.move');
    expectKey('Mod+Alt+Shift+D', 'cmd:object.transformEach');
    expectKey('Mod+Alt+W', 'cmd:file.closeAll');
    // zoom in with Ctrl/⌘ and the + key (Shift+= on US keyboards) as well as Ctrl/⌘ + =
    expectKey('Mod+=', 'cmd:view.zoomIn');
    expectKey('Mod+Shift+=', 'cmd:view.zoomIn');
    // type keys (spec table §7)
    expectKey('Mod+Shift+.', 'cmd:type.sizeUp');
    expectKey('Mod+Shift+,', 'cmd:type.sizeDown');
    expectKey('Alt+ArrowRight', 'cmd:type.trackingLoose');
    expectKey('Alt+ArrowLeft', 'cmd:type.trackingTight');
    expectKey('Alt+ArrowUp', 'cmd:type.leadingLess');
    expectKey('Alt+ArrowDown', 'cmd:type.leadingMore');
    expectKey('Alt+Shift+ArrowUp', 'cmd:type.baselineUp');
    expectKey('Alt+Shift+ArrowDown', 'cmd:type.baselineDown');
    expectKey('Mod+Shift+O', 'cmd:type.outlines');
  });

  it('Revert has no key: Illustrator uses F12, which browsers keep for their developer tools', () => {
    for (const p of ['formative', 'illustrator'] as const) {
      const b = presetBindings(p);
      expect(b['cmd:file.revert'] ?? []).toEqual([]);
      expect(bindingIndex(b).get('F12')).toBeUndefined();
    }
    expect(isBrowserReserved('F12')).toBe(true);
  });

  it('Illustrator keys of features this product lacks stay unbound (no misleading shortcuts)', () => {
    const idx = bindingIndex(presetBindings('illustrator'));
    // Mesh, Blend tool, Warp, New Layer, Apply Last Effect, …
    for (const k of ['U', 'W', 'Shift+R', 'Mod+L', 'Mod+Shift+E', 'Mod+Alt+Shift+E']) expect(idx.get(k), k).toBeUndefined();
    // X brings the other colour box (fill/stroke) to the front, as in Illustrator, now that the toolbar proxy exists
    expect(idx.get('X')).toEqual(['cmd:edit.toggleFillStroke']);
  });

  it('Shift+W is the Width tool in both presets (implemented: manual width points)', () => {
    for (const p of ['formative', 'illustrator'] as const) expect(presetBindings(p)['tool:width']).toEqual(['Shift+W']);
  });
});

describe('edits', () => {
  const k0: KeymapState = DEFAULT_KEYMAP;
  it('adds, replaces, removes and resets bindings', () => {
    // add a second key to the pen
    let k = addBinding(k0, 'tool:pen', 'F2');
    expect(effectiveBindings(k)['tool:pen']).toEqual(['P', 'F2']);
    expect(isCustomized(k, 'tool:pen')).toBe(true);
    // taking a key from another action removes it there
    k = addBinding(k, 'tool:pen', 'V');
    const b = effectiveBindings(k);
    expect(b['tool:pen']).toEqual(['P', 'F2', 'V']);
    expect(b['tool:select']).toBeUndefined();
    expect(keymapConflicts(b)).toEqual([]);
    // without replace a conflict is kept (the UI asks first)
    const c = addBinding(k0, 'tool:pen', 'V', false);
    expect(keymapConflicts(effectiveBindings(c))).toEqual([{ combo: 'V', actions: ['tool:select', 'tool:pen'] }]);
    // remove and reset
    k = removeBinding(k, 'tool:pen', 'P');
    expect(effectiveBindings(k)['tool:pen']).toEqual(['F2', 'V']);
    k = resetAction(k, 'tool:pen');
    expect(effectiveBindings(k)['tool:pen']).toEqual(['P']);
    // restoring the preset's keys by hand removes the override
    const back = addBinding(removeBinding(k0, 'tool:pen', 'P'), 'tool:pen', 'P');
    expect(isCustomized(back, 'tool:pen')).toBe(false);
    // removing every key leaves the action unbound
    expect(effectiveBindings(removeBinding(k0, 'cmd:edit.undo', 'Mod+Z'))['cmd:edit.undo']).toBeUndefined();
  });
  it('switching preset clears overrides unless asked to keep them', () => {
    const k = addBinding(k0, 'tool:pen', 'F2');
    expect(setPreset(k, 'illustrator')).toEqual({ preset: 'illustrator', overrides: {} });
    expect(setPreset(k, 'illustrator', true).overrides['tool:pen']).toEqual(['P', 'F2']);
  });
  it('refuses unknown actions and reserved or malformed keys', () => {
    expect(() => addBinding(k0, 'cmd:nope', 'F2')).toThrow('error.keymapUnknownAction');
    for (const bad of ['Escape', 'Tab', 'Enter', 'Space', 'Shift', 'Shift+Mod+A', 'Mod+Mod+A', 'Ctrl+A', 'a', 'F25', 'Hyper+A', ''])
      expect(isValidCombo(bad), bad).toBe(false);
    for (const good of ['A', 'Mod+Alt+Shift+K', 'F1', 'F24', '[', 'Mod+=', 'Shift+`', 'Delete', 'Alt+ArrowLeft']) expect(isValidCombo(good), good).toBe(true);
    expect(isBrowserReserved('Mod+W')).toBe(true);
    expect(isBrowserReserved('Mod+S')).toBe(false);
    // Shift+F5 (Graphic Styles in the Illustrator preset) is a hard reload in Chromium: bound, but flagged
    expect(isBrowserReserved('Shift+F5')).toBe(true);
  });
});

describe('import / export', () => {
  it('round-trips', () => {
    const k = addBinding(addBinding(setPreset(DEFAULT_KEYMAP, 'illustrator'), 'tool:pen', 'F2'), 'cmd:edit.undo', 'F3');
    const r = importKeymap(exportKeymap(k));
    expect(r.keymap).toEqual(k);
    expect(r.dropped).toEqual([]);
  });
  it('treats the file as untrusted: drops unknown actions and bad keys, refuses malformed files', () => {
    const text = JSON.stringify({ format: 'formative-keymap', version: 1, preset: 'formative', overrides: { 'tool:pen': ['F2', 'Escape', 42], 'cmd:evil()': ['F3'], __proto__: ['F4'], constructor: ['F5'] } });
    const r = importKeymap(text);
    expect(r.keymap.overrides).toEqual({ 'tool:pen': ['F2'] });
    expect(Object.getPrototypeOf(r.keymap.overrides)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).F4).toBeUndefined();
    expect(r.dropped.length).toBe(3);
    for (const bad of ['', 'not json', '[]', 'null', '{"format":"x","version":1,"preset":"formative","overrides":{}}', '{"format":"formative-keymap","version":2,"preset":"formative","overrides":{}}', '{"format":"formative-keymap","version":1,"preset":"photoshop","overrides":{}}', '{"format":"formative-keymap","version":1,"preset":"formative","overrides":[]}'])
      expect(() => importKeymap(bad), bad).toThrow(/error\.keymap/);
    expect(() => importKeymap(' '.repeat(300 * 1024))).toThrow('error.keymapTooLarge');
  });
  it('saved preferences are sanitised', () => {
    expect(sanitizeKeymap(undefined)).toEqual(DEFAULT_KEYMAP);
    expect(sanitizeKeymap('x')).toEqual(DEFAULT_KEYMAP);
    expect(sanitizeKeymap({ preset: 'nope', overrides: {} })).toEqual(DEFAULT_KEYMAP);
    expect(sanitizeKeymap({ preset: 'illustrator', overrides: { 'tool:pen': ['F2', 'bad key'] } })).toEqual({ preset: 'illustrator', overrides: { 'tool:pen': ['F2'] } });
  });
});

// ── dispatch: every binding of both presets through real KeyboardEvents ────

const CODE_OF: Record<string, string> = { '[': 'BracketLeft', ']': 'BracketRight', '=': 'Equal', '-': 'Minus', ';': 'Semicolon', "'": 'Quote', '/': 'Slash', '\\': 'Backslash', '`': 'Backquote', ',': 'Comma', '.': 'Period' };
function eventFor(combo: string, mac: boolean): KeyboardEvent {
  const parts = combo.split('+');
  const key = parts.pop() || '=';
  const code = CODE_OF[key] ?? (/^[A-Z]$/.test(key) ? `Key${key}` : /^[0-9]$/.test(key) ? `Digit${key}` : key);
  const mod = parts.includes('Mod');
  return new KeyboardEvent('keydown', {
    key: key.length === 1 ? key.toLowerCase() : key,
    code,
    ctrlKey: mod && !mac,
    metaKey: mod && mac,
    altKey: parts.includes('Alt'),
    shiftKey: parts.includes('Shift'),
    bubbles: true,
    cancelable: true,
  });
}

function setPlatform(p: string) {
  Object.defineProperty(navigator, 'platform', { value: p, configurable: true });
}

describe('dispatch', () => {
  afterEach(() => setPlatform('Linux x86_64'));
  for (const mac of [false, true])
    for (const preset of PRESETS)
      it(`every ${preset} binding reaches its action (${mac ? 'macOS ⌘' : 'Windows/Linux Ctrl'})`, () => {
        setPlatform(mac ? 'MacIntel' : 'Linux x86_64');
        const e = new EditorEngine({ keymap: { preset, overrides: {} } });
        const log: string[] = [];
        e.commandSpy = (id) => (log.push(id), true);
        const off = installShortcuts(e);
        let checked = 0;
        try {
          for (const [action, keys] of Object.entries(effectiveBindings(e.state.keymap)))
            for (const k of keys) {
              e.setTool('select');
              e.store.set({ groupTool: {} });
              log.length = 0;
              window.dispatchEvent(eventFor(k, mac));
              if (action.startsWith('tool:')) expect(e.state.tool, `${k} → ${action}`).toBe(action.slice(5) as ToolId);
              else if (action === 'cmd:edit.paste' || action === 'cmd:edit.pasteInPlace') {
                // nothing copied here yet: the key goes to the browser's paste event (system clipboard), in the right mode
                expect(log, `${k} → ${action}`).toEqual([]);
                expect(takePendingPaste(), `${k} → ${action}`).toEqual({ inPlace: action === 'cmd:edit.pasteInPlace' });
              } else expect(log, `${k} → ${action}`).toEqual([action.slice(4)]);
              checked++;
            }
        } finally {
          off();
        }
        expect(checked).toBeGreaterThan(60);
      });

  it('on macOS Ctrl is not ⌘; nothing fires while typing in a field or composing with an IME', () => {
    setPlatform('MacIntel');
    const e = new EditorEngine();
    const log: string[] = [];
    e.commandSpy = (id) => (log.push(id), true);
    const off = installShortcuts(e);
    try {
      window.dispatchEvent(eventFor('Mod+Z', false)); // Ctrl+Z on a Mac
      expect(log).toEqual([]);
      window.dispatchEvent(eventFor('Mod+Z', true));
      expect(log).toEqual(['edit.undo']);
      const input = document.createElement('input');
      document.body.appendChild(input);
      input.dispatchEvent(eventFor('V', true));
      expect(e.state.tool).toBe('select');
      input.dispatchEvent(eventFor('P', false));
      expect(e.state.tool).toBe('select');
      const ime = new KeyboardEvent('keydown', { key: 'Process', code: 'KeyP', isComposing: true, bubbles: true });
      window.dispatchEvent(ime);
      expect(e.state.tool).toBe('select');
      input.remove();
    } finally {
      off();
    }
  });

  it('a customised key takes effect immediately and the old one stops working', () => {
    const e = new EditorEngine();
    const off = installShortcuts(e);
    try {
      e.store.set({ keymap: addBinding(removeBinding(e.state.keymap, 'tool:pen', 'P'), 'tool:pen', 'F2') });
      window.dispatchEvent(eventFor('P', false));
      expect(e.state.tool).toBe('select');
      window.dispatchEvent(eventFor('F2', false));
      expect(e.state.tool).toBe('pen');
    } finally {
      off();
    }
  });

  it('arrow keys on a focused slider change the slider, not the selection (no nudge)', () => {
    const e = new EditorEngine();
    let doc = createDocument({ width: 200, height: 200 });
    const r = createShape({ kind: 'rect', x: 10, y: 10, width: 50, height: 50, radius: 0 });
    doc = insertNode(doc, r);
    const s = e.openDocument(doc, new RenderResources(monoMeasurer));
    s.setSelection([r.id]);
    const off = installShortcuts(e);
    const range = document.createElement('input');
    range.type = 'range';
    document.body.appendChild(range);
    try {
      const x = () => s.doc.nodes[r.id].transform[4];
      const before = x();
      for (const k of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']) {
        const ev = eventFor(k, false);
        range.dispatchEvent(ev);
        expect(ev.defaultPrevented, k).toBe(false);
      }
      expect(x()).toBe(before);
      // the same key outside the slider nudges as before
      window.dispatchEvent(eventFor('ArrowLeft', false));
      expect(x()).toBe(before - 1);
    } finally {
      range.remove();
      off();
    }
  });

  it('every action can be listed in the settings', () => {
    expect(allActions().length).toBe(TOOLS.length + COMMANDS.length);
  });
});
