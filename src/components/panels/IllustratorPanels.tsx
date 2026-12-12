/**
 * Panels a desktop illustration editor keeps separate: Stroke, Gradient,
 * Transparency and Transform. Each reuses the editors that Appearance and
 * Properties already have, on the same selection and with the same undo steps.
 */
import { useEngine, useSession, useTr } from '../context';
import { NumberField, Row, Select, Check } from '../ui/controls';
import { PaintEditor } from './PaintEditor';
import { StrokeEditor, TransformSection } from './Panels';
import type { BlendMode, PathNode } from '../../core/document/types';
import { BLEND_MODES } from '../../core/document/types';
import { setFillPaint, setStrokePatch } from '../../app/ops/vector';
import { setNodeProps } from '../../app/ops/layers';
import { patchOpacityMask } from '../../app/ops/opacityMask';
import { localBounds } from '../../engine/render/bounds';
import { COMMANDS, isEnabled, runCommand } from '../../app/commands';

function selectedPaths(engine: ReturnType<typeof useEngine>): PathNode[] {
  return engine.selectedNodes().filter((n) => n.type === 'path') as PathNode[];
}

/** Stroke: weight first, then cap, corner, limit, align, dashes, profile, brush and arrowheads of the top stroke. */
export function StrokePanel() {
  const engine = useEngine();
  const t = useTr();
  const s = useSession();
  if (!s) return null;
  const n = selectedPaths(engine)[0];
  if (!n) return <div className="empty">{t('appearance.selectPath')}</div>;
  const i = 0;
  const st = n.strokes[i];
  const g = (f: () => void) => engine.guard(f);
  return (
    <div className="stroke-panel" data-testid="stroke-panel">
      <NumberField
        label={t('stroke.weight')}
        value={st ? st.width : 0}
        min={0}
        max={1000}
        unit="px"
        width={150}
        testId="stroke-weight"
        onChange={(v) => g(() => setStrokePatch(engine, st ? { width: v } : { width: v, paint: { type: 'solid', color: engine.state.stroke ?? { r: 0, g: 0, b: 0, a: 1 } } }, i))}
      />
      {st ? <StrokeEditor st={st} i={i} bounds={localBounds(s.doc, n, s.res.measurer)} paint={false} /> : <div className="muted small">{t('stroke.none')}</div>}
    </div>
  );
}

/** Gradient: the top fill's type, stops, midpoints, angle and opacity (a solid fill can be turned into a gradient here). */
export function GradientPanel() {
  const engine = useEngine();
  const t = useTr();
  const s = useSession();
  if (!s) return null;
  const n = selectedPaths(engine)[0];
  if (!n) return <div className="empty">{t('appearance.selectPath')}</div>;
  const paint = n.fills[0]?.paint ?? { type: 'none' as const };
  const g = (f: () => void) => engine.guard(f);
  return (
    <div className="gradient-panel" data-testid="gradient-panel">
      <PaintEditor paint={paint} bounds={localBounds(s.doc, n, s.res.measurer)} onChange={(p, discrete) => g(() => setFillPaint(engine, p, 0, discrete ? null : 'fill'))} />
    </div>
  );
}

const cmd = (id: string) => COMMANDS.find((c) => c.id === id)!;

/** Transparency: blending mode and opacity of the selected objects, and their opacity mask. */
export function TransparencyPanel() {
  const engine = useEngine();
  const t = useTr();
  const s = useSession();
  if (!s) return null;
  const nodes = engine.selectedNodes();
  const n = nodes[0];
  if (!n) return <div className="empty">{t('transparency.select')}</div>;
  const g = (f: () => void) => engine.guard(f);
  const make = isEnabled(engine, cmd('object.opacityMask.make'));
  return (
    <div className="transparency-panel" data-testid="transparency-panel">
      <Row>
        <Select label={t('label.blendMode')} value={n.blendMode} onChange={(v) => g(() => setNodeProps(engine, engine.editableSelection(), { blendMode: v as BlendMode }))} options={BLEND_MODES.map((m) => ({ value: m, label: t(`blend.${m}`) }))} testId="transparency-blend" />
      </Row>
      <NumberField label={t('label.opacity')} value={Math.round(n.opacity * 100)} min={0} max={100} precision={0} unit="%" width={150} onChange={(v) => g(() => setNodeProps(engine, engine.editableSelection(), { opacity: v / 100 }, 'opacity'))} testId="transparency-opacity" />
      <div className="sub-title">{t('menu.opacityMask')}</div>
      {n.opacityMask ? (
        <>
          <Row>
            <Check label={t('mask.opacityClip')} checked={n.opacityMask.clip} onChange={(v) => g(() => patchOpacityMask(engine, { clip: v }))} testId="transparency-clip" />
            <Check label={t('mask.opacityInvert')} checked={n.opacityMask.inverted} onChange={(v) => g(() => patchOpacityMask(engine, { inverted: v }))} testId="transparency-invert" />
          </Row>
          <button type="button" className="btn small" onClick={() => runCommand(engine, 'object.opacityMask.release')} data-testid="transparency-release">{t('cmd.object.opacityMask.release')}</button>
        </>
      ) : (
        <button type="button" className="btn small" disabled={make !== true} title={make !== true ? t(make) : undefined} onClick={() => runCommand(engine, 'object.opacityMask.make')} data-testid="transparency-make">
          {t('cmd.object.opacityMask.make')}
        </button>
      )}
    </div>
  );
}

/** Transform: the same fields as Properties ▸ Transform. */
export function TransformPanel() {
  const engine = useEngine();
  const t = useTr();
  const s = useSession();
  if (!s) return null;
  if (!engine.selectedNodes().length) return <div className="empty">{t('transform.select')}</div>;
  return (
    <div className="props" data-testid="transform-panel">
      <TransformSection />
    </div>
  );
}
