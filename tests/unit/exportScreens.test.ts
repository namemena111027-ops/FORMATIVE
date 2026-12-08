/**
 * File ▸ Export for Screens (takeover §2.3, §16): one file per chosen
 * artboard and format, named prefix + artboard + suffix; repeated names get
 * a number instead of overwriting; sub-folders by format; the iOS / Android
 * presets; unsafe characters removed from names.
 */
import { describe, expect, it } from 'vitest';
import { screenFiles, screenFolder, SCREEN_PRESETS } from '../../src/app/ops/exportScreens';

const abs = [
  { id: 'a', name: 'Icon' },
  { id: 'b', name: 'Splash' },
  { id: 'c', name: 'Icon' },
];

describe('Export for Screens', () => {
  it('artboards × formats in order, prefix + name + suffix, only the chosen artboards', () => {
    const f = screenFiles(abs, { artboardIds: ['b', 'a'], formats: SCREEN_PRESETS.ios, prefix: 'app-', subfolders: false });
    expect(f.map((x) => [x.artboardId, x.path])).toEqual([
      ['a', 'app-Icon.png'],
      ['a', 'app-Icon@2x.png'],
      ['a', 'app-Icon@3x.png'],
      ['b', 'app-Splash.png'],
      ['b', 'app-Splash@2x.png'],
      ['b', 'app-Splash@3x.png'],
    ]);
    expect(f[1].format).toEqual({ scale: 2, suffix: '@2x', type: 'png' });
  });

  it('a repeated name gets a number (two artboards with one name, two formats with one suffix and type)', () => {
    const f = screenFiles(abs, { artboardIds: ['a', 'c'], formats: [{ scale: 1, suffix: '', type: 'png' }, { scale: 2, suffix: '', type: 'png' }, { scale: 1, suffix: '', type: 'svg' }], prefix: '', subfolders: false });
    expect(f.map((x) => x.path)).toEqual(['Icon.png', 'Icon 2.png', 'Icon.svg', 'Icon 3.png', 'Icon 4.png', 'Icon 2.svg']);
  });

  it('sub-folders by format and scale; vector formats in one folder each', () => {
    expect(screenFolder({ scale: 2, suffix: '', type: 'png' })).toBe('PNG 2x');
    expect(screenFolder({ scale: 0.75, suffix: '', type: 'jpeg' })).toBe('JPG 0.75x');
    expect(screenFolder({ scale: 3, suffix: '', type: 'svg' })).toBe('SVG');
    const f = screenFiles(abs, { artboardIds: ['b'], formats: [{ scale: 1, suffix: '', type: 'png' }, { scale: 2, suffix: '', type: 'png' }, { scale: 1, suffix: '', type: 'pdf' }], prefix: '', subfolders: true });
    // the same name in different folders is not a repeat
    expect(f.map((x) => x.path)).toEqual(['PNG 1x/Splash.png', 'PNG 2x/Splash.png', 'PDF/Splash.pdf']);
  });

  it('the Android preset, unsafe characters, nothing chosen', () => {
    expect(SCREEN_PRESETS.android.map((x) => [x.scale, x.suffix])).toEqual([[0.75, '_ldpi'], [1, '_mdpi'], [1.5, '_hdpi'], [2, '_xhdpi'], [3, '_xxhdpi'], [4, '_xxxhdpi']]);
    const f = screenFiles([{ id: 'x', name: 'a/b:c' }], { artboardIds: ['x'], formats: [{ scale: 1, suffix: '?', type: 'jpeg' }], prefix: '../', subfolders: false });
    expect(f[0].path).toBe('.._a_b_c_.jpg');
    expect(screenFiles(abs, { artboardIds: [], formats: SCREEN_PRESETS.ios, prefix: '', subfolders: false })).toEqual([]);
  });
});
