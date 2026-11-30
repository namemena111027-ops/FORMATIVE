import type { Tool } from './types';
import { apply, invert, type Mat } from '../core/geometry/matrix';
import { canvasBounds, layerPixels, maskToWorldSelection, mergedPixels } from '../app/ops/raster';
import { setPixelSelection } from '../app/ops/selection';
import type { PixelBuffer } from '../engine/raster/surface';
import { segmentObject } from '../features/mlSelect';

/**
 * Object Selection (RAS-20): click on an object and a machine-learning model
 * (MediaPipe MagicTouch, run locally — see features/mlSelect) selects it.
 * Shift adds to the selection, Alt subtracts; each click is one undo step.
 */
let busy = false;

export const objectSelectTool: Tool = {
  meta: { id: 'objectSelect', icon: 'objectSelect', workspaces: ['raster', 'hybrid', 'essentials', 'photo'], maturity: 'beta' },
  cursor: () => (busy ? 'progress' : 'crosshair'),
  down(ctx, e) {
    const s = ctx.session;
    if (!s || e.button !== 0 || busy) return;
    const src = ctx.engine.guard((): { buf: PixelBuffer; toWorld: Mat } => {
      if (ctx.engine.state.options.objectSelect.sampleMerged) {
        const r = canvasBounds(s.doc);
        return { buf: mergedPixels(s, r), toWorld: [1, 0, 0, 1, r.x, r.y] };
      }
      const id = s.activeLayer ?? s.selection[s.selection.length - 1];
      const n = id ? s.doc.nodes[id] : null;
      const px = n ? layerPixels(s, n) : null;
      if (!px) throw new Error('error.wandNeedsLayer');
      return px;
    });
    if (!src) return;
    const { buf, toWorld } = src;
    const p = apply(invert(toWorld) ?? [1, 0, 0, 1, 0, 0], e.world);
    const mode = e.alt ? 'subtract' : e.shift ? 'add' : 'replace';
    busy = true;
    ctx.engine.ui.requestRender();
    void ctx.engine
      .guardAsync(async () => {
        const mask = await segmentObject(buf, Math.floor(p.x), Math.floor(p.y));
        // the document may have been switched while the model ran
        if (ctx.engine.active() !== s) return;
        const sel = maskToWorldSelection(s.doc, mask, buf.width, buf.height, toWorld);
        setPixelSelection(ctx.engine, sel, mode, 'history.objectSelect');
      })
      .finally(() => {
        busy = false;
        ctx.engine.ui.requestRender();
      });
  },
};
