// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { zhTW } from '../../src/app/locales/zh-TW';
import { en } from '../../src/app/locales/en';
import { COMMANDS, COMMAND_GROUPS, MENUS, menuCommands, menuPlacement } from '../../src/app/commands';
import { TOOLS, TOOLBAR } from '../../src/tools/registry';
import { shortcutConflicts, normalize } from '../../src/app/shortcuts';
import { BLEND_MODES } from '../../src/core/document/types';
import { FILTERS } from '../../src/features/filterRegistry';
import { tr } from '../../src/app/i18n';

function walk(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(f) && !p.includes('locales')) out.push(p);
  }
  return out;
}

describe('i18n completeness (§66)', () => {
  it('both locales have exactly the same keys', () => {
    expect(Object.keys(zhTW).sort()).toEqual(Object.keys(en).sort());
  });

  it('every static key referenced in source exists', () => {
    const prefixes = ['action', 'adj', 'adjkind', 'align', 'appearance', 'about', 'bg', 'blend', 'brush', 'canvasSize', 'cmd', 'color', 'confirm', 'effects', 'error', 'export', 'fillRule', 'find', 'format', 'fparam', 'fx', 'history', 'home', 'imageSize', 'job', 'label', 'layers', 'mask', 'menu', 'new', 'offset', 'opt', 'paint', 'palette', 'panel', 'panelui', 'props', 'reason', 'report', 'resample', 'save', 'shape', 'shortcut', 'status', 'storage', 'stroke', 'swatch', 'template', 'text', 'toast', 'tool', 'tooldesc', 'tooltip', 'typo', 'typography', 'viewport', 'workspace'];
    const re = new RegExp(`['\`]((?:${prefixes.join('|')})\\.[A-Za-z0-9_.]+)['\`]`, 'g');
    const missing = new Set<string>();
    for (const f of walk('src')) {
      for (const m of readFileSync(f, 'utf8').matchAll(re)) {
        const k = m[1];
        if (k.endsWith('.') || /\.(ts|tsx|js|png|svg|woff)$/.test(k)) continue;
        if (!(k in en)) missing.add(`${k} (${f})`);
      }
    }
    expect([...missing]).toEqual([]);
  });

  it('dynamic keys: commands, tools, menus, blend modes, filters, history labels', () => {
    const keys = [
      ...COMMANDS.map((c) => `cmd.${c.id}`),
      ...COMMANDS.filter((c) => c.sub).map((c) => c.sub!),
      ...COMMAND_GROUPS.map((m) => `menu.${m}`),
      ...TOOLS.flatMap((t) => [`tool.${t.meta.id}`, `tooldesc.${t.meta.id}`]),
      ...BLEND_MODES.map((b) => `blend.${b}`),
      ...FILTERS.flatMap((f) => [f.label, `menu.filter.${f.category}`, ...f.params.map((p) => `fparam.${p.key}`), ...(f.params.flatMap((p) => p.options ?? []).map((o) => `fparam.${o}`))]),
      ...['paint', 'erase', 'clone', 'heal', 'dodge', 'burn', 'sponge'].map((m) => `history.${m}`),
    ];
    expect(keys.filter((k) => !(k in en))).toEqual([]);
  });

  it('translation falls back and keeps payloads', () => {
    expect(tr('zh-TW', 'save.saved')).toBe('已保存');
    expect(tr('en', 'error.glyphsMissing:中文')).toMatch(/glyphs for: 中文$/);
    expect(tr('en', 'not.a.key')).toBe('not.a.key');
    expect(tr('zh-TW', 'status.selected', 3)).toContain('3');
  });
});

describe('registries (§58, §63)', () => {
  it('no shortcut conflicts between commands and tools', () => {
    expect(shortcutConflicts()).toEqual([]);
  });

  it('every toolbar entry refers to a registered tool with a unique id', () => {
    const ids = TOOLS.map((t) => t.meta.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const g of TOOLBAR) for (const id of g.tools) expect(ids).toContain(id);
    for (const id of ids) expect(TOOLBAR.some((g) => g.tools.includes(id))).toBe(true);
  });

  it('command ids are unique and each belongs to a menu', () => {
    const ids = COMMANDS.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const c of COMMANDS) expect(COMMAND_GROUPS).toContain(c.menu);
  });

  it("the menu bar is Illustrator's nine menus; Image and Layer are Object submenus, filters close Effect", () => {
    expect(MENUS).toEqual(['file', 'edit', 'object', 'type', 'select', 'effect', 'view', 'window', 'help']);
    for (const c of COMMANDS) expect(MENUS).toContain(menuPlacement(c).menu);
    const object = menuCommands('object');
    const image = object.filter((c) => c.menu === 'image');
    expect(image.length).toBeGreaterThan(3);
    expect(image.every((c) => c.sub?.startsWith('menu.image'))).toBe(true);
    expect(image.find((c) => c.id === 'image.adjust.levels')?.sub).toBe('menu.image>menu.adjustments');
    expect(object.filter((c) => c.menu === 'layer').every((c) => c.sub?.startsWith('menu.layer'))).toBe(true);
    // the placed commands follow Object's own, each group after a separator
    const firstPlaced = object.findIndex((c) => c.menu !== 'object');
    expect(object.slice(firstPlaced).every((c) => c.menu !== 'object')).toBe(true);
    expect(object[firstPlaced].sep).toBe(true);
    const effect = menuCommands('effect');
    expect(effect.some((c) => c.id === 'filter.gaussianBlur' || c.menu === 'filter')).toBe(true);
    expect(effect.filter((c) => c.menu === 'filter' && c.id !== 'filter.liquify').every((c) => c.sub?.startsWith('menu.filter.'))).toBe(true);
  });

  it('shortcut normalisation', () => {
    expect(normalize('Shift+Mod+z')).toBe('Mod+Shift+Z');
    expect(normalize('+')).toBe('Shift+=');
  });
});
