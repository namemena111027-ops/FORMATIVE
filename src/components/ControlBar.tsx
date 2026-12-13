/**
 * The Control bar under the menu bar, laid out like a desktop illustration
 * editor's: what is selected ("No Selection", "Rectangle", "Group", …) with
 * its fill, stroke, stroke weight, opacity and graphic style; with something
 * selected, align buttons and its position and size; with nothing selected,
 * Document Setup and Preferences. Drawing tools show fill, stroke and weight
 * (for what they will draw) before their own options; pixel tools and the
 * other tools with options of their own show only those.
 */
import { useEffect, useRef, useState } from 'react';
import type { ToolId } from '../app/types';
import type { PathNode, SceneNode } from '../core/document/types';
import { getTool } from '../tools/registry';
import { useCoveredByHome, useEditor, useEngine, useSession, useTr } from './context';
import { Icon } from './ui/Icon';
import { Badge, IconButton, NumberField } from './ui/controls';
import { ColorPicker, swatchStyle } from './ColorPicker';
import { ProxySwatch } from './Tools';
import { ToolOptions } from './Toolbar';
import { applyProxyColor, paintColor, proxyValue, type ProxyTarget } from '../app/ops/colorProxy';
import { applySwatch, tintedColor } from '../app/ops/swatches';
import { setNodeProps } from '../app/ops/layers';
import { align, refPointOf, setFrame, setStrokePatch } from '../app/ops/vector';
import { applyGraphicStyle, graphicStyles } from '../app/ops/graphicStyles';
import { applyTextStyle, currentTextStyle } from '../app/ops/text';
import { COMMON_FAMILIES } from '../app/ops/fonts';
import { selectionBounds } from '../tools/common';
import { fromPx, toPx } from '../core/document/units';
import type { EditorEngine } from '../app/engine';
import { COMMANDS, isEnabled, runCommand, togglePanel } from '../app/commands';
import { WIDTH_PROFILES, profilePreset } from '../app/ops/strokeProfiles';
import { SAME_KINDS } from '../app/ops/selectSame';

/** Tools whose Control bar is about the selection (as with the Selection tool). */
const OBJECT_TOOLS = new Set<ToolId>(['select', 'groupSelect', 'direct', 'vectorLasso', 'hand', 'zoom', 'rotate', 'reflect', 'scale', 'shear', 'freeTransform', 'shapeBuilder', 'livePaint', 'width', 'scissors', 'knife', 'join', 'smooth', 'pathEraser', 'addAnchor', 'deleteAnchor', 'convertAnchor']);
/** Tools that draw paths or type: the paint they draw with comes first. */
const DRAW_TOOLS = new Set<ToolId>(['pen', 'curvature', 'rect', 'roundRect', 'ellipse', 'line', 'polygon', 'star', 'arc', 'spiral', 'rectGrid', 'polarGrid', 'pencil', 'type', 'typePath']);

export type ControlMode = 'object' | 'draw' | 'tool';
export const controlMode = (tool: ToolId): ControlMode => (OBJECT_TOOLS.has(tool) ? 'object' : DRAW_TOOLS.has(tool) ? 'draw' : 'tool');

/** The i18n key naming what is selected: the kind of shape, path, group, type, image, … */
export function selectionKind(engine: EditorEngine): { key: string; count: number } {
  const s = engine.active();
  if (!s || !s.selection.length) return { key: s?.textEdit ? 'ctl.sel.characters' : 'ctl.noSelection', count: 0 };
  if (s.textEdit) return { key: 'ctl.sel.characters', count: 1 };
  const nodes = s.selection.map((id) => s.doc.nodes[id]).filter((n): n is SceneNode => !!n);
  const kindOf = (n: SceneNode): string => {
    if (n.type === 'path') {
      const p = n as PathNode;
      if (p.shape) return `ctl.sel.${p.shape.kind}`;
      return p.geometry.subpaths.length > 1 ? 'ctl.sel.compound' : 'type.path';
    }
    if (n.type === 'text') return 'ctl.sel.type';
    return `type.${n.type}`;
  };
  const kinds = new Set(nodes.map(kindOf));
  if (kinds.size === 1) return { key: [...kinds][0], count: nodes.length };
  // several kinds of path are still paths; anything else mixed is "Mixed Objects"
  if (nodes.every((n) => n.type === 'path')) return { key: 'type.path', count: nodes.length };
  return { key: 'ctl.sel.mixed', count: nodes.length };
}

