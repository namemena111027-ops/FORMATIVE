import { useEngine, useTr } from './context';
import { NumberField, Select } from './ui/controls';
import type { Artboard } from '../core/document/types';
import type { DocSession } from '../app/session';
import { SIZE_PRESETS, fromPx, toPx } from '../core/document/units';
import { applyArtboardPreset, matchPreset, orientationOf, setArtboardOrientation, updateArtboard, type Orientation } from '../app/ops/document';

/**
 * Artboard options shared by the Properties panel (nothing selected) and the
 * Artboard tool's option bar: name, position, size preset, orientation and
 * size, in the document's units. Every change is one undo step.
 */
export function ArtboardFields({ s, ab, layout }: { s: DocSession; ab: Artboard; layout: 'panel' | 'bar' }) {
  const engine = useEngine();
  const t = useTr();
  const units = s.doc.units;
  const U = (px: number) => fromPx(px, units, s.doc.ppi);
  const P = (v: number) => toPx(v, units, s.doc.ppi);
  const g = (f: () => void) => engine.guard(f);
  const preset = matchPreset(s.doc, ab) ?? 'custom';
  const o = orientationOf(ab);
  const w = layout === 'bar' ? 96 : 120;
  const name = (
    <label className="field">
      <span className="field-label">{t('label.name')}</span>
      <input value={ab.name} onChange={(e) => g(() => updateArtboard(engine, ab.id, { name: e.target.value }))} data-testid="artboard-name" />
    </label>
  );
  const position = (
    <>
      <NumberField label="X" value={U(ab.x)} unit={units} onChange={(v) => g(() => updateArtboard(engine, ab.id, { x: P(v) }))} width={w} testId="artboard-x" />
      <NumberField label="Y" value={U(ab.y)} unit={units} onChange={(v) => g(() => updateArtboard(engine, ab.id, { y: P(v) }))} width={w} testId="artboard-y" />
    </>
  );
  const presetSel = (
    <Select
      label={t('props.preset')}
      value={preset}
      onChange={(v) => v !== 'custom' && g(() => applyArtboardPreset(engine, ab.id, v))}
      options={[{ value: 'custom', label: t('props.preset.custom') }, ...SIZE_PRESETS.map((p) => ({ value: p.id, label: p.label }))]}
      testId="artboard-preset"
    />
  );
  const orient = (
    <div className="seg" role="group" aria-label={t('props.orientation')}>
      {(['portrait', 'landscape'] as Orientation[]).map((k) => (
        <button key={k} type="button" className={o === k ? 'active' : ''} aria-pressed={o === k} onClick={() => g(() => setArtboardOrientation(engine, ab.id, k))} data-testid={`artboard-${k}`}>
          {t(`props.${k}`)}
        </button>
      ))}
    </div>
  );
  const size = (
    <>
      <NumberField label="W" value={U(ab.width)} min={0.01} unit={units} onChange={(v) => g(() => updateArtboard(engine, ab.id, { width: Math.max(1, Math.round(P(v))) }))} width={w} testId="artboard-w" />
      <NumberField label="H" value={U(ab.height)} min={0.01} unit={units} onChange={(v) => g(() => updateArtboard(engine, ab.id, { height: Math.max(1, Math.round(P(v))) }))} width={w} testId="artboard-h" />
    </>
  );
  if (layout === 'bar')
    return (
      <>
        {name}
        {position}
        {presetSel}
        {orient}
        {size}
      </>
    );
  return (
    <>
      {name}
      <div className="row">{position}</div>
      <div className="row">
        {presetSel}
        {orient}
      </div>
      <div className="row">{size}</div>
    </>
  );
}
