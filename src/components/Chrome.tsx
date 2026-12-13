import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { COMMANDS, MENUS, isEnabled, menuCommands, runCommand, type Command, type MenuId } from '../app/commands';
import { commandShortcut, displayShortcut } from '../app/shortcuts';
import { useCoveredByHome, useEditor, useEngine, useSession, useTr } from './context';
import { Icon } from './ui/Icon';
import { Badge } from './ui/controls';
import type { Workspace } from '../app/types';
import { tr } from '../app/i18n';
import { activateArtboard } from '../app/ops/document';

function MenuItems({ items, close }: { items: Command[]; close: () => void }) {
  const engine = useEngine();
  const t = useTr();
  useEditor((s) => s.rev);
  // a submenu path nests with '>' (Object ▸ Image ▸ Adjustments): group by its first step
  const head = (c: Command) => c.sub?.split('>')[0];
  const rest = (c: Command) => c.sub?.split('>').slice(1).join('>') || undefined;
  const groups: Array<{ sub?: string; items: Command[] }> = [];
  for (const c of items) {
    const last = groups[groups.length - 1];
    if (c.sub && last?.sub === head(c)) last.items.push(c);
    else groups.push({ sub: head(c), items: [c] });
  }
  return (
    <>
      {groups.map((g, gi) => {
        if (g.sub) {
          return (
            <div key={gi} className={`menu-sub${g.items[0].sep && gi ? ' sep' : ''}`} role="none">
              <div className="menu-item has-sub" role="menuitem" aria-haspopup="true" tabIndex={-1} data-testid={`submenu-${g.sub}`}>
                <span>{t(g.sub)}</span>
                <Icon name="chevronRight" size={12} />
              </div>
              <div className="menu-pop sub" role="menu">
                <MenuItems items={g.items.map((x) => ({ ...x, sub: rest(x), sep: x === g.items[0] ? false : x.sep }))} close={close} />
              </div>
            </div>
          );
        }
        return g.items.map((c, i) => {
          const en = isEnabled(engine, c);
          const checked = c.checked?.(engine);
          return (
            <button
              key={c.id}
              type="button"
              role={c.checked ? 'menuitemcheckbox' : 'menuitem'}
              aria-checked={c.checked ? !!checked : undefined}
              className={`menu-item${c.sep && (gi || i) ? ' sep' : ''}`}
              disabled={en !== true}
              title={en !== true ? t(en) : undefined}
              data-testid={`cmd-${c.id}`}
              onClick={() => {
                close();
                runCommand(engine, c.id);
              }}
            >
              <span className="check-mark">{checked ? '✓' : ''}</span>
              <span className="menu-label">
                {t(`cmd.${c.id}`)}
                <Badge kind={c.maturity} />
              </span>
              <CmdKey id={c.id} />
            </button>
          );
        });
      })}
    </>
  );
}

/** each menu's access letter: Alt + the letter opens it; Chinese titles show it as 檔案(F) */
export const MNEMONIC: Record<MenuId, string> = { file: 'F', edit: 'E', image: 'I', object: 'O', layer: 'L', type: 'T', select: 'S', filter: 'R', effect: 'C', view: 'V', window: 'W', help: 'H' };

function MenuTitle({ label, letter, zh }: { label: string; letter: string; zh: boolean }) {
  if (zh) return <>{label}({letter})</>;
  const i = label.toUpperCase().indexOf(letter);
  if (i < 0) return <>{label}</>;
  return (
    <>
      {label.slice(0, i)}
      <span className="mnemonic">{label[i]}</span>
      {label.slice(i + 1)}
    </>
  );
}

