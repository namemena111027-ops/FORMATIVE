/**
 * PSD export's PackBits (RLE) rows, decoded by an independent decoder written
 * from the format's definition: n ≥ 0 copies n+1 literal bytes, n in -127…-1
 * repeats the next byte 1-n times, -128 is skipped. The layered file itself is
 * checked in the browser (tests/e2e/psdExport.spec.ts) by ag-psd and by our importer.
 */
import { describe, expect, it } from 'vitest';
import { packBits } from '../../src/features/psdExport';

function unpack(src: Uint8Array): number[] {
  const out: number[] = [];
  for (let i = 0; i < src.length; ) {
    const n = (src[i++] << 24) >> 24;
    if (n >= 0) {
      for (let k = 0; k <= n; k++) out.push(src[i++]);
    } else if (n !== -128) {
      const v = src[i++];
      for (let k = 0; k < 1 - n; k++) out.push(v);
    }
  }
  return out;
}

describe('PSD export PackBits', () => {
  const cases: Array<[string, number[]]> = [
    ['one byte', [7]],
    ['two equal', [3, 3]],
    ['a run', Array(10).fill(200)],
    ['a run longer than 128', Array(300).fill(1)],
    ['literals longer than 128', Array.from({ length: 300 }, (_, i) => i % 251)],
    ['mixed', [1, 2, 3, 3, 3, 3, 4, 5, 5, 6, 6, 6, 7]],
    ['run at the end', [9, 8, 7, 7, 7]],
  ];
  for (const [name, row] of cases)
    it(`round-trips ${name}`, () => {
      expect(unpack(packBits(new Uint8Array(row)))).toEqual(row);
    });

  it('round-trips random rows and compresses flat ones', () => {
    let seed = 42;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) >>> 16) & 255;
    for (let t = 0; t < 200; t++) {
      const len = 1 + (rnd() * 7) % 700;
      const row = new Uint8Array(len);
      // stretches of noise and of repeated values
      for (let i = 0; i < len; ) {
        const v = rnd(), span = 1 + (rnd() % 20);
        const flat = rnd() & 1;
        for (let k = 0; k < span && i < len; k++, i++) row[i] = flat ? v : rnd();
      }
      const packed = packBits(row);
      expect(unpack(packed)).toEqual(Array.from(row));
      // PackBits never grows a row by more than one byte per 128
      expect(packed.length).toBeLessThanOrEqual(len + Math.ceil(len / 128));
    }
    expect(packBits(new Uint8Array(1000)).length).toBeLessThan(20);
  });
});
