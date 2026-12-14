import type { Reversible } from '../../core/history/history';

/**
 * Tile-based pixel surface (§40). Tiles are TILE×TILE, allocated lazily; an
 * unallocated tile reads as `fill`. Pixels are 8-bit, straight (non-
 * premultiplied) alpha, RGBA (channels=4) or single-channel masks (channels=1).
 *
 * Tile size 256 was chosen from the brush benchmark in tests/perf: smaller
 * tiles (64/128) cost more per-dab bookkeeping, larger tiles (512) inflate
 * undo patches for small strokes. See docs/architecture.md.
 */
export const TILE = 256;

export interface PixelBuffer {
  width: number;
  height: number;
  channels: 1 | 4;
  data: Uint8ClampedArray;
}

/** A one-channel buffer as opaque gray RGBA, so RGBA filters and adjustments can run on a mask. */
export function grayToRgba(buf: PixelBuffer): PixelBuffer {
  if (buf.channels === 4) return buf;
  const n = buf.width * buf.height;
  const out = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    const v = buf.data[i];
    out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = v;
    out[i * 4 + 3] = 255;
  }
  return { width: buf.width, height: buf.height, channels: 4, data: out };
}

/** Back to one channel: the luminance of each RGBA pixel (a gray image keeps its values exactly). */
export function rgbaToGray(buf: PixelBuffer): PixelBuffer {
  if (buf.channels === 1) return buf;
  const n = buf.width * buf.height;
  const out = new Uint8ClampedArray(n);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    out[i] = Math.round(0.299 * buf.data[o] + 0.587 * buf.data[o + 1] + 0.114 * buf.data[o + 2]);
  }
  return { width: buf.width, height: buf.height, channels: 1, data: out };
}

export class Surface {
  readonly width: number;
  readonly height: number;
  readonly channels: 1 | 4;
  readonly cols: number;
  readonly rows: number;
  /** value of every channel in unallocated tiles */
  readonly fill: number;
  readonly tiles: Array<Uint8ClampedArray | null>;
  /** per-tile version counter so caches can re-upload only changed tiles */
  readonly tileVersions: Uint32Array;
  version = 0;
  private recorder: TileRecorder | null = null;

  constructor(width: number, height: number, channels: 1 | 4 = 4, fill = 0) {
    if (!(width > 0 && height > 0 && Number.isInteger(width) && Number.isInteger(height))) throw new RangeError(`Invalid surface size ${width}×${height}`);
    // a message key, so the person sees it in their language (the same limit as MAX_ARTBOARD_PIXELS)
    if (width * height > 16384 * 16384) throw new RangeError('error.imageTooLarge');
    this.width = width;
    this.height = height;
    this.channels = channels;
    this.fill = fill;
    this.cols = Math.ceil(width / TILE);
    this.rows = Math.ceil(height / TILE);
    this.tiles = new Array(this.cols * this.rows).fill(null);
    this.tileVersions = new Uint32Array(this.cols * this.rows);
  }

  tileIndex(tx: number, ty: number): number {
    return ty * this.cols + tx;
  }

  tileRect(index: number): { x: number; y: number; width: number; height: number } {
    const tx = index % this.cols;
    const ty = Math.floor(index / this.cols);
    const x = tx * TILE;
    const y = ty * TILE;
    return { x, y, width: Math.min(TILE, this.width - x), height: Math.min(TILE, this.height - y) };
  }

  /** attach an undo recorder; every first write to a tile snapshots it */
  record(rec: TileRecorder | null): void {
    this.recorder = rec;
  }

  /** Call before mutating a tile. Returns the (allocated) tile buffer. */
  writableTile(index: number): Uint8ClampedArray {
    if (this.recorder) this.recorder.touch(this, index);
    let t = this.tiles[index];
    if (!t) {
      t = new Uint8ClampedArray(TILE * TILE * this.channels);
      if (this.fill) t.fill(this.fill);
      this.tiles[index] = t;
    }
    this.tileVersions[index]++;
    this.version++;
    return t;
  }

  markDirty(index: number): void {
    this.tileVersions[index]++;
    this.version++;
  }

