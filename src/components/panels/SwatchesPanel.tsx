import { useEffect, useState } from 'react';
import { useEngine, useSession, useTr } from '../context';
import { Check, IconButton, Row, Slider } from '../ui/controls';
import { Icon } from '../ui/Icon';
import { ColorPicker, swatchStyle } from '../ColorPicker';
import { addSwatch, applySwatch, deleteSwatch, linkedTint, selectSwatchUsers, setSwatchTint, swatchUsers, tintedColor, updateSwatch } from '../../app/ops/swatches';
import type { ID, Swatch } from '../../core/document/types';

/**
 * Swatches (Illustrator: Window ▸ Swatches). Click a swatch to paint the
 * selected paths' fill with it (it also becomes the chosen swatch, edited
 * below); global swatches carry a corner mark, and editing their colour
 * recolours every object painted from them. When the selection is painted
 * from a global swatch, a Tint slider sets how much of the swatch it uses
 * (mixed with white; Illustrator: the Color panel's T slider).
 */
export function SwatchesPanel() {
  const engine = useEngine();
  const t = useTr();
  const s = useSession();
  const [chosen, setChosen] = useState<ID | null>(null);
  if (!s) return null;
  const g = (f: () => void) => engine.guard(f);
  const sw = s.doc.swatches.find((x) => x.id === chosen) ?? null;
  return (
    <div className="swatches-panel" data-testid="swatches-panel">
      <div className="swatches" role="group" aria-label={t('panel.swatches')}>
        {s.doc.swatches.map((x, i) => (
          <button
            key={x.id}
            type="button"
            className={`swatch${x.global ? ' global' : ''}${x.id === chosen ? ' chosen' : ''}`}
            style={swatchStyle(x.color)}
            title={x.global ? t('swatch.globalName', x.name) : x.name}
            aria-label={x.global ? t('swatch.globalName', x.name) : x.name}
            aria-pressed={x.id === chosen}
            data-testid={`swatch-${i}`}
            onClick={() => {
              setChosen(x.id);
              g(() => void applySwatch(engine, x.id, 'fill'));
            }}
          />
        ))}
        <button type="button" className="swatch add" aria-label={t('swatch.add')} title={t('swatch.add')} data-testid="swatch-add" onClick={() => engine.state.fill && g(() => setChosen(addSwatch(engine, engine.state.fill!)))}>
          <Icon name="plus" size={12} />
        </button>
      </div>
      <TintSliders />
      {sw ? <SwatchEditor key={sw.id} sw={sw} onDeleted={() => setChosen(null)} /> : <div className="muted small">{t('swatch.hint')}</div>}
    </div>
  );
}

/** tint sliders for the selection's fill and stroke, shown when the first selected path linked to a global swatch is */
function TintSliders() {
  const engine = useEngine();
  const t = useTr();
  const s = useSession()!;
  const rows = (['fill', 'stroke'] as const).flatMap((target) => {
    const id = engine.editableSelection().find((n) => linkedTint(s.doc, n, target));
    const l = id ? linkedTint(s.doc, id, target) : null;
    return l ? [{ target, ...l }] : [];
  });
  if (!rows.length) return null;
  return (
    <div className="swatch-tints" data-testid="swatch-tints">
      {rows.map((r) => (
        <div key={r.target} className="swatch-tint" data-testid={`swatch-tint-${r.target}-row`}>
          <span className="swatch tiny" style={swatchStyle(tintedColor(r.swatch.color, r.tint))} aria-hidden="true" />
          <Slider
            label={t(r.target === 'fill' ? 'swatch.tintFill' : 'swatch.tintStroke', r.swatch.name)}
            value={r.tint}
            min={0}
            max={100}
            unit="%"
            testId={`swatch-tint-${r.target}`}
            onChange={(v) => engine.guard(() => void setSwatchTint(engine, r.target, v))}
          />
        </div>
      ))}
    </div>
  );
}

function SwatchEditor({ sw, onDeleted }: { sw: Swatch; onDeleted: () => void }) {
  const engine = useEngine();
  const t = useTr();
  const s = useSession()!;
  const [name, setName] = useState(sw.name);
  useEffect(() => setName(sw.name), [sw.name]);
  const g = (f: () => void) => engine.guard(f);
  const users = swatchUsers(s.doc, sw.id).length;
  const commitName = () => g(() => updateSwatch(engine, sw.id, { name }));
  return (
    <div className="swatch-editor" data-testid="swatch-editor">
      <label className="field">
        <span className="field-label">{t('label.name')}</span>
        <input
          value={name}
          data-testid="swatch-name"
          onChange={(e) => setName(e.target.value)}
          onBlur={commitName}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
            else if (e.key === 'Escape') {
              setName(sw.name);
              requestAnimationFrame(() => (document.activeElement as HTMLElement | null)?.blur());
            }
          }}
        />
      </label>
      <Check label={t('swatch.global')} title={t('swatch.globalHint')} checked={!!sw.global} onChange={(v) => g(() => updateSwatch(engine, sw.id, { global: v }))} testId="swatch-global" />
      <ColorPicker value={sw.color} onChange={(c) => g(() => updateSwatch(engine, sw.id, { color: c }))} />
      {sw.global && <div className="muted small" data-testid="swatch-users">{t('swatch.users', String(users))}</div>}
      <Row>
        <button type="button" className="btn small" data-testid="swatch-apply-stroke" onClick={() => g(() => void applySwatch(engine, sw.id, 'stroke'))}>
          {t('swatch.applyStroke')}
        </button>
        {sw.global && (
          <button type="button" className="btn small" data-testid="swatch-select-users" disabled={!users} onClick={() => g(() => void selectSwatchUsers(engine, sw.id))}>
            {t('swatch.selectUsers')}
          </button>
        )}
        <IconButton
          icon="trash"
          small
          label={t('swatch.delete')}
          testId="swatch-delete"
          onClick={() =>
            g(() => {
              deleteSwatch(engine, sw.id);
              onDeleted();
            })
          }
        />
      </Row>
    </div>
  );
}