export function ControlBar() {
  const engine = useEngine();
  const t = useTr();
  const tool = useEditor((s) => s.tool);
  const s = useSession();
  const mode = controlMode(tool);
  const kind = selectionKind(engine);
  const meta = getTool(tool).meta;
  const covered = useCoveredByHome();
  return (
    <div className={`optionsbar controlbar mode-${mode}`} data-testid="optionsbar" data-mode={mode} inert={covered}>
      {mode === 'object' ? (
        <span className="opt-tool ctl-selection" data-testid="ctl-selection" data-kind={kind.key}>
          {t(kind.key)}
          {kind.count > 1 && <span className="ctl-count"> ({kind.count})</span>}
        </span>
      ) : (
        <span className="opt-tool" title={t(`tooldesc.${tool}`)}>
          <Icon name={meta.icon} size={16} />
          {t(`tool.${tool}`)}
          <Badge kind={meta.maturity} />
        </span>
      )}
      {s && mode !== 'tool' && <PaintControls />}
      {s && mode === 'object' && <StrokeLook />}
      {s && mode === 'object' && <ObjectControls />}
      <ToolOptions tool={tool} paintShown={!!s && mode !== 'tool'} />
      {s && mode === 'object' && <ControlExtras />}
      {s && mode === 'object' && <ControlTail />}
    </div>
  );
}

/** Fill and stroke (swatches and a colour picker in a drop-down) and stroke weight. */
function PaintControls({ prefix = 'ctl' }: { prefix?: string }) {
  const engine = useEngine();
  const t = useTr();
  useEditor((st) => st.fill);
  useEditor((st) => st.stroke);
  const strokeWidth = useEditor((st) => st.strokeWidth);
  const s = engine.active()!;
  const [open, setOpen] = useState<{ target: ProxyTarget; left: number; top: number } | null>(null);
  const paths = engine.editableSelection().map((id) => s.doc.nodes[id]).filter((n): n is PathNode => n?.type === 'path');
  // stroke weight: the selected paths' (blank when they differ), or the weight new paths get
  const widths = [...new Set(paths.map((p) => p.strokes.find((x) => x.enabled !== false)?.width ?? 0))];
  const weight = paths.length ? (widths.length === 1 ? widths[0] : null) : strokeWidth;
  const well = (which: ProxyTarget) => {
    const v = proxyValue(engine, which);
    const name = t(which === 'fill' ? 'label.fill' : 'label.stroke');
    return (
      <span className="ctl-well-wrap">
        <button type="button" className={`ctl-well ${which}`} aria-haspopup="dialog" aria-expanded={open?.target === which} aria-label={`${name}${v.kind === 'mixed' ? ` (${t('label.mixed')})` : ''}`} title={name} onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            // the bar clips what overflows it, so the drop-down is fixed under the button (kept inside the window)
            setOpen(open?.target === which ? null : { target: which, left: Math.max(4, Math.min(r.left, window.innerWidth - 264)), top: r.bottom + 4 });
          }} data-testid={`${prefix}-${which}`}>
          <span className="ctl-swatch">
            <ProxySwatch v={v} stroke={which === 'stroke'} />
          </span>
          <Icon name="chevronDown" size={10} />
        </button>
        {open?.target === which && <PaintPopover target={which} left={open.left} top={open.top} close={() => setOpen(null)} prefix={prefix} />}
      </span>
    );
  };
  return (
    <span className="ctl-group" data-testid={`${prefix}-paint`}>
      {well('fill')}
      {well('stroke')}
      <WeightField
        prefix={prefix}
        weight={weight}
        onSet={(v) =>
          engine.guard(() => {
            engine.setColors({ strokeWidth: v });
            if (paths.length) setStrokePatch(engine, { width: v, ...(paths.some((p) => !p.strokes.some((x) => x.enabled !== false)) ? { paint: { type: 'solid', color: engine.state.stroke ?? { r: 0, g: 0, b: 0, a: 1 } } } : {}) }, 0, null);
          })
        }
      />
    </span>
  );
}

