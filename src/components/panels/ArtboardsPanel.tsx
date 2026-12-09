import { useState } from 'react';
import { useEngine, useSession, useTr } from '../context';
import { IconButton } from '../ui/controls';
import { activateArtboard, deleteArtboard, moveArtboard, newArtboard, renameArtboard } from '../../app/ops/document';
import type { ID } from '../../core/document/types';
import { fromPx } from '../../core/document/units';

/**
 * Artboards panel (Illustrator: Window ▸ Artboards): every artboard in order
 * (the number is its page in a PDF and its place in "export all artboards").
 * Click makes an artboard the active one; the magnifier shows it; double-click
 * the name to rename it; move up / down, new and delete at the bottom.
 */
export function ArtboardsPanel() {
  const engine = useEngine();
  const t = useTr();
  const s = useSession();
  const [rename, setRename] = useState<ID | null>(null);
  if (!s) return <div className="empty">{t('panel.noDocument')}</div>;
  const list = s.doc.artboards;
  const active = s.artboardId && list.some((a) => a.id === s.artboardId) ? s.artboardId : list[0]?.id;
  const g = (f: () => void) => engine.guard(f);
  const i = list.findIndex((a) => a.id === active);
  const size = (v: number) => `${Math.round(fromPx(v, s.doc.units, s.doc.ppi) * 100) / 100}`;
  return (
    <div className="artboards-panel" data-testid="artboards-panel">
      <ul className="artboard-list" aria-label={t('panel.artboards')}>
        {list.map((a, k) => (
          <li key={a.id} className={`artboard-item${a.id === active ? ' current' : ''}`} data-testid="artboard-item">
            {rename === a.id ? (
              <input
                className="rename"
                data-testid="artboard-rename"
                aria-label={t('artboards.rename')}
                defaultValue={a.name}
                autoFocus
                onBlur={(e) => {
                  const v = e.currentTarget.value;
                  setRename(null);
                  g(() => renameArtboard(engine, a.id, v));
                }}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Enter') e.currentTarget.blur();
                  if (e.key === 'Escape') {
                    e.currentTarget.value = a.name;
                    e.currentTarget.blur();
                  }
                }}
              />
            ) : (
              <button
                type="button"
                className="artboard-label"
                data-testid={`artboard-name-${k}`}
                aria-current={a.id === active ? 'true' : undefined}
                title={t('artboards.renameHint')}
                onClick={() => g(() => activateArtboard(engine, a.id))}
                onDoubleClick={() => !s.readOnly && setRename(a.id)}
                onKeyDown={(e) => {
                  if (e.key === 'F2' && !s.readOnly) {
                    e.preventDefault();
                    setRename(a.id);
                  }
                }}
              >
                {k + 1}. {a.name}
              </button>
            )}
            <span className="artboard-size muted small">
              {size(a.width)} × {size(a.height)}
            </span>
            <IconButton icon="zoom" small label={t('artboards.show', a.name)} testId={`artboard-show-${k}`} onClick={() => g(() => activateArtboard(engine, a.id, true))} />
          </li>
        ))}
      </ul>
      <div className="panel-foot">
        <IconButton icon="chevronUp" small label={t('artboards.moveUp')} disabled={i <= 0 || s.readOnly} testId="artboard-move-up" onClick={() => active && g(() => moveArtboard(engine, active, -1))} />
        <IconButton icon="chevronDown" small label={t('artboards.moveDown')} disabled={i < 0 || i >= list.length - 1 || s.readOnly} testId="artboard-move-down" onClick={() => active && g(() => moveArtboard(engine, active, 1))} />
        <IconButton icon="plus" small label={t('artboards.new')} disabled={s.readOnly} testId="artboard-new" onClick={() => g(() => void newArtboard(engine))} />
        <IconButton icon="trash" small label={t('artboards.delete')} disabled={list.length <= 1 || s.readOnly} testId="artboard-delete" onClick={() => active && g(() => deleteArtboard(engine, active))} />
      </div>
    </div>
  );
}
