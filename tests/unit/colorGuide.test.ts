/** Color Guide: harmony rules and shade/tint rows computed from a base colour. */
import { describe, expect, it } from 'vitest';
import { GUIDE_RULES, harmony, shadesAndTints } from '../../src/app/ops/colorGuide';
import { rgbToHsl } from '../../src/engine/raster/color';

const red = { r: 255, g: 0, b: 0, a: 1 };
const hue = (c: { r: number; g: number; b: number }) => Math.round(rgbToHsl(c.r, c.g, c.b)[0]) % 360;

describe('color guide', () => {
  it('turns the hue round the wheel for each rule and keeps the base colour', () => {
    expect(harmony(red, 'complementary').map(hue)).toEqual([0, 180]);
    expect(harmony(red, 'analogous').map(hue)).toEqual([330, 0, 30]);
    expect(harmony(red, 'triad').map(hue)).toEqual([0, 120, 240]);
    expect(harmony(red, 'splitComplementary').map(hue)).toEqual([0, 150, 210]);
    expect(harmony(red, 'tetrad').map(hue)).toEqual([0, 90, 180, 270]);
    for (const rule of GUIDE_RULES) expect(harmony(red, rule)).toContainEqual(red);
  });

  it('monochromatic keeps the hue and changes the lightness', () => {
    const row = harmony({ r: 40, g: 120, b: 200, a: 1 }, 'monochromatic');
    expect(row).toHaveLength(5);
    const ls = row.map((c) => rgbToHsl(c.r, c.g, c.b)[2]);
    for (let i = 1; i < ls.length; i++) expect(ls[i]).toBeGreaterThan(ls[i - 1]);
    for (const c of row) expect(Math.abs(hue(c) - 210)).toBeLessThanOrEqual(1);
  });

  it('shades darken to the left and tints lighten to the right of the colour', () => {
    const c = { r: 40, g: 120, b: 200, a: 0.5 };
    const row = shadesAndTints(c, 3);
    expect(row).toHaveLength(7);
    expect(row[3]).toEqual(c);
    const ls = row.map((x) => rgbToHsl(x.r, x.g, x.b)[2]);
    for (let i = 1; i < ls.length; i++) expect(ls[i]).toBeGreaterThan(ls[i - 1]);
    for (const x of row) expect(x.a).toBe(0.5);
  });

  it('greys have no hue to turn: every rule gives greys', () => {
    for (const rule of GUIDE_RULES) for (const c of harmony({ r: 128, g: 128, b: 128, a: 1 }, rule)) expect(c.r === c.g && c.g === c.b).toBe(true);
  });
});
