import { useState } from 'react';
import { useEditor, useEngine, useSession, useTr } from '../context';
import { Check, IconButton, NumberField, RefPointGrid, Row, Select, Slider } from '../ui/controls';
import { PaintEditor } from './PaintEditor';
import { AdjustmentControls } from './AdjustmentControls';
import { ColorPicker, swatchStyle } from '../ColorPicker';
import type { AdjustmentNode, Effect, ID, ImageNode, LiveGenerator, PathEffect, PathNode, RasterNode, Stroke, TextNode, Paint, RGBA, PaintBlendMode } from '../../core/document/types';
import { PAINT_BLEND_MODES } from '../../core/document/types';
import { paintStack, type PaintLayer } from '../../core/document/appearance';
import { addPaintEffect, duplicatePaint, movePaintEffect, movePaintLayer, setPaintBlend, updatePaintEffect } from '../../app/ops/appearance';
import { Icon } from '../ui/Icon';
import { addPathEffect, updatePathEffect, movePathEffect, expandAppearance } from '../../app/ops/pathEffects';
import { MAX_TRANSFORM_COPIES, PATH_EFFECT_TYPES, WARP_STYLES, type PathEffectType } from '../../core/geometry/vectorEffects';
import { ARROW_SHAPES } from '../../core/geometry/arrowheads';
import { selectionBounds } from '../../tools/common';
import { setFrame, setFillPaint, setStrokePatch, align, distribute, type AlignTo, pathfinder, pathfinderExtra, dividePathsOp, rotateBy, shearTo, shearOf, refPointOf } from '../../app/ops/vector';
import { updateAdjustment, updateEffect, moveEffect, addEffect, patchLayerMask, deleteLayerMask, applyLayerMask, setNodeProps } from '../../app/ops/layers';
import { updateNode, worldMatrix } from '../../core/document/tree';
import { CORNER_TYPES, rectCornerTypes, rectRadii, shapeToGeometry, type CornerType, type ShapeParams } from '../../core/geometry/shapes';
import { setRectCorner, type RectShape } from '../../app/ops/corners';
import { decompose } from '../../core/geometry/matrix';
import { applyTextStyle, applyParagraph, currentTextStyle, toggleTextOption } from '../../app/ops/text';
import { COMMON_FAMILIES, resolveFamily } from '../../app/ops/fonts';
import { activateArtboard, setBleed, setDocumentProps, updateArtboard } from '../../app/ops/document';
import { ArtboardFields } from '../ArtboardFields';
import { AppearanceSection } from '../ControlBar';
import { fromPx, toPx } from '../../core/document/units';
import { runCommand } from '../../app/commands';
import { patchOpacityMask } from '../../app/ops/opacityMask';
import { newId } from '../../core/document/ids';
import { WIDTH_PROFILES } from '../../app/ops/strokeProfiles';
import { placeSymbol, redefineSymbol, deleteSymbol, renameSymbol } from '../../app/ops/symbols';
import { symbolUsage } from '../../core/document/symbols';
import { localBounds } from '../../engine/render/bounds';
import { setLive } from '../../app/ops/live';
import { liveViewOf } from '../../engine/render/bounds';
import { livePaintRegions, livePaintSources } from '../../core/document/live';

// ── Properties & Transform ─────────────────────────────────────────────────

/** Document bleed (Illustrator: Document Setup ▸ Bleed): four sides, linked by default. */
function BleedFields() {
  const engine = useEngine();
  const t = useTr();
  const s = useSession();
  const b = s?.doc.bleed;
  const [link, setLink] = useState(() => !b || (b.top === b.right && b.right === b.bottom && b.bottom === b.left));
  if (!s || !b) return null;
  const units = s.doc.units;
  const U = (px: number) => fromPx(px, units, s.doc.ppi);
  const P = (v: number) => toPx(v, units, s.doc.ppi);
  const set = (side: 'top' | 'right' | 'bottom' | 'left', v: number) => engine.guard(() => setBleed(engine, link ? { top: P(v), right: P(v), bottom: P(v), left: P(v) } : { [side]: P(v) }));
  const field = (side: 'top' | 'right' | 'bottom' | 'left') => <NumberField key={side} label={t(link ? 'props.bleed' : `props.bleed.${side}`)} value={U(b[side])} min={0} unit={units} onChange={(v) => set(side, v)} width={120} testId={link ? 'bleed-all' : `bleed-${side}`} />;
  const toggleLink = (on: boolean) => {
    setLink(on);
    // linking makes every side the same as the top
    if (on && !(b.top === b.right && b.right === b.bottom && b.bottom === b.left)) engine.guard(() => setBleed(engine, { right: b.top, bottom: b.top, left: b.top }));
  };
  return (
    <>
      <div className="sub-title" title={t('props.bleed.note')}>{t('props.bleed')}</div>
      {link ? (
        <Row>
          {field('top')}
          <Check label={t('props.bleed.link')} checked={link} onChange={toggleLink} testId="bleed-link" />
        </Row>
      ) : (
        <>
          <Row>
            {field('top')}
            {field('bottom')}
          </Row>
          <Row>
            {field('left')}
            {field('right')}
          </Row>
          <Check label={t('props.bleed.link')} checked={link} onChange={toggleLink} testId="bleed-link" />
        </>
      )}
    </>
  );
}

export function PropertiesPanel() {
  const engine = useEngine();
  const t = useTr();
  const s = useSession();
  const tool = useEditor((st) => st.tool);
  if (!s) return <div className="empty">{t('panel.noDocument')}</div>;
  const nodes = engine.selectedNodes();
  const units = s.doc.units;
  const g = (f: () => void) => engine.guard(f);
  if (!nodes.length) {
    const ab = s.doc.artboards.find((a) => a.id === s.artboardId) ?? s.doc.artboards[0];
    // with the Artboard tool, Properties edits the active artboard (as Edit Artboards does in a desktop editor)
    if (tool === 'artboard')
      return (
        <div className="props" data-testid="properties-panel">
          {ab && (
            <>
              <div className="sub-title">{t('props.artboard')}: {ab.name}</div>
              <ArtboardFields s={s} ab={ab} layout="panel" />
              <Row>
                <Check label={t('props.transparentBg')} checked={!ab.background} onChange={(v) => g(() => updateArtboard(engine, ab.id, { background: v ? null : { r: 255, g: 255, b: 255, a: 1 } }))} />
                {ab.background && <input type="color" aria-label={t('props.background')} value={`#${[ab.background.r, ab.background.g, ab.background.b].map((x) => Math.round(x).toString(16).padStart(2, '0')).join('')}`} onChange={(e) => { const h = e.target.value; g(() => updateArtboard(engine, ab.id, { background: { r: parseInt(h.slice(1, 3), 16), g: parseInt(h.slice(3, 5), 16), b: parseInt(h.slice(5, 7), 16), a: 1 } })); }} />}
              </Row>
              <div className="quick-actions">
                <button type="button" className="btn small" onClick={() => runCommand(engine, 'object.artboard.fitArtwork')} data-testid="artboard-fit-artwork">{t('cmd.object.artboard.fitArtwork')}</button>
                <button type="button" className="btn small" onClick={() => runCommand(engine, 'object.artboard.arrange')} data-testid="props-arrange-artboards">{t('cmd.object.artboard.arrange').replace(/…$/, '')}</button>
              </div>
            </>
          )}
          <BleedFields />
          <div className="sub-title">{t('props.quickActions')}</div>
          <div className="quick-actions">
            <button type="button" className="btn small" onClick={() => engine.setTool('select')} data-testid="props-exit-artboards">{t('props.exitArtboards')}</button>
          </div>
        </div>
      );
    const abIndex = Math.max(0, s.doc.artboards.findIndex((a) => a.id === ab?.id));
    const goArtboard = (i: number) => {
      const a = s.doc.artboards[Math.max(0, Math.min(s.doc.artboards.length - 1, i))];
      if (a) g(() => activateArtboard(engine, a.id, true));
    };
    // design mock-up: "No Selection", then Document (units, artboard with ◂ ▸, Edit Artboards) and the view sections
    return (
      <div className="props props-nosel" data-testid="properties-panel">
        <div className="props-none">{t('ctl.noSelection')}</div>
        <section className="props-sec">
          <div className="sub-title">{t('props.document')}</div>
          <label className="props-line">
            <span className="props-lbl">{t('props.unitsLabel')}</span>
            <select className="props-select" value={units} onChange={(e) => g(() => setDocumentProps(engine, { units: e.target.value as typeof units }))} data-testid="props-units">
              {(['px', 'mm', 'cm', 'pt', 'in'] as const).map((u) => (
                <option key={u} value={u}>
                  {t(`unit.${u}`)}
                </option>
              ))}
            </select>
          </label>
          {ab && (
            <div className="props-line">
              <label className="props-lbl" htmlFor="props-artboard">
                {t('props.artboardLabel')}
              </label>
              <select id="props-artboard" className="props-select narrow" value={ab.id} title={ab.name} onChange={(e) => g(() => activateArtboard(engine, e.target.value, true))} data-testid="props-artboard">
                {s.doc.artboards.map((a, i) => (
                  <option key={a.id} value={a.id} title={a.name}>
                    {i + 1}
                  </option>
                ))}
              </select>
              <IconButton icon="chevronLeft" small label={t('status.prevArtboard')} disabled={abIndex === 0} onClick={() => goArtboard(abIndex - 1)} testId="props-ab-prev" />
              <IconButton icon="chevronRight" small label={t('status.nextArtboard')} disabled={abIndex >= s.doc.artboards.length - 1} onClick={() => goArtboard(abIndex + 1)} testId="props-ab-next" />
            </div>
          )}
          <div className="props-line center">
            <button type="button" className="btn small props-wide" onClick={() => engine.setTool('artboard')} data-testid="props-edit-artboards">
              {t('docsetup.editArtboards')}
            </button>
          </div>
        </section>
        <DocumentViewSections />
      </div>
    );
  }
  const single = nodes.length === 1 ? nodes[0] : null;
  return (
    <div className="props" data-testid="properties-panel">
      <TransformSection title />
      <AppearanceSection />
      {single && <NodeSpecific />}
      {single && (single.mask || single.vectorMask || single.opacityMask) && <MaskSection />}
      <SelectionQuickActions />
    </div>
  );
}


/**
 * Transform: reference point, X Y W H, link, angle, shear, flips and Scale
 * Strokes & Effects — in Properties and in the Transform panel.
 */
