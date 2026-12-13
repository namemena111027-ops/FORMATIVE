import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useEditor, useEngine, useTr } from './context';
import { Section } from './ui/controls';
import { Icon } from './ui/Icon';
import { LayersPanel } from './panels/LayersPanel';
import { ArtboardsPanel } from './panels/ArtboardsPanel';
import { GlyphsPanel, OpenTypePanel } from './panels/TypePanels';
import { GraphicStylesPanel } from './panels/GraphicStylesPanel';
import { AdjustmentsPanel } from './panels/AdjustmentsPanel';
import { PropertiesPanel, AppearancePanel, ColorPanel, SwatchesPanel, SymbolsPanel, TypographyPanel, EffectsPanel, HistoryPanel, AlignPanel, BrushPanel, PathfinderPanel } from './panels/Panels';
import { GradientPanel, StrokePanel, TransformPanel, TransparencyPanel } from './panels/IllustratorPanels';
import {
  type DropTarget, type FloatingGroup, type GroupRef, type PanelGroup, type PanelId, type WorkspaceLayout,
  clampFloating, dockFloating, expandStripGroup, findPanel, groupsIn, iconicView, iconizeGroup, layoutFor, moveFloating, movePanel, setActiveTab,
} from '../app/panelLayout';
import { togglePanel } from '../app/commands';
import { AssetExportPanel, ColorGuidePanel } from './panels/GuideExportPanels';
import type { EditorEngine } from '../app/engine';

const PANELS: Record<PanelId, React.ComponentType> = {
  properties: PropertiesPanel,
  appearance: AppearancePanel,
  color: ColorPanel,
  swatches: SwatchesPanel,
  symbols: SymbolsPanel,
  typography: TypographyPanel,
  effects: EffectsPanel,
  layers: LayersPanel,
  history: HistoryPanel,
  align: AlignPanel,
  brush: BrushPanel,
  adjustments: AdjustmentsPanel,
  artboards: ArtboardsPanel,
  opentype: OpenTypePanel,
  glyphs: GlyphsPanel,
  graphicStyles: GraphicStylesPanel,
  stroke: StrokePanel,
  gradient: GradientPanel,
  transparency: TransparencyPanel,
  transform: TransformPanel,
  pathfinder: PathfinderPanel,
  character: () => <TypographyPanel part="character" />,
  paragraph: () => <TypographyPanel part="paragraph" />,
  colorGuide: ColorGuidePanel,
  assetExport: AssetExportPanel,
};

/** Each panel's icon in the strip (original icons). */
export const PANEL_ICONS: Record<PanelId, string> = {
  properties: 'pProperties',
  appearance: 'pAppearance',
  color: 'pColor',
  swatches: 'pSwatches',
  symbols: 'symbol',
  typography: 'type',
  effects: 'fx',
  layers: 'pLayers',
  history: 'pHistory',
  align: 'alignLeft',
  brush: 'pBrush',
  adjustments: 'adjust',
  artboards: 'pArtboards',
  opentype: 'pOpentype',
  glyphs: 'pGlyphs',
  graphicStyles: 'pStyles',
  stroke: 'pStroke',
  gradient: 'pGradient',
  transparency: 'pTransparency',
  transform: 'pTransform',
  pathfinder: 'union',
  character: 'pCharacter',
  paragraph: 'pParagraph',
  colorGuide: 'pColorGuide',
  assetExport: 'pAssetExport',
};

/** a panel tab being dragged (pointer-based, so pen and touch work too) */
type Drag = { id: PanelId; x: number; y: number; sx: number; sy: number; started: boolean; target: DropTarget | null };
const DRAG_START_PX = 5;

function setLayout(engine: EditorEngine, l: WorkspaceLayout) {
  engine.store.set((s) => ({ layouts: { ...s.layouts, [s.workspace]: l } }));
}
function toggleCollapsed(engine: EditorEngine, id: PanelId, collapsed: boolean) {
  engine.store.set((s) => ({ panels: { ...s.panels, [id]: { ...(s.panels[id] ?? { visible: true }), collapsed: !collapsed } } }));
}
/** Bring a tab to the front of its group and open it (a tab you pick or drop should show its content). */
function activateTab(engine: EditorEngine, l: WorkspaceLayout, id: PanelId) {
  setLayout(engine, setActiveTab(l, id));
  toggleCollapsed(engine, id, true);
}

