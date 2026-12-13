/**
 * The toolbar, laid out like a desktop illustration editor's: tools in two
 * columns (or one), grouped — the group's current tool shows, the others are
 * in its flyout (hold, right-click or →; Alt-click steps through them) — in
 * sections separated by a rule; under them the fill / stroke boxes with their
 * swap and default buttons, the Color / Gradient / None buttons, the screen
 * mode button and "…", which opens a list of every tool.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { TOOLBAR, TOOL_SECTIONS, getTool } from '../tools/registry';
import type { ToolId } from '../app/types';
import { useEditor, useEngine, useSession, useTr } from './context';
import { Icon } from './ui/Icon';
import { Badge } from './ui/controls';
import { commandShortcut, displayShortcut, toolShortcut } from '../app/shortcuts';
import { ColorPicker } from './ColorPicker';
import { tr } from '../app/i18n';
import { runCommand } from '../app/commands';
import { canDrawInside } from '../app/ops/drawMode';
import { applyProxyColor, applyProxyGradient, defaultProxy, paintColor, paintCss, proxyValue, swapProxy, type ProxyTarget, type ProxyValue } from '../app/ops/colorProxy';
import type { RGBA } from '../core/document/types';

export function visibleIn(id: ToolId, ws: string): boolean {
  const w = getTool(id).meta.workspaces;
  return w === 'all' || ws === 'hybrid' || ws === 'essentials' || (w as string[]).includes(ws);
}

type Fly = { group: string; left: number; top: number; focus: boolean };

export function Toolbar() {
  const engine = useEngine();
  const t = useTr();
  const tool = useEditor((s) => s.tool);
  const groupTool = useEditor((s) => s.groupTool);
  const ws = useEditor((s) => s.workspace);
  // a phone-narrow window keeps the toolbar beside the canvas in one column
  const cols = useEditor((s) => (s.narrow ? 1 : s.toolbarColumns));
  const keymap = useEditor((s) => s.keymap);
  const [fly, setFly] = useState<Fly | null>(null);
  const [drawer, setDrawer] = useState(false);
  const nav = useRef<HTMLElement>(null);
  const press = useRef<ReturnType<typeof setTimeout> | null>(null);
  const groups = TOOLBAR.map((g) => ({ ...g, tools: g.tools.filter((id) => visibleIn(id, ws)) })).filter((g) => g.tools.length);
  const key = (id: ToolId) => toolShortcut(keymap, id);
  const label = (id: ToolId) => `${t(`tool.${id}`)}${key(id) ? ` (${displayShortcut(key(id)!)})` : ''}`;

  const openFly = (group: string, btn: HTMLElement, focus = false) => {
    const r = btn.getBoundingClientRect();
    const n = nav.current?.getBoundingClientRect();
    // beside the toolbar, kept on screen
    setFly({ group, left: Math.min((n?.right ?? r.right) + 4, window.innerWidth - 228), top: Math.max(4, Math.min(r.top, window.innerHeight - 160)), focus });
  };
  const clearPress = () => {
    if (press.current) clearTimeout(press.current);
    press.current = null;
  };

  const toolButton = (g: (typeof groups)[number]) => {
    const shown = (groupTool[g.group] && g.tools.includes(groupTool[g.group]) ? groupTool[g.group] : g.tools[0]) as ToolId;
    const active = g.tools.includes(tool);
    const meta = getTool(shown).meta;
    const multi = g.tools.length > 1;
    return (
      <button
        key={g.group}
        type="button"
        className={`tool${active ? ' active' : ''}`}
        aria-pressed={active}
        aria-label={t(`tool.${shown}`)}
        aria-haspopup={multi ? 'menu' : undefined}
        aria-keyshortcuts={key(shown) ?? undefined}
        data-testid={`tool-${shown}`}
        title={`${label(shown)}\n${t(`tooldesc.${shown}`)}${meta.maturity !== 'stable' ? `\n[${meta.maturity}]` : ''}${multi ? `\n${t('tooltip.holdForMore')}` : ''}`}
        onClick={(e) => {
          // Alt-click steps to the next tool of the group
          if (e.altKey && multi) engine.setTool(g.tools[(g.tools.indexOf(shown) + 1) % g.tools.length]);
          else engine.setTool(shown);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          if (multi) openFly(g.group, e.currentTarget);
        }}
        onKeyDown={(e) => {
          if (multi && (e.key === 'ArrowRight' || (e.key === 'ArrowDown' && e.altKey))) {
            e.preventDefault();
            openFly(g.group, e.currentTarget, true);
          }
        }}
        onPointerDown={(e) => {
          if (!multi || e.button !== 0) return;
          const btn = e.currentTarget;
          press.current = setTimeout(() => openFly(g.group, btn), 400);
        }}
        onPointerUp={clearPress}
        onPointerLeave={clearPress}
      >
        <Icon name={meta.icon} size={18} />
        {multi && <span className="tool-corner" aria-hidden="true" />}
      </button>
    );
  };

  return (
    <nav ref={nav} className={`toolbar cols-${cols}`} aria-label={t('label.tools')} data-testid="toolbar">
      <div className="toolbar-head">
        <button
          type="button"
          className="toolbar-cols"
          aria-label={t(cols === 2 ? 'toolbar.oneColumn' : 'toolbar.twoColumns')}
          title={t(cols === 2 ? 'toolbar.oneColumn' : 'toolbar.twoColumns')}
          onClick={() => engine.store.set({ toolbarColumns: cols === 2 ? 1 : 2 })}
          data-testid="toolbar-columns"
        >
          <Icon name={cols === 2 ? 'chevronsLeft' : 'chevronsRight'} size={12} />
        </button>
      </div>
      <div className="toolbar-tools">
        <div className="tool-section" role="group" aria-label={t('label.tools')}>
          {groups.map((g) => {
            const editSlot = g.group === 'zoom' && (
              <button key="edit-toolbar" type="button" className={`tool new-dot${drawer ? ' active' : ''}`} aria-label={t('toolbar.edit')} title={t('toolbar.edit')} aria-expanded={drawer} onClick={() => setDrawer(!drawer)} data-testid="toolbar-edit">
                <Icon name="toolbarEdit" size={18} />
              </button>
            );
            const button = toolButton(g);
            return editSlot ? [editSlot, button] : button;
          })}
        </div>
      </div>
      <ColorProxy />
      <DrawModes />
      <div className="toolbar-foot">
        <button type="button" className="tool" aria-label={t('cmd.view.focus')} title={`${t('cmd.view.focus')} (F)`} onClick={() => runCommand(engine, 'view.focus')} data-testid="toolbar-screen-mode">
          <Icon name="screenMode" size={18} />
        </button>
        <QuickMaskButton />
        <button type="button" className={`tool tool-more${drawer ? ' active' : ''}`} aria-label={t('toolbar.allTools')} title={t('toolbar.allTools')} aria-expanded={drawer} onClick={() => setDrawer(!drawer)} data-testid="toolbar-all-tools">
          <Icon name="more" size={18} />
        </button>
      </div>
      {fly && <Flyout fly={fly} group={groups.find((g) => g.group === fly.group)} close={() => setFly(null)} />}
      {drawer && <AllToolsDrawer anchor={nav.current} close={() => setDrawer(false)} />}
    </nav>
  );
}

/**
 * Draw Normal / Draw Behind / Draw Inside (Shift+D steps through them): where
 * the drawing tools put new objects. Draw Inside needs one selected object.
 */
