import { zlibSync } from 'fflate';
import type { DocSession } from '../app/session';
import { NO_BLEED, type Artboard, type FormativeDocument, type GroupNode, type ID, type Paint, type PathNode, type SceneNode, type BlendMode } from '../core/document/types';
import { type Mat, multiply, IDENTITY } from '../core/geometry/matrix';
import { getSegment, segmentCount, isLineLikeSeg } from './pdfGeom';
import { nodePixels } from '../app/ops/raster';
import { renderRegion } from '../engine/render/renderer';
import { worldBounds } from '../engine/render/bounds';
import { worldMatrix } from '../core/document/tree';
import { expandForExport } from '../engine/render/expand';
import { ctx2d } from '../engine/render/canvas';
import { paintGeometry } from '../core/document/pathEffects';
import { hasPaintBlend, paintStack } from '../core/document/appearance';
import { hasArrowheads, strokeWithArrowheads } from '../core/geometry/arrowheads';
import type { PathGeometry } from '../core/geometry/path';
import { cachedCalligraphicOutline } from '../core/geometry/calligraphic';
import { cachedAlignedDashes, hasAlignedDashes } from '../core/geometry/dashAlign';

/**
 * PDF 1.4 writer (§14.6): one page per artboard at its physical size
 * (px → pt using the document ppi). Plain vector paths with solid fills and
 * strokes, opacity and blend modes are written as real PDF vectors. Anything
 * PDF cannot express directly here (gradients, text without embeddable
 * fonts, masks, effects, adjustment layers) is placed as a 2× image of that
 * object and listed in the report. Colour: DeviceRGB (sRGB values); no ICC,
 * CMYK or PDF/X — those need separate verification.
 */

const PDF_BM: Partial<Record<BlendMode, string>> = {
  normal: 'Normal', multiply: 'Multiply', screen: 'Screen', overlay: 'Overlay', darken: 'Darken', lighten: 'Lighten', 'color-dodge': 'ColorDodge',
  'color-burn': 'ColorBurn', 'hard-light': 'HardLight', 'soft-light': 'SoftLight', difference: 'Difference', exclusion: 'Exclusion', hue: 'Hue', saturation: 'Saturation', color: 'Color', luminosity: 'Luminosity',
};

class PdfWriter {
  private objs: Array<Uint8Array | null> = [null];
  enc = new TextEncoder();
  reserve(): number {
    this.objs.push(null);
    return this.objs.length - 1;
  }
  set(id: number, body: string | Uint8Array): void {
    this.objs[id] = typeof body === 'string' ? this.enc.encode(body) : body;
  }
  add(body: string | Uint8Array): number {
    const id = this.reserve();
    this.set(id, body);
    return id;
  }
  stream(dict: string, data: Uint8Array, compress = true): number {
    const d = compress ? zlibSync(data, { level: 6 }) : data;
    const head = this.enc.encode(`<< ${dict}${compress ? ' /Filter /FlateDecode' : ''} /Length ${d.length} >>\nstream\n`);
    const tail = this.enc.encode('\nendstream');
    const out = new Uint8Array(head.length + d.length + tail.length);
    out.set(head);
    out.set(d, head.length);
    out.set(tail, head.length + d.length);
    return this.add(out);
  }
  finish(rootId: number, info: number): Uint8Array {
    const parts: Uint8Array[] = [this.enc.encode('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n')];
    const offsets: number[] = [0];
    let pos = parts[0].length;
    for (let i = 1; i < this.objs.length; i++) {
      const body = this.objs[i] ?? this.enc.encode('null');
      const head = this.enc.encode(`${i} 0 obj\n`);
      const tail = this.enc.encode('\nendobj\n');
      offsets.push(pos);
      parts.push(head, body, tail);
      pos += head.length + body.length + tail.length;
    }
    let xref = `xref\n0 ${this.objs.length}\n0000000000 65535 f \n`;
    for (let i = 1; i < offsets.length; i++) xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
    xref += `trailer\n<< /Size ${this.objs.length} /Root ${rootId} 0 R /Info ${info} 0 R >>\nstartxref\n${pos}\n%%EOF\n`;
    parts.push(this.enc.encode(xref));
    const total = parts.reduce((s, p) => s + p.length, 0);
    const out = new Uint8Array(total);
    let o = 0;
    for (const p of parts) {
      out.set(p, o);
      o += p.length;
    }
    return out;
  }
}

const f = (v: number) => {
  const r = +v.toFixed(4);
  return Object.is(r, -0) ? '0' : String(r);
};