export function TransformSection({ title }: { title?: boolean }) {
  const engine = useEngine();
  const t = useTr();
  const s = useSession();
  const [lock, setLock] = useState(true);
  const ref = useEditor((st) => st.refPoint);
  const scaleStrokes = useEditor((st) => st.view.scaleStrokes !== false);
  if (!s) return null;
  const nodes = engine.selectedNodes();
  const b = nodes.length ? selectionBounds(s) : null;
  const units = s.doc.units;
  const U = (px: number) => fromPx(px, units, s.doc.ppi);
  const P = (v: number) => toPx(v, units, s.doc.ppi);
  const g = (f: () => void) => engine.guard(f);
  const single = nodes.length === 1 ? nodes[0] : null;
  const rot = single ? (decompose(worldMatrix(s.doc, single.id)).rotation * 180) / Math.PI : 0;
  const shear = single ? shearOf(worldMatrix(s.doc, single.id)) : 0;
  const rp = b ? refPointOf(b, ref) : null;
  return (
    <>
      {title && <div className="sub-title">{t('props.transform')} {nodes.length > 1 ? `(${nodes.length})` : single ? `· ${t(`type.${single.type}`)}` : ''}</div>}
      {b && (
        <>
          {/* a fixed grid, so the fields line up and never wrap one by one in a narrow dock:
              reference point (24 px pitch) | X Y | W H link | angle shear */}
          <div className="xf-wrap">
            <div className="xf-grid" data-testid="prop-transform-grid">
              <div className="xf-ref">
                <RefPointGrid compact label={t('props.reference')} value={ref} onChange={(r) => engine.store.set({ refPoint: r })} pointLabel={(u, v) => t(`transform.ref.${v * 2}${u * 2}`)} testIdPrefix="prop-ref" />
              </div>
              <NumberField label="X" value={U(rp!.x)} unit={units} onChange={(v) => g(() => setFrame(engine, { x: P(v) }, false, ref))} testId="prop-x" title={t('props.refX')} />
              <NumberField label="Y" value={U(rp!.y)} unit={units} onChange={(v) => g(() => setFrame(engine, { y: P(v) }, false, ref))} testId="prop-y" title={t('props.refY')} />
              <span />
              <NumberField label="W" value={U(b.width)} unit={units} min={0.001} onChange={(v) => g(() => setFrame(engine, { width: P(v) }, lock, ref))} testId="prop-w" />
              <NumberField label="H" value={U(b.height)} unit={units} min={0.001} onChange={(v) => g(() => setFrame(engine, { height: P(v) }, lock, ref))} testId="prop-h" />
              <IconButton icon="link" small label={t('props.lockAspect')} active={lock} onClick={() => setLock(!lock)} />
              <NumberField label="∠" value={single ? Math.round(rot * 100) / 100 : 0} unit="°" onChange={(v) => g(() => rotateBy(engine, v - rot, ref))} testId="prop-rotation" title={t('props.rotation')} />
              <NumberField label="⧄" value={Math.round(shear * 100) / 100} unit="°" min={-89} max={89} onChange={(v) => g(() => shearTo(engine, v, ref))} testId="prop-shear" title={t('props.shear')} />
            </div>
          </div>
          <Row className="xf-foot">
            <span className="xf-flips">
              <IconButton icon="swap" small label={t('cmd.object.flipH')} onClick={() => runCommand(engine, 'object.flipH')} />
              <IconButton icon="swap" small label={t('cmd.object.flipV')} onClick={() => runCommand(engine, 'object.flipV')} />
            </span>
            <Check label={t('props.scaleStrokes')} title={t('props.scaleStrokesHint')} checked={scaleStrokes} onChange={(v) => engine.store.set((st) => ({ view: { ...st.view, scaleStrokes: v } }))} testId="prop-scale-strokes" />
          </Row>
        </>
      )}
    </>
  );
}

/**
 * Properties with nothing selected, after the document and artboard (as in a
 * desktop illustration editor): rulers and grids, guides, snapping, a few
 * preferences and quick actions. Every control is the same as its View menu
 * command or Preferences field.
 */
function DocumentViewSections() {
  const engine = useEngine();
  const t = useTr();
  const view = useEditor((st) => st.view);
  const s = useSession();
  if (!s) return null;
  const cmd = (id: string) => runCommand(engine, id);
  const setView = (patch: Partial<typeof view>) => engine.store.set((st) => ({ view: { ...st.view, ...patch } }));
  const setSnap = (patch: Partial<typeof view.snap>) => engine.store.set((st) => ({ view: { ...st.view, snap: { ...st.view.snap, ...patch } } }));
  const units = s.doc.units;
  const inc = fromPx(view.keyIncrement ?? 1, units, s.doc.ppi);
  /** an icon on/off button (aria-pressed), named by its tooltip and accessible name */
  const toggle = (icon: string, label: string, on: boolean, onClick: () => void, testId: string) => <IconButton icon={icon} label={label} active={on} onClick={onClick} testId={testId} />;
  const snapIcon = { objects: 'snapObject', guides: 'snapGuide', grid: 'snapGrid', artboards: 'snapArtboard', points: 'snapPoint' } as const;
  return (
    <>
      <section className="props-sec props-row">
        <div className="sub-title">{t('props.rulersGrids')}</div>
        <div className="icon-row">
          {toggle('rulers', t('cmd.view.rulers'), view.rulers, () => cmd('view.rulers'), 'props-rulers')}
          {toggle('gridShow', t('cmd.view.grid'), view.grid, () => cmd('view.grid'), 'props-grid')}
          {toggle('transparencyGrid', t('cmd.view.transparencyGrid'), !!view.transparencyGrid, () => cmd('view.transparencyGrid'), 'props-transparency-grid')}
        </div>
      </section>
      <section className="props-sec props-row">
        <div className="sub-title">{t('props.guides')}</div>
        <div className="icon-row">
          {toggle('guidesShow', t('cmd.view.guides'), view.guides, () => cmd('view.guides'), 'props-guides')}
          {toggle('guidesLock', t('cmd.view.lockGuides'), view.guidesLocked, () => cmd('view.lockGuides'), 'props-lock-guides')}
          {toggle('snapSmart', t('cmd.view.snap'), view.snap.enabled, () => setSnap({ enabled: !view.snap.enabled }), 'props-snap')}
        </div>
      </section>
      <section className="props-sec props-row">
        <div className="sub-title">{t('props.snapOptions')}</div>
        <div className="icon-row">
          {(['points', 'grid', 'objects'] as const).map((k) => (
            <span key={k} className="icon-row-item">
              {toggle(snapIcon[k], t(`props.snap.${k}`), view.snap[k], () => setSnap({ [k]: !view.snap[k] }), `props-snap-${k}`)}
            </span>
          ))}
        </div>
      </section>
      <section className="props-sec">
        <div className="sub-title">{t('prefs.title')}</div>
        <div className="props-line">
          <NumberField label={t('prefs.keyIncrementLabel')} title={t('prefs.keyIncrementHint')} value={inc} min={0.001} max={10000} precision={4} unit={units} width={190} onChange={(v) => setView({ keyIncrement: Math.max(0.001, toPx(v, units, s.doc.ppi)) })} testId="props-key-increment" />
        </div>
        <Check label={t('align.previewBounds')} title={t('align.previewBoundsHint')} checked={!!view.previewBounds} onChange={(v) => setView({ previewBounds: v })} testId="props-preview-bounds" />
        <Check label={t('props.scaleCorners')} title={t('props.scaleCornersHint')} checked={view.scaleCorners !== false} onChange={(v) => setView({ scaleCorners: v })} testId="props-scale-corners" />
        <Check label={t('props.scaleStrokes')} title={t('props.scaleStrokesHint')} checked={view.scaleStrokes !== false} onChange={(v) => setView({ scaleStrokes: v })} testId="props-scale-strokes-pref" />
      </section>
      <section className="props-sec">
        <div className="sub-title">{t('props.quickActions')}</div>
        <div className="quick-actions two">
          <button type="button" className="btn small" onClick={() => cmd('file.documentSetup')} data-testid="props-doc-setup">{t('ctl.docSetup')}</button>
          <button type="button" className="btn small" onClick={() => cmd('edit.preferences')} data-testid="props-preferences">{t('ctl.preferences')}</button>
          <button type="button" className="btn small full" onClick={() => cmd('object.generateVector')} data-testid="props-generate-vector">{t('cmd.object.generateVector')}</button>
        </div>
      </section>
    </>
  );
}

/** Quick Actions for what is selected: the most used commands for that kind of object (each also in the menus). */
function SelectionQuickActions() {
  const engine = useEngine();
  const t = useTr();
  const nodes = engine.selectedNodes();
  const s = engine.active();
  if (!s || !nodes.length) return null;
  const actions: string[] = [];
  const paths = nodes.filter((n) => n.type === 'path') as PathNode[];
  if (nodes.length > 1) actions.push('object.group');
  if (nodes.length === 1 && nodes[0].type === 'group') actions.push('object.ungroup', 'object.isolate');
  if (paths.length) actions.push('object.offsetPath');
  if (paths.some((p) => p.shape)) actions.push('object.expandShape');
  if (paths.length) actions.push('object.splitGrid');
  if (paths.length > 1) actions.push('object.compound');
  if (nodes.some((n) => n.type === 'text')) actions.push('type.outlines');
  actions.push('object.front', 'object.back');
  return (
    <>
      <div className="sub-title">{t('props.quickActions')}</div>
      <div className="quick-actions" data-testid="props-quick-actions">
        {actions.map((id) => (
          <button key={id} type="button" className="btn small" onClick={() => runCommand(engine, id)} data-testid={`qa-${id}`}>
            {t(`cmd.${id}`).replace(/…$/, '')}
          </button>
        ))}
      </div>
    </>
  );
}

/**
 * A live rectangle's corners (Illustrator: Properties ▸ Rectangle): a radius
 * and a type for each corner, laid out as the corners are. Linked (the
 * default when the corners are alike), a change goes to all four.
 */
function RectCorners({ id, sh }: { id: ID; sh: RectShape }) {
  const engine = useEngine();
  const t = useTr();
  const radii = rectRadii(sh);
  const types = rectCornerTypes(sh);
  const [linked, setLinked] = useState(() => radii.every((r) => r === radii[0]) && types.every((x) => x === types[0]));
  const set = (i: number, patch: { radius?: number; type?: CornerType }) => engine.guard(() => setRectCorner(engine, id, linked ? null : i, patch));
  const typeOpts = CORNER_TYPES.map((v) => ({ value: v, label: t(`corner.${v}`) }));
  return (
    <>
      <Row>
        <span className="field-label">{t('props.corners')}</span>
        <IconButton icon="link" small active={linked} label={t('props.linkCorners')} testId="prop-corners-link" onClick={() => setLinked(!linked)} />
      </Row>
      <div className="corner-grid">
        {[0, 1, 3, 2].map((i) => (
          <div key={i} className="corner-cell">
            <Select ariaLabel={`${t(`corner.at${i}`)}: ${t('props.cornerType')}`} value={types[i]} options={typeOpts} onChange={(v) => set(i, { type: v })} testId={`prop-ctype-${i}`} />
            <NumberField value={radii[i]} min={0} onChange={(v) => set(i, { radius: v })} width={46} testId={`prop-radius-${i}`} title={t(`corner.at${i}`)} ariaLabel={`${t(`corner.at${i}`)}: ${t('opt.radius')}`} />
          </div>
        ))}
      </div>
    </>
  );
}

