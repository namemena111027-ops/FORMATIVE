import type { RGBA } from '../../core/document/types';
import type { Reversible } from '../../core/history/history';
import { Surface, TILE, TileRecorder } from './surface';
import { hslToRgb, rgbToHsl } from './color';

export interface BrushSettings {
  /** diameter in surface pixels */
  size: number;
  /** 0 = soft, 1 = hard */
  hardness: number;
  /** max stroke opacity 0..1 (the stroke never exceeds it, even when overlapping itself) */
  opacity: number;
  /** per-dab deposit 0..1 (builds up within the opacity cap) */
  flow: number;
  /** dab spacing as a fraction of diameter */
  spacing: number;
  /** 0..1 input smoothing (lazy follow) */
  smoothing: number;
  pressureSize: boolean;
  pressureOpacity: boolean;
  color: RGBA;
}

export const defaultBrush = (color: RGBA = { r: 0, g: 0, b: 0, a: 1 }): BrushSettings => ({
  size: 24, hardness: 0.8, opacity: 1, flow: 1, spacing: 0.15, smoothing: 0.2, pressureSize: true, pressureOpacity: false, color,
});

export type StrokeMode = 'paint' | 'erase' | 'mask' | 'clone' | 'heal' | 'dodge' | 'burn' | 'sponge' | 'smudge';

export interface StrokeOptions {
  mode: StrokeMode;
  /** preserve existing alpha when painting */
  lockAlpha?: boolean;
  /** selection value 0..1 at surface pixel (x, y); omitted = everything selected */
  selection?: (x: number, y: number) => number;
  /** for mask painting: target value 0..255 (255 reveal, 0 hide) */
  maskValue?: number;
  /** clone/heal: source offset (source = dest + offset) in surface pixels */
  cloneOffset?: { dx: number; dy: number };
  /** clone/heal source surface (defaults to the painted surface, sampled pre-stroke) */
  cloneSource?: Surface;
  /** clone/heal "Sample all layers": straight RGBA of the source at surface pixel (x, y), read from the merged document; replaces cloneSource */
  cloneSample?: (x: number, y: number, out: number[]) => void;
  /** dodge/burn range and exposure 0..1; sponge: saturate (+) / desaturate (−) via `spongeSaturate` */
  toneRange?: 'shadows' | 'midtones' | 'highlights';
  exposure?: number;
  spongeSaturate?: boolean;
  /** smudge: how much of the carried colour survives each dab, 0..1 (0 = no effect, 1 = drags the first colour forever) */
  smudgeStrength?: number;
  /** smudge: start the stroke carrying the brush colour instead of the pixels under the first dab */
  fingerPainting?: boolean;
  /**
   * smudge: read colours from this sampler instead of the painted surface (Sample All Layers).
   * It returns the straight (not premultiplied) RGBA at surface pixel (x, y), 0..255.
   */
  smudgeSample?: (x: number, y: number, out: number[]) => void;
}

export interface InputPoint {
  x: number;
  y: number;
  pressure: number;
}

/** Dab opacity profile: smoothstep falloff whose width depends on hardness (≥1px AA). */
export function dabAlpha(d: number, radius: number, hardness: number): number {
  if (d >= radius) return 0;
  const edge = Math.max(1, radius * (1 - hardness));
  let a = (radius - d) / edge;
  if (a >= 1) return 1;
  a = a < 0 ? 0 : a;
  return a * a * (3 - 2 * a);
}

/**
 * One continuous brush stroke on a surface. Coverage is accumulated in a
 * float buffer per tile and every touched pixel is recomputed from its
 * pre-stroke value, so opacity caps correctly and the whole stroke becomes a
 * single undo patch (§41).
 */
export class StrokeSession {
  private recorder = new TileRecorder();
  private coverage = new Map<number, Float32Array>();
  private last: InputPoint | null = null;
  private smoothed: InputPoint | null = null;
  private distanceToNextDab = 0;
  readonly dabs: Array<{ x: number; y: number; r: number }> = [];
  private ended = false;
  /** heal: per-dab colour offset (target mean − source mean) */
  private healOffset: [number, number, number] = [0, 0, 0];
  /** smudge: premultiplied RGBA the finger carries, one entry per pixel of the largest dab */
  private carry: Float32Array | null = null;
  private carryR = 0;