  getPixel(x: number, y: number): number[] {
    const c = this.channels;
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return new Array(c).fill(c === 4 ? 0 : this.fill);
    const t = this.tiles[this.tileIndex((x / TILE) | 0, (y / TILE) | 0)];
    if (!t) return new Array(c).fill(this.fill);
    const o = ((y % TILE) * TILE + (x % TILE)) * c;
    return Array.from(t.subarray(o, o + c));
  }

  /** Read a rectangle into a contiguous buffer (out-of-bounds = transparent / fill). */
  readRect(x: number, y: number, w: number, h: number): Uint8ClampedArray {
    const c = this.channels;
    const out = new Uint8ClampedArray(w * h * c);
    const oob = c === 4 ? 0 : this.fill;
    if (oob) out.fill(oob);
    const x0 = Math.max(0, x), y0 = Math.max(0, y);
    const x1 = Math.min(this.width, x + w), y1 = Math.min(this.height, y + h);
    if (x1 <= x0 || y1 <= y0) return out;
    for (let ty = (y0 / TILE) | 0; ty <= (((y1 - 1) / TILE) | 0); ty++)
      for (let tx = (x0 / TILE) | 0; tx <= (((x1 - 1) / TILE) | 0); tx++) {
        const t = this.tiles[this.tileIndex(tx, ty)];
        const sx0 = Math.max(x0, tx * TILE), sx1 = Math.min(x1, (tx + 1) * TILE);
        const sy0 = Math.max(y0, ty * TILE), sy1 = Math.min(y1, (ty + 1) * TILE);
        for (let yy = sy0; yy < sy1; yy++) {
          const dst = ((yy - y) * w + (sx0 - x)) * c;
          if (!t) {
            if (this.fill !== oob) out.fill(this.fill, dst, dst + (sx1 - sx0) * c);
            continue;
          }
          const src = ((yy - ty * TILE) * TILE + (sx0 - tx * TILE)) * c;
          out.set(t.subarray(src, src + (sx1 - sx0) * c), dst);
        }
      }
    return out;
  }

  /** Write a contiguous rect buffer (clipped to bounds). */
  writeRect(x: number, y: number, w: number, h: number, data: Uint8ClampedArray): void {
    const c = this.channels;
    const x0 = Math.max(0, x), y0 = Math.max(0, y);
    const x1 = Math.min(this.width, x + w), y1 = Math.min(this.height, y + h);
    if (x1 <= x0 || y1 <= y0) return;
    for (let ty = (y0 / TILE) | 0; ty <= (((y1 - 1) / TILE) | 0); ty++)
      for (let tx = (x0 / TILE) | 0; tx <= (((x1 - 1) / TILE) | 0); tx++) {
        const t = this.writableTile(this.tileIndex(tx, ty));
        const sx0 = Math.max(x0, tx * TILE), sx1 = Math.min(x1, (tx + 1) * TILE);
        const sy0 = Math.max(y0, ty * TILE), sy1 = Math.min(y1, (ty + 1) * TILE);
        for (let yy = sy0; yy < sy1; yy++) {
          const src = ((yy - y) * w + (sx0 - x)) * c;
          const dst = ((yy - ty * TILE) * TILE + (sx0 - tx * TILE)) * c;
          t.set(data.subarray(src, src + (sx1 - sx0) * c), dst);
        }
      }
  }

  toBuffer(): PixelBuffer {
    return { width: this.width, height: this.height, channels: this.channels, data: this.readRect(0, 0, this.width, this.height) };
  }

  /** Replace all pixels (dropping tiles that equal the fill value to stay sparse). */
  fromBuffer(buf: PixelBuffer): void {
    if (buf.width !== this.width || buf.height !== this.height || buf.channels !== this.channels) throw new RangeError('Buffer size mismatch');
    for (let i = 0; i < this.tiles.length; i++) {
      const r = this.tileRect(i);
      const tileData = new Uint8ClampedArray(TILE * TILE * this.channels);
      if (this.fill) tileData.fill(this.fill);
      let allFill = true;
      for (let yy = 0; yy < r.height; yy++) {
        const src = ((r.y + yy) * this.width + r.x) * this.channels;
        const row = buf.data.subarray(src, src + r.width * this.channels);
        tileData.set(row, yy * TILE * this.channels);
        if (allFill) for (let k = 0; k < row.length; k++) if (row[k] !== this.fill) { allFill = false; break; }
      }
      if (allFill && !this.tiles[i]) continue;
      const t = this.writableTile(i);
      t.set(tileData);
    }
  }

