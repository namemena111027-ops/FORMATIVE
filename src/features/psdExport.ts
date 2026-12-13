import type { DocSession } from '../app/session';
import type { BlendMode, FormativeDocument, GroupNode, ID, SceneNode } from '../core/document/types';
import { worldMatrix } from '../core/document/tree';
import type { Rect } from '../core/geometry/rect';
import { worldBounds } from '../engine/render/bounds';
import { renderScene } from '../engine/render/renderer';
import { createCanvas, ctx2d, type Ctx2D } from '../engine/render/canvas';
import { compose, scaling, translate } from '../core/geometry/matrix';

/**
 * Layered PSD writer (8-bit RGB, version 1). Every object becomes a pixel
 * layer at its place in the stack, groups become layer groups (section
 * dividers), and a merged composite is stored for readers that only show the
 * flattened image. Kept as Photoshop layer properties: name (Unicode), opacity,
 * fill opacity, blend mode, Pass Through, visibility, clipping, lock and
 * transparency lock, and a pixel layer's mask when it lies on whole pixels.
 * Everything else that cannot be expressed is drawn into the layer's pixels
 * (vector shapes, type, layer styles, vector and opacity masks) or left out of
 * the layers (adjustment layers), and listed in the report.
 */

export interface PsdExportOptions {
  /** world region that becomes the PSD canvas */
  region: Rect;
  /** output px per document px */
  scale: number;
  /** false: the artboard's background colour is added as a bottom layer */
  transparent: boolean;
  /** the artboard whose background is drawn (null: all) */
  artboardId: ID | null;
  /** pixels per inch stored in the file (ResolutionInfo) */
  ppi: number;
}

export interface PsdExportResult {
  bytes: Uint8Array;
  report: string[];
  /** layer records written (pixel layers and groups, not counting group end markers) */
  layers: number;
}

/** Photoshop's limit for the version-1 format (PSB is not written) */
const MAX_SIDE = 30000;

const BLEND_KEY: Partial<Record<BlendMode, string>> = {
  normal: 'norm', multiply: 'mul ', screen: 'scrn', overlay: 'over', darken: 'dark', lighten: 'lite', 'color-dodge': 'div ', 'color-burn': 'idiv',
  'hard-light': 'hLit', 'soft-light': 'sLit', difference: 'diff', exclusion: 'smud', hue: 'hue ', saturation: 'sat ', color: 'colr', luminosity: 'lum ',
  dissolve: 'diss', 'linear-burn': 'lbrn', 'linear-dodge': 'lddg', 'darker-color': 'dkCl', 'lighter-color': 'lgCl', 'vivid-light': 'vLit',
  'linear-light': 'lLit', 'pin-light': 'pLit', 'hard-mix': 'hMix', subtract: 'fsub', divide: 'fdiv',
};

// ── binary writer ───────────────────────────────────────────────────────────

class Writer {
  buf = new Uint8Array(1 << 16);
  dv = new DataView(this.buf.buffer);
  o = 0;
  private grow(n: number) {
    if (this.o + n <= this.buf.length) return;
    let len = this.buf.length * 2;
    while (len < this.o + n) len *= 2;
    const b = new Uint8Array(len);
    b.set(this.buf.subarray(0, this.o));
    this.buf = b;
    this.dv = new DataView(b.buffer);
  }
  u8(v: number) { this.grow(1); this.buf[this.o++] = v & 255; }
  u16(v: number) { this.grow(2); this.dv.setUint16(this.o, v); this.o += 2; }
  i16(v: number) { this.grow(2); this.dv.setInt16(this.o, v); this.o += 2; }
  u32(v: number) { this.grow(4); this.dv.setUint32(this.o, v >>> 0); this.o += 4; }
  i32(v: number) { this.grow(4); this.dv.setInt32(this.o, v); this.o += 4; }
  sig(s: string) { for (let i = 0; i < 4; i++) this.u8(s.charCodeAt(i)); }
  bytes(b: Uint8Array) { this.grow(b.length); this.buf.set(b, this.o); this.o += b.length; }
  zeros(n: number) { this.grow(n); this.buf.fill(0, this.o, this.o + n); this.o += n; }
  /** a length-prefixed block, zero-padded to a multiple of `pad`; the length counts the padding */
  section(pad: number, body: () => void) {
    const at = this.o;
    this.u32(0);
    const start = this.o;
    body();
    while ((this.o - start) % pad) this.u8(0);
    this.dv.setUint32(at, this.o - start);
  }
  result() { return this.buf.slice(0, this.o); }
}