  constructor(readonly surface: Surface, readonly brush: BrushSettings, readonly opts: StrokeOptions) {
    if (opts.mode === 'mask' && surface.channels !== 1) throw new Error('Mask strokes need a 1-channel surface');
    if (opts.mode !== 'mask' && surface.channels !== 4) throw new Error('Paint strokes need an RGBA surface');
    surface.record(this.recorder);
  }

  /** Feed a pointer sample. Returns the dirty rect touched by new dabs (or null). */
  addPoint(p: InputPoint): { x: number; y: number; width: number; height: number } | null {
    if (this.ended) throw new Error('Stroke already ended');
    const s = this.brush.smoothing;
    const target = p;
    if (!this.smoothed) {
      this.smoothed = { ...target };
      this.last = { ...target };
      this.distanceToNextDab = this.dabSpacing(target.pressure);
      return this.stamp(target.x, target.y, target.pressure);
    }
    const k = 1 - Math.min(0.95, s * 0.9);
    const next: InputPoint = {
      x: this.smoothed.x + (target.x - this.smoothed.x) * k,
      y: this.smoothed.y + (target.y - this.smoothed.y) * k,
      pressure: this.smoothed.pressure + (target.pressure - this.smoothed.pressure) * k,
    };
    this.smoothed = next;
    return this.segmentTo(next);
  }

  private segmentTo(next: InputPoint) {
    const prev = this.last!;
    const dx = next.x - prev.x, dy = next.y - prev.y;
    const dist = Math.hypot(dx, dy);
    let dirty: { x0: number; y0: number; x1: number; y1: number } | null = null;
    let d = this.distanceToNextDab;
    while (d <= dist && dist > 0) {
      const t = d / dist;
      const pr = prev.pressure + (next.pressure - prev.pressure) * t;
      const r = this.stamp(prev.x + dx * t, prev.y + dy * t, pr);
      if (r) dirty = dirty ? { x0: Math.min(dirty.x0, r.x), y0: Math.min(dirty.y0, r.y), x1: Math.max(dirty.x1, r.x + r.width), y1: Math.max(dirty.y1, r.y + r.height) } : { x0: r.x, y0: r.y, x1: r.x + r.width, y1: r.y + r.height };
      d += this.dabSpacing(pr);
    }
    this.distanceToNextDab = d - dist;
    this.last = next;
    return dirty ? { x: dirty.x0, y: dirty.y0, width: dirty.x1 - dirty.x0, height: dirty.y1 - dirty.y0 } : null;
  }

  private dabSpacing(pressure: number): number {
    const sizeFactor = this.brush.pressureSize ? Math.max(0.05, Math.min(1, pressure)) : 1;
    const diameter = Math.max(1, this.brush.size * sizeFactor);
    // smudge drags colour one dab step at a time and each dab overwrites (no coverage cap):
    // steps over ~1 px leave bands at the tip's trailing edge with the step as period
    if (this.opts.mode === 'smudge') return Math.max(1, diameter * 0.02);
    return Math.max(0.5, this.brush.spacing * diameter);
  }

  private originalPixel(tileIndex: number, offset: number, out: number[]): void {
    const orig = this.recorder.original(this.surface, tileIndex);
    const c = this.surface.channels;
    if (orig === undefined) {
      const t = this.surface.tiles[tileIndex];
      for (let k = 0; k < c; k++) out[k] = t ? t[offset + k] : this.surface.fill;
    } else for (let k = 0; k < c; k++) out[k] = orig ? orig[offset + k] : this.surface.fill;
  }

  /** pre-stroke pixel of any surface at integer coords */
  private sourcePixel(src: Surface, x: number, y: number, out: number[]): void {
    if (x < 0 || y < 0 || x >= src.width || y >= src.height) {
      out[0] = out[1] = out[2] = out[3] = 0;
      return;
    }
    const idx = src.tileIndex((x / TILE) | 0, (y / TILE) | 0);
    const off = ((y % TILE) * TILE + (x % TILE)) * 4;
    if (src === this.surface) this.originalPixel(idx, off, out);
    else {
      const t = src.tiles[idx];
      for (let k = 0; k < 4; k++) out[k] = t ? t[off + k] : 0;
    }
  }

