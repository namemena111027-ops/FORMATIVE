import type { EditorEngine } from './engine';
import type { DocSession } from './session';
import type { Adjustment, Effect } from '../core/document/types';
import type { EditorState, Workspace } from './types';
import { FILTERS } from '../features/filterRegistry';
import * as vec from './ops/vector';
import * as lay from './ops/layers';
import { flattenImage, mergeCandidates, mergeLayers, mergeVisible } from './ops/merge';
import * as docOps from './ops/document';
import * as sel from './ops/selection';
import { SAME_KINDS, selectSame, reselect } from './ops/selectSame';
import { transformAgain } from './ops/transform';
import { rasterizeNode, newRasterLayer, paintTarget } from './ops/raster';
import { copySelection, pasteInternal, hasInternalClip, writeSystemClipboard } from './ops/clipboard';
import { exportDocument, download, importFiles, packageBytes } from './ops/io';
import { defaultProxy, swapProxy } from './ops/colorProxy';
import { changeCase } from './ops/findReplace';
import { textToOutlines, convertWidth, toggleWritingMode } from './ops/fonts';
import * as sym from './ops/symbols';
import * as live from './ops/live';
import * as pfx from './ops/pathEffects';
import { PATH_EFFECT_TYPES } from '../core/geometry/vectorEffects';
import { endTextEdit, currentTextStyle, toggleTextOption, nudgeText } from './ops/text';
import { enterIsolation, exitIsolation, isolationScope } from './ops/isolation';
import { chosenGuide, deleteGuide, guideablePaths, isPathGuide, makeGuides, releaseGuides } from './ops/guides';
import { canMakeOpacityMask, makeOpacityMask, releaseOpacityMask } from './ops/opacityMask';
import { PANEL_IDS, type PanelId, defaultPanelStates, findPanel, iconicView, isPanelShown, layoutFor, placePanel, setActiveTab } from './panelLayout';
import { createTrimMarks } from './ops/trimMarks';
import { releasableGroup, releaseToLayers } from './ops/releaseLayers';
import { splitGridTargets } from './ops/splitGrid';
import { traceSource } from './ops/generateVector';
import { canDrawInside } from './ops/drawMode';

export type MenuId = 'file' | 'edit' | 'image' | 'object' | 'layer' | 'type' | 'select' | 'filter' | 'effect' | 'view' | 'window' | 'help';
/** Every command group, menus first (the shortcut list filters by these). */
export const COMMAND_GROUPS: MenuId[] = ['file', 'edit', 'object', 'type', 'select', 'effect', 'image', 'layer', 'filter', 'view', 'window', 'help'];
/**
 * The menu bar: Illustrator's nine menus in its order (File Edit Object Type
 * Select Effect View Window Help). FORMATIVE's raster command groups have no
 * menu of their own: Image and Layer are submenus at the end of Object, and
 * the filter categories close the Effect menu (where Illustrator lists its
 * raster effects).
 */
export const MENUS: MenuId[] = ['file', 'edit', 'object', 'type', 'select', 'effect', 'view', 'window', 'help'];

/** Where a command shows in the menu bar: its menu and submenu path (submenus nest with '>'). */
export function menuPlacement(c: Pick<Command, 'menu' | 'sub'>): { menu: MenuId; sub?: string } {
  if (c.menu === 'image' || c.menu === 'layer') return { menu: 'object', sub: c.sub ? `menu.${c.menu}>${c.sub}` : `menu.${c.menu}` };
  if (c.menu === 'filter') return { menu: 'effect', sub: c.sub };
  return { menu: c.menu, sub: c.sub };
}

/** The commands of one menu as the menu bar lists them: its own commands, then those placed into it (submenus last). */
export function menuCommands(menu: MenuId): Command[] {
  const own = COMMANDS.filter((c) => c.menu === menu && !c.hidden);
  const placed = COMMANDS.filter((c) => c.menu !== menu && !c.hidden && menuPlacement(c).menu === menu);
  const groups = new Map<string, Command[]>();
  for (const c of placed) {
    const head = menuPlacement(c).sub?.split('>')[0] ?? '';
    groups.set(head, [...(groups.get(head) ?? []), c]);
  }
  // each placed group starts after a separator
  const tail = [...groups.values()].flatMap((list) => list.map((c, i) => ({ ...c, sub: menuPlacement(c).sub, sep: i === 0 ? true : c.sep })));
  return [...own, ...tail];
}

/** UI brightness levels, darkest first (the menu bar button steps through them). */
export const BRIGHTNESS = ['dark', 'medium', 'light'] as const;
export type Brightness = (typeof BRIGHTNESS)[number];
/** The level a theme setting shows ('system' follows the operating system: light, or medium dark). */
export function resolvedBrightness(theme: EditorState['theme']): Brightness {
  if (theme === 'system') return typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'medium';
  return theme;
}
export function nextBrightness(theme: EditorState['theme']): Brightness {
  const b = resolvedBrightness(theme);
  return BRIGHTNESS[(BRIGHTNESS.indexOf(b) + 1) % BRIGHTNESS.length];
}

export interface Command {
  id: string;
  menu: MenuId;
  /** submenu key (i18n) */
  sub?: string;
  shortcut?: string;
  /** further default keys for the same command (e.g. Ctrl/⌘ + + as well as Ctrl/⌘ + =) */
  moreShortcuts?: string[];
  /** extra search terms, both languages */
  keywords?: string;
  /** separator before this item */
  sep?: boolean;
  /** true, or an i18n key explaining why it is disabled (§20.1) */
  enabled?: (e: EditorEngine) => true | string;
  checked?: (e: EditorEngine) => boolean;
  run: (e: EditorEngine) => unknown;
  maturity?: 'beta' | 'experimental';
  /** not listed in the menu bar (still in the command palette and the shortcut settings) */
  hidden?: boolean;
}

export interface Services {
  /** save the given session (default: the active one) */
  save(s?: DocSession): Promise<void>;
  /** File ▸ Revert for the active session */
  revert(): Promise<void>;
  saveAs(): Promise<void>;
  openFilePicker(): void;
  placeFilePicker(): void;
  /** pick an image, place it and open Generate Vector for it */
  traceFilePicker(): void;
  fontFilePicker(): void;
}

let services: Services | null = null;
export function setServices(s: Services) {
  services = s;
}

