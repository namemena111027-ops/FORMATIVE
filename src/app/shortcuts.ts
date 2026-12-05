import type { EditorEngine } from './engine';
import { COMMANDS, runCommand } from './commands';
import { TOOLS, TOOLBAR } from '../tools/registry';
import type { ToolId } from './types';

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
  const mod = isMac() ? e.metaKey : e.ctrlKey;
  return [mod && 'Mod', e.altKey && 'Alt', e.shiftKey && 'Shift', keyName(e)].filter(Boolean).join('+');
}

/** Canonical form: modifier order Mod, Alt, Shift; '+' means Shift+=. */
export function normalize(s: string): string {
  if (s === '+') return 'Shift+=';
  const parts = s.split('+').filter(Boolean);
  const key = parts.pop()!;
  const mods = ['Mod', 'Alt', 'Shift'].filter((m) => parts.includes(m));
  return [...mods, key.length === 1 ? key.toUpperCase() : key].join('+');
}

export function displayShortcut(s: string): string {
  const mac = isMac();
  const n = normalize(s);
  if (!mac) return n.replace('Mod', 'Ctrl');
  return n.replace('Mod+', '⌘').replace('Alt+', '⌥').replace('Shift+', '⇧').replace('Delete', '⌫');
}

const commandKeys = new Map<string, string>();
for (const c of COMMANDS) if (c.shortcut) commandKeys.set(normalize(c.shortcut), c.id);
const toolKeys = new Map<string, ToolId[]>();
for (const t of TOOLS) {
  if (!t.meta.shortcut) continue;
  const k = normalize(t.meta.shortcut);
  toolKeys.set(k, [...(toolKeys.get(k) ?? []), t.meta.id]);
}

/** Duplicate bindings across commands and tools (tested in CI). */
export function shortcutConflicts(): string[] {
  const seen = new Map<string, string>();
  const out: string[] = [];
  for (const c of COMMANDS)
    if (c.shortcut) {
      const k = normalize(c.shortcut);
      if (seen.has(k)) out.push(`${k}: ${seen.get(k)} / ${c.id}`);
      seen.set(k, c.id);
    }
  for (const [k, ids] of toolKeys) {
    if (seen.has(k)) out.push(`${k}: ${seen.get(k)} / tool ${ids.join(',')}`);
    if (ids.length > 1) out.push(`${k}: tools ${ids.join(',')}`);
  }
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

/** Tool shortcut with Shift cycling inside a tool group (e.g. Shift+M toggles marquee shapes). */
function toolForKey(engine: EditorEngine, combo: string): ToolId | null {
  const ids = toolKeys.get(combo);
  if (ids?.length) {
    const id = ids[0];
    const group = TOOLBAR.find((g) => g.tools.includes(id));
    // pressing the key of the current group again re-selects the group's remembered tool
    if (group && group.tools.length > 1 && engine.state.groupTool[group.group] && group.tools[0] === id) return engine.state.groupTool[group.group];
    return id;
  }
  return null;
}

/** Commands that may fire while a text field has focus (they never conflict with text editing). */
const GLOBAL_IN_FIELDS = new Set(['file.save', 'file.saveAs', 'file.export', 'file.new', 'file.open', 'file.quickPng', 'edit.palette']);

let springTool: ToolId | null = null;

export function installShortcuts(engine: EditorEngine): () => void {
  const down = (e: KeyboardEvent) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (engine.state.dialog || engine.state.palette) return;
    if (isTypingTarget(e.target)) {
      // document-level commands still work from inside a field (text editing keys stay native)
      const combo = comboOf(e);
      const id = commandKeys.get(combo);
      if (id && GLOBAL_IN_FIELDS.has(id) && !(e.target instanceof HTMLTextAreaElement && engine.state.activeTextNode && id === 'edit.palette')) {
        e.preventDefault();
        (e.target as HTMLElement).blur();
        runCommand(engine, id);
      }
      return;
    }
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
      engine.tool().cancel?.(ctx);
      engine.store.set({ contextMenu: null });
      engine.ui.requestRender();
      return;
    }
    const combo = comboOf(e);
    const cmd = commandKeys.get(combo) ?? (combo === 'Mod+Y' ? 'edit.redo' : undefined);
    if (cmd) {
      e.preventDefault();
      runCommand(engine, cmd);
      return;
    }
    const t = toolForKey(engine, combo);
    if (t && !e.repeat) {
      e.preventDefault();
      engine.setTool(t);
      return;
    }
    if (combo === 'X') {
      engine.setColors({ fill: engine.state.stroke, stroke: engine.state.fill });
      return;
    }
    if (combo === 'D') {
      engine.setColors({ fill: { r: 255, g: 255, b: 255, a: 1 }, stroke: { r: 0, g: 0, b: 0, a: 1 } });
      return;
    }
    if (combo === '[' || combo === ']') {
      // brush size
      const k = combo === ']' ? 1.15 : 1 / 1.15;
      engine.setOptions((o) => ({ brush: { ...o.brush, size: Math.max(1, Math.min(2000, o.brush.size * k)) }, eraser: { ...o.eraser, size: Math.max(1, Math.min(2000, o.eraser.size * k)) }, clone: { ...o.clone, size: Math.max(1, Math.min(2000, o.clone.size * k)) }, tone: { ...o.tone, size: Math.max(1, Math.min(2000, o.tone.size * k)) } }));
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