/** The fill or stroke drop-down: the document's swatches, None, and a colour picker. */
function PaintPopover({ target, left, top, close, prefix }: { target: ProxyTarget; left: number; top: number; close: () => void; prefix: string }) {
  const engine = useEngine();
  const t = useTr();
  const s = engine.active()!;
  const ref = useRef<HTMLDivElement>(null);
  const v = proxyValue(engine, target);
  const color = (v.kind === 'paint' ? paintColor(v.paint) : null) ?? (target === 'fill' ? engine.state.fill : engine.state.stroke) ?? { r: 0, g: 0, b: 0, a: 1 };
  useEffect(() => {
    const down = (e: PointerEvent) => {
      const el = ref.current;
      if (el && !el.parentElement!.contains(e.target as Node)) close();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close();
        (ref.current?.parentElement?.querySelector('.ctl-well') as HTMLElement | null)?.focus();
      }
    };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('keydown', key, true);
    };
  }, [close]);
  const swatches = s.doc.swatches ?? [];
  return (
    <div className="popover ctl-pop" ref={ref} style={{ left, top }} role="dialog" aria-label={t(target === 'fill' ? 'label.fill' : 'label.stroke')} data-testid={`${prefix}-${target}-pop`}>
      <div className="ctl-swatches">
        <button type="button" className="swatch none-swatch" aria-label={t('label.none')} title={t('label.none')} onClick={() => applyProxyColor(engine, target, null, null)} data-testid={`${prefix}-${target}-none`} />
        {swatches.map((x) => (
          <button key={x.id} type="button" className="swatch" style={swatchStyle(tintedColor(x.color, undefined))} aria-label={x.name} title={x.name} onClick={() => engine.guard(() => void applySwatch(engine, x.id, target))} data-testid={`${prefix}-${target}-swatch-${x.id}`} />
        ))}
      </div>
      <ColorPicker value={color} onChange={(c) => applyProxyColor(engine, target, c, `ctl-${target}`)} />
    </div>
  );
}

/**
 * Properties ▸ Appearance for a selection: fill, stroke and weight (the same
 * drop-downs as the Control bar), opacity, and the Appearance panel for more.
 */
export function AppearanceSection() {
  const engine = useEngine();
  const t = useTr();
  useEditor((st) => st.rev);
  const s = engine.active();
  const ids = engine.editableSelection();
  if (!s || !ids.length) return null;
  const nodes = ids.map((id) => s.doc.nodes[id]).filter((n): n is SceneNode => !!n);
  const opacities = [...new Set(nodes.map((n) => Math.round(n.opacity * 100)))];
  return (
    <>
      <div className="sub-title">{t('props.appearance')}</div>
      <div className="props-appearance" data-testid="props-appearance">
        <PaintControls prefix="prop" />
        <NumberField label={t('opt.opacity')} value={opacities.length === 1 ? opacities[0] : null} min={0} max={100} precision={0} unit="%" width={118} testId="prop-opacity" onChange={(v) => engine.guard(() => setNodeProps(engine, ids, { opacity: v / 100 }, 'prop-opacity'))} />
        <IconButton icon="more" small label={t('props.moreAppearance')} onClick={() => togglePanel(engine, 'appearance', true)} testId="prop-more-appearance" />
      </div>
    </>
  );
}

