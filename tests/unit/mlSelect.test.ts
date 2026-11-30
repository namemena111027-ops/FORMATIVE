import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { checkModelBytes, resampleMask, segmentObject, OBJECT_MODEL } from '../../src/features/mlSelect';

describe('Object Selection support code (RAS-20)', () => {
  it('the shipped model file is exactly the reviewed one; any other bytes are refused', async () => {
    const bytes = new Uint8Array(readFileSync('public/ml/magic_touch.tflite'));
    expect(bytes.byteLength).toBe(OBJECT_MODEL.bytes);
    await expect(checkModelBytes(bytes)).resolves.toBeUndefined();
    const tampered = bytes.slice();
    tampered[1000] ^= 1;
    await expect(checkModelBytes(tampered)).rejects.toThrow('error.mlModelIntegrity');
    await expect(checkModelBytes(bytes.slice(0, 100))).rejects.toThrow('error.mlModelIntegrity');
  });

  it('confidence masks are resampled bilinearly to the image size and thresholded at 0.5', () => {
    // 2×2 mask: left column object, right column background
    const m = new Float32Array([1, 0, 1, 0]);
    const out = resampleMask(m, 2, 2, 8, 2);
    expect(Array.from(out.slice(0, 8))).toEqual([255, 255, 255, 255, 0, 0, 0, 0]);
    // all 0.4 → nothing selected; all 0.6 → everything
    expect(resampleMask(new Float32Array(4).fill(0.4), 2, 2, 5, 5).some((v) => v)).toBe(false);
    expect(resampleMask(new Float32Array(4).fill(0.6), 2, 2, 5, 5).every((v) => v === 255)).toBe(true);
  });

  it('a click outside the image is refused before anything is loaded', async () => {
    await expect(segmentObject({ width: 10, height: 10, channels: 4, data: new Uint8ClampedArray(400) }, 12, 3)).rejects.toThrow('error.objectSelectOutside');
  });
});
