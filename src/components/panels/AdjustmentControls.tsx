import type { Adjustment } from '../../core/document/types';
import { Check, Slider } from '../ui/controls';
import { useTr } from '../context';
import { CurveEditor } from './CurveEditor';

/** Parameter UI for every adjustment kind; used by adjustment layers, effects and Image ▸ Adjustments. */
export function AdjustmentControls({ value, onChange, onCommit }: { value: Adjustment; onChange: (a: Adjustment) => void; onCommit?: () => void }) {
  const t = useTr();
  const S = (key: string, min: number, max: number, step = 1, label = key, precision = 0) => (
    <Slider
      key={key}
      label={t(`adj.${label}`)}
      value={(value as unknown as Record<string, number>)[key]}
      min={min}
      max={max}
      step={step}
      precision={precision}
      onChange={(v) => onChange({ ...value, [key]: v } as Adjustment)}
      onCommit={onCommit}
      testId={`adj-${key}`}
    />
  );
  switch (value.kind) {
    case 'brightnessContrast':
      return <>{S('brightness', -100, 100)}{S('contrast', -100, 100)}</>;
    case 'exposure':
      return <>{S('exposure', -5, 5, 0.05, 'exposure', 2)}{S('offset', -0.5, 0.5, 0.005, 'offset', 3)}{S('gamma', 0.1, 4, 0.01, 'gamma', 2)}</>;
    case 'levels':
      return <>{S('inBlack', 0, 254)}{S('inWhite', 1, 255)}{S('gamma', 0.1, 5, 0.01, 'gamma', 2)}{S('outBlack', 0, 255)}{S('outWhite', 0, 255)}</>;
    case 'curves':
      return <CurveEditor points={value.points} onChange={(points) => onChange({ ...value, points })} onCommit={onCommit} />;
    case 'hueSaturation':
      return (
        <>
          {S('hue', value.colorize ? 0 : -180, value.colorize ? 360 : 180)}
          {S('saturation', -100, 100)}
          {S('lightness', -100, 100)}
          <Check label={t('adj.colorize')} checked={value.colorize} onChange={(v) => { onChange({ ...value, colorize: v, hue: v ? Math.max(0, value.hue) : value.hue }); onCommit?.(); }} />
        </>
      );
    case 'vibrance':
      return <>{S('vibrance', -100, 100)}{S('saturation', -100, 100)}</>;
    case 'colorBalance': {
      const tri = (k: 'shadows' | 'midtones' | 'highlights') => (
        <div key={k} className="sub-group">
          <div className="sub-title">{t(`adj.${k}`)}</div>
          {(['cyanRed', 'magentaGreen', 'yellowBlue'] as const).map((lab, i) => (
            <Slider key={lab} label={t(`adj.${lab}`)} value={value[k][i]} min={-100} max={100} onChange={(v) => { const arr = [...value[k]] as [number, number, number]; arr[i] = v; onChange({ ...value, [k]: arr }); }} onCommit={onCommit} />
          ))}
        </div>
      );
      return (
        <>
          {tri('shadows')}
          {tri('midtones')}
          {tri('highlights')}
          <Check label={t('adj.preserveLuminosity')} checked={value.preserveLuminosity} onChange={(v) => { onChange({ ...value, preserveLuminosity: v }); onCommit?.(); }} />
        </>
      );
    }
    case 'blackWhite':
      return <>{(['reds', 'yellows', 'greens', 'cyans', 'blues', 'magentas'] as const).map((k) => S(k, -200, 300))}</>;
    case 'invert':
      return <div className="muted">{t('adj.noParams')}</div>;
    case 'threshold':
      return <>{S('level', 1, 255)}</>;
    case 'posterize':
      return <>{S('levels', 2, 255)}</>;
  }
}
