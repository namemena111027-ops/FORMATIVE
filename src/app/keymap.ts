/**
 * Customisable keyboard shortcuts.
 *
 * A keymap is a preset (FORMATIVE's own defaults, or an Illustrator-style set)
 * plus the user's overrides. Every action — a command or a tool — maps to zero
 * or more key combinations in the canonical form `Mod+Alt+Shift+Key`, where Mod
 * is Ctrl on Windows/Linux and ⌘ on macOS.
 *
 * The Illustrator-style preset only binds features this product actually
 * implements; Illustrator keys whose feature is missing here (Free Transform
 * Mesh U, Blend W, …) are left unbound instead of pointing at
 * something else. Illustrator keys that browsers keep for themselves (Revert
 * F12 opens the developer tools) are not bound either.
 */
import { COMMANDS } from './commands';
import { TOOLS } from '../tools/registry';
import type { ToolId } from './types';

export type ActionId = string;
export type PresetId = 'formative' | 'illustrator';
export const PRESETS: PresetId[] = ['formative', 'illustrator'];

export interface KeymapState {
  preset: PresetId;
  /** action → bindings replacing the preset's (an empty list removes them) */
  overrides: Record<ActionId, string[]>;
}

export const DEFAULT_KEYMAP: KeymapState = { preset: 'formative', overrides: {} };

export const cmdAction = (id: string): ActionId => `cmd:${id}`;
export const toolAction = (id: ToolId): ActionId => `tool:${id}`;

const MOD_ORDER = ['Mod', 'Alt', 'Shift'] as const;
const NAMED_KEYS = new Set([
  'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Insert',
  ...Array.from({ length: 24 }, (_, i) => `F${i + 1}`),
]);
const PUNCT = new Set(['[', ']', '=', '-', ';', "'", '/', '\\', '`', ',', '.']);

/** Canonical form: modifier order Mod, Alt, Shift; '+' alone means Shift+=. */
export function normalizeCombo(s: string): string {
  if (s === '+') return 'Shift+=';
  const parts = s.split('+');
  // "Mod++" style (plus as the key) is not used; an empty last part means the key was '+'
  const key = parts.pop() || '=';
  const mods = MOD_ORDER.filter((m) => parts.includes(m));
  return [...mods, key.length === 1 ? key.toUpperCase() : key].join('+');
}

/** A combination this product can bind (Escape, Tab, Enter and bare Space stay reserved). */
export function isValidCombo(c: string): boolean {
  if (typeof c !== 'string' || c.length > 40) return false;
  const parts = c.split('+');
  const key = parts.pop()!;
  if (parts.some((p) => !(MOD_ORDER as readonly string[]).includes(p))) return false;
  if (new Set(parts).size !== parts.length) return false;
  if (normalizeCombo(c) !== c) return false;
  return /^[A-Z0-9]$/.test(key) || PUNCT.has(key) || NAMED_KEYS.has(key);
}

/**
 * Combinations a browser tab usually cannot receive (the browser handles them
 * first). They can still be bound — they work in the installed app window —
 * but the settings show a warning.
 */
const BROWSER_RESERVED = new Set(['Shift+F5', 'Mod+F5', 'Mod+N', 'Mod+T', 'Mod+W', 'Mod+Shift+N', 'Mod+Shift+T', 'Mod+Shift+W', 'Mod+Q', 'Mod+Shift+Q', 'F1', 'F5', 'F6', 'F7', 'F10', 'F11', 'F12', 'Mod+Shift+J', 'Mod+Shift+I', 'Mod+Shift+Delete',
  // Chrome and Edge (Windows, Linux) and Firefox (Windows) switch tabs with Ctrl+1…9
  'Mod+1', 'Mod+2', 'Mod+3', 'Mod+4', 'Mod+5', 'Mod+6', 'Mod+7', 'Mod+8', 'Mod+9']);
export const isBrowserReserved = (c: string): boolean => BROWSER_RESERVED.has(c);

export function allActions(): ActionId[] {
  return [...TOOLS.map((t) => toolAction(t.meta.id)), ...COMMANDS.map((c) => cmdAction(c.id))];
}
const KNOWN = (() => {
  let set: Set<string> | null = null;
  return () => (set ??= new Set(allActions()));
})();
export const isKnownAction = (a: string): boolean => KNOWN().has(a);

function formativeDefaults(): Record<ActionId, string[]> {
  const m: Record<ActionId, string[]> = {};
  for (const t of TOOLS) if (t.meta.shortcut) m[toolAction(t.meta.id)] = [normalizeCombo(t.meta.shortcut)];
  for (const c of COMMANDS) if (c.shortcut) m[cmdAction(c.id)] = [c.shortcut, ...(c.moreShortcuts ?? [])].map(normalizeCombo);
  return m;
}

