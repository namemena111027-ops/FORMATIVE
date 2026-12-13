import type { EditorEngine } from '../app/engine';
import type { BlendMode, GroupNode, ID, SceneNode, FormativeDocument } from '../core/document/types';
import { createGroup, createRaster, createDocument } from '../core/document/factory';
import { insertNode } from '../core/document/tree';
import { translate } from '../core/geometry/matrix';
import { Surface } from '../engine/raster/surface';
import { RenderResources } from '../engine/render/resources';
import { newId } from '../core/document/ids';
import { checkDocumentSchema } from '../core/serialization/schema';

/**
 * Partial PSD reader (§14.4, §83.2). Supported: 8-bit RGB PSD (v1), pixel
 * layers with transparency, opacity, visibility, blend modes, clipping, layer
 * masks, groups (section dividers), unicode names, merged image fallback.
 * Text, smart objects, adjustment and fill layers are imported as their
 * rendered pixels when available, and listed in the compatibility report.
 */

const BLEND: Record<string, BlendMode> = {
  norm: 'normal', 'mul ': 'multiply', scrn: 'screen', over: 'overlay', dark: 'darken', lite: 'lighten', 'div ': 'color-dodge', idiv: 'color-burn',
  hLit: 'hard-light', sLit: 'soft-light', diff: 'difference', smud: 'exclusion', 'hue ': 'hue', 'sat ': 'saturation', colr: 'color', 'lum ': 'luminosity', pass: 'normal',
  diss: 'dissolve', lbrn: 'linear-burn', lddg: 'linear-dodge', dkCl: 'darker-color', lgCl: 'lighter-color', vLit: 'vivid-light', lLit: 'linear-light', pLit: 'pin-light', hMix: 'hard-mix', fsub: 'subtract', fdiv: 'divide',
};
const ADJ_KEYS = new Set(['levl', 'curv', 'brit', 'hue2', 'blnc', 'nvrt', 'post', 'thrs', 'grdm', 'selc', 'mixr', 'vibA', 'expA', 'blwh', 'phfl', 'CgEd', 'SoCo', 'GdFl', 'PtFl']);

export class PsdError extends Error {}

class Reader {
  o = 0;
  dv: DataView;
  constructor(readonly b: Uint8Array) {
    this.dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  }
  need(n: number) {
    if (this.o + n > this.b.length) throw new PsdError('PSD file is truncated or damaged.');
  }
  u8() { this.need(1); return this.b[this.o++]; }
  u16() { this.need(2); const v = this.dv.getUint16(this.o); this.o += 2; return v; }
  i16() { this.need(2); const v = this.dv.getInt16(this.o); this.o += 2; return v; }
  u32() { this.need(4); const v = this.dv.getUint32(this.o); this.o += 4; return v; }
  i32() { this.need(4); const v = this.dv.getInt32(this.o); this.o += 4; return v; }
  str(n: number) { this.need(n); const s = String.fromCharCode(...this.b.subarray(this.o, this.o + n)); this.o += n; return s; }
  skip(n: number) { this.need(n); this.o += n; }
  bytes(n: number) { this.need(n); const s = this.b.subarray(this.o, this.o + n); this.o += n; return s; }
}

function unpackBits(src: Uint8Array, out: Uint8Array, outOffset: number, expected: number): void {
  let i = 0, o = 0;
  while (o < expected && i < src.length) {
    const n = src[i++] << 24 >> 24;
    if (n >= 0) {
      const c = Math.min(n + 1, expected - o);
      out.set(src.subarray(i, i + c), outOffset + o);
      i += n + 1;
      o += c;
    } else if (n !== -128) {
      const c = Math.min(1 - n, expected - o);
      out.fill(src[i++], outOffset + o, outOffset + o + c);
      o += c;
    }
  }
}

/** Largest layer side and area accepted (same limits as the rest of the app). */
const MAX_SIDE = 30000;
const MAX_AREA = 16384 * 16384;

function checkSize(w: number, h: number, what: string) {
  if (w > MAX_SIDE || h > MAX_SIDE || w * h > MAX_AREA) throw new PsdError(`${what} is too large (${w}×${h}).`);
}

/**
 * Reads one channel, or returns null when the record has no data. Sizes are
 * checked against the bytes actually present *before* allocating: raw data
 * needs w·h bytes and PackBits needs at least 2 bytes per 128 pixels per row,
 * so a damaged header cannot make us allocate far more than the file encodes.
 */
