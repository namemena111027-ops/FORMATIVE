import { Fragment } from 'react';
import { useEditor, useEngine, useTr } from './context';
import { Icon } from './ui/Icon';
import { exitIsolation, isolationPath } from '../app/ops/isolation';
import type { ID } from '../core/document/types';

/**
 * The bar above the canvas in isolation mode: a back button (one level up)
 * and the way from the document to the isolated group; each outer level can
 * be clicked to go back to it.
 */
export function IsolationBar() {
  const engine = useEngine();
  const t = useTr();
  useEditor((st) => st.rev);
  useEditor((st) => st.activeId);
  const s = engine.active();
  const path = s ? isolationPath(s) : [];
  if (!s || !path.length) return null;
  const name = (id: ID) => s.doc.nodes[id]?.name || t('isolation.group');
  const go = (to: 'up' | 'all' | ID) => {
    exitIsolation(engine, to);
    engine.ui.requestRender();
  };
  return (
    <nav className="isolation-bar" data-testid="isolation-bar" aria-label={t('isolation.bar')} onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
      <button type="button" className="iso-back" data-testid="isolation-back" aria-label={t('isolation.back')} title={t('isolation.back')} onClick={() => go('up')}>
        <Icon name="chevronLeft" size={14} />
      </button>
      <button type="button" className="iso-crumb" data-testid="isolation-crumb-root" onClick={() => go('all')}>
        {t('isolation.root')}
      </button>
      {path.map((id, i) => (
        <Fragment key={id}>
          <span className="iso-sep" aria-hidden="true">
            ›
          </span>
          {i === path.length - 1 ? (
            <span className="iso-crumb current" data-testid="isolation-current" aria-current="location">
              {name(id)}
            </span>
          ) : (
            <button type="button" className="iso-crumb" data-testid={`isolation-crumb-${i}`} onClick={() => go(id)}>
              {name(id)}
            </button>
          )}
        </Fragment>
      ))}
    </nav>
  );
}