function geometryOps(g: PathGeometry, m: Mat): string {
  const ops: string[] = [];
  const T = (x: number, y: number) => `${f(m[0] * x + m[2] * y + m[4])} ${f(m[1] * x + m[3] * y + m[5])}`;
  for (const sp of g.subpaths) {
    if (!sp.points.length) continue;
    ops.push(`${T(sp.points[0].x, sp.points[0].y)} m`);
    const cnt = segmentCount(sp);
    for (let i = 0; i < cnt; i++) {
      const c = getSegment(sp, i);
      if (isLineLikeSeg(c)) ops.push(`${T(c.p3.x, c.p3.y)} l`);
      else ops.push(`${T(c.p1.x, c.p1.y)} ${T(c.p2.x, c.p2.y)} ${T(c.p3.x, c.p3.y)} c`);
    }
    if (sp.closed) ops.push('h');
  }
  return ops.join('\n');
}

function solidColor(p: Paint): [number, number, number, number] | null {
  return p.type === 'solid' ? [p.color.r / 255, p.color.g / 255, p.color.b / 255, p.color.a] : p.type === 'none' ? null : null;
}

/** A path is written as vectors when everything it uses maps 1:1 onto PDF operators. */
function pdfSimplePath(n: SceneNode): n is PathNode {
  if (n.type !== 'path') return false;
  if (n.mask || n.vectorMask || n.opacityMask?.enabled || n.effects.some((e) => e.enabled) || n.clipped) return false;
  if (n.fills.some((x) => x.enabled && x.paint.type !== 'solid' && x.paint.type !== 'none')) return false;
  if (n.strokes.some((x) => x.enabled && (x.paint.type !== 'solid' || x.align !== 'center' || x.widthProfile))) return false;
  // v20: a fill or stroke with a blend mode of its own blends inside the object (an isolated group): drawn as an image
  if (hasPaintBlend(n)) return false;
  return true;
}

export interface PdfResult {
  bytes: Uint8Array;
  report: string[];
}

/**
 * Vector PDF, one page per artboard. With `bleed` (default) and a document
 * bleed, each page is the artboard grown by the bleed (MediaBox = BleedBox)
 * and the artboard itself is the TrimBox.
 */