function readChannel(r: Reader, w: number, h: number, length: number): Uint8Array | null {
  const start = r.o;
  if (length < 2) {
    r.skip(length);
    return null;
  }
  r.need(length);
  checkSize(w, h, 'A PSD layer');
  const comp = r.u16();
  let out: Uint8Array;
  if (comp === 0) {
    if (length - 2 < w * h) throw new PsdError('PSD channel data is truncated or damaged.');
    out = r.bytes(w * h).slice();
  } else if (comp === 1) {
    if (length < 2 + 2 * h + 2 * h * Math.ceil(w / 128)) throw new PsdError('PSD channel data is truncated or damaged.');
    const counts: number[] = [];
    let total = 0;
    for (let y = 0; y < h; y++) total += counts[y] = r.u16();
    if (2 + 2 * h + total > length) throw new PsdError('PSD channel data is truncated or damaged.');
    out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) unpackBits(r.bytes(counts[y]), out, y * w, w);
  } else throw new PsdError('ZIP-compressed PSD channels are not supported.');
  r.o = start + length;
  return out;
}

interface LayerRec {
  top: number; left: number; bottom: number; right: number;
  channels: Array<{ id: number; length: number }>;
  blend: string; opacity: number; clipping: number; flags: number;
  name: string; section: number; sectionKey: string; kind: 'pixel' | 'text' | 'smart' | 'adjustment';
  fillOpacity: number; locked: boolean;
  mask: { top: number; left: number; bottom: number; right: number; def: number; disabled: boolean; invert: boolean } | null;
}

export interface PsdResult {
  report: string[];
}

export async function importPsd(engine: EditorEngine, bytes: Uint8Array, fileName: string): Promise<PsdResult> {
  const { doc, res, report } = parsePsdToDocument(bytes, fileName);
  engine.openDocument(doc, res);
  return { report };
}

