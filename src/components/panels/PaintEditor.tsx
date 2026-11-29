import { useState } from 'react';
import type { GradientStop, Paint, RGBA } from '../../core/document/types';
import { ColorPicker, swatchStyle } from '../ColorPicker';
import { NumberField, Select, IconButton } from '../ui/controls';
import { useTr } from '../context';

const cssStops = (stops: GradientStop[]) => stops.map((s) => `rgba(${s.color.r},${s.color.g},${s.color.b},${s.color.a}) ${s.offset * 100}%`).join(',');

/** Paint editor: none / solid / linear / radial with a gradient stop editor (§15.2). */
export function PaintEditor({ paint, onChange, bounds }: { paint: Paint; onChange: (p: Paint) => void; bounds: { x: number; y: number; width: number; height: number } | null }) {
  const t = useTr();
  const [stopIdx, setStopIdx] = useState(0);
  const b = bounds ?? { x: 0, y: 0, width: 100, height: 100 };
  const toType = (type: Paint['type']) => {
    const base: RGBA = paint.type === 'solid' ? paint.color : paint.type === 'linear' || paint.type === 'radial' ? paint.stops[0].color : { r: 0, g: 0, b: 0, a: 1 };
    const stops: GradientStop[] = paint.type === 'linear' || paint.type === 'radial' ? paint.stops : [{ offset: 0, color: base }, { offset: 1, color: { r: 255, g: 255, b: 255, a: 1 } }];
    if (type === 'none') onChange({ type: 'none' });
    else if (type === 'solid') onChange({ type: 'solid', color: base });
    else if (type === 'linear') onChange({ type: 'linear', stops, x1: b.x, y1: b.y + b.height / 2, x2: b.x + b.width, y2: b.y + b.height / 2 });
    else if (type === 'radial') onChange({ type: 'radial', stops, cx: b.x + b.width / 2, cy: b.y + b.height / 2, r: Math.max(b.width, b.height) / 2, fx: b.x + b.width / 2, fy: b.y + b.height / 2 });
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
      {(paint.type === 'linear' || paint.type === 'radial') && (
        <>
          <div
            className="grad-bar"
            style={{ background: `linear-gradient(90deg, ${cssStops(paint.stops)}), var(--checker)` }}
            onClick={(e) => {
              const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
              const off = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
              const stops = [...paint.stops, { offset: off, color: paint.stops[stopIdx]?.color ?? { r: 128, g: 128, b: 128, a: 1 } }].sort((a, z) => a.offset - z.offset);
              onChange({ ...paint, stops });
              setStopIdx(stops.findIndex((s) => s.offset === off));
            }}
            title={t('paint.addStopHint')}
          >
            {paint.stops.map((s, i) => (
              <button
                key={i}
                type="button"
                className={`grad-stop${i === stopIdx ? ' active' : ''}`}
                style={{ left: `${s.offset * 100}%`, ...swatchStyle(s.color) }}
                aria-label={`${t('paint.stop')} ${i + 1}`}
                onClick={(e) => {
                  e.stopPropagation();
                  setStopIdx(i);
                }}
              />
            ))}
          </div>
          {paint.stops[stopIdx] && (
            <>
              <div className="row tight">
                <NumberField label={t('paint.location')} value={Math.round(paint.stops[stopIdx].offset * 100)} min={0} max={100} precision={0} unit="%" onChange={(v) => onChange({ ...paint, stops: paint.stops.map((s, i) => (i === stopIdx ? { ...s, offset: v / 100 } : s)).sort((a, z) => a.offset - z.offset) })} width={110} />
                <IconButton icon="trash" small label={t('paint.removeStop')} disabled={paint.stops.length <= 2} onClick={() => { onChange({ ...paint, stops: paint.stops.filter((_, i) => i !== stopIdx) }); setStopIdx(0); }} />
                <IconButton icon="swap" small label={t('paint.reverse')} onClick={() => onChange({ ...paint, stops: paint.stops.map((s) => ({ ...s, offset: 1 - s.offset })).reverse() })} />
              </div>
              <ColorPicker value={paint.stops[stopIdx].color} onChange={(c) => onChange({ ...paint, stops: paint.stops.map((s, i) => (i === stopIdx ? { ...s, color: c } : s)) })} />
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
      )}
    </div>
  );
}
