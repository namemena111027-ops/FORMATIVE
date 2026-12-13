import { useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { EngineContext } from '../context';
import { Icon } from './Icon';

/** Numeric field with label, unit, keyboard stepping and drag-scrubbing on the label (§11.7). */
export function NumberField(props: {
  label?: string;
  value: number | null;
  onChange: (v: number) => void;
  onCommit?: () => void;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  precision?: number;
  width?: number;
  title?: string;
  disabled?: boolean;
  testId?: string;
  /** accessible name when the visible label is shorter than what the field is ("Tolerance" next to "Fill Color") */
  ariaLabel?: string;
}) {
  const { value, onChange, min = -1e9, max = 1e9, step = 1, precision = 2 } = props;
  const engine = useContext(EngineContext);
  const [text, setText] = useState('');
  const [focused, setFocused] = useState(false);
  const scrub = useRef<{ x: number; v: number } | null>(null);
  // one edit commits at most once: Enter commits and then blurs, Escape cancels and then blurs,
  // and the blur that follows must not commit again (a relative field such as rotation would
  // apply the change twice). Leaving a field whose text was not changed commits nothing.
  const handled = useRef(false);
  const start = useRef('');
  // the user has typed since the field took focus
  const edited = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const fmt = (v: number | null) => (v === null || !Number.isFinite(v) ? '' : String(+v.toFixed(precision)));
  useLayoutEffect(() => {
    const f = fmt(value);
    if (!focused) {
      setText(f);
      return;
    }
    // Focused but not typed in yet: show the value as it is now. The field can take focus
    // before the change that moved focus here has been drawn (Tab from "Number" into "Width"
    // in Split Into Grid: Firefox gives the next field focus before the new width is drawn),
    // and the field would otherwise keep showing the old number until it loses focus.
    if (edited.current || f === start.current) return;
    start.current = f;
    setText(f);
    const el = input.current;
    if (el && document.activeElement === el) {
      el.value = f;
      el.select();
    }
  }, [value, focused]); // eslint-disable-line react-hooks/exhaustive-deps
  const commit = (s: string) => {
    // allow simple arithmetic (e.g. "100/2", "20+5")
    const expr = s.trim();
    // an emptied field means "no change", not 0 (Number('') is 0: it shrank a width to the minimum)
    if (!expr) {
      setText(fmt(value));
      return;
    }
    let v = Number(expr);
    if (!Number.isFinite(v)) v = evalArithmetic(expr);
    if (!Number.isFinite(v)) {
      setText(fmt(value));
      return;
    }
    v = Math.max(min, Math.min(max, v));
    // each value typed and entered is its own undo step, however soon after the last one
    // (scrubbing the label and arrow-key steps still merge while they follow each other)
    engine?.active()?.endCoalescing();
    onChange(v);
    props.onCommit?.();
  };
  return (
    <label className={`field num${props.disabled ? ' disabled' : ''}`} title={props.title} style={props.width ? { width: props.width } : undefined}>
      {props.label && (
        <span
          className="field-label scrub"
          title={props.label}
          onPointerDown={(e) => {
            if (props.disabled || value === null) return;
            scrub.current = { x: e.clientX, v: value };
            (e.target as HTMLElement).setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (!scrub.current) return;
            const d = (e.clientX - scrub.current.x) * step * (e.shiftKey ? 10 : 1);
            onChange(Math.max(min, Math.min(max, +(scrub.current.v + d).toFixed(precision))));
          }}
          onPointerUp={() => {
            if (scrub.current) props.onCommit?.();
            scrub.current = null;
          }}
        >
          {props.label}
        </span>
      )}
      <input
        ref={input}
        data-testid={props.testId}
        aria-label={props.ariaLabel}
        type="text"
        inputMode="decimal"
        disabled={props.disabled}
        value={focused ? text : fmt(value)}
        placeholder={value === null ? '—' : undefined}
        onFocus={(e) => {
          setFocused(true);
          handled.current = false;
          edited.current = false;
          start.current = fmt(value);
          setText(start.current);
          e.target.select();
        }}
        onBlur={() => {
          setFocused(false);
          if (!handled.current && text !== start.current) commit(text);
          handled.current = false;
        }}
        onChange={(e) => {
          edited.current = true;
          setText(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            if (text !== start.current) commit(text);
            handled.current = true;
            (e.target as HTMLInputElement).blur();
          } else if (e.key === 'Escape') {
            setText(fmt(value));
            handled.current = true;
            (e.target as HTMLInputElement).blur();
          } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            const base = value ?? 0;
            const v = Math.max(min, Math.min(max, +(base + (e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 10 : 1)).toFixed(precision)));
            onChange(v);
            start.current = fmt(v);
            setText(start.current);
          }
        }}
      />
      {props.unit && <span className="field-unit">{props.unit}</span>}
    </label>
  );
}

export function Slider(props: { label?: string; value: number; min: number; max: number; step?: number; onChange: (v: number) => void; onCommit?: () => void; unit?: string; precision?: number; testId?: string }) {
  return (
    <div className="slider-row">
      {props.label && <span className="field-label">{props.label}</span>}
      <input
        type="range"
        min={props.min}
        max={props.max}
        step={props.step ?? 1}
        value={props.value}
        aria-label={props.label}
        onChange={(e) => props.onChange(Number(e.target.value))}
        onPointerUp={() => props.onCommit?.()}
        onKeyUp={() => props.onCommit?.()}
      />
      <NumberField value={props.value} min={props.min} max={props.max} step={props.step ?? 1} precision={props.precision ?? 0} onChange={props.onChange} onCommit={props.onCommit} unit={props.unit} width={68} testId={props.testId} ariaLabel={props.label} />
    </div>
  );
}

