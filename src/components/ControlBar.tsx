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
import { Badge, IconButton, NumberField, Select } from './ui/controls';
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
import { togglePanel } from '../app/commands';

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
      {s && mode === 'object' && <ObjectControls />}
      <ToolOptions tool={tool} paintShown={!!s && mode !== 'tool'} />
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
      <NumberField
        label={t('ctl.weight')}
        title={t('opt.strokeWidth')}
        value={weight}
        min={0}
        max={1000}
        precision={2}
        unit="px"
        width={104}
        testId={`${prefix}-stroke-weight`}
        onChange={(v) =>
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
      <span className="ctl-group" data-testid="ctl-document">
        <button type="button" className="btn small" onClick={() => engine.dialog({ kind: 'document-setup' })} data-testid="ctl-doc-setup">
          {t('cmd.file.documentSetup')}
        </button>
        <button type="button" className="btn small" onClick={() => engine.dialog({ kind: 'preferences' })} data-testid="ctl-preferences">
          {t('cmd.edit.preferences')}
        </button>
      </span>
    );
  const opacities = [...new Set(nodes.map((n) => Math.round(n.opacity * 100)))];
  const styles = graphicStyles(s.doc);
  const linked = [...new Set(nodes.map((n) => n.graphicStyle ?? ''))];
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
      <span className="ctl-group">
        <NumberField label={t('opt.opacity')} value={opacities.length === 1 ? opacities[0] : null} min={0} max={100} precision={0} unit="%" width={118} testId="ctl-opacity" onChange={(v) => g(() => setNodeProps(engine, ids, { opacity: v / 100 }, 'ctl-opacity'))} />
        {styles.length > 0 && (
          <Select
            label={t('ctl.style')}
            value={linked.length === 1 ? linked[0] : ''}
            options={[{ value: '', label: '—' }, ...styles.map((x) => ({ value: x.id, label: x.name }))]}
            onChange={(v) => v && g(() => void applyGraphicStyle(engine, v))}
            testId="ctl-style"
          />
        )}
      </span>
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