/**
 * Differences of the Illustrator-style preset from FORMATIVE's defaults
 * (Illustrator's published default shortcuts; Windows Ctrl = macOS ⌘).
 * An empty list unbinds a FORMATIVE key whose Illustrator meaning is a
 * different, unimplemented feature.
 */
export const ILLUSTRATOR_CHANGES: Record<ActionId, string[]> = {
  // tools
  'tool:rect': ['M'],
  'tool:ellipse': ['L'],
  'tool:lasso': [], // L is the Ellipse tool in Illustrator
  'tool:vectorLasso': ['Q'], // Q is the Lasso in Illustrator; in FORMATIVE's own keys Q is Quick Mask, as in Photoshop
  'cmd:select.quickMask': [],
  'tool:magicWand': [], // W is the Blend tool in Illustrator (not implemented); Y is the (vector) Magic Wand, also Y here
  'tool:scissors': ['C'],
  'tool:eraser': ['Shift+E'],
  'tool:marqueeRect': [], // M is the Rectangle tool in Illustrator
  'tool:crop': [], // C is Scissors in Illustrator
  'tool:clone': [], // S is Scale in Illustrator
  'tool:dodge': [], // O is Reflect in Illustrator
  'tool:rotate': ['R'],
  'tool:reflect': ['O'],
  'tool:scale': ['S'],
  'tool:freeTransform': ['E'], // FORMATIVE's E is the Eraser (Shift+E here, as in Illustrator)
  // commands
  'cmd:edit.toggleFillStroke': ['X'], // X brings the fill or the stroke box to the front; Shift+X swaps them
  'cmd:object.join': ['Mod+J'],
  'cmd:layer.viaCopy': [], // Ctrl+J is Join in Illustrator
  'cmd:edit.duplicate': [], // Ctrl+D is Transform Again in Illustrator
  'cmd:object.transformAgain': ['Mod+D'],
  'cmd:view.snap': ['Mod+U'], // Smart Guides
  'cmd:view.makeGuides': ['Mod+5'], // a browser tab switch in most browsers (the editor warns); the View menu always works
  'cmd:view.releaseGuides': ['Mod+Alt+5'],
  'cmd:image.adjust.hueSaturation': [], // Ctrl+U is Smart Guides in Illustrator
  'cmd:image.adjust.levels': [], // Ctrl+L is New Layer in Illustrator
  'cmd:file.export': [], // Shift+Ctrl+E is Apply Last Effect in Illustrator (not implemented); Alt+Ctrl+E is Export for Screens (file.exportScreens, the same key in both presets)
  'cmd:file.quickPng': [], // Ctrl+Alt+Shift+E is Apply Last Effect… in Illustrator (not implemented)
  'cmd:edit.fillPixels': [], // Shift+F5 is the Graphic Styles panel in Illustrator (bound below)
  'cmd:select.feather': [], // Shift+F6 is the Appearance panel in Illustrator
  'cmd:layer.newPixel': [], // Ctrl+Shift+N is New from Template in Illustrator
  'cmd:file.templates': ['Mod+Shift+N'],
  'cmd:edit.swapColors': ['Shift+X'], // X brings the fill or the stroke box to the front (edit.toggleFillStroke)
  'cmd:edit.preferences': ['Mod+K'], // Ctrl+K is Preferences in Illustrator…
  'cmd:edit.palette': ['Mod+Alt+K'], // …so the command search moves to Ctrl+Alt+K
  // Window menu panels
  'cmd:window.panel.layers': ['F7'],
  'cmd:window.panel.color': ['F6'],
  'cmd:window.panel.align': ['Shift+F7', 'Mod+Shift+F9'], // Align and Pathfinder share one panel here
  'cmd:window.panel.appearance': ['Shift+F6'],
  'cmd:window.panel.graphicStyles': ['Shift+F5'],
  'cmd:window.panel.symbols': ['Mod+Shift+F11'],
  'cmd:window.panel.typography': ['Mod+T', 'Mod+Alt+T'], // Character and Paragraph share one panel here
  'cmd:window.panel.opentype': ['Mod+Alt+Shift+T'],
};

export function presetBindings(preset: PresetId): Record<ActionId, string[]> {
  const base = formativeDefaults();
  if (preset === 'illustrator') for (const [a, keys] of Object.entries(ILLUSTRATOR_CHANGES)) base[a] = keys.slice();
  for (const a of Object.keys(base)) if (!base[a].length) delete base[a];
  return base;
}

/** Effective bindings: preset + overrides. */
export function effectiveBindings(k: KeymapState): Record<ActionId, string[]> {
  const out = presetBindings(k.preset);
  for (const [a, keys] of Object.entries(k.overrides)) {
    if (!isKnownAction(a)) continue;
    if (keys.length) out[a] = keys.slice();
    else delete out[a];
  }
  return out;
}

