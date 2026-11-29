import { describe, expect, it } from 'vitest';
import { apply, compose, decompose, invert, multiply, recompose, rotation, scaling, skewing, translate, IDENTITY, matEquals, about } from '../../src/core/geometry/matrix';

function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 0xffffffff);
}

describe('matrix', () => {
  it('applies translate/scale/rotate in the right order', () => {
    const m = compose(translate(10, 20), rotation(Math.PI / 2), scaling(2));
    const p = apply(m, { x: 1, y: 0 });
    expect(p.x).toBeCloseTo(10, 9);
    expect(p.y).toBeCloseTo(22, 9);
  });

  it('inverse(M) * M ≈ I for random invertible matrices (property test)', () => {
    const r = rng(42);
    for (let i = 0; i < 500; i++) {
      const m = compose(translate(r() * 2000 - 1000, r() * 2000 - 1000), rotation(r() * 7), skewing(r() - 0.5, 0), scaling(0.1 + r() * 5, 0.1 + r() * 5));
      const inv = invert(m)!;
      expect(inv).not.toBeNull();
      expect(matEquals(multiply(inv, m), IDENTITY, 1e-9)).toBe(true);
      const p = { x: r() * 1e4, y: r() * 1e4 };
      const back = apply(inv, apply(m, p));
      expect(back.x).toBeCloseTo(p.x, 6);
      expect(back.y).toBeCloseTo(p.y, 6);
    }
  });

  it('returns null for degenerate matrices instead of NaN', () => {
    expect(invert([0, 0, 0, 0, 5, 5])).toBeNull();
    expect(invert([1, 2, 2, 4, 0, 0])).toBeNull();
    expect(invert([NaN, 0, 0, 1, 0, 0])).toBeNull();
  });

  it('decompose → recompose round-trips', () => {
    const r = rng(7);
    for (let i = 0; i < 200; i++) {
      const m = compose(translate(r() * 100, r() * 100), rotation(r() * 6 - 3), skewing((r() - 0.5) * 1.2, 0), scaling(0.2 + r() * 3, (r() > 0.5 ? 1 : -1) * (0.2 + r() * 3)));
      expect(matEquals(recompose(decompose(m)), m, 1e-9)).toBe(true);
    }
  });

  it('about() keeps the pivot fixed', () => {
    const m = about(rotation(1.2), { x: 50, y: 70 });
    const p = apply(m, { x: 50, y: 70 });
    expect(p.x).toBeCloseTo(50, 9);
    expect(p.y).toBeCloseTo(70, 9);
  });
});
