import { useEffect, useRef, useState } from 'react';
import type { RGBA } from '../core/document/types';
import { hsvToRgb, rgbToHsv, rgbToHsl, hslToRgb, toHex, parseHex } from '../engine/raster/color';
import { NumberField, Select } from './ui/controls';
import { useTr } from './context';

/** HSV square + hue + alpha + numeric HEX/RGB/HSL (§15.1). */
export function ColorPicker({ value, onChange, onCommit }: { value: RGBA; onChange: (c: RGBA) => void; onCommit?: (c: RGBA) => void }) {
  const t = useTr();
  const [hsv, setHsv] = useState(() => rgbToHsv(value.r, value.g, value.b));
  const [mode, setMode] = useState<'rgb' | 'hsl' | 'hsv'>('rgb');
  const sq = useRef<HTMLDivElement>(null);
  const last = useRef(value);
  useEffect(() => {
    // keep hue when the incoming colour is grey (hue undefined)
    const [h, s, v] = rgbToHsv(value.r, value.g, value.b);
    if (value.r !== last.current.r || value.g !== last.current.g || value.b !== last.current.b) setHsv(s === 0 ? [hsv[0], 0, v] : [h, s, v]);
    last.current = value;
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  const emit = (h: number, s: number, v: number, a = value.a, commit = false) => {
    setHsv([h, s, v]);
    const [r, g, b] = hsvToRgb(h, s, v);
    const c = { r: Math.round(r), g: Math.round(g), b: Math.round(b), a };
    last.current = c;
    onChange(c);
    if (commit) onCommit?.(c);
  };
  const drag = (e: React.PointerEvent, commit = false) => {
    const r = sq.current!.getBoundingClientRect();
    const s = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    const v = Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / r.height));
    emit(hsv[0], s, v, value.a, commit);
  };
  const [hexText, setHexText] = useState(toHex(value));
  useEffect(() => setHexText(toHex(value)), [value]);
  const hsl = rgbToHsl(value.r, value.g, value.b);
  const set = (c: RGBA) => {
    onChange(c);
    onCommit?.(c);
  };
  const eyeDropper = typeof window !== 'undefined' && 'EyeDropper' in window;
  return (
    <div className="color-picker">
      <div
        ref={sq}
        className="sv-square"
        style={{ background: `hsl(${hsv[0]}, 100%, 50%)` }}
        onPointerDown={(e) => {
          (e.target as HTMLElement).setPointerCapture(e.pointerId);
          drag(e);
        }}
        onPointerMove={(e) => e.buttons && drag(e)}
        onPointerUp={(e) => drag(e, true)}
        role="slider"
        aria-label={t('color.saturationValue')}
        aria-valuenow={Math.round(hsv[1] * 100)}
      >
        <div className="sv-white" />
        <div className="sv-black" />
        <div className="sv-cursor" style={{ left: `${hsv[1] * 100}%`, top: `${(1 - hsv[2]) * 100}%` }} />
      </div>
      <input className="hue" type="range" min={0} max={360} value={hsv[0]} aria-label={t('color.hue')} onChange={(e) => emit(Number(e.target.value), hsv[1], hsv[2])} onPointerUp={() => onCommit?.(last.current)} />
      <input
        className="alpha"
        type="range"
        min={0}
        max={100}
        value={Math.round(value.a * 100)}
        aria-label={t('color.alpha')}
        style={{ '--c': `rgb(${value.r},${value.g},${value.b})` } as React.CSSProperties}
        onChange={(e) => emit(hsv[0], hsv[1], hsv[2], Number(e.target.value) / 100)}
        onPointerUp={() => onCommit?.(last.current)}
      />
      <div className="row">
        <label className="field">
          <span className="field-label">HEX</span>
          <input
            aria-label="HEX"
            value={hexText}
            onChange={(e) => setHexText(e.target.value)}
            onBlur={() => {
              const c = parseHex(hexText);
              if (c) set({ ...c, a: hexText.replace('#', '').length === 8 ? c.a : value.a });
              else setHexText(toHex(value));
            }}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          />
        </label>
        <Select ariaLabel={t('a11y.colorModel')} value={mode} onChange={setMode} options={[{ value: 'rgb', label: 'RGB' }, { value: 'hsl', label: 'HSL' }, { value: 'hsv', label: 'HSV' }]} />
        {eyeDropper && (
          <button
            type="button"
            className="btn small"
            title={t('color.eyedropper')}
            onClick={async () => {
              try {
                const r = await new (window as unknown as { EyeDropper: new () => { open(): Promise<{ sRGBHex: string }> } }).EyeDropper().open();
                const c = parseHex(r.sRGBHex);
                if (c) set({ ...c, a: value.a });
              } catch {
                /* cancelled */
              }
            }}
          >
            ◎
          </button>
        )}
      </div>
      <div className="row tight">
        {mode === 'rgb' &&
          (['r', 'g', 'b'] as const).map((k) => (
            <NumberField key={k} label={k.toUpperCase()} value={value[k]} min={0} max={255} precision={0} onChange={(v) => set({ ...value, [k]: v })} width={70} />
          ))}
        {mode === 'hsl' &&
          [0, 1, 2].map((i) => (
            <NumberField
              key={i}
              label={'HSL'[i]}
              value={i === 0 ? Math.round(hsl[0]) : Math.round(hsl[i] * 100)}
              min={0}
              max={i === 0 ? 360 : 100}
              precision={0}
              width={70}
              onChange={(v) => {
                const nh = [...hsl];
                nh[i] = i === 0 ? v : v / 100;
                const [r, g, b] = hslToRgb(nh[0], nh[1], nh[2]);
                set({ r: Math.round(r), g: Math.round(g), b: Math.round(b), a: value.a });
              }}
            />
          ))}
        {mode === 'hsv' &&
          [0, 1, 2].map((i) => (
            <NumberField
              key={i}
              label={'HSV'[i]}
              value={i === 0 ? Math.round(hsv[0]) : Math.round(hsv[i] * 100)}
              min={0}
              max={i === 0 ? 360 : 100}
              precision={0}
              width={70}
              onChange={(v) => {
                const nv = [...hsv] as [number, number, number];
                nv[i] = i === 0 ? v : v / 100;
                emit(nv[0], nv[1], nv[2], value.a, true);
              }}
            />
          ))}
        <NumberField label="A" value={Math.round(value.a * 100)} min={0} max={100} precision={0} unit="%" width={70} onChange={(v) => set({ ...value, a: v / 100 })} />
      </div>
    </div>
  );
}

export function swatchStyle(c: RGBA | null): React.CSSProperties {
  if (!c) return { background: 'linear-gradient(to top right, transparent 46%, #e5484d 47%, #e5484d 53%, transparent 54%), var(--input)' };
  return { background: `linear-gradient(rgba(${c.r},${c.g},${c.b},${c.a}), rgba(${c.r},${c.g},${c.b},${c.a})), var(--checker)` };
}