function DrawModes() {
  const engine = useEngine();
  const t = useTr();
  const mode = useEditor((st) => st.drawMode);
  useEditor((st) => st.rev);
  const s = useSession();
  const inside = !!s && canDrawInside(s);
  const modes = [
    ['normal', 'drawNormal'],
    ['behind', 'drawBehind'],
    ['inside', 'drawInside'],
  ] as const;
  return (
    <div className="draw-modes" role="group" aria-label={t('drawMode.label')}>
      {modes.map(([m, icon]) => {
        const disabled = !s || (m === 'inside' && !inside && mode !== 'inside');
        return (
          <button
            key={m}
            type="button"
            className={`tool${mode === m ? ' active' : ''}`}
            aria-pressed={mode === m}
            aria-label={t(`drawMode.${m}`)}
            title={`${t(`drawMode.${m}`)}${m === 'inside' && !inside ? `\n${t('drawMode.needOne')}` : ''}`}
            disabled={disabled}
            onClick={() => engine.store.set({ drawMode: m })}
            data-testid={`draw-${m}`}
          >
            <Icon name={icon} size={18} />
          </button>
        );
      })}
    </div>
  );
}

/** Edit in Quick Mask Mode (Q): paint the selection; pressed while the mode is on. */
function QuickMaskButton() {
  const engine = useEngine();
  const t = useTr();
  const s = useSession();
  const keymap = useEditor((st) => st.keymap);
  const on = !!s?.quickMask;
  const key = commandShortcut(keymap, 'select.quickMask');
  const label = t('cmd.select.quickMask');
  return (
    <button
      type="button"
      className={`tool${on ? ' active' : ''}`}
      aria-label={label}
      title={key ? `${label} (${displayShortcut(key)})` : label}
      aria-pressed={on}
      disabled={!s}
      onClick={() => runCommand(engine, 'select.quickMask')}
      data-testid="quick-mask-toggle"
    >
      <Icon name="quickMask" size={18} />
    </button>
  );
}

