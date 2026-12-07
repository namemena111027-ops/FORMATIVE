/**
 * Gradient midpoints (takeover §9.3, format v16): the blend curve, the stops
 * handed to linear renderers, and splitting, removing and reversing stops
 * without changing the look.
 */
import { describe, expect, it } from 'vitest';
import type { GradientStop } from '../../src/core/document/types';
import { blendAt, gradientColorAt, hasMidpoints, MIDPOINT_MAX, MIDPOINT_MIN, removeStopAt, renderStops, reverseStops, setMidpoint, splitAt } from '../../src/core/document/gradients';

const black = { r: 0, g: 0, b: 0, a: 1 };
const white = { r: 255, g: 255, b: 255, a: 1 };
const red = { r: 255, g: 0, b: 0, a: 1 };

/** the colour a linear renderer draws at t from these stops */
function linear(stops: GradientStop[], t: number) {
  if (t <= stops[0].offset) return stops[0].color.r;
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i], b = stops[i + 1];
    if (t <= b.offset) {
      const k = b.offset > a.offset ? (t - a.offset) / (b.offset - a.offset) : 1;
      return a.color.r + (b.color.r - a.color.r) * k;
    }
  }
  return stops[stops.length - 1].color.r;
}

describe('gradient midpoints', () => {
  it('the blend is half way at the midpoint, straight when centred, and runs from 0 to 1', () => {
    for (const m of [0.13, 0.3, 0.5, 0.7, 0.87]) {
      expect(blendAt(m, m)).toBeCloseTo(0.5, 9);
      expect(blendAt(0, m)).toBe(0);
      expect(blendAt(1, m)).toBe(1);
    }
    expect(blendAt(0.25, 0.5)).toBe(0.25);
    const stops: GradientStop[] = [{ offset: 0.2, color: black, midpoint: 0.25 }, { offset: 0.6, color: white }];
    // the midpoint is a quarter of the way from 0.2 to 0.6: at 0.3 the colour is half grey
    expect(gradientColorAt(stops, 0.3).r).toBeCloseTo(127.5, 6);
    expect(gradientColorAt(stops, 0.1).r).toBe(0);
    expect(gradientColorAt(stops, 0.9).r).toBe(255);
  });

  it('render stops: none added without midpoints; with one, a linear renderer stays within 2% of the curve everywhere', () => {
    const plain: GradientStop[] = [{ offset: 1, color: white }, { offset: 0, color: black }];
    expect(renderStops(plain)).toEqual([{ offset: 0, color: black }, { offset: 1, color: white }]);
    expect(hasMidpoints(plain)).toBe(false);
    for (const m of [MIDPOINT_MIN, 0.3, 0.7, MIDPOINT_MAX]) {
      const st: GradientStop[] = [{ offset: 0.1, color: black, midpoint: m }, { offset: 0.9, color: white }];
      expect(hasMidpoints(st)).toBe(true);
      const r = renderStops(st);
      expect(r[0]).toEqual({ offset: 0.1, color: black });
      expect(r[r.length - 1]).toEqual({ offset: 0.9, color: white });
      expect(r.every((s, i) => i === 0 || s.offset > r[i - 1].offset)).toBe(true);
      expect(r.some((s) => 'midpoint' in s)).toBe(false);
      let worst = 0;
      for (let k = 0; k <= 2000; k++) {
        const t = k / 2000;
        worst = Math.max(worst, Math.abs(linear(r, t) - gradientColorAt(st, t).r));
      }
      expect(worst, `m=${m}`).toBeLessThan(255 * 0.02);
    }
    // the last stop's midpoint means nothing
    expect(hasMidpoints([{ offset: 0, color: black }, { offset: 1, color: white, midpoint: 0.2 }])).toBe(false);
  });

  it('a stop added on an off-centre stretch keeps the look exactly', () => {
    const st: GradientStop[] = [{ offset: 0, color: black, midpoint: 0.25 }, { offset: 1, color: white }];
    const { stops, index } = splitAt(st, 0.4);
    expect(index).toBe(1);
    expect(stops).toHaveLength(3);
    let worst = 0;
    for (let k = 0; k <= 1000; k++) worst = Math.max(worst, Math.abs(gradientColorAt(stops, k / 1000).r - gradientColorAt(st, k / 1000).r));
    // only the new stop's colour is rounded to whole numbers
    expect(worst).toBeLessThan(0.6);
    // on a straight stretch: the new stop has the colour there and no midpoint
    const { stops: s2 } = splitAt([{ offset: 0, color: black }, { offset: 1, color: white }], 0.5);
    expect(s2[1]).toEqual({ offset: 0.5, color: { r: 128, g: 128, b: 128, a: 1 } });
    // outside the stops: added at the end with the end colour
    const { stops: s3, index: i3 } = splitAt([{ offset: 0.2, color: black }, { offset: 0.8, color: red }], 0.95);
    expect(i3).toBe(2);
    expect(s3[2].color).toEqual(red);
  });

  it('removing a stop joins its stretches into a straight one; at least two stops stay', () => {
    const st: GradientStop[] = [{ offset: 0, color: black, midpoint: 0.3 }, { offset: 0.5, color: red, midpoint: 0.7 }, { offset: 1, color: white }];
    expect(removeStopAt(st, 1)).toEqual([{ offset: 0, color: black }, { offset: 1, color: white }]);
    expect(removeStopAt(st, 2)).toEqual([{ offset: 0, color: black, midpoint: 0.3 }, { offset: 0.5, color: red }]);
    expect(removeStopAt(st.slice(0, 2), 0)).toBeNull();
  });

  it('reversing mirrors the gradient exactly, midpoints included; reversing twice gives it back', () => {
    const st: GradientStop[] = [{ offset: 0, color: black, midpoint: 0.3 }, { offset: 0.4, color: red, midpoint: 0.8 }, { offset: 1, color: white }];
    const rv = reverseStops(st);
    for (let k = 0; k <= 100; k++) {
      const t = k / 100;
      const a = gradientColorAt(rv, t), b = gradientColorAt(st, 1 - t);
      expect(a.r).toBeCloseTo(b.r, 6);
      expect(a.g).toBeCloseTo(b.g, 6);
    }
    const back = reverseStops(rv);
    back.forEach((s, i) => {
      expect(s.offset).toBeCloseTo(st[i].offset, 12);
      expect(s.midpoint ?? 0.5).toBeCloseTo(st[i].midpoint ?? 0.5, 12);
    });
  });

  it('the panel sets a midpoint within 13%–87%; 50% leaves none stored', () => {
    const st: GradientStop[] = [{ offset: 0, color: black }, { offset: 1, color: white }];
    expect(setMidpoint(st, 0, 0.02)[0].midpoint).toBe(MIDPOINT_MIN);
    expect(setMidpoint(st, 0, 0.99)[0].midpoint).toBe(MIDPOINT_MAX);
    expect('midpoint' in setMidpoint(setMidpoint(st, 0, 0.3), 0, 0.5)[0]).toBe(false);
    expect(setMidpoint(st, 1, 0.3)).toEqual(st);
  });
});