  private stamp(cx: number, cy: number, pressure: number) {
    const b = this.brush;
    const pr = Math.max(0, Math.min(1, pressure));
    const radius = Math.max(0.5, (b.size / 2) * (b.pressureSize ? Math.max(0.05, pr) : 1));
    const flow = b.flow * (b.pressureOpacity ? pr : 1);
    this.dabs.push({ x: cx, y: cy, r: radius });
    const s = this.surface;
    const x0 = Math.max(0, Math.floor(cx - radius)), x1 = Math.min(s.width - 1, Math.ceil(cx + radius));
    const y0 = Math.max(0, Math.floor(cy - radius)), y1 = Math.min(s.height - 1, Math.ceil(cy + radius));
    if (x1 < x0 || y1 < y0) return null;
    const mode = this.opts.mode;
    if (mode === 'smudge') return this.smudgeDab(cx, cy, radius, x0, y0, x1, y1);
    if (mode === 'heal') this.computeHealOffset(cx, cy, radius);
    const base = [0, 0, 0, 0];
    const srcPx = [0, 0, 0, 0];
    const col = b.color;
    const colA = col.a;
    const sel = this.opts.selection;
    for (let ty = (y0 / TILE) | 0; ty <= ((y1 / TILE) | 0); ty++)
      for (let tx = (x0 / TILE) | 0; tx <= ((x1 / TILE) | 0); tx++) {
        const ti = s.tileIndex(tx, ty);
        const tile = s.writableTile(ti);
        let cov = this.coverage.get(ti);
        if (!cov) this.coverage.set(ti, (cov = new Float32Array(TILE * TILE)));
        const sx0 = Math.max(x0, tx * TILE), sx1 = Math.min(x1, tx * TILE + TILE - 1);
        const sy0 = Math.max(y0, ty * TILE), sy1 = Math.min(y1, ty * TILE + TILE - 1);
        for (let y = sy0; y <= sy1; y++)
          for (let x = sx0; x <= sx1; x++) {
            const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
            let a = dabAlpha(d, radius, b.hardness) * flow;
            if (a <= 0) continue;
            if (sel) {
              a *= sel(x, y);
              if (a <= 0) continue;
            }
            const li = (y - ty * TILE) * TILE + (x - tx * TILE);
            const c0 = cov[li];
            const c = c0 + a * (1 - c0);
            cov[li] = c;
            const A = c * b.opacity;
            const o = li * s.channels;
            this.originalPixel(ti, o, base);
            if (mode === 'mask') {
              const target = this.opts.maskValue ?? 255;
              tile[o] = base[0] + (target - base[0]) * A;
              continue;
            }
            const ab = base[3] / 255;
            if (mode === 'erase') {
              tile[o] = base[0]; tile[o + 1] = base[1]; tile[o + 2] = base[2];
              tile[o + 3] = base[3] * (1 - A);
              continue;
            }
            let sr: number, sg: number, sb: number, sa: number;
            if (mode === 'clone' || mode === 'heal') {
              const off = this.opts.cloneOffset ?? { dx: 0, dy: 0 };
              if (this.opts.cloneSample) this.opts.cloneSample(Math.round(x + off.dx), Math.round(y + off.dy), srcPx);
              else this.sourcePixel(this.opts.cloneSource ?? s, Math.round(x + off.dx), Math.round(y + off.dy), srcPx);
              sr = srcPx[0]; sg = srcPx[1]; sb = srcPx[2]; sa = (srcPx[3] / 255) * A;
              if (mode === 'heal') {
                sr += this.healOffset[0]; sg += this.healOffset[1]; sb += this.healOffset[2];
              }
            } else if (mode === 'dodge' || mode === 'burn' || mode === 'sponge') {
              const out = toneAdjust(mode, base, this.opts);
              tile[o] = base[0] + (out[0] - base[0]) * A;
              tile[o + 1] = base[1] + (out[1] - base[1]) * A;
              tile[o + 2] = base[2] + (out[2] - base[2]) * A;
              tile[o + 3] = base[3];
              continue;
            } else {
              sr = col.r; sg = col.g; sb = col.b; sa = A * colA;
            }
            if (this.opts.lockAlpha) {
              tile[o] = base[0] + (sr - base[0]) * sa;
              tile[o + 1] = base[1] + (sg - base[1]) * sa;
              tile[o + 2] = base[2] + (sb - base[2]) * sa;
              tile[o + 3] = base[3];
              continue;
            }
            const ao = sa + ab * (1 - sa);
            if (ao <= 0) {
              tile[o] = tile[o + 1] = tile[o + 2] = tile[o + 3] = 0;
              continue;
            }
            tile[o] = (sr * sa + base[0] * ab * (1 - sa)) / ao;
            tile[o + 1] = (sg * sa + base[1] * ab * (1 - sa)) / ao;
            tile[o + 2] = (sb * sa + base[2] * ab * (1 - sa)) / ao;
            tile[o + 3] = ao * 255;
          }
      }
    return { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
  }

  /**
   * Smudge (finger) dab. The finger carries a premultiplied colour per tip
   * pixel; at each dab it mixes with what is under it (strength = how much of
   * the carried colour survives), is laid down with the tip's falloff and is
   * then carried on. Works on the current pixels, not the pre-stroke ones, so
   * colour is dragged along the stroke.
   */
  private smudgeDab(cx: number, cy: number, radius: number, x0: number, y0: number, x1: number, y1: number) {
    const s = this.surface;
    const b = this.brush;
    const strength = Math.max(0, Math.min(1, this.opts.smudgeStrength ?? 0.5));
    const sel = this.opts.selection;
    const sample = this.opts.smudgeSample;
    const icx = Math.round(cx), icy = Math.round(cy);
    let first = false;
    if (!this.carry) {
      this.carryR = Math.ceil(Math.max(radius, b.size / 2)) + 1;
      const d = this.carryR * 2 + 1;
      this.carry = new Float32Array(d * d * 4);
      first = true;
    }
    const R = this.carryR, D = R * 2 + 1;
    const carry = this.carry;
    const px = [0, 0, 0, 0];
    const col = b.color;
    let lastTi = -1;
    let tile = null as unknown as Uint8ClampedArray;
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const lx = x - icx + R, ly = y - icy + R;
        if (lx < 0 || ly < 0 || lx >= D || ly >= D) continue;
        const ci = (ly * D + lx) * 4;
        const ti = s.tileIndex((x / TILE) | 0, (y / TILE) | 0);
        if (ti !== lastTi) {
          lastTi = ti;
          tile = s.writableTile(ti);
        }
        const o = ((y % TILE) * TILE + (x % TILE)) * 4;
        // what the finger touches (premultiplied)
        if (sample) sample(x, y, px);
        else for (let k = 0; k < 4; k++) px[k] = tile[o + k];
        const pa = px[3] / 255;
        const ur = px[0] * pa, ug = px[1] * pa, ub = px[2] * pa, ua = px[3];
        if (first) {
          if (this.opts.fingerPainting) {
            carry[ci] = col.r * col.a; carry[ci + 1] = col.g * col.a; carry[ci + 2] = col.b * col.a; carry[ci + 3] = col.a * 255;
          } else {
            carry[ci] = ur; carry[ci + 1] = ug; carry[ci + 2] = ub; carry[ci + 3] = ua;
          }
        }
        let a = dabAlpha(Math.hypot(x + 0.5 - cx, y + 0.5 - cy), radius, b.hardness);
        if (a <= 0) continue;
        if (sel) {
          a *= sel(x, y);
          if (a <= 0) continue;
        }
        // mix: the carried colour keeps `strength`, the rest is picked up here
        const mr = carry[ci] * strength + ur * (1 - strength);
        const mg = carry[ci + 1] * strength + ug * (1 - strength);
        const mb = carry[ci + 2] * strength + ub * (1 - strength);
        const ma = carry[ci + 3] * strength + ua * (1 - strength);
        carry[ci] = mr; carry[ci + 1] = mg; carry[ci + 2] = mb; carry[ci + 3] = ma;
        // lay it down over the layer's own current pixel
        const ba = tile[o + 3] / 255;
        const br = tile[o] * ba, bg = tile[o + 1] * ba, bb = tile[o + 2] * ba, bA = tile[o + 3];
        if (this.opts.lockAlpha) {
          const na = ma > 0 ? 255 / ma : 0;
          tile[o] = tile[o] + (mr * na - tile[o]) * a * (ma / 255);
          tile[o + 1] = tile[o + 1] + (mg * na - tile[o + 1]) * a * (ma / 255);
          tile[o + 2] = tile[o + 2] + (mb * na - tile[o + 2]) * a * (ma / 255);
          continue;
        }
        const rA = bA + (ma - bA) * a;
        if (rA <= 0.001) {
          tile[o] = tile[o + 1] = tile[o + 2] = tile[o + 3] = 0;
          continue;
        }
        const k = 255 / rA;
        tile[o] = (br + (mr - br) * a) * k;
        tile[o + 1] = (bg + (mg - bg) * a) * k;
        tile[o + 2] = (bb + (mb - bb) * a) * k;
        tile[o + 3] = rA;
      }
    return { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
  }

  private computeHealOffset(cx: number, cy: number, radius: number) {
    const off = this.opts.cloneOffset ?? { dx: 0, dy: 0 };
    const src = this.opts.cloneSource ?? this.surface;
    const px = [0, 0, 0, 0];
    const t = [0, 0, 0], sm = [0, 0, 0];
    let n = 0;
    // sample a ring just outside the dab: the colour context to match
    const ring = radius * 1.15 + 1;
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      const x = Math.round(cx + Math.cos(a) * ring), y = Math.round(cy + Math.sin(a) * ring);
      if (x < 0 || y < 0 || x >= this.surface.width || y >= this.surface.height) continue;
      this.sourcePixel(this.surface, x, y, px);
      if (px[3] === 0) continue;
      t[0] += px[0]; t[1] += px[1]; t[2] += px[2];
      if (this.opts.cloneSample) this.opts.cloneSample(Math.round(x + off.dx), Math.round(y + off.dy), px);
      else this.sourcePixel(src, Math.round(x + off.dx), Math.round(y + off.dy), px);
      sm[0] += px[0]; sm[1] += px[1]; sm[2] += px[2];
      n++;
    }
    this.healOffset = n ? [(t[0] - sm[0]) / n, (t[1] - sm[1]) / n, (t[2] - sm[2]) / n] : [0, 0, 0];
  }

