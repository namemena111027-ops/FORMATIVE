import { blendPaths, repeatGrid, repeatRadial } from '../../app/ops/generate';
import { makeLive } from '../../app/ops/live';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useEditor, useEngine, useSession, useTr } from '../context';
import { Check, NumberField, Row, Select, Slider, RefPointGrid } from '../ui/controls';
import { Icon } from '../ui/Icon';
import { SIZE_PRESETS, toPx, fromPx } from '../../core/document/units';
import type { Adjustment, Units } from '../../core/document/types';
import { exportDocument, download, zipFiles, type ExportFormat, type ExportOptions } from '../../app/ops/io';
import { imageSize, canvasSize, setBleed, setDocumentProps } from '../../app/ops/document';
import { arrangeArtboards, DEFAULT_ARRANGE, type ArrangeLayout, type ArrangeOptions } from '../../app/ops/arrangeArtboards';
import { addGuides, DEFAULT_GUIDE_LAYOUT, layoutGuidePositions, setGridOptions, type GuideLayout } from '../../app/ops/guides';
import { exportForScreens, screenFiles, SCREEN_PRESETS, SCREEN_SCALES, type ScreenFileType, type ScreenFormat } from '../../app/ops/exportScreens';
import { filterById, defaultParams } from '../../features/filterRegistry';
import { jobs } from '../../app/jobs';
import { paintTarget, activeArtboard } from '../../app/ops/raster';
import { commitPixels } from '../../app/ops/layers';
import { artboardSizeOk, defaultAdjustment } from '../../core/document/factory';
import { AdjustmentControls } from '../panels/AdjustmentControls';
import { offsetPathOp } from '../../app/ops/vector';
import { countMatches, findNext, replaceAll, replaceCurrent, showMatch, type TextMatch } from '../../app/ops/findReplace';
import { plainText } from '../../engine/text/layout';
import { beginTextEdit } from '../../app/ops/text';
import { type DialogOp, type DialogValues, DEFAULT_DIALOG_VALUES, applyMemory, matricesFor, memoryFor, scaleStylesOn, transformTargets } from '../../app/ops/transform';
import { transformWorld } from '../../core/document/styleScale';
import type { Mat } from '../../core/geometry/matrix';
import { worldMatrix } from '../../core/document/tree';
import type { FormativeDocument, ID } from '../../core/document/types';
import { COMMANDS, COMMAND_GROUPS } from '../../app/commands';
import { comboOf, displayShortcut } from '../../app/shortcuts';
import { type ActionId, type KeymapState, PRESETS, addBinding, bindingIndex, cmdAction, effectiveBindings, exportKeymap, importKeymap, isBrowserReserved, isCustomized, isValidCombo, keymapConflicts, removeBinding, resetAction, setPreset, toolAction } from '../../app/keymap';
import { TOOLS } from '../../tools/registry';
import { FORMAT_VERSION } from '../../core/document/types';
import { createCanvas, ctx2d } from '../../engine/render/canvas';
import type { ResampleMethod } from '../../engine/raster/resample';
import { TEMPLATES } from '../../features/templates';
import { maskBlend } from '../../engine/filters/filters';
import { previewMap, QUICK_MASK_PREVIEW } from '../../app/preview';
import { generateVector } from '../../app/ops/generateVector';
import { DEFAULT_TRACE, type TraceOptions } from '../../features/imageTrace';
import { grayToRgba, rgbaToGray } from '../../engine/raster/surface';
import { type GridTrack, type SplitGridOptions, type SplitTarget, gridError, sizeForTotal, splitDoc, splitGridTargets, splitIntoGrid, trackTotal } from '../../app/ops/splitGrid';

