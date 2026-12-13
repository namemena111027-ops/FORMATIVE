import type { Stroke } from '../../core/document/types';

/** Width profile presets (Stroke panel and Control bar); `uniform` is an even width. */
export const WIDTH_PROFILES: Record<string, Stroke['widthProfile']> = {
  uniform: null,
  taper: [{ t: 0, w: 0.05 }, { t: 0.5, w: 1 }, { t: 1, w: 0.05 }],
  start: [{ t: 0, w: 0.05 }, { t: 1, w: 1 }],
  end: [{ t: 0, w: 1 }, { t: 1, w: 0.05 }],
  bulge: [{ t: 0, w: 0.4 }, { t: 0.5, w: 1.6 }, { t: 1, w: 0.4 }],
};

/** the preset a profile matches, or 'custom' (drawn with the Width tool) */
export function profilePreset(p: Stroke['widthProfile']): string {
  return Object.keys(WIDTH_PROFILES).find((k) => JSON.stringify(WIDTH_PROFILES[k]) === JSON.stringify(p ?? null)) ?? 'custom';
}