/** Opacity, graphic style, type, align, position and size, or Document Setup and Preferences. */
function ObjectControls() {
  const engine = useEngine();
  const t = useTr();
  const ref = useEditor((st) => st.refPoint);
  const [lock, setLock] = useState(true);
  const s = engine.active()!;
  const nodes = engine.selectedNodes();
  const ids = engine.editableSelection();
  const g = (f: () => void) => engine.guard(f);
  if (!nodes.length && !s.textEdit)
    return (
      <>
        <OpacityStyle ids={[]} nodes={[]} />
        <span className="ctl-group" data-testid="ctl-document">
          <button type="button" className="btn small ctl-btn" onClick={() => engine.dialog({ kind: 'document-setup' })} data-testid="ctl-doc-setup">
            {t('ctl.docSetup')}
          </button>
          <button type="button" className="btn small ctl-btn" onClick={() => engine.dialog({ kind: 'preferences' })} data-testid="ctl-preferences">
            {t('ctl.preferences')}
          </button>
        </span>
      </>
    );
  const text = s.textEdit || nodes.some((n) => n.type === 'text');
  const ts = text ? currentTextStyle(engine) : null;
  const b = nodes.length ? selectionBounds(s) : null;
  const units = s.doc.units;
  const U = (px: number) => fromPx(px, units, s.doc.ppi);
  const P = (v: number) => toPx(v, units, s.doc.ppi);
  const rp = b ? refPointOf(b, ref) : null;
  const alignTo = ids.length > 1 ? 'selection' : 'artboard';
  return (
    <>
      <OpacityStyle ids={ids} nodes={nodes} />
      {ts && (
        <span className="ctl-group" data-testid="ctl-type">
          <label className="field">
            <span className="field-label">{t('opt.font')}</span>
            <input list="ctl-font-families" value={ts.fontFamily} onChange={(e) => g(() => applyTextStyle(engine, { fontFamily: e.target.value }, 'ctl-font'))} style={{ width: 150 }} data-testid="ctl-font" />
            <datalist id="ctl-font-families">{COMMON_FAMILIES.map((f) => <option key={f} value={f} />)}</datalist>
          </label>
          <NumberField label={t('opt.fontSize')} value={ts.fontSize} min={1} max={2000} unit="px" width={100} testId="ctl-font-size" onChange={(v) => g(() => applyTextStyle(engine, { fontSize: v }, 'ctl-size'))} />
        </span>
      )}
      {ids.length > 0 && (
        <span className="ctl-group ctl-align" role="group" aria-label={t(alignTo === 'artboard' ? 'ctl.alignToArtboard' : 'ctl.alignToSelection')}>
          {(['left', 'hcenter', 'right', 'top', 'vcenter', 'bottom'] as const).map((op) => (
            <IconButton key={op} icon={`align${op[0].toUpperCase()}${op.slice(1).replace('center', 'Center')}`} small label={`${t(`align.${op}`)} — ${t(alignTo === 'artboard' ? 'ctl.alignToArtboard' : 'ctl.alignToSelection')}`} onClick={() => g(() => align(engine, op, alignTo))} testId={`ctl-align-${op}`} />
          ))}
        </span>
      )}
      {b && rp && (
        <span className="ctl-group ctl-xf" data-testid="ctl-transform">
          <NumberField label="X" value={U(rp.x)} unit={units} width={104} title={t('props.refX')} testId="ctl-x" onChange={(v) => g(() => setFrame(engine, { x: P(v) }, false, ref))} />
          <NumberField label="Y" value={U(rp.y)} unit={units} width={104} title={t('props.refY')} testId="ctl-y" onChange={(v) => g(() => setFrame(engine, { y: P(v) }, false, ref))} />
          <NumberField label="W" value={U(b.width)} unit={units} min={0.001} width={104} testId="ctl-w" onChange={(v) => g(() => setFrame(engine, { width: P(v) }, lock, ref))} />
          <IconButton icon="link" small label={t('props.lockAspect')} active={lock} onClick={() => setLock(!lock)} testId="ctl-lock" />
          <NumberField label="H" value={U(b.height)} unit={units} min={0.001} width={104} testId="ctl-h" onChange={(v) => g(() => setFrame(engine, { height: P(v) }, lock, ref))} />
        </span>
      )}
    </>
  );
}

