import { useEffect, useRef, useState } from 'react';
import { useEngine, useSession, useTr } from '../context';
import { Icon } from '../ui/Icon';
import { Check, IconButton, Select } from '../ui/controls';
import type { ID, SceneNode, GroupNode, BlendMode, RasterNode } from '../../core/document/types';
import { updateNode, parentWorldMatrix } from '../../core/document/tree';
import { BLEND_MODES } from '../../core/document/types';
import { setNodeProps, setMaskTarget, deleteSelection, addLayerMask, setPassThrough, soloVisibility } from '../../app/ops/layers';
import { reparent } from '../../app/ops/vector';
import { newRasterLayer } from '../../app/ops/raster';
import { runCommand } from '../../app/commands';
import { selectionFromLayer } from '../../app/ops/selection';
import { nodePixels } from '../../app/ops/raster';
import { worldBounds } from '../../engine/render/bounds';
import { isMac } from '../../app/shortcuts';
import { isolationPath } from '../../app/ops/isolation';
import type { DocSession } from '../../app/session';

const ICON: Record<SceneNode['type'], string> = { group: 'group', path: 'path', text: 'text', image: 'image', raster: 'raster', adjustment: 'adjust', symbol: 'symbol' };

/**
 * What a thumbnail shows depends on: the node itself (a pure move does not
 * change it, since the thumbnail is fitted to the node's bounds), every
 * descendant, the pixels of any raster or mask in the subtree, and the parent's
 * scale/rotation. Comparing these keeps 1000 rows from re-rendering on every
 * drag step (measured: about half of each step's time before this).
 */
function thumbKey(s: DocSession, id: ID): unknown[] | null {
  const n = s.doc.nodes[id];
  if (!n) return null;
  const key: unknown[] = [];
  const pw = parentWorldMatrix(s.doc, id);
  key.push(pw[0], pw[1], pw[2], pw[3], n.transform[0], n.transform[1], n.transform[2], n.transform[3]);
  for (const k of Object.keys(n) as Array<keyof SceneNode>) if (k !== 'rev' && k !== 'transform') key.push(n[k]);
  const pixels = (x: SceneNode) => {
    if (x.type === 'raster') key.push(s.res.rasters.get(x.rasterId)?.version);
    if (x.mask) key.push(s.res.rasters.get(x.mask.rasterId)?.version);
  };
  pixels(n);
  const visit = (x: SceneNode) => {
    if (x.type !== 'group') return;
    for (const c of x.children) {
      const k = s.doc.nodes[c];
      if (!k) continue;
      key.push(k);
      pixels(k);
      visit(k);
    }
  };
  visit(n);
  return key;
}

const sameKey = (a: unknown[] | null, b: unknown[] | null) => !!a && !!b && a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * Thumbnail drawing is queued and done a few at a time per frame, only for
 * rows that are on screen, so a change to many layers never blocks a frame
 * and rows scrolled out of view cost nothing until they come back.
 */
const pendingThumbs = new Map<HTMLCanvasElement, () => void>();
const onScreen = new Set<HTMLCanvasElement>();
let thumbFrame = 0;
const thumbObserver = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver((entries) => {
  for (const e of entries) {
    const c = e.target as HTMLCanvasElement;
    if (e.isIntersecting) onScreen.add(c);
    else onScreen.delete(c);
  }
  scheduleThumbs();
});
function scheduleThumbs() {
  if (thumbFrame || pendingThumbs.size === 0) return;
  thumbFrame = requestAnimationFrame(() => {
    thumbFrame = 0;
    const t0 = performance.now();
    for (const [c, draw] of pendingThumbs) {
      if (!c.isConnected) { pendingThumbs.delete(c); continue; }
      if (thumbObserver && !onScreen.has(c)) continue;
      pendingThumbs.delete(c);
      draw();
      if (performance.now() - t0 > 6) break;
    }
    if ([...pendingThumbs.keys()].some((c) => !thumbObserver || onScreen.has(c))) scheduleThumbs();
  });
}