function NodeSpecific() {
  const engine = useEngine();
  const t = useTr();
  const s = useSession()!;
  const n = engine.selectedNodes()[0];
  const g = (f: () => void) => engine.guard(f);
  if (n.type === 'path' && n.shape) {
    const sh = n.shape;
    const setShape = (patch: Partial<ShapeParams>) =>
      g(() => {
        const next = { ...sh, ...patch } as ShapeParams;
        s.execute('history.shapeParams', (d) => updateNode<PathNode>(d, n.id, { shape: next, geometry: shapeToGeometry(next) }), `shape:${n.id}`);
      });
    return (
      <>
        <div className="sub-title">{t('props.liveShape')}: {t(`shape.${sh.kind}`)}</div>
        {sh.kind === 'rect' && <RectCorners key={n.id} id={n.id} sh={sh} />}
        {sh.kind === 'polygon' && <NumberField label={t('opt.sides')} value={sh.sides} min={3} max={100} precision={0} onChange={(v) => setShape({ sides: v })} width={140} />}
        {sh.kind === 'star' && (
          <Row>
            <NumberField label={t('opt.points')} value={sh.points} min={3} max={100} precision={0} onChange={(v) => setShape({ points: v })} width={110} />
            <NumberField label={t('opt.inner')} value={sh.inner} min={0} onChange={(v) => setShape({ inner: v })} width={110} />
          </Row>
        )}
        {sh.kind === 'spiral' && <NumberField label={t('opt.turns')} value={sh.turns} min={0.25} max={50} step={0.25} onChange={(v) => setShape({ turns: v })} width={140} />}
        {sh.kind === 'arc' && <NumberField label={t('opt.sweep')} value={Math.round((sh.sweep * 180) / Math.PI)} unit="°" onChange={(v) => setShape({ sweep: (v * Math.PI) / 180 })} width={140} />}
      </>
    );
  }
  if (n.type === 'group' && n.live) return <LiveSection id={n.id} gen={n.live} />;
  if (n.type === 'image') {
    const im = n as ImageNode;
    const meta = s.doc.assets[im.assetId];
    return (
      <>
        <div className="sub-title">{t('props.image')}</div>
        <div className="muted">{meta?.name} · {im.width}×{im.height}px · {meta?.mime}</div>
        <Check label={t('props.smoothing')} checked={im.smoothing} onChange={(v) => g(() => s.execute('history.layerProps', (d) => updateNode<ImageNode>(d, n.id, { smoothing: v })))} />
        <button type="button" className="btn small" onClick={() => runCommand(engine, 'layer.rasterize')}>{t('cmd.layer.rasterize')}</button>
      </>
    );
  }
  if (n.type === 'raster') {
    const r = n as RasterNode;
    return (
      <>
        <div className="sub-title">{t('props.pixelLayer')}</div>
        <div className="muted">{r.width}×{r.height}px · {Math.round(((s.res.rasters.get(r.rasterId)?.bytes ?? 0) / 1048576) * 10) / 10} MB</div>
        <Check label={t('label.lockAlpha')} checked={r.lockAlpha} onChange={(v) => g(() => s.execute('history.lockAlpha', (d) => updateNode<RasterNode>(d, n.id, { lockAlpha: v })))} />
      </>
    );
  }
  if (n.type === 'adjustment') {
    const a = n as AdjustmentNode;
    return (
      <>
        <div className="sub-title">{t(`adjkind.${a.adjustment.kind}`)}</div>
        <AdjustmentControls value={a.adjustment} onChange={(adj) => g(() => updateAdjustment(engine, a.id, adj))} />
      </>
    );
  }
  if (n.type === 'text') {
    const tx = n as TextNode;
    return (
      <>
        <div className="sub-title">{t('props.text')}</div>
        <Row>
          <Select label={t('props.textMode')} value={tx.mode} onChange={(v) => g(() => s.execute('history.textMode', (d) => updateNode<TextNode>(d, n.id, { mode: v })))} options={[{ value: 'point', label: t('text.point') }, { value: 'area', label: t('text.area') }, ...(tx.path ? [{ value: 'path' as const, label: t('text.path') }] : [])]} />
        </Row>
        {tx.mode === 'area' && (
          <Row>
            <NumberField label="W" value={tx.boxWidth} min={1} onChange={(v) => g(() => s.execute('history.textBox', (d) => updateNode<TextNode>(d, n.id, { boxWidth: v }), `tb:${n.id}`))} width={110} />
            <NumberField label="H" value={tx.boxHeight} min={1} onChange={(v) => g(() => s.execute('history.textBox', (d) => updateNode<TextNode>(d, n.id, { boxHeight: v }), `tb:${n.id}`))} width={110} />
          </Row>
        )}
        {tx.mode === 'path' && <NumberField label={t('text.startOffset')} value={tx.pathStartOffset} onChange={(v) => g(() => s.execute('history.textBox', (d) => updateNode<TextNode>(d, n.id, { pathStartOffset: v }), `tb:${n.id}`))} width={150} />}
      </>
    );
  }
  return null;
}

/** Parameters of a live Repeat / Blend group (VEC-24); every change updates the copies at once. */
function LiveSection({ id, gen }: { id: ID; gen: LiveGenerator }) {
  const engine = useEngine();
  const t = useTr();
  const s = useSession()!;
  const set = (patch: Partial<LiveGenerator>) => engine.guard(() => setLive(engine, id, { ...gen, ...patch } as LiveGenerator));
  const g = s.doc.nodes[id];
  const view = g?.type === 'group' ? liveViewOf(s.doc, g, s.res.measurer) : null;
  return (
    <div data-testid="live-props">
      <div className="sub-title">{t(`live.${gen.kind}`)}</div>
      {gen.kind === 'repeatGrid' && (
        <>
          <Row>
            <NumberField label={t('repeat.columns')} value={gen.cols} min={1} max={100} precision={0} onChange={(v) => set({ cols: Math.round(v) })} width={110} testId="live-cols" />
            <NumberField label={t('repeat.rows')} value={gen.rows} min={1} max={100} precision={0} onChange={(v) => set({ rows: Math.round(v) })} width={110} testId="live-rows" />
          </Row>
          <Row>
            <NumberField label={t('repeat.gapX')} value={gen.gapX} unit="px" onChange={(v) => set({ gapX: v })} width={110} testId="live-gapx" />
            <NumberField label={t('repeat.gapY')} value={gen.gapY} unit="px" onChange={(v) => set({ gapY: v })} width={110} testId="live-gapy" />
          </Row>
        </>
      )}
      {gen.kind === 'repeatRadial' && (
        <Row>
          <NumberField label={t('repeat.count')} value={gen.count} min={2} max={360} precision={0} onChange={(v) => set({ count: Math.round(v) })} width={90} testId="live-count" />
          <NumberField label={t('repeat.radius')} value={gen.radius} unit="px" onChange={(v) => set({ radius: v })} width={100} testId="live-radius" />
          <NumberField label={t('repeat.angle')} value={gen.angle} min={-360} max={360} unit="°" onChange={(v) => set({ angle: v })} width={90} testId="live-angle" />
        </Row>
      )}
      {gen.kind === 'blend' && <NumberField label={t('blend.steps')} value={gen.steps} min={1} max={200} precision={0} onChange={(v) => set({ steps: Math.round(v) })} width={140} testId="live-steps" />}
      {gen.kind === 'livePaint' && (
        <>
          <div className="muted" data-testid="live-paint-count">{t('livePaint.count', view?.generated ?? 0, g?.type === 'group' ? livePaintRegions(id, livePaintSources(s.doc, g))?.length ?? 0 : 0)}</div>
          <button type="button" className="btn small" onClick={() => engine.setTool('livePaint')}>{t('tool.livePaint')}</button>
        </>
      )}
      {view && view.status !== 'ok' && <div className="warn" data-testid="live-status">{t(`live.status.${view.status}`)}</div>}
      <div className="muted">{t(gen.kind === 'livePaint' ? 'livePaint.hint' : 'live.editHint')}</div>
      <Row>
        <button type="button" className="btn small" data-testid="live-expand" onClick={() => runCommand(engine, 'object.live.expand')}>{t('cmd.object.live.expand')}</button>
        <button type="button" className="btn small" data-testid="live-release" onClick={() => runCommand(engine, 'object.live.release')}>{t('cmd.object.live.release')}</button>
      </Row>
    </div>
  );
}

function MaskSection() {
  const engine = useEngine();
  const t = useTr();
  const s = useSession()!;
  const n = engine.selectedNodes()[0];
  const g = (f: () => void) => engine.guard(f);
  return (
    <>
      <div className="sub-title">{t('props.masks')}</div>
      {n.mask && (
        <>
          <Row>
            <Check label={t('mask.enabled')} checked={n.mask.enabled} onChange={(v) => g(() => patchLayerMask(engine, { enabled: v }))} testId="mask-enabled" />
            <Check label={t('mask.inverted')} checked={n.mask.inverted} onChange={(v) => g(() => patchLayerMask(engine, { inverted: v }))} />
          </Row>
          <Row>
            <Check label={t('mask.editMask')} checked={s.maskTarget} onChange={(v) => { s.maskTarget = v; s.touch(); }} testId="mask-target" />
          </Row>
          <Row>
            {n.type === 'raster' && <button type="button" className="btn small" onClick={() => g(() => applyLayerMask(engine))}>{t('cmd.layer.mask.apply')}</button>}
            <button type="button" className="btn small" onClick={() => g(() => deleteLayerMask(engine))}>{t('cmd.layer.mask.delete')}</button>
          </Row>
        </>
      )}
      {n.vectorMask && (
        <Row>
          <Check label={t('mask.vectorEnabled')} checked={n.vectorMask.enabled} onChange={(v) => g(() => s.execute('history.toggleMask', (d) => updateNode(d, n.id, { vectorMask: { ...n.vectorMask!, enabled: v } })))} />
          <button type="button" className="btn small" onClick={() => runCommand(engine, 'object.releaseClip')}>{t('cmd.object.releaseClip')}</button>
        </Row>
      )}
      {n.opacityMask && (
        <>
          <Row>
            <Check label={t('mask.opacityEnabled')} checked={n.opacityMask.enabled} onChange={(v) => g(() => patchOpacityMask(engine, { enabled: v }))} testId="opmask-enabled" />
            <Check label={t('mask.opacityClip')} checked={n.opacityMask.clip} onChange={(v) => g(() => patchOpacityMask(engine, { clip: v }))} testId="opmask-clip" />
            <Check label={t('mask.opacityInvert')} checked={n.opacityMask.inverted} onChange={(v) => g(() => patchOpacityMask(engine, { inverted: v }))} testId="opmask-invert" />
          </Row>
          <Row>
            <button type="button" className="btn small" data-testid="opmask-release" onClick={() => runCommand(engine, 'object.opacityMask.release')}>{t('cmd.object.opacityMask.release')}</button>
          </Row>
        </>
      )}
    </>
  );
}

// ── Appearance: fills & strokes (§6.8-6.9) ─────────────────────────────────

const PROFILES = WIDTH_PROFILES;

/** Stroke ▸ Arrowheads: start and end shape, their scale, swap, and where the tip goes. */
function ArrowheadFields({ st, onPatch, index }: { st: Stroke; onPatch: (p: Partial<Stroke>) => void; index: number }) {
  const t = useTr();
  const shapes = [{ value: 'none' as const, label: t('stroke.arrow.none') }, ...ARROW_SHAPES.map((v) => ({ value: v, label: t(`stroke.arrow.${v}`) }))];
  const shapeField = (which: 'arrowStart' | 'arrowEnd') => {
    const h = st[which];
    return (
      <Select
        label={t(`stroke.${which}`)}
        testId={`stroke-${which}-${index}`}
        value={h?.shape ?? 'none'}
        options={shapes}
        onChange={(v) => onPatch({ [which]: v === 'none' ? null : { shape: v, scale: h?.scale ?? 1 } })}
      />
    );
  };
  const scaleField = (which: 'arrowStart' | 'arrowEnd') => {
    const h = st[which];
    return (
      <NumberField
        label={t(`stroke.${which}Scale`)}
        testId={`stroke-${which}Scale-${index}`}
        value={h ? Math.round(h.scale * 100) : null}
        disabled={!h}
        min={10}
        max={1000}
        precision={0}
        unit="%"
        width={100}
        onChange={(v) => h && onPatch({ [which]: { ...h, scale: v / 100 } })}
      />
    );
  };
  const any = !!(st.arrowStart || st.arrowEnd);
  return (
    <div className="arrowheads" data-testid={`stroke-arrowheads-${index}`}>
      <Row>
        {shapeField('arrowStart')}
        {shapeField('arrowEnd')}
        <IconButton icon="swap" small label={t('stroke.arrowSwap')} testId={`stroke-arrowSwap-${index}`} disabled={!any} onClick={() => onPatch({ arrowStart: st.arrowEnd ?? null, arrowEnd: st.arrowStart ?? null })} />
      </Row>
      {any && (
        <>
          <Row>
            {scaleField('arrowStart')}
            {scaleField('arrowEnd')}
          </Row>
          <Select
            label={t('stroke.arrowPlacement')}
            testId={`stroke-arrowPlacement-${index}`}
            value={st.arrowPlacement ?? 'extend'}
            options={(['extend', 'atEnd'] as const).map((v) => ({ value: v, label: t(`stroke.arrowPlacement.${v}`) }))}
            onChange={(v) => onPatch({ arrowPlacement: v })}
          />
        </>
      )}
    </div>
  );
}