/** stroke weights offered by the weight drop-down, in points */
const WEIGHT_PRESETS = [0.25, 0.5, 0.75, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 20, 50, 100];

/**
 * "Stroke:" weight in points: a stepper (upper half +1 pt, lower half −1 pt;
 * ↑/↓ on the keyboard), the number, and a drop-down of common weights.
 */
function WeightField({ prefix, weight, onSet }: { prefix: string; weight: number | null; onSet: (px: number) => void }) {
  const engine = useEngine();
  const t = useTr();
  const ppi = engine.active()?.doc.ppi ?? 72;
  const pt = weight === null ? null : +fromPx(weight, 'pt', ppi).toFixed(3);
  const set = (v: number) => onSet(toPx(Math.max(0, Math.min(1000, v)), 'pt', ppi));
  const step = (d: number) => set(pt === null ? Math.max(0, d) : Math.max(0, Math.floor(pt + (d > 0 ? 1 : -1) * 1e-9) + (d > 0 ? 1 : pt % 1 ? 0 : -1)));
  return (
    <span className="ctl-weight" data-testid={`${prefix}-weight`}>
      <span className="ctl-label">{t('ctl.strokeLabel')}</span>
      <button
        type="button"
        className="ctl-stepper"
        aria-label={t('ctl.weightStep')}
        title={t('ctl.weightStep')}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          // a keyboard click has no position: it steps up
          step(e.detail === 0 || e.clientY < r.top + r.height / 2 ? 1 : -1);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            step(e.key === 'ArrowUp' ? 1 : -1);
          }
        }}
        data-testid={`${prefix}-weight-step`}
      >
        <Icon name="stepper" size={14} />
      </button>
      <NumberField value={pt} min={0} max={1000} precision={2} unit="pt" width={66} ariaLabel={t('opt.strokeWidth')} title={t('opt.strokeWidth')} testId={`${prefix}-stroke-weight`} onChange={set} />
      <span className="ctl-drop" title={t('ctl.weightPresets')}>
        <Icon name="chevronDown" size={10} />
        <select aria-label={t('ctl.weightPresets')} value="" onChange={(e) => e.target.value && set(+e.target.value)} data-testid={`${prefix}-weight-presets`}>
          <option value="" disabled hidden />
          {WEIGHT_PRESETS.map((w) => (
            <option key={w} value={w}>
              {w} pt
            </option>
          ))}
        </select>
      </span>
    </span>
  );
}

/**
 * The selected paths' variable width profile and brush (Basic / Calligraphic),
 * as in the Stroke panel. Without a path selected they show the defaults and
 * are unavailable.
 */