/** Small layer thumbnail rendered with the shared renderer. */
function Thumb({ s, id }: { s: DocSession; id: ID }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drawn = useRef<{ s: DocSession; key: unknown[] | null } | null>(null);
  const n = s.doc.nodes[id];
  useEffect(() => {
    const c = ref.current;
    if (!c || !thumbObserver) return;
    thumbObserver.observe(c);
    return () => {
      thumbObserver.unobserve(c);
      onScreen.delete(c);
      pendingThumbs.delete(c);
    };
  }, []);
  useEffect(() => {
    const c = ref.current;
    if (!c || !n || n.type === 'adjustment') return;
    const key = thumbKey(s, id);
    if (drawn.current && drawn.current.s === s && sameKey(drawn.current.key, key)) return;
    drawn.current = { s, key };
    pendingThumbs.set(c, () => {
      if (!s.doc.nodes[id]) return;
      const wb = worldBounds(s.doc, id, s.res.measurer, true);
      const g = c.getContext('2d')!;
      g.clearRect(0, 0, c.width, c.height);
      if (!wb || wb.width <= 0 || wb.height <= 0) return;
      try {
        const scale = Math.min(c.width / wb.width, c.height / wb.height, 4);
        const px = nodePixels(s, id, scale, false);
        if (!px) return;
        const img = new ImageData(new Uint8ClampedArray(px.buf.data), px.buf.width, px.buf.height);
        g.putImageData(img, Math.round((c.width - px.buf.width) / 2), Math.round((c.height - px.buf.height) / 2));
      } catch {
        /* thumbnails are best-effort */
      }
    });
    scheduleThumbs();
  });
  return <canvas ref={ref} width={28} height={28} className="thumb" />;
}

function MaskThumb({ s, n }: { s: DocSession; n: SceneNode }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const v = n.mask ? s.res.rasters.get(n.mask.rasterId)?.version : 0;
  useEffect(() => {
    const c = ref.current;
    if (!c || !n.mask) return;
    const src = s.res.rasterCanvas(n.mask.rasterId, 'gray');
    const g = c.getContext('2d')!;
    g.clearRect(0, 0, c.width, c.height);
    if (src) g.drawImage(src as CanvasImageSource, 0, 0, c.width, c.height);
  }, [s, n, v]);
  return <canvas ref={ref} width={28} height={28} className="thumb mask" />;
}