/** A tool group's flyout: every tool of the group with its key; Escape or a click outside closes it. */
function Flyout({ fly, group, close }: { fly: Fly; group: { group: string; tools: ToolId[] } | undefined; close: () => void }) {
  const engine = useEngine();
  const t = useTr();
  const tool = useEditor((s) => s.tool);
  const keymap = useEditor((s) => s.keymap);
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    // stay inside the window
    const top = Math.max(4, Math.min(fly.top, window.innerHeight - el.offsetHeight - 4));
    el.style.top = `${top}px`;
    if (fly.focus) el.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [fly]);
  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) close();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('keydown', key);
    };
  }, [close]);
  if (!group) return null;
  return (
    <div ref={box} className="tool-flyout" role="menu" aria-label={t(`tool.${group.tools[0]}`)} style={{ left: fly.left, top: fly.top }} onPointerLeave={(e) => e.pointerType === 'mouse' && close()} data-testid="tool-flyout">
      {group.tools.map((id) => {
        const m = getTool(id).meta;
        const k = toolShortcut(keymap, id);
        return (
          <button
            key={id}
            type="button"
            role="menuitem"
            className={`menu-item${id === tool ? ' active' : ''}`}
            data-testid={`tool-${id}`}
            onClick={() => {
              engine.setTool(id);
              close();
            }}
            onKeyDown={(e) => {
              const items = Array.from(box.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
              const i = items.indexOf(e.currentTarget);
              if (e.key === 'ArrowDown') items[(i + 1) % items.length]?.focus();
              else if (e.key === 'ArrowUp') items[(i - 1 + items.length) % items.length]?.focus();
              else return;
              e.preventDefault();
            }}
          >
            <Icon name={m.icon} size={16} />
            <span className="menu-label">
              {t(`tool.${id}`)}
              <Badge kind={m.maturity} />
            </span>
            {k && <kbd>{displayShortcut(k)}</kbd>}
          </button>
        );
      })}
    </div>
  );
}

