/**
 * Opacity mask arithmetic (takeover §12.4). The mask artwork is drawn over a
 * background (black with Clip, white without) into a canvas the size of the
 * masked object's layer; each layer pixel's alpha is then multiplied by the
 * mask pixel's luminance (inverted with Invert Mask). The coefficients are
 * those of SVG / CSS luminance masks (sRGB values), so an exported SVG mask
 * gives the same result in a browser.
 */
export const LUMA = [0.2125, 0.7154, 0.0721] as const;

export function luminance(r: number, g: number, b: number): number {
  return LUMA[0] * r + LUMA[1] * g + LUMA[2] * b;
}

/** `layer` and `mask` are RGBA (not premultiplied) of the same size; the mask is opaque (drawn over its background). */
export function multiplyByLuminance(layer: Uint8ClampedArray, mask: Uint8ClampedArray, inverted: boolean): void {
  for (let i = 0; i < layer.length; i += 4) {
    if (!layer[i + 3]) continue;
    let l = luminance(mask[i], mask[i + 1], mask[i + 2]);
    if (inverted) l = 255 - l;
    layer[i + 3] = Math.round((layer[i + 3] * l) / 255);
  }
}
