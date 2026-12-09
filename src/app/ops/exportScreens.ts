import type { EditorEngine } from '../engine';
import type { Artboard, ID } from '../../core/document/types';
import { exportDocument, safeName, type ExportedFile } from './io';

/**
 * File ▸ Export ▸ Export for Screens (takeover §2.3, §16; Illustrator's
 * Alt+Ctrl+E): the chosen artboards, each in every listed format, in one
 * go. A format is a scale, a file-name suffix and a file type; the file
 * name is prefix + artboard name + suffix. The iOS and Android presets fill
 * the list with the usual scales. With "Create sub-folders" each format goes
 * into a folder of its own (PNG 2x, SVG, …). All runs locally in the
 * browser; the files are downloaded (several in one zip).
 */

export type ScreenFileType = 'png' | 'jpeg' | 'webp' | 'svg' | 'pdf';

export interface ScreenFormat {
  scale: number;
  suffix: string;
  type: ScreenFileType;
}

export interface ScreensOptions {
  artboardIds: ID[];
  formats: ScreenFormat[];
  prefix: string;
  subfolders: boolean;
  transparent: boolean;
}

export const SCREEN_SCALES = [0.5, 0.75, 1, 1.5, 2, 3, 4];

export const SCREEN_PRESETS: Record<'ios' | 'android', ScreenFormat[]> = {
  ios: [
    { scale: 1, suffix: '', type: 'png' },
    { scale: 2, suffix: '@2x', type: 'png' },
    { scale: 3, suffix: '@3x', type: 'png' },
  ],
  android: [
    { scale: 0.75, suffix: '_ldpi', type: 'png' },
    { scale: 1, suffix: '_mdpi', type: 'png' },
    { scale: 1.5, suffix: '_hdpi', type: 'png' },
    { scale: 2, suffix: '_xhdpi', type: 'png' },
    { scale: 3, suffix: '_xxhdpi', type: 'png' },
    { scale: 4, suffix: '_xxxhdpi', type: 'png' },
  ],
};

const ext = (t: ScreenFileType) => (t === 'jpeg' ? 'jpg' : t);
const vector = (t: ScreenFileType) => t === 'svg' || t === 'pdf';

/** the folder of a format with "Create sub-folders" */
export function screenFolder(f: ScreenFormat): string {
  return vector(f.type) ? f.type.toUpperCase() : `${f.type === 'jpeg' ? 'JPG' : f.type.toUpperCase()} ${f.scale}x`;
}

/**
 * The file of each artboard in each format, in that order. Names that would
 * repeat (two artboards with one name, two formats with one suffix) get " 2",
 * " 3"… before the extension so no file overwrites another. SVG and PDF are
 * not scaled (vector), so their scale is ignored.
 */
export function screenFiles(artboards: ReadonlyArray<Pick<Artboard, 'id' | 'name'>>, o: Pick<ScreensOptions, 'artboardIds' | 'formats' | 'prefix' | 'subfolders'>): Array<{ artboardId: ID; format: ScreenFormat; path: string }> {
  const used = new Set<string>();
  const out: Array<{ artboardId: ID; format: ScreenFormat; path: string }> = [];
  for (const ab of artboards) {
    if (!o.artboardIds.includes(ab.id)) continue;
    for (const f of o.formats) {
      const base = safeName(`${o.prefix}${ab.name}${f.suffix}`);
      const dir = o.subfolders ? `${screenFolder(f)}/` : '';
      let path = `${dir}${base}.${ext(f.type)}`;
      for (let k = 2; used.has(path.toLowerCase()); k++) path = `${dir}${base} ${k}.${ext(f.type)}`;
      used.add(path.toLowerCase());
      out.push({ artboardId: ab.id, format: f, path });
    }
  }
  return out;
}

/** render every file (each through the same exporters as File ▸ Export) */
export async function exportForScreens(engine: EditorEngine, o: ScreensOptions): Promise<ExportedFile[]> {
  const s = engine.requireActive();
  if (!o.formats.length) throw new Error('error.noFormats');
  const files = screenFiles(s.doc.artboards, o);
  if (!files.length) throw new Error('error.noArtboardChosen');
  const out: ExportedFile[] = [];
  for (const f of files) {
    const [r] = await exportDocument(engine, { format: f.format.type, target: 'artboard', artboardIds: [f.artboardId], scale: vector(f.format.type) ? 1 : f.format.scale, transparent: o.transparent, quality: 0.92 });
    out.push({ name: f.path, blob: r.blob, report: r.report });
  }
  return out;
}
