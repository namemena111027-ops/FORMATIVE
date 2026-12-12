import type { EditorEngine } from './engine';
import { runCommand, TEXT_EDIT_COMMANDS } from './commands';
import { TOOLBAR } from '../tools/registry';
import type { ToolId } from './types';
import { exitIsolation } from './ops/isolation';
import { hasInternalClip, preferSystemPaste } from './ops/clipboard';
import { type ActionId, type KeymapState, PRESETS, bindingIndex, cmdAction, effectiveBindings, keymapConflicts, normalizeCombo, presetBindings, toolAction } from './keymap';

/** commands that repeat while their key is held (everything else fires once per press) */
const REPEATABLE = new Set(['view.zoomIn', 'view.zoomOut', 'edit.brushSizeUp', 'edit.brushSizeDown', 'edit.undo', 'edit.redo', ...[...TEXT_EDIT_COMMANDS].filter((c) => !/Caps|script/.test(c))]);

/**
 * Centralised shortcut registry (§18, §58). One window-level listener; tools
 * get first refusal for keys like Enter/Esc/arrows; nothing fires while the
 * user types in a field or composes with an IME (注音/拼音).
 */

export const isMac = (): boolean => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test((navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ?? navigator.platform ?? navigator.userAgent);

const CODE_KEYS: Record<string, string> = {
  BracketLeft: '[', BracketRight: ']', Equal: '=', Minus: '-', Semicolon: ';', Quote: "'", Slash: '/', Backslash: '\\', Backquote: '`', Comma: ',', Period: '.',
  NumpadAdd: '=', NumpadSubtract: '-',
};

export function keyName(e: KeyboardEvent): string {
  if (e.code in CODE_KEYS) return CODE_KEYS[e.code];
  if (e.code.startsWith('Key')) return e.code.slice(3);
  if (e.code.startsWith('Digit')) return e.code.slice(5);
  if (e.key === 'Backspace' || e.key === 'Delete') return 'Delete';
  if (e.key === ' ') return 'Space';
  return e.key.length === 1 ? e.key.toUpperCase() : e.key;
}

export function comboOf(e: KeyboardEvent): string {
  const mac = isMac();
  const mod = mac ? e.metaKey : e.ctrlKey;
  // the other platform modifier (Ctrl on macOS, the Windows/Super key elsewhere) is not bindable:
  // it is kept in the combo so that e.g. Ctrl+Z on a Mac never fires the plain Z binding
  const other = mac ? e.ctrlKey && 'Ctrl' : e.metaKey && 'Meta';
  return [other, mod && 'Mod', e.altKey && 'Alt', e.shiftKey && 'Shift', keyName(e)].filter(Boolean).join('+');
}

/** Canonical form: modifier order Mod, Alt, Shift; '+' means Shift+=. */
export const normalize = normalizeCombo;

export function displayShortcut(s: string): string {
  const mac = isMac();
  const n = normalize(s);
  if (!mac) return n.replace('Mod', 'Ctrl');
  return n.replace('Mod+', '⌘').replace('Alt+', '⌥').replace('Shift+', '⇧').replace('Delete', '⌫');
}

// the dispatch index follows the user's keymap; rebuilt only when it changes
let cachedFor: KeymapState | null = null;
let cachedBindings: Record<ActionId, string[]> = {};
let cachedIndex = new Map<string, ActionId[]>();
function current(k: KeymapState) {
  if (k !== cachedFor) {
    cachedFor = k;
    cachedBindings = effectiveBindings(k);
    cachedIndex = bindingIndex(cachedBindings);
  }
  return { bindings: cachedBindings, index: cachedIndex };
}

/** Bindings of an action in a keymap (for menus, tooltips and the settings). */
export function bindingsOf(k: KeymapState, action: ActionId): string[] {
  return current(k).bindings[action] ?? [];
}
export const commandShortcut = (k: KeymapState, id: string): string | undefined => bindingsOf(k, cmdAction(id))[0];
export const toolShortcut = (k: KeymapState, id: ToolId): string | undefined => bindingsOf(k, toolAction(id))[0];

/** Conflicting bindings of the built-in presets (tested in CI). */
export function shortcutConflicts(): string[] {
  const out: string[] = [];
  for (const p of PRESETS) for (const c of keymapConflicts(presetBindings(p))) out.push(`${p} ${c.combo}: ${c.actions.join(' / ')}`);
  return out;
}

export function isTypingTarget(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  if (t.isContentEditable) return true;
  const tag = t.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (t as HTMLInputElement).type;
    return !['checkbox', 'radio', 'range', 'button', 'color'].includes(type);
  }
  return false;
}

/** Tool for a key: pressing the key of a tool group again re-selects the group's remembered tool. */
function toolForKey(engine: EditorEngine, actions: ActionId[] | undefined): ToolId | null {
  const a = actions?.find((x) => x.startsWith('tool:'));
  if (!a) return null;
  const id = a.slice(5) as ToolId;
  const group = TOOLBAR.find((g) => g.tools.includes(id));
  if (group && group.tools.length > 1 && engine.state.groupTool[group.group] && group.tools[0] === id) return engine.state.groupTool[group.group];
  return id;
}

/**
 * While typing in a text object: the command bound to this key if it is a
 * type adjustment (font size, tracking / kerning, leading, baseline shift,
 * caps, superscript); the text box runs it instead of its own key handling.
 */