/** Read the drop target under the pointer from data-drop attributes (dock slots, group headers). */
function dropAt(x: number, y: number, layout: WorkspaceLayout): DropTarget {
  const el = document.elementFromPoint(x, y) as HTMLElement | null;
  const z = el?.closest<HTMLElement>('[data-drop]');
  const v = z?.dataset.drop;
  if (v) {
    const [kind, a, b] = v.split(':');
    if (kind === 'tab') return { kind: 'tab', group: { area: a as GroupRef['area'], index: Number(b) } };
    if (kind === 'body') {
      // the upper half of a docked group inserts before it, the lower half after it
      const r = z.getBoundingClientRect();
      const i = Number(a);
      return { kind: 'dock', index: y < r.top + r.height / 2 ? i : i + 1 };
    }
    if (kind === 'dockend') return { kind: 'dock', index: layout.dock.length };
  }
  if (el?.closest('[data-testid="dock"]')) return { kind: 'dock', index: layout.dock.length };
  return { kind: 'float', x: x - 24, y: y - 12 };
}

export function PanelDock() {
  const engine = useEngine();
  const t = useTr();
  const ws = useEditor((s) => s.workspace);
  const panels = useEditor((s) => s.panels);
  const layouts = useEditor((s) => s.layouts);
  const width = useEditor((s) => s.dockWidth);
  // the strip shows each panel's name beside its icon (the strip header's toggle)
  const [names, setNames] = useState(false);
  const resize = useRef<{ x: number; w: number } | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  dragRef.current = drag;
  const layout = layoutFor(layouts, ws);
  const visible = (id: PanelId) => panels[id]?.visible !== false;
  const stripOpen = useEditor((s) => s.stripOpen) as PanelId | null;
  const narrow = useEditor((s) => s.narrow);
  const dockCollapsed = useEditor((s) => s.dockCollapsed);
  // the dock collapsed to icons (always so on a phone-narrow window): its groups head the strip
  const iconic = narrow || dockCollapsed;
  const view = iconic ? iconicView(layout) : layout;
  const stripGroups = (view.strip ?? []).map((g, i) => ({ i, tabs: g.tabs.filter(visible) })).filter((x) => x.tabs.length);
  const openAt = stripOpen && visible(stripOpen) ? findPanel(view, stripOpen) : null;
  const setDockCollapsed = (on: boolean) => engine.store.set({ dockCollapsed: on, stripOpen: null });

  // panel drag: follow the pointer on the window, drop on release
  useEffect(() => {
    if (!drag) return;
    const move = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const started = d.started || Math.hypot(e.clientX - d.sx, e.clientY - d.sy) > DRAG_START_PX;
      setDrag({ ...d, x: e.clientX, y: e.clientY, started, target: started ? dropAt(e.clientX, e.clientY, layout) : null });
    };
    const up = (e: PointerEvent) => {
      const d = dragRef.current;
      setDrag(null);
      if (!d) return;
      if (!d.started) {
        // a click on a tab (a click on a lone panel's grip does nothing)
        const at = findPanel(layout, d.id);
        if (at && groupsIn(layout, at.area)[at.index].tabs.length > 1) activateTab(engine, layout, d.id);
        return;
      }
      // the click that follows the release would hit whatever is under the pointer now (a collapse toggle, a tab): swallow it
      const swallow = (ev: MouseEvent) => {
        ev.stopPropagation();
        ev.preventDefault();
      };
      window.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener('click', swallow, true), 0);
      const to = dropAt(e.clientX, e.clientY, layout);
      setLayout(engine, movePanel(layout, d.id, to));
      if (to.kind !== 'dock') toggleCollapsed(engine, d.id, true); // a new tab or a floating window opens expanded
    };
    const cancel = (e: KeyboardEvent) => e.key === 'Escape' && setDrag(null);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('keydown', cancel);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('keydown', cancel);
    };
  }, [drag !== null]); // eslint-disable-line react-hooks/exhaustive-deps

  const startDrag = (id: PanelId) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    setDrag({ id, x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, started: false, target: null });
  };
  const isTarget = (tg: DropTarget | null | undefined, k: string) =>
    !!tg && ((tg.kind === 'tab' && k === `tab:${tg.group.area}:${tg.group.index}`) || (tg.kind === 'dock' && k === `slot:${tg.index}`));

  const groupView = (g: PanelGroup, ref: GroupRef, pinned = false): ReactNode => {
    const tabs = g.tabs.filter(visible);
    if (!tabs.length) return null;
    const active = g.active && tabs.includes(g.active) ? g.active : tabs[0];
    const P = PANELS[active];
    const collapsed = panels[active]?.collapsed ?? false;
    const menu = <PanelMenu id={active} ref_={ref} layout={layout} />;
    const tabKey = `tab:${ref.area}:${ref.index}`;
    if (tabs.length === 1)
      return (
        <div data-drop={ref.area === 'dock' && !pinned ? `body:${ref.index}` : undefined} className={isTarget(drag?.target, tabKey) ? 'drop-target' : undefined}>
          <Section
            title={t(`panel.${active}`)}
            collapsed={collapsed}
            testId={`panel-${active}`}
            dropKey={tabKey}
            onToggle={() => toggleCollapsed(engine, active, collapsed)}
            actions={
              <>
                <button type="button" className="icon-btn panel-grip" aria-label={t('panelui.drag', t(`panel.${active}`))} title={t('panelui.dragHint')} onPointerDown={startDrag(active)} data-testid={`panel-grip-${active}`}>
                  <Icon name="grip" size={14} />
                </button>
                {menu}
              </>
            }
          >
            <P />
          </Section>
        </div>
      );
    return (
      <div data-drop={ref.area === 'dock' && !pinned ? `body:${ref.index}` : undefined} className={isTarget(drag?.target, tabKey) ? 'drop-target' : undefined}>
        <section className={`panel tabbed${collapsed ? ' collapsed' : ''}`} data-testid={`panel-group-${tabs.join('-')}`}>
          <header className="panel-head" data-drop={tabKey}>
            <button type="button" className="panel-toggle icon-only" onClick={() => toggleCollapsed(engine, active, collapsed)} aria-expanded={!collapsed} aria-label={t('panelui.collapse')}>
              <Icon name={collapsed ? 'chevronRight' : 'chevronDown'} size={14} />
            </button>
            <div className="panel-tabs" role="tablist">
              {tabs.map((id) => (
                <button key={id} type="button" role="tab" aria-selected={id === active} className={`panel-tab${id === active ? ' active' : ''}`} onPointerDown={startDrag(id)} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && activateTab(engine, layout, id)} title={t(`panel.${id}`)} data-testid={`panel-tab-${id}`}>
                  {t(`panel.${id}`)}
                </button>
              ))}
            </div>
            <div className="panel-actions">{menu}</div>
          </header>
          {!collapsed && (
            <div className="panel-body" role="tabpanel" data-testid={`panel-${active}`}>
              <P />
            </div>
          )}
        </section>
      </div>
    );
  };

  // Layers alone in its group is pinned with its own scroll area: at the top of the dock when it is the
  // first group (the Hybrid workspace puts Layers first), otherwise at the bottom
  const pinnedIdx = layout.dock.findIndex((g) => g.tabs.filter(visible).length === 1 && g.tabs.filter(visible)[0] === 'layers');
  const pinnedTop = pinnedIdx === 0 && layout.dock.length > 1;
  const pinned = pinnedIdx >= 0 && (
    <div className={`dock-pinned ${pinnedTop ? 'dock-top' : 'dock-bottom'}${panels.layers?.collapsed ? ' collapsed' : ''}`} data-testid="dock-pinned">
      {groupView(layout.dock[pinnedIdx], { area: 'dock', index: pinnedIdx }, true)}
    </div>
  );
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;

  return (
    <>
      {(stripGroups.length > 0 || (iconic && !narrow)) && (
        <nav className={`panel-strip${iconic ? ' iconic' : ''}${names && !narrow ? ' names' : ''}`} aria-label={t('panelui.strip')} data-testid="panel-strip">
          {!narrow && (
            <div className="dock-bar strip-bar">
              {iconic && (
                <button type="button" className="dock-bar-btn" aria-label={t('panelui.expandDock')} title={t('panelui.expandDock')} onClick={() => setDockCollapsed(false)} data-testid="dock-expand">
                  <Icon name="chevronsLeft" size={14} />
                </button>
              )}
              <button type="button" className="dock-bar-btn strip-names" aria-pressed={names} aria-label={t(names ? 'panelui.hideNames' : 'panelui.showNames')} title={t(names ? 'panelui.hideNames' : 'panelui.showNames')} onClick={() => setNames(!names)} data-testid="strip-names">
                <Icon name={names ? 'tbExpand' : 'tbCollapse'} size={10} />
              </button>
            </div>
          )}
          {stripGroups.map(({ tabs }) => (
            <div key={tabs.join('-')} className="strip-group">
              {tabs.map((id) => (
                <button key={id} type="button" className={`strip-btn${stripOpen === id ? ' active' : ''}`} aria-label={t(`panel.${id}`)} title={t(`panel.${id}`)} aria-expanded={stripOpen === id} onClick={() => togglePanel(engine, id)} data-testid={`strip-${id}`}>
                  <Icon name={PANEL_ICONS[id]} size={18} />
                  {names && !narrow && <span className="strip-name">{t(`panel.${id}`)}</span>}
                </button>
              ))}
            </div>
          ))}
        </nav>
      )}
      {openAt?.area === 'strip' && stripOpen && <StripFlyout index={openAt.index} active={stripOpen} layout={layout} view={view} iconic={iconic} narrow={narrow} />}
      {!iconic && (
      <aside className="dock" style={{ width }} aria-label={t('label.panels')} data-testid="dock">
        <div className="dock-bar">
          <button type="button" className="dock-bar-btn" aria-label={t('panelui.collapseDock')} title={t('panelui.collapseDock')} onClick={() => setDockCollapsed(true)} data-testid="dock-collapse">
            <Icon name="chevronsRight" size={14} />
          </button>
        </div>
        <div
          className="dock-resize"
          role="separator"
          aria-orientation="vertical"
          aria-label={t('label.resizePanels')}
          onPointerDown={(e) => {
            resize.current = { x: e.clientX, w: width };
            (e.target as HTMLElement).setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (resize.current && e.buttons) engine.store.set({ dockWidth: Math.max(220, Math.min(560, resize.current.w - (e.clientX - resize.current.x))) });
          }}
          onPointerUp={() => (resize.current = null)}
        />
        {pinnedTop && pinned}
        <div className="dock-scroll">
          {layout.dock.map((g, i) =>
            i === pinnedIdx ? null : (
              <div key={g.tabs.join('-')} className={`dock-slot${isTarget(drag?.target, `slot:${i}`) ? ' insert-before' : ''}`}>
                {groupView(g, { area: 'dock', index: i })}
              </div>
            ),
          )}
          <div className={`dock-end${isTarget(drag?.target, `slot:${layout.dock.length}`) ? ' insert-before' : ''}`} data-drop="dockend" />
        </div>
        {!pinnedTop && pinned}
      </aside>
      )}
      {layout.floating.map((g0, i) => {
        if (!g0.tabs.some(visible)) return null;
        const g = clampFloating(g0, vw, vh);
        return <FloatingWindow key={g.tabs.join('-')} g={g} index={i} layout={layout}>{groupView(g, { area: 'floating', index: i })}</FloatingWindow>;
      })}
      {drag?.started && (
        <div className="panel-drag-ghost" style={{ left: drag.x + 12, top: drag.y + 8 }} aria-hidden="true" data-testid="panel-drag-ghost">
          {t(`panel.${drag.id}`)} · {drag.target?.kind === 'float' ? t('panelui.float') : drag.target?.kind === 'tab' ? t('panelui.asTab') : t('panelui.dock')}
        </div>
      )}
    </>
  );
}