/** Stroke ▸ Brush: Basic (an ordinary stroke) or Calligraphic, with the nib's angle and roundness. */
function BrushFields({ st, onPatch, index }: { st: Stroke; onPatch: (p: Partial<Stroke>, coalesce: string | null) => void; index: number }) {
  const t = useTr();
  const b = st.brush;
  return (
    <div className="brush-fields" data-testid={`stroke-brush-${index}`}>
      <Select
        label={t('stroke.brush')}
        testId={`stroke-brushType-${index}`}
        value={b ? 'calligraphic' : 'basic'}
        options={(['basic', 'calligraphic'] as const).map((v) => ({ value: v, label: t(`stroke.brush.${v}`) }))}
        onChange={(v) => onPatch({ brush: v === 'calligraphic' ? { type: 'calligraphic', angle: b?.angle ?? 45, roundness: b?.roundness ?? 0.3 } : null }, null)}
      />
      {b && (
        <>
          <Row>
            <NumberField label={t('stroke.brushAngle')} testId={`stroke-brushAngle-${index}`} value={b.angle} min={-180} max={180} precision={1} unit="°" width={100} onChange={(v) => onPatch({ brush: { ...b, angle: v } }, 'brush')} />
            <NumberField label={t('stroke.brushRoundness')} testId={`stroke-brushRoundness-${index}`} value={Math.round(b.roundness * 100)} min={1} max={100} precision={0} unit="%" width={100} onChange={(v) => onPatch({ brush: { ...b, roundness: v / 100 } }, 'brush')} />
          </Row>
          <div className="muted small">{t('stroke.brushNote')}</div>
        </>
      )}
    </div>
  );
}

/**
 * Appearance (spec 1.2, format v20): one list of the object's fills and
 * strokes in drawing order — the top row is drawn on top. Rows are reordered
 * by dragging the grip or with Move up / Move down (the keyboard and
 * single-pointer alternative); each row has its own blend mode and vector
 * effects in its editor.
 */
export function AppearancePanel() {
  const engine = useEngine();
  const t = useTr();
  const s = useSession();
  const [open, setOpen] = useState<string | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const [said, setSaid] = useState('');
  if (!s) return null;
  const paths = engine.selectedNodes().filter((n) => n.type === 'path') as PathNode[];
  const n = paths[0];
  if (!n) return <div className="empty">{t('appearance.selectPath')}</div>;
  const lb = localBounds(s.doc, n, s.res.measurer);
  const g = (f: () => void) => engine.guard(f);
  const paintSw = (p: Paint) => (p.type === 'solid' ? swatchStyle(p.color) : p.type === 'none' ? swatchStyle(null) : p.type === 'linear' || p.type === 'radial' ? { background: `linear-gradient(90deg, ${p.stops.map((x) => `rgba(${x.color.r},${x.color.g},${x.color.b},${x.color.a})`).join(',')})` } : {});
  const stack = paintStack(n);
  const indexOf = (l: PaintLayer) => (l.kind === 'fill' ? n.fills.indexOf(l.paint) : n.strokes.indexOf(l.paint));
  const nameOf = (l: PaintLayer) => t(l.kind === 'fill' ? 'appearance.fillItem' : 'appearance.strokeItem', indexOf(l) + 1);
  const move = (from: number, to: number) => {
    if (to < 0 || to >= stack.length || from === to) return;
    const name = nameOf(stack[from]);
    g(() => movePaintLayer(engine, n.id, from, to));
    setSaid(t('appearance.moved', name, to + 1, stack.length));
  };
  const endDrag = () => {
    setDrag(null);
    setOver(null);
  };
  const rows = stack.map((l, k) => ({ l, k })).reverse();
  return (
    <div className="appearance" data-testid="appearance-panel">
      <div className="sub-title" title={t('appearance.dragHint')}>
        {t('appearance.stack')}
        <span className="appearance-add">
          <IconButton icon="plus" small label={t('appearance.addFill')} onClick={() => g(() => s.execute('history.fill', (d) => updateNode<PathNode>(d, n.id, (x) => ({ fills: [...x.fills, { id: newId('f'), paint: { type: 'solid', color: engine.state.fill ?? { r: 128, g: 128, b: 128, a: 1 } }, opacity: 1, enabled: true }] }))))} testId="add-fill" />
          <IconButton icon="plus" small label={t('appearance.addStroke')} onClick={() => g(() => setStrokePatch(engine, { paint: { type: 'solid', color: engine.state.stroke ?? { r: 0, g: 0, b: 0, a: 1 } }, width: engine.state.strokeWidth }, n.strokes.length))} testId="add-stroke" />
        </span>
      </div>
      <ol className="appearance-stack" aria-label={t('appearance.stack')} data-testid="appearance-stack">
        {rows.map(({ l, k }) => {
          const i = indexOf(l);
          const p = l.paint;
          const tag = `${l.kind}-${i}`;
          const fx = p.pathEffects ?? [];
          const summary = [p.blendMode && p.blendMode !== 'normal' ? t(`blend.${p.blendMode}`) : '', ...fx.filter((e) => e.enabled).map((e) => t(`cmd.effect.vector.${e.type}`))].filter(Boolean).join(' · ');
          return (
            <li
              key={`${l.kind}:${p.id}`}
              className={`appearance-item${drag !== null && over === k && drag !== k ? ' drop-target' : ''}${drag === k ? ' dragging' : ''}`}
              aria-label={nameOf(l)}
              data-testid={`appearance-${tag}`}
              data-stack-index={k}
              onDragOver={(e) => {
                if (drag === null) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                if (over !== k) setOver(k);
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (drag !== null) move(drag, k);
                endDrag();
              }}
            >
              <Row>
                <span
                  className="drag-grip"
                  draggable
                  title={t('appearance.dragHint')}
                  data-testid={`appearance-grip-${tag}`}
                  onDragStart={(e) => {
                    e.dataTransfer.setData('text/plain', String(k));
                    e.dataTransfer.effectAllowed = 'move';
                    setDrag(k);
                  }}
                  onDragEnd={endDrag}
                >
                  <Icon name="grip" />
                </span>
                {l.kind === 'fill' ? (
                  <>
                    <input type="checkbox" checked={p.enabled} aria-label={t('label.enabled')} onChange={(e) => g(() => s.execute('history.fill', (d) => updateNode<PathNode>(d, n.id, (x) => ({ fills: x.fills.map((y) => (y.id === p.id ? { ...y, enabled: e.target.checked } : y)) }))))} />
                    <button type="button" className="swatch-btn" style={paintSw(p.paint)} aria-label={t('label.fill')} aria-expanded={open === p.id} title={nameOf(l)} onClick={() => setOpen(open === p.id ? null : p.id)} data-testid={`fill-swatch-${i}`} />
                    <NumberField value={Math.round(p.opacity * 100)} min={0} max={100} precision={0} unit="%" width={70} onChange={(v) => g(() => s.execute('history.fill', (d) => updateNode<PathNode>(d, n.id, (x) => ({ fills: x.fills.map((y) => (y.id === p.id ? { ...y, opacity: v / 100 } : y)) })), 'fillop'))} testId={`fill-opacity-${i}`} />
                  </>
                ) : (
                  <>
                    <input type="checkbox" checked={p.enabled} aria-label={t('label.enabled')} onChange={(e) => g(() => setStrokePatch(engine, { enabled: e.target.checked }, i))} />
                    <button type="button" className="swatch-btn stroke" style={paintSw(p.paint)} aria-label={t('label.stroke')} aria-expanded={open === p.id} title={nameOf(l)} onClick={() => setOpen(open === p.id ? null : p.id)} data-testid={`stroke-swatch-${i}`} />
                    <NumberField value={(p as Stroke).width} min={0} max={10000} unit="px" width={80} onChange={(v) => g(() => setStrokePatch(engine, { width: v }, i))} testId={`stroke-width-${i}`} />
                  </>
                )}
                <IconButton icon="chevronUp" small label={t('appearance.moveUp')} disabled={k === stack.length - 1} onClick={() => move(k, k + 1)} testId={`appearance-up-${tag}`} />
                <IconButton icon="chevronDown" small label={t('appearance.moveDown')} disabled={k === 0} onClick={() => move(k, k - 1)} testId={`appearance-down-${tag}`} />
                <IconButton
                  icon="trash"
                  small
                  label={t('action.delete')}
                  onClick={() => g(() => (l.kind === 'fill' ? s.execute('history.fill', (d) => updateNode<PathNode>(d, n.id, (x) => ({ fills: x.fills.filter((y) => y.id !== p.id) }))) : s.execute('history.stroke', (d) => updateNode<PathNode>(d, n.id, (x) => ({ strokes: x.strokes.filter((y) => y.id !== p.id) })))))}
                />
              </Row>
              {summary && open !== p.id && <div className="appearance-summary muted small">{summary}</div>}
              {open === p.id && l.kind === 'fill' && <PaintEditor paint={p.paint} bounds={lb} onChange={(pp, discrete) => g(() => setFillPaint(engine, pp, i, discrete ? null : 'fill'))} />}
              {open === p.id && l.kind === 'stroke' && <StrokeEditor st={p as Stroke} i={i} bounds={lb} />}
              {open === p.id && <PaintExtras n={n} layer={l} tag={tag} />}
            </li>
          );
        })}
      </ol>
      <div className="sr-only" aria-live="polite">{said}</div>
      <Row>
        <Select label={t('label.fillRule')} value={n.geometry.fillRule} onChange={(v) => g(() => s.execute('history.fillRule', (d) => updateNode<PathNode>(d, n.id, (x) => ({ geometry: { ...x.geometry, fillRule: v } }))))} options={[{ value: 'nonzero', label: t('fillRule.nonzero') }, { value: 'evenodd', label: t('fillRule.evenodd') }]} />
      </Row>
    </div>
  );
}