export function textEditCommand(engine: EditorEngine, e: KeyboardEvent): string | null {
  if (e.isComposing || e.keyCode === 229) return null;
  const actions = current(engine.state.keymap).index.get(comboOf(e)) ?? [];
  const id = actions.find((a) => a.startsWith('cmd:') && TEXT_EDIT_COMMANDS.has(a.slice(4)))?.slice(4);
  if (!id || (e.repeat && !REPEATABLE.has(id))) return null;
  return id;
}

/** keys a focused slider uses itself: they change its value instead of nudging the selection */
const SLIDER_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']);
const isSliderKey = (e: KeyboardEvent) => e.target instanceof HTMLInputElement && e.target.type === 'range' && SLIDER_KEYS.has(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey;

/** Commands that may fire while a text field has focus (they never conflict with text editing). */
const GLOBAL_IN_FIELDS = new Set(['file.save', 'file.saveAs', 'file.export', 'file.new', 'file.open', 'file.quickPng', 'edit.palette', 'edit.keyboardShortcuts']);

let springTool: ToolId | null = null;

/** a Ctrl/⌘+V that is waiting for the browser's paste event */
let pendingPaste: { inPlace: boolean; timer: ReturnType<typeof setTimeout> } | null = null;

function armSystemPaste(engine: EditorEngine, cmd: string): void {
  if (pendingPaste) clearTimeout(pendingPaste.timer);
  const timer = setTimeout(() => {
    pendingPaste = null;
    if (hasInternalClip()) runCommand(engine, cmd);
  }, 150);
  pendingPaste = { inPlace: cmd === 'edit.pasteInPlace', timer };
}

/** Called by the paste event handler: whether a Ctrl/⌘+V asked for Paste in Place (and cancels its fallback). */
export function takePendingPaste(): { inPlace: boolean } {
  const p = pendingPaste;
  pendingPaste = null;
  if (p) clearTimeout(p.timer);
  return { inPlace: !!p?.inPlace };
}

export function installShortcuts(engine: EditorEngine): () => void {
  const down = (e: KeyboardEvent) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (engine.state.dialog || engine.state.palette) return;
    if (isTypingTarget(e.target)) {
      // document-level commands still work from inside a field (text editing keys stay native)
      const combo = comboOf(e);
      const id = current(engine.state.keymap).index.get(combo)?.find((a) => a.startsWith('cmd:'))?.slice(4);
      if (id && GLOBAL_IN_FIELDS.has(id) && !(e.target instanceof HTMLTextAreaElement && engine.state.activeTextNode && id === 'edit.palette')) {
        e.preventDefault();
        (e.target as HTMLElement).blur();
        runCommand(engine, id);
      }
      return;
    }
    if (isSliderKey(e)) return;
    const ctx = engine.toolContext();
    // a tool in the middle of a drag may claim Space (e.g. the pen moves the anchor being placed)
    if (e.code === 'Space' && !springTool && engine.tool().key?.(ctx, e)) {
      e.preventDefault();
      return;
    }
    // spring-loaded hand tool
    if (e.code === 'Space' && !e.repeat && !springTool && engine.state.tool !== 'hand') {
      springTool = engine.state.tool;
      engine.setTool('hand', { spring: true });
      e.preventDefault();
      return;
    }
    if (engine.tool().key?.(ctx, e)) {
      e.preventDefault();
      return;
    }
    if (e.key === 'Escape') {
      const s = engine.active();
      const busy = !!s?.inTransaction || !!engine.state.contextMenu;
      engine.tool().cancel?.(ctx);
      engine.store.set({ contextMenu: null });
      // Esc with nothing else to cancel leaves isolation mode one level
      if (!busy && s?.isolated) exitIsolation(engine, 'up');
      engine.ui.requestRender();
      return;
    }
    const combo = comboOf(e);
    const actions = current(engine.state.keymap).index.get(combo);
    const cmd = actions?.find((a) => a.startsWith('cmd:'))?.slice(4) ?? (combo === 'Mod+Y' && !actions ? 'edit.redo' : undefined);
    if (cmd) {
      if ((cmd === 'edit.paste' || cmd === 'edit.pasteInPlace') && !e.repeat && preferSystemPaste()) {
        // let the browser's paste event through (it carries the system clipboard, e.g. a screenshot);
        // the viewport handles it. Without one (some browsers send none outside text fields), paste ours.
        armSystemPaste(engine, cmd);
        return;
      }
      e.preventDefault();
      if (e.repeat && !REPEATABLE.has(cmd)) return;
      runCommand(engine, cmd);
      return;
    }
    const t = toolForKey(engine, actions);
    if (t && !e.repeat) {
      e.preventDefault();
      engine.setTool(t);
    }
  };
  const up = (e: KeyboardEvent) => {
    if (!springTool && engine.tool().keyUp?.(engine.toolContext(), e)) return;
    if (e.code === 'Space' && springTool) {
      engine.setTool(springTool, { spring: true });
      springTool = null;
    }
  };
  const blur = () => {
    // window lost focus: abort drags safely (§49)
    engine.tool().cancel?.(engine.toolContext());
    if (springTool) {
      engine.setTool(springTool);
      springTool = null;
    }
  };
  window.addEventListener('keydown', down);
  window.addEventListener('keyup', up);
  window.addEventListener('blur', blur);
  return () => {
    window.removeEventListener('keydown', down);
    window.removeEventListener('keyup', up);
    window.removeEventListener('blur', blur);
  };
}