function StrokeLook() {
  const engine = useEngine();
  const t = useTr();
  useEditor((st) => st.rev);
  const s = engine.active()!;
  const paths = engine.editableSelection().map((id) => s.doc.nodes[id]).filter((n): n is PathNode => n?.type === 'path');
  const strokes = paths.map((p) => p.strokes.find((x) => x.enabled !== false)).filter((x) => !!x);
  const none = strokes.length === 0;
  const why = none ? t('ctl.needPathStroke') : undefined;
  const profiles = [...new Set(strokes.map((x) => profilePreset(x!.widthProfile)))];
  const profile = profiles.length === 1 ? profiles[0] : none ? 'uniform' : '';
  const brushes = [...new Set(strokes.map((x) => (x!.brush ? 'calligraphic' : 'basic')))];
  const brush = brushes.length === 1 ? brushes[0] : none ? 'basic' : '';
  const keys = profile === 'custom' ? [...Object.keys(WIDTH_PROFILES), 'custom'] : Object.keys(WIDTH_PROFILES);
  return (
    <span className="ctl-group ctl-look">
      <label className={`ctl-box ctl-profile${none ? ' disabled' : ''}`} title={why ?? t('stroke.profile')}>
        <span className={`profile-line p-${profile || 'mixed'}`} aria-hidden="true" />
        <select aria-label={t('stroke.profile')} disabled={none} value={profile} onChange={(e) => e.target.value !== 'custom' && engine.guard(() => paths.forEach((_, i) => i === 0 && setStrokePatch(engine, { widthProfile: WIDTH_PROFILES[e.target.value] }, 0, null)))} data-testid="ctl-profile">
          {profile === '' && <option value="">—</option>}
          {keys.map((k) => (
            <option key={k} value={k}>
              {t(`stroke.profile.${k}`)}
            </option>
          ))}
        </select>
        <Icon name="chevronDown" size={10} />
      </label>
      <label className={`ctl-box ctl-brush${none ? ' disabled' : ''}`} title={why ?? t('stroke.brush')}>
        <span className="brush-dot" aria-hidden="true" />
        <select
          aria-label={t('stroke.brush')}
          disabled={none}
          value={brush}
          onChange={(e) => engine.guard(() => setStrokePatch(engine, { brush: e.target.value === 'calligraphic' ? { type: 'calligraphic', angle: 45, roundness: 0.3 } : null }, 0, null))}
          data-testid="ctl-brush"
        >
          {brush === '' && <option value="">—</option>}
          {(['basic', 'calligraphic'] as const).map((v) => (
            <option key={v} value={v}>
              {t(`stroke.brush.${v}`)}
            </option>
          ))}
        </select>
        <Icon name="chevronDown" size={10} />
      </label>
    </span>
  );
}

/**
 * "Opacity:" with a button to the Transparency panel, and "Style:" (graphic
 * styles). Both act on the selection; without one they are unavailable.
 */
