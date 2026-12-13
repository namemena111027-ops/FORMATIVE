import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useEditor, useEngine, useSession, useTr } from './context';
import { Icon } from './ui/Icon';
import { commandById, isEnabled, runCommand } from '../app/commands';
import type { EditorEngine } from '../app/engine';

type Tr = ReturnType<typeof useTr>;

/** One action of the bar: a real command (enabled as in the menus) or a tool. */
type Action = { key: string; label: string; icon?: string; iconSize?: number; run: () => void; disabled?: string; iconOnly?: boolean; dot?: boolean };

function commandAction(engine: EditorEngine, t: Tr, id: string, icon?: string, label?: string): Action {
  const c = commandById.get(id)!;
  const ok = isEnabled(engine, c);
  return { key: id, label: label ?? t(`cmd.${id}`).replace(/…$/, ''), icon, run: () => runCommand(engine, id), disabled: ok === true ? undefined : t(ok) };
}

/** What the bar offers for the current selection (only commands that exist in the menus). */
function actionsFor(engine: EditorEngine, t: Tr): Action[] {
  const s = engine.active();
  if (!s) return [];
  const nodes = engine.selectedNodes();
  if (!nodes.length)
    return [
      { key: 'tool.pencil', label: t('taskbar.drawPencil'), icon: 'taskPencil', iconSize: 20, run: () => engine.setTool('pencil') },
      { ...commandAction(engine, t, 'object.generateVector', 'taskTrace'), iconSize: 20, dot: true },
      { ...commandAction(engine, t, 'file.place', 'taskPlace'), iconSize: 20, iconOnly: true },
    ];
  const out: Action[] = [];
  if (nodes.length > 1) out.push(commandAction(engine, t, 'object.group', 'group'));
  if (nodes.length === 1 && nodes[0].type === 'group') out.push(commandAction(engine, t, 'object.ungroup'), commandAction(engine, t, 'object.isolate'));
  if (nodes.some((n) => n.type === 'path')) out.push(commandAction(engine, t, 'object.offsetPath'));
  if (nodes.some((n) => n.type === 'text')) out.push(commandAction(engine, t, 'type.outlines'));
  out.push(commandAction(engine, t, 'edit.duplicate'), commandAction(engine, t, 'object.lock', 'lock'));
  return out;
}

/**
 * The contextual task bar: a small floating bar over the canvas with the next
 * steps for what is selected (or, with nothing selected, drawing and placing).
 * It can be dragged by its grip, put back, or hidden (Window ▸ Contextual Task
 * Bar shows it again).
 */
export function TaskBar() {
  const engine = useEngine();
  const t = useTr();
  const s = useSession();
  const on = useEditor((st) => st.taskBar);
  useEditor((st) => st.rev);
  useEditor((st) => st.tool);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const [menu, setMenu] = useState(false);
  const bar = useRef<HTMLDivElement>(null);
  const drag = useRef<{ dx: number; dy: number } | null>(null);
  // keep a moved bar inside the canvas area when the window or the dock changes size
  useLayoutEffect(() => {
    if (!pos) return;
    const fit = () => {
      const el = bar.current;
      const box = el?.parentElement?.getBoundingClientRect();
      if (!el || !box) return;
      const x = Math.max(0, Math.min(pos.x, box.width - el.offsetWidth));
      const y = Math.max(0, Math.min(pos.y, box.height - el.offsetHeight));
      if (x !== pos.x || y !== pos.y) setPos({ x, y });
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [pos]);
  useEffect(() => {
    if (!menu) return;
    const down = (e: PointerEvent) => !bar.current?.contains(e.target as Node) && setMenu(false);
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setMenu(false);
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('keydown', key);
    };
  }, [menu]);
  if (!on || !s || s.textEdit) return null;
  const actions = actionsFor(engine, t);
  return (
    <div
      ref={bar}
      className={`task-bar${pos ? ' moved' : ''}`}
      role="toolbar"
      aria-label={t('taskbar.title')}
      style={pos ? { left: pos.x, top: pos.y } : undefined}
      data-testid="task-bar"
    >
      <button
        type="button"
        className="task-grip"
        aria-label={t('taskbar.move')}
        title={t('taskbar.move')}
        onPointerDown={(e) => {
          const el = bar.current;
          const box = el?.parentElement?.getBoundingClientRect();
          if (!el || !box || e.button !== 0) return;
          const r = el.getBoundingClientRect();
          drag.current = { dx: e.clientX - r.left, dy: e.clientY - r.top };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const el = bar.current;
          const box = el?.parentElement?.getBoundingClientRect();
          if (!drag.current || !el || !box) return;
          setPos({ x: Math.max(0, Math.min(e.clientX - box.left - drag.current.dx, box.width - el.offsetWidth)), y: Math.max(0, Math.min(e.clientY - box.top - drag.current.dy, box.height - el.offsetHeight)) });
        }}
        onPointerUp={() => (drag.current = null)}
        onKeyDown={(e) => {
          // the arrow keys move the bar too (10 px a press)
          const d = { ArrowLeft: [-10, 0], ArrowRight: [10, 0], ArrowUp: [0, -10], ArrowDown: [0, 10] }[e.key];
          const el = bar.current;
          const box = el?.parentElement?.getBoundingClientRect();
          if (!d || !el || !box) return;
          e.preventDefault();
          const r = el.getBoundingClientRect();
          setPos({ x: Math.max(0, Math.min(r.left - box.left + d[0], box.width - el.offsetWidth)), y: Math.max(0, Math.min(r.top - box.top + d[1], box.height - el.offsetHeight)) });
        }}
        data-testid="task-grip"
      >
        <Icon name="grip" size={14} />
      </button>
      {actions.map((a) => (
        <button
          key={a.key}
          type="button"
          className={`task-btn${a.iconOnly ? ' icon' : ''}${a.dot ? ' new-dot' : ''}`}
          disabled={!!a.disabled}
          aria-label={a.iconOnly ? a.label : undefined}
          title={a.disabled ? `${a.label}\n${a.disabled}` : a.label}
          onClick={a.run}
          data-testid={`task-${a.key}`}
        >
          {a.icon && <Icon name={a.icon} size={a.iconSize ?? (a.iconOnly ? 16 : 14)} />}
          {!a.iconOnly && <span>{a.label}</span>}
        </button>
      ))}
      <span className="task-more-wrap">
        <button type="button" className="task-btn icon" aria-label={t('taskbar.more')} title={t('taskbar.more')} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)} data-testid="task-more">
          <Icon name="taskDots" size={20} />
        </button>
        {menu && (
          <div className={`menu-pop task-menu${pos && pos.y < 120 ? ' below' : ''}`} role="menu" data-testid="task-menu">
            <button type="button" role="menuitem" className="menu-item" onClick={() => { setMenu(false); setPos(null); }} data-testid="task-reset">
              {t('taskbar.reset')}
            </button>
            <button type="button" role="menuitem" className="menu-item" onClick={() => { setMenu(false); engine.store.set({ taskBar: false }); }} data-testid="task-hide">
              {t('taskbar.hide')}
            </button>
          </div>
        )}
      </span>
    </div>
  );
}