/** Every select needs an accessible name: a visible `label`, or `ariaLabel` / `title` when space is tight. */
export function Select<T extends string>(props: { label?: string; ariaLabel?: string; value: T; options: Array<{ value: T; label: string }>; onChange: (v: T) => void; title?: string; testId?: string }) {
  return (
    <label className="field select" title={props.title}>
      {props.label && <span className="field-label">{props.label}</span>}
      <select data-testid={props.testId} aria-label={props.label ? undefined : (props.ariaLabel ?? props.title)} value={props.value} onChange={(e) => props.onChange(e.target.value as T)}>
        {props.options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export function Check(props: { label: string; checked: boolean; onChange: (v: boolean) => void; title?: string; testId?: string }) {
  return (
    <label className="check" title={props.title}>
      <input data-testid={props.testId} type="checkbox" checked={props.checked} onChange={(e) => props.onChange(e.target.checked)} />
      <span>{props.label}</span>
    </label>
  );
}

export function IconButton(props: { icon: string; label: string; onClick?: () => void; active?: boolean; disabled?: boolean | string; shortcut?: string; testId?: string; small?: boolean }) {
  const reason = typeof props.disabled === 'string' ? props.disabled : '';
  return (
    <button
      type="button"
      className={`icon-btn${props.active ? ' active' : ''}${props.small ? ' small' : ''}`}
      aria-label={props.label}
      aria-pressed={props.active}
      title={`${props.label}${props.shortcut ? `  (${props.shortcut})` : ''}${reason ? `\n${reason}` : ''}`}
      disabled={!!props.disabled}
      onClick={props.onClick}
      data-testid={props.testId}
    >
      <Icon name={props.icon} size={props.small ? 15 : 18} />
    </button>
  );
}

export function Section(props: { title: string; children: ReactNode; actions?: ReactNode; collapsed?: boolean; onToggle?: () => void; testId?: string; /** drop-zone key for the header (panel drag and drop) */ dropKey?: string }) {
  return (
    <section className={`panel${props.collapsed ? ' collapsed' : ''}`} data-testid={props.testId}>
      <header className="panel-head" data-drop={props.dropKey}>
        <button type="button" className="panel-toggle" onClick={props.onToggle} aria-expanded={!props.collapsed}>
          <Icon name={props.collapsed ? 'chevronRight' : 'chevronDown'} size={14} />
          <span>{props.title}</span>
        </button>
        <div className="panel-actions">{props.actions}</div>
      </header>
      {!props.collapsed && <div className="panel-body">{props.children}</div>}
    </section>
  );
}

export function Row({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={`row${className ? ` ${className}` : ''}`}>{children}</div>;
}

export function Badge({ kind }: { kind: 'beta' | 'experimental' | 'stable' | undefined }) {
  if (!kind || kind === 'stable') return null;
  return <span className={`badge ${kind}`}>{kind === 'beta' ? 'Beta' : 'Exp'}</span>;
}

/** Safe arithmetic for numeric fields ("100/2", "(20+5)*2") — no eval. */
export function evalArithmetic(src: string): number {
  let i = 0;
  const s = src.replace(/\s+/g, '');
  const peek = () => s[i];
  const num = (): number => {
    if (peek() === '(') {
      i++;
      const v = expr();
      if (peek() !== ')') return NaN;
      i++;
      return v;
    }
    if (peek() === '-') {
      i++;
      return -num();
    }
    const m = /^\d*\.?\d+(?:e[-+]?\d+)?/i.exec(s.slice(i));
    if (!m) return NaN;
    i += m[0].length;
    return parseFloat(m[0]);
  };
  const term = (): number => {
    let v = num();
    while (peek() === '*' || peek() === '/') {
      const op = s[i++];
      const r = num();
      v = op === '*' ? v * r : v / r;
    }
    return v;
  };
  const expr = (): number => {
    let v = term();
    while (peek() === '+' || peek() === '-') {
      const op = s[i++];
      const r = term();
      v = op === '+' ? v + r : v - r;
    }
    return v;
  };
  const v = expr();
  return i === s.length && Number.isFinite(v) ? v : NaN;
}

/**
 * The 3 × 3 reference point grid (Illustrator's reference point locator).
 * `pointLabel(u, v)` names each point for screen readers.
 */
export function RefPointGrid(props: { label: string; value: { u: number; v: number }; onChange: (r: { u: number; v: number }) => void; pointLabel: (u: number, v: number) => string; testIdPrefix: string; compact?: boolean }) {
  const { value } = props;
  return (
    <div className={`ref-grid${props.compact ? ' compact' : ''}`} role="group" aria-label={props.label} title={props.label}>
      {[0, 0.5, 1].map((v) =>
        [0, 0.5, 1].map((u) => {
          const on = value.u === u && value.v === v;
          return <button key={`${u}-${v}`} type="button" className={`ref-pt${on ? ' on' : ''}`} aria-pressed={on} aria-label={props.pointLabel(u, v)} onClick={() => props.onChange({ u, v })} data-testid={`${props.testIdPrefix}-${u}-${v}`} />;
        }),
      )}
    </div>
  );
}
