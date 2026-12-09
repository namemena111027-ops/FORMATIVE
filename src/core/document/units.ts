import type { Units } from './types';

/** Convert a value in `units` to document pixels at the given ppi. */
export function toPx(value: number, units: Units, ppi: number): number {
  switch (units) {
    case 'px':
      return value;
    case 'in':
      return value * ppi;
    case 'pt':
      return (value / 72) * ppi;
    case 'mm':
      return (value / 25.4) * ppi;
    case 'cm':
      return (value / 2.54) * ppi;
  }
}

export function fromPx(px: number, units: Units, ppi: number): number {
  return px / toPx(1, units, ppi);
}

export interface SizePreset {
  id: string;
  label: string;
  width: number;
  height: number;
  units: Units;
  ppi: number;
}

export const SIZE_PRESETS: SizePreset[] = [
  { id: 'a4', label: 'A4', width: 210, height: 297, units: 'mm', ppi: 300 },
  { id: 'a3', label: 'A3', width: 297, height: 420, units: 'mm', ppi: 300 },
  { id: 'b4', label: 'B4 (ISO)', width: 250, height: 353, units: 'mm', ppi: 300 },
  { id: 'a5', label: 'A5', width: 148, height: 210, units: 'mm', ppi: 300 },
  { id: 'letter', label: 'Letter', width: 8.5, height: 11, units: 'in', ppi: 300 },
  { id: 'legal', label: 'Legal', width: 8.5, height: 14, units: 'in', ppi: 300 },
  { id: 'tabloid', label: 'Tabloid', width: 11, height: 17, units: 'in', ppi: 300 },
  { id: 'poster', label: 'Poster 18×24 in', width: 18, height: 24, units: 'in', ppi: 150 },
  { id: 'social-square', label: 'Social post 1080×1080', width: 1080, height: 1080, units: 'px', ppi: 72 },
  { id: 'social-portrait', label: 'Social portrait 1080×1350', width: 1080, height: 1350, units: 'px', ppi: 72 },
  { id: 'story', label: 'Story 1080×1920', width: 1080, height: 1920, units: 'px', ppi: 72 },
  { id: 'wallpaper-fhd', label: 'Wallpaper 1920×1080', width: 1920, height: 1080, units: 'px', ppi: 72 },
  { id: 'wallpaper-4k', label: 'Wallpaper 3840×2160', width: 3840, height: 2160, units: 'px', ppi: 72 },
  { id: 'web', label: 'Web 1440×900', width: 1440, height: 900, units: 'px', ppi: 72 },
];
