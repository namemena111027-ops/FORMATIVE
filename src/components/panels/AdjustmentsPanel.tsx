import { useEngine, useSession, useTr } from '../context';
import { AdjustmentControls } from './AdjustmentControls';
import type { AdjustmentNode } from '../../core/document/types';
import { ADJUSTMENT_KINDS, runCommand } from '../../app/commands';
import { updateAdjustment } from '../../app/ops/layers';

/**
 * Adjustments panel (raster and photo workspaces): one button per adjustment
 * kind adds an adjustment layer (the same commands as Layer ▸ New Adjustment
 * Layer, one undo step each); the selected adjustment layer is edited below.
 */
export function AdjustmentsPanel() {
  const engine = useEngine();
  const t = useTr();
  const s = useSession();
  if (!s) return <div className="empty">{t('panel.noDocument')}</div>;
  const sel = engine.selectedNodes();
  const a = sel.length === 1 && sel[0].type === 'adjustment' ? (sel[0] as AdjustmentNode) : null;
  return (
    <div className="adjustments" data-testid="adjustments-panel">
      <div className="adjustment-grid" role="group" aria-label={t('adjustments.add')}>
        {ADJUSTMENT_KINDS.map((k) => (
          <button
            key={k}
            type="button"
            className={`btn small adjustment-add${a?.adjustment.kind === k ? ' current' : ''}`}
            title={t('adjustments.addKind', t(`adjkind.${k}`))}
            aria-label={t('adjustments.addKind', t(`adjkind.${k}`))}
            onClick={() => runCommand(engine, `layer.adjustment.${k}`)}
            data-testid={`adjustment-add-${k}`}
          >
            {t(`adjkind.${k}`)}
          </button>
        ))}
      </div>
      {a ? (
        <div className="adjustment-edit" data-testid="adjustments-edit">
          <div className="sub-title">
            {t(`adjkind.${a.adjustment.kind}`)} <span className="muted">· {a.name}</span>
          </div>
          <AdjustmentControls value={a.adjustment} onChange={(adj) => engine.guard(() => updateAdjustment(engine, a.id, adj))} />
        </div>
      ) : (
        <p className="muted small adjustment-hint">{t('adjustments.hint')}</p>
      )}
    </div>
  );
}