export function parsePsdToDocument(bytes: Uint8Array, fileName: string): { doc: FormativeDocument; res: RenderResources; report: string[] } {
  const r = new Reader(bytes);
  if (r.str(4) !== '8BPS') throw new PsdError('Not a PSD file.');
  const version = r.u16();
  if (version !== 1) throw new PsdError('Large document format (PSB) is not supported.');
  r.skip(6);
  const channels = r.u16();
  const height = r.u32();
  const width = r.u32();
  const depth = r.u16();
  const mode = r.u16();
  if (depth !== 8) throw new PsdError(`${depth}-bit PSD files are not supported (8-bit only).`);
  if (mode !== 3) throw new PsdError('Only RGB PSD files are supported (CMYK, Lab, grayscale and indexed are not).');
  if (channels < 1 || channels > 56) throw new PsdError('PSD file is damaged (invalid channel count).');
  if (width < 1 || height < 1) throw new PsdError('PSD file is damaged (empty canvas).');
  checkSize(width, height, 'The PSD canvas');
  r.skip(r.u32()); // color mode data
  r.skip(r.u32()); // image resources
  const report = new Set<string>();
  const lmLen = r.u32();
  const lmEnd = r.o + lmLen;
  let doc = createDocument({ name: fileName.replace(/\.psd$/i, ''), width, height });
  const res = new RenderResources();
  const addRaster = (surf: Surface) => {
    const id = newId('r');
    res.rasters.set(id, surf);
    doc = { ...doc, rasters: { ...doc.rasters, [id]: { id, width: surf.width, height: surf.height, channels: surf.channels } } };
    return id;
  };
  let layersRead = 0;
  if (lmLen > 0) {
    const liLen = r.u32();
    const liEnd = r.o + liLen;
    if (liLen > 0) {
      const count = Math.abs(r.i16());
      const recs: LayerRec[] = [];
      for (let i = 0; i < count; i++) {
        const rec: LayerRec = { top: r.i32(), left: r.i32(), bottom: r.i32(), right: r.i32(), channels: [], blend: 'norm', opacity: 255, clipping: 0, flags: 0, name: '', section: 0, sectionKey: '', kind: 'pixel', fillOpacity: 255, locked: false, mask: null };
        const nc = r.u16();
        for (let c = 0; c < nc; c++) rec.channels.push({ id: r.i16(), length: r.u32() });
        if (r.str(4) !== '8BIM') throw new PsdError('Damaged layer record.');
        rec.blend = r.str(4);
        rec.opacity = r.u8();
        rec.clipping = r.u8();
        rec.flags = r.u8();
        r.skip(1);
        const extraLen = r.u32();
        const extraEnd = r.o + extraLen;
        const mLen = r.u32();
        if (mLen >= 18) {
          const mStart = r.o;
          const top = r.i32(), left = r.i32(), bottom = r.i32(), right = r.i32();
          const def = r.u8();
          const fl = r.u8();
          rec.mask = { top, left, bottom, right, def, disabled: !!(fl & 2), invert: !!(fl & 4) };
          r.o = mStart + mLen;
        } else r.skip(mLen);
        r.skip(r.u32()); // blending ranges
        const nameLen = r.u8();
        rec.name = new TextDecoder('latin1').decode(r.bytes(nameLen));
        r.skip((4 - ((nameLen + 1) % 4)) % 4);
        while (r.o + 12 <= extraEnd) {
          const sig = r.str(4);
          if (sig !== '8BIM' && sig !== '8B64') break;
          const key = r.str(4);
          const len = r.u32();
          const dataStart = r.o;
          if (key === 'luni' && len >= 4) {
            const n = r.u32();
            let s = '';
            for (let k = 0; k < n && r.o + 2 <= dataStart + len; k++) s += String.fromCharCode(r.u16());
            // eslint-disable-next-line no-control-regex
            rec.name = s.replace(/\u0000+$/, '');
          } else if (key === 'lsct' && len >= 4) {
            rec.section = r.u32();
            if (len >= 12 && r.str(4) === '8BIM') rec.sectionKey = r.str(4);
          } else if (key === 'iOpa' && len >= 1) rec.fillOpacity = r.u8();
          else if (key === 'lspf' && len >= 4) rec.locked = (r.u32() & 0x80000007) !== 0;
          else if (key === 'TySh' || key === 'tySh') rec.kind = 'text';
          else if (key === 'SoLd' || key === 'PlLd' || key === 'SoLE') rec.kind = 'smart';
          else if (ADJ_KEYS.has(key)) rec.kind = 'adjustment';
          r.o = dataStart + len + (len % 2);
          if (r.o > extraEnd) r.o = extraEnd;
        }
        r.o = extraEnd;
        recs.push(rec);
      }
      // channel image data, in record order
      const stack: Array<{ group: GroupNode; nodes: SceneNode[] }> = [];
      const groupKids = new Map<ID, SceneNode[]>();
      const rootChildren: SceneNode[] = [];
      const pushNode = (n: SceneNode) => (stack.length ? stack[stack.length - 1].nodes : rootChildren).push(n);
      for (const rec of recs) {
        const w = rec.right - rec.left, h = rec.bottom - rec.top;
        const data: Record<number, Uint8Array> = {};
        for (const ch of rec.channels) {
          const cw = ch.id === -2 && rec.mask ? rec.mask.right - rec.mask.left : w;
          const chh = ch.id === -2 && rec.mask ? rec.mask.bottom - rec.mask.top : h;
          if (cw <= 0 || chh <= 0) {
            r.skip(ch.length);
            continue;
          }
          const d = readChannel(r, cw, chh, ch.length);
          if (d) data[ch.id] = d;
        }
        if (rec.section === 3) {
          // bounding divider: start of a group (groups close with their folder record)
          stack.push({ group: createGroup('Group'), nodes: [] });
          continue;
        }
        if (rec.section === 1 || rec.section === 2) {
          const g = stack.pop();
          if (!g) continue;
          g.group.name = rec.name || 'Group';
          g.group.opacity = rec.opacity / 255;
          g.group.visible = !(rec.flags & 2);
          // the folder's own blend key ('pass' = Pass Through) is in its section divider
          const key = rec.sectionKey || rec.blend;
          g.group.blendMode = BLEND[key] ?? 'normal';
          if (key === 'pass') g.group.passThrough = true;
          g.group.locked = rec.locked;
          groupKids.set(g.group.id, g.nodes);
          pushNode(g.group);
          continue;
        }
        if (rec.kind === 'text') report.add('Text layers were imported as pixels (PSD type data is not converted to editable text).');
        if (rec.kind === 'smart') report.add('Smart Objects were imported as their rendered pixels.');
        if (rec.kind === 'adjustment') {
          report.add(`Adjustment/fill layer “${rec.name}” was skipped (not converted).`);
          continue;
        }
        if (!BLEND[rec.blend]) report.add(`Blend mode “${rec.blend.trim()}” is not supported and was imported as Normal.`);
        if (w <= 0 || h <= 0) continue;
        if (data[0] === undefined && data[1] === undefined && data[2] === undefined && data[-1] === undefined) {
          report.add(`Layer “${rec.name}” has no pixel data and was skipped.`);
          continue;
        }
        const surf = new Surface(w, h);
        const buf = new Uint8ClampedArray(w * h * 4);
        for (let i = 0; i < w * h; i++) {
          buf[i * 4] = data[0]?.[i] ?? 0;
          buf[i * 4 + 1] = data[1]?.[i] ?? 0;
          buf[i * 4 + 2] = data[2]?.[i] ?? 0;
          buf[i * 4 + 3] = data[-1]?.[i] ?? 255;
        }
        surf.fromBuffer({ width: w, height: h, channels: 4, data: buf });
        const rid = addRaster(surf);
        const node = createRaster(rid, w, h, { name: rec.name || 'Layer', transform: translate(rec.left, rec.top) });
        node.opacity = rec.opacity / 255;
        node.visible = !(rec.flags & 2);
        node.blendMode = BLEND[rec.blend] ?? 'normal';
        node.clipped = rec.clipping === 1;
        node.locked = rec.locked;
        node.lockAlpha = !!(rec.flags & 1);
        if (rec.fillOpacity < 255) node.fillOpacity = rec.fillOpacity / 255;
        if (rec.mask && data[-2]) {
          const mw = rec.mask.right - rec.mask.left, mh = rec.mask.bottom - rec.mask.top;
          const ms = new Surface(mw, mh, 1, rec.mask.def);
          ms.fromBuffer({ width: mw, height: mh, channels: 1, data: new Uint8ClampedArray(data[-2]) });
          const mid = addRaster(ms);
          node.mask = { rasterId: mid, x: rec.mask.left - rec.left, y: rec.mask.top - rec.top, width: mw, height: mh, enabled: !rec.mask.disabled, inverted: rec.mask.invert, outside: rec.mask.def >= 128 ? 255 : 0 };
        }
        pushNode(node);
        layersRead++;
      }
      // insert bottom → top
      const insertAll = (nodes: SceneNode[], parent: ID) => {
        for (const n of nodes) {
          doc = insertNode(doc, n, parent);
          const kids = groupKids.get(n.id);
          if (kids) insertAll(kids, n.id);
        }
      };
      insertAll(rootChildren, doc.rootId);
    }
    r.o = liEnd;
  }
  r.o = lmEnd;
  if (!layersRead) {
    // flattened PSD: read the merged image (planar)
    const comp = r.u16();
    const plane = width * height;
    const planes: Uint8Array[] = [];
    if (comp === 1) {
      if (r.b.length - r.o < 2 * channels * height * (1 + Math.ceil(width / 128))) throw new PsdError('PSD composite image is truncated or damaged.');
      const counts: number[] = [];
      for (let i = 0; i < channels * height; i++) counts.push(r.u16());
      for (let c = 0; c < channels; c++) {
        const out = new Uint8Array(plane);
        for (let y = 0; y < height; y++) unpackBits(r.bytes(counts[c * height + y]), out, y * width, width);
        planes.push(out);
      }
    } else if (comp === 0) {
      if (r.b.length - r.o < channels * plane) throw new PsdError('PSD composite image is truncated or damaged.');
      for (let c = 0; c < channels; c++) planes.push(r.bytes(plane).slice());
    }
    else throw new PsdError('Unsupported PSD compression.');
    const surf = new Surface(width, height);
    const buf = new Uint8ClampedArray(plane * 4);
    for (let i = 0; i < plane; i++) {
      buf[i * 4] = planes[0][i];
      buf[i * 4 + 1] = planes[1]?.[i] ?? planes[0][i];
      buf[i * 4 + 2] = planes[2]?.[i] ?? planes[0][i];
      buf[i * 4 + 3] = channels >= 4 ? planes[3][i] : 255;
    }
    surf.fromBuffer({ width, height, channels: 4, data: buf });
    doc = insertNode(doc, createRaster(addRaster(surf), width, height, { name: 'Background' }));
    report.add('The PSD had no readable layers; the flattened composite was imported.');
  }
  report.add(`Imported ${layersRead} PSD layer(s) as editable FORMATIVE pixel layers.`);
  // the result must be a document this app can save and reopen
  const invalid = checkDocumentSchema(doc);
  if (invalid.length) throw new PsdError(`PSD file is damaged (${invalid[0]}).`);
  return { doc, res, report: [...report] };
}
