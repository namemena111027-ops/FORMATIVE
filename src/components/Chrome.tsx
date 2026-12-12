import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { COMMANDS, MENUS, isEnabled, resolvedBrightness, runCommand, type Command, type MenuId } from '../app/commands';
import { commandShortcut, displayShortcut } from '../app/shortcuts';
import { useEditor, useEngine, useSession, useTr } from './context';
import { Icon } from './ui/Icon';
import { Badge } from './ui/controls';
import type { Workspace } from '../app/types';
import { tr } from '../app/i18n';

function MenuItems({ items, close }: { items: Command[]; close: () => void }) {
  const engine = useEngine();
  const t = useTr();
  useEditor((s) => s.rev);
  const groups: Array<{ sub?: string; items: Command[] }> = [];
  for (const c of items) {
    const last = groups[groups.length - 1];
    if (c.sub && last?.sub === c.sub) last.items.push(c);
    else groups.push({ sub: c.sub, items: [c] });
  }
  return (
    <>
      {groups.map((g, gi) => {
        if (g.sub) {
          return (
            <div key={gi} className={`menu-sub${g.items[0].sep && gi ? ' sep' : ''}`} role="none">
              <div className="menu-item has-sub" role="menuitem" aria-haspopup="true" tabIndex={-1}>
                <span>{t(g.sub)}</span>
                <Icon name="chevronRight" size={12} />
              </div>
              <div className="menu-pop sub" role="menu">
                <MenuItems items={g.items.map((x) => ({ ...x, sub: undefined }))} close={close} />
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
  const theme = useEditor((s) => s.theme);
  const lang = useEditor((s) => s.lang);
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
  const byMenu = useMemo(() => Object.fromEntries(MENUS.map((m) => [m, COMMANDS.filter((c) => c.menu === m && !c.hidden)])), []);
  return (
    <div className="menubar" ref={ref}>
      <div className="brand" title="FORMATIVE">
        <Icon name="formative" size={18} />
        <span className="sr-only">FORMATIVE</span>
      </div>
      <button type="button" className="icon-btn home-btn" onClick={() => engine.store.set({ home: true })} aria-label={t('cmd.file.projects')} title={t('cmd.file.projects')} data-testid="menubar-home">
        <Icon name="home" size={16} />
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
          >
            {t(`menu.${m}`)}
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
        <select aria-label={t('label.workspace')} className="ws-select" value={workspace} onChange={(e) => engine.setWorkspace(e.target.value as Workspace)} data-testid="workspace-select">
          {(['essentials', 'vector', 'raster', 'hybrid', 'photo', 'typography', 'illustration'] as Workspace[]).map((w) => (
            <option key={w} value={w}>
              {t(`workspace.${w}`)}
            </option>
          ))}
        </select>
        <button type="button" className="icon-btn" aria-label={`${lang === 'zh-TW' ? '中' : 'EN'} — ${t('cmd.window.language')}`} title={t('cmd.window.language')} onClick={() => engine.store.set({ lang: lang === 'zh-TW' ? 'en' : 'zh-TW' })}>
          <span className="lang-chip">{lang === 'zh-TW' ? '中' : 'EN'}</span>
        </button>
        <button type="button" className="icon-btn" aria-label={`${t('cmd.view.theme')}: ${t(`cmd.view.brightness.${resolvedBrightness(theme)}`)}`} title={`${t('cmd.view.theme')}: ${t(`cmd.view.brightness.${resolvedBrightness(theme)}`)}`} onClick={() => runCommand(engine, 'view.theme')} data-testid="brightness-toggle">
          <Icon name={resolvedBrightness(theme) === 'light' ? 'moon' : 'sun'} />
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
              <span className="doc-meta" data-testid="doc-tab-meta">{`@ ${formatZoom(s.viewport.zoom)} % (RGB/${t(s.outlineView ? 'label.outlineMode' : 'label.previewMode')})`}</span>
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
  if (!s) return <div className="statusbar" />;
  const ab = s.doc.artboards.find((a) => a.id === s.artboardId) ?? s.doc.artboards[0];
  const sel = s.selection.length;
  const stateKey = { saved: 'save.saved', unsaved: 'save.unsaved', saving: 'save.saving', failed: 'save.failed', recovery: 'save.recovery' }[s.saveState];
  return (
    <div className="statusbar" data-testid="statusbar">
      <span>
        <ZoomField zoom={s.viewport.zoom} />
      </span>
      <span>{ab ? `${ab.name} · ${Math.round(ab.width)} × ${Math.round(ab.height)} px · ${s.doc.ppi} ppi` : ''}</span>
      <span>{t('status.tool')}: {t(`tool.${tool}`)}</span>
      <span>{sel ? t('status.selected', sel) : t('status.noSelection')}</span>
      {s.rasterSelection && <span>{t('status.pixelSelection')}</span>}
      {s.maskTarget && <span className="warn">{t('status.editingMask')}</span>}
      {s.readOnly && <span className="warn">{t('label.readOnly')}</span>}
      <span className={`save-state ${s.saveState}`} data-testid="save-state">
        {t(stateKey)}
      </span>
    </div>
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
export function ContextMenu() {
  const engine = useEngine();
  const t = useTr();
  const cm = useEditor((s) => s.contextMenu);
  const s = useSession();
  if (!cm || !s) return null;
  const nodes = engine.selectedNodes();
  const types = new Set(nodes.map((n) => n.type));
  const ids: string[] = [];
  if (!nodes.length) ids.push('edit.paste', 'select.allObjects', 'layer.newPixel', 'view.fit');
  else {
    ids.push('edit.cut', 'edit.copy', 'edit.duplicate', 'edit.delete');
    if (nodes.length > 1) ids.push('object.group');
    if (types.has('group')) ids.push('object.ungroup');
    ids.push('object.front', 'object.back', 'object.lock', 'object.hide');
    if (types.has('path')) ids.push('object.pathfinder.union', 'object.compound', 'object.outlineStroke', 'object.expandShape');
    if (types.has('text')) ids.push('type.outlines');
    if (types.has('image') || types.has('text') || types.has('path')) ids.push('layer.rasterize');
    ids.push('layer.mask.reveal', 'layer.clip', 'effect.dropShadow');
  }
  if (s.rasterSelection) ids.push('select.invert', 'select.feather', 'image.cropToSelection', 'layer.mask.selection');
  const close = () => engine.store.set({ contextMenu: null });
  return (
    <div className="overlay-backdrop clear" onPointerDown={close} onContextMenu={(e) => e.preventDefault()}>
      <div className="menu-pop context" role="menu" style={{ left: cm.x, top: cm.y }} onPointerDown={(e) => e.stopPropagation()} data-testid="context-menu">
        {ids.map((id) => {
          const c = COMMANDS.find((x) => x.id === id);
          if (!c) return null;
          const en = isEnabled(engine, c);
          return (
            <button key={id} type="button" role="menuitem" className="menu-item" disabled={en !== true} onClick={() => { close(); runCommand(engine, id); }} data-testid={`ctx-${id}`}>
              <span className="check-mark" />
              <span className="menu-label">{t(`cmd.${id}`)}</span>
              <CmdKey id={c.id} />
            </button>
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
