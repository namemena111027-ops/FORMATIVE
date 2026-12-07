import { useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { GradientStop, Paint, RGBA } from '../../core/document/types';
import { ColorPicker, swatchStyle } from '../ColorPicker';
import { NumberField, Select, IconButton } from '../ui/controls';
import { useTr } from '../context';
import { MIDPOINT_MAX, MIDPOINT_MIN, midpointOf, removeStopAt, renderStops, reverseStops, setMidpoint, splitAt } from '../../core/document/gradients';

const cssStops = (stops: GradientStop[]) => renderStops(stops).map((s) => `rgba(${s.color.r},${s.color.g},${s.color.b},${s.color.a}) ${s.offset * 100}%`).join(',');
const byOffset = (a: GradientStop, z: GradientStop) => a.offset - z.offset;

/** Paint editor: none / solid / linear / radial with a gradient stop editor (§15.2). */
export function PaintEditor({ paint, onChange, bounds }: { paint: Paint; /** `discrete`: its own undo step (not merged with the edits just before) */ onChange: (p: Paint, discrete?: boolean) => void; bounds: { x: number; y: number; width: number; height: number } | null }) {
  const t = useTr();
  const [stopIdx, setStopIdx] = useState(0);
  /** the chosen midpoint diamond (the stretch after stop `midIdx`), or null when a stop is chosen */
  const [midIdx, setMidIdx] = useState<number | null>(null);
  const b = bounds ?? { x: 0, y: 0, width: 100, height: 100 };
  const toType = (type: Paint['type']) => {
    const base: RGBA = paint.type === 'solid' ? paint.color : paint.type === 'linear' || paint.type === 'radial' ? paint.stops[0].color : { r: 0, g: 0, b: 0, a: 1 };
    const stops: GradientStop[] = paint.type === 'linear' || paint.type === 'radial' ? paint.stops : [{ offset: 0, color: base }, { offset: 1, color: { r: 255, g: 255, b: 255, a: 1 } }];
    if (type === 'none') onChange({ type: 'none' }, true);
    else if (type === 'solid') onChange({ type: 'solid', color: base }, true);
    else if (type === 'linear') onChange({ type: 'linear', stops, x1: b.x, y1: b.y + b.height / 2, x2: b.x + b.width, y2: b.y + b.height / 2 }, true);
    else if (type === 'radial') onChange({ type: 'radial', stops, cx: b.x + b.width / 2, cy: b.y + b.height / 2, r: Math.max(b.width, b.height) / 2, fx: b.x + b.width / 2, fy: b.y + b.height / 2 }, true);
  };
  return (
    <div className="paint-editor">
      <Select<Paint['type']>
        ariaLabel={t('a11y.paintType')}
        value={paint.type === 'pattern' ? 'solid' : paint.type}
        onChange={toType}
        options={(['none', 'solid', 'linear', 'radial'] as const).map((v) => ({ value: v, label: t(`paint.${v}`) }))}
        testId="paint-type"
      />
      {paint.type === 'solid' && <ColorPicker value={paint.color} onChange={(c) => onChange({ type: 'solid', color: c })} />}
      {(paint.type === 'linear' || paint.type === 'radial') && (() => {
        const st = paint.stops.slice().sort(byOffset);
        const set = (stops: GradientStop[], discrete = false) => onChange({ ...paint, stops }, discrete);
        const chosenStop = midIdx === null ? st[stopIdx] : undefined;
        const chosenMid = midIdx !== null && midIdx < st.length - 1 ? midIdx : null;
        /** a diamond dragged along its stretch */
        const dragMid = (i: number, e: ReactPointerEvent<HTMLElement>) => {
          const bar = (e.currentTarget as HTMLElement).parentElement!;
          const r = bar.getBoundingClientRect();
          const a = st[i].offset, z = st[i + 1].offset;
          const at = (x: number) => ((x - r.left) / r.width - a) / (z - a);
          const move = (ev: PointerEvent) => set(setMidpoint(st, i, at(ev.clientX)));
          const up = () => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
          };
          window.addEventListener('pointermove', move);
          window.addEventListener('pointerup', up);
        };
        return (
        <>
          <div
            className="grad-bar"
            data-testid="grad-bar"
            style={{ background: `linear-gradient(90deg, ${cssStops(st)}), var(--checker)` }}
            onClick={(e) => {
              const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
              const off = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
              // the new stop has the colour the gradient has there, so the look does not change
              const { stops, index } = splitAt(st, off);
              set(stops, true);
              setStopIdx(index);
              setMidIdx(null);
            }}
            title={t('paint.addStopHint')}
          >
            {st.map((s, i) => (
              <button
                key={i}
                type="button"
                className={`grad-stop${midIdx === null && i === stopIdx ? ' active' : ''}`}
                style={{ left: `${s.offset * 100}%`, ...swatchStyle(s.color) }}
                aria-label={`${t('paint.stop')} ${i + 1}`}
                data-testid={`grad-stop-${i}`}
                onClick={(e) => {
                  e.stopPropagation();
                  setStopIdx(i);
                  setMidIdx(null);
                }}
              />
            ))}
            {st.slice(0, -1).map((s, i) =>
              st[i + 1].offset - s.offset > 1e-6 ? (
                <button
                  key={`m${i}`}
                  type="button"
                  className={`grad-mid${chosenMid === i ? ' active' : ''}`}
                  style={{ left: `${(s.offset + midpointOf(s) * (st[i + 1].offset - s.offset)) * 100}%` }}
                  aria-label={`${t('paint.midpoint')} ${i + 1}`}
                  title={t('paint.midpointHint')}
                  data-testid={`grad-mid-${i}`}
                  onClick={(e) => e.stopPropagation()}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    setMidIdx(i);
                    dragMid(i, e);
                  }}
                />
              ) : null,
            )}
          </div>
          {chosenMid !== null && (
            <div className="row tight">
              <NumberField
                label={t('paint.location')}
                value={Math.round(midpointOf(st[chosenMid]) * 100)}
                min={MIDPOINT_MIN * 100}
                max={MIDPOINT_MAX * 100}
                precision={0}
                unit="%"
                onChange={(v) => set(setMidpoint(st, chosenMid, v / 100))}
                width={110}
                testId="grad-mid-location"
                ariaLabel={`${t('paint.midpoint')} ${chosenMid + 1}: ${t('paint.location')}`}
              />
            </div>
          )}
          {chosenStop && (
            <>
              <div className="row tight">
                <NumberField label={t('paint.location')} value={Math.round(chosenStop.offset * 100)} min={0} max={100} precision={0} unit="%" onChange={(v) => set(st.map((s, i) => (i === stopIdx ? { ...s, offset: v / 100 } : s)).sort(byOffset))} width={110} testId="grad-stop-location" />
                <IconButton
                  icon="trash"
                  small
                  label={t('paint.removeStop')}
                  disabled={st.length <= 2}
                  onClick={() => {
                    const out = removeStopAt(st, stopIdx);
                    if (out) set(out, true);
                    setStopIdx(0);
                  }}
                />
                <IconButton icon="swap" small label={t('paint.reverse')} testId="grad-reverse" onClick={() => set(reverseStops(st), true)} />
              </div>
              <ColorPicker value={chosenStop.color} onChange={(c) => set(st.map((s, i) => (i === stopIdx ? { ...s, color: c } : s)))} />
            </>
          )}
          {paint.type === 'linear' ? (
            <NumberField
              label={t('paint.angle')}
              value={Math.round((Math.atan2(paint.y2 - paint.y1, paint.x2 - paint.x1) * 180) / Math.PI)}
              unit="°"
              min={-360}
              max={360}
              precision={0}
              onChange={(deg) => {
                const cx = (paint.x1 + paint.x2) / 2, cy = (paint.y1 + paint.y2) / 2;
                const l = Math.hypot(paint.x2 - paint.x1, paint.y2 - paint.y1) / 2 || b.width / 2;
                const a = (deg * Math.PI) / 180;
                onChange({ ...paint, x1: cx - Math.cos(a) * l, y1: cy - Math.sin(a) * l, x2: cx + Math.cos(a) * l, y2: cy + Math.sin(a) * l });
              }}
              width={120}
            />
          ) : (
            <NumberField label={t('paint.radius')} value={paint.r} min={0.01} onChange={(v) => onChange({ ...paint, r: v })} width={120} />
          )}
        </>
        );
      })()}
    </div>
  );
}