  /** Catch the smoothed position up to the last raw input (called on pointer up). */
  flush(p: InputPoint): void {
    if (!this.smoothed || this.ended) return;
    this.smoothed = { ...p };
    this.segmentTo(p);
  }

  /** Finish the stroke: returns the undo patch (null if nothing changed). */
  end(): Reversible | null {
    if (this.ended) return null;
    this.ended = true;
    this.surface.record(null);
    this.coverage.clear();
    return this.recorder.finish();
  }

  /** Abort: restore every touched tile. */
  cancel(): void {
    if (this.ended) return;
    this.ended = true;
    this.surface.record(null);
    this.recorder.rollback();
  }
}

function toneAdjust(mode: 'dodge' | 'burn' | 'sponge', px: number[], opts: StrokeOptions): number[] {
  const exp = opts.exposure ?? 0.5;
  if (mode === 'sponge') {
    const [h, s, l] = rgbToHsl(px[0], px[1], px[2]);
    const ns = opts.spongeSaturate ? s + (1 - s) * exp : s * (1 - exp);
    return hslToRgb(h, Math.max(0, Math.min(1, ns)), l);
  }
  const lum = (0.299 * px[0] + 0.587 * px[1] + 0.114 * px[2]) / 255;
  const range = opts.toneRange ?? 'midtones';
  const w = range === 'shadows' ? (1 - lum) ** 2 : range === 'highlights' ? lum ** 2 : 1 - (2 * lum - 1) ** 2;
  const k = exp * w;
  return [0, 1, 2].map((i) => (mode === 'dodge' ? px[i] + (255 - px[i]) * k : px[i] * (1 - k)));
}