/** a stroke's own settings (cap, join, alignment, dashes, profile, brush, arrowheads) */
/** One stroke's settings; the Stroke panel leaves out the paint (its colour is in Color and Swatches). */
export function StrokeEditor({ st, i, bounds, paint = true }: { st: Stroke; i: number; bounds: ReturnType<typeof localBounds>; paint?: boolean }) {
  const engine = useEngine();
  const t = useTr();
  const g = (f: () => void) => engine.guard(f);
  return (
    <div className="stroke-editor">
      {paint && <PaintEditor paint={st.paint} bounds={bounds} onChange={(p, discrete) => g(() => setStrokePatch(engine, { paint: p }, i, discrete ? null : 'stroke'))} />}
      <Row>
        <Select label={t('stroke.cap')} value={st.cap} onChange={(v) => g(() => setStrokePatch(engine, { cap: v }, i))} options={(['butt', 'round', 'square'] as const).map((v) => ({ value: v, label: t(`stroke.cap.${v}`) }))} />
        <Select label={t('stroke.join')} value={st.join} onChange={(v) => g(() => setStrokePatch(engine, { join: v }, i))} options={(['miter', 'round', 'bevel'] as const).map((v) => ({ value: v, label: t(`stroke.join.${v}`) }))} />
      </Row>
      <Row>
        <Select label={t('stroke.align')} value={st.align} onChange={(v) => g(() => setStrokePatch(engine, { align: v }, i))} options={(['center', 'inside', 'outside'] as const).map((v) => ({ value: v, label: t(`stroke.align.${v}`) }))} />
        <NumberField label={t('stroke.miter')} value={st.miterLimit} min={1} max={100} onChange={(v) => g(() => setStrokePatch(engine, { miterLimit: v }, i))} width={130} />
      </Row>
      <Row>
        <label className="field">
          <span className="field-label">{t('stroke.dash')}</span>
          <input defaultValue={st.dash.join(' ')} placeholder="4 2" data-testid={`stroke-dash-${i}`} onBlur={(e) => g(() => setStrokePatch(engine, { dash: e.target.value.split(/[\s,]+/).map(Number).filter((x) => Number.isFinite(x) && x >= 0) }, i))} />
        </label>
        {/* the offset does not apply to dashes fitted to corners and ends */}
        {st.dashAlign !== 'corners' && <NumberField label={t('stroke.dashOffset')} value={st.dashOffset} onChange={(v) => g(() => setStrokePatch(engine, { dashOffset: v }, i))} width={130} testId={`stroke-dashOffset-${i}`} />}
      </Row>
      {st.dash.length > 0 && (
        <Select
          label={t('stroke.dashAlign')}
          value={st.dashAlign ?? 'exact'}
          onChange={(v) => g(() => setStrokePatch(engine, { dashAlign: v }, i, null))}
          options={(['exact', 'corners'] as const).map((v) => ({ value: v, label: t(`stroke.dashAlign.${v}`) }))}
          testId={`stroke-dashAlign-${i}`}
        />
      )}
      {(() => {
        // a profile made with the Width tool matches no preset: it shows as Custom until a preset is chosen
        const preset = Object.keys(PROFILES).find((k) => JSON.stringify(PROFILES[k]) === JSON.stringify(st.widthProfile)) ?? 'custom';
        const keys = preset === 'custom' ? [...Object.keys(PROFILES), 'custom'] : Object.keys(PROFILES);
        return <Select label={t('stroke.profile')} value={preset} onChange={(v) => v !== 'custom' && g(() => setStrokePatch(engine, { widthProfile: PROFILES[v] }, i))} options={keys.map((k) => ({ value: k, label: t(`stroke.profile.${k}`) }))} />;
      })()}
      <BrushFields st={st} onPatch={(patch, coalesce) => g(() => setStrokePatch(engine, patch, i, coalesce))} index={i} />
      <ArrowheadFields st={st} onPatch={(patch) => g(() => setStrokePatch(engine, patch, i, null))} index={i} />
    </div>
  );
}

/** one fill's or stroke's own blend mode, Duplicate, and vector effects (v20) */
function PaintExtras({ n, layer, tag }: { n: PathNode; layer: PaintLayer; tag: string }) {
  const engine = useEngine();
  const t = useTr();
  const g = (f: () => void) => engine.guard(f);
  const p = layer.paint;
  const ref = { kind: layer.kind, id: p.id };
  const fx = p.pathEffects ?? [];
  return (
    <div className="paint-extras" data-testid={`paint-extras-${tag}`}>
      <Row>
        <Select label={t('appearance.blend')} value={p.blendMode ?? 'normal'} onChange={(v) => g(() => setPaintBlend(engine, n.id, ref, v as PaintBlendMode))} options={PAINT_BLEND_MODES.map((m) => ({ value: m, label: t(`blend.${m}`) }))} testId={`paint-blend-${tag}`} />
        <button type="button" className="btn small" onClick={() => g(() => void duplicatePaint(engine, n.id, ref))} data-testid={`paint-duplicate-${tag}`}>
          {t('appearance.duplicate')}
        </button>
      </Row>
      <section className="vector-effects" aria-label={t('appearance.effects')}>
        <div className="sub-title">{t('appearance.effects')}</div>
        <Row>
          <Select ariaLabel={t('vfx.add')} value="" onChange={(v) => v && g(() => void addPaintEffect(engine, n.id, ref, v as PathEffectType))} options={[{ value: '' as PathEffectType | '', label: t('vfx.add') }, ...PATH_EFFECT_TYPES.map((x) => ({ value: x, label: t(`cmd.effect.vector.${x}`) }))] as Array<{ value: PathEffectType; label: string }>} testId={`paint-add-effect-${tag}`} />
        </Row>
        <VectorEffectList fx={fx} onUpdate={(e, patch) => g(() => updatePaintEffect(engine, n.id, ref, e.id, patch))} onMove={(e, dir) => g(() => movePaintEffect(engine, n.id, ref, e.id, dir))} onRemove={(e) => g(() => updatePaintEffect(engine, n.id, ref, e.id, null))} />
      </section>
    </div>
  );
}

// ── Color & Swatches ───────────────────────────────────────────────────────

export function ColorPanel() {
  const engine = useEngine();
  const t = useTr();
  const fill = useEditor((s) => s.fill);
  const stroke = useEditor((s) => s.stroke);
  const [target, setTarget] = useState<'fill' | 'stroke'>('fill');
  const cur = (target === 'fill' ? fill : stroke) ?? { r: 0, g: 0, b: 0, a: 1 };
  const applyToSelection = (c: RGBA) => {
    const s = engine.active();
    if (!s) return;
    const paths = engine.editableSelection().filter((id) => s.doc.nodes[id]?.type === 'path');
    if (paths.length) engine.guard(() => (target === 'fill' ? setFillPaint(engine, { type: 'solid', color: c }) : setStrokePatch(engine, { paint: { type: 'solid', color: c } })));
    if (engine.editableSelection().some((id) => s.doc.nodes[id]?.type === 'text') && target === 'fill') applyTextStyle(engine, { color: c });
  };
  return (
    <div data-testid="color-panel">
      <div className="seg">
        <button type="button" className={target === 'fill' ? 'active' : ''} onClick={() => setTarget('fill')}>{t('label.fill')}</button>
        <button type="button" className={target === 'stroke' ? 'active' : ''} onClick={() => setTarget('stroke')}>{t('label.stroke')}</button>
      </div>
      <ColorPicker value={cur} onChange={(c) => engine.setColors(target === 'fill' ? { fill: c } : { stroke: c })} onCommit={applyToSelection} />
    </div>
  );
}

export { SwatchesPanel } from './SwatchesPanel';

// ── Symbols (VEC-23) ───────────────────────────────────────────────────────

export function SymbolsPanel() {
  const engine = useEngine();
  const t = useTr();
  const s = useSession();
  useEditor((x) => x.rev);
  if (!s) return null;
  const defs = Object.values(s.doc.symbols);
  const usage = symbolUsage(s.doc);
  const hasSel = engine.editableSelection().length > 0;
  const hasInstance = engine.editableSelection().some((id) => s.doc.nodes[id]?.type === 'symbol');
  return (
    <div className="symbols" data-testid="symbols-panel">
      {defs.length === 0 && <div className="empty">{t('symbols.empty')}</div>}
      {defs.map((d, i) => (
        <div key={d.id} className="symbol-row" data-testid={`symbol-row-${i}`}>
          <span className="symbol-name" title={d.name}>{d.name}</span>
          <span className="muted small" title={t('symbols.instances')}>×{usage.get(d.id) ?? 0}</span>
          <IconButton icon="plus" small label={t('symbols.place')} onClick={() => engine.guard(() => placeSymbol(engine, d.id))} testId={`symbol-place-${i}`} />
          <IconButton icon="swap" small label={t('symbols.redefine')} disabled={!hasSel} onClick={() => engine.guard(() => redefineSymbol(engine, d.id))} testId={`symbol-redefine-${i}`} />
          <IconButton icon="pen" small label={t('action.rename')} onClick={() => engine.dialog({ kind: 'prompt', title: 'action.rename', label: 'label.name', value: d.name, onSubmit: (v) => engine.guard(() => renameSymbol(engine, d.id, v)) })} testId={`symbol-rename-${i}`} />
          <IconButton icon="trash" small label={t('symbols.delete')} onClick={() => engine.dialog({ kind: 'confirm', title: 'symbols.deleteTitle', message: 'symbols.deleteBody', confirmLabel: 'action.delete', danger: true, onConfirm: () => engine.guard(() => deleteSymbol(engine, d.id)) })} testId={`symbol-delete-${i}`} />
        </div>
      ))}
      <Row>
        <button type="button" className="btn small" disabled={!hasSel} onClick={() => runCommand(engine, 'object.symbol.create')} data-testid="symbol-new">{t('cmd.object.symbol.create')}</button>
        <button type="button" className="btn small" disabled={!hasInstance} onClick={() => runCommand(engine, 'object.symbol.break')} data-testid="symbol-break">{t('cmd.object.symbol.break')}</button>
      </Row>
    </div>
  );
}

// ── Typography (§10) ───────────────────────────────────────────────────────

