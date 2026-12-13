import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

/**
 * The list that opens from a drop-down, drawn like the rest of the workspace instead of by the browser.
 *
 * Every single-choice `<select>` in the app stays a real `<select>`: its value, its change events, its
 * label and what assistive technology reads are unchanged, and arrow keys still step through it while it
 * is closed. Only the list it opens is ours: a mouse press on the select, or Space, F4 or Alt+↓/↑ (and
 * ↓/↑ on a Mac, where the browser's list opens on them too), opens a listbox below it (above it near the
 * bottom of the window). Hover or ↑/↓, Home/End, Page Up/Down and typing the start of an entry move the
 * highlight; a click, Enter or Space chooses; Escape, Tab, a press outside, scrolling or resizing the
 * window closes it without choosing. Focus goes into the list while it is open and back to the select
 * after. Touch screens keep the browser's own picker, which suits fingers better.
 */

type Option = { index: number; label: string; disabled: boolean };
type Section = { group: string | null; options: Option[] };

interface Open {
  sel: HTMLSelectElement;
  sections: Section[];
  /** index into `sel.options` of the highlighted entry */
  active: number;
  rect: { left: number; top: number; bottom: number; width: number };
  font: string;
}

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform);
const ROW = 24;

function sectionsOf(sel: HTMLSelectElement): Section[] {
  const out: Section[] = [];
  let cur: Section | null = null;
  for (const o of Array.from(sel.options)) {
    if (o.hidden) continue;
    const g = o.parentElement instanceof HTMLOptGroupElement ? o.parentElement : null;
    const name = g ? g.label : null;
    if (!cur || cur.group !== name) out.push((cur = { group: name, options: [] }));
    cur.options.push({ index: o.index, label: o.label || o.text, disabled: o.disabled || !!g?.disabled });
  }
  return out;
}

function rectOf(sel: HTMLSelectElement): Open['rect'] {
  // a select drawn invisibly over a custom box takes the box's place; a collapsed one uses its parent
  let r = sel.getBoundingClientRect();
  if ((r.width < 8 || r.height < 8) && sel.parentElement) r = sel.parentElement.getBoundingClientRect();
  return { left: r.left, top: r.top, bottom: r.bottom, width: r.width };
}

function nameOf(sel: HTMLSelectElement): string {
  return sel.getAttribute('aria-label') ?? sel.labels?.[0]?.textContent?.trim() ?? sel.title ?? '';
}

/** Choose entry `index` as a person would: the select's value changes and it fires input and change. */
function choose(sel: HTMLSelectElement, index: number): void {
  const o = sel.options[index];
  if (!o || o.disabled || sel.selectedIndex === index) return;
  sel.selectedIndex = index;
  sel.dispatchEvent(new Event('input', { bubbles: true }));
  sel.dispatchEvent(new Event('change', { bubbles: true }));
}