/** PackBits (Apple RLE) of one row. */
export function packBits(row: Uint8Array): Uint8Array {
  const out = new Uint8Array(row.length + Math.ceil(row.length / 128) + 1);
  let o = 0, i = 0;
  const n = row.length;
  while (i < n) {
    // a run of 3 or more equal bytes is encoded as a repeat
    let run = 1;
    while (i + run < n && run < 128 && row[i + run] === row[i]) run++;
    if (run >= 3) {
      out[o++] = (257 - run) & 255;
      out[o++] = row[i];
      i += run;
      continue;
    }
    // literals up to the next run of 3
    const start = i;
    while (i < n && i - start < 128) {
      if (i + 2 < n && row[i] === row[i + 1] && row[i] === row[i + 2]) break;
      i++;
    }
    out[o++] = i - start - 1;
    out.set(row.subarray(start, i), o);
    o += i - start;
  }
  return out.subarray(0, o);
}

/** One channel's image data: compression 1 (RLE) with its row byte counts, or 0 for an empty channel. */
function encodeChannel(plane: Uint8Array, w: number, h: number): Uint8Array {
  if (!w || !h) return new Uint8Array(2); // compression 0, no data
  const rows: Uint8Array[] = [];
  let total = 0;
  for (let y = 0; y < h; y++) {
    const r = packBits(plane.subarray(y * w, (y + 1) * w));
    rows.push(r);
    total += r.length;
  }
  const out = new Uint8Array(2 + 2 * h + total);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, 1);
  let o = 2 + 2 * h;
  rows.forEach((r, y) => {
    dv.setUint16(2 + 2 * y, r.length);
    out.set(r, o);
    o += r.length;
  });
  return out;
}

// ── layers ─────────────────────────────────────────────────────────────────

interface Channel { id: number; data: Uint8Array }
interface LayerRec {
  rect: { top: number; left: number; bottom: number; right: number };
  channels: Channel[];
  blend: string;
  opacity: number;
  clipping: boolean;
  hidden: boolean;
  lockAlpha: boolean;
  locked: boolean;
  name: string;
  /** lsct: 0 none, 1 open folder, 3 bounding divider */
  section: 0 | 1 | 3;
  sectionKey?: string;
  fillOpacity?: number;
  mask?: { top: number; left: number; bottom: number; right: number; def: number; disabled: boolean };
}

const EMPTY_RECT = { top: 0, left: 0, bottom: 0, right: 0 };
const emptyChannels = (): Channel[] => [-1, 0, 1, 2].map((id) => ({ id, data: new Uint8Array(2) }));

/** Planar channels of an RGBA buffer cropped to its non-transparent pixels. */
function layerChannels(data: Uint8ClampedArray, w: number, h: number) {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (data[(y * w + x) * 4 + 3]) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
  if (x1 < 0) return null;
  const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
  const planes = [new Uint8Array(cw * ch), new Uint8Array(cw * ch), new Uint8Array(cw * ch), new Uint8Array(cw * ch)];
  for (let y = 0; y < ch; y++)
    for (let x = 0; x < cw; x++) {
      const s = ((y + y0) * w + x + x0) * 4, d = y * cw + x;
      planes[0][d] = data[s];
      planes[1][d] = data[s + 1];
      planes[2][d] = data[s + 2];
      planes[3][d] = data[s + 3];
    }
  const channels: Channel[] = [
    { id: -1, data: encodeChannel(planes[3], cw, ch) },
    { id: 0, data: encodeChannel(planes[0], cw, ch) },
    { id: 1, data: encodeChannel(planes[1], cw, ch) },
    { id: 2, data: encodeChannel(planes[2], cw, ch) },
  ];
  return { x: x0, y: y0, w: cw, h: ch, channels };
}

const hasEffects = (n: SceneNode) => n.effects.some((e) => e.enabled);