/** "…": every tool by section, with a search box; tools this workspace leaves off the toolbar are marked. */
function AllToolsDrawer({ anchor, close }: { anchor: HTMLElement | null; close: () => void }) {
  const engine = useEngine();
  const t = useTr();
  const tool = useEditor((s) => s.tool);
  const ws = useEditor((s) => s.workspace);
  const keymap = useEditor((s) => s.keymap);
  const lang = useEditor((s) => s.lang);
  const [q, setQ] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const r = anchor?.getBoundingClientRect();
  useEffect(() => {
    input.current?.focus();
    const down = (e: PointerEvent) => {
      const tgt = e.target as Node;
      if (!box.current?.contains(tgt) && !(tgt as HTMLElement).closest?.('[data-testid="toolbar-all-tools"], [data-testid="toolbar-edit"]')) close();
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('keydown', key);
    };
  }, [close]);
  const qq = q.trim().toLowerCase();
  const match = (id: ToolId) => !qq || [tr('zh-TW', `tool.${id}`), tr('en', `tool.${id}`), toolShortcut(keymap, id) ?? ''].some((x) => x.toLowerCase().includes(qq));
  const sections = useMemo(() => TOOL_SECTIONS.map((name, i) => ({ name, tools: TOOLBAR.filter((g) => g.section === i).flatMap((g) => g.tools) })), []);
  return (
    <div ref={box} className="all-tools" role="dialog" aria-label={t('toolbar.allTools')} style={{ left: (r?.right ?? 60) + 4, top: (r?.top ?? 80) + 4 }} data-testid="all-tools" lang={lang}>
      <div className="all-tools-head">
        <span>{t('toolbar.allTools')}</span>
        <button type="button" className="icon-btn small" aria-label={t('action.close')} onClick={close}>
          <Icon name="close" size={12} />
        </button>
      </div>
      <input ref={input} className="all-tools-search" type="search" value={q} placeholder={t('toolbar.searchTools')} aria-label={t('toolbar.searchTools')} onChange={(e) => setQ(e.target.value)} data-testid="all-tools-search" />
      <div className="all-tools-list">
        {sections.map((sec) => {
          const ids = sec.tools.filter(match);
          if (!ids.length) return null;
          return (
            <div key={sec.name} className="all-tools-section">
              <div className="all-tools-title">{t(`toolsection.${sec.name}`)}</div>
              {ids.map((id) => {
                const m = getTool(id).meta;
                const k = toolShortcut(keymap, id);
                const here = visibleIn(id, ws);
                return (
                  <button
                    key={id}
                    type="button"
                    className={`menu-item${id === tool ? ' active' : ''}`}
                    onClick={() => {
                      engine.setTool(id);
                      close();
                    }}
                    data-testid={`all-tools-${id}`}
                  >
                    <Icon name={m.icon} size={16} />
                    <span className="menu-label">
                      {t(`tool.${id}`)}
                      {!here && <span className="all-tools-note">{t('toolbar.notInWorkspace')}</span>}
                    </span>
                    {k && <kbd>{displayShortcut(k)}</kbd>}
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function ProxySwatch({ v, stroke }: { v: ProxyValue; stroke: boolean }) {
  if (v.kind === 'mixed') return <span className="proxy-paint mixed">?</span>;
  const css = paintCss(v.paint);
  if (!css) return <span className={`proxy-paint none${stroke ? ' stroke' : ''}`}>{stroke && <span className="hole" />}</span>;
  // a stroke box is a frame: the paint with a hole in the middle
  return (
    <span className={`proxy-paint${stroke ? ' stroke' : ''}`} style={{ background: css }}>
      {stroke && <span className="hole" />}
    </span>
  );
}

/** Fill and stroke boxes (the one in front is edited), swap, default, and Color / Gradient / None. */
function ColorProxy() {
  const engine = useEngine();
  const t = useTr();
  useSession();
  useEditor((s) => s.fill);
  useEditor((s) => s.stroke);
  const target = useEditor((s) => s.colorTarget);
  const [picker, setPicker] = useState<ProxyTarget | null>(null);
  const last = useRef<Record<ProxyTarget, RGBA>>({ fill: { r: 255, g: 255, b: 255, a: 1 }, stroke: { r: 0, g: 0, b: 0, a: 1 } });
  const fv = proxyValue(engine, 'fill');
  const sv = proxyValue(engine, 'stroke');
  for (const [k, v] of [['fill', fv], ['stroke', sv]] as const) {
    const c = v.kind === 'paint' ? paintColor(v.paint) : null;
    if (c) last.current[k] = c;
  }
  const cur = target === 'fill' ? fv : sv;
  const s = engine.active();
  const pathSelected = !!s && engine.editableSelection().some((id) => s.doc.nodes[id]?.type === 'path');
  const box = (which: ProxyTarget, v: ProxyValue) => (
    <button
      type="button"
      className={`proxy-box ${which}${target === which ? ' front' : ''}`}
      aria-pressed={target === which}
      aria-label={`${t(which === 'fill' ? 'label.fill' : 'label.stroke')}${v.kind === 'mixed' ? ` (${t('label.mixed')})` : ''}`}
      title={`${t(which === 'fill' ? 'label.fill' : 'label.stroke')} — ${t('toolbar.proxyHint')}`}
      onClick={() => {
        if (target === which) setPicker(picker === which ? null : which);
        else {
          engine.store.set({ colorTarget: which });
          setPicker(null);
        }
      }}
      onDoubleClick={() => {
        engine.store.set({ colorTarget: which });
        setPicker(which);
      }}
      data-testid={`well-${which}`}
    >
      <ProxySwatch v={v} stroke={which === 'stroke'} />
    </button>
  );
  return (
    <div className="color-proxy-wrap">
      <div className="color-proxy" data-testid="color-proxy">
        {target === 'fill' ? (
          <>
            {box('stroke', sv)}
            {box('fill', fv)}
          </>
        ) : (
          <>
            {box('fill', fv)}
            {box('stroke', sv)}
          </>
        )}
        <button type="button" className="proxy-swap" aria-label={t('cmd.edit.swapColors')} title={t('cmd.edit.swapColors')} onClick={() => swapProxy(engine)} data-testid="proxy-swap">
          <Icon name="swapCurve" size={12} />
        </button>
        <button type="button" className="proxy-default" aria-label={t('cmd.edit.defaultColors')} title={t('cmd.edit.defaultColors')} onClick={() => defaultProxy(engine)} data-testid="proxy-default">
          <span className="mini-fill" />
          <span className="mini-stroke" />
        </button>
      </div>
      <div className="proxy-modes" role="group" aria-label={t(target === 'fill' ? 'label.fill' : 'label.stroke')}>
        <button type="button" className={`proxy-mode${cur.kind === 'paint' && cur.paint.type === 'solid' ? ' active' : ''}`} aria-label={t('toolbar.modeColor')} title={t('toolbar.modeColor')} onClick={() => applyProxyColor(engine, target, last.current[target], null)} data-testid="proxy-color">
          <span className="mode-swatch" style={{ background: paintCss({ type: 'solid', color: last.current[target] }) }} />
        </button>
        <button
          type="button"
          className={`proxy-mode${cur.kind === 'paint' && (cur.paint.type === 'linear' || cur.paint.type === 'radial') ? ' active' : ''}`}
          aria-label={t('toolbar.modeGradient')}
          title={pathSelected ? t('toolbar.modeGradient') : `${t('toolbar.modeGradient')} — ${t('reason.needPath')}`}
          disabled={!pathSelected}
          onClick={() => applyProxyGradient(engine, target)}
          data-testid="proxy-gradient"
        >
          <span className="mode-swatch gradient" />
        </button>
        <button type="button" className={`proxy-mode${cur.kind === 'paint' && cur.paint.type === 'none' ? ' active' : ''}`} aria-label={t('label.none')} title={t('label.none')} onClick={() => applyProxyColor(engine, target, null, null)} data-testid="proxy-none">
          <span className="mode-swatch none" />
        </button>
      </div>
      {picker && (
        <div className="popover proxy-picker" onPointerDown={(e) => e.stopPropagation()} data-testid="proxy-picker">
          <div className="popover-head">
            <span>{t(picker === 'fill' ? 'label.fill' : 'label.stroke')}</span>
            <button type="button" className="icon-btn small" aria-label={t('action.close')} onClick={() => setPicker(null)}>
              <Icon name="close" size={12} />
            </button>
          </div>
          <ColorPicker value={(picker === 'fill' ? (fv.kind === 'paint' ? paintColor(fv.paint) : null) : sv.kind === 'paint' ? paintColor(sv.paint) : null) ?? last.current[picker]} onChange={(c) => applyProxyColor(engine, picker, c)} />
        </div>
      )}
    </div>
  );
}