export function SelectPopupHost() {
  const [open, setOpen] = useState<Open | null>(null);
  const cur = useRef<Open | null>(null);
  cur.current = open;
  const list = useRef<HTMLDivElement>(null);
  const typed = useRef({ text: '', at: 0 });
  const [place, setPlace] = useState<{ left: number; top: number; maxHeight: number } | null>(null);

  const close = useCallback((refocus: boolean) => {
    const o = cur.current;
    if (!o) return;
    cur.current = null;
    setOpen(null);
    setPlace(null);
    if (refocus && o.sel.isConnected) o.sel.focus({ preventScroll: true });
  }, []);

  // open from the select itself
  useEffect(() => {
    const fine = typeof window.matchMedia === 'function' ? window.matchMedia('(pointer: fine)') : null;
    const ours = (t: EventTarget | null): t is HTMLSelectElement => t instanceof HTMLSelectElement && !t.multiple && t.size <= 1 && !t.disabled && (fine?.matches ?? true);
    const show = (sel: HTMLSelectElement) => {
      const sections = sectionsOf(sel);
      if (!sections.some((s) => s.options.length)) return;
      const cs = getComputedStyle(sel);
      const next: Open = { sel, sections, active: sel.selectedIndex, rect: rectOf(sel), font: `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}` };
      cur.current = next;
      setOpen(next);
    };
    const down = (e: MouseEvent) => {
      if (e.button !== 0 || !ours(e.target)) return;
      // no browser list: ours opens instead (a second press on the select closes it)
      e.preventDefault();
      const sel = e.target;
      if (cur.current?.sel === sel) return close(true);
      sel.focus({ preventScroll: true });
      show(sel);
    };
    const key = (e: KeyboardEvent) => {
      if (!ours(e.target) || e.ctrlKey || e.metaKey) return;
      const k = e.key;
      const arrow = k === 'ArrowDown' || k === 'ArrowUp';
      if (k === ' ' || k === 'F4' || (arrow && (e.altKey || IS_MAC))) {
        e.preventDefault();
        e.stopPropagation();
        show(e.target);
      }
    };
    window.addEventListener('mousedown', down, true);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('mousedown', down, true);
      window.removeEventListener('keydown', key, true);
    };
  }, [close]);

  // while open: close on a press outside, a scroll outside the list, a resize, the window losing focus,
  // or the select changing (a script may set it) or going away; follow the select if it moves
  useEffect(() => {
    if (!open) return;
    const inList = (t: EventTarget | null) => t instanceof Node && !!list.current?.contains(t);
    const press = (e: PointerEvent) => !inList(e.target) && e.target !== open.sel && close(false);
    const scroll = (e: Event) => !inList(e.target) && close(false);
    const gone = () => close(false);
    const changed = (e: Event) => e.target === open.sel && close(document.activeElement === list.current);
    let raf = 0;
    const follow = () => {
      const sel = open.sel;
      if (!sel.isConnected || sel.disabled || sel.getClientRects().length === 0) return close(false);
      const r = rectOf(sel);
      const o = cur.current;
      if (o && (Math.abs(r.left - o.rect.left) > 0.5 || Math.abs(r.bottom - o.rect.bottom) > 0.5 || Math.abs(r.width - o.rect.width) > 0.5)) {
        const next = { ...o, rect: r };
        cur.current = next;
        setOpen(next);
      }
      raf = requestAnimationFrame(follow);
    };
    raf = requestAnimationFrame(follow);
    window.addEventListener('pointerdown', press, true);
    window.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', gone);
    window.addEventListener('blur', gone);
    document.addEventListener('change', changed, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('pointerdown', press, true);
      window.removeEventListener('scroll', scroll, true);
      window.removeEventListener('resize', gone);
      window.removeEventListener('blur', gone);
      document.removeEventListener('change', changed, true);
    };
    // the listeners belong to one opening of one select
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open?.sel]);

  // place the list below the select, or above it when there is more room there, inside the window
  useLayoutEffect(() => {
    if (!open || !list.current) return;
    const el = list.current;
    const rows = open.sections.reduce((n, s) => n + s.options.length + (s.group ? 1 : 0), 0);
    const want = rows * ROW + 8;
    const below = window.innerHeight - open.rect.bottom - 6;
    const above = open.rect.top - 6;
    const up = below < Math.min(want, 160) && above > below;
    const maxHeight = Math.max(ROW * 3, Math.min(want, up ? above : below));
    const width = el.offsetWidth;
    const left = Math.max(4, Math.min(open.rect.left, window.innerWidth - width - 4));
    const top = up ? open.rect.top - 1 - Math.min(want, maxHeight) : open.rect.bottom + 1;
    setPlace((p) => (p && p.left === left && p.top === top && p.maxHeight === maxHeight ? p : { left, top, maxHeight }));
  }, [open]);

  // focus the list once it is placed, and keep the highlighted entry in view
  useLayoutEffect(() => {
    if (!open || !place || !list.current) return;
    if (document.activeElement !== list.current) list.current.focus({ preventScroll: true });
    list.current.querySelector<HTMLElement>(`[data-index="${open.active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [open, place]);

  if (!open) return null;
  const options = open.sections.flatMap((s) => s.options);
  const enabled = options.filter((o) => !o.disabled);
  const setActive = (index: number) => {
    const o = cur.current;
    if (!o || o.active === index) return;
    const next = { ...o, active: index };
    cur.current = next;
    setOpen(next);
  };
  const commit = (index: number) => {
    const sel = open.sel;
    close(true);
    choose(sel, index);
  };
  const move = (by: number, to?: 'first' | 'last') => {
    if (!enabled.length) return;
    if (to) return setActive((to === 'first' ? enabled[0] : enabled[enabled.length - 1]).index);
    const at = enabled.findIndex((o) => o.index === open.active);
    const i = at < 0 ? (by > 0 ? 0 : enabled.length - 1) : Math.max(0, Math.min(enabled.length - 1, at + by));
    setActive(enabled[i].index);
  };
  const onKey = (e: React.KeyboardEvent) => {
    // nothing typed here reaches the editor's shortcuts
    e.stopPropagation();
    const k = e.key;
    const page = Math.max(1, Math.floor((place?.maxHeight ?? ROW * 8) / ROW) - 1);
    if (k === 'ArrowDown' || k === 'ArrowUp') {
      if (e.altKey) commit(open.active);
      else move(k === 'ArrowDown' ? 1 : -1);
    } else if (k === 'Home' || k === 'End') move(0, k === 'Home' ? 'first' : 'last');
    else if (k === 'PageDown' || k === 'PageUp') move(k === 'PageDown' ? page : -page);
    else if (k === 'Enter' || k === ' ') commit(open.active);
    else if (k === 'Escape' || k === 'Tab' || k === 'F4') close(true);
    else if (k.length === 1 && !e.ctrlKey && !e.metaKey) {
      // type-ahead: the next entry that starts with what was typed in the last half second
      const now = performance.now();
      const text = (now - typed.current.at < 500 ? typed.current.text : '') + k.toLowerCase();
      typed.current = { text, at: now };
      const at = enabled.findIndex((o) => o.index === open.active);
      const order = [...enabled.slice(at + (text.length === 1 ? 1 : 0)), ...enabled.slice(0, at + (text.length === 1 ? 1 : 0))];
      const hit = order.find((o) => o.label.trim().toLowerCase().startsWith(text));
      if (hit) setActive(hit.index);
    } else return;
    e.preventDefault();
  };
  const id = (i: number) => `select-pop-opt-${i}`;
  const selected = open.sel.selectedIndex;
  return createPortal(
    <div
      ref={list}
      className="select-pop"
      role="listbox"
      tabIndex={-1}
      aria-label={nameOf(open.sel)}
      aria-activedescendant={open.active >= 0 ? id(open.active) : undefined}
      data-testid="select-pop"
      style={{ left: place?.left ?? open.rect.left, top: place?.top ?? open.rect.bottom + 1, minWidth: Math.max(open.rect.width, 60), maxHeight: place?.maxHeight, font: open.font, visibility: place ? 'visible' : 'hidden' }}
      onKeyDown={onKey}
      onMouseDown={(e) => e.preventDefault()}
      onBlur={(e) => !list.current?.contains(e.relatedTarget as Node | null) && close(false)}
    >
      {open.sections.map((s, si) => {
        const rows = s.options.map((o) => (
          <div
            key={o.index}
            id={id(o.index)}
            data-index={o.index}
            role="option"
            aria-selected={o.index === selected}
            aria-disabled={o.disabled || undefined}
            className={`select-pop-opt${o.index === open.active ? ' active' : ''}`}
            onPointerMove={() => !o.disabled && setActive(o.index)}
            onPointerUp={(e) => e.button === 0 && !o.disabled && commit(o.index)}
          >
            <svg className="tick" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
              {o.index === selected && <path d="M2.2 6.3l2.5 2.5 5-5.4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />}
            </svg>
            <span>{o.label}</span>
          </div>
        ));
        return s.group === null ? (
          rows
        ) : (
          <div key={`g${si}`} role="group" aria-label={s.group}>
            <div className="select-pop-group" aria-hidden="true">
              {s.group}
            </div>
            {rows}
          </div>
        );
      })}
    </div>,
    document.body,
  );
}