function OpacityStyle({ ids, nodes }: { ids: string[]; nodes: SceneNode[] }) {
  const engine = useEngine();
  const t = useTr();
  const s = engine.active()!;
  const none = ids.length === 0;
  const opacities = [...new Set(nodes.map((n) => Math.round(n.opacity * 100)))];
  const styles = graphicStyles(s.doc);
  const linked = [...new Set(nodes.map((n) => n.graphicStyle ?? ''))];
  const current = linked.length === 1 ? styles.find((x) => x.id === linked[0]) : undefined;
  return (
    <span className="ctl-group ctl-opacity-style">
      <span className="ctl-label">{t('ctl.opacityLabel')}</span>
      <NumberField value={none ? 100 : opacities.length === 1 ? opacities[0] : null} disabled={none} title={none ? t('ctl.needSelection') : t('opt.opacity')} ariaLabel={t('opt.opacity')} min={0} max={100} precision={0} unit="%" width={64} testId="ctl-opacity" onChange={(v) => engine.guard(() => setNodeProps(engine, ids, { opacity: v / 100 }, 'ctl-opacity'))} />
      <button type="button" className="ctl-more" aria-label={t('ctl.transparencyPanel')} title={t('ctl.transparencyPanel')} onClick={() => togglePanel(engine, 'transparency', true)} data-testid="ctl-transparency">
        <Icon name="chevronRight" size={12} />
      </button>
      <span className="ctl-label">{t('ctl.styleLabel')}</span>
      <label className={`ctl-box ctl-style${none ? ' disabled' : ''}`} title={none ? t('ctl.needSelection') : t('ctl.style')}>
        <span className="style-swatch" aria-hidden="true" style={current ? { background: cssOfStyle(current) } : undefined} />
        <select aria-label={t('ctl.style')} disabled={none || styles.length === 0} value={linked.length === 1 ? linked[0] : ''} onChange={(e) => e.target.value && engine.guard(() => void applyGraphicStyle(engine, e.target.value))} data-testid="ctl-style">
          <option value="">{styles.length ? '—' : t('ctl.noStyles')}</option>
          {styles.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
        </select>
        <Icon name="chevronDown" size={10} />
      </label>
    </span>
  );
}

/** a graphic style's first solid fill as a CSS colour (the style swatch), or white */
function cssOfStyle(st: { fills?: Array<{ paint: { type: string; color?: { r: number; g: number; b: number; a: number } } }> }): string {
  const c = st.fills?.find((f) => f.paint.type === 'solid')?.paint.color;
  return c ? `rgba(${c.r}, ${c.g}, ${c.b}, ${c.a})` : '#fff';
}

/** Select ▸ Same (a drop-down) and Generate Vector (image trace), after the selection's controls. */
function ControlExtras() {
  const engine = useEngine();
  const t = useTr();
  useEditor((st) => st.rev);
  const s = engine.active()!;
  const sameOk = s.selection.length > 0;
  const gen = COMMANDS.find((c) => c.id === 'object.generateVector');
  const genOk = gen ? isEnabled(engine, gen) : 'reason.noDocument';
  return (
    <span className="ctl-group ctl-extras">
      <label className={`ctl-iconsel${sameOk ? '' : ' disabled'}`} title={sameOk ? t('ctl.selectSame') : `${t('ctl.selectSame')}\n${t('reason.noSelection')}`}>
        <Icon name="selectSimilar" size={16} />
        <Icon name="chevronDown" size={10} />
        <select aria-label={t('ctl.selectSame')} disabled={!sameOk} value="" onChange={(e) => e.target.value && runCommand(engine, `select.same.${e.target.value}`)} data-testid="ctl-select-same">
          <option value="" disabled hidden />
          {SAME_KINDS.map((k) => (
            <option key={k} value={k}>
              {t(`cmd.select.same.${k}`)}
            </option>
          ))}
        </select>
      </label>
      <span className="new-dot">
        <IconButton icon="generateVector" label={t('cmd.object.generateVector')} disabled={genOk === true ? false : t(genOk)} onClick={() => runCommand(engine, 'object.generateVector')} testId="ctl-generate-vector" />
      </span>
    </span>
  );
}

const ALIGN_OPS = ['left', 'hcenter', 'right', 'top', 'vcenter', 'bottom'] as const;

/** The bar's right end: isolate the selected group, align (a drop-down), and the Layers panel. */
function ControlTail() {
  const engine = useEngine();
  const t = useTr();
  useEditor((st) => st.rev);
  const iso = COMMANDS.find((c) => c.id === 'object.isolate');
  const isoOk = iso ? isEnabled(engine, iso) : 'reason.noSelection';
  const ids = engine.editableSelection();
  const alignOk = ids.length > 0;
  const alignTo = ids.length > 1 ? 'selection' : 'artboard';
  return (
    <span className="ctl-tail">
      <IconButton icon="group" label={t('cmd.object.isolate')} disabled={isoOk === true ? false : t(isoOk)} onClick={() => runCommand(engine, 'object.isolate')} testId="ctl-isolate" />
      <label className={`ctl-iconsel${alignOk ? '' : ' disabled'}`} title={alignOk ? t(alignTo === 'artboard' ? 'ctl.alignToArtboard' : 'ctl.alignToSelection') : `${t('ctl.align')}\n${t('reason.noSelection')}`}>
        <Icon name="alignLeft" size={16} />
        <Icon name="chevronDown" size={10} />
        <select aria-label={t('ctl.align')} disabled={!alignOk} value="" onChange={(e) => e.target.value && engine.guard(() => align(engine, e.target.value as (typeof ALIGN_OPS)[number], alignTo))} data-testid="ctl-align-menu">
          <option value="" disabled hidden />
          {ALIGN_OPS.map((op) => (
            <option key={op} value={op}>
              {t(`align.${op}`)}
            </option>
          ))}
        </select>
      </label>
      <IconButton icon="menu" label={t('ctl.layersPanel')} onClick={() => togglePanel(engine, 'layers', true)} testId="ctl-layers" />
    </span>
  );
}