// ── enable predicates ──────────────────────────────────────────────────────
const hasDoc = (e: EditorEngine) => (e.active() ? true : 'reason.noDocument');
const writable = (e: EditorEngine) => {
  const s = e.active();
  if (!s) return 'reason.noDocument';
  return s.readOnly ? 'reason.readOnly' : true;
};
const hasLive = (e: EditorEngine) => {
  const w = writable(e);
  if (w !== true) return w;
  return e.editableSelection().some((id) => { const n = e.active()?.doc.nodes[id]; return n?.type === 'group' && !!n.live; }) ? true : 'reason.needLive';
};
const hasClosedPaths = (e: EditorEngine) => {
  const w = writable(e);
  if (w !== true) return w;
  const ids = e.editableSelection();
  return ids.length > 0 && ids.every((id) => { const n = e.active()?.doc.nodes[id]; return n?.type === 'path' && n.geometry.subpaths.some((sp) => sp.closed); }) ? true : 'reason.needClosedPaths';
};
const hasSel = (e: EditorEngine) => {
  const w = writable(e);
  if (w !== true) return w;
  return e.editableSelection().length ? true : 'reason.noSelection';
};
const hasVectorEffects = (e: EditorEngine) => {
  const w = writable(e);
  if (w !== true) return w;
  const s = e.active()!;
  return e.editableSelection().some((id) => { const n = s.doc.nodes[id]; return n?.type === 'path' && !!n.pathEffects?.length; }) ? true : 'reason.noVectorEffect';
};
const nPaths = (n: number) => (e: EditorEngine) => {
  const w = writable(e);
  if (w !== true) return w;
  const s = e.active()!;
  const c = e.editableSelection().filter((id) => s.doc.nodes[id]?.type === 'path').length;
  return c >= n ? true : n > 1 ? 'reason.needTwoPaths' : 'reason.needPath';
};
const hasType = (t: string) => (e: EditorEngine) => {
  const w = writable(e);
  if (w !== true) return w;
  const s = e.active()!;
  return e.editableSelection().some((id) => s.doc.nodes[id]?.type === t) ? true : `reason.need.${t}`;
};
const oneGroup = (e: EditorEngine) => {
  const s = e.active();
  if (!s) return 'reason.noDocument';
  const ids = e.editableSelection();
  return ids.length === 1 && s.doc.nodes[ids[0]]?.type === 'group' ? true : 'reason.need.group';
};
const pixelTarget = (e: EditorEngine) => {
  const w = writable(e);
  if (w !== true) return w;
  try {
    const t = paintTarget(e.active()!);
    return t.isMask ? 'reason.maskTarget' : true;
  } catch (err) {
    return (err as Error).message;
  }
};
/** Filters and destructive adjustments: a pixel layer, or the Quick Mask (filtered as a gray image) */
const filterTarget = (e: EditorEngine) => {
  const r = pixelTarget(e);
  return r === 'reason.maskTarget' && e.active()?.quickMask ? true : r;
};
const anyPixelTarget = (e: EditorEngine) => {
  const w = writable(e);
  if (w !== true) return w;
  try {
    paintTarget(e.active()!);
    return true;
  } catch (err) {
    return (err as Error).message;
  }
};
const hasPixelSel = (e: EditorEngine) => (e.active()?.rasterSelection ? true : 'reason.noPixelSelection');
const hasMask = (e: EditorEngine) => {
  const s = e.active();
  return s && e.layerTargets().some((id) => s.doc.nodes[id]?.mask) ? true : 'reason.noMask';
};
/** the first targeted layer's mask (selection, else the active layer) */
const maskOf = (e: EditorEngine) => {
  const s = e.active();
  return s ? e.layerTargets().map((id) => s.doc.nodes[id]?.mask).find(Boolean) : undefined;
};
const single = (e: EditorEngine) => {
  const s = e.active();
  return s && (s.activeLayer || s.selection.length) ? (s.readOnly ? 'reason.readOnly' : true) : 'reason.noSelection';
};

const run = (e: EditorEngine, f: () => unknown) => e.guard(f);
const dialog = (e: EditorEngine, d: Parameters<EditorEngine['dialog']>[0]) => e.dialog(d);
export const ADJUSTMENT_KINDS: Adjustment['kind'][] = ['brightnessContrast', 'levels', 'curves', 'exposure', 'hueSaturation', 'vibrance', 'colorBalance', 'blackWhite', 'invert', 'threshold', 'posterize'];
/** keyboard type adjustments: id, key, value, direction, steps (Illustrator: Ctrl+Alt+→ is 5 × the tracking step) */
const TYPE_KEYS: Array<[string, string, 'size' | 'tracking' | 'leading' | 'baseline', 1 | -1, number]> = [
  ['sizeUp', 'Mod+Shift+.', 'size', 1, 1],
  ['sizeDown', 'Mod+Shift+,', 'size', -1, 1],
  ['trackingLoose', 'Alt+ArrowRight', 'tracking', 1, 1],
  ['trackingTight', 'Alt+ArrowLeft', 'tracking', -1, 1],
  ['trackingLooseMore', 'Mod+Alt+ArrowRight', 'tracking', 1, 5],
  ['trackingTightMore', 'Mod+Alt+ArrowLeft', 'tracking', -1, 5],
  // horizontal text: ↓ moves the lines apart, ↑ closer
  ['leadingMore', 'Alt+ArrowDown', 'leading', 1, 1],
  ['leadingLess', 'Alt+ArrowUp', 'leading', -1, 1],
  ['baselineUp', 'Alt+Shift+ArrowUp', 'baseline', 1, 1],
  ['baselineDown', 'Alt+Shift+ArrowDown', 'baseline', -1, 1],
];
/** commands that also run from the text box while typing (the keys are type adjustments there) */
export const TEXT_EDIT_COMMANDS = new Set([...TYPE_KEYS.map(([id]) => `type.${id}`), 'type.allCaps', 'type.smallCaps', 'type.superscript', 'type.subscript']);
const FX: Effect['type'][] = ['dropShadow', 'outerGlow', 'innerShadow', 'innerGlow', 'bevel', 'layerStroke', 'colorOverlay', 'gradientOverlay', 'satin', 'gaussianBlur', 'feather', 'motionBlur', 'noise', 'unsharpMask', 'adjustment'];
const WORKSPACES: Workspace[] = ['essentials', 'vector', 'raster', 'hybrid', 'photo', 'typography', 'illustration'];

function prompt(e: EditorEngine, title: string, label: string, value: string, fn: (v: number) => void) {
  e.dialog({ kind: 'prompt', title, label, value, onSubmit: (v) => run(e, () => fn(Number(v))) });
}