/**
 * A group of icons opened beside the strip: its tabs, Expand (into the dock)
 * and Collapse. It stays open while you work on the canvas (as with iconic
 * panels that do not auto-collapse) until its icon is clicked again,
 * Collapse is chosen, or Escape is pressed in it.
 */
function StripFlyout({ index, active, layout, view, iconic, narrow }: { index: number; active: PanelId; layout: WorkspaceLayout; view: WorkspaceLayout; iconic: boolean; narrow: boolean }) {
  const engine = useEngine();
  const t = useTr();
  const panels = useEditor((s) => s.panels);
  const dockWidth = useEditor((s) => s.dockWidth);
  // the strip's width as drawn (it is wider with panel names shown)
  const stripW = (typeof document !== 'undefined' && document.querySelector<HTMLElement>('[data-testid="panel-strip"]')?.offsetWidth) || 41;
  const g = (view.strip ?? [])[index];
  // groups that come from the collapsed dock go back with the whole dock; the strip's own groups expand alone
  const fromDock = iconic && index < layout.dock.length;
  const [top, setTop] = useState(80);
  useLayoutEffect(() => {
    const b = document.querySelector<HTMLElement>(`[data-testid="strip-${active}"]`);
    if (narrow) {
      // phone: a drawer from the strip to the canvas edge, the full height of the work area
      const wa = document.querySelector<HTMLElement>('.workarea')?.getBoundingClientRect();
      if (wa) setTop(wa.top);
    } else if (b) setTop(Math.max(40, Math.min(b.getBoundingClientRect().top, window.innerHeight - 260)));
  }, [active, narrow]);
  // like an iconic panel in a desktop editor: a press anywhere else (the canvas, the dock) closes it,
  // and so does Esc when focus is not in a field or a dialog
  useEffect(() => {
    const down = (e: PointerEvent) => {
      const el = e.target as HTMLElement | null;
      if (!el || el.closest('.strip-flyout, .panel-strip, .overlay-backdrop, .popover, .menu-pop, [role="dialog"]')) return;
      engine.store.set({ stripOpen: null });
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const el = document.activeElement as HTMLElement | null;
      if (el?.closest('input, select, textarea, .strip-flyout, [role="dialog"], .menu-pop') || document.querySelector('.overlay-backdrop')) return;
      engine.store.set({ stripOpen: null });
    };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('keydown', key);
    };
  }, [engine]);
  if (!g) return null;
  const tabs = g.tabs.filter((id) => panels[id]?.visible !== false);
  const P = PANELS[active];
  const close = (focusIcon: boolean) => {
    engine.store.set({ stripOpen: null });
    if (focusIcon) document.querySelector<HTMLElement>(`[data-testid="strip-${active}"]`)?.focus();
  };
  return (
    <div
      className={`strip-flyout${narrow ? ' drawer' : ''}`}
      role="dialog"
      aria-label={t(`panel.${active}`)}
      style={narrow ? { right: stripW, top, bottom: 'var(--bar-status)' } : { right: (iconic ? 0 : dockWidth) + stripW, top, maxHeight: `calc(100vh - ${top + 32}px)` }}
      onKeyDown={(e) => {
        const el = e.target as HTMLElement;
        if (e.key === 'Escape' && !e.defaultPrevented && !el.closest('input, select, textarea')) {
          e.stopPropagation();
          close(true);
        }
      }}
      data-testid="strip-flyout"
    >
      <header className="panel-head strip-head">
        <div className="panel-tabs" role="tablist">
          {tabs.map((id) => (
            <button key={id} type="button" role="tab" aria-selected={id === active} className={`panel-tab${id === active ? ' active' : ''}`} onClick={() => togglePanel(engine, id, true)} title={t(`panel.${id}`)} data-testid={`strip-tab-${id}`}>
              {t(`panel.${id}`)}
            </button>
          ))}
        </div>
        <div className="panel-actions">
          {!narrow && (
            <button
              type="button"
              className="icon-btn"
              aria-label={t('panelui.expand')}
              title={t('panelui.expand')}
              onClick={() => {
                const expanded = fromDock ? layout : expandStripGroup(layout, index - (iconic ? layout.dock.length : 0));
                engine.store.set((s) => ({ layouts: { ...s.layouts, [s.workspace]: expanded }, dockCollapsed: false, stripOpen: null, panels: { ...s.panels, [active]: { ...(s.panels[active] ?? { visible: true }), collapsed: false } } }));
              }}
              data-testid="strip-expand"
            >
              <Icon name="dockIn" size={14} />
            </button>
          )}
          <button type="button" className="icon-btn" aria-label={t('panelui.collapseFlyout')} title={t('panelui.collapseFlyout')} onClick={() => close(true)} data-testid="strip-close">
            <Icon name="chevronsRight" size={14} />
          </button>
        </div>
      </header>
      <div className="panel-body strip-body" role="tabpanel" data-testid={`panel-${active}`}>
        <P />
      </div>
    </div>
  );
}