/** combo → actions bound to it (more than one is a conflict) */
export function bindingIndex(bindings: Record<ActionId, string[]>): Map<string, ActionId[]> {
  const idx = new Map<string, ActionId[]>();
  for (const [a, keys] of Object.entries(bindings)) for (const k of keys) idx.set(k, [...(idx.get(k) ?? []), a]);
  return idx;
}

export function keymapConflicts(bindings: Record<ActionId, string[]>): Array<{ combo: string; actions: ActionId[] }> {
  return [...bindingIndex(bindings)].filter(([, a]) => a.length > 1).map(([combo, actions]) => ({ combo, actions }));
}

// ── edits (pure; the UI stores the result) ─────────────────────────────────

function withOverride(k: KeymapState, action: ActionId, keys: string[]): KeymapState {
  const preset = presetBindings(k.preset)[action] ?? [];
  const overrides = { ...k.overrides };
  if (keys.length === preset.length && keys.every((x, i) => x === preset[i])) delete overrides[action];
  else overrides[action] = keys;
  return { ...k, overrides };
}

/**
 * Bind `combo` to `action`. With `replace`, the combination is removed from
 * any other action that had it (otherwise the caller shows the conflict first).
 */
export function addBinding(k: KeymapState, action: ActionId, combo: string, replace = true): KeymapState {
  if (!isKnownAction(action)) throw new Error('error.keymapUnknownAction');
  if (!isValidCombo(combo)) throw new Error('error.keymapInvalidKey');
  const eff = effectiveBindings(k);
  let next = k;
  if (replace)
    for (const [a, keys] of Object.entries(eff))
      if (a !== action && keys.includes(combo)) next = withOverride(next, a, keys.filter((x) => x !== combo));
  const cur = effectiveBindings(next)[action] ?? [];
  return cur.includes(combo) ? next : withOverride(next, action, [...cur, combo]);
}

export function removeBinding(k: KeymapState, action: ActionId, combo: string): KeymapState {
  const cur = effectiveBindings(k)[action] ?? [];
  return withOverride(k, action, cur.filter((x) => x !== combo));
}

export function resetAction(k: KeymapState, action: ActionId): KeymapState {
  const overrides = { ...k.overrides };
  delete overrides[action];
  return { ...k, overrides };
}

export function setPreset(k: KeymapState, preset: PresetId, keepOverrides = false): KeymapState {
  return { preset, overrides: keepOverrides ? k.overrides : {} };
}

/** Actions that currently differ from the preset. */
export const isCustomized = (k: KeymapState, action: ActionId): boolean => action in k.overrides;

// ── import / export ────────────────────────────────────────────────────────

const FORMAT = 'formative-keymap';
const MAX_IMPORT_BYTES = 256 * 1024;

export function exportKeymap(k: KeymapState): string {
  return JSON.stringify({ format: FORMAT, version: 1, preset: k.preset, overrides: k.overrides }, null, 2);
}

/**
 * Parse an imported keymap file (untrusted). Unknown actions and invalid key
 * names are dropped and reported; anything else malformed is refused.
 */
export function importKeymap(text: string): { keymap: KeymapState; dropped: string[] } {
  if (text.length > MAX_IMPORT_BYTES) throw new Error('error.keymapTooLarge');
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('error.keymapInvalid');
  }
  if (!raw || typeof raw !== 'object') throw new Error('error.keymapInvalid');
  const o = raw as Record<string, unknown>;
  if (o.format !== FORMAT || o.version !== 1) throw new Error('error.keymapInvalid');
  if (!PRESETS.includes(o.preset as PresetId)) throw new Error('error.keymapInvalid');
  if (!o.overrides || typeof o.overrides !== 'object' || Array.isArray(o.overrides)) throw new Error('error.keymapInvalid');
  const dropped: string[] = [];
  const overrides: Record<ActionId, string[]> = Object.create(null);
  for (const [a, keys] of Object.entries(o.overrides as Record<string, unknown>)) {
    if (!isKnownAction(a) || !Array.isArray(keys)) {
      dropped.push(a);
      continue;
    }
    const good = keys.filter((x): x is string => typeof x === 'string' && isValidCombo(x)).slice(0, 8);
    if (good.length !== keys.length) dropped.push(`${a}: ${keys.filter((x) => !good.includes(x as string)).join(', ')}`);
    overrides[a] = [...new Set(good)];
  }
  return { keymap: { preset: o.preset as PresetId, overrides: { ...overrides } }, dropped };
}

/** Saved preferences are untrusted too: fall back to defaults when they do not parse. */
export function sanitizeKeymap(v: unknown): KeymapState {
  try {
    if (!v || typeof v !== 'object') return DEFAULT_KEYMAP;
    return importKeymap(JSON.stringify({ format: FORMAT, version: 1, ...(v as object) })).keymap;
  } catch {
    return DEFAULT_KEYMAP;
  }
}