/** Character and Paragraph; the Character and Paragraph panels each show one part. */
export function TypographyPanel({ part = 'both' }: { part?: 'character' | 'paragraph' | 'both' }) {
  const engine = useEngine();
  const t = useTr();
  const s = useSession();
  const st = currentTextStyle(engine);
  if (!s || !st) return <div className="empty">{t('typography.selectText')}</div>;
  const textNode = (s.textEdit ? s.doc.nodes[s.textEdit.nodeId] : engine.selectedNodes().find((n) => n.type === 'text')) as TextNode;
  const para = textNode?.paragraph;
  const fam = resolveFamily(st.fontFamily);
  const A = (patch: Parameters<typeof applyTextStyle>[1]) => applyTextStyle(engine, patch);
  const g = (f: () => void) => engine.guard(f);
  return (
    <div className="typography" data-testid={part === 'both' ? 'typography-panel' : `${part}-panel`}>
      {part !== 'paragraph' && (
      <>
      <label className="field">
        <span className="field-label">{t('opt.font')}</span>
        <input list="font-families-panel" defaultValue={st.fontFamily} key={st.fontFamily} onBlur={(e) => A({ fontFamily: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} data-testid="font-family" />
        <datalist id="font-families-panel">{COMMON_FAMILIES.map((f) => <option key={f} value={f} />)}</datalist>
      </label>
      {fam.missing.length > 0 && <div className="warn small">{t('typography.missing', fam.missing.join(', '), fam.used)}</div>}
      <Row className="pairs">
        <NumberField label={t('opt.fontSize')} value={st.fontSize} min={0.5} max={5000} unit="px" onChange={(v) => A({ fontSize: v })} width={120} testId="font-size" />
        <Select label={t('opt.weight')} value={String(st.fontWeight)} onChange={(v) => A({ fontWeight: Number(v) })} options={[100, 200, 300, 400, 500, 600, 700, 800, 900].map((w) => ({ value: String(w), label: String(w) }))} testId="font-weight" />
      </Row>
      <Row className="pairs">
        <NumberField label={t('typo.leading')} value={para?.leading ?? 0} min={0} unit="px" onChange={(v) => applyParagraph(engine, { leading: v })} width={120} title={t('typo.leadingHint')} />
        <NumberField label={t('typo.tracking')} value={st.tracking} min={-1000} max={10000} precision={0} onChange={(v) => A({ tracking: v })} width={120} testId="tracking" />
      </Row>
      <Row className="pairs">
        <NumberField label={t('typo.kerning')} value={st.kerning} min={-1000} max={10000} precision={0} onChange={(v) => A({ kerning: v })} width={120} title={t('typo.kerningHint')} />
        <NumberField label={t('typo.baseline')} value={st.baselineShift} unit="px" onChange={(v) => A({ baselineShift: v })} width={120} />
      </Row>
      <Row className="pairs">
        <NumberField label={t('typo.hscale')} value={Math.round(st.horizontalScale * 100)} min={1} max={1000} precision={0} unit="%" onChange={(v) => A({ horizontalScale: v / 100 })} width={120} />
        <NumberField label={t('typo.vscale')} value={Math.round(st.verticalScale * 100)} min={1} max={1000} precision={0} unit="%" onChange={(v) => A({ verticalScale: v / 100 })} width={120} />
      </Row>
      <Row>
        <Check label={t('typo.italic')} checked={st.fontStyle === 'italic'} onChange={(v) => A({ fontStyle: v ? 'italic' : 'normal' })} />
        <Check label={t('typo.underline')} checked={st.underline} onChange={(v) => A({ underline: v })} />
        <Check label={t('typo.strike')} checked={st.strikethrough} onChange={(v) => A({ strikethrough: v })} />
      </Row>
      {/* Character panel options: All Caps, Small Caps, Superscript, Subscript (toggles) */}
      <div className="seg" role="group" aria-label={t('typo.charOptions')}>
        {([['allCaps', 'TT', st.caps === 'allCaps'], ['smallCaps', 'Tᴛ', st.caps === 'smallCaps'], ['superscript', 'T¹', st.position === 'superscript'], ['subscript', 'T₁', st.position === 'subscript']] as const).map(([o, label, on]) => (
          <button key={o} type="button" className={on ? 'active' : ''} aria-pressed={on} aria-label={t(`cmd.type.${o}`)} title={t(`cmd.type.${o}`)} data-testid={`typo-${o}`} onClick={() => g(() => toggleTextOption(engine, o))}>
            {label}
          </button>
        ))}
      </div>
      <label className="field">
        <span className="field-label">{t('label.color')}</span>
        <input type="color" aria-label={t('label.color')} value={`#${[st.color.r, st.color.g, st.color.b].map((x) => Math.round(x).toString(16).padStart(2, '0')).join('')}`} onChange={(e) => { const h = e.target.value; A({ color: { r: parseInt(h.slice(1, 3), 16), g: parseInt(h.slice(3, 5), 16), b: parseInt(h.slice(5, 7), 16), a: st.color.a } }); }} />
      </label>
      </>
      )}
      {part !== 'character' && !para && <div className="empty">{t('typography.selectText')}</div>}
      {part !== 'character' && para && (
        <>
          {part === 'both' && <div className="sub-title">{t('typo.paragraph')}</div>}
          <div className="seg">
            {(['left', 'center', 'right', 'justify'] as const).map((a) => (
              <button key={a} type="button" className={para.align === a ? 'active' : ''} aria-pressed={para.align === a} onClick={() => applyParagraph(engine, { align: a })} title={t(`typo.align.${a}`)}>
                {t(`typo.align.${a}.short`)}
              </button>
            ))}
          </div>
          <Row className="pairs">
            <NumberField label={t('typo.indentFirst')} value={para.indentFirst} unit="px" onChange={(v) => applyParagraph(engine, { indentFirst: v })} width={120} />
            <NumberField label={t('typo.indentLeft')} value={para.indentLeft} unit="px" onChange={(v) => applyParagraph(engine, { indentLeft: v })} width={120} />
          </Row>
          <Row className="pairs">
            <NumberField label={t('typo.spaceBefore')} value={para.spaceBefore} unit="px" onChange={(v) => applyParagraph(engine, { spaceBefore: v })} width={120} />
            <NumberField label={t('typo.spaceAfter')} value={para.spaceAfter} unit="px" onChange={(v) => applyParagraph(engine, { spaceAfter: v })} width={120} />
          </Row>
          <Row>
            <Check label={t('typo.autoKerning')} checked={para.autoKerning} onChange={(v) => applyParagraph(engine, { autoKerning: v })} />
            <Check label={t('typo.cjkBreak')} checked={para.cjkLineBreak} onChange={(v) => applyParagraph(engine, { cjkLineBreak: v })} />
          </Row>
        </>
      )}
    </div>
  );
}

// ── Effects (§46) ──────────────────────────────────────────────────────────

export function EffectsPanel() {
  const engine = useEngine();
  const t = useTr();
  const s = useSession();
  const n = engine.selectedNodes()[0];
  if (!s || !n || n.type === 'adjustment') return <div className="empty">{t('effects.select')}</div>;
  const g = (f: () => void) => engine.guard(f);
  const U = (e: Effect, patch: Partial<Effect>) => g(() => updateEffect(engine, n.id, e.id, patch));
  return (
    <div data-testid="effects-panel">
      {n.type === 'path' && <VectorEffectsSection n={n} />}
      <Row>
        <Select ariaLabel={t('effects.add')} value="" onChange={(v) => v && g(() => addEffect(engine, v as Effect['type']))} options={[{ value: '' as Effect['type'] | '', label: t('effects.add') }, ...(['dropShadow', 'outerGlow', 'innerShadow', 'innerGlow', 'bevel', 'layerStroke', 'colorOverlay', 'gradientOverlay', 'satin', 'gaussianBlur', 'feather', 'motionBlur', 'noise', 'unsharpMask', 'adjustment'] as const).map((x) => ({ value: x, label: t(`effect.${x}`) }))] as Array<{ value: Effect['type']; label: string }>} testId="add-effect" />
      </Row>
      {n.effects.map((e) => (
        <div key={e.id} className="effect-item" data-testid="effect-item">
          <Row>
            <input type="checkbox" checked={e.enabled} aria-label={t('label.enabled')} onChange={(ev) => U(e, { enabled: ev.target.checked })} />
            <strong>{t(`effect.${e.type}`)}</strong>
            <IconButton icon="chevronDown" small label={t('action.moveDown')} onClick={() => g(() => moveEffect(engine, n.id, e.id, 1))} />
            <IconButton icon="trash" small label={t('action.delete')} onClick={() => g(() => updateEffect(engine, n.id, e.id, null))} />
          </Row>
          {e.type === 'gaussianBlur' && <Slider label={t('fx.radius')} value={e.radius} min={0} max={200} step={0.5} precision={1} onChange={(v) => U(e, { radius: v })} testId="fx-radius" />}
          {e.type === 'feather' && <Slider label={t('fx.radius')} value={e.radius} min={0} max={500} step={0.5} precision={1} unit="px" onChange={(v) => U(e, { radius: v })} testId="fx-feather-radius" />}
          {e.type === 'motionBlur' && (
            <>
              <Slider label={t('fx.angle')} value={e.angle} min={-180} max={180} onChange={(v) => U(e, { angle: v })} />
              <Slider label={t('fx.distance')} value={e.distance} min={0} max={500} onChange={(v) => U(e, { distance: v })} />
            </>
          )}
          {(e.type === 'dropShadow' || e.type === 'outerGlow') && (
            <>
              {e.type === 'dropShadow' && (
                <Row>
                  <NumberField label="X" value={e.dx} onChange={(v) => U(e, { dx: v })} width={90} />
                  <NumberField label="Y" value={e.dy} onChange={(v) => U(e, { dy: v })} width={90} />
                </Row>
              )}
              <Slider label={t('fx.blur')} value={e.blur} min={0} max={200} step={0.5} precision={1} onChange={(v) => U(e, { blur: v })} />
              <Slider label={t('label.opacity')} value={Math.round(e.opacity * 100)} min={0} max={100} unit="%" onChange={(v) => U(e, { opacity: v / 100 })} />
              <input type="color" aria-label={t('label.color')} value={`#${[e.color.r, e.color.g, e.color.b].map((x) => Math.round(x).toString(16).padStart(2, '0')).join('')}`} onChange={(ev) => { const h = ev.target.value; U(e, { color: { r: parseInt(h.slice(1, 3), 16), g: parseInt(h.slice(3, 5), 16), b: parseInt(h.slice(5, 7), 16), a: 1 } }); }} />
            </>
          )}
          {e.type === 'noise' && (
            <>
              <Slider label={t('fx.amount')} value={e.amount} min={0} max={100} onChange={(v) => U(e, { amount: v })} />
              <Check label={t('fx.monochrome')} checked={e.monochrome} onChange={(v) => U(e, { monochrome: v })} />
            </>
          )}
          {e.type === 'unsharpMask' && (
            <>
              <Slider label={t('fx.amount')} value={e.amount} min={1} max={500} onChange={(v) => U(e, { amount: v })} />
              <Slider label={t('fx.radius')} value={e.radius} min={0.1} max={50} step={0.1} precision={1} onChange={(v) => U(e, { radius: v })} />
            </>
          )}
          {e.type === 'innerShadow' && (
            <>
              <Row>
                <NumberField label="X" value={e.dx} onChange={(v) => U(e, { dx: v })} width={90} />
                <NumberField label="Y" value={e.dy} onChange={(v) => U(e, { dy: v })} width={90} />
              </Row>
              <Slider label={t('fx.blur')} value={e.blur} min={0} max={100} step={0.5} precision={1} onChange={(v) => U(e, { blur: v })} testId="fx-blur" />
              <Slider label={t('fx.choke')} value={Math.round(e.choke * 100)} min={0} max={100} unit="%" onChange={(v) => U(e, { choke: v / 100 })} />
              <FxColor label={t('label.color')} value={e.color} onChange={(c) => U(e, { color: c })} />
              <Slider label={t('label.opacity')} value={Math.round(e.opacity * 100)} min={0} max={100} unit="%" onChange={(v) => U(e, { opacity: v / 100 })} testId="fx-opacity" />
            </>
          )}
          {e.type === 'innerGlow' && (
            <>
              <Select label={t('fx.source')} value={e.source} onChange={(v) => U(e, { source: v })} options={[{ value: 'edge', label: t('fx.source.edge') }, { value: 'center', label: t('fx.source.center') }]} testId="fx-source" />
              <Slider label={t('fx.size')} value={e.blur} min={0} max={100} step={0.5} precision={1} onChange={(v) => U(e, { blur: v })} testId="fx-blur" />
              <Slider label={t('fx.choke')} value={Math.round(e.choke * 100)} min={0} max={100} unit="%" onChange={(v) => U(e, { choke: v / 100 })} />
              <FxColor label={t('label.color')} value={e.color} onChange={(c) => U(e, { color: c })} />
              <Slider label={t('label.opacity')} value={Math.round(e.opacity * 100)} min={0} max={100} unit="%" onChange={(v) => U(e, { opacity: v / 100 })} testId="fx-opacity" />
            </>
          )}
          {e.type === 'bevel' && (
            <>
              <Row>
                <Select label={t('fx.style')} value={e.style} onChange={(v) => U(e, { style: v })} options={(['inner', 'outer', 'emboss', 'pillow'] as const).map((v) => ({ value: v, label: t(`fx.bevel.${v}`) }))} testId="fx-bevel-style" />
                <Select label={t('fx.direction')} value={e.direction} onChange={(v) => U(e, { direction: v })} options={[{ value: 'up', label: t('fx.up') }, { value: 'down', label: t('fx.down') }]} testId="fx-direction" />
              </Row>
              <Slider label={t('fx.depth')} value={e.depth} min={1} max={1000} unit="%" onChange={(v) => U(e, { depth: v })} />
              <Slider label={t('fx.size')} value={e.size} min={0} max={100} step={0.5} precision={1} onChange={(v) => U(e, { size: v })} testId="fx-size" />
              <Slider label={t('fx.soften')} value={e.soften} min={0} max={30} step={0.5} precision={1} onChange={(v) => U(e, { soften: v })} />
              <Row>
                <NumberField label={t('fx.angle')} value={e.angle} unit="°" onChange={(v) => U(e, { angle: v })} width={90} />
                <NumberField label={t('fx.altitude')} value={e.altitude} min={0} max={90} unit="°" onChange={(v) => U(e, { altitude: v })} width={90} />
              </Row>
              <Row>
                <FxColor label={t('fx.highlight')} value={e.highlight} onChange={(c) => U(e, { highlight: c })} />
                <FxColor label={t('fx.shadow')} value={e.shadow} onChange={(c) => U(e, { shadow: c })} />
              </Row>
            </>
          )}
          {e.type === 'layerStroke' && (
            <>
              <Slider label={t('fx.size')} value={e.size} min={0} max={100} step={0.5} precision={1} onChange={(v) => U(e, { size: v })} testId="fx-size" />
              <Select label={t('fx.position')} value={e.position} onChange={(v) => U(e, { position: v })} options={(['outside', 'inside', 'center'] as const).map((v) => ({ value: v, label: t(`stroke.align.${v}`) }))} testId="fx-position" />
              <FxColor label={t('label.color')} value={e.color} onChange={(c) => U(e, { color: c })} testId="fx-color" />
              <Slider label={t('label.opacity')} value={Math.round(e.opacity * 100)} min={0} max={100} unit="%" onChange={(v) => U(e, { opacity: v / 100 })} testId="fx-opacity" />
            </>
          )}
          {e.type === 'colorOverlay' && (
            <>
              <FxColor label={t('label.color')} value={e.color} onChange={(c) => U(e, { color: c })} testId="fx-color" />
              <Slider label={t('label.opacity')} value={Math.round(e.opacity * 100)} min={0} max={100} unit="%" onChange={(v) => U(e, { opacity: v / 100 })} testId="fx-opacity" />
            </>
          )}
          {e.type === 'gradientOverlay' && (
            <>
              <Row>
                <FxColor label={t('fx.from')} value={e.stops[0].color} onChange={(c) => U(e, { stops: [{ ...e.stops[0], color: c }, ...e.stops.slice(1)] })} />
                <FxColor label={t('fx.to')} value={e.stops[e.stops.length - 1].color} onChange={(c) => U(e, { stops: [...e.stops.slice(0, -1), { ...e.stops[e.stops.length - 1], color: c }] })} />
              </Row>
              <Row>
                <Select label={t('fx.style')} value={e.style} onChange={(v) => U(e, { style: v })} options={[{ value: 'linear', label: t('paint.linear') }, { value: 'radial', label: t('paint.radial') }]} />
                <NumberField label={t('fx.angle')} value={e.angle} unit="°" onChange={(v) => U(e, { angle: v })} width={90} testId="fx-angle" />
              </Row>
              <Check label={t('fx.reverse')} checked={e.reverse} onChange={(v) => U(e, { reverse: v })} />
              <Slider label={t('label.opacity')} value={Math.round(e.opacity * 100)} min={0} max={100} unit="%" onChange={(v) => U(e, { opacity: v / 100 })} testId="fx-opacity" />
            </>
          )}
          {e.type === 'satin' && (
            <>
              <Row>
                <NumberField label="X" value={e.dx} onChange={(v) => U(e, { dx: v })} width={90} />
                <NumberField label="Y" value={e.dy} onChange={(v) => U(e, { dy: v })} width={90} />
              </Row>
              <Slider label={t('fx.size')} value={e.blur} min={0} max={100} step={0.5} precision={1} onChange={(v) => U(e, { blur: v })} />
              <Check label={t('fx.invert')} checked={e.invert} onChange={(v) => U(e, { invert: v })} />
              <FxColor label={t('label.color')} value={e.color} onChange={(c) => U(e, { color: c })} />
              <Slider label={t('label.opacity')} value={Math.round(e.opacity * 100)} min={0} max={100} unit="%" onChange={(v) => U(e, { opacity: v / 100 })} />
            </>
          )}
          {e.type === 'adjustment' && (
            <>
              <Select ariaLabel={t('a11y.effectAdjustment')} value={e.adjustment.kind} onChange={(k) => import('../../core/document/factory').then((m) => U(e, { adjustment: m.defaultAdjustment(k) } as Partial<Effect>))} options={(['brightnessContrast', 'levels', 'curves', 'exposure', 'hueSaturation', 'vibrance', 'colorBalance', 'blackWhite', 'invert', 'threshold', 'posterize'] as const).map((k) => ({ value: k, label: t(`adjkind.${k}`) }))} />
              <AdjustmentControls value={e.adjustment} onChange={(a) => U(e, { adjustment: a } as Partial<Effect>)} />
            </>
          )}
        </div>
      ))}
      {!n.effects.length && <div className="muted">{t('effects.none')}</div>}
    </div>
  );
}

/** the rows of a list of vector effects: on/off, order, delete and each effect's values */
function VectorEffectList({ fx, onUpdate, onMove, onRemove }: { fx: PathEffect[]; onUpdate: (e: PathEffect, patch: Partial<PathEffect>) => void; onMove: (e: PathEffect, dir: -1 | 1) => void; onRemove: (e: PathEffect) => void }) {
  const t = useTr();
  const U = onUpdate;
  return (
    <>
      {fx.map((e, i) => (
        <div key={e.id} className="effect-item" data-testid="vector-effect-item">
          <Row>
            <input type="checkbox" checked={e.enabled} aria-label={t('label.enabled')} data-testid="vfx-enabled" onChange={(ev) => U(e, { enabled: ev.target.checked })} />
            <strong>{t(`cmd.effect.vector.${e.type}`)}</strong>
            <IconButton icon="chevronUp" small label={t('action.moveUp')} disabled={i === 0} onClick={() => onMove(e, -1)} />
            <IconButton icon="chevronDown" small label={t('action.moveDown')} disabled={i === fx.length - 1} onClick={() => onMove(e, 1)} />
            <IconButton icon="trash" small label={t('action.delete')} onClick={() => onRemove(e)} testId="vfx-delete" />
          </Row>
          {e.type === 'roundCorners' && <NumberField label={t('vfx.radius')} value={e.radius} min={0} max={100000} unit="px" onChange={(v) => U(e, { radius: v })} width={120} testId="vfx-radius" />}
          {e.type === 'zigZag' && (
            <>
              <Row>
                <NumberField label={t('vfx.size')} value={e.size} min={-10000} max={10000} unit="px" onChange={(v) => U(e, { size: v })} width={110} testId="vfx-size" />
                <NumberField label={t('vfx.ridges')} value={e.ridges} min={0} max={100} precision={0} onChange={(v) => U(e, { ridges: Math.round(v) })} width={110} testId="vfx-ridges" />
              </Row>
              <Check label={t('vfx.smooth')} checked={e.smooth} onChange={(v) => U(e, { smooth: v })} testId="vfx-smooth" />
            </>
          )}
          {e.type === 'roughen' && (
            <>
              <Row>
                <NumberField label={t('vfx.size')} value={e.size} min={0} max={10000} unit="px" onChange={(v) => U(e, { size: v })} width={110} testId="vfx-size" />
                <NumberField label={t('vfx.detail')} value={e.detail} min={0} max={100} title={t('vfx.detailHint')} onChange={(v) => U(e, { detail: v })} width={110} testId="vfx-detail" />
              </Row>
              <Row>
                <Check label={t('vfx.smooth')} checked={e.smooth} onChange={(v) => U(e, { smooth: v })} testId="vfx-smooth" />
                <button type="button" className="btn small" data-testid="vfx-reseed" onClick={() => U(e, { seed: Math.floor(Math.random() * 0xffffffff) })}>
                  {t('vfx.reseed')}
                </button>
              </Row>
            </>
          )}
          {e.type === 'puckerBloat' && <Slider label={t('vfx.amount')} value={e.amount} min={-200} max={200} unit="%" onChange={(v) => U(e, { amount: v })} testId="vfx-amount" />}
          {e.type === 'transform' && (
            <>
              <Row>
                <NumberField label={t('vfx.scaleH')} value={e.scaleX} min={-10000} max={10000} unit="%" onChange={(v) => U(e, { scaleX: v })} width={120} testId="vfx-scale-x" />
                <NumberField label={t('vfx.scaleV')} value={e.scaleY} min={-10000} max={10000} unit="%" onChange={(v) => U(e, { scaleY: v })} width={120} testId="vfx-scale-y" />
              </Row>
              <Row>
                <NumberField label={t('vfx.moveH')} value={e.moveX} min={-1e6} max={1e6} unit="px" onChange={(v) => U(e, { moveX: v })} width={120} testId="vfx-move-x" />
                <NumberField label={t('vfx.moveV')} value={e.moveY} min={-1e6} max={1e6} unit="px" onChange={(v) => U(e, { moveY: v })} width={120} testId="vfx-move-y" />
              </Row>
              <Row>
                <NumberField label={t('vfx.angle')} value={e.angle} min={-3600} max={3600} unit="°" onChange={(v) => U(e, { angle: v })} width={120} testId="vfx-angle" />
                <NumberField label={t('vfx.copies')} value={e.copies} min={0} max={MAX_TRANSFORM_COPIES} precision={0} onChange={(v) => U(e, { copies: Math.round(v) })} width={120} testId="vfx-copies" />
              </Row>
              <Row>
                <RefPointGrid compact label={t('vfx.origin')} value={{ u: e.originX ?? 0.5, v: e.originY ?? 0.5 }} onChange={(r) => U(e, { originX: r.u, originY: r.v })} pointLabel={(u, v) => t(`transform.ref.${v * 2}${u * 2}`)} testIdPrefix="vfx-origin" />
                <Check label={t('vfx.reflectX')} checked={e.reflectX} onChange={(v) => U(e, { reflectX: v })} testId="vfx-reflect-x" />
                <Check label={t('vfx.reflectY')} checked={e.reflectY} onChange={(v) => U(e, { reflectY: v })} testId="vfx-reflect-y" />
              </Row>
            </>
          )}
          {e.type === 'warp' && (
            <>
              <Row>
                <Select label={t('vfx.warpStyle')} value={e.style} onChange={(v) => U(e, { style: v })} options={WARP_STYLES.map((x) => ({ value: x, label: t(`vfx.warp.${x}`) }))} testId="vfx-warp-style" />
                <Select label={t('vfx.orientation')} value={e.vertical ? 'v' : 'h'} onChange={(v) => U(e, { vertical: v === 'v' })} options={[{ value: 'h', label: t('vfx.horizontal') }, { value: 'v', label: t('vfx.vertical') }]} testId="vfx-warp-orientation" />
              </Row>
              <Slider label={t('vfx.bend')} value={e.bend} min={-100} max={100} unit="%" onChange={(v) => U(e, { bend: v })} testId="vfx-bend" />
              <Slider label={t('vfx.distortH')} value={e.distortH} min={-100} max={100} unit="%" onChange={(v) => U(e, { distortH: v })} testId="vfx-distort-h" />
              <Slider label={t('vfx.distortV')} value={e.distortV} min={-100} max={100} unit="%" onChange={(v) => U(e, { distortV: v })} testId="vfx-distort-v" />
            </>
          )}
        </div>
      ))}
    </>
  );
}

/** Vector effects of a path (format v6): drawn outline changes, applied top to bottom before fills and strokes. */
function VectorEffectsSection({ n }: { n: PathNode }) {
  const engine = useEngine();
  const t = useTr();
  const g = (f: () => void) => engine.guard(f);
  const fx = n.pathEffects ?? [];
  const U = (e: PathEffect, patch: Partial<PathEffect>) => g(() => updatePathEffect(engine, n.id, e.id, patch));
  return (
    <section className="vector-effects" aria-label={t('vfx.title')} data-testid="vector-effects">
      <div className="sub-title">{t('vfx.title')}</div>
      <Row>
        <Select ariaLabel={t('vfx.add')} value="" onChange={(v) => v && g(() => void addPathEffect(engine, v as PathEffectType))} options={[{ value: '' as PathEffectType | '', label: t('vfx.add') }, ...PATH_EFFECT_TYPES.map((x) => ({ value: x, label: t(`cmd.effect.vector.${x}`) }))] as Array<{ value: PathEffectType; label: string }>} testId="add-vector-effect" />
      </Row>
      <VectorEffectList fx={fx} onUpdate={U} onMove={(e, dir) => g(() => movePathEffect(engine, n.id, e.id, dir))} onRemove={(e) => g(() => updatePathEffect(engine, n.id, e.id, null))} />
      {fx.length > 0 && (
        <Row>
          <button type="button" className="btn small" data-testid="vfx-expand" onClick={() => g(() => void expandAppearance(engine))}>
            {t('cmd.object.expandAppearance')}
          </button>
        </Row>
      )}
      {!fx.length && <div className="muted">{t('vfx.none')}</div>}
      <div className="sub-title">{t('vfx.pixelTitle')}</div>
    </section>
  );
}

// ── History (§16.1) ────────────────────────────────────────────────────────

/** when a history step was made: the time of day on the item, the full date and time as its tooltip */
function HistoryTime({ time, lang }: { time: number; lang: string }) {
  const locale = lang === 'zh-TW' ? 'zh-TW' : 'en';
  const short = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(time);
  const full = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'medium' }).format(time);
  return (
    <time className="history-time" dateTime={new Date(time).toISOString()} title={full}>
      {short}
    </time>
  );
}

