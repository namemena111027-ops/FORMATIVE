export type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;
export type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Create a 2D canvas (OffscreenCanvas when available, so it also works in workers). */
export function createCanvas(w: number, h: number): AnyCanvas {
  const W = Math.max(1, Math.ceil(w));
  const H = Math.max(1, Math.ceil(h));
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(W, H);
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  return c;
}

export function ctx2d(c: AnyCanvas, opts?: CanvasRenderingContext2DSettings): Ctx2D {
  const ctx = (c as HTMLCanvasElement).getContext('2d', opts) as Ctx2D | null;
  if (!ctx) throw new Error('Canvas 2D context unavailable (resource limit reached?)');
  return ctx;
}

/** Hard cap on intermediate layer size to avoid exhausting GPU memory (§85). */
export const MAX_LAYER_PIXELS = 8192 * 8192;