function Modal({ title, children, footer, onClose, wide, testId }: { title: string; children: ReactNode; footer?: ReactNode; onClose: () => void; wide?: boolean; testId?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  // mount-only: focus the first field in the body (never the header close button) and restore focus on unmount
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    const first = ref.current?.querySelector<HTMLElement>('.dialog-body input, .dialog-body select, .dialog-body textarea, .dialog-body button, .dialog-foot button.primary');
    first?.focus();
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeRef.current();
    };
    window.addEventListener('keydown', k);
    return () => {
      window.removeEventListener('keydown', k);
      prev?.focus?.();
    };
  }, []);
  return (
    <div className="overlay-backdrop" onPointerDown={onClose}>
      <div ref={ref} className={`dialog${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} onPointerDown={(e) => e.stopPropagation()} data-testid={testId}>
        <header className="dialog-head">
          <h2>{title}</h2>
          <button type="button" className="icon-btn" aria-label="close" onClick={onClose}>
            <Icon name="close" size={14} />
          </button>
        </header>
        {/* focusable so long content (e.g. the shortcut list) can be scrolled from the keyboard */}
        <div className="dialog-body" tabIndex={0}>{children}</div>
        {footer && <footer className="dialog-foot">{footer}</footer>}
      </div>
    </div>
  );
}

function NewDocumentDialog({ close }: { close: () => void }) {
  const engine = useEngine();
  const t = useTr();
  const [name, setName] = useState(() => t('doc.untitled', engine.nextUntitled()));
  const [w, setW] = useState(1920);
  const [h, setH] = useState(1080);
  const [units, setUnits] = useState<Units>('px');
  const [ppi, setPpi] = useState(72);
  const [bg, setBg] = useState<'white' | 'transparent'>('white');
  // the size the document would have in pixels: past the pixel layer limit it cannot be made
  const fits = artboardSizeOk(Math.max(1, toPx(w, units, ppi)), Math.max(1, toPx(h, units, ppi)));
  const create = () => {
    if (!fits) return;
    engine.newDocument({ name, width: w, height: h, units, ppi, background: bg === 'white' ? { r: 255, g: 255, b: 255, a: 1 } : null });
    close();
  };
  return (
    <Modal title={t('cmd.file.new')} onClose={close} testId="dialog-new" footer={<><button type="button" className="btn" onClick={close}>{t('action.cancel')}</button><button type="button" className="btn primary" onClick={create} disabled={!fits} data-testid="create-document">{t('action.create')}</button></>}>
      <div className="preset-grid">
        {SIZE_PRESETS.map((p) => (
          <button key={p.id} type="button" className="preset" onClick={() => { setW(p.width); setH(p.height); setUnits(p.units); setPpi(p.ppi); }}>
            <span className="preset-shape" style={{ aspectRatio: `${p.width} / ${p.height}` }} />
            <span>{p.label}</span>
            <span className="muted">{p.width}×{p.height} {p.units}</span>
          </button>
        ))}
      </div>
      <label className="field">
        <span className="field-label">{t('label.name')}</span>
        <input value={name} onChange={(e) => setName(e.target.value)} data-testid="new-name" />
      </label>
      <Row>
        <NumberField label={t('label.width')} value={w} min={0.01} onChange={setW} unit={units} width={150} testId="new-width" />
        <NumberField label={t('label.height')} value={h} min={0.01} onChange={setH} unit={units} width={150} testId="new-height" />
      </Row>
      <Row>
        {/* sizes keep full precision when the unit changes (the field rounds only for display), so mm → in → mm returns 210, not 210.06 */}
        <Select label={t('props.units')} value={units} onChange={(u) => { setW(fromPx(toPx(w, units, ppi), u, ppi)); setH(fromPx(toPx(h, units, ppi), u, ppi)); setUnits(u); }} options={(['px', 'mm', 'cm', 'pt', 'in'] as const).map((u) => ({ value: u, label: u }))} />
        <NumberField label="PPI" value={ppi} min={1} max={2400} precision={0} onChange={setPpi} width={110} />
        <Select label={t('props.background')} value={bg} onChange={setBg} options={[{ value: 'white', label: t('bg.white') }, { value: 'transparent', label: t('bg.transparent') }]} />
      </Row>
      <div className="muted">{t('new.pixels', Math.round(toPx(w, units, ppi)), Math.round(toPx(h, units, ppi)))}</div>
      {!fits && (
        <p className="error" role="alert" data-testid="new-too-large">
          {t('error.documentTooLarge')}
        </p>
      )}
    </Modal>
  );
}

function ExportDialog({ close }: { close: () => void }) {
  const engine = useEngine();
  const t = useTr();
  const s = useSession();
  const [format, setFormat] = useState<ExportFormat>('png');
  const [target, setTarget] = useState<ExportOptions['target']>('artboard');
  const [scale, setScale] = useState(1);
  const [transparent, setTransparent] = useState(false);
  const [withBleed, setWithBleed] = useState(true);
  const [quality, setQuality] = useState(90);
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<string[]>([]);
  if (!s) return null;
  const run = async () => {
    if (busy) return; // Apply never double-submits (§61)
    setBusy(true);
    try {
      const files = await exportDocument(engine, { format, target, scale, transparent, quality: quality / 100, bleed: withBleed });
      if (files.length > 1) download(await zipFiles(files), `${s.doc.name}-export.zip`);
      else if (files[0]) download(files[0].blob, files[0].name);
      const rep = files.flatMap((f) => f.report);
      setReport(rep);
      engine.toast('success', 'toast.exported', files.map((f) => f.name).join(', '));
      if (!rep.length) close();
    } catch (e) {
      engine.toast('error', 'error.exportFailed', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const raster = format === 'png' || format === 'jpeg' || format === 'webp' || format === 'psd';
  const ab = activeArtboard(s);
  return (
    <Modal title={t('cmd.file.export')} onClose={close} testId="dialog-export" footer={<><button type="button" className="btn" onClick={close}>{t('action.cancel')}</button><button type="button" className="btn primary" disabled={busy} onClick={run} data-testid="do-export">{busy ? t('action.working') : t('action.export')}</button></>}>
      <Row>
        <Select label={t('export.format')} value={format} onChange={setFormat} options={(['png', 'jpeg', 'webp', 'psd', 'svg', 'pdf', 'formative'] as const).map((f) => ({ value: f, label: t(`format.${f}`) }))} testId="export-format" />
        {format !== 'formative' && format !== 'pdf' && <Select label={t('export.target')} value={target} onChange={setTarget} options={[{ value: 'artboard', label: t('export.currentArtboard') }, { value: 'all-artboards', label: t('export.allArtboards') }, { value: 'selection', label: t('export.selection') }]} testId="export-target" />}
        {format === 'pdf' && <Select label={t('export.target')} value={target} onChange={setTarget} options={[{ value: 'artboard', label: t('export.currentArtboard') }, { value: 'all-artboards', label: t('export.allArtboards') }]} />}
      </Row>
      {format === 'pdf' && Object.values(s.doc.bleed).some((v) => v > 0) && <Check label={t('export.bleed')} checked={withBleed} onChange={setWithBleed} testId="export-bleed" />}
      {raster && (
        <>
          <Row>
            <Select label={t('export.scale')} value={String(scale)} onChange={(v) => setScale(Number(v))} options={[0.25, 0.5, 1, 1.5, 2, 3, 4].map((x) => ({ value: String(x), label: `${x}×` }))} testId="export-scale" />
            {ab && <span className="muted">{Math.round(ab.width * scale)} × {Math.round(ab.height * scale)} px · {Math.round(s.doc.ppi * scale)} ppi</span>}
          </Row>
          {format !== 'jpeg' && <Check label={t('export.transparent')} checked={transparent} onChange={setTransparent} testId="export-transparent" />}
          {(format === 'jpeg' || format === 'webp') && <Slider label={t('export.quality')} value={quality} min={1} max={100} onChange={setQuality} unit="%" />}
          {format === 'psd' && <div className="muted">{t('export.psdNote')}</div>}
        </>
      )}
      {format === 'svg' && (
        <>
          <Check label={t('export.transparent')} checked={transparent} onChange={setTransparent} />
          <div className="muted">{t('export.svgNote')}</div>
        </>
      )}
      {format === 'pdf' && <div className="muted">{t('export.pdfNote')}</div>}
      {format === 'formative' && <div className="muted">{t('export.formativeNote')}</div>}
      {report.length > 0 && (
        <div className="report" data-testid="export-report">
          <div className="sub-title">{t('report.compat')}</div>
          <ul>{report.map((r, i) => <li key={i}>{t(r)}</li>)}</ul>
        </div>
      )}
    </Modal>
  );
}

function ImageSizeDialog({ close }: { close: () => void }) {
  const engine = useEngine();
  const t = useTr();
  const s = useSession()!;
  const ab = activeArtboard(s)!;
  const [w, setW] = useState(ab.width);
  const [ppi, setPpi] = useState(s.doc.ppi);
  const [method, setMethod] = useState<ResampleMethod>('bicubic');
  const [resample, setResample] = useState(true);
  const scale = w / ab.width;
  return (
    <Modal title={t('cmd.image.imageSize')} onClose={close} testId="dialog-image-size" footer={<><button type="button" className="btn" onClick={close}>{t('action.cancel')}</button><button type="button" className="btn primary" data-testid="apply-image-size" onClick={() => { engine.guard(() => imageSize(engine, scale, method, resample, ppi)); close(); }}>{t('action.apply')}</button></>}>
      <Check label={t('imageSize.resample')} checked={resample} onChange={setResample} />
      <Row>
        <NumberField label={t('label.width')} value={resample ? w : ab.width} disabled={!resample} min={1} precision={0} unit="px" onChange={setW} width={150} testId="image-size-w" />
        <NumberField label={t('label.height')} value={Math.round((resample ? scale : 1) * ab.height)} disabled={!resample} min={1} precision={0} unit="px" onChange={(v) => setW((v / ab.height) * ab.width)} width={150} />
      </Row>
      <Row>
        <NumberField label="PPI" value={ppi} min={1} max={2400} precision={0} onChange={setPpi} width={110} />
        <Select label={t('imageSize.method')} value={method} onChange={setMethod} options={(['nearest', 'bilinear', 'bicubic', 'lanczos3'] as const).map((m) => ({ value: m, label: t(`resample.${m}`) }))} />
      </Row>
      <div className="muted">{t('imageSize.print', (fromPx(ab.width * (resample ? scale : 1), 'in', ppi)).toFixed(2), (fromPx(ab.height * (resample ? scale : 1), 'in', ppi)).toFixed(2))}</div>
    </Modal>
  );
}

function BlendDialog({ close }: { close: () => void }) {
  const engine = useEngine();
  const t = useTr();
  const [steps, setSteps] = useState(5);
  const [isLive, setLive] = useState(true);
  const apply = () => {
    engine.guard(() => (isLive ? makeLive(engine, { kind: 'blend', steps: Math.round(steps) }) : blendPaths(engine, Math.round(steps))));
    close();
  };
  return (
    <Modal title={t('cmd.object.blend')} onClose={close} testId="dialog-blend" footer={<><button type="button" className="btn" onClick={close}>{t('action.cancel')}</button><button type="button" className="btn primary" data-testid="apply-blend" onClick={apply}>{t('action.apply')}</button></>}>
      <NumberField label={t('blend.steps')} value={steps} min={1} max={200} precision={0} onChange={setSteps} width={150} testId="blend-steps" />
      <Check label={t('generate.live')} checked={isLive} onChange={setLive} testId="blend-live" />
      <div className="muted">{t(isLive ? 'generate.liveNote' : 'generate.expandedNote')}</div>
    </Modal>
  );
}

function RepeatDialog({ close }: { close: () => void }) {
  const engine = useEngine();
  const t = useTr();
  const [mode, setMode] = useState<'grid' | 'radial'>('grid');
  const [cols, setCols] = useState(3);
  const [rows, setRows] = useState(2);
  const [gapX, setGapX] = useState(10);
  const [gapY, setGapY] = useState(10);
  const [count, setCount] = useState(8);
  const [radius, setRadius] = useState(100);
  const [angle, setAngle] = useState(360);
  const [isLive, setLive] = useState(true);
  const apply = () => {
    engine.guard(() => {
      if (isLive) makeLive(engine, mode === 'grid' ? { kind: 'repeatGrid', cols: Math.round(cols), rows: Math.round(rows), gapX, gapY } : { kind: 'repeatRadial', count: Math.round(count), radius, angle });
      else if (mode === 'grid') repeatGrid(engine, Math.round(cols), Math.round(rows), gapX, gapY);
      else repeatRadial(engine, Math.round(count), radius, angle);
    });
    close();
  };
  return (
    <Modal title={t('cmd.object.repeat')} onClose={close} testId="dialog-repeat" footer={<><button type="button" className="btn" onClick={close}>{t('action.cancel')}</button><button type="button" className="btn primary" data-testid="apply-repeat" onClick={apply}>{t('action.apply')}</button></>}>
      <Select label={t('repeat.mode')} value={mode} onChange={setMode} options={[{ value: 'grid', label: t('repeat.grid') }, { value: 'radial', label: t('repeat.radial') }]} testId="repeat-mode" />
      {mode === 'grid' ? (
        <>
          <Row>
            <NumberField label={t('repeat.columns')} value={cols} min={1} max={50} precision={0} onChange={setCols} width={120} testId="repeat-cols" />
            <NumberField label={t('repeat.rows')} value={rows} min={1} max={50} precision={0} onChange={setRows} width={120} testId="repeat-rows" />
          </Row>
          <Row>
            <NumberField label={t('repeat.gapX')} value={gapX} unit="px" onChange={setGapX} width={120} testId="repeat-gapx" />
            <NumberField label={t('repeat.gapY')} value={gapY} unit="px" onChange={setGapY} width={120} testId="repeat-gapy" />
          </Row>
        </>
      ) : (
        <Row>
          <NumberField label={t('repeat.count')} value={count} min={2} max={360} precision={0} onChange={setCount} width={110} testId="repeat-count" />
          <NumberField label={t('repeat.radius')} value={radius} unit="px" onChange={setRadius} width={120} testId="repeat-radius" />
          <NumberField label={t('repeat.angle')} value={angle} min={1} max={360} unit="°" onChange={setAngle} width={110} testId="repeat-angle" />
        </Row>
      )}
      <Check label={t('generate.live')} checked={isLive} onChange={setLive} testId="repeat-live" />
      <div className="muted">{t(isLive ? 'generate.liveNote' : 'generate.expandedNote')}</div>
    </Modal>
  );
}

function CanvasSizeDialog({ close }: { close: () => void }) {
  const engine = useEngine();
  const t = useTr();
  const s = useSession()!;
  const ab = activeArtboard(s)!;
  const [w, setW] = useState(ab.width);
  const [h, setH] = useState(ab.height);
  const [anchor, setAnchor] = useState<[number, number]>([0.5, 0.5]);
  return (
    <Modal title={t('cmd.image.canvasSize')} onClose={close} testId="dialog-canvas-size" footer={<><button type="button" className="btn" onClick={close}>{t('action.cancel')}</button><button type="button" className="btn primary" onClick={() => { engine.guard(() => canvasSize(engine, Math.round(w), Math.round(h), anchor)); close(); }} data-testid="apply-canvas-size">{t('action.apply')}</button></>}>
      <Row>
        <NumberField label={t('label.width')} value={w} min={1} precision={0} unit="px" onChange={setW} width={150} testId="canvas-size-w" />
        <NumberField label={t('label.height')} value={h} min={1} precision={0} unit="px" onChange={setH} width={150} testId="canvas-size-h" />
      </Row>
      <Row>
        <span className="muted">{t('canvasSize.anchor')}</span>
        <RefPointGrid label={t('canvasSize.anchor')} value={{ u: anchor[0], v: anchor[1] }} onChange={(r) => setAnchor([r.u, r.v])} pointLabel={(u, v) => t(`transform.ref.${v * 2}${u * 2}`)} testIdPrefix="canvas-anchor" />
      </Row>
    </Modal>
  );
}

/** File ▸ Export ▸ Export for Screens: artboards × formats (scale, suffix, type), prefix, sub-folders; one download (a zip for several files) */
function ExportScreensDialog({ close }: { close: () => void }) {
  const engine = useEngine();
  const t = useTr();
  const s = useSession();
  const [ids, setIds] = useState<string[]>(() => s?.doc.artboards.map((a) => a.id) ?? []);
  const [formats, setFormats] = useState<ScreenFormat[]>([{ scale: 1, suffix: '', type: 'png' }]);
  const [prefix, setPrefix] = useState('');
  const [subfolders, setSubfolders] = useState(false);
  const [transparent, setTransparent] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!s) return null;
  const opts = { artboardIds: ids, formats, prefix, subfolders, transparent };
  const planned = screenFiles(s.doc.artboards, opts);
  const setRow = (i: number, p: Partial<ScreenFormat>) => setFormats((fs) => fs.map((f, k) => (k === i ? { ...f, ...p } : f)));
  const run = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const files = await exportForScreens(engine, opts);
      if (files.length > 1) download(await zipFiles(files), `${s.doc.name}-screens.zip`);
      else if (files[0]) download(files[0].blob, files[0].name);
      engine.toast('success', 'toast.exported', files.map((f) => f.name).join(', '));
      close();
    } catch (e) {
      engine.toast('error', 'error.exportFailed', t((e as Error).message));
    } finally {
      setBusy(false);
    }
  };
  const all = ids.length === s.doc.artboards.length;
  return (
    <Modal title={t('cmd.file.exportScreens')} onClose={close} testId="dialog-export-screens" footer={<><button type="button" className="btn" onClick={close}>{t('action.cancel')}</button><button type="button" className="btn primary" disabled={busy || !planned.length} onClick={run} data-testid="screens-export">{busy ? t('action.working') : t('action.export')}</button></>}>
      <div className="sub-title">{t('screens.artboards')}</div>
      <Check label={t('screens.all')} checked={all} onChange={(v) => setIds(v ? s.doc.artboards.map((a) => a.id) : [])} testId="screens-all" />
      <div className="screens-artboards">
        {s.doc.artboards.map((a, i) => (
          <Check key={a.id} label={`${i + 1}. ${a.name}`} checked={ids.includes(a.id)} onChange={(v) => setIds((x) => (v ? s.doc.artboards.map((b) => b.id).filter((id) => id === a.id || x.includes(id)) : x.filter((id) => id !== a.id)))} testId={`screens-ab-${i}`} />
        ))}
      </div>
      <Row>
        <div className="sub-title">{t('screens.formats')}</div>
        <Select ariaLabel={t('screens.preset')} value={'' as string} onChange={(v) => v && setFormats(SCREEN_PRESETS[v as 'ios' | 'android'].map((f) => ({ ...f })))} options={[{ value: '', label: t('screens.preset') }, { value: 'ios', label: 'iOS' }, { value: 'android', label: 'Android' }]} testId="screens-preset" />
      </Row>
      {formats.map((f, i) => (
        <Row key={i}>
          <Select ariaLabel={t('screens.scale')} value={String(f.scale)} onChange={(v) => setRow(i, { scale: Number(v) })} options={SCREEN_SCALES.map((x) => ({ value: String(x), label: `${x}x` }))} testId={`screens-scale-${i}`} />
          <input aria-label={t('screens.suffix')} placeholder={t('screens.suffix')} value={f.suffix} onChange={(e) => setRow(i, { suffix: e.target.value })} style={{ width: 110 }} data-testid={`screens-suffix-${i}`} />
          <Select ariaLabel={t('screens.type')} value={f.type} onChange={(v: ScreenFileType) => setRow(i, { type: v })} options={(['png', 'jpeg', 'webp', 'svg', 'pdf'] as const).map((x) => ({ value: x, label: t(`format.${x}`) }))} testId={`screens-type-${i}`} />
          <button type="button" className="btn" disabled={formats.length < 2} onClick={() => setFormats((fs) => fs.filter((_, k) => k !== i))} title={t('screens.remove')} aria-label={t('screens.remove')} data-testid={`screens-remove-${i}`}>✕</button>
        </Row>
      ))}
      <button type="button" className="btn" onClick={() => setFormats((fs) => [...fs, { scale: 2, suffix: '@2x', type: 'png' }])} data-testid="screens-add">{t('screens.add')}</button>
      <label className="field">
        <span className="field-label">{t('screens.prefix')}</span>
        <input value={prefix} onChange={(e) => setPrefix(e.target.value)} data-testid="screens-prefix" />
      </label>
      <Check label={t('screens.subfolders')} checked={subfolders} onChange={setSubfolders} testId="screens-subfolders" />
      <Check label={t('export.transparent')} checked={transparent} onChange={setTransparent} testId="screens-transparent" />
      <div className="muted" data-testid="screens-summary">{t('screens.files', String(planned.length))}{planned.length ? `: ${planned.slice(0, 4).map((p) => p.path).join(', ')}${planned.length > 4 ? '…' : ''}` : ''}</div>
    </Modal>
  );
}

/** Object ▸ Artboards ▸ Rearrange: layout, columns or rows, spacing, right to left, move artwork (one undo step on OK) */
function ArrangeArtboardsDialog({ close }: { close: () => void }) {
  const engine = useEngine();
  const t = useTr();
  const [o, setO] = useState<ArrangeOptions>(DEFAULT_ARRANGE);
  const set = (p: Partial<ArrangeOptions>) => setO((x) => ({ ...x, ...p }));
  const grid = o.layout === 'gridByRow' || o.layout === 'gridByCol';
  const apply = () => {
    engine.guard(() => arrangeArtboards(engine, o));
    close();
  };
  return (
    <Modal title={t('cmd.object.artboard.arrange')} onClose={close} testId="dialog-arrange-artboards" footer={<><button type="button" className="btn" onClick={close}>{t('action.cancel')}</button><button type="button" className="btn primary" onClick={apply} data-testid="arrange-ok">{t('action.ok')}</button></>}>
      <Select label={t('arrange.layout')} value={o.layout} onChange={(v: ArrangeLayout) => set({ layout: v })} options={(['gridByRow', 'gridByCol', 'row', 'column'] as const).map((v) => ({ value: v, label: t(`arrange.${v}`) }))} testId="arrange-layout" />
      <Row>
        {grid && <NumberField label={t(o.layout === 'gridByRow' ? 'arrange.columns' : 'arrange.rows')} value={o.count} min={1} max={100} precision={0} onChange={(v) => set({ count: v })} width={120} testId="arrange-count" />}
        <NumberField label={t('arrange.spacing')} value={o.spacing} min={0} max={10000} unit="px" onChange={(v) => set({ spacing: v })} width={120} testId="arrange-spacing" />
      </Row>
      <Check label={t('arrange.rtl')} checked={o.rtl} onChange={(v) => set({ rtl: v })} testId="arrange-rtl" />
      <Check label={t('arrange.moveArtwork')} checked={o.moveArtwork} onChange={(v) => set({ moveArtwork: v })} testId="arrange-move" />
    </Modal>
  );
}

/**
 * View ▸ Guides ▸ New Guides (Photoshop: New Guide, New Guide Layout): one
 * guide at a position, or a layout of guides on the active artboard. Values
 * are in the document's units; positions are measured like the rulers (from
 * the document origin), a layout from the artboard's edges.
 */
let lastGuideLayout: GuideLayout | null = null;
/** View ▸ Grid Options: gridline spacing (document units) and subdivisions, saved with the document */
function GridOptionsDialog({ close }: { close: () => void }) {
  const engine = useEngine();
  const t = useTr();
  const s = useSession()!;
  const units = s.doc.units;
  const [size, setSize] = useState(() => fromPx(s.doc.grid.size, units, s.doc.ppi));
  const [sub, setSub] = useState(s.doc.grid.subdivisions);
  const [show, setShow] = useState(true);
  const [snap, setSnap] = useState(() => engine.state.view.snap.grid || !engine.state.view.grid);
  const apply = () => {
    let ok = false;
    engine.guard(() => {
      setGridOptions(engine, toPx(size, units, s.doc.ppi), sub);
      engine.store.set((st) => ({ view: { ...st.view, grid: show, snap: { ...st.view.snap, grid: snap } } }));
      ok = true;
    });
    if (ok) close();
  };
  const px = toPx(size, units, s.doc.ppi) / Math.max(1, sub);
  return (
    <Modal
      title={t('cmd.view.gridOptions').replace(/…$/, '')}
      onClose={close}
      testId="dialog-grid-options"
      footer={<><button type="button" className="btn" onClick={close}>{t('action.cancel')}</button><button type="button" className="btn primary" onClick={apply} data-testid="grid-ok">{t('action.ok')}</button></>}
    >
      <Row>
        <NumberField label={t('grid.every')} value={size} min={0.01} unit={units} precision={3} onChange={setSize} width={130} testId="grid-size" />
        <NumberField label={t('grid.subdivisions')} value={sub} min={1} max={100} precision={0} onChange={(v) => setSub(Math.round(v))} width={110} testId="grid-subdivisions" />
      </Row>
      <p className="muted small" data-testid="grid-step">{t('grid.step', `${+fromPx(px, units, s.doc.ppi).toFixed(3)} ${units}`)}</p>
      <Check label={t('cmd.view.grid')} checked={show} onChange={setShow} testId="grid-show" />
      <Check label={t('props.snap.grid')} checked={snap} onChange={setSnap} testId="grid-snap" />
    </Modal>
  );
}

function NewGuidesDialog({ close }: { close: () => void }) {
  const engine = useEngine();
  const t = useTr();
  const s = useSession()!;
  const units = s.doc.units;
  const U = (px: number) => fromPx(px, units, s.doc.ppi);
  const P = (v: number) => toPx(v, units, s.doc.ppi);
  const ab = activeArtboard(s);
  const [kind, setKind] = useState<'single' | 'layout'>('single');
  const [axis, setAxis] = useState<'x' | 'y'>('x');
  const [pos, setPos] = useState(() => U(axis === 'x' ? ab.x + ab.width / 2 : ab.y + ab.height / 2));
  const [l, setL] = useState<GuideLayout>(() => lastGuideLayout ?? DEFAULT_GUIDE_LAYOUT);
  const [clear, setClear] = useState(false);
  const setM = (p: Partial<GuideLayout['margin']>) => setL((x) => ({ ...x, margin: { ...x.margin, ...p } }));
  // a layout in px from the fields in document units
  const layoutPx = (): GuideLayout => ({ columns: l.columns, rows: l.rows, columnGutter: P(l.columnGutter), rowGutter: P(l.rowGutter), margin: { top: P(l.margin.top), right: P(l.margin.right), bottom: P(l.margin.bottom), left: P(l.margin.left) } });
  let summary = '';
  let error: string | null = null;
  try {
    if (kind === 'layout') {
      const r = layoutGuidePositions(ab, layoutPx());
      summary = t('guides.layoutSummary', String(r.x.length), String(r.y.length));
    }
  } catch (e) {
    error = t((e as Error).message);
  }
  const apply = () => {
    let ok = false;
    engine.guard(() => {
      if (kind === 'single') addGuides(engine, [{ axis, position: P(pos) }], clear);
      else {
        const r = layoutGuidePositions(ab, layoutPx());
        addGuides(engine, [...r.x.map((position) => ({ axis: 'x' as const, position })), ...r.y.map((position) => ({ axis: 'y' as const, position }))], clear);
        lastGuideLayout = l;
      }
      // new guides are shown
      if (!engine.state.view.guides) engine.store.set((st) => ({ view: { ...st.view, guides: true } }));
      ok = true;
    });
    if (ok) close();
  };
  const unit = units;
  return (
    <Modal
      title={t('cmd.view.newGuides')}
      onClose={close}
      testId="dialog-new-guides"
      footer={<><button type="button" className="btn" onClick={close}>{t('action.cancel')}</button><button type="button" className="btn primary" onClick={apply} disabled={!!error} data-testid="guides-ok">{t('action.ok')}</button></>}
    >
      <Select label={t('guides.kind')} value={kind} onChange={(v: 'single' | 'layout') => setKind(v)} options={[{ value: 'single', label: t('guides.single') }, { value: 'layout', label: t('guides.layout') }]} testId="guides-kind" />
      {kind === 'single' ? (
        <Row>
          <Select label={t('guides.orientation')} value={axis} onChange={(v: 'x' | 'y') => setAxis(v)} options={[{ value: 'x', label: t('guides.vertical') }, { value: 'y', label: t('guides.horizontal') }]} testId="guides-axis" />
          <NumberField label={t(axis === 'x' ? 'guides.positionX' : 'guides.positionY')} value={pos} unit={unit} precision={3} onChange={setPos} width={130} testId="guides-position" />
        </Row>
      ) : (
        <>
          <p className="muted small" data-testid="guides-artboard">{t('guides.onArtboard', ab.name)}</p>
          <Row>
            <NumberField label={t('guides.columns')} value={l.columns} min={0} max={100} precision={0} onChange={(columns) => setL((x) => ({ ...x, columns }))} width={110} testId="guides-columns" />
            <NumberField label={t('guides.gutter')} value={l.columnGutter} min={0} unit={unit} precision={3} onChange={(columnGutter) => setL((x) => ({ ...x, columnGutter }))} width={110} testId="guides-column-gutter" />
          </Row>
          <Row>
            <NumberField label={t('guides.rows')} value={l.rows} min={0} max={100} precision={0} onChange={(rows) => setL((x) => ({ ...x, rows }))} width={110} testId="guides-rows" />
            <NumberField label={t('guides.gutter')} value={l.rowGutter} min={0} unit={unit} precision={3} onChange={(rowGutter) => setL((x) => ({ ...x, rowGutter }))} width={110} testId="guides-row-gutter" />
          </Row>
          <Row>
            <NumberField label={t('guides.marginTop')} value={l.margin.top} min={0} unit={unit} precision={3} onChange={(top) => setM({ top })} width={100} testId="guides-margin-top" />
            <NumberField label={t('guides.marginLeft')} value={l.margin.left} min={0} unit={unit} precision={3} onChange={(left) => setM({ left })} width={100} testId="guides-margin-left" />
          </Row>
          <Row>
            <NumberField label={t('guides.marginBottom')} value={l.margin.bottom} min={0} unit={unit} precision={3} onChange={(bottom) => setM({ bottom })} width={100} testId="guides-margin-bottom" />
            <NumberField label={t('guides.marginRight')} value={l.margin.right} min={0} unit={unit} precision={3} onChange={(right) => setM({ right })} width={100} testId="guides-margin-right" />
          </Row>
          {!error && <p className="muted small" data-testid="guides-summary">{summary}</p>}
        </>
      )}
      <Check label={t('guides.clear')} checked={clear} onChange={setClear} testId="guides-clear" />
      {error && <p className="error" role="alert" data-testid="guides-error">{error}</p>}
    </Modal>
  );
}

/**
 * Filter / adjustment dialog with live preview (§61): preview runs in a
 * worker on a copy and is shown via a render override — the document is not
 * modified until Apply; Cancel restores nothing because nothing changed.
 */
function PixelOpDialog({ close, filterId, adjustmentKind }: { close: () => void; filterId?: string; adjustmentKind?: Adjustment['kind'] }) {
  const engine = useEngine();
  const t = useTr();
  const s = useSession()!;
  const f = filterId ? filterById(filterId) : undefined;
  const [params, setParams] = useState<Record<string, number | boolean | string>>(() => (f ? defaultParams(f) : {}));
  const [adj, setAdj] = useState<Adjustment>(() => defaultAdjustment(adjustmentKind ?? 'invert'));
  const [preview, setPreview] = useState(true);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const result = useRef<{ data: Uint8ClampedArray; rasterId: string } | null>(null);
  const target = useMemo(() => {
    try {
      return paintTarget(s);
    } catch {
      return null;
    }
  }, [s]);
  // the Quick Mask is filtered as a gray image; a layer mask is not (yet)
  const qm = !!target?.quickMask;
  const onMask = !!target?.isMask && !qm;
  const rasterId = qm ? QUICK_MASK_PREVIEW : target && target.node.type === 'raster' && !onMask ? target.node.rasterId : '';
  const clearPreview = () => {
    engine.ui.requestRender();
    previewMap.delete(rasterId);
  };
  useEffect(() => {
    if (!target || !rasterId) return;
    const src = grayToRgba(target.surface.toBuffer());
    // the result of the previous values is no longer what Apply would commit
    result.current = null;
    setStatus(t('job.running'));
    const h = jobs.run(`dialog:${rasterId}`, src, f ? { filter: f.id, params } : { adjustment: adj });
    let alive = true;
    h.promise
      .then((out) => {
        // stale results (older parameters, closed dialog) are ignored (§81.2)
        if (!alive || !jobs.isLatest(`dialog:${rasterId}`, h.id)) return;
        result.current = { data: qm ? rgbaToGray(out).data : out.data, rasterId };
        setStatus('');
        if (preview) {
          const sel = s.rasterSelection ? (() => {
            const m = new Uint8Array(src.width * src.height);
            const sm = target.surfaceToWorld;
            for (let y = 0; y < src.height; y++) for (let x = 0; x < src.width; x++) m[y * src.width + x] = s.rasterSelection!.sample(sm[0] * (x + 0.5) + sm[2] * (y + 0.5) + sm[4], sm[1] * (x + 0.5) + sm[3] * (y + 0.5) + sm[5]);
            return m;
          })() : null;
          const shown = sel ? maskBlend(src, out, sel) : out;
          const px = new Uint8ClampedArray(shown.data);
          // the Quick Mask previews as its overlay: masked (dark) areas in translucent red
          if (qm) for (let i = 0; i < px.length; i += 4) {
            const v = px[i];
            px[i] = 255;
            px[i + 1] = px[i + 2] = 0;
            px[i + 3] = (255 - v) * 0.5;
          }
          const c = createCanvas(src.width, src.height);
          ctx2d(c).putImageData(new ImageData(px, src.width, src.height), 0, 0);
          previewMap.set(rasterId, c);
        } else previewMap.delete(rasterId);
        engine.ui.requestRender();
      })
      .catch((e) => {
        if (!(e as { cancelled?: boolean }).cancelled && alive) setStatus((e as Error).message);
      });
    return () => {
      alive = false;
      // new values or a closed dialog: this preview is not needed any more
      h.cancel();
    };
  }, [params, adj, preview]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => clearPreview(), []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!target || !rasterId) {
    return (
      <Modal title={t(f ? f.label : `adjkind.${adjustmentKind}`)} onClose={close}>
        <div className="warn">{t(onMask ? 'error.filterOnMask' : 'error.noPixelLayer')}</div>
      </Modal>
    );
  }
  const apply = () => {
    if (busy || !result.current) return;
    setBusy(true);
    engine.guard(() => commitPixels(engine, f ? 'history.filter' : 'history.adjust', result.current!.data, rasterId));
    clearPreview();
    close();
  };
  return (
    <Modal title={t(f ? f.label : `adjkind.${adjustmentKind}`)} onClose={() => { clearPreview(); close(); }} testId="dialog-pixel-op" footer={<><Check label={t('action.preview')} checked={preview} onChange={setPreview} /><span className="muted">{status}</span><button type="button" className="btn" onClick={() => { clearPreview(); close(); }}>{t('action.cancel')}</button><button type="button" className="btn primary" disabled={busy || !result.current} onClick={apply} data-testid="apply-pixel-op">{t('action.apply')}</button></>}>
      {f?.params.map((p) =>
        p.type === 'number' ? (
          <Slider key={p.key} label={t(`fparam.${p.key}`)} value={Number(params[p.key])} min={p.min!} max={p.max!} step={p.step} precision={(p.step ?? 1) < 1 ? 1 : 0} unit={p.unit} onChange={(v) => setParams({ ...params, [p.key]: v })} testId={`fparam-${p.key}`} />
        ) : p.type === 'boolean' ? (
          <Check key={p.key} label={t(`fparam.${p.key}`)} checked={!!params[p.key]} onChange={(v) => setParams({ ...params, [p.key]: v })} />
        ) : (
          <Select key={p.key} label={t(`fparam.${p.key}`)} value={String(params[p.key])} onChange={(v) => setParams({ ...params, [p.key]: v })} options={(p.options ?? []).map((o) => ({ value: o, label: t(`fparam.${o}`) }))} />
        ),
      )}
      {!f && <AdjustmentControls value={adj} onChange={setAdj} />}
      {s.rasterSelection && <div className="muted">{t('filter.limitedToSelection')}</div>}
    </Modal>
  );
}


function OffsetPathDialog({ close }: { close: () => void }) {
  const engine = useEngine();
  const t = useTr();
  const [d, setD] = useState(10);
  const [join, setJoin] = useState<'miter' | 'round' | 'bevel'>('miter');
  return (
    <Modal title={t('cmd.object.offsetPath')} onClose={close} footer={<><button type="button" className="btn" onClick={close}>{t('action.cancel')}</button><button type="button" className="btn primary" data-testid="apply-offset" onClick={() => { engine.guard(() => offsetPathOp(engine, d, join)); close(); }}>{t('action.apply')}</button></>}>
      <NumberField label={t('offset.distance')} value={d} unit="px" onChange={setD} width={160} testId="offset-distance" />
      <Select label={t('stroke.join')} value={join} onChange={setJoin} options={(['miter', 'round', 'bevel'] as const).map((v) => ({ value: v, label: t(`stroke.join.${v}`) }))} />
    </Modal>
  );
}

/** the last Generate Vector settings (kept while the app runs) */
let lastTrace: TraceOptions = { ...DEFAULT_TRACE };

/**
 * Object ▸ Generate Vector: trace the selected image or pixel layer into
 * filled paths. Computed on this device with a plain algorithm — no model,
 * and nothing is uploaded.
 */
function GenerateVectorDialog({ close }: { close: () => void }) {
  const engine = useEngine();
  const t = useTr();
  const [o, setO] = useState<TraceOptions>(lastTrace);
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<TraceOptions>) => {
    const next = { ...o, ...p };
    lastTrace = next;
    setO(next);
  };
  const apply = () => {
    if (busy) return;
    setBusy(true);
    // let the busy state paint before the trace runs on this thread
    setTimeout(() => {
      engine.guard(() => {
        const r = generateVector(engine, o);
        engine.toast('success', 'toast.generatedVector', t('trace.result', r.paths));
        if (r.truncated) engine.toast('warning', 'trace.truncated');
      });
      close();
    }, 16);
  };
  return (
    <Modal
      title={t('cmd.object.generateVector')}
      onClose={close}
      testId="dialog-generate-vector"
      footer={<><span className="muted">{busy ? t('trace.working') : ''}</span><button type="button" className="btn" onClick={close}>{t('action.cancel')}</button><button type="button" className="btn primary" disabled={busy} onClick={apply} data-testid="apply-generate-vector">{t('action.apply')}</button></>}
    >
      <Select label={t('trace.mode')} value={o.mode} onChange={(v) => set({ mode: v })} options={[{ value: 'color', label: t('trace.mode.color') }, { value: 'bw', label: t('trace.mode.bw') }]} testId="trace-mode" />
      {o.mode === 'bw' ? (
        <NumberField label={t('trace.threshold')} value={o.threshold} min={1} max={255} precision={0} onChange={(v) => set({ threshold: v })} width={180} testId="trace-threshold" />
      ) : (
        <>
          <NumberField label={t('trace.colors')} value={o.colors} min={2} max={16} precision={0} onChange={(v) => set({ colors: v })} width={180} testId="trace-colors" />
          <Check label={t('trace.ignoreWhite')} checked={o.ignoreWhite} onChange={(v) => set({ ignoreWhite: v })} testId="trace-ignore-white" />
        </>
      )}
      <NumberField label={t('trace.tolerance')} value={o.tolerance} min={0.2} max={8} precision={1} step={0.1} unit="px" onChange={(v) => set({ tolerance: v })} width={180} testId="trace-tolerance" />
      <NumberField label={t('trace.minArea')} value={o.minArea} min={0} max={10000} precision={0} unit="px²" onChange={(v) => set({ minArea: v })} width={180} testId="trace-min-area" />
      <p className="muted small">{t('trace.note')}</p>
    </Modal>
  );
}

/** the last Find and Replace fields (kept while the app runs, like Illustrator) */
let lastFind = { find: '', replace: '', matchCase: false, wholeWord: false };

/**
 * Edit ▸ Find and Replace: searches the visible, unlocked text objects from
 * the top layer down. Find Next selects the object with the match and quotes
 * it here; Replace changes the current match, Replace All every match (each
 * one undo step). Done puts the found characters into text editing.
 */
function FindReplaceDialog({ close }: { close: () => void }) {
  const engine = useEngine();
  const t = useTr();
  useEditor((st) => st.rev);
  const [f, setF] = useState(lastFind);
  const [match, setMatch] = useState<TextMatch | null>(null);
  const [status, setStatus] = useState<string>('');
  const set = (patch: Partial<typeof f>) => {
    const next = { ...f, ...patch };
    lastFind = next;
    setF(next);
    if ('find' in patch || 'matchCase' in patch || 'wholeWord' in patch) setMatch(null);
  };
  const s = engine.active();
  const opts = { matchCase: f.matchCase, wholeWord: f.wholeWord };
  const total = s ? countMatches(s.doc, f.find, opts) : 0;
  const node = match && s ? s.doc.nodes[match.nodeId] : undefined;
  const quote = node?.type === 'text' ? plainText(node.runs) : '';
  const find = (from: TextMatch | null) => {
    const sess = engine.active();
    if (!sess) return;
    const m = findNext(sess.doc, f.find, opts, from);
    setMatch(m);
    if (m) {
      showMatch(engine, m);
      setStatus('');
    } else setStatus(t('find.none'));
  };
  const replaceOne = (andFind: boolean) =>
    engine.guard(() => {
      if (!match) return find(null);
      const r = replaceCurrent(engine, match, f.find, f.replace, opts);
      if (!r) return find(match);
      setStatus(t('find.replacedOne'));
      if (andFind) find(r);
      else setMatch(null);
    });
  const all = () =>
    engine.guard(() => {
      const n = replaceAll(engine, f.find, f.replace, opts);
      setMatch(null);
      setStatus(n ? t('find.replacedAll').replace('{n}', String(n)) : t('find.none'));
    });
  const done = () => {
    close();
    // continue in the text with the found characters selected (as after a search in Illustrator)
    const sess = engine.active();
    if (match && sess?.doc.nodes[match.nodeId]?.type === 'text' && !sess.readOnly) {
      beginTextEdit(engine, match.nodeId);
      if (sess.textEdit) sess.textEdit = { ...sess.textEdit, start: match.start, end: match.end };
      sess.touch();
    }
  };
  const can = !!f.find && total > 0;
  return (
    <Modal title={t('cmd.edit.findReplace').replace(/(…|\.\.\.)$/, '')} onClose={close} testId="dialog-find" footer={<>
      <button type="button" className="btn" disabled={!can} onClick={all} data-testid="find-replace-all">{t('find.replaceAll')}</button>
      <button type="button" className="btn" disabled={!can} onClick={() => replaceOne(false)} data-testid="find-replace">{t('find.replace')}</button>
      <button type="button" className="btn" disabled={!can} onClick={() => replaceOne(true)} data-testid="find-replace-next">{t('find.replaceFind')}</button>
      <button type="button" className="btn" disabled={!can} onClick={() => find(match)} data-testid="find-next">{t('find.next')}</button>
      <button type="button" className="btn primary" onClick={done} data-testid="find-done">{t('action.done')}</button>
    </>}>
      <label className="field">
        <span className="field-label">{t('find.find')}</span>
        <input value={f.find} onChange={(e) => set({ find: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter' && can) { e.preventDefault(); find(match); } }} data-testid="find-input" />
      </label>
      <label className="field">
        <span className="field-label">{t('find.replaceWith')}</span>
        <input value={f.replace} onChange={(e) => set({ replace: e.target.value })} data-testid="find-replace-input" />
      </label>
      <Row>
        <Check label={t('find.matchCase')} checked={f.matchCase} onChange={(v) => set({ matchCase: v })} testId="find-match-case" />
        <Check label={t('find.wholeWord')} checked={f.wholeWord} onChange={(v) => set({ wholeWord: v })} testId="find-whole-word" />
      </Row>
      <p className="muted small" role="status" aria-live="polite" data-testid="find-status">
        {f.find ? t('find.count').replace('{n}', String(total)) : ''}
        {status ? ` · ${status}` : ''}
      </p>
      {match && (
        <p className="find-quote small" data-testid="find-quote">
          {quote.slice(Math.max(0, match.start - 24), match.start)}
          <mark>{quote.slice(match.start, match.end)}</mark>
          {quote.slice(match.end, match.end + 24)}
        </p>
      )}
    </Modal>
  );
}

/** values of the last transform dialog (Illustrator remembers them) */
let lastTransformValues: DialogValues | null = null;

/**
 * Object ▸ Transform ▸ Move / Rotate / Reflect / Scale / Shear / Transform Each.
 * Preview applies the change inside an open transaction that Cancel discards;
 * OK and Copy run it as one undo step and remember it for Transform Again.
 */
function TransformDialog({ op, origin, close }: { op: DialogOp; origin: { x: number; y: number } | null; close: () => void }) {
  const engine = useEngine();
  const t = useTr();
  const [v, setV] = useState<DialogValues>(() => lastTransformValues ?? DEFAULT_DIALOG_VALUES());
  const [preview, setPreview] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const base = useRef<{ ids: ID[]; orig: Map<ID, Mat>; doc: FormativeDocument } | null>(null);
  const scaleStrokes = useEditor((st) => st.view.scaleStrokes !== false);
  const scaleStrokesBox = <Check label={t('props.scaleStrokes')} title={t('props.scaleStrokesHint')} checked={scaleStrokes} onChange={(v) => engine.store.set((st) => ({ view: { ...st.view, scaleStrokes: v } }))} testId="tf-scale-strokes" />;
  const previewing = useRef(false);
  const set = (patch: Partial<DialogValues>) => setV((x) => ({ ...x, ...patch }));
  const setEach = (patch: Partial<DialogValues['each']>) => setV((x) => ({ ...x, each: { ...x.each, ...patch } }));
  useEffect(() => {
    const s = engine.active();
    try {
      const ids = transformTargets(engine);
      if (s) base.current = { ids, orig: new Map(ids.map((id) => [id, worldMatrix(s.doc, id)])), doc: s.doc };
      setReady(!!s);
    } catch (e) {
      setErr((e as Error).message);
    }
    return () => {
      const s2 = engine.active();
      if (previewing.current && s2?.inTransaction) s2.cancel();
      previewing.current = false;
    };
  }, [engine]);
  const setAll = (M: Map<ID, Mat> | null) => {
    const s = engine.active();
    const b = base.current;
    if (!s || !b) return;
    // the preview keeps stroke and effect sizes as the result will (Scale Strokes & Effects)
    s.update((doc) => transformWorld(doc, b.doc, b.orig, (id) => M?.get(id) ?? null, scaleStylesOn(engine)));
  };
  // live preview
  useEffect(() => {
    const s = engine.active();
    if (!s || !base.current) return;
    if (!preview) {
      if (previewing.current) s.cancel();
      previewing.current = false;
      return;
    }
    let mem;
    try {
      mem = memoryFor(op, v, origin, false);
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
      return;
    }
    if (!previewing.current) {
      s.begin(mem.label);
      previewing.current = true;
    }
    setAll(null); // measure pivots on the untransformed objects
    setAll(matricesFor(s, base.current.ids, mem));
  }, [preview, v]); // eslint-disable-line react-hooks/exhaustive-deps
  const finish = (copy: boolean) => {
    const s = engine.active();
    if (previewing.current && s?.inTransaction) s.cancel();
    previewing.current = false;
    lastTransformValues = v;
    let ok = false;
    engine.guard(() => {
      applyMemory(engine, memoryFor(op, v, origin, copy));
      ok = true;
    });
    if (ok) close();
  };
  const axisFields = (
    <>
      <Select label={t('transform.axis')} value={v.axis} onChange={(axis) => set({ axis })} testId="tf-axis" options={(['horizontal', 'vertical', 'angle'] as const).map((a) => ({ value: a, label: t(`transform.axis.${a}`) }))} />
      {v.axis === 'angle' && <NumberField label={t('transform.axisAngle')} value={v.axisAngle} unit="°" onChange={(axisAngle) => set({ axisAngle })} width={120} testId="tf-axis-angle" />}
    </>
  );
  let body: ReactNode = null;
  switch (op) {
    case 'move':
      body = (
        <Row>
          <NumberField label={t('transform.horizontal')} value={v.dx} unit="px" onChange={(dx) => set({ dx })} width={130} testId="tf-dx" />
          <NumberField label={t('transform.vertical')} value={v.dy} unit="px" onChange={(dy) => set({ dy })} width={130} testId="tf-dy" />
        </Row>
      );
      break;
    case 'rotate':
      body = <NumberField label={t('transform.angle')} value={v.angle} unit="°" onChange={(angle) => set({ angle })} width={130} testId="tf-angle" />;
      break;
    case 'reflect':
      body = axisFields;
      break;
    case 'scale':
      body = (
        <>
          <Check label={t('transform.uniform')} checked={v.uniform} onChange={(uniform) => set({ uniform })} testId="tf-uniform" />
          {v.uniform ? (
            <NumberField label={t('transform.scale')} value={v.scale} unit="%" onChange={(scale) => set({ scale })} width={130} testId="tf-scale" />
          ) : (
            <Row>
              <NumberField label={t('transform.horizontal')} value={v.scaleX} unit="%" onChange={(scaleX) => set({ scaleX })} width={130} testId="tf-scale-x" />
              <NumberField label={t('transform.vertical')} value={v.scaleY} unit="%" onChange={(scaleY) => set({ scaleY })} width={130} testId="tf-scale-y" />
            </Row>
          )}
          {scaleStrokesBox}
        </>
      );
      break;
    case 'shear':
      body = (
        <>
          <NumberField label={t('transform.shearAngle')} value={v.angle} unit="°" onChange={(angle) => set({ angle })} width={130} testId="tf-angle" />
          {axisFields}
        </>
      );
      break;
    case 'each':
      body = (
        <>
          <Row>
            <NumberField label={t('transform.scaleH')} value={v.each.scaleX} unit="%" onChange={(scaleX) => setEach({ scaleX })} width={130} testId="tf-each-sx" />
            <NumberField label={t('transform.scaleV')} value={v.each.scaleY} unit="%" onChange={(scaleY) => setEach({ scaleY })} width={130} testId="tf-each-sy" />
          </Row>
          <Row>
            <NumberField label={t('transform.moveH')} value={v.each.moveX} unit="px" onChange={(moveX) => setEach({ moveX })} width={130} testId="tf-each-mx" />
            <NumberField label={t('transform.moveV')} value={v.each.moveY} unit="px" onChange={(moveY) => setEach({ moveY })} width={130} testId="tf-each-my" />
          </Row>
          <NumberField label={t('transform.angle')} value={v.each.angle} unit="°" onChange={(angle) => setEach({ angle })} width={130} testId="tf-each-angle" />
          <Row>
            <Check label={t('transform.reflectX')} checked={v.each.reflectX} onChange={(reflectX) => setEach({ reflectX })} testId="tf-each-rx" />
            <Check label={t('transform.reflectY')} checked={v.each.reflectY} onChange={(reflectY) => setEach({ reflectY })} testId="tf-each-ry" />
          </Row>
          {/* Random: each object its own values within the ones above; a new draw each time it is turned on */}
          <Check label={t('transform.random')} title={t('transform.randomHint')} checked={!!v.each.random} onChange={(random) => setEach(random ? { random, seed: (Math.random() * 4294967296) >>> 0 } : { random })} testId="tf-each-random" />
          {scaleStrokesBox}
          <div className="field">
            <span className="field-label">{t('transform.reference')}</span>
            <RefPointGrid label={t('transform.reference')} value={v.each} onChange={setEach} pointLabel={(uu, vv) => t(`transform.ref.${vv * 2}${uu * 2}`)} testIdPrefix="tf-ref" />
          </div>
        </>
      );
      break;
  }
  return (
    <Modal
      title={t(op === 'each' ? 'cmd.object.transformEach' : `cmd.object.transform.${op}`)}
      onClose={close}
      testId="dialog-transform"
      footer={
        <>
          <button type="button" className="btn" onClick={close}>{t('action.cancel')}</button>
          <button type="button" className="btn" onClick={() => finish(true)} disabled={!ready} data-testid="tf-copy">{t('transform.copy')}</button>
          <button type="button" className="btn primary" onClick={() => finish(false)} disabled={!ready} data-testid="tf-ok">{t('action.ok')}</button>
        </>
      }
    >
      {body}
      <p className="muted">{t(op === 'move' ? 'transform.note.move' : op === 'each' ? 'transform.note.each' : origin ? 'transform.note.origin' : 'transform.note.centre')}{op === 'rotate' || op === 'shear' ? ` ${t('transform.note.clockwise')}` : ''}</p>
      <Check label={t('transform.preview')} checked={preview} onChange={setPreview} testId="tf-preview" />
      {err && <p className="error" role="alert" data-testid="tf-error">{t(err)}</p>}
    </Modal>
  );
}

function AboutDialog({ close }: { close: () => void }) {
  const t = useTr();
  const sha = typeof __COMMIT_SHA__ !== 'undefined' ? __COMMIT_SHA__ : 'dev';
  return (
    <Modal title={t('cmd.help.about')} onClose={close} testId="dialog-about">
      <div className="about">
        <div className="brand big"><Icon name="formative" size={28} /> FORMATIVE</div>
        <p>{t('about.tagline')}</p>
        <table className="kv">
          <tbody>
            <tr><th>{t('about.version')}</th><td data-testid="about-version">{typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'dev'}</td></tr>
            <tr><th>Commit</th><td data-testid="about-commit"><code>{sha.slice(0, 12)}</code></td></tr>
            <tr><th>{t('about.buildDate')}</th><td>{typeof __BUILD_DATE__ !== 'undefined' ? __BUILD_DATE__ : '—'}</td></tr>
            <tr><th>{t('about.formatVersion')}</th><td data-testid="about-format">{FORMAT_VERSION}</td></tr>
          </tbody>
        </table>
        <p className="muted">{t('about.privacy')}</p>
        <p className="muted">{t('about.credits')}</p>
      </div>
    </Modal>
  );
}

type KmRow = { action: ActionId; label: string; cat: string };

/** Keyboard Shortcuts (Edit menu, Ctrl/⌘+Alt+Shift+K): presets, search, rebind, remove, reset, conflicts, import/export. */
function ShortcutsDialog({ close }: { close: () => void }) {
  const engine = useEngine();
  const t = useTr();
  const km = useEditor((s) => s.keymap);
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('all');
  const [recording, setRecording] = useState<ActionId | null>(null);
  const [pending, setPending] = useState<{ action: ActionId; combo: string; others: ActionId[] } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const bindings = useMemo(() => effectiveBindings(km), [km]);
  const index = useMemo(() => bindingIndex(bindings), [bindings]);
  const conflicts = useMemo(() => keymapConflicts(bindings), [bindings]);
  const setKm = (k: KeymapState) => engine.store.set({ keymap: k });
  const labelOf = (a: ActionId) => (a.startsWith('tool:') ? t(`tool.${a.slice(5)}`) : t(`cmd.${a.slice(4)}`));
  const rows: KmRow[] = useMemo(
    () => [
      ...TOOLS.map((x) => ({ action: toolAction(x.meta.id), label: t(`tool.${x.meta.id}`), cat: 'tools' })),
      ...COMMANDS.map((c) => ({ action: cmdAction(c.id), label: t(`cmd.${c.id}`), cat: c.menu as string })),
    ],
    [t],
  );
  const needle = q.trim().toLowerCase();
  const shown = rows.filter(
    (r) =>
      (cat === 'all' || r.cat === cat || (cat === 'custom' && isCustomized(km, r.action)) || (cat === 'conflicts' && conflicts.some((c) => c.actions.includes(r.action)))) &&
      (!needle || r.label.toLowerCase().includes(needle) || r.action.toLowerCase().includes(needle) || (bindings[r.action] ?? []).some((k) => displayShortcut(k).toLowerCase().includes(needle) || k.toLowerCase().includes(needle))),
  );

  // recording: the next key combination is captured before any other handler sees it
  useEffect(() => {
    if (!recording) return;
    const k = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.isComposing || e.keyCode === 229) return;
      if (['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Fn'].includes(e.key)) return;
      if (e.key === 'Escape') {
        setRecording(null);
        return;
      }
      const combo = comboOf(e);
      if (!isValidCombo(combo)) {
        setMsg(`shortcut.invalidKey:${displayShortcut(combo)}`);
        return;
      }
      const others = (index.get(combo) ?? []).filter((a) => a !== recording);
      setRecording(null);
      if (others.length) setPending({ action: recording, combo, others });
      else {
        setKm(addBinding(km, recording, combo, false));
        setMsg(isBrowserReserved(combo) ? `shortcut.browserReserved:${displayShortcut(combo)}` : null);
      }
    };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  });

  const exportFile = () => download(new Blob([exportKeymap(km)], { type: 'application/json' }), 'formative-shortcuts.json');
  const importFile = async (f: File | undefined) => {
    if (!f) return;
    try {
      const { keymap, dropped } = importKeymap(await f.text());
      setKm(keymap);
      setMsg(dropped.length ? `shortcut.importDropped:${dropped.length}` : 'shortcut.imported');
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'error.keymapInvalid');
    }
  };
  const cats = ['all', 'tools', ...COMMAND_GROUPS, 'custom', 'conflicts'];

  return (
    <Modal
      title={t('cmd.edit.keyboardShortcuts')}
      onClose={close}
      wide
      testId="dialog-shortcuts"
      footer={
        <>
          <button type="button" className="btn" onClick={() => setKm(setPreset(km, km.preset))} disabled={!Object.keys(km.overrides).length} data-testid="km-reset-all">{t('shortcut.resetAll')}</button>
          <button type="button" className="btn" onClick={exportFile} data-testid="km-export">{t('shortcut.export')}</button>
          <button type="button" className="btn" onClick={() => fileRef.current?.click()}>{t('shortcut.import')}</button>
          <input ref={fileRef} type="file" accept="application/json,.json" hidden data-testid="km-import" onChange={(e) => { void importFile(e.target.files?.[0]); e.target.value = ''; }} />
          <button type="button" className="btn primary" onClick={close}>{t('action.close')}</button>
        </>
      }
    >
      <Row>
        <Select label={t('shortcut.preset')} value={km.preset} onChange={(v) => setKm(setPreset(km, v))} options={PRESETS.map((p) => ({ value: p, label: t(`shortcut.preset.${p}`) }))} testId="km-preset" />
        <label className="field">
          <span className="field-label">{t('shortcut.search')}</span>
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('shortcut.searchHint')} data-testid="km-search" style={{ width: 200 }} />
        </label>
        <Select label={t('shortcut.category')} value={cat} onChange={setCat} options={cats.map((c) => ({ value: c, label: c === 'all' ? t('shortcut.cat.all') : c === 'tools' ? t('label.tools') : c === 'custom' ? t('shortcut.cat.custom') : c === 'conflicts' ? t('shortcut.cat.conflicts') : t(`menu.${c}`) }))} testId="km-category" />
      </Row>
      <p className="muted">{t(`shortcut.presetNote.${km.preset}`)}</p>
      {conflicts.length > 0 && (
        <div className="warn" data-testid="km-conflicts">
          {t('shortcut.conflicts')}: {conflicts.map((c) => `${displayShortcut(c.combo)} → ${c.actions.map(labelOf).join(' / ')}`).join('; ')}
        </div>
      )}
      {msg && <div className="banner" role="status" data-testid="km-message">{t(msg)}</div>}
      {pending && (
        <div className="banner warn" role="alert" data-testid="km-pending">
          {t('shortcut.inUse', `${displayShortcut(pending.combo)} → ${pending.others.map(labelOf).join(' / ')}`)}
          <button type="button" className="btn small primary" data-testid="km-replace" onClick={() => { setKm(addBinding(km, pending.action, pending.combo, true)); setPending(null); }}>{t('shortcut.replace')}</button>
          <button type="button" className="btn small" data-testid="km-cancel" onClick={() => setPending(null)}>{t('action.cancel')}</button>
        </div>
      )}
      <div className="km-table" role="table" aria-label={t('cmd.edit.keyboardShortcuts')}>
        {shown.map((r) => {
          const keys = bindings[r.action] ?? [];
          return (
            <div key={r.action} className={`km-row${isCustomized(km, r.action) ? ' custom' : ''}`} role="row" data-testid={`km-row-${r.action}`}>
              <span className="km-label" role="cell">{r.label}</span>
              <span className="km-cat muted" role="cell">{r.cat === 'tools' ? t('label.tools') : t(`menu.${r.cat}`)}</span>
              <span className="km-keys" role="cell">
                {keys.map((k) => (
                  <span key={k} className={`km-key${(index.get(k)?.length ?? 0) > 1 ? ' conflict' : ''}`} title={isBrowserReserved(k) ? t('shortcut.browserReserved', displayShortcut(k)) : undefined}>
                    <kbd>{displayShortcut(k)}</kbd>
                    {isBrowserReserved(k) && <span aria-hidden="true">⚠</span>}
                    <button type="button" className="icon-btn" aria-label={t('shortcut.remove', displayShortcut(k))} data-testid={`km-remove-${r.action}-${k}`} onClick={() => setKm(removeBinding(km, r.action, k))}>×</button>
                  </span>
                ))}
                {recording === r.action ? (
                  <span className="km-recording" data-testid="km-recording">{t('shortcut.pressKeys')}</span>
                ) : (
                  <button type="button" className="btn small" data-testid={`km-add-${r.action}`} onClick={() => { setMsg(null); setPending(null); setRecording(r.action); }}>{t('shortcut.add')}</button>
                )}
                {isCustomized(km, r.action) && (
                  <button type="button" className="btn small" data-testid={`km-reset-${r.action}`} onClick={() => setKm(resetAction(km, r.action))}>{t('shortcut.reset')}</button>
                )}
              </span>
            </div>
          );
        })}
        {!shown.length && <div className="empty">{t('palette.none')}</div>}
      </div>
      <div className="sub-title">{t('shortcut.fixed')}</div>
      <div className="kv-row"><span>{t('shortcut.spacePan')}</span><kbd>Space</kbd></div>
      <div className="kv-row"><span>{t('shortcut.escape')}</span><kbd>Esc</kbd></div>
      <div className="kv-row"><span>{t('shortcut.nudge')}</span><kbd>← → ↑ ↓</kbd></div>
    </Modal>
  );
}

function TemplatesDialog({ close }: { close: () => void }) {
  const engine = useEngine();
  const t = useTr();
  return (
    <Modal title={t('cmd.file.templates')} onClose={close} wide testId="dialog-templates">
      <div className="preset-grid">
        {TEMPLATES.map((tp) => (
          <button key={tp.id} type="button" className="preset template" data-testid={`template-${tp.id}`} onClick={() => { void engine.guardAsync(() => tp.build(engine)); close(); }}>
            <Icon name={tp.icon} size={28} />
            <span>{t(`template.${tp.id}`)}</span>
            <span className="muted">{t(`template.${tp.id}.desc`)}</span>
          </button>
        ))}
      </div>
    </Modal>
  );
}

/** File ▸ Document Setup: units, resolution and bleed (one undo step each), and a way to edit the artboards. */
/** the last values used in Split Into Grid (this session), as in desktop editors */
let lastSplitGrid: { rows: Omit<GridTrack, 'size'>; cols: Omit<GridTrack, 'size'>; addGuides: boolean } | null = null;

/**
 * Object ▸ Path ▸ Split Into Grid: number, cell size, gutter and total for
 * rows and columns (changing one keeps the others consistent), Add Guides
 * and a live preview inside a transaction that Cancel discards.
 */
function SplitGridDialog({ close }: { close: () => void }) {
  const engine = useEngine();
  const t = useTr();
  const s = useSession()!;
  const units = s.doc.units;
  const U = (px: number) => fromPx(px, units, s.doc.ppi);
  const P = (v: number) => toPx(v, units, s.doc.ppi);
  const base = useRef<{ doc: FormativeDocument; targets: SplitTarget[] } | null>(null);
  if (!base.current) base.current = { doc: s.doc, targets: splitGridTargets(engine) };
  const targets = base.current.targets;
  const first = targets[0]?.bounds ?? { x: 0, y: 0, width: 100, height: 100 };
  const gutter0 = (12 * s.doc.ppi) / 72; // 12 pt
  const start = (total: number, prev?: Omit<GridTrack, 'size'>): GridTrack => {
    const count = prev?.count ?? 2;
    const gutter = prev?.gutter ?? gutter0;
    return { count, gutter, size: sizeForTotal(total, count, gutter) };
  };
  const [rows, setRows] = useState<GridTrack>(() => start(first.height, lastSplitGrid?.rows));
  const [cols, setCols] = useState<GridTrack>(() => start(first.width, lastSplitGrid?.cols));
  const [addGuides, setAddGuides] = useState(lastSplitGrid?.addGuides ?? false);
  const [preview, setPreview] = useState(false);
  const previewing = useRef(false);
  const opts: SplitGridOptions = { rows, cols, addGuides };
  const error = !targets.length ? 'splitGrid.errorNothing' : gridError(opts);
  // a track's fields: the number and gutter keep the total; the size or total changes the other
  const track = (tr: GridTrack, set: (v: GridTrack) => void, kind: 'rows' | 'cols') => {
    const total = trackTotal(tr);
    const k = kind === 'rows' ? 'row' : 'col';
    return (
      <fieldset className="split-track" data-testid={`split-${kind}`}>
        <legend>{t(`splitGrid.${kind}`)}</legend>
        <NumberField label={t('splitGrid.number')} value={tr.count} min={1} max={200} precision={0} width={150} onChange={(count) => set({ ...tr, count, size: sizeForTotal(total, count, tr.gutter) })} testId={`split-${k}-count`} />
        <NumberField label={t(kind === 'rows' ? 'splitGrid.height' : 'splitGrid.width')} value={U(tr.size)} unit={units} precision={3} width={150} onChange={(v) => set({ ...tr, size: P(v) })} testId={`split-${k}-size`} />
        <NumberField label={t('splitGrid.gutter')} value={U(tr.gutter)} min={0} unit={units} precision={3} width={150} onChange={(v) => set({ ...tr, gutter: P(v), size: sizeForTotal(total, tr.count, P(v)) })} testId={`split-${k}-gutter`} />
        <NumberField label={t('splitGrid.total')} value={U(total)} unit={units} precision={3} width={150} onChange={(v) => set({ ...tr, size: sizeForTotal(P(v), tr.count, tr.gutter) })} testId={`split-${k}-total`} />
      </fieldset>
    );
  };
  // live preview
  useEffect(() => {
    const b = base.current;
    if (!b) return;
    if (!preview || error) {
      if (previewing.current && s.inTransaction) s.cancel();
      previewing.current = false;
      return;
    }
    if (!previewing.current) {
      s.begin('history.splitGrid');
      previewing.current = true;
    }
    s.update(() => splitDoc(b.doc, b.targets, opts).doc);
  }, [preview, rows, cols, addGuides, error]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(
    () => () => {
      if (previewing.current && s.inTransaction) s.cancel();
      previewing.current = false;
    },
    [s],
  );
  const cancel = () => {
    if (previewing.current && s.inTransaction) s.cancel();
    previewing.current = false;
    close();
  };
  const apply = () => {
    if (previewing.current && s.inTransaction) s.cancel();
    previewing.current = false;
    let ok = false;
    engine.guard(() => {
      splitIntoGrid(engine, opts, targets);
      ok = true;
    });
    if (ok) {
      lastSplitGrid = { rows: { count: rows.count, gutter: rows.gutter }, cols: { count: cols.count, gutter: cols.gutter }, addGuides };
      close();
    }
  };
  return (
    <Modal
      title={t('cmd.object.splitGrid').replace(/…$/, '')}
      onClose={cancel}
      testId="dialog-split-grid"
      footer={
        <>
          <Check label={t('action.preview')} checked={preview} onChange={setPreview} testId="split-preview" />
          <button type="button" className="btn" onClick={cancel}>{t('action.cancel')}</button>
          <button type="button" className="btn primary" onClick={apply} disabled={!!error} data-testid="split-ok">{t('action.ok')}</button>
        </>
      }
    >
      <div className="split-grid">
        {track(rows, setRows, 'rows')}
        {track(cols, setCols, 'cols')}
      </div>
      <Check label={t('splitGrid.addGuides')} checked={addGuides} onChange={setAddGuides} testId="split-add-guides" />
      {targets.length > 1 && <p className="muted small">{t('splitGrid.many', targets.length)}</p>}
      {error && <p className="error" role="alert" data-testid="split-error">{t(error)}</p>}
    </Modal>
  );
}

function DocumentSetupDialog({ close }: { close: () => void }) {
  const engine = useEngine();
  const t = useTr();
  const s = useSession()!;
  const [units, setUnits] = useState<Units>(s.doc.units);
  const [ppi, setPpi] = useState(s.doc.ppi);
  const b0 = s.doc.bleed ?? { top: 0, right: 0, bottom: 0, left: 0 };
  // bleed is kept in px and shown in the units chosen here
  const [bleed, setBleedPx] = useState({ ...b0 });
  const [link, setLink] = useState(b0.top === b0.right && b0.right === b0.bottom && b0.bottom === b0.left);
  const U = (px: number) => fromPx(px, units, ppi);
  const P = (v: number) => toPx(v, units, ppi);
  const side = (k: 'top' | 'right' | 'bottom' | 'left') => (
    <NumberField key={k} label={t(link ? 'props.bleed' : `props.bleed.${k}`)} value={U(bleed[k])} min={0} unit={units} precision={3} width={130} onChange={(v) => setBleedPx((b) => (link ? { top: P(v), right: P(v), bottom: P(v), left: P(v) } : { ...b, [k]: P(v) }))} testId={link ? 'docsetup-bleed' : `docsetup-bleed-${k}`} />
  );
  const apply = () => {
    let ok = false;
    engine.guard(() => {
      if (units !== s.doc.units || ppi !== s.doc.ppi) setDocumentProps(engine, { units, ppi });
      if ((['top', 'right', 'bottom', 'left'] as const).some((k) => bleed[k] !== b0[k])) setBleed(engine, bleed);
      ok = true;
    });
    if (ok) close();
  };
  return (
    <Modal
      title={t('cmd.file.documentSetup').replace(/…$/, '')}
      onClose={close}
      testId="dialog-document-setup"
      footer={<><button type="button" className="btn" onClick={close}>{t('action.cancel')}</button><button type="button" className="btn primary" onClick={apply} data-testid="docsetup-ok">{t('action.ok')}</button></>}
    >
      <Row>
        <Select label={t('props.units')} value={units} onChange={(u: Units) => setUnits(u)} options={(['px', 'mm', 'cm', 'pt', 'in'] as const).map((u) => ({ value: u, label: u }))} testId="docsetup-units" />
        <NumberField label="PPI" value={ppi} min={1} max={2400} precision={0} width={110} onChange={setPpi} testId="docsetup-ppi" />
      </Row>
      <div className="sub-title" title={t('props.bleed.note')}>{t('props.bleed')}</div>
      {link ? <Row>{side('top')}</Row> : (
        <>
          <Row>{side('top')}{side('bottom')}</Row>
          <Row>{side('left')}{side('right')}</Row>
        </>
      )}
      <Check label={t('props.bleed.link')} checked={link} onChange={(on) => { setLink(on); if (on) setBleedPx((b) => ({ top: b.top, right: b.top, bottom: b.top, left: b.top })); }} testId="docsetup-bleed-link" />
      <p className="muted small">{t('props.bleed.note')}</p>
      <Row>
        <button type="button" className="btn small" onClick={() => { close(); engine.setTool('artboard'); }} data-testid="docsetup-edit-artboards">{t('docsetup.editArtboards')}</button>
      </Row>
    </Modal>
  );
}

/** Edit ▸ Preferences: keyboard increment, bounds and scaling options, interface, keyboard shortcuts. */
function PreferencesDialog({ close }: { close: () => void }) {
  const engine = useEngine();
  const t = useTr();
  const st = engine.state;
  const s = engine.active();
  // the increment is typed in the document's units (px without a document)
  const units: Units = s?.doc.units ?? 'px';
  const ppi = s?.doc.ppi ?? 72;
  const [inc, setInc] = useState(() => fromPx(st.view.keyIncrement ?? 1, units, ppi));
  const [previewBounds, setPreviewBounds] = useState(!!st.view.previewBounds);
  const [scaleStrokes, setScaleStrokes] = useState(st.view.scaleStrokes !== false);
  const [theme, setTheme] = useState(st.theme);
  const [lang, setLang] = useState(st.lang);
  const [cols, setCols] = useState<'1' | '2'>(st.toolbarColumns === 1 ? '1' : '2');
  const [preset, setPresetId] = useState(st.keymap.preset);
  const apply = () => {
    const px = toPx(inc, units, ppi);
    engine.store.set((x) => ({
      view: { ...x.view, keyIncrement: px > 0 ? px : 1, previewBounds, scaleStrokes },
      theme,
      lang,
      toolbarColumns: cols === '1' ? 1 : 2,
      keymap: preset === x.keymap.preset ? x.keymap : setPreset(x.keymap, preset),
    }));
    close();
  };
  return (
    <Modal
      title={t('cmd.edit.preferences').replace(/…$/, '')}
      onClose={close}
      testId="dialog-preferences"
      footer={<><button type="button" className="btn" onClick={close}>{t('action.cancel')}</button><button type="button" className="btn primary" onClick={apply} data-testid="prefs-ok">{t('action.ok')}</button></>}
    >
      <div className="sub-title">{t('prefs.general')}</div>
      <NumberField label={t('prefs.keyIncrement')} value={inc} min={0.001} max={10000} precision={3} unit={units} width={240} onChange={setInc} title={t('prefs.keyIncrementHint')} testId="prefs-key-increment" />
      <Check label={t('align.previewBounds')} title={t('align.previewBoundsHint')} checked={previewBounds} onChange={setPreviewBounds} testId="prefs-preview-bounds" />
      <Check label={t('props.scaleStrokes')} title={t('props.scaleStrokesHint')} checked={scaleStrokes} onChange={setScaleStrokes} testId="prefs-scale-strokes" />
      <div className="sub-title">{t('prefs.interface')}</div>
      <Row>
        <Select label={t('menu.brightness')} value={theme} onChange={(v: typeof theme) => setTheme(v)} options={[{ value: 'dark', label: t('cmd.view.brightness.dark') }, { value: 'medium', label: t('cmd.view.brightness.medium') }, { value: 'light', label: t('cmd.view.brightness.light') }, { value: 'system', label: t('prefs.brightnessSystem') }]} testId="prefs-brightness" />
        <Select label={t('prefs.language')} value={lang} onChange={(v: typeof lang) => setLang(v)} options={[{ value: 'zh-TW', label: '繁體中文' }, { value: 'en', label: 'English' }]} testId="prefs-language" />
      </Row>
      <Select label={t('prefs.toolbar')} value={cols} onChange={(v: '1' | '2') => setCols(v)} options={[{ value: '2', label: t('toolbar.twoColumns') }, { value: '1', label: t('toolbar.oneColumn') }]} testId="prefs-toolbar-columns" />
      <div className="sub-title">{t('prefs.keyboard')}</div>
      <Row>
        <Select label={t('shortcut.preset')} value={preset} onChange={(v: typeof preset) => setPresetId(v)} options={PRESETS.map((p) => ({ value: p, label: t(`shortcut.preset.${p}`) }))} testId="prefs-preset" />
        <button type="button" className="btn small" onClick={() => engine.dialog({ kind: 'shortcuts' })} data-testid="prefs-shortcuts">{t('cmd.help.shortcuts')}</button>
      </Row>
      {preset !== st.keymap.preset && Object.keys(st.keymap.overrides).length > 0 && <p className="warn small" role="note">{t('prefs.presetDropsOverrides')}</p>}
    </Modal>
  );
}

export function Dialogs() {
  const engine = useEngine();
  const t = useTr();
  const d = useEditor((s) => s.dialog);
  const close = () => engine.dialog(null);
  const [val, setVal] = useState('');
  // a new prompt starts from its value in the same render (an effect would show an empty field first, and typing
  // in that moment could be merged with the value set afterwards)
  const [promptOf, setPromptOf] = useState<typeof d>(null);
  if (d?.kind === 'prompt' && promptOf !== d) {
    setPromptOf(d);
    setVal(d.value);
  }
  if (!d) return null;
  switch (d.kind) {
    case 'new-document':
      return <NewDocumentDialog close={close} />;
    case 'export':
      return <ExportDialog close={close} />;
    case 'image-size':
      return <ImageSizeDialog close={close} />;
    case 'blend':
      return <BlendDialog close={close} />;
    case 'repeat':
      return <RepeatDialog close={close} />;
    case 'canvas-size':
      return <CanvasSizeDialog close={close} />;
    case 'arrange-artboards':
      return <ArrangeArtboardsDialog close={close} />;
    case 'new-guides':
      return <NewGuidesDialog close={close} />;
    case 'grid-options':
      return <GridOptionsDialog close={close} />;
    case 'document-setup':
      return <DocumentSetupDialog close={close} />;
    case 'split-grid':
      return <SplitGridDialog close={close} />;
    case 'preferences':
      return <PreferencesDialog close={close} />;
    case 'export-screens':
      return <ExportScreensDialog close={close} />;
    case 'filter':
      return <PixelOpDialog close={close} filterId={d.filter} />;
    case 'adjustment':
      return <PixelOpDialog close={close} adjustmentKind={d.adjustment as Adjustment['kind']} />;
    case 'offset-path':
      return <OffsetPathDialog close={close} />;
    case 'generate-vector':
      return <GenerateVectorDialog close={close} />;
    case 'find-replace':
      return <FindReplaceDialog close={close} />;
    case 'transform':
      return <TransformDialog key={d.op} op={d.op} origin={d.origin} close={close} />;
    case 'about':
      return <AboutDialog close={close} />;
    case 'shortcuts':
      return <ShortcutsDialog close={close} />;
    case 'templates':
      return <TemplatesDialog close={close} />;
    case 'report':
      return (
        <Modal title={t(d.title)} onClose={close} testId="dialog-report">
          <ul className="report-list">{d.items.map((x, i) => <li key={i}>{t(x)}</li>)}</ul>
        </Modal>
      );
    case 'confirm':
      return (
        <Modal title={t(d.title)} onClose={close} testId="dialog-confirm" footer={<>
          <button type="button" className="btn" onClick={close}>{t('action.cancel')}</button>
          {d.onAlt && <button type="button" className="btn danger" onClick={() => { close(); d.onAlt!.run(); }} data-testid="confirm-alt">{t(d.onAlt.label)}</button>}
          <button type="button" className={`btn ${d.danger ? 'danger' : 'primary'}`} onClick={() => { close(); d.onConfirm(); }} data-testid="confirm-ok">{t(d.confirmLabel)}</button>
        </>}>
          <p>{t(d.message)}</p>
        </Modal>
      );
    case 'prompt':
      return (
        <Modal title={t(d.title)} onClose={close} footer={<><button type="button" className="btn" onClick={close}>{t('action.cancel')}</button><button type="button" className="btn primary" onClick={() => { close(); d.onSubmit(val); }} data-testid="prompt-ok">{t('action.ok')}</button></>}>
          <label className="field">
            <span className="field-label">{t(d.label)}</span>
            <input value={val} onChange={(e) => setVal(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); close(); d.onSubmit(val); } }} data-testid="prompt-input" />
          </label>
        </Modal>
      );
    default:
      return null;
  }
}