/** A floating panel window: move by its title bar, resize from the corner, dock or close. */
function FloatingWindow({ g, index, layout, children }: { g: FloatingGroup; index: number; layout: WorkspaceLayout; children: ReactNode }) {
  const engine = useEngine();
  const t = useTr();
  const [live, setLive] = useState<FloatingGroup | null>(null);
  const liveRef = useRef<FloatingGroup | null>(null);
  const cur = live ?? g;
  const box = useRef<HTMLDivElement>(null);
  // Move / resize follow the pointer on the window (not pointer capture on the
  // handle), like panel drags: the same in every browser, and a lost capture
  // cannot leave the window stuck. The start rectangle is the one on screen.
  const begin = (kind: 'move' | 'size') => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const r = box.current?.getBoundingClientRect();
    const start: FloatingGroup = r ? { ...cur, x: r.left, y: r.top, w: r.width, h: r.height } : cur;
    const sx = e.clientX, sy = e.clientY;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      const next = kind === 'move' ? { ...start, x: start.x + dx, y: start.y + dy } : { ...start, w: Math.max(200, start.w + dx), h: Math.max(120, start.h + dy) };
      liveRef.current = next;
      setLive(next);
    };
    const finish = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      const l = liveRef.current;
      liveRef.current = null;
      if (l) setLayout(engine, moveFloating(layout, index, { x: Math.round(l.x), y: Math.round(l.y), w: Math.round(l.w), h: Math.round(l.h) }));
      setLive(null);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  };
  return (
    <div ref={box} className="floating-panel" role="dialog" aria-label={g.tabs.map((id) => t(`panel.${id}`)).join(', ')} style={{ left: cur.x, top: cur.y, width: cur.w, height: cur.h }} data-testid={`floating-${index}`}>
      <div className="floating-bar" onPointerDown={begin('move')} data-testid={`floating-bar-${index}`}>
        <span className="floating-title">{t('panelui.floating')}</span>
        <button type="button" className="icon-btn" aria-label={t('panelui.dock')} title={t('panelui.dock')} onPointerDown={(e) => e.stopPropagation()} onClick={() => setLayout(engine, dockFloating(layout, index))} data-testid={`floating-dock-${index}`}>
          <Icon name="dockIn" size={14} />
        </button>
        <button type="button" className="icon-btn" aria-label={t('action.close')} onPointerDown={(e) => e.stopPropagation()} onClick={() => g.tabs.forEach((id) => togglePanel(engine, id, false))} data-testid={`floating-close-${index}`}>
          <Icon name="close" size={14} />
        </button>
      </div>
      <div className="floating-body">{children}</div>
      <div className="floating-resize" onPointerDown={begin('size')} aria-hidden="true" data-testid={`floating-resize-${index}`} />
    </div>
  );
}

