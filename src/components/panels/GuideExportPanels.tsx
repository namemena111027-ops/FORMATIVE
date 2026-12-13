import { useState } from 'react';
import { useEditor, useEngine, useSession, useTr } from '../context';
import { Check, Row, Select } from '../ui/controls';
import { swatchStyle } from '../ColorPicker';
import type { RGBA } from '../../core/document/types';
import { GUIDE_RULES, harmony, shadesAndTints, type GuideRule } from '../../app/ops/colorGuide';
import { setFillPaint, setStrokePatch } from '../../app/ops/vector';
import { applyTextStyle } from '../../app/ops/text';
import { exportForScreens, screenFiles, SCREEN_SCALES, type ScreenFileType } from '../../app/ops/exportScreens';
import { download, zipFiles } from '../../app/ops/io';
import { runCommand } from '../../app/commands';

const hex = (c: RGBA) => `#${[c.r, c.g, c.b].map((x) => Math.round(x).toString(16).padStart(2, '0')).join('')}`;

/**
 * Color Guide: colours that go with the current fill or stroke (whichever the
 * toolbar's proxy edits) by a harmony rule, each with its shades and tints.
 * A click makes the colour current and paints the selected paths / text.
 */
export function ColorGuidePanel() {
  const engine = useEngine();
  const t = useTr();
  const target = useEditor((s) => s.colorTarget);
  const fill = useEditor((s) => s.fill);
  const stroke = useEditor((s) => s.stroke);
  const [rule, setRule] = useState<GuideRule>('complementary');
  const base = (target === 'fill' ? fill : stroke) ?? { r: 0, g: 0, b: 0, a: 1 };
  const pick = (c: RGBA) => {
    engine.setColors(target === 'fill' ? { fill: c } : { stroke: c });
    const s = engine.active();
    if (!s) return;
    const sel = engine.editableSelection();
    if (sel.some((id) => s.doc.nodes[id]?.type === 'path')) engine.guard(() => (target === 'fill' ? setFillPaint(engine, { type: 'solid', color: c }) : setStrokePatch(engine, { paint: { type: 'solid', color: c } })));
    if (target === 'fill' && sel.some((id) => s.doc.nodes[id]?.type === 'text')) applyTextStyle(engine, { color: c });
  };
  const colours = harmony(base, rule);
  const chip = (c: RGBA, key: string, testId?: string) => (
    <button key={key} type="button" className="guide-chip" style={swatchStyle(c)} title={hex(c)} aria-label={`${t('guide.use')} ${hex(c)}`} onClick={() => pick(c)} data-testid={testId} />
  );
  return (
    <div className="color-guide" data-testid="color-guide-panel">
      <Row>
        <span className="guide-base" style={swatchStyle(base)} title={`${t(target === 'fill' ? 'label.fill' : 'label.stroke')} ${hex(base)}`} data-testid="guide-base" />
        <Select ariaLabel={t('guide.rule')} value={rule} options={GUIDE_RULES.map((r) => ({ value: r, label: t(`guide.rule.${r}`) }))} onChange={setRule} testId="guide-rule" />
      </Row>
      <div className="guide-row" role="group" aria-label={t('guide.harmony')}>
        {colours.map((c, i) => chip(c, `h${i}`, `guide-harmony-${i}`))}
      </div>
      <div className="guide-grid" role="group" aria-label={t('guide.variations')}>
        {colours.map((c, i) => (
          <div key={i} className="guide-row">
            {shadesAndTints(c, 3).map((v, k) => chip(v, `v${i}-${k}`, k === 3 ? undefined : `guide-var-${i}-${k}`))}
          </div>
        ))}
      </div>
    </div>
  );
}

const TYPES: ScreenFileType[] = ['png', 'jpeg', 'webp', 'svg', 'pdf'];

/**
 * Asset Export: the artboards to hand off, in one format and scale, exported
 * in the browser and downloaded (several files in one zip). File ▸ Export for
 * Screens has the full set of options (several formats, suffixes, folders).
 */
export function AssetExportPanel() {
  const engine = useEngine();
  const t = useTr();
  const s = useSession();
  useEditor((x) => x.rev);
  const [skip, setSkip] = useState<string[]>([]);
  const [type, setType] = useState<ScreenFileType>('png');
  const [scale, setScale] = useState(1);
  const [busy, setBusy] = useState(false);
  if (!s) return <div className="panel-empty">{t('panel.noDocument')}</div>;
  const ids = s.doc.artboards.map((a) => a.id).filter((id) => !skip.includes(id));
  const vector = type === 'svg' || type === 'pdf';
  const opts = { artboardIds: ids, formats: [{ scale: vector ? 1 : scale, suffix: !vector && scale !== 1 ? `@${scale}x` : '', type }], prefix: '', subfolders: false, transparent: false };
  const planned = screenFiles(s.doc.artboards, opts);
  const run = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const files = await exportForScreens(engine, opts);
      if (files.length > 1) download(await zipFiles(files), `${s.doc.name}-assets.zip`);
      else if (files[0]) download(files[0].blob, files[0].name);
      engine.toast('success', 'toast.exported', files.map((f) => f.name).join(', '));
    } catch (e) {
      engine.toast('error', 'error.exportFailed', t((e as Error).message));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="asset-export" data-testid="asset-export-panel">
      <div className="sub-title">{t('screens.artboards')}</div>
      {s.doc.artboards.map((a, i) => (
        <Check key={a.id} label={`${i + 1}. ${a.name}`} checked={!skip.includes(a.id)} onChange={(v) => setSkip((x) => (v ? x.filter((id) => id !== a.id) : [...x, a.id]))} testId={`asset-ab-${i}`} />
      ))}
      <Row>
        <Select label={t('screens.type')} value={type} options={TYPES.map((x) => ({ value: x, label: x === 'jpeg' ? 'JPG' : x.toUpperCase() }))} onChange={setType} testId="asset-type" />
        {!vector && <Select label={t('screens.scale')} value={String(scale)} options={SCREEN_SCALES.map((x) => ({ value: String(x), label: `${x}x` }))} onChange={(v) => setScale(+v)} testId="asset-scale" />}
      </Row>
      <Row>
        <button type="button" className="btn primary" disabled={busy || !planned.length} onClick={run} data-testid="asset-export-run">
          {busy ? t('action.working') : t('assetExport.run', planned.length)}
        </button>
        <button type="button" className="btn" onClick={() => runCommand(engine, 'file.exportScreens')} data-testid="asset-export-more">
          {t('assetExport.more')}
        </button>
      </Row>
    </div>
  );
}