export async function exportPdf(session: DocSession, opts: { artboardIds?: ID[]; bleed?: boolean } = {}): Promise<PdfResult> {
  // symbol instances are written as ordinary groups (a copy of the definition each)
  const doc = expandForExport(session.doc, session.res.measurer);
  const s = { doc, res: session.res } as DocSession;
  const w = new PdfWriter();
  const report = new Set<string>();
  const catalog = w.reserve();
  const pagesId = w.reserve();
  const pageIds: number[] = [];
  const k = 72 / doc.ppi;
  const artboards = doc.artboards.filter((a) => !opts.artboardIds?.length || opts.artboardIds.includes(a.id));
  const hasAdjust = Object.values(doc.nodes).some((n) => n.type === 'adjustment' && n.visible);
  const bl = opts.bleed === false ? NO_BLEED : (doc.bleed ?? NO_BLEED);
  const hasBleed = bl.top > 0 || bl.right > 0 || bl.bottom > 0 || bl.left > 0;
  for (const ab of artboards) {
    // the page: the artboard plus the bleed, in world units
    const page = { x: ab.x - bl.left, y: ab.y - bl.top, width: ab.width + bl.left + bl.right, height: ab.height + bl.top + bl.bottom };
    const W = page.width * k, H = page.height * k;
    const gsDefs: string[] = [];
    const xobjs: string[] = [];
    let gsSeq = 0, imSeq = 0;
    const gs = (ca: number, CA: number, bm: BlendMode) => {
      if (!PDF_BM[bm]) report.add(`The blend mode "${bm}" has no PDF equivalent; affected objects use Normal in this PDF.`);
      const name = `GS${++gsSeq}`;
      const id = w.add(`<< /Type /ExtGState /ca ${f(ca)} /CA ${f(CA)} /BM /${PDF_BM[bm] ?? 'Normal'} >>`);
      gsDefs.push(`/${name} ${id} 0 R`);
      return name;
    };
    const image = (rgba: Uint8ClampedArray, iw: number, ih: number) => {
      const rgb = new Uint8Array(iw * ih * 3);
      const alpha = new Uint8Array(iw * ih);
      for (let i = 0; i < iw * ih; i++) {
        rgb[i * 3] = rgba[i * 4];
        rgb[i * 3 + 1] = rgba[i * 4 + 1];
        rgb[i * 3 + 2] = rgba[i * 4 + 2];
        alpha[i] = rgba[i * 4 + 3];
      }
      const smask = w.stream(`/Type /XObject /Subtype /Image /Width ${iw} /Height ${ih} /ColorSpace /DeviceGray /BitsPerComponent 8`, alpha);
      const id = w.stream(`/Type /XObject /Subtype /Image /Width ${iw} /Height ${ih} /ColorSpace /DeviceRGB /BitsPerComponent 8 /SMask ${smask} 0 R`, rgb);
      const name = `Im${++imSeq}`;
      xobjs.push(`/${name} ${id} 0 R`);
      return name;
    };
    const content: string[] = [];
    // page space: PDF origin bottom-left, y up; world → page = scale(k) with y flip
    content.push(`${f(k)} 0 0 ${f(-k)} ${f(-page.x * k)} ${f(H + page.y * k)} cm`);
    if (ab.background) {
      // the artboard colour runs into the bleed
      content.push(`${f(ab.background.r / 255)} ${f(ab.background.g / 255)} ${f(ab.background.b / 255)} rg`);
      content.push(`${f(page.x)} ${f(page.y)} ${f(page.width)} ${f(page.height)} re f`);
    }
    const placeRaster = (rect: { x: number; y: number; width: number; height: number }, rgba: Uint8ClampedArray, iw: number, ih: number, alpha = 1, bm: BlendMode = 'normal') => {
      const name = image(rgba, iw, ih);
      content.push('q');
      if (alpha < 1 || bm !== 'normal') content.push(`/${gs(alpha, alpha, bm)} gs`);
      // image space is unit square with origin top-left after our flip
      content.push(`${f(rect.width)} 0 0 ${f(-rect.height)} ${f(rect.x)} ${f(rect.y + rect.height)} cm /${name} Do Q`);
    };
    if (hasAdjust) {
      report.add('Adjustment layers cannot be expressed in PDF; artboards containing them were exported as images (2×).');
      const { canvas } = renderRegion(doc, s.res, { region: page, scale: 2, backgrounds: true });
      const img = ctx2d(canvas).getImageData(0, 0, canvas.width, canvas.height);
      placeRaster(page, img.data, img.width, img.height);
    } else {
      const visit = (ids: ID[], parentM: Mat) => {
        for (let i = 0; i < ids.length; i++) {
          const n = doc.nodes[ids[i]];
          if (!n || !n.visible) continue;
          const m = multiply(parentM, n.transform);
          const nextClipped = doc.nodes[ids[i + 1]]?.clipped;
          if (n.type === 'group' && n.opacity === 1 && n.blendMode === 'normal' && !n.mask && !n.vectorMask && !n.opacityMask?.enabled && !n.effects.some((e) => e.enabled) && !nextClipped) {
            visit((n as GroupNode).children, m);
            continue;
          }
          if (pdfSimplePath(n) && !nextClipped) {
            // the Appearance stack (v20): fills and strokes bottom to top, each on its own outline
            for (const layer of paintStack(n)) {
              const pg = paintGeometry(n, layer.paint);
              const geo = geometryOps(pg, m);
              if (layer.kind === 'fill') {
                const fl = layer.paint;
                const c = fl.enabled ? solidColor(fl.paint) : null;
                if (!c) continue;
                content.push('q');
                const a = c[3] * fl.opacity * n.opacity;
                if (a < 1 || n.blendMode !== 'normal') content.push(`/${gs(a, a, n.blendMode)} gs`);
                content.push(`${f(c[0])} ${f(c[1])} ${f(c[2])} rg`, geo, pg.fillRule === 'evenodd' ? 'f*' : 'f', 'Q');
                continue;
              }
              const st = layer.paint;
              const c = st.enabled && st.width > 0 ? solidColor(st.paint) : null;
              if (!c) continue;
              const sc = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
              content.push('q');
              const a = c[3] * st.opacity * n.opacity;
              if (a < 1 || n.blendMode !== 'normal') content.push(`/${gs(a, a, n.blendMode)} gs`);
              if (st.brush) {
                // a calligraphic brush: the area its nib sweeps, filled with the stroke colour (as drawn)
                const parts = hasArrowheads(st) ? strokeWithArrowheads(pg, st) : null;
                const outline = cachedCalligraphicOutline(parts ? parts.line : pg, st);
                content.push(`${f(c[0])} ${f(c[1])} ${f(c[2])} rg`);
                if (parts?.heads.subpaths.length) content.push(geometryOps(parts.heads, m), 'f');
                if (outline.subpaths.length) content.push(geometryOps(outline, m), 'f');
                content.push('Q');
                continue;
              }
              content.push(`${f(c[0])} ${f(c[1])} ${f(c[2])} RG ${f(st.width * sc)} w ${st.cap === 'round' ? 1 : st.cap === 'square' ? 2 : 0} J ${st.join === 'round' ? 1 : st.join === 'bevel' ? 2 : 0} j ${f(st.miterLimit)} M`);
              // dashes fitted to corners and ends are drawn as the dash segments themselves, solid
              const aligned = hasAlignedDashes(st);
              if (st.dash.length && !aligned) content.push(`[${st.dash.map((d) => f(d * sc)).join(' ')}] ${f(st.dashOffset * sc)} d`);
              const dashed = (line: PathGeometry) => (aligned ? geometryOps(cachedAlignedDashes(line, st), m) : null);
              if (hasArrowheads(st)) {
                // arrowheads: filled in the stroke colour; the line is shortened under them
                const parts = strokeWithArrowheads(pg, st);
                if (parts.heads.subpaths.length) content.push(`${f(c[0])} ${f(c[1])} ${f(c[2])} rg`, geometryOps(parts.heads, m), 'f');
                if (parts.line.subpaths.length) content.push(dashed(parts.line) ?? geometryOps(parts.line, m), 'S');
                content.push('Q');
              } else content.push(dashed(pg) ?? geo, 'S', 'Q');
            }
            continue;
          }
          if (n.type === 'adjustment') continue;
          // fallback: this object (and its clipping set) as a 2× image
          const why = n.type === 'text' ? 'Text was converted to images in PDF (fonts are not embedded).' : n.type === 'path' && hasPaintBlend(n) ? 'Objects whose fills or strokes have blend modes of their own were exported as images in PDF.' : n.type === 'path' ? 'Gradients, patterns, masks or effects on vector objects were exported as images in PDF.' : n.type === 'image' || n.type === 'raster' ? 'Images and pixel layers are embedded as images.' : 'Groups with opacity, blending, masks or effects were exported as images in PDF.';
          report.add(why);
          let j = i + 1;
          while (j < ids.length && doc.nodes[ids[j]]?.clipped) j++;
          const px = nodePixelsGroup(s, ids.slice(i, j));
          // nodePixels bakes opacity for single nodes; clip sets carry it in the graphics state
          if (px) placeRaster(px.worldRect, px.buf.data, px.buf.width, px.buf.height, j - i > 1 ? n.opacity : 1, j - i > 1 ? n.blendMode : n.blendMode);
          i = j - 1;
        }
      };
      visit((doc.nodes[doc.rootId] as GroupNode).children, IDENTITY);
    }
    const contentId = w.stream('', w.enc.encode(content.join('\n')));
    const resources = `<< /ExtGState << ${gsDefs.join(' ')} >> /XObject << ${xobjs.join(' ')} >> >>`;
    const boxes = hasBleed ? ` /BleedBox [0 0 ${f(W)} ${f(H)}] /TrimBox [${f(bl.left * k)} ${f(bl.bottom * k)} ${f((bl.left + ab.width) * k)} ${f((bl.bottom + ab.height) * k)}]` : '';
    pageIds.push(w.add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${f(W)} ${f(H)}]${boxes} /Resources ${resources} /Contents ${contentId} 0 R >>`));
    void ab as unknown as Artboard;
  }
  w.set(pagesId, `<< /Type /Pages /Kids [${pageIds.map((p) => `${p} 0 R`).join(' ')}] /Count ${pageIds.length} >>`);
  w.set(catalog, `<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
  const title = doc.name.replace(/[()\\]/g, '');
  const info = w.add(`<< /Producer (FORMATIVE) /Title (${/^[\x20-\x7e]*$/.test(title) ? title : 'FORMATIVE document'}) >>`);
  return { bytes: w.finish(catalog, info), report: [...report] };
}

/** Render a contiguous set of siblings (base + its clipped layers) as one image, at 2× resolution. */
function nodePixelsGroup(s: DocSession, ids: ID[]) {
  if (ids.length === 1) return nodePixels(s, ids[0], 2);
  const d = s.doc;
  const root = d.nodes[d.rootId] as GroupNode;
  const wb = worldBounds(d, ids[0], s.res.measurer, true);
  if (!wb) return null;
  const nodes: Record<ID, SceneNode> = {};
  const visit = (nid: ID) => {
    const x = d.nodes[nid];
    nodes[nid] = x;
    if (x.type === 'group') x.children.forEach(visit);
  };
  ids.forEach(visit);
  for (const id of ids) nodes[id] = { ...d.nodes[id], parent: root.id, transform: worldMatrix(d, id) };
  const solo: FormativeDocument = { ...d, nodes: { ...nodes, [root.id]: { ...root, children: ids } } };
  const rect = { x: Math.floor(wb.x), y: Math.floor(wb.y), width: Math.max(1, Math.ceil(wb.width) + 1), height: Math.max(1, Math.ceil(wb.height) + 1) };
  // base opacity/blend are applied by the PDF graphics state, not baked
  solo.nodes[ids[0]] = { ...solo.nodes[ids[0]], opacity: 1, blendMode: 'normal' };
  const { canvas } = renderRegion(solo, s.res, { region: rect, scale: 2, backgrounds: false });
  const img = ctx2d(canvas).getImageData(0, 0, canvas.width, canvas.height);
  return { buf: { width: img.width, height: img.height, channels: 4 as const, data: img.data }, worldRect: rect };
}