/** Panel menu: keyboard-accessible float / dock / move / group / close. */
function PanelMenu({ id, ref_, layout }: { id: PanelId; ref_: GroupRef; layout: WorkspaceLayout }) {
  const engine = useEngine();
  const t = useTr();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener('pointerdown', h);
    return () => window.removeEventListener('pointerdown', h);
  }, [open]);
  const docked = ref_.area === 'dock';
  const act = (l: WorkspaceLayout, expand = false) => {
    setLayout(engine, l);
    if (expand) toggleCollapsed(engine, id, true);
    setOpen(false);
  };
  const items: Array<[string, () => void, boolean]> = [
    [docked ? 'panelui.float' : 'panelui.dock', () => act(docked ? movePanel(layout, id, { kind: 'float', x: Math.max(40, window.innerWidth - (engine.state.dockWidth + 320)), y: 120 }) : movePanel(layout, id, { kind: 'dock', index: layout.dock.length }), docked), true],
    ['panelui.moveUp', () => act(movePanel(layout, id, { kind: 'dock', index: Math.max(0, ref_.index - 1) })), docked && ref_.index > 0],
    ['panelui.moveDown', () => act(movePanel(layout, id, { kind: 'dock', index: ref_.index + 2 })), docked && ref_.index < layout.dock.length - 1],
    ['panelui.groupWithAbove', () => act(movePanel(layout, id, { kind: 'tab', group: { area: 'dock', index: ref_.index - 1 } }), true), docked && ref_.index > 0],
    ['panelui.ungroup', () => act(movePanel(layout, id, { kind: 'dock', index: ref_.index + 1 })), (docked ? layout.dock : layout.floating)[ref_.index]?.tabs.length > 1 && docked],
    ['panelui.iconize', () => act(iconizeGroup(layout, ref_)), true],
    ['panelui.close', () => { togglePanel(engine, id, false); setOpen(false); }, true],
  ];
  return (
    <div className="panel-menu" ref={box}>
      <button type="button" className="icon-btn" aria-haspopup="menu" aria-expanded={open} aria-label={t('panelui.menu', t(`panel.${id}`))} onClick={() => setOpen(!open)} data-testid={`panel-menu-${id}`}>
        <Icon name="more" size={14} />
      </button>
      {open && (
        <div className="menu-pop panel-menu-pop" role="menu">
          {items.filter(([, , ok]) => ok).map(([k, run]) => (
            <button key={k} type="button" role="menuitem" className="menu-item" onClick={run} data-testid={`panel-menu-${k.slice(8)}`}>
              <span className="menu-label">{t(k)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
