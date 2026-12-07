import { useEffect, useRef, useState } from 'react';
import { useEngine, useSession, useTr } from '../context';
import { IconButton, Row } from '../ui/controls';
import { Icon } from '../ui/Icon';
import type { GraphicStyle, ID } from '../../core/document/types';
import { createDocument, createPath } from '../../core/document/factory';
import { insertNode } from '../../core/document/tree';
import { rectSubPath } from '../../core/geometry/shapes';
import { renderRegion } from '../../engine/render/renderer';
import type { RenderResources } from '../../engine/render/resources';
import {
  applyGraphicStyle, breakGraphicStyleLink, deleteGraphicStyle, duplicateGraphicStyle, graphicStyles, newGraphicStyle, redefineGraphicStyle,
  renameGraphicStyle, selectionGraphicStyle,
} from '../../app/ops/graphicStyles';

/** a rounded square drawn with the style, as the panel's tile */
function StyleThumb({ st, res }: { st: GraphicStyle; res: RenderResources }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const g = c.getContext('2d');
    if (!g) return;
    g.clearRect(0, 0, c.width, c.height);
    try {
      const sample = createPath({ fillRule: 'nonzero', subpaths: [rectSubPath(7, 7, 22, 22, 5)] }, { fills: st.fills, strokes: st.strokes });
      sample.pathEffects = st.pathEffects;
      sample.effects = st.effects;
      sample.opacity = st.opacity;
      sample.blendMode = st.blendMode;
      sample.fillOpacity = st.fillOpacity;
      const doc = insertNode(createDocument({ width: 36, height: 36 }), sample);
      const { canvas } = renderRegion(doc, res, { region: { x: 0, y: 0, width: 36, height: 36 }, scale: c.width / 36, backgrounds: false });
      g.drawImage(canvas as CanvasImageSource, 0, 0);
    } catch {
      /* thumbnails are best-effort */
    }
  }, [st, res]);
  return <canvas ref={ref} width={72} height={72} className="gstyle-thumb" aria-hidden="true" />;
}

/**
 * Graphic Styles (Illustrator: Window ▸ Graphic Styles, Shift+F5 in the
 * Illustrator preset). Click a style to apply it to the selection (one undo
 * step); New saves the selected object's appearance; Redefine replaces the
 * chosen style with it, updating the objects that still show the old style.
 */
export function GraphicStylesPanel() {
  const engine = useEngine();
  const t = useTr();
  const s = useSession();
  const [chosen, setChosen] = useState<ID | null>(null);
  const [name, setName] = useState('');
  const list = s ? graphicStyles(s.doc) : [];
  const st = list.find((x) => x.id === chosen) ?? null;
  useEffect(() => setName(st?.name ?? ''), [st?.id, st?.name]);
  if (!s) return null;
  const g = (f: () => void) => engine.guard(f);
  const sel = engine.editableSelection();
  const current = selectionGraphicStyle(s.doc, sel);
  const linked = sel.some((id) => s.doc.nodes[id]?.graphicStyle);
  const commitName = () => st && name.trim() && name !== st.name && g(() => renameGraphicStyle(engine, st.id, name));
  return (
    <div className="gstyles-panel" data-testid="gstyles-panel">
      {list.length ? (
        <div className="gstyles" role="group" aria-label={t('panel.graphicStyles')}>
          {list.map((x, i) => (
            <button
              key={x.id}
              type="button"
              className={`gstyle${x.id === chosen ? ' chosen' : ''}${x.id === current ? ' current' : ''}`}
              title={x.name}
              aria-label={x.name}
              aria-pressed={x.id === chosen}
              data-testid={`gstyle-${i}`}
              onClick={() => {
                setChosen(x.id);
                if (sel.length) g(() => void applyGraphicStyle(engine, x.id));
              }}
            >
              <StyleThumb st={x} res={s.res} />
            </button>
          ))}
        </div>
      ) : (
        <div className="muted small">{t('gstyle.hint')}</div>
      )}
      <Row>
        <button type="button" className="btn small" data-testid="gstyle-new" disabled={!sel.length} onClick={() => g(() => setChosen(newGraphicStyle(engine, t('gstyle.defaultName', String(list.length + 1)))))}>
          <Icon name="plus" size={12} /> {t('gstyle.new')}
        </button>
        <button type="button" className="btn small" data-testid="gstyle-break" disabled={!linked} title={t('gstyle.breakLinkHint')} onClick={() => g(() => breakGraphicStyleLink(engine))}>
          {t('gstyle.breakLink')}
        </button>
      </Row>
      {st && (
        <div className="swatch-editor" data-testid="gstyle-editor">
          <label className="field">
            <span className="field-label">{t('label.name')}</span>
            <input
              value={name}
              data-testid="gstyle-name"
              onChange={(e) => setName(e.target.value)}
              onBlur={commitName}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
                else if (e.key === 'Escape') {
                  setName(st.name);
                  requestAnimationFrame(() => (document.activeElement as HTMLElement | null)?.blur());
                }
              }}
            />
          </label>
          <Row>
            <button type="button" className="btn small" data-testid="gstyle-redefine" disabled={!sel.length} title={t('gstyle.redefineHint')} onClick={() => g(() => void redefineGraphicStyle(engine, st.id))}>
              {t('gstyle.redefine')}
            </button>
            <button type="button" className="btn small" data-testid="gstyle-duplicate" onClick={() => g(() => setChosen(duplicateGraphicStyle(engine, st.id, t('gstyle.copySuffix'))))}>
              {t('gstyle.duplicate')}
            </button>
            <IconButton
              icon="trash"
              small
              label={t('gstyle.delete')}
              testId="gstyle-delete"
              onClick={() =>
                g(() => {
                  deleteGraphicStyle(engine, st.id);
                  setChosen(null);
                })
              }
            />
          </Row>
        </div>
      )}
    </div>
  );
}
