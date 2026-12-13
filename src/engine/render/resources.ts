import type { TextStyle } from '../../core/document/types';
import { RasterStore, Surface, TILE } from '../raster/surface';
import type { Measurer } from '../text/layout';
import { FontFiles } from '../text/fontFiles';
import type { OTFace } from '../text/opentype';
import { type AnyCanvas, type Ctx2D, createCanvas, ctx2d } from './canvas';

const GENERIC = new Set(['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'ui-sans-serif', 'ui-serif', 'ui-monospace', 'emoji', 'math']);

/** Quote family names so user-entered lists like `Noto Sans TC, serif` form a valid CSS font. */
export function cssFamily(family: string): string {
  return family
    .split(',')
    .map((f) => f.trim())
    .filter(Boolean)
    .map((f) => (GENERIC.has(f.toLowerCase()) || /^["'].*["']$/.test(f) ? f : `"${f.replace(/"/g, '')}"`))
    .join(', ');
}

export function cssFont(s: TextStyle): string {
  return `${s.fontStyle === 'italic' ? 'italic ' : ''}${s.fontWeight} ${Math.max(0.1, s.fontSize)}px ${cssFamily(s.fontFamily)}`;
}

/** Canvas measureText-based measurer with a bounded cache. */
export class CanvasMeasurer implements Measurer {
  private _ctx: Ctx2D | null = null;
  private version = 0;
  /** readable font files (OpenType features); set by the owning resources */
  fonts: FontFiles | null = null;
  get epoch(): number {
    return this.version + (this.fonts?.epoch ?? 0);
  }
  face(style: TextStyle): OTFace | null {
    return this.fonts?.face(style) ?? null;
  }
  private cache = new Map<string, number>();
  private mcache = new Map<string, { ascent: number; descent: number }>();
  /** created lazily so documents can be built where no canvas exists (workers, tests) */
  private get ctx(): Ctx2D {
    if (!this._ctx) this._ctx = ctx2d(createCanvas(8, 8));
    return this._ctx;
  }
  width(text: string, style: TextStyle, autoKerning: boolean): number {
    const font = cssFont(style);
    const key = `${font}|${autoKerning ? 1 : 0}|${text}`;
    const hit = this.cache.get(key);
    if (hit !== undefined) return hit;
    this.ctx.font = font;
    if ('fontKerning' in this.ctx) (this.ctx as CanvasRenderingContext2D).fontKerning = autoKerning ? 'normal' : 'none';
    const w = this.ctx.measureText(text).width;
    if (this.cache.size > 50000) this.cache.clear();
    this.cache.set(key, w);
    return w;
  }
  metrics(style: TextStyle): { ascent: number; descent: number } {
    const font = cssFont({ ...style, fontSize: 100 });
    const hit = this.mcache.get(font);
    if (hit) return hit;
    this.ctx.font = font;
    const m = this.ctx.measureText('Hg中');
    const asc = m.fontBoundingBoxAscent || m.actualBoundingBoxAscent || 80;
    const desc = m.fontBoundingBoxDescent || m.actualBoundingBoxDescent || 20;
    const r = { ascent: asc / 100, descent: desc / 100 };
    this.mcache.set(font, r);
    return r;
  }
  invalidate(): void {
    this.cache.clear();
    this.mcache.clear();
    this.version++;
  }
}

/** A canvas mirror of a pixel Surface that re-uploads only tiles whose version changed. */
class SurfaceMirror {
  canvas: AnyCanvas;
  private versions: Uint32Array;
  private ctx: Ctx2D;
  constructor(readonly surface: Surface, readonly asMask: boolean, readonly inverted: boolean, readonly tint?: { r: number; g: number; b: number; a: number }) {
    this.canvas = createCanvas(surface.width, surface.height);
    this.ctx = ctx2d(this.canvas);
    this.versions = new Uint32Array(surface.tiles.length).fill(0xffffffff);
  }
  sync(): AnyCanvas {
    const s = this.surface;
    for (let i = 0; i < s.tiles.length; i++) {
      if (this.versions[i] === s.tileVersions[i]) continue;
      this.versions[i] = s.tileVersions[i];
      const r = s.tileRect(i);
      const t = s.tiles[i];
      const img = new ImageData(r.width, r.height);
      const d = img.data;
      if (s.channels === 4) {
        if (t) for (let y = 0; y < r.height; y++) d.set(t.subarray(y * TILE * 4, (y * TILE + r.width) * 4), y * r.width * 4);
      } else {
        for (let y = 0; y < r.height; y++)
          for (let x = 0; x < r.width; x++) {
            let v = t ? t[y * TILE + x] : s.fill;
            if (this.inverted) v = 255 - v;
            const o = (y * r.width + x) * 4;
            if (this.tint) {
              d[o] = this.tint.r;
              d[o + 1] = this.tint.g;
              d[o + 2] = this.tint.b;
              d[o + 3] = v * this.tint.a;
            } else if (this.asMask) d[o + 3] = v;
            else {
              d[o] = d[o + 1] = d[o + 2] = v;
              d[o + 3] = 255;
            }
          }
      }
      this.ctx.putImageData(img, r.x, r.y);
    }
    return this.canvas;
  }
}

const quickMaskMirrors = new WeakMap<Surface, SurfaceMirror>();
/** The Quick Mask overlay: masked areas (low values) in translucent red, selected areas clear. */
export function quickMaskCanvas(surface: Surface): AnyCanvas {
  let m = quickMaskMirrors.get(surface);
  if (!m) quickMaskMirrors.set(surface, (m = new SurfaceMirror(surface, true, true, { r: 255, g: 0, b: 0, a: 0.5 })));
  return m.sync();
}

export interface ImageEntry {
  bytes: Uint8Array;
  mime: string;
  source: ImageBitmap | AnyCanvas | null;
  status: 'pending' | 'ready' | 'error';
  error?: string;
}

/**
 * Per-document render resources: pixel surfaces, decoded images, fonts, text
 * measurer and caches. Owned by a document session; disposed on close (§85).
 */
export class RenderResources {
  readonly rasters = new RasterStore();
  readonly images = new Map<string, ImageEntry>();
  readonly measurer: Measurer;
  private mirrors = new Map<string, SurfaceMirror>();
  private listeners = new Set<() => void>();
  /** per-node render caches (effects); keyed by node id */
  readonly effectCache = new Map<string, { key: string; canvas: AnyCanvas; x: number; y: number }>();
  readonly path2d = new WeakMap<object, Path2D>();
  readonly fontFaces = new Map<string, FontFace>();
  /** font files whose tables can be read (OpenType features, Glyphs panel) */
  readonly fontFiles = new FontFiles(() => this.emit());

  constructor(measurer?: Measurer) {
    this.measurer = measurer ?? new CanvasMeasurer();
    if (this.measurer instanceof CanvasMeasurer) this.measurer.fonts = this.fontFiles;
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  emit(): void {
    for (const l of this.listeners) l();
  }

  /** Canvas for a raster surface (RGBA) or a mask (as alpha). */
  rasterCanvas(id: string, mode: 'color' | 'mask' | 'mask-inverted' | 'gray' = 'color'): AnyCanvas | null {
    const s = this.rasters.get(id);
    if (!s) return null;
    const key = `${id}:${mode}`;
    let m = this.mirrors.get(key);
    if (!m || m.surface !== s) {
      m = new SurfaceMirror(s, mode === 'mask' || mode === 'mask-inverted', mode === 'mask-inverted');
      this.mirrors.set(key, m);
    }
    return m.sync();
  }

  addImage(id: string, bytes: Uint8Array, mime: string): Promise<void> {
    const entry: ImageEntry = { bytes, mime, source: null, status: 'pending' };
    this.images.set(id, entry);
    return decodeImage(bytes, mime)
      .then((src) => {
        entry.source = src;
        entry.status = 'ready';
        this.emit();
      })
      .catch((e: Error) => {
        entry.status = 'error';
        entry.error = e.message;
        this.emit();
      });
  }

  image(id: string): ImageBitmap | AnyCanvas | null {
    return this.images.get(id)?.source ?? null;
  }

  imageBytes(id: string): Uint8Array | undefined {
    return this.images.get(id)?.bytes;
  }

  /** Decoded pixels of an image asset (for rasterize / magic wand / eyedropper). */
  imagePixels(id: string): ImageData | null {
    const src = this.image(id);
    if (!src) return null;
    const c = createCanvas(src.width, src.height);
    const x = ctx2d(c, { willReadFrequently: true });
    x.drawImage(src as CanvasImageSource, 0, 0);
    return x.getImageData(0, 0, src.width, src.height);
  }

  async registerFont(id: string, family: string, bytes: Uint8Array, descriptors: FontFaceDescriptors = {}): Promise<void> {
    this.fontFiles.addDocumentFont({ key: id, family, weight: Number(descriptors.weight ?? 400) || 400, style: descriptors.style === 'italic' ? 'italic' : 'normal', load: async () => bytes });
    if (typeof FontFace === 'undefined') return;
    const face = new FontFace(family, bytes.slice().buffer as ArrayBuffer, descriptors);
    await face.load();
    (document as Document & { fonts: FontFaceSet }).fonts.add(face);
    this.fontFaces.set(id, face);
    if (this.measurer instanceof CanvasMeasurer) this.measurer.invalidate();
    this.emit();
  }

  /** Release GPU/CPU resources (§85.1). */
  dispose(): void {
    for (const e of this.images.values()) if (e.source && 'close' in e.source) (e.source as ImageBitmap).close();
    this.images.clear();
    this.mirrors.clear();
    this.effectCache.clear();
    for (const f of this.fontFaces.values()) (document as Document & { fonts: FontFaceSet }).fonts.delete(f);
    this.fontFaces.clear();
    this.listeners.clear();
  }

  dropMirror(id: string): void {
    for (const k of [...this.mirrors.keys()]) if (k.startsWith(`${id}:`)) this.mirrors.delete(k);
  }
}

export async function decodeImage(bytes: Uint8Array, mime: string): Promise<ImageBitmap | AnyCanvas> {
  const blob = new Blob([bytes as BlobPart], { type: mime });
  if (typeof createImageBitmap === 'function' && mime !== 'image/svg+xml') return createImageBitmap(blob);
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    const c = createCanvas(img.naturalWidth || 1, img.naturalHeight || 1);
    ctx2d(c).drawImage(img, 0, 0);
    return c;
  } finally {
    URL.revokeObjectURL(url);
  }
}