export function HistoryPanel() {
  const t = useTr();
  const s = useSession();
  const lang = useEditor((st) => st.lang);
  if (!s) return null;
  const { past, future } = s.history.entries();
  return (
    <div className="history" data-testid="history-panel">
      <button type="button" className={`history-item${past.length === 0 ? ' current' : ''}`} onClick={() => s.jumpTo(0)}>{t('history.open')}</button>
      {past.map((e, i) => (
        <button key={e.id} type="button" className={`history-item${i === past.length - 1 ? ' current' : ''}`} onClick={() => s.jumpTo(i + 1)} data-testid="history-item">
          <span className="history-label">{t(e.label)}</span>
          <HistoryTime time={e.time} lang={lang} />
        </button>
      ))}
      {future.slice().reverse().map((e, i) => (
        <button key={e.id} type="button" className="history-item future" onClick={() => s.jumpTo(past.length + i + 1)} data-testid="history-item-future">
          <span className="history-label">{t(e.label)}</span>
          <HistoryTime time={e.time} lang={lang} />
        </button>
      ))}
      <div className="muted small">{t('history.memory', Math.round(s.history.totalBytes / 1048576))}</div>
    </div>
  );
}

// ── Align, distribute & pathfinder ─────────────────────────────────────────

export function AlignPanel() {
  const engine = useEngine();
  const t = useTr();
  const s = useSession();
  const [chosen, setChosen] = useState<'selection' | 'artboard'>('selection');
  const [gap, setGap] = useState(0);
  const previewBounds = useEditor((st) => !!st.view.previewBounds);
  if (!s) return null;
  const n = engine.editableSelection().length;
  const g = (f: () => void) => engine.guard(f);
  // a key object (a selected object clicked again) switches Align To to it, like Illustrator
  const key = s.validKeyObject();
  const to: AlignTo = key ? 'keyObject' : chosen;
  const setTo = (v: AlignTo) => {
    if (v === 'keyObject') {
      if (!key) engine.toast('info', 'align.keyHint');
      return;
    }
    if (key) {
      s.keyObject = null;
      s.touch();
    }
    setChosen(v);
  };
  // the gap is typed in document units
  const P = (v: number) => toPx(v, s.doc.units, s.doc.ppi);
  const DIST = [
    ['y', 'start', 'distTop'], ['y', 'center', 'distVCenter'], ['y', 'end', 'distBottom'],
    ['x', 'start', 'distLeft'], ['x', 'center', 'distHCenter'], ['x', 'end', 'distRight'],
  ] as const;
  return (
    <div data-testid="align-panel">
      <div className="sub-title">{t('align.objects')}</div>
      <Row>
        {(['left', 'hcenter', 'right', 'top', 'vcenter', 'bottom'] as const).map((op) => (
          <IconButton key={op} icon={`align${op[0].toUpperCase()}${op.slice(1).replace('center', 'Center')}`} small label={t(`align.${op}`)} disabled={!n} onClick={() => g(() => align(engine, op, to))} testId={`align-${op}`} />
        ))}
      </Row>
      <div className="sub-title">{t('align.distributeObjects')}</div>
      <Row>
        {DIST.map(([axis, mode, icon]) => (
          <IconButton key={icon} icon={icon} small label={t(`align.${icon}`)} disabled={n < 3 ? t('error.distributeNeedsThree') : false} onClick={() => g(() => distribute(engine, axis, mode))} testId={`align-${icon}`} />
        ))}
      </Row>
      <div className="sub-title">{t('align.distributeSpacing')}</div>
      <Row>
        <IconButton icon="spaceV" small label={t('align.spaceV')} disabled={n < (key ? 2 : 3) ? t('error.distributeNeedsThree') : false} onClick={() => g(() => distribute(engine, 'y', 'spacing', key ? P(gap) : null))} testId="align-spaceV" />
        <IconButton icon="spaceH" small label={t('align.spaceH')} disabled={n < (key ? 2 : 3) ? t('error.distributeNeedsThree') : false} onClick={() => g(() => distribute(engine, 'x', 'spacing', key ? P(gap) : null))} testId="align-spaceH" />
        {key ? (
          <NumberField label={t('align.gap')} value={gap} unit={s.doc.units} onChange={(v) => setGap(v)} min={-1e6} max={1e6} width={64} testId="align-gap" />
        ) : (
          <span className="small muted" title={t('align.gapNeedsKey')} data-testid="align-gap-auto">{t('align.gapAuto')}</span>
        )}
      </Row>
      <Select label={t('align.to')} value={to} onChange={setTo} options={[{ value: 'selection', label: t('align.toSelection') }, { value: 'keyObject', label: t('align.toKeyObject') }, { value: 'artboard', label: t('align.toArtboard') }]} testId="align-to" />
      <Check label={t('align.previewBounds')} title={t('align.previewBoundsHint')} checked={previewBounds} onChange={(v) => engine.store.set((st) => ({ view: { ...st.view, previewBounds: v } }))} testId="align-preview-bounds" />
    </div>
  );
}