  /** Allocated tile count (memory estimate = count × TILE² × channels). */
  get allocatedTiles(): number {
    return this.tiles.reduce((s, t) => s + (t ? 1 : 0), 0);
  }

  get bytes(): number {
    return this.allocatedTiles * TILE * TILE * this.channels;
  }

  clone(): Surface {
    const s = new Surface(this.width, this.height, this.channels, this.fill);
    this.tiles.forEach((t, i) => {
      if (t) s.tiles[i] = t.slice();
    });
    return s;
  }

  /** Tight bounds of pixels that differ from fill (alpha>0 for RGBA). */
  contentBounds(): { x: number; y: number; width: number; height: number } | null {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const c = this.channels;
    this.tiles.forEach((t, i) => {
      if (!t) return;
      const r = this.tileRect(i);
      for (let y = 0; y < r.height; y++)
        for (let x = 0; x < r.width; x++) {
          const o = (y * TILE + x) * c;
          const on = c === 4 ? t[o + 3] > 0 : t[o] !== this.fill;
          if (on) {
            const gx = r.x + x, gy = r.y + y;
            if (gx < minX) minX = gx;
            if (gy < minY) minY = gy;
            if (gx > maxX) maxX = gx;
            if (gy > maxY) maxY = gy;
          }
        }
    });
    if (minX > maxX) return null;
    return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
  }
}

/** Snapshot-on-first-write recorder producing a reversible tile patch. */
export class TileRecorder {
  private before = new Map<Surface, Map<number, Uint8ClampedArray | null>>();

  touch(s: Surface, index: number): void {
    let m = this.before.get(s);
    if (!m) this.before.set(s, (m = new Map()));
    if (m.has(index)) return;
    const t = s.tiles[index];
    m.set(index, t ? t.slice() : null);
  }

  /** Pre-edit tile (or null when it was unallocated) if recorded. */
  original(s: Surface, index: number): Uint8ClampedArray | null | undefined {
    return this.before.get(s)?.get(index);
  }

  get touchedCount(): number {
    let n = 0;
    for (const m of this.before.values()) n += m.size;
    return n;
  }

  /** Build the patch: captures "after" state for every touched tile. */
  finish(): Reversible | null {
    if (!this.touchedCount) return null;
    const entries: Array<{ s: Surface; index: number; before: Uint8ClampedArray | null; after: Uint8ClampedArray | null }> = [];
    let bytes = 0;
    for (const [s, m] of this.before)
      for (const [index, before] of m) {
        const cur = s.tiles[index];
        const after = cur ? cur.slice() : null;
        entries.push({ s, index, before, after });
        bytes += (before?.byteLength ?? 0) + (after?.byteLength ?? 0);
      }
    const apply = (which: 'before' | 'after') => {
      for (const e of entries) {
        const data = e[which];
        e.s.tiles[e.index] = data ? data.slice() : null;
        e.s.markDirty(e.index);
      }
    };
    return { undo: () => apply('before'), redo: () => apply('after'), bytes };
  }

  /** Restore every touched tile (cancel an in-progress operation). */
  rollback(): void {
    for (const [s, m] of this.before)
      for (const [index, before] of m) {
        s.tiles[index] = before ? before.slice() : null;
        s.markDirty(index);
      }
    this.before.clear();
  }
}

/** Registry of mutable pixel surfaces belonging to one document session. */
export class RasterStore {
  private map = new Map<string, Surface>();
  get(id: string): Surface | undefined {
    return this.map.get(id);
  }
  require(id: string): Surface {
    const s = this.map.get(id);
    if (!s) throw new Error(`Raster ${id} not loaded`);
    return s;
  }
  set(id: string, s: Surface): void {
    this.map.set(id, s);
  }
  has(id: string): boolean {
    return this.map.has(id);
  }
  delete(id: string): void {
    this.map.delete(id);
  }
  ids(): string[] {
    return [...this.map.keys()];
  }
  get bytes(): number {
    let b = 0;
    for (const s of this.map.values()) b += s.bytes;
    return b;
  }
  /** Drop surfaces that neither the document nor history refers to. */
  collect(keep: Set<string>): number {
    let n = 0;
    for (const id of [...this.map.keys()])
      if (!keep.has(id)) {
        this.map.delete(id);
        n++;
      }
    return n;
  }
}
