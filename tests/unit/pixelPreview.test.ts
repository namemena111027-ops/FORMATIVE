/**
 * View ▸ Pixel Preview (takeover §2.3): the document pixels behind the view,
 * on the active artboard's pixel grid (a fractional artboard origin moves the
 * grid with it), the whole view covered also when it is rotated; nothing when
 * the region would be too large or the view cannot be inverted.
 */
import { describe, expect, it } from 'vitest';
import { MAX_PIXELS, pixelPreviewRegion } from '../../src/engine/render/pixelPreview';
import { compose, rotation, scaling, translate } from '../../src/core/geometry/matrix';

describe('Pixel Preview region', () => {
  it('covers the visible world on whole pixels of the grid at the origin', () => {
    // 800%: device (0..100, 0..80) shows world (2.5..15, 4.5..14.5)
    expect(pixelPreviewRegion([8, 0, 0, 8, -20, -36], 100, 80, 0, 0)).toEqual({ x: 2, y: 4, width: 13, height: 11 });
    // an artboard at (40.25, -9.5): the grid is shifted by the same fraction
    expect(pixelPreviewRegion([8, 0, 0, 8, -20, -36], 100, 80, 40.25, -9.5)).toEqual({ x: 2.25, y: 4.5, width: 13, height: 10 });
  });

  it('a rotated view: the region holds all four corners', () => {
    const view = compose(translate(50, 50), rotation(Math.PI / 4), scaling(4));
    const r = pixelPreviewRegion(view, 100, 100, 0, 0)!;
    // the corners are at a distance of 50·√2 / 4 ≈ 17.7 world units from the world origin, on the axes
    expect(r).toEqual({ x: -18, y: -18, width: 36, height: 36 });
  });

  it('no region when it would be too large, or when the view is singular', () => {
    expect(pixelPreviewRegion([0.01, 0, 0, 0.01, 0, 0], 1000, 1000, 0, 0)).toBeNull();
    const side = Math.floor(Math.sqrt(MAX_PIXELS));
    expect(pixelPreviewRegion([1, 0, 0, 1, 0, 0], side, side, 0, 0)).toEqual({ x: 0, y: 0, width: side, height: side });
    expect(pixelPreviewRegion([0, 0, 0, 0, 0, 0], 100, 100, 0, 0)).toBeNull();
  });
});