/** The notifications list: every message this run (saved, exported, warnings, errors), newest first. */
function Notices() {
  const engine = useEngine();
  const t = useTr();
  const notices = useEditor((s) => s.notices);
  const seen = useEditor((s) => s.noticesSeen);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const newest = notices.length ? notices[notices.length - 1].id : 0;
  useEffect(() => {
    if (!open) return;
    engine.store.set({ noticesSeen: newest });
    const h = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const k = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('pointerdown', h);
    window.addEventListener('keydown', k);
    return () => {
      window.removeEventListener('pointerdown', h);
      window.removeEventListener('keydown', k);
    };
  }, [open, newest, engine]);
  const unread = newest > seen;
  return (
    <div className="notices" ref={ref}>
      <button type="button" className="icon-btn" aria-haspopup="dialog" aria-expanded={open} aria-label={unread ? `${t('menubar.notices')} — ${t('menubar.noticesNew')}` : t('menubar.notices')} title={t('menubar.notices')} onClick={() => setOpen(!open)} data-testid="menubar-notices">
        <Icon name="bell" />
        {unread && <span className="notice-dot" aria-hidden="true" />}
      </button>
      {open && (
        <div className="popover notices-pop" role="dialog" aria-label={t('menubar.notices')} data-testid="notices-pop">
          <div className="notices-head">{t('menubar.notices')}</div>
          {notices.length === 0 ? (
            <div className="muted notices-empty">{t('menubar.noticesEmpty')}</div>
          ) : (
            <ul className="notices-list">
              {[...notices].reverse().map((n) => (
                <li key={n.id} className={`notice ${n.kind}`}>
                  <span className="notice-msg">{t(n.message)}</span>
                  {n.detail && <span className="notice-detail">{t(n.detail)}</span>}
                  <time className="muted">{new Date(n.time).toLocaleTimeString()}</time>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

export function MenuBar() {
  const engine = useEngine();
  const t = useTr();
  const [open, setOpenState] = useState<MenuId | null>(null);
  // menus open in a fixed layer under their title, so the title row can scroll sideways on a narrow
  // window (every menu stays reachable) without clipping the open menu
  const [at, setAt] = useState<{ left: number; top: number }>({ left: 0, top: 0 });
  const popRef = useRef<HTMLDivElement>(null);
  const setOpen = (m: MenuId | null, title?: HTMLElement) => {
    if (m && title) {
      const r = title.getBoundingClientRect();
      setAt({ left: r.left, top: r.bottom });
    }
    setOpenState(m);
  };
  // keep the open menu inside the window: shift it left when it would run past the right edge
  useLayoutEffect(() => {
    const el = popRef.current;
    if (!el) return;
    const room = window.innerWidth - el.offsetWidth - 4;
    el.style.left = `${Math.max(4, Math.min(at.left, room))}px`;
    // the room below the title; a phone-width menu scrolls within it (see app.css)
    el.style.setProperty('--menu-room', `${Math.max(120, window.innerHeight - at.top - 8)}px`);
  }, [open, at]);
  const workspace = useEditor((s) => s.workspace);
  const dockCollapsed = useEditor((s) => s.dockCollapsed);
  const lang = useEditor((s) => s.lang);
  const covered = useCoveredByHome();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpenState(null);
    };
    const k = (e: KeyboardEvent) => e.key === 'Escape' && setOpenState(null);
    // the menu is placed for the window size it opened in
    const r = () => setOpenState(null);
    window.addEventListener('pointerdown', h);
    window.addEventListener('keydown', k);
    window.addEventListener('resize', r);
    return () => {
      window.removeEventListener('pointerdown', h);
      window.removeEventListener('keydown', k);
      window.removeEventListener('resize', r);
    };
  }, [open]);
  const byMenu = useMemo(() => Object.fromEntries(MENUS.map((m) => [m, menuCommands(m)])), []);
  // Alt + a menu's letter opens it (as on a desktop editor); not while typing in a field
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || covered) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      const letter = e.code.startsWith('Key') ? e.code.slice(3) : '';
      const m = MENUS.find((x) => MNEMONIC[x] === letter);
      if (!m) return;
      e.preventDefault();
      e.stopPropagation();
      const title = ref.current?.querySelector<HTMLElement>(`[data-testid="menu-${m}"]`);
      if (title) {
        setOpen(m, title);
        title.focus();
      }
    };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, [covered]);
  return (
    <div className="menubar" ref={ref} inert={covered}>
      <button type="button" className="brand" onClick={() => engine.store.set({ home: true })} aria-label={`FORMATIVE — ${t('cmd.file.projects')}`} title={`FORMATIVE — ${t('cmd.file.projects')}`} data-testid="menubar-home">
        <Icon name="formative" size={18} />
      </button>
      <div className="menus" role="menubar" aria-label={t('label.mainMenu')}>
      {MENUS.map((m) => (
        <div key={m} className="menu" role="none">
          <button
            type="button"
            role="menuitem"
            className={`menu-title${open === m ? ' open' : ''}`}
            aria-haspopup="menu"
            aria-expanded={open === m}
            data-testid={`menu-${m}`}
            onClick={(e) => setOpen(open === m ? null : m, e.currentTarget)}
            onPointerEnter={(e) => open && open !== m && setOpen(m, e.currentTarget)}
            aria-keyshortcuts={`Alt+${MNEMONIC[m]}`}
          >
            <MenuTitle label={t(`menu.${m}`)} letter={MNEMONIC[m]} zh={lang === 'zh-TW'} />
          </button>
          {open === m && (
            <div className="menu-pop top" role="menu" ref={popRef} style={{ left: at.left, top: at.top }} data-testid={`menu-pop-${m}`}>
              <MenuItems items={byMenu[m]} close={() => setOpenState(null)} />
            </div>
          )}
        </div>
      ))}
      </div>
      <div className="menubar-right">
        <Notices />
        <button type="button" className="icon-btn" aria-label={t('cmd.edit.palette')} title={`${t('cmd.edit.palette')} (${displayShortcut('Mod+K')})`} onClick={() => engine.store.set({ palette: true })} data-testid="menubar-search">
          <Icon name="search" />
        </button>
        <span className="menubar-sep" aria-hidden="true" />
        <label className="ws-pick" title={`${t('label.workspace')}: ${t(`workspace.${workspace}`)}`}>
          <Icon name="workspaceLayout" />
          <select aria-label={t('label.workspace')} className="ws-select" value={workspace} onChange={(e) => engine.setWorkspace(e.target.value as Workspace)} data-testid="workspace-select">
            {(['essentials', 'vector', 'raster', 'hybrid', 'photo', 'typography', 'illustration'] as Workspace[]).map((w) => (
              <option key={w} value={w}>
                {t(`workspace.${w}`)}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="icon-btn" aria-pressed={!dockCollapsed} aria-label={t('menubar.panels')} title={t('menubar.panels')} onClick={() => engine.store.set((st) => ({ dockCollapsed: !st.dockCollapsed, stripOpen: null }))} data-testid="menubar-panels">
          <Icon name="panelsRight" />
        </button>
        <button type="button" className="icon-btn" aria-label={t('cmd.view.fullscreen')} title={`${t('cmd.view.fullscreen')} (${displayShortcut('Mod+Shift+F')})`} onClick={() => runCommand(engine, 'view.fullscreen')} data-testid="menubar-fullscreen">
          <Icon name="fullscreen" />
        </button>
      </div>
    </div>
  );
}

/** A zoom as the document tab shows it: up to two decimals, no trailing zeros (59.12, 100, 33.3). */
export function formatZoom(z: number): string {
  return String(Math.round(z * 10000) / 100);
}

export function DocTabs() {
  const engine = useEngine();
  const t = useTr();
  const ids = useEditor((s) => s.sessions);
  const active = useEditor((s) => s.activeId);
  useEditor((s) => s.rev);
  return (
    <div className="doc-tabs">
      <div className="doc-tablist" role="tablist" aria-label={t('a11y.documents')}>
        {ids.map((id) => {
          const s = engine.session(id);
          if (!s) return null;
          const selected = id === active;
          const close = () => {
            engine.activate(id);
            runCommand(engine, 'file.close');
          };
          // The tab itself is the only interactive element (a tab may not contain
          // a button); the × is a pointer shortcut, keyboard users press Delete
          // on the tab or use File › Close.
          return (
            <div
              key={id}
              role="tab"
              tabIndex={selected ? 0 : -1}
              aria-selected={selected}
              aria-keyshortcuts="Delete"
              className={`doc-tab${selected ? ' active' : ''}`}
              onClick={() => engine.activate(id)}
              onKeyDown={(e) => {
                if (e.key === 'Delete') close();
                else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                  const i = ids.indexOf(id) + (e.key === 'ArrowRight' ? 1 : -1);
                  const next = ids[(i + ids.length) % ids.length];
                  engine.activate(next);
                  requestAnimationFrame(() => (document.querySelector('.doc-tab.active') as HTMLElement | null)?.focus());
                }
              }}
              data-testid="doc-tab"
            >
              <span className="doc-name">{s.doc.name}</span>
              <span className="doc-meta" data-testid="doc-tab-meta">{`${formatZoom(s.viewport.zoom)} % (${s.quickMask ? t('label.quickMask') : 'RGB'}/${t(s.outlineView ? 'label.outlineMode' : 'label.previewMode')})`}</span>
              {s.dirty && <span className="dirty-dot" title={t('save.unsaved')}>●<span className="sr-only">{t('save.unsaved')}</span></span>}
              {s.readOnly && <span className="ro" title={t('label.readOnly')}>🔒<span className="sr-only">{t('label.readOnly')}</span></span>}
              <span
                className="tab-close"
                aria-hidden="true"
                title={t('cmd.file.close')}
                onClick={(e) => {
                  e.stopPropagation();
                  close();
                }}
              >
                <Icon name="close" size={12} />
              </span>
            </div>
          );
        })}
      </div>
      <button type="button" className="doc-tab add" onClick={() => runCommand(engine, 'file.new')} aria-label={t('cmd.file.new')} title={t('cmd.file.new')}>
        <Icon name="plus" size={14} />
      </button>
    </div>
  );
}

/**
 * The zoom level in the status bar. While the field has focus it keeps what is typed (it used to be
 * bound to the zoom with a change handler that ignored input, so typing was undone on every key);
 * Enter or leaving the field applies it, Escape leaves the zoom as it was.
 */
/** Status-bar zoom field. Shows the live zoom ("43%"); typing a number (with or without
 *  "%") and pressing Enter or leaving the field applies it, Escape cancels. The value is
 *  never rewritten on focus, so the browser's select-all-on-focus survives and the first
 *  keystroke replaces the whole number. */
function ZoomField({ zoom }: { zoom: number }) {
  const engine = useEngine();
  const t = useTr();
  // null = not editing: show the live zoom
  const [text, setText] = useState<string | null>(null);
  const cancelled = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  // after Enter the new value is selected so the next entry replaces it; this happens when the new value is
  // rendered (in the same event, before the next key is handled), and again if the shown zoom changes later
  const selectNext = useRef(false);
  // the field was just focused: the mouseup of a focusing click must not undo the selection
  const focusClick = useRef(false);
  useLayoutEffect(() => {
    const el = input.current;
    if (selectNext.current && el && document.activeElement === el) el.select();
  }, [text, zoom]);
  const apply = (v: string) => {
    const n = parseFloat(v);
    if (n > 0 && Number.isFinite(n)) engine.setZoom(n / 100);
  };
  return (
    <input
      ref={input}
      className="zoom-input"
      aria-label={t('label.zoom')}
      inputMode="decimal"
      value={text ?? `${Math.round(zoom * 100)}%`}
      onFocus={(e) => e.currentTarget.select()}
      // Safari / WebKit place the caret on the mouseup of the click that focused the field, undoing the selection
      // made on focus (typing would then append to the old value): keep the whole value selected for that click
      onMouseDown={(e) => {
        focusClick.current = document.activeElement !== e.currentTarget;
      }}
      onMouseUp={(e) => {
        if (!focusClick.current) return;
        focusClick.current = false;
        e.preventDefault();
        e.currentTarget.select();
      }}
      onChange={(e) => {
        selectNext.current = false;
        setText(e.target.value);
      }}
      onKeyDown={(e) => {
        focusClick.current = false;
        if (e.key === 'Enter') {
          if (text !== null) apply(text);
          selectNext.current = true;
          setText(null);
          // the value may not change (same zoom): select now as well — only while the field has focus
          e.currentTarget.select();
        } else if (e.key === 'Tab') {
          // Tab applies the value as Enter does, whether or not focus can leave the field (it is the last
          // control on the page; in Firefox, Tab from the last control may keep the field focused); if focus
          // stays, the new value is selected as after Enter
          if (text !== null) apply(text);
          selectNext.current = true;
          setText(null);
        } else if (e.key === 'Escape') {
          cancelled.current = true;
          selectNext.current = false;
          setText(null);
          e.currentTarget.blur();
        }
      }}
      onBlur={() => {
        focusClick.current = false;
        if (text !== null && !cancelled.current) apply(text);
        cancelled.current = false;
        selectNext.current = false;
        setText(null);
      }}
      data-testid="zoom-input"
    />
  );
}

export function StatusBar() {
  const s = useSession();
  const t = useTr();
  const tool = useEditor((x) => x.tool);
  const covered = useCoveredByHome();
  if (!s) return <div className="statusbar" inert={covered} />;
  const ab = s.doc.artboards.find((a) => a.id === s.artboardId) ?? s.doc.artboards[0];
  const sel = s.selection.length;
  const stateKey = { saved: 'save.saved', unsaved: 'save.unsaved', saving: 'save.saving', failed: 'save.failed', recovery: 'save.recovery' }[s.saveState];
  return (
    <div className="statusbar" data-testid="statusbar" inert={covered}>
      <span>
        <ZoomField zoom={s.viewport.zoom} />
      </span>
      <ArtboardNav />
      <span className="status-ab">{ab ? `${Math.round(ab.width)} × ${Math.round(ab.height)} px · ${s.doc.ppi} ppi` : ''}</span>
      <span>{t('status.tool')}: {t(`tool.${tool}`)}</span>
      <span className="status-hint" data-testid="status-hint" title={t(`tooldesc.${tool}`)}>{t(`tooldesc.${tool}`)}</span>
      <span>{sel ? t('status.selected', sel) : t('status.noSelection')}</span>
      {s.rasterSelection && <span>{t('status.pixelSelection')}</span>}
      {s.quickMask && <span className="warn" data-testid="status-quick-mask">{t('status.quickMask')}</span>}
      {s.maskTarget && <span className="warn">{t('status.editingMask')}</span>}
      {s.readOnly && <span className="warn">{t('label.readOnly')}</span>}
      <span className={`save-state ${s.saveState}`} data-testid="save-state">
        {t(stateKey)}
      </span>
    </div>
  );
}

/** First / previous / pick / next / last artboard: makes it the active one and fits it in the window. */
function ArtboardNav() {
  const engine = useEngine();
  const t = useTr();
  const s = useSession();
  useEditor((x) => x.rev);
  if (!s || !s.doc.artboards.length) return null;
  const abs = s.doc.artboards;
  const cur = Math.max(0, abs.findIndex((a) => a.id === s.artboardId));
  const go = (i: number) => {
    const ab = abs[Math.max(0, Math.min(abs.length - 1, i))];
    if (ab) engine.guard(() => activateArtboard(engine, ab.id, true));
  };
  const btn = (icon: string, label: string, i: number, testId: string, off: boolean) => (
    <button type="button" className="icon-btn status-btn" aria-label={label} title={label} disabled={off} onClick={() => go(i)} data-testid={testId}>
      <Icon name={icon} size={12} />
    </button>
  );
  return (
    <span className="artboard-nav" role="group" aria-label={t('status.artboardNav')} data-testid="artboard-nav">
      {btn('chevronsLeft', t('status.firstArtboard'), 0, 'ab-first', cur === 0)}
      {btn('chevronLeft', t('status.prevArtboard'), cur - 1, 'ab-prev', cur === 0)}
      <select className="status-select" aria-label={t('status.artboard')} value={abs[cur]?.id} onChange={(e) => go(abs.findIndex((a) => a.id === e.target.value))} data-testid="ab-select">
        {abs.map((a, i) => (
          <option key={a.id} value={a.id}>
            {i + 1} · {a.name}
          </option>
        ))}
      </select>
      {btn('chevronRight', t('status.nextArtboard'), cur + 1, 'ab-next', cur === abs.length - 1)}
      {btn('chevronsRight', t('status.lastArtboard'), abs.length - 1, 'ab-last', cur === abs.length - 1)}
    </span>
  );
}

export function Toasts() {
  const engine = useEngine();
  const t = useTr();
  const toasts = useEditor((s) => s.toasts);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((x) => (
        <div key={x.id} className={`toast ${x.kind}`} data-testid={`toast-${x.kind}`}>
          <div className="toast-msg">
            <strong>{t(x.message)}</strong>
            {x.detail && <div className="toast-detail">{t(x.detail)}</div>}
          </div>
          {x.action && (
            <button
              type="button"
              className="btn small"
              onClick={() => {
                x.action!.run();
                engine.dismissToast(x.id);
              }}
            >
              {t(x.action.label)}
            </button>
          )}
          <button type="button" className="icon-btn small" aria-label={t('action.dismiss')} onClick={() => engine.dismissToast(x.id)}>
            <Icon name="close" size={12} />
          </button>
        </div>
      ))}
    </div>
  );
}

/** Command search (§71): matches Chinese and English names and keywords. */
export function CommandPalette() {
  const engine = useEngine();
  const t = useTr();
  const open = useEditor((s) => s.palette);
  const recent = useEditor((s) => s.recentCommands);
  const [q, setQ] = useState('');
  const [idx, setIdx] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (open) {
      setQ('');
      setIdx(0);
      setTimeout(() => input.current?.focus(), 0);
    }
  }, [open]);
  const results = useMemo(() => {
    const qq = q.trim().toLowerCase();
    const scored = COMMANDS.map((c) => {
      const zh = tr('zh-TW', `cmd.${c.id}`).toLowerCase();
      const en = tr('en', `cmd.${c.id}`).toLowerCase();
      const kw = (c.keywords ?? '').toLowerCase();
      if (!qq) return { c, score: recent.includes(c.id) ? 100 - recent.indexOf(c.id) : 0 };
      let score = 0;
      for (const hay of [zh, en]) {
        if (hay === qq) score = Math.max(score, 100);
        else if (hay.startsWith(qq)) score = Math.max(score, 80);
        else if (hay.includes(qq)) score = Math.max(score, 60);
      }
      if (!score && kw.includes(qq)) score = 40;
      if (!score && qq.split(/\s+/).every((w) => `${zh} ${en} ${kw}`.includes(w))) score = 20;
      return { c, score };
    })
      .filter((x) => x.score > 0 || !qq)
      .sort((a, b) => b.score - a.score);
    return scored.slice(0, 40).map((x) => x.c);
  }, [q, recent]);
  if (!open) return null;
  const close = () => engine.store.set({ palette: false });
  const exec = (c: Command) => {
    close();
    runCommand(engine, c.id);
  };
  return (
    <div className="overlay-backdrop" onPointerDown={close}>
      <div className="palette" role="dialog" aria-label={t('cmd.edit.palette')} onPointerDown={(e) => e.stopPropagation()}>
        <div className="palette-input">
          <Icon name="search" />
          <input
            ref={input}
            value={q}
            placeholder={t('palette.placeholder')}
            onChange={(e) => {
              setQ(e.target.value);
              setIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') close();
              if (e.key === 'ArrowDown') setIdx((i) => Math.min(results.length - 1, i + 1));
              if (e.key === 'ArrowUp') setIdx((i) => Math.max(0, i - 1));
              if (e.key === 'Enter' && results[idx]) {
                // the palette closes and focus moves: without this the same key press would activate the newly focused control
                e.preventDefault();
                exec(results[idx]);
              }
            }}
            data-testid="palette-input"
          />
        </div>
        <div className="palette-list" role="listbox" aria-label={t('a11y.commandResults')}>
          {results.map((c, i) => {
            const en = isEnabled(engine, c);
            return (
              <button key={c.id} type="button" role="option" aria-selected={i === idx} className={`palette-item${i === idx ? ' active' : ''}`} disabled={en !== true} onClick={() => exec(c)} onPointerEnter={() => setIdx(i)} data-testid={`palette-${c.id}`}>
                <span>{t(`cmd.${c.id}`)}</span>
                <span className="palette-menu">{t(`menu.${c.menu}`)}{en !== true ? ` · ${t(en)}` : ''}</span>
                <CmdKey id={c.id} />
              </button>
            );
          })}
          {!results.length && <div className="empty">{t('palette.none')}</div>}
        </div>
      </div>
    </div>
  );
}

/** Context menu adapts to the selection type (§71). */
/** A context-menu entry: a command, a separator or a submenu of commands. */
type CtxEntry = string | '-' | { sub: string; ids: string[] };

/**
 * The right-click menu on the canvas, laid out like a desktop illustration
 * editor's: undo and redo first, then what applies to the selection (or the
 * view when nothing is selected), with Transform and Arrange as submenus.
 * Every item is a command from the menus and runs the same code.
 */
export function contextEntries(engine: ReturnType<typeof useEngine>): CtxEntry[] {
  const s = engine.active();
  if (!s) return [];
  const nodes = engine.selectedNodes();
  const types = new Set(nodes.map((n) => n.type));
  const out: CtxEntry[] = ['edit.undo', 'edit.redo', '-'];
  if (!nodes.length) {
    out.push('view.zoomIn', 'view.zoomOut', '-', 'edit.paste', 'edit.pasteInFront', 'edit.pasteInPlace', 'select.allObjects', '-');
    out.push('view.rulers', 'view.grid', 'view.guides', 'view.lockGuides', '-', 'layer.newPixel', 'view.fit');
  } else {
    if (nodes.length === 1 && types.has('group')) out.push('object.isolate', '-');
    out.push('edit.cut', 'edit.copy', 'edit.paste', 'edit.duplicate', 'edit.delete', '-');
    if (nodes.length > 1) out.push('object.group');
    if (types.has('group')) out.push('object.ungroup');
    if (types.has('path')) out.push('object.join');
    if (nodes.length > 1) out.push('object.clipPath');
    if (types.has('path')) out.push(nodes.length > 1 ? 'object.compound' : 'object.releaseCompound');
    if (types.has('path')) out.push('object.pathfinder.union', 'object.outlineStroke', 'object.expandShape', 'object.splitGrid');
    if (types.has('text')) out.push('type.outlines');
    if (types.has('path')) out.push('view.makeGuides');
    out.push('-');
    out.push({ sub: 'menu.transform', ids: ['object.transformAgain', 'object.transform.move', 'object.transform.rotate', 'object.transform.reflect', 'object.transform.scale', 'object.transform.shear', 'object.transformEach'] });
    out.push({ sub: 'menu.arrange', ids: ['object.front', 'object.forward', 'object.backward', 'object.back'] });
    out.push('object.lock', 'object.hide', '-');
    if (types.has('image') || types.has('text') || types.has('path')) out.push('layer.rasterize');
    out.push('layer.merge');
    out.push('layer.mask.reveal', 'layer.clip', 'effect.dropShadow');
  }
  if (s.rasterSelection) out.push('-', 'select.invert', 'select.feather', 'image.cropToSelection', 'layer.mask.selection');
  // only commands that exist; no leading, trailing or doubled separators
  const known = (id: string) => COMMANDS.some((c) => c.id === id);
  const clean: CtxEntry[] = [];
  for (const e of out) {
    if (e === '-') {
      if (clean.length && clean[clean.length - 1] !== '-') clean.push(e);
    } else if (typeof e === 'string') {
      if (known(e)) clean.push(e);
    } else {
      const ids = e.ids.filter(known);
      if (ids.length) clean.push({ sub: e.sub, ids });
    }
  }
  while (clean[clean.length - 1] === '-') clean.pop();
  return clean;
}

export function ContextMenu() {
  const engine = useEngine();
  const t = useTr();
  const cm = useEditor((s) => s.contextMenu);
  const s = useSession();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; flip: boolean } | null>(null);
  useLayoutEffect(() => {
    if (!cm || !ref.current) return setPos(null);
    // keep the menu on screen; open submenus to the left near the right edge
    const r = ref.current.getBoundingClientRect();
    const left = Math.max(4, Math.min(cm.x, window.innerWidth - r.width - 4));
    const top = Math.max(4, Math.min(cm.y, window.innerHeight - r.height - 4));
    setPos({ left, top, flip: left + r.width + 240 > window.innerWidth });
    // focus the first item once the opening right-click has finished (its release must not take focus back)
    const first = () => ref.current?.querySelector<HTMLElement>('[role^="menuitem"]:not([disabled])')?.focus({ preventScroll: true });
    first();
    const raf = requestAnimationFrame(first);
    return () => cancelAnimationFrame(raf);
  }, [cm]);
  // the keyboard works even when focus has stayed on the canvas
  useEffect(() => {
    if (!cm) return;
    const onKey = (e: KeyboardEvent) => {
      const menu = ref.current;
      if (!menu || menu.contains(document.activeElement)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        engine.store.set({ contextMenu: null });
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const items = menu.querySelectorAll<HTMLElement>(':scope > [role^="menuitem"]:not([disabled]), :scope > .menu-sub > [role="menuitem"]');
        items[e.key === 'ArrowDown' ? 0 : items.length - 1]?.focus();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [cm, engine]);
  if (!cm || !s) return null;
  const entries = contextEntries(engine);
  const close = () => engine.store.set({ contextMenu: null });
  const item = (id: string, sep: boolean) => {
    const c = COMMANDS.find((x) => x.id === id)!;
    const en = isEnabled(engine, c);
    const checked = c.checked?.(engine);
    return (
      <button
        key={id}
        type="button"
        role={c.checked ? 'menuitemcheckbox' : 'menuitem'}
        aria-checked={c.checked ? !!checked : undefined}
        className={`menu-item${sep ? ' sep' : ''}`}
        disabled={en !== true}
        title={en !== true ? t(en) : undefined}
        onClick={() => {
          close();
          runCommand(engine, id);
        }}
        data-testid={`ctx-${id}`}
      >
        <span className="check-mark">{checked ? '✓' : ''}</span>
        <span className="menu-label">{t(`cmd.${id}`)}</span>
        <CmdKey id={c.id} />
      </button>
    );
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    // move between the visible, enabled items (a submenu's items when focus is inside it)
    const scope = (document.activeElement?.closest('.menu-pop') as HTMLElement | null) ?? ref.current;
    if (!scope) return;
    const items = Array.from(scope.querySelectorAll<HTMLElement>(':scope > [role^="menuitem"]:not([disabled]), :scope > .menu-sub > [role="menuitem"]'));
    const i = items.indexOf(document.activeElement as HTMLElement);
    const next = items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length];
    next?.focus();
  };
  let sep = false;
  return (
    <div className="overlay-backdrop clear" onPointerDown={close} onContextMenu={(e) => e.preventDefault()}>
      <div
        ref={ref}
        className={`menu-pop context${pos?.flip ? ' flip' : ''}`}
        role="menu"
        aria-label={t('menu.context')}
        style={{ left: pos?.left ?? cm.x, top: pos?.top ?? cm.y, visibility: pos ? 'visible' : 'hidden' }}
        onPointerDown={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
        data-testid="context-menu"
      >
        {entries.map((e, i) => {
          if (e === '-') {
            sep = true;
            return null;
          }
          const withSep = sep;
          sep = false;
          if (typeof e === 'string') return item(e, withSep);
          return (
            <div key={`sub-${i}`} className={`menu-sub${withSep ? ' sep' : ''}`} role="none" data-testid={`ctx-sub-${e.sub}`}>
              <button type="button" className="menu-item has-sub" role="menuitem" aria-haspopup="true">
                <span className="check-mark" />
                <span className="menu-label">{t(e.sub)}</span>
                <Icon name="chevronRight" size={12} />
              </button>
              <div className="menu-pop sub" role="menu">
                {e.ids.map((id) => item(id, false))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** The command's current key (follows the user's keymap). */
function CmdKey({ id }: { id: string }) {
  const km = useEditor((s) => s.keymap);
  const k = commandShortcut(km, id);
  return k ? <kbd>{displayShortcut(k)}</kbd> : null;
}