export function LayersPanel() {
  const engine = useEngine();
  const t = useTr();
  const s = useSession();
  const [collapsed, setCollapsed] = useState<Set<ID>>(new Set());
  const [drag, setDrag] = useState<{ id: ID; over: ID | null; pos: 'above' | 'below' | 'inside' } | null>(null);
  const [rename, setRename] = useState<ID | null>(null);
  if (!s) return <div className="empty">{t('panel.noDocument')}</div>;
  const sel = new Set(s.selection);
  const isoPath = isolationPath(s);
  const rows: Array<{ n: SceneNode; depth: number }> = [];
  const walk = (gid: ID, depth: number) => {
    const g = s.doc.nodes[gid] as GroupNode;
    for (let i = g.children.length - 1; i >= 0; i--) {
      const n = s.doc.nodes[g.children[i]];
      if (!n) continue;
      rows.push({ n, depth });
      if (n.type === 'group' && !collapsed.has(n.id)) walk(n.id, depth + 1);
    }
  };
  walk(s.doc.rootId, 0);
  const primary = s.selection.length ? s.doc.nodes[s.selection[s.selection.length - 1]] : null;
  const click = (e: React.MouseEvent, id: ID) => {
    const mod = isMac() ? e.metaKey : e.ctrlKey;
    if (e.shiftKey && s.selection.length) {
      const ids = rows.map((r) => r.n.id);
      const a = ids.indexOf(s.selection[s.selection.length - 1]);
      const b = ids.indexOf(id);
      const [lo, hi] = a < b ? [a, b] : [b, a];
      engine.select(Array.from(new Set([...s.selection, ...ids.slice(lo, hi + 1)])));
    } else if (mod) engine.select(sel.has(id) ? s.selection.filter((x) => x !== id) : [...s.selection, id]);
    else {
      engine.select([id]);
      s.maskTarget = false;
    }
  };
  const drop = () => {
    if (!drag?.over || drag.over === drag.id) return setDrag(null);
    const target = s.doc.nodes[drag.over];
    const ids = sel.has(drag.id) ? s.selection : [drag.id];
    engine.guard(() => {
      if (drag.pos === 'inside' && target.type === 'group') reparent(engine, ids, target.id);
      else {
        const parent = target.parent ?? s.doc.rootId;
        const p = s.doc.nodes[parent] as GroupNode;
        const idx = p.children.indexOf(target.id) + (drag.pos === 'above' ? 1 : 0);
        reparent(engine, ids, parent, idx);
      }
    });
    setDrag(null);
  };
  return (
    <div className="layers" data-testid="layers-panel">
      <div className="row tight layer-props">
        <Select<BlendMode>
          value={primary?.blendMode ?? 'normal'}
          onChange={(v) => engine.guard(() => setNodeProps(engine, engine.editableSelection(), { blendMode: v }))}
          options={BLEND_MODES.map((m) => ({ value: m, label: t(`blend.${m}`) }))}
          title={t('label.blendMode')}
          testId="layer-blend"
        />
        <label className="field num" title={t('label.opacity')}>
          <span className="field-label">{t('label.opacityShort')}</span>
          <PercentInput
            testId="layer-opacity"
            value={primary ? Math.round(primary.opacity * 100) : ''}
            disabled={!primary}
            onValue={(v) => engine.guard(() => setNodeProps(engine, engine.editableSelection(), { opacity: v }, 'opacity'))}
          />
          <span className="field-unit">%</span>
        </label>
        {primary && primary.type !== 'group' && primary.type !== 'adjustment' && (
          <label className="field num" title={t('label.fillOpacityHint')}>
            <span className="field-label">{t('label.fillOpacityShort')}</span>
            <PercentInput
              testId="layer-fill"
              ariaLabel={t('label.fillOpacity')}
              value={Math.round((primary.fillOpacity ?? 1) * 100)}
              onValue={(v) => engine.guard(() => setNodeProps(engine, engine.editableSelection(), { fillOpacity: v }, 'fill'))}
            />
            <span className="field-unit">%</span>
          </label>
        )}
        {primary?.type === 'group' && (
          <Check label={t('label.passThrough')} title={t('label.passThroughHint')} checked={!!primary.passThrough} onChange={(v) => engine.guard(() => setPassThrough(engine, v))} testId="layer-pass-through" />
        )}
        {primary?.type === 'raster' && (
          <IconButton icon="lock" small label={t('label.lockAlpha')} active={primary.lockAlpha} onClick={() => engine.guard(() => s.execute('history.lockAlpha', (d) => updateNode<RasterNode>(d, primary.id, { lockAlpha: !primary.lockAlpha })))} />
        )}
      </div>
      <div className="layer-list" role={rows.length ? 'tree' : undefined} aria-label={t('panel.layers')} onPointerUp={drop}>
        {rows.map(({ n, depth }) => {
          const outside = !!s.isolated && !s.isInsideIsolation(n.id) && !isoPath.includes(n.id);
          return (
          <div
            key={n.id}
            role="treeitem"
            aria-selected={sel.has(n.id)}
            aria-expanded={n.type === 'group' ? !collapsed.has(n.id) : undefined}
            className={`layer-row${sel.has(n.id) ? ' selected' : ''}${!n.visible ? ' hidden' : ''}${outside ? ' outside-isolation' : ''}${drag?.over === n.id ? ` drop-${drag.pos}` : ''}`}
            style={{ paddingLeft: 4 + depth * 14 }}
            data-testid="layer-row"
            data-id={n.id}
            data-name={n.name}
            data-type={n.type}
            draggable={false}
            onPointerDown={(e) => {
              if ((e.target as HTMLElement).closest('button,input')) return;
              setDrag({ id: n.id, over: null, pos: 'above' });
            }}
            onPointerMove={(e) => {
              if (!drag || !e.buttons) return;
              const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
              const f = (e.clientY - r.top) / r.height;
              setDrag({ ...drag, over: n.id, pos: n.type === 'group' && f > 0.3 && f < 0.7 ? 'inside' : f < 0.5 ? 'above' : 'below' });
            }}
            onClick={(e) => click(e, n.id)}
            onDoubleClick={() => setRename(n.id)}
          >
            {n.type === 'group' ? (
              <button type="button" className="icon-btn small tw" aria-label={t('label.expand')} onClick={(e) => { e.stopPropagation(); const c = new Set(collapsed); if (c.has(n.id)) c.delete(n.id); else c.add(n.id); setCollapsed(c); }}>
                <Icon name={collapsed.has(n.id) ? 'chevronRight' : 'chevronDown'} size={12} />
              </button>
            ) : (
              <span className="tw" />
            )}
            <button type="button" className="icon-btn small" aria-label={t(n.visible ? 'action.hide' : 'action.show')} data-testid="layer-visibility" title={t('action.soloLayer')} onClick={(e) => { e.stopPropagation(); engine.guard(() => (e.altKey ? soloVisibility(engine, n.id) : setNodeProps(engine, [n.id], { visible: !n.visible }))); }}>
              <Icon name={n.visible ? 'eye' : 'eyeOff'} size={14} />
            </button>
            {n.clipped && <span className="clip-arrow" title={t('label.clipped')}>↳</span>}
            <span
              className={`thumb-wrap${!s.maskTarget || !sel.has(n.id) ? ' target' : ''}`}
              title={t('label.layerContent')}
              onClick={(e) => {
                const mod = isMac() ? e.metaKey : e.ctrlKey;
                if (mod) {
                  e.stopPropagation();
                  engine.guard(() => selectionFromLayer(engine, n.id));
                } else if (n.mask) {
                  e.stopPropagation();
                  setMaskTarget(engine, n.id, false);
                }
              }}
            >
              {n.type === 'adjustment' ? <Icon name="adjust" size={16} /> : <Thumb s={s} id={n.id} />}
            </span>
            {n.mask && (
              <span className={`thumb-wrap${s.maskTarget && sel.has(n.id) ? ' target' : ''}${!n.mask.enabled ? ' disabled' : ''}`} title={t('label.layerMask')} data-testid="mask-thumb" onClick={(e) => { e.stopPropagation(); setMaskTarget(engine, n.id, true); }}>
                <MaskThumb s={s} n={n} />
              </span>
            )}
            {n.vectorMask && <Icon name="path" size={12} title={t('label.vectorMask')} />}
            <Icon name={n.type === 'group' && n.live ? (n.live.kind === 'blend' ? 'blend' : n.live.kind === 'livePaint' ? 'livePaint' : 'repeat') : ICON[n.type]} size={12} />
            {rename === n.id ? (
              <input
                className="rename"
                autoFocus
                defaultValue={n.name}
                onBlur={(e) => {
                  engine.guard(() => setNodeProps(engine, [n.id], { name: e.target.value || n.name }));
                  setRename(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                  if (e.key === 'Escape') setRename(null);
                }}
              />
            ) : (
              <span className="layer-name">{n.name}</span>
            )}
            {n.effects.some((x) => x.enabled) && <span className="fx-badge">fx</span>}
            <button type="button" className={`icon-btn small lock${n.locked ? ' on' : ''}`} aria-label={t(n.locked ? 'action.unlock' : 'action.lock')} onClick={(e) => { e.stopPropagation(); engine.guard(() => setNodeProps(engine, [n.id], { locked: !n.locked })); }}>
              <Icon name={n.locked ? 'lock' : 'unlock'} size={13} />
            </button>
          </div>
          );
        })}
        {!rows.length && <div className="empty">{t('layers.empty')}</div>}
      </div>
      <div className="row tight panel-foot">
        <IconButton icon="raster" small label={t('cmd.layer.newPixel')} onClick={() => engine.guard(() => newRasterLayer(engine))} testId="new-pixel-layer" />
        <IconButton icon="folder" small label={t('cmd.layer.newGroup')} onClick={() => runCommand(engine, 'layer.newGroup')} />
        <IconButton icon="mask" small label={t('cmd.layer.mask.reveal')} disabled={!primary || !!primary.mask} onClick={() => engine.guard(() => addLayerMask(engine, s.rasterSelection ? 'selection' : 'reveal'))} testId="add-mask" />
        <IconButton icon="adjust" small label={t('cmd.layer.adjustment.hueSaturation')} onClick={() => runCommand(engine, 'layer.adjustment.hueSaturation')} />
        <IconButton icon="fx" small label={t('cmd.effect.dropShadow')} disabled={!primary} onClick={() => runCommand(engine, 'effect.dropShadow')} />
        <IconButton icon="trash" small label={t('action.delete')} disabled={!primary} onClick={() => engine.guard(() => deleteSelection(engine))} testId="delete-layer" />
      </div>
    </div>
  );
}

/**
 * A percentage typed in an opacity field as a 0–1 fraction, or null while the field is empty or
 * not a number yet: clearing the field to type a new value must not make the layer invisible.
 */
export function percentOf(text: string): number | null {
  if (!text.trim()) return null;
  const v = Number(text);
  return Number.isFinite(v) ? Math.max(0, Math.min(100, v)) / 100 : null;
}

/**
 * The Layers panel's opacity fields: they change the layer as a number is typed, and while the
 * field is being edited it shows what was typed (an emptied field stays empty instead of jumping
 * to 0 % or back to the old value, so "select all, Backspace, 40" gives 40 %).
 */
function PercentInput(props: { value: number | ''; disabled?: boolean; testId: string; ariaLabel?: string; onValue: (fraction: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      type="number"
      min={0}
      max={100}
      data-testid={props.testId}
      aria-label={props.ariaLabel}
      value={draft ?? props.value}
      disabled={props.disabled}
      onChange={(e) => {
        setDraft(e.target.value);
        const v = percentOf(e.target.value);
        if (v !== null) props.onValue(v);
      }}
      onBlur={() => setDraft(null)}
    />
  );
}