/** Fill an RGBA surface region with a colour, weighted by an optional selection (one undo patch). */
export function fillSurface(surface: Surface, color: RGBA, selection?: (x: number, y: number) => number, rect?: { x: number; y: number; width: number; height: number }): Reversible | null {
  const rec = new TileRecorder();
  surface.record(rec);
  const r = rect ?? { x: 0, y: 0, width: surface.width, height: surface.height };
  const x0 = Math.max(0, r.x), y0 = Math.max(0, r.y), x1 = Math.min(surface.width, r.x + r.width), y1 = Math.min(surface.height, r.y + r.height);
  for (let ty = (y0 / TILE) | 0; ty <= (((y1 - 1) / TILE) | 0); ty++)
    for (let tx = (x0 / TILE) | 0; tx <= (((x1 - 1) / TILE) | 0); tx++) {
      const ti = surface.tileIndex(tx, ty);
      const tile = surface.writableTile(ti);
      for (let y = Math.max(y0, ty * TILE); y < Math.min(y1, ty * TILE + TILE); y++)
        for (let x = Math.max(x0, tx * TILE); x < Math.min(x1, tx * TILE + TILE); x++) {
          const k = (selection ? selection(x, y) : 1) * color.a;
          if (k <= 0) continue;
          const o = ((y - ty * TILE) * TILE + (x - tx * TILE)) * 4;
          if (surface.channels !== 4) continue;
          const ab = tile[o + 3] / 255;
          const ao = k + ab * (1 - k);
          tile[o] = (color.r * k + tile[o] * ab * (1 - k)) / ao;
          tile[o + 1] = (color.g * k + tile[o + 1] * ab * (1 - k)) / ao;
          tile[o + 2] = (color.b * k + tile[o + 2] * ab * (1 - k)) / ao;
          tile[o + 3] = ao * 255;
        }
    }
  surface.record(null);
  return rec.finish();
}