/** Pathfinder: Shape Modes (unite, minus front, intersect, exclude) and Pathfinders (divide, trim, merge, crop, outline, minus back). */
export function PathfinderPanel() {
  const engine = useEngine();
  const t = useTr();
  const s = useSession();
  if (!s) return null;
  const paths = engine.editableSelection().filter((id) => s.doc.nodes[id]?.type === 'path').length;
  const g = (f: () => void) => engine.guard(f);
  return (
    <div data-testid="pathfinder-panel">
      <div className="sub-title">{t('pathfinder.shapeModes')}</div>
      <Row>
        {(['union', 'subtract', 'intersect', 'exclude'] as const).map((op) => (
          <IconButton key={op} icon={op} small label={t(`cmd.object.pathfinder.${op}`)} disabled={paths < 2 ? t('reason.needTwoPaths') : false} onClick={() => g(() => pathfinder(engine, op))} testId={`pathfinder-${op}`} />
        ))}
      </Row>
      <div className="sub-title">{t('pathfinder.pathfinders')}</div>
      <Row>
        <IconButton icon="divide" small label={t('cmd.object.pathfinder.divide')} disabled={paths < 2 ? t('reason.needTwoPaths') : false} onClick={() => g(() => dividePathsOp(engine))} testId="pathfinder-divide" />
        {(['trim', 'merge', 'crop', 'outline', 'minusBack'] as const).map((op) => (
          <IconButton key={op} icon={`pf${op[0].toUpperCase()}${op.slice(1)}`} small label={t(`cmd.object.pathfinder.${op}`)} disabled={paths < 2 ? t('reason.needTwoPaths') : false} onClick={() => g(() => pathfinderExtra(engine, op))} testId={`pathfinder-${op}`} />
        ))}
      </Row>
    </div>
  );
}

// ── Brush presets ──────────────────────────────────────────────────────────

const PRESETS = [
  { id: 'hardRound', size: 12, hardness: 1, flow: 1, spacing: 0.1 },
  { id: 'softRound', size: 40, hardness: 0, flow: 0.6, spacing: 0.1 },
  { id: 'airbrush', size: 80, hardness: 0, flow: 0.12, spacing: 0.05 },
  { id: 'pencil', size: 2, hardness: 1, flow: 1, spacing: 0.05 },
  { id: 'marker', size: 24, hardness: 0.7, flow: 0.8, spacing: 0.08 },
];

export function BrushPanel() {
  const engine = useEngine();
  const t = useTr();
  const b = useEditor((s) => s.options.brush);
  return (
    <div className="brush-presets" data-testid="brush-panel">
      {PRESETS.map((p) => (
        <button key={p.id} type="button" className={`btn small${b.size === p.size && b.hardness === p.hardness ? ' active' : ''}`} onClick={() => { engine.setOptions((o) => ({ brush: { ...o.brush, size: p.size, hardness: p.hardness, flow: p.flow, spacing: p.spacing } })); if (!['brush', 'eraser'].includes(engine.state.tool)) engine.setTool('brush'); }}>
          {t(`brush.${p.id}`)}
        </button>
      ))}
      <Slider label={t('opt.size')} value={b.size} min={1} max={500} onChange={(v) => engine.setOptions((o) => ({ brush: { ...o.brush, size: v } }))} />
    </div>
  );
}

export { setNodeProps };

/** Colour swatch input for effect parameters (keeps the colour's alpha). */
function FxColor({ label, value, onChange, testId }: { label: string; value: RGBA; onChange: (c: RGBA) => void; testId?: string }) {
  const hex = `#${[value.r, value.g, value.b].map((x) => Math.round(x).toString(16).padStart(2, '0')).join('')}`;
  return (
    <label className="field fx-color">
      <span className="field-label">{label}</span>
      <input type="color" value={hex} data-testid={testId} onChange={(ev) => { const h = ev.target.value; onChange({ r: parseInt(h.slice(1, 3), 16), g: parseInt(h.slice(3, 5), 16), b: parseInt(h.slice(5, 7), 16), a: value.a }); }} />
    </label>
  );
}
