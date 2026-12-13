import type { RGBA } from '../../core/document/types';
import { hslToRgb, rgbToHsl } from '../../engine/raster/color';

/**
 * Color Guide: colours that go with a base colour by a harmony rule (hue
 * turned round the colour wheel, saturation and lightness kept), and for each
 * of them a row of shades and tints. Everything is computed here from the
 * base colour; nothing is fetched.
 */
export const GUIDE_RULES = ['complementary', 'analogous', 'triad', 'splitComplementary', 'tetrad', 'monochromatic'] as const;
export type GuideRule = (typeof GUIDE_RULES)[number];

const HUE_TURNS: Record<Exclude<GuideRule, 'monochromatic'>, number[]> = {
  complementary: [0, 180],
  analogous: [-30, 0, 30],
  triad: [0, 120, 240],
  splitComplementary: [0, 150, 210],
  tetrad: [0, 90, 180, 270],
};

const fromHsl = (h: number, s: number, l: number, a: number): RGBA => {
  const [r, g, b] = hslToRgb(h, Math.max(0, Math.min(1, s)), Math.max(0, Math.min(1, l)));
  return { r: Math.round(r), g: Math.round(g), b: Math.round(b), a };
};

/** The rule's colours, the base colour among them (first, except Analogous where it is in the middle). */
export function harmony(base: RGBA, rule: GuideRule): RGBA[] {
  const [h, s, l] = rgbToHsl(base.r, base.g, base.b);
  if (rule === 'monochromatic') return [-0.3, -0.15, 0, 0.15, 0.3].map((d) => (d === 0 ? { ...base } : fromHsl(h, s, l + d, base.a)));
  return HUE_TURNS[rule].map((turn) => (turn === 0 ? { ...base } : fromHsl(h + turn, s, l, base.a)));
}

/** Shades (darker, left) to tints (lighter, right) of one colour; `steps` on each side, the colour itself in the middle. */
export function shadesAndTints(c: RGBA, steps = 3): RGBA[] {
  const [h, s, l] = rgbToHsl(c.r, c.g, c.b);
  const out: RGBA[] = [];
  for (let i = steps; i >= 1; i--) out.push(fromHsl(h, s, l * (1 - i / (steps + 1)), c.a));
  out.push({ ...c });
  for (let i = 1; i <= steps; i++) out.push(fromHsl(h, s, l + (1 - l) * (i / (steps + 1)), c.a));
  return out;
}