export const COMMANDS: Command[] = [
  // File
  { id: 'file.new', menu: 'file', shortcut: 'Mod+N', keywords: 'new document 新增 新文件', run: (e) => dialog(e, { kind: 'new-document' }) },
  { id: 'file.open', menu: 'file', shortcut: 'Mod+O', keywords: 'open import 開啟 匯入 psd svg png', run: () => services?.openFilePicker() },
  { id: 'file.projects', menu: 'file', shortcut: 'Mod+Alt+O', keywords: 'projects recent 專案 最近', run: (e) => e.store.set({ home: true }) },
  { id: 'file.templates', menu: 'file', keywords: 'templates 範本', run: (e) => dialog(e, { kind: 'templates' }) },
  { id: 'file.place', menu: 'file', shortcut: 'Mod+Shift+P', sep: true, keywords: 'place embed 置入', enabled: writable, run: () => services?.placeFilePicker() },
  { id: 'file.save', menu: 'file', shortcut: 'Mod+S', sep: true, keywords: 'save 保存 儲存', enabled: writable, run: () => services?.save() },
  { id: 'file.saveAs', menu: 'file', shortcut: 'Mod+Shift+S', keywords: 'save as download 另存 下載', enabled: hasDoc, run: () => services?.saveAs() },
  {
    id: 'file.revert', menu: 'file', keywords: 'revert last saved 回復 還原為已保存的版本',
    enabled: (e) => {
      const s = e.active();
      if (!s) return 'reason.noDocument';
      if (s.readOnly) return 'reason.readOnly';
      return s.dirty ? true : 'reason.notModified';
    },
    run: (e) => e.dialog({ kind: 'confirm', title: 'confirm.revertTitle', message: `confirm.revertBody:${e.active()!.doc.name}`, confirmLabel: 'action.revert', danger: true, onConfirm: () => void e.guardAsync(async () => services?.revert()) }),
  },
  { id: 'file.export', menu: 'file', shortcut: 'Mod+Shift+E', keywords: 'export png jpeg webp svg pdf 匯出 輸出', enabled: hasDoc, run: (e) => dialog(e, { kind: 'export' }) },
  { id: 'file.exportScreens', menu: 'file', shortcut: 'Mod+Alt+E', keywords: 'export for screens artboards scales ios android @2x 匯出 螢幕 多種尺寸', enabled: hasDoc, run: (e) => dialog(e, { kind: 'export-screens' }) },
  {
    id: 'file.quickPng', menu: 'file', shortcut: 'Mod+Alt+Shift+E', keywords: 'quick export png 快速匯出', enabled: hasDoc,
    run: (e) => void e.guardAsync(async () => {
      for (const f of await exportDocument(e, { format: 'png', target: 'artboard', scale: 1, transparent: false, quality: 0.92 })) download(f.blob, f.name);
    }),
  },
  { id: 'file.documentSetup', menu: 'file', shortcut: 'Mod+Alt+P', sep: true, keywords: 'document setup units ppi bleed 文件設定 單位 出血', enabled: hasDoc, run: (e) => dialog(e, { kind: 'document-setup' }) },
  {
    id: 'file.close', menu: 'file', shortcut: 'Mod+W', sep: true, keywords: 'close 關閉', enabled: hasDoc,
    run: (e) => {
      const s = e.active()!;
      if (!s.dirty) {
        e.closeSession(s.id);
        return;
      }
      e.dialog({
        kind: 'confirm', title: 'confirm.unsavedTitle', message: 'confirm.unsavedBody', confirmLabel: 'action.saveAndClose',
        onConfirm: () => void services?.save().then(() => !s.dirty && e.closeSession(s.id)),
        onAlt: { label: 'action.discard', run: () => e.closeSession(s.id, true) },
      });
    },
  },
  {
    id: 'file.closeAll', menu: 'file', shortcut: 'Mod+Alt+W', keywords: 'close all 全部關閉', enabled: hasDoc,
    run: (e) => {
      const dirty = e.allSessions().filter((s) => s.dirty);
      if (!dirty.length) {
        for (const s of e.allSessions()) e.closeSession(s.id);
        return;
      }
      // one question for every unsaved document (Illustrator asks once per document)
      e.dialog({
        kind: 'confirm', title: 'confirm.closeAllTitle', message: `confirm.closeAllBody:${dirty.map((s) => s.doc.name).join('、')}`, confirmLabel: 'action.saveAllAndClose',
        onConfirm: () => void e.guardAsync(async () => {
          for (const s of dirty) await services?.save(s);
          for (const s of e.allSessions()) if (!s.dirty) e.closeSession(s.id);
        }),
        onAlt: { label: 'action.discardAll', run: () => e.allSessions().forEach((s) => e.closeSession(s.id, true)) },
      });
    },
  },
  // Edit
  { id: 'edit.undo', menu: 'edit', shortcut: 'Mod+Z', keywords: 'undo 復原', enabled: (e) => (e.active()?.history.canUndo || e.active()?.inTransaction ? true : 'reason.nothingToUndo'), run: (e) => e.active()?.undo() },
  { id: 'edit.redo', menu: 'edit', shortcut: 'Mod+Shift+Z', keywords: 'redo 重做', enabled: (e) => (e.active()?.history.canRedo ? true : 'reason.nothingToRedo'), run: (e) => e.active()?.redo() },
  { id: 'edit.cut', menu: 'edit', shortcut: 'Mod+X', sep: true, keywords: 'cut 剪下', enabled: hasSel, run: (e) => void e.guardAsync(async () => writeSystemClipboard(await copySelection(e, true))) },
  { id: 'edit.copy', menu: 'edit', shortcut: 'Mod+C', keywords: 'copy 複製', enabled: (e) => (e.active()?.selection.length || e.active()?.rasterSelection ? true : 'reason.noSelection'), run: (e) => void e.guardAsync(async () => writeSystemClipboard(await copySelection(e))) },
  { id: 'edit.paste', menu: 'edit', shortcut: 'Mod+V', keywords: 'paste 貼上', enabled: (e) => (hasInternalClip() ? writable(e) : 'reason.clipboardEmpty'), run: (e) => run(e, () => pasteInternal(e, false)) },
  { id: 'edit.pasteInPlace', menu: 'edit', shortcut: 'Mod+Shift+V', keywords: 'paste in place 原位貼上', enabled: (e) => (hasInternalClip() ? writable(e) : 'reason.clipboardEmpty'), run: (e) => run(e, () => pasteInternal(e, true)) },
  { id: 'edit.pasteInFront', menu: 'edit', shortcut: 'Mod+F', keywords: 'paste in front 貼至上層 原位', enabled: (e) => (hasInternalClip() ? writable(e) : 'reason.clipboardEmpty'), run: (e) => run(e, () => pasteInternal(e, true, 'front')) },
  { id: 'edit.pasteInBack', menu: 'edit', shortcut: 'Mod+B', keywords: 'paste in back 貼至下層 原位', enabled: (e) => (hasInternalClip() ? writable(e) : 'reason.clipboardEmpty'), run: (e) => run(e, () => pasteInternal(e, true, 'back')) },
  { id: 'edit.duplicate', menu: 'edit', shortcut: 'Mod+D', keywords: 'duplicate 再製 拷貝', enabled: hasSel, run: (e) => run(e, () => lay.duplicateSelection(e)) },
  { id: 'edit.delete', menu: 'edit', shortcut: 'Delete', keywords: 'delete remove clear 刪除 清除', enabled: (e) => (e.active()?.selection.length || e.active()?.rasterSelection || e.active()?.pathEdit?.points.length || (e.active() && chosenGuide(e, e.active()!)) ? writable(e) : 'reason.noSelection'), run: (e) => run(e, () => {
    // a guide chosen with the Selection tool (nothing else selected): delete the guide
    const s = e.active();
    const g = s && !s.selection.length && !s.rasterSelection && !s.pathEdit?.points.length ? chosenGuide(e, s) : null;
    if (g) deleteGuide(e, g.id);
    else lay.deleteSelection(e);
  }) },
  { id: 'edit.findReplace', menu: 'edit', sep: true, keywords: 'find replace search text 尋找 取代 搜尋 文字', enabled: writable, run: (e) => dialog(e, { kind: 'find-replace' }) },
  { id: 'edit.fillPixels', menu: 'edit', shortcut: 'Shift+F5', sep: true, keywords: 'fill 填滿', enabled: anyPixelTarget, run: (e) => run(e, () => lay.fillPixels(e, e.state.fill ?? { r: 0, g: 0, b: 0, a: 1 })) },
  { id: 'edit.palette', menu: 'edit', shortcut: 'Mod+K', sep: true, keywords: 'command search 指令 搜尋', run: (e) => e.store.set({ palette: true }) },
  { id: 'edit.preferences', menu: 'edit', keywords: 'preferences settings keyboard increment brightness language 偏好設定 設定 鍵盤漸增 亮度 語言', run: (e) => e.dialog({ kind: 'preferences' }) },
  // Image
  { id: 'image.distort', menu: 'image', keywords: 'distort perspective skew keystone warp transform 扭曲 透視 變形', enabled: writable, run: (e) => e.setTool('distort') },
  { id: 'image.warp', menu: 'image', keywords: 'warp mesh bend 彎曲 網格 變形', enabled: writable, run: (e) => e.setTool('warp') },
  { id: 'image.imageSize', menu: 'image', shortcut: 'Mod+Alt+I', keywords: 'image size resample 影像尺寸 重新取樣', enabled: writable, run: (e) => dialog(e, { kind: 'image-size' }) },
  { id: 'image.canvasSize', menu: 'image', shortcut: 'Mod+Alt+C', keywords: 'canvas size 版面尺寸', enabled: writable, run: (e) => dialog(e, { kind: 'canvas-size' }) },
  {
    id: 'image.cropToSelection', menu: 'image', keywords: 'crop selection 裁切', enabled: hasPixelSel,
    run: (e) => run(e, () => {
      const b = e.active()!.rasterSelection!.bounds();
      if (b) docOps.cropToRect(e, b, e.state.options.crop.deletePixels);
    }),
  },
  { id: 'image.rasterize', menu: 'image', keywords: 'rasterize 點陣化', enabled: single, run: (e) => run(e, () => rasterizeNode(e, e.active()!.activeLayer ?? e.active()!.selection[0])) },
  ...ADJUSTMENT_KINDS.map<Command>((k, i) => ({
    id: `image.adjust.${k}`, menu: 'image', sub: 'menu.adjustments', sep: i === 0, shortcut: k === 'invert' ? 'Mod+I' : k === 'levels' ? 'Mod+L' : k === 'curves' ? 'Mod+M' : k === 'hueSaturation' ? 'Mod+U' : undefined,
    keywords: `adjust ${k} 調整`, enabled: filterTarget,
    run: (e) => (k === 'invert' ? run(e, () => lay.applyAdjustmentNow(e, { kind: 'invert' })) : dialog(e, { kind: 'adjustment', adjustment: k, destructive: true })),
  })),
  // Object
  { id: 'object.group', menu: 'object', shortcut: 'Mod+G', keywords: 'group 群組', enabled: hasSel, run: (e) => run(e, () => lay.groupSelection(e)) },
  { id: 'object.ungroup', menu: 'object', shortcut: 'Mod+Shift+G', keywords: 'ungroup 取消群組', enabled: hasType('group'), run: (e) => run(e, () => lay.ungroupSelection(e)) },
  // isolation mode: no default key in either preset (Illustrator has none either); Esc leaves it
  { id: 'object.isolate', menu: 'object', keywords: 'isolate isolation mode enter group 隔離模式 隔離選取的群組 進入群組', enabled: oneGroup, run: (e) => run(e, () => enterIsolation(e, e.editableSelection()[0])) },
  { id: 'object.exitIsolation', menu: 'object', keywords: 'exit isolation mode 結束隔離模式', enabled: (e) => (e.active()?.isolated ? true : 'reason.notIsolated'), run: (e) => exitIsolation(e, 'up') },
  { id: 'object.front', menu: 'object', sub: 'menu.arrange', shortcut: 'Mod+Shift+]', keywords: 'bring to front 移至最前', enabled: hasSel, run: (e) => run(e, () => lay.reorderSelection(e, 'front')) },
  { id: 'object.forward', menu: 'object', sub: 'menu.arrange', shortcut: 'Mod+]', keywords: 'bring forward 上移', enabled: hasSel, run: (e) => run(e, () => lay.reorderSelection(e, 'forward')) },
  { id: 'object.backward', menu: 'object', sub: 'menu.arrange', shortcut: 'Mod+[', keywords: 'send backward 下移', enabled: hasSel, run: (e) => run(e, () => lay.reorderSelection(e, 'backward')) },
  { id: 'object.back', menu: 'object', sub: 'menu.arrange', shortcut: 'Mod+Shift+[', keywords: 'send to back 移至最後', enabled: hasSel, run: (e) => run(e, () => lay.reorderSelection(e, 'back')) },
  { id: 'object.transformAgain', menu: 'object', sub: 'menu.transform', shortcut: 'Mod+Alt+D', keywords: 'transform again repeat 再次變形 重複', enabled: (e) => { const w = hasSel(e); if (w !== true) return w; return e.lastTransform ? true : 'error.nothingToTransformAgain'; }, run: (e) => run(e, () => transformAgain(e)) },
  ...(['move', 'rotate', 'reflect', 'scale', 'shear'] as const).map<Command>((op) => ({
    id: `object.transform.${op}`, menu: 'object', sub: 'menu.transform', sep: op === 'move', shortcut: op === 'move' ? 'Mod+Shift+M' : undefined,
    keywords: `transform ${op} dialog ${{ move: '移動', rotate: '旋轉', reflect: '鏡射', scale: '縮放', shear: '傾斜' }[op]}`,
    enabled: hasSel, run: (e) => dialog(e, { kind: 'transform', op, origin: null }),
  })),
  { id: 'object.transformEach', menu: 'object', sub: 'menu.transform', shortcut: 'Mod+Alt+Shift+D', keywords: 'transform each individually 個別變形', enabled: hasSel, run: (e) => dialog(e, { kind: 'transform', op: 'each', origin: null }) },
  { id: 'object.flipH', menu: 'object', sub: 'menu.transform', sep: true, keywords: 'flip horizontal 水平翻轉 鏡射', enabled: hasSel, run: (e) => run(e, () => vec.flipH(e)) },
  { id: 'object.flipV', menu: 'object', sub: 'menu.transform', keywords: 'flip vertical 垂直翻轉', enabled: hasSel, run: (e) => run(e, () => vec.flipV(e)) },
  { id: 'object.rotateCW', menu: 'object', sub: 'menu.transform', keywords: 'rotate 90 旋轉', enabled: hasSel, run: (e) => run(e, () => vec.rotateBy(e, 90)) },
  { id: 'object.rotateCCW', menu: 'object', sub: 'menu.transform', keywords: 'rotate -90 旋轉', enabled: hasSel, run: (e) => run(e, () => vec.rotateBy(e, -90)) },
  { id: 'object.applyTransform', menu: 'object', sub: 'menu.transform', keywords: 'apply transform bake 套用變形', enabled: nPaths(1), run: (e) => run(e, () => vec.applyTransformOp(e)) },
  { id: 'object.join', menu: 'object', sub: 'menu.path', shortcut: 'Mod+Alt+J', keywords: 'join close 連接 封閉', enabled: nPaths(1), run: (e) => run(e, () => vec.joinOp(e)) },
  { id: 'object.offsetPath', menu: 'object', sub: 'menu.path', keywords: 'offset path 位移路徑', enabled: nPaths(1), run: (e) => dialog(e, { kind: 'offset-path' }) },
  { id: 'object.outlineStroke', menu: 'object', sub: 'menu.path', keywords: 'outline stroke expand 外框筆畫', enabled: nPaths(1), run: (e) => run(e, () => vec.outlineStrokeOp(e)) },
  { id: 'object.simplify', menu: 'object', sub: 'menu.path', keywords: 'simplify 簡化', enabled: nPaths(1), run: (e) => run(e, () => vec.simplifyOp(e, 1)) },
  { id: 'object.reverse', menu: 'object', sub: 'menu.path', keywords: 'reverse direction 反轉方向', enabled: nPaths(1), run: (e) => run(e, () => vec.reversePathOp(e)) },
  { id: 'object.expandShape', menu: 'object', sub: 'menu.path', keywords: 'expand shape convert to path 轉換為路徑', enabled: nPaths(1), run: (e) => run(e, () => vec.convertToPath(e)) },
  { id: 'object.splitGrid', menu: 'object', sub: 'menu.path', keywords: 'split into grid rows columns gutter 分割為網格 列 欄 間距', enabled: (e) => { const w = hasSel(e); if (w !== true) return w; return splitGridTargets(e).length ? true : 'splitGrid.errorNothing'; }, run: (e) => dialog(e, { kind: 'split-grid' }) },
  { id: 'object.expandAppearance', menu: 'object', keywords: 'expand appearance vector effects 擴充外觀 展開 向量效果', enabled: hasVectorEffects, run: (e) => run(e, () => pfx.expandAppearance(e)) },
  { id: 'object.symbol.create', menu: 'object', sub: 'menu.symbols', shortcut: 'F8', keywords: 'symbol new create 符號 元件 建立', enabled: hasSel, run: (e) => run(e, () => sym.createSymbol(e)) },
  { id: 'object.symbol.break', menu: 'object', sub: 'menu.symbols', keywords: 'symbol break link expand 符號 解除連結', enabled: (e) => { const w = writable(e); if (w !== true) return w; return e.editableSelection().some((id) => e.active()?.doc.nodes[id]?.type === 'symbol') ? true : 'reason.needSymbol'; }, run: (e) => run(e, () => sym.breakSymbolLink(e)) },
  { id: 'object.blend', menu: 'object', keywords: 'blend interpolate steps morph 漸變 混合 補間', enabled: nPaths(2), run: (e) => dialog(e, { kind: 'blend' }) },
  { id: 'object.repeat', menu: 'object', keywords: 'repeat grid radial array copies 重複 陣列 放射', enabled: hasSel, run: (e) => dialog(e, { kind: 'repeat' }) },
  { id: 'object.livePaint.make', menu: 'object', keywords: 'live paint bucket regions fill 即時上色 上色 區域', enabled: hasClosedPaths, run: (e) => run(e, () => live.makeLivePaint(e)) },
  { id: 'object.live.expand', menu: 'object', keywords: 'expand live repeat blend 展開 即時 重複 漸變', enabled: hasLive, run: (e) => run(e, () => live.expandLive(e)) },
  { id: 'object.live.release', menu: 'object', keywords: 'release live repeat blend 釋放 即時 重複 漸變', enabled: hasLive, run: (e) => run(e, () => live.releaseLive(e)) },
  { id: 'object.createTrimMarks', menu: 'object', keywords: 'create trim marks crop marks cut print 建立剪裁標記 裁切標記 裁切線 印刷', enabled: writable, run: (e) => run(e, () => createTrimMarks(e)) },
  { id: 'object.compound', menu: 'object', sub: 'menu.compound', shortcut: 'Mod+8', keywords: 'compound path 複合路徑', enabled: nPaths(2), run: (e) => run(e, () => vec.makeCompound(e)) },
  { id: 'object.releaseCompound', menu: 'object', sub: 'menu.compound', shortcut: 'Mod+Alt+Shift+8', keywords: 'release compound 釋放複合路徑', enabled: nPaths(1), run: (e) => run(e, () => vec.releaseCompound(e)) },
  { id: 'object.clipPath', menu: 'object', sub: 'menu.clippingPath', shortcut: 'Mod+7', keywords: 'clipping path mask 剪裁路徑 剪裁遮色片', enabled: hasSel, run: (e) => run(e, () => vec.makeClippingPath(e)) },
  { id: 'object.releaseClip', menu: 'object', sub: 'menu.clippingPath', shortcut: 'Mod+Alt+7', keywords: 'release clipping 釋放', enabled: hasSel, run: (e) => run(e, () => vec.releaseVectorMask(e)) },
  // Illustrator's Shift+D: Draw Normal → Draw Behind → Draw Inside (when one object is selected) → …
  {
    id: 'object.drawModeNext',
    menu: 'object',
    shortcut: 'Shift+D',
    keywords: 'draw normal behind inside drawing modes 繪圖模式 一般繪圖 繪製在後方 內部繪圖',
    enabled: (e) => (e.active() ? true : 'reason.noDocument'),
    run: (e) => {
      const s = e.active();
      const order: Array<'normal' | 'behind' | 'inside'> = s && canDrawInside(s) ? ['normal', 'behind', 'inside'] : ['normal', 'behind'];
      const i = order.indexOf(e.state.drawMode);
      e.store.set({ drawMode: order[(i + 1) % order.length] });
    },
  },
  // with an image or pixel layer selected it opens the trace options; otherwise it asks for an image to place and trace
  {
    id: 'object.generateVector',
    menu: 'object',
    sep: true,
    keywords: 'generate vector image trace vectorize 產生向量 影像描圖 描圖 向量化',
    enabled: writable,
    run: (e) => (traceSource(e).startsWith('reason.') ? services?.traceFilePicker() : e.dialog({ kind: 'generate-vector' })),
  },
  { id: 'object.opacityMask.make', menu: 'object', sub: 'menu.opacityMask', keywords: 'make opacity mask transparency luminance 製作不透明度遮色片 透明度', enabled: (e) => { const ok = canMakeOpacityMask(e); return ok === true ? writable(e) : ok; }, run: (e) => run(e, () => makeOpacityMask(e)) },
  { id: 'object.opacityMask.release', menu: 'object', sub: 'menu.opacityMask', keywords: 'release opacity mask 釋放不透明度遮色片', enabled: (e) => (e.selectedNodes().some((n) => n.opacityMask) ? writable(e) : 'reason.noOpacityMask'), run: (e) => run(e, () => releaseOpacityMask(e)) },
  ...(['union', 'subtract', 'intersect', 'exclude'] as const).map<Command>((op) => ({ id: `object.pathfinder.${op}`, menu: 'object', sub: 'menu.pathfinder', keywords: `pathfinder boolean ${op} 路徑管理員 聯集 減去 交集 差集`, enabled: nPaths(2), run: (e) => run(e, () => vec.pathfinder(e, op)) })),
  { id: 'object.pathfinder.divide', menu: 'object', sub: 'menu.pathfinder', keywords: 'pathfinder divide 分割', enabled: nPaths(2), run: (e) => run(e, () => vec.dividePathsOp(e)) },
  ...([['trim', '修剪'], ['merge', '合併'], ['crop', '裁切'], ['outline', '外框'], ['minusBack', '減去下層 minus back']] as const).map<Command>(([op, zh]) => ({ id: `object.pathfinder.${op}`, menu: 'object', sub: 'menu.pathfinder', keywords: `pathfinder ${op} ${zh}`, enabled: nPaths(2), run: (e) => run(e, () => vec.pathfinderExtra(e, op)) })),
  { id: 'object.lock', menu: 'object', shortcut: 'Mod+2', sep: true, keywords: 'lock 鎖定', enabled: hasSel, run: (e) => run(e, () => lay.setNodeProps(e, e.editableSelection(), { locked: true })) },
  { id: 'object.unlockAll', menu: 'object', shortcut: 'Mod+Alt+2', keywords: 'unlock all 全部解鎖', enabled: writable, run: (e) => run(e, () => lay.setNodeProps(e, Object.values(e.active()!.doc.nodes).filter((n) => n.locked && n.id !== e.active()!.doc.rootId).map((n) => n.id), { locked: false })) },
  { id: 'object.hide', menu: 'object', shortcut: 'Mod+3', keywords: 'hide 隱藏', enabled: hasSel, run: (e) => run(e, () => lay.setNodeProps(e, e.editableSelection(), { visible: false })) },
  { id: 'object.showAll', menu: 'object', shortcut: 'Mod+Alt+3', keywords: 'show all 全部顯示', enabled: writable, run: (e) => run(e, () => lay.setNodeProps(e, Object.values(e.active()!.doc.nodes).filter((n) => !n.visible).map((n) => n.id), { visible: true })) },
  { id: 'object.artboard.new', menu: 'object', sub: 'menu.artboards', sep: true, keywords: 'artboard new 新增畫板', enabled: writable, run: (e) => run(e, () => docOps.duplicateArtboard(e)) },
  { id: 'object.artboard.delete', menu: 'object', sub: 'menu.artboards', keywords: 'artboard delete 刪除畫板', enabled: (e) => ((e.active()?.doc.artboards.length ?? 0) > 1 ? writable(e) : 'reason.lastArtboard'), run: (e) => run(e, () => docOps.deleteArtboard(e)) },
  { id: 'object.artboard.arrange', menu: 'object', sub: 'menu.artboards', keywords: 'arrange artboards 重新排列畫板', enabled: (e) => ((e.active()?.doc.artboards.length ?? 0) > 1 ? writable(e) : 'reason.oneArtboard'), run: (e) => dialog(e, { kind: 'arrange-artboards' }) },
  { id: 'object.artboard.fitArtwork', menu: 'object', sub: 'menu.artboards', keywords: 'fit artboard to artwork bounds 畫板 符合作品範圍', enabled: (e) => ((e.active()?.doc.artboards.length ?? 0) ? writable(e) : 'error.noArtboard'), run: (e) => run(e, () => docOps.fitArtboard(e, 'artwork')) },
  { id: 'object.artboard.fitSelection', menu: 'object', sub: 'menu.artboards', keywords: 'fit artboard to selected art 畫板 符合選取的作品', enabled: (e) => { const w = hasSel(e); if (w !== true) return w; return e.active()!.doc.artboards.length ? true : 'error.noArtboard'; }, run: (e) => run(e, () => docOps.fitArtboard(e, 'selection')) },
  // Layer
  { id: 'layer.newPixel', menu: 'layer', shortcut: 'Mod+Shift+N', keywords: 'new pixel layer raster 新增像素圖層 點陣圖層', enabled: writable, run: (e) => run(e, () => newRasterLayer(e)) },
  { id: 'layer.newGroup', menu: 'layer', keywords: 'new group 新增群組', enabled: writable, run: (e) => run(e, () => lay.newGroup(e)) },
  // Release to Layers: each object of the selected group into a group of its own (Build: with copies of those below)
  ...(['sequence', 'build'] as const).map<Command>((m) => ({ id: `layer.release.${m}`, menu: 'layer', keywords: `release to layers ${m} sublayers frames animation 釋放至圖層 ${m === 'build' ? '建立 累加' : '順序'} 動畫 影格`, enabled: (e) => { const r = releasableGroup(e); return 'reason' in r ? r.reason : true; }, run: (e) => run(e, () => releaseToLayers(e, m)) })),
  { id: 'layer.viaCopy', menu: 'layer', shortcut: 'Mod+J', keywords: 'layer via copy duplicate 拷貝的圖層', enabled: hasSel, run: (e) => run(e, () => (e.active()?.rasterSelection ? lay.layerViaCopy(e) : lay.duplicateSelection(e, 0))) },
  {
    id: 'layer.merge', menu: 'layer', shortcut: 'Mod+E', keywords: 'merge down merge layers combine 向下合併 合併圖層',
    enabled: (e) => { const s = e.active(); if (!s) return 'reason.noDocument'; const c = mergeCandidates(s); return typeof c === 'string' ? c : writable(e); },
    run: (e) => run(e, () => mergeLayers(e)),
  },
  { id: 'layer.mergeVisible', menu: 'layer', keywords: 'merge visible 合併可見圖層', enabled: writable, run: (e) => run(e, () => mergeVisible(e)) },
  { id: 'layer.flatten', menu: 'layer', keywords: 'flatten image 影像平面化 平面化', enabled: writable, run: (e) => run(e, () => flattenImage(e)) },
  { id: 'layer.mask.reveal', menu: 'layer', sub: 'menu.layerMask', sep: true, keywords: 'layer mask reveal all 圖層遮色片 全部顯示', enabled: single, run: (e) => run(e, () => lay.addLayerMask(e, 'reveal')) },
  { id: 'layer.mask.hide', menu: 'layer', sub: 'menu.layerMask', keywords: 'layer mask hide all 全部隱藏', enabled: single, run: (e) => run(e, () => lay.addLayerMask(e, 'hide')) },
  { id: 'layer.mask.selection', menu: 'layer', sub: 'menu.layerMask', keywords: 'mask from selection 從選取範圍', enabled: (e) => (e.active()?.rasterSelection ? single(e) : 'reason.noPixelSelection'), run: (e) => run(e, () => lay.addLayerMask(e, 'selection')) },
  { id: 'layer.mask.toggle', menu: 'layer', sub: 'menu.layerMask', keywords: 'disable enable mask 停用 啟用遮色片', enabled: hasMask, run: (e) => run(e, () => lay.patchLayerMask(e, { enabled: !maskOf(e)?.enabled })) },
  { id: 'layer.mask.invert', menu: 'layer', sub: 'menu.layerMask', keywords: 'invert mask 反轉遮色片', enabled: hasMask, run: (e) => run(e, () => lay.patchLayerMask(e, { inverted: !maskOf(e)?.inverted })) },
  { id: 'layer.mask.apply', menu: 'layer', sub: 'menu.layerMask', keywords: 'apply mask 套用遮色片', enabled: hasMask, run: (e) => run(e, () => lay.applyLayerMask(e)) },
  { id: 'layer.mask.delete', menu: 'layer', sub: 'menu.layerMask', keywords: 'delete mask 刪除遮色片', enabled: hasMask, run: (e) => run(e, () => lay.deleteLayerMask(e)) },
  ...ADJUSTMENT_KINDS.map<Command>((k, i) => ({ id: `layer.adjustment.${k}`, menu: 'layer', sub: 'menu.newAdjustment', sep: i === 0, keywords: `adjustment layer ${k} 調整圖層`, enabled: writable, run: (e) => run(e, () => lay.addAdjustmentLayer(e, k)) })),
  { id: 'layer.clip', menu: 'layer', shortcut: 'Mod+Alt+G', sep: true, keywords: 'clipping mask 剪裁遮色片', enabled: hasSel, run: (e) => run(e, () => lay.toggleClipping(e)) },
  { id: 'layer.rasterize', menu: 'layer', keywords: 'rasterize 點陣化', enabled: single, run: (e) => run(e, () => rasterizeNode(e, e.active()!.activeLayer ?? e.active()!.selection[0])) },
  { id: 'layer.delete', menu: 'layer', keywords: 'delete layer 刪除圖層', enabled: hasSel, run: (e) => run(e, () => lay.deleteSelection(e)) },
  // Type
  { id: 'type.outlines', menu: 'type', shortcut: 'Mod+Shift+O', keywords: 'create outlines text to path 建立外框 文字轉外框', enabled: hasType('text'), run: (e) => void e.guardAsync(() => textToOutlines(e)), maturity: 'beta' },
  { id: 'type.importFont', menu: 'type', keywords: 'import font 字型 匯入字型', enabled: writable, run: () => services?.fontFilePicker() },
  { id: 'type.case.upper', menu: 'type', sub: 'menu.changeCase', keywords: 'change case UPPERCASE uppercase caps 大寫 變更大小寫', enabled: hasType('text'), run: (e) => run(e, () => changeCase(e, 'upper')) },
  { id: 'type.case.lower', menu: 'type', sub: 'menu.changeCase', keywords: 'change case lowercase 小寫 變更大小寫', enabled: hasType('text'), run: (e) => run(e, () => changeCase(e, 'lower')) },
  { id: 'type.case.title', menu: 'type', sub: 'menu.changeCase', keywords: 'change case Title Case 字首大寫 標題 變更大小寫', enabled: hasType('text'), run: (e) => run(e, () => changeCase(e, 'title')) },
  { id: 'type.case.sentence', menu: 'type', sub: 'menu.changeCase', keywords: 'change case Sentence case 句首大寫 變更大小寫', enabled: hasType('text'), run: (e) => run(e, () => changeCase(e, 'sentence')) },
  { id: 'type.fullWidth', menu: 'type', sep: true, keywords: 'full width 全形', enabled: hasType('text'), run: (e) => run(e, () => convertWidth(e, 'full')) },
  { id: 'type.halfWidth', menu: 'type', keywords: 'half width 半形', enabled: hasType('text'), run: (e) => run(e, () => convertWidth(e, 'half')) },
  { id: 'type.vertical', menu: 'type', keywords: 'vertical text orientation 直排 橫排', enabled: hasType('text'), run: (e) => run(e, () => toggleWritingMode(e)), maturity: 'beta' },
  // Character panel options (also buttons in the Typography panel); checked when the current text style has them
  ...(['allCaps', 'smallCaps', 'superscript', 'subscript'] as const).map<Command>((o, i) => ({
    id: `type.${o}`, menu: 'type', sep: i === 0, keywords: `${o} caps superscript subscript 全部大寫 小型大寫 上標 下標`, enabled: hasType('text'),
    checked: (e) => { const st = currentTextStyle(e); return !!st && (st.caps === o || st.position === o); },
    run: (e) => run(e, () => toggleTextOption(e, o)),
  })),
  // keyboard type adjustments (Illustrator's keys); they also work while typing in a text object
  ...TYPE_KEYS.map<Command>(([id, shortcut, what, dir, times]) => ({ id: `type.${id}`, menu: 'type', hidden: true, shortcut, keywords: `type ${what} 文字 字級 字距 行距 基線`, enabled: hasType('text'), run: (e) => run(e, () => nudgeText(e, what, dir, times)) })),
  // Select
  { id: 'select.allObjects', menu: 'select', shortcut: 'Mod+A', keywords: 'select all 全選', enabled: hasDoc, run: (e) => {
    const s = e.active()!;
    const root = s.doc.nodes[isolationScope(s)]; // in isolation mode: everything in the isolated group
    if (root.type === 'group') e.select(root.children.filter((id) => s.doc.nodes[id].visible && !s.doc.nodes[id].locked));
  } },
  { id: 'select.allOnArtboard', menu: 'select', shortcut: 'Mod+Alt+A', keywords: 'select all on active artboard 全選使用中的畫板', enabled: (e) => (!e.active() ? 'reason.noDocument' : e.active()!.doc.artboards.length ? true : 'error.noArtboard'), run: (e) => run(e, () => sel.selectAllOnArtboard(e)) },
  { id: 'select.deselect', menu: 'select', shortcut: 'Mod+Shift+A', keywords: 'deselect 取消選取', enabled: hasDoc, run: (e) => {
    e.select([]);
    if (e.active()?.rasterSelection) sel.deselectPixels(e);
    if (e.state.activeTextNode) endTextEdit(e);
  } },
  { id: 'select.reselect', menu: 'select', shortcut: 'Mod+6', keywords: 'reselect repeat select same 重新選取', enabled: (e) => (!e.active() ? 'reason.noDocument' : e.lastSelectSame ? true : 'error.nothingToReselect'), run: (e) => run(e, () => reselect(e)) },
  ...SAME_KINDS.map<Command>((k) => ({
    id: `select.same.${k}`, menu: 'select', sub: 'menu.selectSame', keywords: `select same ${k} 選取相同`,
    enabled: (e) => (!e.active() ? 'reason.noDocument' : e.active()!.selection.length ? true : 'reason.noSelection'),
    run: (e) => run(e, () => selectSame(e, k)),
  })),
  { id: 'select.allPixels', menu: 'select', sep: true, keywords: 'select all pixels 全選像素', enabled: hasDoc, run: (e) => run(e, () => sel.selectAllPixels(e)) },
  { id: 'select.invert', menu: 'select', shortcut: 'Mod+Shift+I', keywords: 'invert selection 反轉選取', enabled: hasDoc, run: (e) => run(e, () => sel.modifySelection(e, 'invert')) },
  { id: 'select.feather', menu: 'select', shortcut: 'Shift+F6', keywords: 'feather 羽化', enabled: hasPixelSel, run: (e) => prompt(e, 'cmd.select.feather', 'label.radiusPx', '8', (v) => sel.modifySelection(e, 'feather', v)) },
  { id: 'select.expand', menu: 'select', keywords: 'expand grow 擴張', enabled: hasPixelSel, run: (e) => prompt(e, 'cmd.select.expand', 'label.distancePx', '4', (v) => sel.modifySelection(e, 'expand', v)) },
  { id: 'select.contract', menu: 'select', keywords: 'contract shrink 縮減', enabled: hasPixelSel, run: (e) => prompt(e, 'cmd.select.contract', 'label.distancePx', '4', (v) => sel.modifySelection(e, 'contract', v)) },
  { id: 'select.colorRange', menu: 'select', keywords: 'color range 顏色範圍', enabled: hasDoc, run: (e) => prompt(e, 'cmd.select.colorRange', 'label.fuzziness', '40', (v) => sel.selectColorRange(e, e.state.fill ?? { r: 0, g: 0, b: 0, a: 1 }, v)) },
  { id: 'select.quickMask', menu: 'select', shortcut: 'Q', sep: true, keywords: 'quick mask mode paint selection 快速遮色片 以快速遮色片模式編輯', enabled: hasDoc, checked: (e) => !!e.active()?.quickMask, run: (e) => run(e, () => sel.toggleQuickMask(e)) },
  { id: 'select.fromLayer', menu: 'select', keywords: 'load transparency layer selection 載入選取範圍', enabled: single, run: (e) => run(e, () => sel.selectionFromLayer(e, e.active()!.activeLayer ?? e.active()!.selection[0])) },
  // Filter (destructive, with preview)
  ...FILTERS.map<Command>((f, i) => ({ id: `filter.${f.id}`, menu: 'filter', sub: `menu.filter.${f.category}`, sep: i === 0, keywords: `filter ${f.id} 濾鏡`, enabled: filterTarget, maturity: f.maturity === 'beta' ? 'beta' : undefined, run: (e) => dialog(e, { kind: 'filter', filter: f.id }) })),
  { id: 'filter.liquify', menu: 'filter', sep: true, keywords: 'liquify warp 液化', enabled: pixelTarget, run: (e) => e.setTool('liquify'), maturity: 'experimental' },
  // Effect (non-destructive)
  ...FX.map<Command>((t) => ({ id: `effect.${t}`, menu: 'effect', keywords: `effect live ${t} 效果 非破壞`, enabled: hasSel, run: (e) => run(e, () => lay.addEffect(e, t)) })),
  // vector effects: added with default values, then adjusted in the Effects panel (shown for that)
  ...PATH_EFFECT_TYPES.map<Command>((t, i) => ({ id: `effect.vector.${t}`, menu: 'effect', sub: 'menu.vectorEffects', sep: i === 0, keywords: `effect vector ${t} 向量效果 圓角 鋸齒 粗糙 收縮 膨脹 變形 彎曲 warp arc flag`, enabled: nPaths(1), run: (e) => run(e, () => { pfx.addPathEffect(e, t); togglePanel(e, 'effects', true); }) })),
  // View
  { id: 'view.zoomIn', menu: 'view', shortcut: 'Mod+=', moreShortcuts: ['Mod+Shift+='], keywords: 'zoom in 放大', enabled: hasDoc, run: (e) => e.setZoom((e.active()?.viewport.zoom ?? 1) * 1.25) },
  { id: 'view.zoomOut', menu: 'view', shortcut: 'Mod+-', keywords: 'zoom out 縮小', enabled: hasDoc, run: (e) => e.setZoom((e.active()?.viewport.zoom ?? 1) / 1.25) },
  { id: 'view.fit', menu: 'view', shortcut: 'Mod+0', keywords: 'fit artboard 符合視窗', enabled: hasDoc, run: (e) => e.fitToScreen() },
  { id: 'view.actual', menu: 'view', shortcut: 'Mod+1', keywords: 'actual size 100% 實際尺寸', enabled: hasDoc, run: (e) => e.setZoom(1) },
  { id: 'view.resetRotation', menu: 'view', keywords: 'reset rotation 重設旋轉', enabled: hasDoc, run: (e) => { const s = e.active()!; s.viewport = { ...s.viewport, rotation: 0 }; s.touch(); } },
  { id: 'view.rulers', menu: 'view', shortcut: 'Mod+R', sep: true, keywords: 'rulers 尺規', checked: (e) => e.state.view.rulers, run: (e) => e.store.set((s) => ({ view: { ...s.view, rulers: !s.view.rulers } })) },
  { id: 'view.grid', menu: 'view', shortcut: "Mod+'", keywords: 'grid 格線', checked: (e) => e.state.view.grid, run: (e) => e.store.set((s) => ({ view: { ...s.view, grid: !s.view.grid, snap: { ...s.view.snap, grid: !s.view.grid } } })) },
  { id: 'view.guides', menu: 'view', shortcut: 'Mod+;', keywords: 'guides 參考線', checked: (e) => e.state.view.guides, run: (e) => e.store.set((s) => ({ view: { ...s.view, guides: !s.view.guides } })) },
  { id: 'view.snap', menu: 'view', shortcut: 'Mod+Shift+;', keywords: 'snap smart guides 對齊 吸附 智慧參考線', checked: (e) => e.state.view.snap.enabled, run: (e) => e.store.set((s) => ({ view: { ...s.view, snap: { ...s.view.snap, enabled: !s.view.snap.enabled } } })) },
  // what Snap pulls to (also Properties ▸ Snap Options); each is a View menu toggle
  ...(['points', 'grid', 'guides', 'objects', 'artboards'] as const).map<Command>((k) => ({
    id: `view.snapTo.${k}`,
    menu: 'view',
    sub: 'menu.snapTo',
    keywords: `snap to ${k} 靠齊 吸附`,
    checked: (e) => e.state.view.snap[k],
    run: (e) => e.store.set((st) => ({ view: { ...st.view, snap: { ...st.view.snap, [k]: !st.view.snap[k] } } })),
  })),
  { id: 'view.pixelPreview', menu: 'view', shortcut: 'Mod+Alt+Y', keywords: 'pixel preview antialiasing export pixels 像素預視 鋸齒', enabled: hasDoc, checked: (e) => !!e.active()?.pixelPreview, run: (e) => { const s = e.active()!; s.pixelPreview = !s.pixelPreview; s.touch(); } },
  { id: 'view.outline', menu: 'view', shortcut: 'Mod+Y', keywords: 'outline view wireframe preview 外框檢視 線框', enabled: hasDoc, checked: (e) => !!e.active()?.outlineView, run: (e) => { const s = e.active()!; s.outlineView = !s.outlineView; s.touch(); } },
  { id: 'view.gridOptions', menu: 'view', keywords: 'grid options gridline every subdivisions spacing 格線選項 格線間距 細分', enabled: writable, run: (e) => dialog(e, { kind: 'grid-options' }) },
  { id: 'view.transparencyGrid', menu: 'view', shortcut: 'Mod+Shift+D', keywords: 'transparency grid checkerboard 透明度格點', checked: (e) => !!e.state.view.transparencyGrid, run: (e) => e.store.set((s) => ({ view: { ...s.view, transparencyGrid: !s.view.transparencyGrid } })) },
  { id: 'view.pixelGrid', menu: 'view', keywords: 'pixel grid 像素格點', checked: (e) => e.state.view.pixelGrid, run: (e) => e.store.set((s) => ({ view: { ...s.view, pixelGrid: !s.view.pixelGrid } })) },
  { id: 'view.newGuides', menu: 'view', keywords: 'new guide guide layout columns rows gutter margin 新增參考線 參考線版面 欄 列 間距 邊界', enabled: writable, run: (e) => dialog(e, { kind: 'new-guides' }) },
  { id: 'view.clearGuides', menu: 'view', keywords: 'clear guides 清除參考線', enabled: writable, run: (e) => run(e, () => docOps.clearGuides(e)) },
  { id: 'view.lockGuides', menu: 'view', shortcut: 'Mod+Alt+;', keywords: 'lock guides 鎖定參考線', checked: (e) => e.state.view.guidesLocked, run: (e) => { e.store.set((s) => ({ view: { ...s.view, guidesLocked: !s.view.guidesLocked } })); const s = e.active(); if (s?.selectedGuide) { s.selectedGuide = null; s.touch(); } } },
  { id: 'view.makeGuides', menu: 'view', keywords: 'make guides path to guide 製作參考線 路徑轉參考線', enabled: (e) => (guideablePaths(e).length ? writable(e) : 'reason.needPath'), run: (e) => run(e, () => makeGuides(e)) },
  { id: 'view.releaseGuides', menu: 'view', keywords: 'release guides guide to path 釋放參考線', enabled: (e) => (e.active()?.doc.guides.some(isPathGuide) ? writable(e) : 'reason.noPathGuides'), run: (e) => run(e, () => releaseGuides(e)) },
  { id: 'view.focus', menu: 'view', shortcut: 'F', sep: true, keywords: 'focus mode hide panels 專注模式', checked: (e) => e.state.focusMode, run: (e) => e.store.set((s) => ({ focusMode: !s.focusMode })) },
  { id: 'view.fullscreen', menu: 'view', shortcut: 'Mod+Shift+F', keywords: 'full screen 全螢幕', run: () => (document.fullscreenElement ? void document.exitFullscreen() : void document.documentElement.requestFullscreen?.()) },
  { id: 'view.theme', menu: 'view', hidden: true, keywords: 'dark light theme brightness 深色 淺色 主題 亮度', run: (e) => e.store.set((s) => ({ theme: nextBrightness(s.theme) })) },
  ...BRIGHTNESS.map<Command>((b, i) => ({ id: `view.brightness.${b}`, menu: 'view', sub: 'menu.brightness', sep: i === 0, keywords: `ui brightness theme ${b} 使用者介面 亮度 主題 深色 淺色`, checked: (e) => resolvedBrightness(e.state.theme) === b, run: (e) => e.store.set({ theme: b }) })),
  // Window
  ...WORKSPACES.map<Command>((w, i) => ({ id: `window.workspace.${w}`, menu: 'window', sub: 'menu.workspace', sep: i === 0, keywords: `workspace ${w} 工作區`, checked: (e) => e.state.workspace === w, run: (e) => e.setWorkspace(w) })),
  { id: 'window.taskBar', menu: 'window', sep: true, keywords: 'contextual task bar 內容相關工作列', checked: (e) => e.state.taskBar, run: (e) => e.store.set((s) => ({ taskBar: !s.taskBar })) },
  ...PANEL_IDS.map<Command>((p, i) => ({ id: `window.panel.${p}`, menu: 'window', sep: i === 0, keywords: `panel ${p} 面板`, checked: (e) => isPanelShown(layoutFor(e.state.layouts, e.state.workspace), e.state.panels, p), run: (e) => togglePanel(e, p) })),
  { id: 'window.resetPanels', menu: 'window', sep: true, keywords: 'reset workspace panels 重設工作區', run: (e) => e.store.set((s) => ({ panels: defaultPanelStates(s.workspace), dockWidth: 265, stripOpen: null, layouts: { ...s.layouts, [s.workspace]: undefined } })) },
  { id: 'window.language', menu: 'window', keywords: 'language 語言 english 中文', run: (e) => e.store.set((s) => ({ lang: s.lang === 'zh-TW' ? 'en' : 'zh-TW' })) },
  // Help
  { id: 'edit.keyboardShortcuts', menu: 'edit', shortcut: 'Mod+Alt+Shift+K', sep: true, keywords: 'keyboard shortcuts customize preset illustrator 鍵盤快速鍵 自訂', run: (e) => dialog(e, { kind: 'shortcuts' }) },
  { id: 'edit.swapColors', menu: 'edit', hidden: true, shortcut: 'X', keywords: 'swap fill stroke 交換填色與筆畫', run: (e) => swapProxy(e) },
  { id: 'edit.defaultColors', menu: 'edit', hidden: true, shortcut: 'D', keywords: 'default fill stroke 預設填色與筆畫', run: (e) => defaultProxy(e) },
  { id: 'edit.toggleFillStroke', menu: 'edit', hidden: true, keywords: 'fill stroke toggle front active 填色 筆畫 切換 作用中', run: (e) => e.store.set((s) => ({ colorTarget: s.colorTarget === 'fill' ? 'stroke' : 'fill' })) },
  { id: 'edit.brushSizeUp', menu: 'edit', hidden: true, shortcut: ']', keywords: 'brush size bigger 筆刷變大', run: (e) => brushSize(e, 1.15) },
  { id: 'edit.brushSizeDown', menu: 'edit', hidden: true, shortcut: '[', keywords: 'brush size smaller 筆刷變小', run: (e) => brushSize(e, 1 / 1.15) },
  { id: 'help.shortcuts', menu: 'help', shortcut: 'Mod+/', keywords: 'keyboard shortcuts 快捷鍵', run: (e) => dialog(e, { kind: 'shortcuts' }) },
  { id: 'help.about', menu: 'help', keywords: 'about version commit 關於 版本', run: (e) => dialog(e, { kind: 'about' }) },
  {
    id: 'help.backup', menu: 'help', keywords: 'download backup 下載備份', enabled: hasDoc,
    run: (e) => void e.guardAsync(async () => {
      const s = e.active()!;
      download(new Blob([(await packageBytes(s)) as BlobPart]), `${s.doc.name}.formative`);
    }),
  },
];

