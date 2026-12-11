import { useRef, useState, useSyncExternalStore } from 'react';
import { TOOLBAR, getTool } from '../tools/registry';
import type { ToolId } from '../app/types';
import { useEditor, useEngine, useSession, useTr } from './context';
import { Icon } from './ui/Icon';
import { Check, NumberField, Select, Slider, Badge } from './ui/controls';
import { displayShortcut, toolShortcut } from '../app/shortcuts';
import { ColorPicker, swatchStyle } from './ColorPicker';
import type { RGBA } from '../core/document/types';
import { cropToRect } from '../app/ops/document';
import { anchorDeleteSplits } from '../app/ops/layers';
import { activeArtboard } from '../app/ops/raster';
import { addArtboard, deleteArtboard } from '../app/ops/document';
import { ArtboardFields } from './ArtboardFields';
import { COMMON_FAMILIES } from '../app/ops/fonts';
import { mlStatus, onMlStatus } from '../features/mlSelect';

function visibleIn(id: ToolId, ws: string): boolean {
  const w = getTool(id).meta.workspaces;
  return w === 'all' || ws === 'hybrid' || ws === 'essentials' || (w as string[]).includes(ws);
}

export function Toolbar() {
  const engine = useEngine();
  const t = useTr();
  const tool = useEditor((s) => s.tool);
  const groupTool = useEditor((s) => s.groupTool);
  const ws = useEditor((s) => s.workspace);
  const fill = useEditor((s) => s.fill);
  const stroke = useEditor((s) => s.stroke);
  const [flyout, setFlyout] = useState<string | null>(null);
  const [colorEdit, setColorEdit] = useState<'fill' | 'stroke' | null>(null);
  const keymap = useEditor((s) => s.keymap);
  const press = useRef<ReturnType<typeof setTimeout> | null>(null);
  const groups = TOOLBAR.map((g) => ({ ...g, tools: g.tools.filter((id) => visibleIn(id, ws)) })).filter((g) => g.tools.length);
  const key = (id: ToolId) => toolShortcut(keymap, id);
  return (
    <nav className="toolbar" aria-label={t('label.tools')} data-testid="toolbar">
      {groups.map((g) => {
        const shown = (groupTool[g.group] && g.tools.includes(groupTool[g.group]) ? groupTool[g.group] : g.tools[0]) as ToolId;
        const active = g.tools.includes(tool);
        const meta = getTool(shown).meta;
        return (
          <div key={g.group} className="tool-slot">
            <button
              type="button"
              className={`tool${active ? ' active' : ''}`}
              aria-pressed={active}
              aria-label={t(`tool.${shown}`)}
              data-testid={`tool-${shown}`}
              title={`${t(`tool.${shown}`)}${key(shown) ? ` (${displayShortcut(key(shown)!)})` : ''}\n${t(`tooldesc.${shown}`)}${meta.maturity !== 'stable' ? `\n[${meta.maturity}]` : ''}${g.tools.length > 1 ? `\n${t('tooltip.holdForMore')}` : ''}`}
              onClick={() => engine.setTool(shown)}
              onContextMenu={(e) => {
                e.preventDefault();
                if (g.tools.length > 1) setFlyout(g.group);
              }}
              onPointerDown={() => {
                if (g.tools.length > 1) press.current = setTimeout(() => setFlyout(g.group), 400);
              }}
              onPointerUp={() => press.current && clearTimeout(press.current)}
              onPointerLeave={() => press.current && clearTimeout(press.current)}
            >
              <Icon name={meta.icon} />
              {g.tools.length > 1 && <span className="tool-corner" />}
            </button>
            {flyout === g.group && (
              <div className="tool-flyout" role="menu" onPointerLeave={() => setFlyout(null)}>
                {g.tools.map((id) => {
                  const m = getTool(id).meta;
                  return (
                    <button key={id} type="button" role="menuitem" className={`menu-item${id === tool ? ' active' : ''}`} data-testid={`tool-${id}`} onClick={() => { engine.setTool(id); setFlyout(null); }}>
                      <Icon name={m.icon} size={16} />
                      <span className="menu-label">{t(`tool.${id}`)}<Badge kind={m.maturity} /></span>
                      {key(id) && <kbd>{displayShortcut(key(id)!)}</kbd>}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
      <div className="color-wells">
        <button type="button" className="well fill" style={swatchStyle(fill)} aria-label={t('label.fill')} title={t('label.fill')} onClick={() => setColorEdit(colorEdit === 'fill' ? null : 'fill')} data-testid="well-fill" />
        <button type="button" className="well stroke" style={swatchStyle(stroke)} aria-label={t('label.stroke')} title={t('label.stroke')} onClick={() => setColorEdit(colorEdit === 'stroke' ? null : 'stroke')} data-testid="well-stroke" />
        <div className="well-actions">
          <button type="button" className="icon-btn small" title={`${t('label.swap')} (X)`} aria-label={t('label.swap')} onClick={() => engine.setColors({ fill: stroke, stroke: fill })}>
            <Icon name="swap" size={13} />
          </button>
          <button type="button" className="icon-btn small" title={t('label.none')} aria-label={t('label.none')} onClick={() => engine.setColors(colorEdit === 'stroke' ? { stroke: null } : { fill: null })}>
            ⊘
          </button>
        </div>
        {colorEdit && (
          <div className="popover left" onPointerDown={(e) => e.stopPropagation()}>
            <div className="popover-head">
              <span>{t(colorEdit === 'fill' ? 'label.fill' : 'label.stroke')}</span>
              <button type="button" className="icon-btn small" aria-label={t('action.close')} onClick={() => setColorEdit(null)}>
                <Icon name="close" size={12} />
              </button>
            </div>
            <ColorPicker value={(colorEdit === 'fill' ? fill : stroke) ?? { r: 0, g: 0, b: 0, a: 1 }} onChange={(c: RGBA) => engine.setColors(colorEdit === 'fill' ? { fill: c } : { stroke: c })} />
          </div>
        )}
      </div>
    </nav>
  );
}

export function OptionsBar() {
  const engine = useEngine();
  const t = useTr();
  const tool = useEditor((s) => s.tool);
  const o = useEditor((s) => s.options);
  const strokeWidth = useEditor((s) => s.strokeWidth);
  // re-render when the keyboard preset changes: it sets the default of Direct Selection's Delete option
  useEditor((s) => s.keymap.preset);
  const s = useSession();
  const set = engine.setOptions.bind(engine);
  const brushKey = tool === 'eraser' ? 'eraser' : tool === 'clone' || tool === 'heal' ? 'clone' : tool === 'dodge' || tool === 'burn' || tool === 'sponge' ? 'tone' : 'brush';
  const b = o[brushKey];
  const brushControls = (
    <>
      <NumberField label={t('opt.size')} value={b.size} min={1} max={2000} precision={0} unit="px" onChange={(v) => set({ [brushKey]: { ...b, size: v } })} width={110} testId="opt-brush-size" />
      <Slider label={t('opt.hardness')} value={Math.round(b.hardness * 100)} min={0} max={100} unit="%" onChange={(v) => set({ [brushKey]: { ...b, hardness: v / 100 } })} />
      <Slider label={t('opt.opacity')} value={Math.round(b.opacity * 100)} min={1} max={100} unit="%" onChange={(v) => set({ [brushKey]: { ...b, opacity: v / 100 } })} testId="opt-brush-opacity" />
      <Slider label={t('opt.flow')} value={Math.round(b.flow * 100)} min={1} max={100} unit="%" onChange={(v) => set({ [brushKey]: { ...b, flow: v / 100 } })} />
      <NumberField label={t('opt.spacing')} value={Math.round(b.spacing * 100)} min={1} max={200} precision={0} unit="%" onChange={(v) => set({ [brushKey]: { ...b, spacing: v / 100 } })} width={100} />
      <NumberField label={t('opt.smoothing')} value={Math.round(b.smoothing * 100)} min={0} max={100} precision={0} unit="%" onChange={(v) => set({ [brushKey]: { ...b, smoothing: v / 100 } })} width={110} />
      <Check label={t('opt.pressureSize')} checked={b.pressureSize} onChange={(v) => set({ [brushKey]: { ...b, pressureSize: v } })} />
      <Check label={t('opt.pressureOpacity')} checked={b.pressureOpacity} onChange={(v) => set({ [brushKey]: { ...b, pressureOpacity: v } })} />
    </>
  );
  const selMode = (
    <div className="seg" role="group" aria-label={t('opt.selectionMode')}>
      {(['replace', 'add', 'subtract', 'intersect'] as const).map((m) => (
        <button key={m} type="button" className={o.selection.mode === m ? 'active' : ''} aria-pressed={o.selection.mode === m} title={t(`opt.sel.${m}`)} onClick={() => set({ selection: { ...o.selection, mode: m } })}>
          {t(`opt.sel.${m}.short`)}
        </button>
      ))}
    </div>
  );
  let body: React.ReactNode = <span className="muted">{t(`tooldesc.${tool}`)}</span>;
  switch (tool) {
    case 'brush':
    case 'eraser':
      body = brushControls;
      break;
    case 'clone':
    case 'heal':
      body = (
        <>
          {brushControls}
          <Check label={t('opt.aligned')} checked={o.clone.aligned} onChange={(v) => set({ clone: { ...o.clone, aligned: v } })} />
          <span className="muted">{t('opt.cloneHint')}</span>
        </>
      );
      break;
    case 'dodge':
    case 'burn':
    case 'sponge':
      body = (
        <>
          {brushControls}
          {tool !== 'sponge' ? (
            <Select label={t('opt.range')} value={o.tone.range} onChange={(v) => set({ tone: { ...o.tone, range: v } })} options={(['shadows', 'midtones', 'highlights'] as const).map((r) => ({ value: r, label: t(`opt.range.${r}`) }))} />
          ) : (
            <Select label={t('opt.mode')} value={o.tone.saturate ? 'sat' : 'desat'} onChange={(v) => set({ tone: { ...o.tone, saturate: v === 'sat' } })} options={[{ value: 'desat', label: t('opt.desaturate') }, { value: 'sat', label: t('opt.saturate') }]} />
          )}
          <Slider label={t('opt.exposure')} value={Math.round(o.tone.exposure * 100)} min={1} max={100} unit="%" onChange={(v) => set({ tone: { ...o.tone, exposure: v / 100 } })} />
        </>
      );
      break;
    case 'liquify':
      body = (
        <>
          <NumberField label={t('opt.size')} value={o.liquify.size} min={2} max={1000} precision={0} unit="px" onChange={(v) => set({ liquify: { ...o.liquify, size: v } })} width={110} />
          <Slider label={t('opt.pressure')} value={Math.round(o.liquify.pressure * 100)} min={1} max={100} unit="%" onChange={(v) => set({ liquify: { ...o.liquify, pressure: v / 100 } })} />
          <Select label={t('opt.mode')} value={o.liquify.mode} onChange={(v) => set({ liquify: { ...o.liquify, mode: v } })} options={[{ value: 'push', label: t('opt.liquify.push') }, { value: 'restore', label: t('opt.liquify.restore') }]} />
          <Badge kind="experimental" />
        </>
      );
      break;
    case 'marqueeRect':
    case 'marqueeEllipse':
    case 'lasso':
    case 'polyLasso':
      body = (
        <>
          {selMode}
          <NumberField label={t('opt.feather')} value={o.selection.feather} min={0} max={250} precision={1} unit="px" onChange={(v) => set({ selection: { ...o.selection, feather: v } })} width={110} />
          <Check label={t('opt.antialias')} checked={o.selection.antialias} onChange={(v) => set({ selection: { ...o.selection, antialias: v } })} />
          <span className="muted">{t('opt.selHint')}</span>
        </>
      );
      break;
    case 'magicWand':
      body = (
        <>
          {selMode}
          <NumberField label={t('opt.tolerance')} value={o.wand.tolerance} min={0} max={255} precision={0} onChange={(v) => set({ wand: { ...o.wand, tolerance: v } })} width={110} testId="opt-tolerance" />
          <Check label={t('opt.contiguous')} checked={o.wand.contiguous} onChange={(v) => set({ wand: { ...o.wand, contiguous: v } })} />
          <Check label={t('opt.sampleMerged')} checked={o.wand.sampleMerged} onChange={(v) => set({ wand: { ...o.wand, sampleMerged: v } })} />
          <Check label={t('opt.antialias')} checked={o.selection.antialias} onChange={(v) => set({ selection: { ...o.selection, antialias: v } })} />
        </>
      );
      break;
    case 'freeTransform':
      body = (
        <>
          <Select testId="opt-ftMode" label={t('opt.ftMode')} value={o.freeTransform.mode} onChange={(v) => set({ freeTransform: { mode: v } })} options={[{ value: 'free', label: t('opt.ftFree') }, { value: 'perspective', label: t('opt.ftPerspective') }, { value: 'distort', label: t('opt.ftDistort') }]} />
          <span className="muted">{t('tooldesc.freeTransform')}</span>
        </>
      );
      break;
    case 'rect':
    case 'roundRect':
    case 'ellipse':
    case 'line':
    case 'polygon':
    case 'star':
    case 'arc':
    case 'spiral':
    case 'rectGrid':
    case 'polarGrid':
    case 'pen':
    case 'curvature':
      body = (
        <>
          <NumberField label={t('opt.strokeWidth')} value={strokeWidth} min={0} max={1000} precision={2} unit="px" onChange={(v) => engine.setColors({ strokeWidth: v })} width={130} />
          {tool === 'roundRect' && <NumberField label={t('opt.radius')} value={o.shape.cornerRadius} min={0} max={10000} unit="px" onChange={(v) => set({ shape: { ...o.shape, cornerRadius: v } })} width={110} />}
          {tool === 'polygon' && <NumberField label={t('opt.sides')} value={o.shape.sides} min={3} max={100} precision={0} onChange={(v) => set({ shape: { ...o.shape, sides: v } })} width={90} />}
          {tool === 'star' && (
            <>
              <NumberField label={t('opt.points')} value={o.shape.starPoints} min={3} max={100} precision={0} onChange={(v) => set({ shape: { ...o.shape, starPoints: v } })} width={90} />
              <NumberField label={t('opt.innerRatio')} value={Math.round(o.shape.starInner * 100)} min={1} max={100} precision={0} unit="%" onChange={(v) => set({ shape: { ...o.shape, starInner: v / 100 } })} width={110} />
            </>
          )}
          {tool === 'spiral' && (
            <>
              <NumberField label={t('opt.turns')} value={o.shape.spiralTurns} min={0.25} max={50} step={0.25} onChange={(v) => set({ shape: { ...o.shape, spiralTurns: v } })} width={90} />
              <NumberField label={t('opt.decay')} value={Math.round(o.shape.spiralDecay * 100)} min={5} max={99} precision={0} unit="%" onChange={(v) => set({ shape: { ...o.shape, spiralDecay: v / 100 } })} width={100} />
            </>
          )}
          {tool === 'arc' && (
            <>
              <NumberField label={t('opt.sweep')} value={o.shape.arcSweep} min={1} max={360} precision={0} unit="°" onChange={(v) => set({ shape: { ...o.shape, arcSweep: v } })} width={100} />
              <Check label={t('opt.closed')} checked={o.shape.arcClosed} onChange={(v) => set({ shape: { ...o.shape, arcClosed: v } })} />
            </>
          )}
          {tool === 'rectGrid' && (
            <>
              <NumberField testId="opt-hDividers" label={t('opt.hDividers')} value={o.rectGrid.hDividers} min={0} max={200} precision={0} onChange={(v) => set({ rectGrid: { ...o.rectGrid, hDividers: v } })} width={170} />
              <NumberField label={t('opt.hSkew')} value={o.rectGrid.hSkew} min={-100} max={100} precision={0} unit="%" onChange={(v) => set({ rectGrid: { ...o.rectGrid, hSkew: v } })} width={145} />
              <NumberField testId="opt-vDividers" label={t('opt.vDividers')} value={o.rectGrid.vDividers} min={0} max={200} precision={0} onChange={(v) => set({ rectGrid: { ...o.rectGrid, vDividers: v } })} width={155} />
              <NumberField label={t('opt.vSkew')} value={o.rectGrid.vSkew} min={-100} max={100} precision={0} unit="%" onChange={(v) => set({ rectGrid: { ...o.rectGrid, vSkew: v } })} width={135} />
              <Check label={t('opt.gridFrame')} checked={o.rectGrid.frame} onChange={(v) => set({ rectGrid: { ...o.rectGrid, frame: v } })} />
              <Check label={t('opt.fillGrid')} checked={o.rectGrid.fill} onChange={(v) => set({ rectGrid: { ...o.rectGrid, fill: v } })} />
            </>
          )}
          {tool === 'polarGrid' && (
            <>
              <NumberField testId="opt-concentric" label={t('opt.concentric')} value={o.polarGrid.concentric} min={0} max={200} precision={0} onChange={(v) => set({ polarGrid: { ...o.polarGrid, concentric: v } })} width={180} />
              <NumberField label={t('opt.concentricSkew')} value={o.polarGrid.concentricSkew} min={-100} max={100} precision={0} unit="%" onChange={(v) => set({ polarGrid: { ...o.polarGrid, concentricSkew: v } })} width={160} />
              <NumberField testId="opt-radial" label={t('opt.radial')} value={o.polarGrid.radial} min={0} max={200} precision={0} onChange={(v) => set({ polarGrid: { ...o.polarGrid, radial: v } })} width={150} />
              <NumberField label={t('opt.radialSkew')} value={o.polarGrid.radialSkew} min={-100} max={100} precision={0} unit="%" onChange={(v) => set({ polarGrid: { ...o.polarGrid, radialSkew: v } })} width={135} />
              <Check label={t('opt.compoundRings')} checked={o.polarGrid.compound} onChange={(v) => set({ polarGrid: { ...o.polarGrid, compound: v } })} />
              <Check label={t('opt.fillGrid')} checked={o.polarGrid.fill} onChange={(v) => set({ polarGrid: { ...o.polarGrid, fill: v } })} />
            </>
          )}
          {tool === 'pen' && <Check label={t('opt.rubberBand')} checked={o.pen.rubberBand} onChange={(v) => set({ pen: { rubberBand: v } })} />}
          <span className="muted">{t(`tooldesc.${tool}`)}</span>
        </>
      );
      break;
    case 'pencil':
      body = (
        <>
          <NumberField label={t('opt.strokeWidth')} value={strokeWidth} min={0} max={1000} precision={2} unit="px" onChange={(v) => engine.setColors({ strokeWidth: v })} width={130} />
          <span title={t('opt.fidelityHint')}>
            <NumberField label={t('opt.fidelity')} value={o.pencil.fidelity} min={0.5} max={20} step={0.5} precision={1} unit="px" onChange={(v) => set({ pencil: { ...o.pencil, fidelity: v } })} width={110} testId="opt-fidelity" />
          </span>
          <Check label={t('opt.closeNearStart')} checked={o.pencil.closeNearStart} onChange={(v) => set({ pencil: { ...o.pencil, closeNearStart: v } })} />
          <Check label={t('opt.fillNewPencil')} checked={o.pencil.fillNew} onChange={(v) => set({ pencil: { ...o.pencil, fillNew: v } })} />
          <span title={t('opt.editSelectedHint')}>
            <Check label={t('opt.editSelected')} checked={o.pencil.editSelected !== false} onChange={(v) => set({ pencil: { ...o.pencil, editSelected: v } })} testId="opt-pencil-edit" />
          </span>
          <NumberField label={t('opt.within')} value={o.pencil.within ?? 12} min={2} max={20} precision={0} unit="px" disabled={o.pencil.editSelected === false} onChange={(v) => set({ pencil: { ...o.pencil, within: v } })} width={100} testId="opt-pencil-within" />
          <span className="muted">{t(`tooldesc.${tool}`)}</span>
        </>
      );
      break;
    case 'scissors':
      body = <span className="muted">{t(`tooldesc.${tool}`)}</span>;
      break;
    case 'direct':
      body = (
        <>
          <Check label={t('opt.deleteSplits')} title={t('opt.deleteSplitsHint')} checked={anchorDeleteSplits(engine)} onChange={(v) => set({ direct: { ...o.direct, deleteSplits: v } })} testId="opt-delete-splits" />
          <span className="muted">{t('tooldesc.direct')}</span>
        </>
      );
      break;
    case 'vectorWand': {
      const w = o.vectorWand;
      const setW = (p: Partial<typeof w>) => set({ vectorWand: { ...w, ...p } });
      const tol = (on: boolean, label: string, value: number, key: 'fillTolerance' | 'strokeTolerance' | 'weightTolerance' | 'opacityTolerance', max: number, unit: string | undefined, testId: string) =>
        on && <NumberField label={t('opt.tolerance')} ariaLabel={t('opt.vwTolerance', label)} value={value} min={0} max={max} precision={key === 'weightTolerance' ? 2 : 0} unit={unit} onChange={(v) => setW({ [key]: v })} width={unit ? 125 : 105} testId={testId} />;
      body = (
        <>
          <Check label={t('opt.vwFill')} checked={w.fillColor} onChange={(v) => setW({ fillColor: v })} testId="vw-fill" />
          {tol(w.fillColor, t('opt.vwFill'), w.fillTolerance, 'fillTolerance', 255, undefined, 'vw-fill-tol')}
          <Check label={t('opt.vwStroke')} checked={w.strokeColor} onChange={(v) => setW({ strokeColor: v })} testId="vw-stroke" />
          {tol(w.strokeColor, t('opt.vwStroke'), w.strokeTolerance, 'strokeTolerance', 255, undefined, 'vw-stroke-tol')}
          <Check label={t('opt.vwWeight')} checked={w.strokeWeight} onChange={(v) => setW({ strokeWeight: v })} testId="vw-weight" />
          {tol(w.strokeWeight, t('opt.vwWeight'), w.weightTolerance, 'weightTolerance', 1000, 'px', 'vw-weight-tol')}
          <Check label={t('opt.vwOpacity')} checked={w.opacity} onChange={(v) => setW({ opacity: v })} testId="vw-opacity" />
          {tol(w.opacity, t('opt.vwOpacity'), w.opacityTolerance, 'opacityTolerance', 100, '%', 'vw-opacity-tol')}
          <Check label={t('opt.vwBlend')} checked={w.blendMode} onChange={(v) => setW({ blendMode: v })} testId="vw-blend" />
          <span className="muted">{t(`tooldesc.${tool}`)}</span>
        </>
      );
      break;
    }
    case 'rotate':
    case 'reflect':
    case 'scale':
    case 'shear':
      body = (
        <>
          <button type="button" className="btn" onClick={() => engine.store.set({ dialog: { kind: 'transform', op: tool, origin: null } })} data-testid="opt-transform-dialog">
            {t(`cmd.object.transform.${tool}`)}
          </button>
          <span className="muted">{t(`tooldesc.${tool}`)}</span>
        </>
      );
      break;
    case 'type':
    case 'typePath':
      body = (
        <>
          <label className="field">
            <span className="field-label">{t('opt.font')}</span>
            <input list="font-families" value={o.text.fontFamily} onChange={(e) => set({ text: { ...o.text, fontFamily: e.target.value } })} style={{ width: 200 }} />
            <datalist id="font-families">{COMMON_FAMILIES.map((f) => <option key={f} value={f} />)}</datalist>
          </label>
          <NumberField label={t('opt.fontSize')} value={o.text.fontSize} min={1} max={2000} unit="px" onChange={(v) => set({ text: { ...o.text, fontSize: v } })} width={110} />
          <Select label={t('opt.weight')} value={String(o.text.fontWeight)} onChange={(v) => set({ text: { ...o.text, fontWeight: Number(v) } })} options={[100, 200, 300, 400, 500, 600, 700, 800, 900].map((w) => ({ value: String(w), label: String(w) }))} />
          <span className="muted">{t(`tooldesc.${tool}`)}</span>
        </>
      );
      break;
    case 'gradient':
      body = (
        <>
          <Select label={t('opt.gradientType')} value={o.gradient.kind} onChange={(v) => set({ gradient: { ...o.gradient, kind: v } })} options={[{ value: 'linear', label: t('paint.linear') }, { value: 'radial', label: t('paint.radial') }]} />
          <button type="button" className="btn small" onClick={() => { const st = engine.state; set({ gradient: { ...o.gradient, stops: [{ offset: 0, color: st.fill ?? { r: 0, g: 0, b: 0, a: 1 } }, { offset: 1, color: st.stroke ?? { r: 255, g: 255, b: 255, a: 1 } }] } }); }}>
            {t('opt.useColors')}
          </button>
          <div className="grad-preview" style={{ background: `linear-gradient(90deg, ${o.gradient.stops.map((x) => `rgba(${x.color.r},${x.color.g},${x.color.b},${x.color.a}) ${x.offset * 100}%`).join(',')})` }} />
          <span className="muted">{t('tooldesc.gradient')}</span>
        </>
      );
      break;
    case 'crop': {
      const ab = s ? activeArtboard(s) : null;
      body = (
        <>
          <Select label={t('opt.ratio')} value={o.crop.ratio} onChange={(v) => set({ crop: { ...o.crop, ratio: v } })} options={(['free', 'original', '1:1', '4:3', '3:2', '16:9'] as const).map((r) => ({ value: r, label: r === 'free' ? t('opt.ratio.free') : r === 'original' ? t('opt.ratio.original') : r }))} />
          <Check label={t('opt.deletePixels')} checked={o.crop.deletePixels} onChange={(v) => set({ crop: { ...o.crop, deletePixels: v } })} />
          <span className="muted">{t('opt.cropHint')}</span>
          {ab && <button type="button" className="btn small" onClick={() => engine.guard(() => cropToRect(engine, { x: ab.x, y: ab.y, width: ab.width, height: ab.height }, false))}>{t('action.reset')}</button>}
        </>
      );
      break;
    }
    case 'quickSelect':
      body = (
        <>
          <Slider label={t('opt.size')} value={o.quick.size} min={2} max={500} unit="px" onChange={(v) => set({ quick: { ...o.quick, size: v } })} testId="opt-quick-size" />
          <Slider label={t('opt.tolerance')} value={o.quick.tolerance} min={0} max={128} onChange={(v) => set({ quick: { ...o.quick, tolerance: v } })} testId="opt-quick-tolerance" />
          <Check label={t('opt.sampleMerged')} checked={o.quick.sampleMerged} onChange={(v) => set({ quick: { ...o.quick, sampleMerged: v } })} />
          <span className="muted">{t('quick.hint')}</span>
        </>
      );
      break;
    case 'objectSelect':
      body = (
        <>
          <Check label={t('opt.sampleMerged')} checked={o.objectSelect.sampleMerged} onChange={(v) => set({ objectSelect: { ...o.objectSelect, sampleMerged: v } })} />
          <MlStatusText />
          <span className="muted">{t('objectSelect.hint')}</span>
        </>
      );
      break;
    case 'warp':
      body = (
        <>
          <Select label={t('opt.warpGrid')} value={String(o.warp.grid)} onChange={(v) => set({ warp: { grid: Number(v) as 2 | 3 | 4 | 5 } })} options={['2', '3', '4', '5'].map((g) => ({ value: g, label: `${g} × ${g}` }))} testId="opt-warp-grid" />
          <span className="muted">{t('distort.hint')}</span>
        </>
      );
      break;
    case 'distort':
      body = (
        <>
          <Select label={t('opt.distortMode')} value={o.distort.mode} onChange={(v) => set({ distort: { mode: v } })} options={[{ value: 'distort', label: t('opt.distortMode.distort') }, { value: 'perspective', label: t('opt.distortMode.perspective') }]} testId="opt-distort-mode" />
          <span className="muted">{t('distort.hint')}</span>
        </>
      );
      break;
    case 'eyedropper':
      body = (
        <>
          <Select label={t('opt.sample')} value={o.eyedropper.sample} onChange={(v) => set({ eyedropper: { sample: v } })} options={[{ value: 'merged', label: t('opt.sampleMerged') }, { value: 'layer', label: t('opt.sampleLayer') }]} />
          <span className="muted">{t('tooldesc.eyedropper')}</span>
        </>
      );
      break;
    case 'artboard': {
      const ab = s ? s.doc.artboards.find((a) => a.id === s.artboardId) : null;
      body = ab && s ? (
        <>
          <ArtboardFields s={s} ab={ab} layout="bar" />
          <button type="button" className="btn small" onClick={() => engine.guard(() => deleteArtboard(engine, ab.id))}>{t('action.delete')}</button>
        </>
      ) : (
        <>
          <span className="muted">{t('tooldesc.artboard')}</span>
          <button type="button" className="btn small" onClick={() => s && engine.guard(() => addArtboard(engine, { x: Math.max(...s.doc.artboards.map((a) => a.x + a.width)) + 80, y: 0, width: 1080, height: 1080 }))}>{t('cmd.object.artboard.new')}</button>
        </>
      );
      break;
    }
  }
  return (
    <div className="optionsbar" data-testid="optionsbar">
      <span className="opt-tool">
        <Icon name={getTool(tool).meta.icon} size={16} />
        {t(`tool.${tool}`)}
        <Badge kind={getTool(tool).meta.maturity} />
      </span>
      {body}
    </div>
  );
}

/** Object Selection model status: not loaded yet / loading / ready (local) / failed. */
function MlStatusText() {
  const t = useTr();
  const st = useSyncExternalStore(onMlStatus, mlStatus);
  return (
    <span className={st.state === 'error' ? 'warn' : 'muted'} data-testid="ml-status" data-state={st.state}>
      {t(`objectSelect.status.${st.state}`)}
      {st.error ? ` (${st.error.startsWith('error.') ? t(st.error) : st.error})` : ''}
    </span>
  );
}