export function exportPsd(s: DocSession, o: PsdExportOptions): PsdExportResult {
  const W = Math.max(1, Math.round(o.region.width * o.scale));
  const H = Math.max(1, Math.round(o.region.height * o.scale));
  if (W > MAX_SIDE || H > MAX_SIDE) throw new RangeError(`PSD export is limited to ${MAX_SIDE}×${MAX_SIDE} px (this would be ${W}×${H}).`);
  if (W * H > 16384 * 16384) throw new RangeError(`Export size ${W}×${H} exceeds the supported maximum.`);
  const doc = s.doc;
  const report = new Set<string>();
  const records: LayerRec[] = [];
  const root = doc.nodes[doc.rootId] as GroupNode;
  const sx = W / o.region.width, sy = H / o.region.height;

  /** world rect → canvas pixel rect (rounded outwards), clipped to the canvas */
  const toCanvas = (r: Rect) => {
    const x0 = Math.max(0, Math.floor((r.x - o.region.x) * sx)), y0 = Math.max(0, Math.floor((r.y - o.region.y) * sy));
    const x1 = Math.min(W, Math.ceil((r.x + r.width - o.region.x) * sx)), y1 = Math.min(H, Math.ceil((r.y + r.height - o.region.y) * sy));
    return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
  };

  // Every layer is drawn on one canvas the size of the whole export with the
  // same view as the merged image, and read back from its own rectangle. A
  // canvas cut to the layer's size would be cheaper, but WebKit antialiases
  // curves differently on canvases of different sizes, so the layers would
  // not add up to the merged image there.
  const view = compose(scaling(sx, sy), translate(-o.region.x, -o.region.y));
  let work: Ctx2D | null = null;
  const workCtx = () => (work ??= ctx2d(createCanvas(W, H)));

  /** One node drawn alone (with its descendants), visible, at full opacity, in Normal mode. */
  const renderAlone = (id: ID, patch: Partial<SceneNode>, px: { x: number; y: number; w: number; h: number }) => {
    const n = doc.nodes[id];
    const nodes: Record<ID, SceneNode> = {};
    const visit = (nid: ID) => {
      const x = doc.nodes[nid];
      nodes[nid] = x;
      if (x.type === 'group') x.children.forEach(visit);
    };
    visit(id);
    const solo: FormativeDocument = {
      ...doc,
      nodes: { ...nodes, [root.id]: { ...root, children: [id] }, [id]: { ...n, parent: root.id, transform: worldMatrix(doc, id), visible: true, opacity: 1, blendMode: 'normal', clipped: false, ...patch } as SceneNode },
    };
    const g = workCtx();
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(px.x, px.y, px.w, px.h);
    g.beginPath();
    g.rect(px.x, px.y, px.w, px.h);
    g.clip();
    renderScene(g, solo, s.res, { view, width: W, height: H, backgrounds: false });
    g.restore();
    return g.getImageData(px.x, px.y, px.w, px.h).data;
  };

  const blendOf = (n: SceneNode) => {
    const k = BLEND_KEY[n.blendMode];
    if (!k) report.add(`Blend mode “${n.blendMode}” has no Photoshop equivalent and was written as Normal.`);
    return k ?? 'norm';
  };

  const leaf = (n: SceneNode, asGroup = false) => {
    const wb = worldBounds(doc, n.id, s.res.measurer, true);
    const px = wb && toCanvas(wb);
    if (!px) return; // nothing of it on this canvas
    const effects = hasEffects(n);
    if (effects) report.add('Layer styles (shadows, glows, strokes, overlays…) were drawn into the layer pixels.');
    if (n.vectorMask || n.opacityMask) report.add('Vector masks and opacity masks were drawn into the layer pixels.');
    if (n.type === 'text') report.add('Type was exported as pixels (not editable text in Photoshop).');
    else if (n.type === 'path' || n.type === 'symbol') report.add('Vector objects were exported as pixel layers.');
    if (asGroup) report.add('Groups with a mask, layer styles or a live Repeat/Blend were exported as one pixel layer.');
    const patch: Partial<SceneNode> = {};
    // a mask on whole pixels stays a Photoshop layer mask
    let mask: LayerRec['mask'];
    let maskChannel: Channel | undefined;
    const m = worldMatrix(doc, n.id);
    const lm = n.mask;
    const s1 = Math.abs(sx - 1) < 1e-9 && Math.abs(sy - 1) < 1e-9;
    if (lm && !effects && s1 && m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 1 && Number.isInteger(m[4] - o.region.x) && Number.isInteger(m[5] - o.region.y)) {
      const surf = s.res.rasters.get(lm.rasterId);
      if (surf) {
        const data = new Uint8Array(surf.toBuffer().data);
        if (lm.inverted) for (let i = 0; i < data.length; i++) data[i] = 255 - data[i];
        const left = m[4] - o.region.x + lm.x, top = m[5] - o.region.y + lm.y;
        mask = { top, left, bottom: top + lm.height, right: left + lm.width, def: lm.inverted ? 255 - lm.outside : lm.outside, disabled: !lm.enabled };
        maskChannel = { id: -2, data: encodeChannel(data, lm.width, lm.height) };
        patch.mask = null;
      }
    } else if (lm) report.add('Layer masks on rotated, scaled or off-pixel layers (or with layer styles) were drawn into the layer pixels.');
    // fill opacity stays a layer property unless layer styles were drawn into the pixels
    const fill = n.fillOpacity ?? 1;
    let fillOpacity: number | undefined;
    if (fill < 1 && !effects) {
      fillOpacity = fill;
      patch.fillOpacity = 1;
    }
    const pixels = renderAlone(n.id, patch, px);
    const c = layerChannels(pixels, px.w, px.h);
    const rect = c ? { top: px.y + c.y, left: px.x + c.x, bottom: px.y + c.y + c.h, right: px.x + c.x + c.w } : EMPTY_RECT;
    const channels = c ? c.channels : emptyChannels();
    if (maskChannel) channels.push(maskChannel);
    records.push({
      rect, channels, blend: blendOf(n), opacity: n.opacity, clipping: n.clipped, hidden: !n.visible,
      lockAlpha: n.type === 'raster' && n.lockAlpha, locked: n.locked, name: n.name, section: 0, fillOpacity, mask,
    });
  };

  const visit = (id: ID) => {
    const n = doc.nodes[id];
    if (!n) return;
    if (n.type === 'adjustment') {
      report.add('Adjustment layers are not written as Photoshop adjustment layers; their effect is only in the merged image.');
      return;
    }
    if (n.type === 'group') {
      if (n.live || n.mask || n.vectorMask || n.opacityMask || hasEffects(n) || (n.fillOpacity ?? 1) < 1) return leaf(n, true);
      records.push({ rect: EMPTY_RECT, channels: emptyChannels(), blend: 'norm', opacity: 1, clipping: false, hidden: false, lockAlpha: false, locked: false, name: '</Layer group>', section: 3 });
      n.children.forEach(visit);
      const pass = !!n.passThrough && n.blendMode === 'normal';
      const blend = pass ? 'pass' : blendOf(n);
      records.push({ rect: EMPTY_RECT, channels: emptyChannels(), blend: pass ? 'norm' : blend, opacity: n.opacity, clipping: n.clipped, hidden: !n.visible, lockAlpha: false, locked: n.locked, name: n.name, section: 1, sectionKey: blend });
      return;
    }
    leaf(n);
  };

  // the artboard background as a bottom layer, so the layered file looks like the merged image
  if (!o.transparent) {
    const abs = doc.artboards.filter((a) => (o.artboardId ? a.id === o.artboardId : true) && a.background && a.background.a > 0);
    for (const ab of abs) {
      const px = toCanvas(ab);
      if (!px) continue;
      const bg = ab.background!;
      const n = px.w * px.h;
      const planes = [bg.r, bg.g, bg.b, Math.round(bg.a * 255)].map((v) => new Uint8Array(n).fill(v));
      records.push({
        rect: { top: px.y, left: px.x, bottom: px.y + px.h, right: px.x + px.w },
        channels: [{ id: -1, data: encodeChannel(planes[3], px.w, px.h) }, ...[0, 1, 2].map((id) => ({ id, data: encodeChannel(planes[id], px.w, px.h) }))],
        blend: 'norm', opacity: 1, clipping: false, hidden: false, lockAlpha: false, locked: false, name: abs.length > 1 ? `${ab.name} background` : 'Background', section: 0,
      });
    }
  }
  root.children.forEach(visit);

  // merged image (straight colour; partly transparent pixels matted with white, as Photoshop stores it)
  const g = workCtx();
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, W, H);
  g.restore();
  renderScene(g, doc, s.res, { view, width: W, height: H, backgrounds: o.transparent ? false : o.artboardId ? new Set([o.artboardId]) : true });
  const merged = g.getImageData(0, 0, W, H).data;
  let alpha = false;
  for (let i = 3; i < merged.length; i += 4) if (merged[i] !== 255) { alpha = true; break; }

  const w = new Writer();
  w.sig('8BPS');
  w.u16(1);
  w.zeros(6);
  w.u16(alpha ? 4 : 3);
  w.u32(H);
  w.u32(W);
  w.u16(8);
  w.u16(3); // RGB
  w.u32(0); // colour mode data
  // image resources: ResolutionInfo (0x03ED)
  w.section(1, () => {
    w.sig('8BIM');
    w.u16(0x03ed);
    w.u16(0); // empty Pascal name, padded to even
    w.u32(16);
    const res = Math.round(o.ppi * 65536);
    w.u32(res); w.u16(1); w.u16(1);
    w.u32(res); w.u16(1); w.u16(1);
  });
  // layer and mask information
  w.section(1, () => {
    w.section(4, () => {
      w.i16(alpha ? -records.length : records.length);
      for (const r of records) {
        w.i32(r.rect.top); w.i32(r.rect.left); w.i32(r.rect.bottom); w.i32(r.rect.right);
        w.u16(r.channels.length);
        for (const c of r.channels) {
          w.i16(c.id);
          w.u32(c.data.length);
        }
        w.sig('8BIM');
        w.sig(r.blend);
        w.u8(Math.round(Math.max(0, Math.min(1, r.opacity)) * 255));
        w.u8(r.clipping ? 1 : 0);
        w.u8((r.lockAlpha ? 1 : 0) | (r.hidden ? 2 : 0) | 8 | (r.section ? 16 : 0));
        w.u8(0);
        w.section(1, () => {
          // layer mask data
          w.section(1, () => {
            if (!r.mask) return;
            w.i32(r.mask.top); w.i32(r.mask.left); w.i32(r.mask.bottom); w.i32(r.mask.right);
            w.u8(r.mask.def);
            w.u8(r.mask.disabled ? 2 : 0);
            w.zeros(2);
          });
          w.u32(0); // blending ranges
          // Pascal name (ASCII; the full name is in 'luni'), padded to a multiple of 4
          const ascii = r.name.slice(0, 255).replace(/[^\x20-\x7e]/g, '?');
          w.u8(ascii.length);
          for (let i = 0; i < ascii.length; i++) w.u8(ascii.charCodeAt(i));
          w.zeros((4 - ((ascii.length + 1) % 4)) % 4);
          w.sig('8BIM'); w.sig('luni');
          w.section(4, () => {
            w.u32(r.name.length);
            for (let i = 0; i < r.name.length; i++) w.u16(r.name.charCodeAt(i));
          });
          if (r.section) {
            w.sig('8BIM'); w.sig('lsct');
            w.section(1, () => {
              w.u32(r.section);
              if (r.sectionKey) {
                w.sig('8BIM');
                w.sig(r.sectionKey);
              }
            });
          }
          if (r.fillOpacity !== undefined) {
            w.sig('8BIM'); w.sig('iOpa');
            w.section(1, () => { w.u8(Math.round(r.fillOpacity! * 255)); w.zeros(3); });
          }
          if (r.locked) {
            w.sig('8BIM'); w.sig('lspf');
            w.section(1, () => w.u32(0x80000000));
          }
        });
      }
      for (const r of records) for (const c of r.channels) w.bytes(c.data);
    });
    w.u32(0); // global layer mask info
  });
  // merged image data: RLE, all row counts first, then the rows, channel by channel
  const nCh = alpha ? 4 : 3;
  const plane = new Uint8Array(W * H);
  const encoded: Uint8Array[] = [];
  for (let c = 0; c < nCh; c++) {
    for (let i = 0; i < W * H; i++) {
      const a = merged[i * 4 + 3];
      const v = merged[i * 4 + c];
      plane[i] = c < 3 && alpha && a > 0 && a < 255 ? Math.round(v * (a / 255) + 255 * (1 - a / 255)) : v;
    }
    encoded.push(encodeChannel(plane, W, H));
  }
  w.u16(1);
  for (const e of encoded) w.bytes(e.subarray(2, 2 + 2 * H));
  for (const e of encoded) w.bytes(e.subarray(2 + 2 * H));

  const layers = records.filter((r) => r.section !== 3).length;
  return { bytes: w.result(), report: [...report, `Wrote ${layers} PSD layer(s) and the merged image (${W}×${H} px, 8-bit RGB).`], layers };
}