/** Clear (make transparent / set mask value) where selected. */
export function clearSurface(surface: Surface, selection?: (x: number, y: number) => number, value = 0): Reversible | null {
  const rec = new TileRecorder();
  surface.record(rec);
  const c = surface.channels;
  for (let ti = 0; ti < surface.tiles.length; ti++) {
    const tr = surface.tileRect(ti);
    if (!surface.tiles[ti] && surface.fill === value) continue;
    const tile = surface.writableTile(ti);
    for (let y = 0; y < tr.height; y++)
      for (let x = 0; x < tr.width; x++) {
        const k = selection ? selection(tr.x + x, tr.y + y) : 1;
        if (k <= 0) continue;
        const o = (y * TILE + x) * c;
        if (c === 4) tile[o + 3] = tile[o + 3] * (1 - k);
        else tile[o] = tile[o] + (value - tile[o]) * k;
      }
  }
  surface.record(null);
  return rec.finish();
}

/** Replace a whole surface's pixels from a buffer, as one undo patch (filters, warps). */
export function replacePixels(surface: Surface, data: Uint8ClampedArray, selection?: (x: number, y: number) => number): Reversible | null {
  const rec = new TileRecorder();
  surface.record(rec);
  const c = surface.channels;
  if (!selection) surface.fromBuffer({ width: surface.width, height: surface.height, channels: c, data });
  else {
    const orig = surface.toBuffer().data;
    const mixed = new Uint8ClampedArray(orig.length);
    for (let y = 0; y < surface.height; y++)
      for (let x = 0; x < surface.width; x++) {
        const k = selection(x, y);
        const o = (y * surface.width + x) * c;
        for (let i = 0; i < c; i++) mixed[o + i] = orig[o + i] + (data[o + i] - orig[o + i]) * k;
      }
    surface.fromBuffer({ width: surface.width, height: surface.height, channels: c, data: mixed });
  }
  surface.record(null);
  return rec.finish();
}

/** Linear / radial gradient into an RGBA surface (gradient tool on pixel layers). */
export function gradientFill(
  surface: Surface,
  stops: Array<{ offset: number; color: RGBA }>,
  kind: 'linear' | 'radial',
  p0: { x: number; y: number },
  p1: { x: number; y: number },
  selection?: (x: number, y: number) => number,
): Reversible | null {
  const sorted = stops.slice().sort((a, b) => a.offset - b.offset);
  const colorAt = (t: number): RGBA => {
    t = Math.max(0, Math.min(1, t));
    if (t <= sorted[0].offset) return sorted[0].color;
    for (let i = 0; i < sorted.length - 1; i++) {
      const a = sorted[i], b = sorted[i + 1];
      if (t <= b.offset) {
        const k = (t - a.offset) / Math.max(1e-9, b.offset - a.offset);
        return { r: a.color.r + (b.color.r - a.color.r) * k, g: a.color.g + (b.color.g - a.color.g) * k, b: a.color.b + (b.color.b - a.color.b) * k, a: a.color.a + (b.color.a - a.color.a) * k };
      }
    }
    return sorted[sorted.length - 1].color;
  };
  const dx = p1.x - p0.x, dy = p1.y - p0.y;
  const l2 = dx * dx + dy * dy || 1;
  const len = Math.sqrt(l2);
  const data = surface.toBuffer().data;
  for (let y = 0; y < surface.height; y++)
    for (let x = 0; x < surface.width; x++) {
      const px = x + 0.5, py = y + 0.5;
      const t = kind === 'linear' ? ((px - p0.x) * dx + (py - p0.y) * dy) / l2 : Math.hypot(px - p0.x, py - p0.y) / len;
      const c = colorAt(t);
      const o = (y * surface.width + x) * 4;
      const k = c.a;
      const ab = data[o + 3] / 255;
      const ao = k + ab * (1 - k);
      if (ao <= 0) continue;
      data[o] = (c.r * k + data[o] * ab * (1 - k)) / ao;
      data[o + 1] = (c.g * k + data[o + 1] * ab * (1 - k)) / ao;
      data[o + 2] = (c.b * k + data[o + 2] * ab * (1 - k)) / ao;
      data[o + 3] = ao * 255;
    }
  return replacePixels(surface, data, selection);
}