export const commandById = new Map(COMMANDS.map((c) => [c.id, c]));

export function isEnabled(e: EditorEngine, c: Command): true | string {
  try {
    return c.enabled ? c.enabled(e) : true;
  } catch {
    return 'reason.unavailable';
  }
}

/** Window menu: show a panel (placing it if needed, expanded, as the active tab) or hide it. */
export function togglePanel(e: EditorEngine, id: PanelId, show?: boolean): void {
  const ws = e.state.workspace;
  const layout = layoutFor(e.state.layouts, ws);
  const shown = isPanelShown(layout, e.state.panels, id);
  // with the dock collapsed to icons (or on a phone-narrow window) docked panels are icons too
  const iconic = e.state.narrow || e.state.dockCollapsed;
  // a panel collapsed to an icon opens next to the strip (choosing it again closes it there; it stays an icon)
  const at = findPanel(iconic ? iconicView(layout) : layout, id);
  if (at?.area === 'strip' && shown && show !== false) {
    const open = show === true || e.state.stripOpen !== id;
    e.store.set((s) => ({ layouts: { ...s.layouts, [ws]: setActiveTab(layout, id) }, stripOpen: open ? id : null }));
    return;
  }
  if (show === false && e.state.stripOpen === id) e.store.set({ stripOpen: null });
  if (show ?? !shown) {
    const placed = setActiveTab(placePanel(layout, id), id);
    const asIcon = iconic && findPanel(placed, id)?.area !== 'floating';
    e.store.set((s) => ({
      layouts: { ...s.layouts, [ws]: placed },
      panels: { ...s.panels, [id]: { collapsed: false, visible: true } },
      stripOpen: asIcon ? id : s.stripOpen,
    }));
  } else e.store.set((s) => ({ panels: { ...s.panels, [id]: { ...(s.panels[id] ?? { collapsed: false }), visible: false } } }));
}

function brushSize(e: EditorEngine, k: number): void {
  const f = (v: number) => Math.max(1, Math.min(2000, v * k));
  e.setOptions((o) => ({ brush: { ...o.brush, size: f(o.brush.size) }, eraser: { ...o.eraser, size: f(o.eraser.size) }, clone: { ...o.clone, size: f(o.clone.size) }, tone: { ...o.tone, size: f(o.tone.size) }, smudge: { ...o.smudge, size: f(o.smudge.size) } }));
}

export function runCommand(e: EditorEngine, id: string): void {
  const c = commandById.get(id);
  if (!c) return;
  if (e.commandSpy?.(id)) return;
  const ok = isEnabled(e, c);
  if (ok !== true) {
    e.toast('info', ok);
    return;
  }
  e.store.set((s) => ({ recentCommands: [id, ...s.recentCommands.filter((x) => x !== id)].slice(0, 8) }));
  void c.run(e);
}

export { importFiles };
