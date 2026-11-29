import type { PixelBuffer } from '../engine/raster/surface';
import { gaussianBlur, boxBlur, motionBlur, radialBlur, sharpen, unsharpMask, highPass, addNoise, median, denoise } from '../engine/filters/filters';
import { applyAdjustment } from '../engine/filters/adjustments';
import type { Adjustment } from '../core/document/types';

export interface FilterParam {
  key: string;
  type: 'number' | 'boolean' | 'select';
  min?: number;
  max?: number;
  step?: number;
  default: number | boolean | string;
  options?: string[];
  unit?: string;
}

export interface FilterDef {
  id: string;
  /** i18n key */
  label: string;
  category: 'blur' | 'sharpen' | 'noise' | 'stylize' | 'adjust';
  params: FilterParam[];
  run(buf: PixelBuffer, p: Record<string, number | boolean | string>): PixelBuffer;
  maturity: 'stable' | 'beta';
}

const n = (v: unknown) => Number(v);

/** Pure filter registry, shared by the UI thread and the filter worker (§9). */
export const FILTERS: FilterDef[] = [
  { id: 'gaussianBlur', label: 'filter.gaussianBlur', category: 'blur', maturity: 'stable', params: [{ key: 'radius', type: 'number', min: 0.1, max: 250, step: 0.1, default: 4, unit: 'px' }], run: (b, p) => gaussianBlur(b, n(p.radius)) },
  { id: 'boxBlur', label: 'filter.boxBlur', category: 'blur', maturity: 'stable', params: [{ key: 'radius', type: 'number', min: 1, max: 200, step: 1, default: 4, unit: 'px' }], run: (b, p) => boxBlur(b, n(p.radius)) },
  {
    id: 'motionBlur', label: 'filter.motionBlur', category: 'blur', maturity: 'stable',
    params: [{ key: 'angle', type: 'number', min: -180, max: 180, step: 1, default: 0, unit: '°' }, { key: 'distance', type: 'number', min: 1, max: 500, step: 1, default: 20, unit: 'px' }],
    run: (b, p) => motionBlur(b, n(p.angle), n(p.distance)),
  },
  {
    id: 'radialBlur', label: 'filter.radialBlur', category: 'blur', maturity: 'stable',
    params: [{ key: 'amount', type: 'number', min: 1, max: 100, step: 1, default: 10 }, { key: 'mode', type: 'select', options: ['spin', 'zoom'], default: 'spin' }],
    run: (b, p) => radialBlur(b, n(p.amount), p.mode as 'spin' | 'zoom'),
  },
  { id: 'sharpen', label: 'filter.sharpen', category: 'sharpen', maturity: 'stable', params: [{ key: 'strength', type: 'number', min: 0.1, max: 3, step: 0.1, default: 0.5 }], run: (b, p) => sharpen(b, n(p.strength)) },
  {
    id: 'unsharpMask', label: 'filter.unsharpMask', category: 'sharpen', maturity: 'stable',
    params: [{ key: 'amount', type: 'number', min: 1, max: 500, step: 1, default: 100, unit: '%' }, { key: 'radius', type: 'number', min: 0.1, max: 250, step: 0.1, default: 1.5, unit: 'px' }, { key: 'threshold', type: 'number', min: 0, max: 255, step: 1, default: 0 }],
    run: (b, p) => unsharpMask(b, n(p.amount), n(p.radius), n(p.threshold)),
  },
  { id: 'highPass', label: 'filter.highPass', category: 'stylize', maturity: 'stable', params: [{ key: 'radius', type: 'number', min: 0.1, max: 250, step: 0.1, default: 10, unit: 'px' }], run: (b, p) => highPass(b, n(p.radius)) },
  {
    id: 'addNoise', label: 'filter.addNoise', category: 'noise', maturity: 'stable',
    params: [{ key: 'amount', type: 'number', min: 0.1, max: 100, step: 0.1, default: 10, unit: '%' }, { key: 'gaussian', type: 'boolean', default: true }, { key: 'monochrome', type: 'boolean', default: false }, { key: 'seed', type: 'number', min: 1, max: 99999, step: 1, default: 1 }],
    run: (b, p) => addNoise(b, n(p.amount), { gaussian: !!p.gaussian, monochrome: !!p.monochrome, seed: n(p.seed) }),
  },
  { id: 'median', label: 'filter.median', category: 'noise', maturity: 'stable', params: [{ key: 'radius', type: 'number', min: 1, max: 20, step: 1, default: 2, unit: 'px' }], run: (b, p) => median(b, n(p.radius)) },
  {
    id: 'denoise', label: 'filter.denoise', category: 'noise', maturity: 'beta',
    params: [{ key: 'strength', type: 'number', min: 1, max: 100, step: 1, default: 25 }, { key: 'radius', type: 'number', min: 1, max: 5, step: 1, default: 2 }],
    run: (b, p) => denoise(b, n(p.strength), n(p.radius)),
  },
];

export const filterById = (id: string): FilterDef | undefined => FILTERS.find((f) => f.id === id);

export function runAdjustment(buf: PixelBuffer, adj: Adjustment): PixelBuffer {
  const d = buf.data.slice();
  applyAdjustment(d, adj);
  return { ...buf, data: d };
}

export function defaultParams(f: FilterDef): Record<string, number | boolean | string> {
  return Object.fromEntries(f.params.map((p) => [p.key, p.default]));
}
