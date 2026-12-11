import type { Effect, FormativeDocument, GroupNode, ID, OpacityMask, Paint, PathNode, RGBA, SceneNode, Stroke, TextNode, ImageNode, RasterNode } from '../../core/document/types';
import { type Mat, isIdentity } from '../../core/geometry/matrix';
import { toSvgPathData, type PathGeometry } from '../../core/geometry/path';
import type { Rect } from '../../core/geometry/rect';
import { variableWidthOutline } from '../../core/geometry/offset';
import { calligraphicOutline } from '../../core/geometry/calligraphic';
import { cachedAlignedDashes, hasAlignedDashes } from '../../core/geometry/dashAlign';
import { hasArrowheads, strokeWithArrowheads } from '../../core/geometry/arrowheads';
import { layoutText, type Measurer } from '../text/layout';
import type { RasterStore } from '../raster/surface';
import { dataUrl, encodePng } from '../raster/png';
import { expandForExport } from './expand';
import { NATIVE_BLEND_MODES } from '../../core/document/types';
import { cssFamily } from './resources';
import { displayGeometry, paintGeometry } from '../../core/document/pathEffects';
import { hasPaintBlend, hasPaintEffects, paintStack } from '../../core/document/appearance';
import { renderStops } from '../../core/document/gradients';

export interface SvgExportOptions {
  region: Rect;
  /** include artboard backgrounds whose rect intersects the region */
  backgrounds: boolean;
  /** what to do with adjustment layers (SVG cannot filter the backdrop) */
  adjustments: 'omit';
  precision?: number;
}

export interface SvgSources {
  measurer: Measurer;
  rasters: RasterStore;
  assetBytes: (id: string) => Uint8Array | undefined;
  /** optional: rasterize a node with unsupported effects (browser only) → PNG placed in world coords */
  rasterizeNode?: (id: ID) => Promise<{ png: Uint8Array; x: number; y: number; width: number; height: number } | null>;
}

export interface SvgExportResult {
  svg: string;
  /** human-readable list of features that were approximated or dropped (§83.5) */
  report: string[];
  stats: { paths: number; texts: number; images: number; rasterizedNodes: number };
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const num = (v: number, p = 3) => {
  const r = +v.toFixed(p);
  return Object.is(r, -0) ? '0' : String(r);
};
const rgb = (c: RGBA) => `rgb(${Math.round(c.r)},${Math.round(c.g)},${Math.round(c.b)})`;
const matAttr = (m: Mat) => (isIdentity(m) ? '' : ` transform="matrix(${m.map((v) => num(v, 6)).join(' ')})"`);

export async function exportSvg(docIn: FormativeDocument, src: SvgSources, opts: SvgExportOptions): Promise<SvgExportResult> {
  // symbol instances and live Repeat / Blend groups are written as ordinary objects
  let doc = expandForExport(docIn, src.measurer);
  // opacity mask artwork: added under prefixed ids (outside the tree), so it is written like any object
  const maskRoot = new Map<ID, ID>();
  {
    const extra: Record<ID, SceneNode> = {};
    for (const n of Object.values(doc.nodes)) {
      const om = n.opacityMask;
      if (!om?.enabled) continue;
      const pre = (id: ID) => `${n.id}~om~${id}`;
      for (const [id, m] of Object.entries(om.nodes))
        extra[pre(id)] = m.type === 'group' ? { ...m, id: pre(id), parent: m.parent && pre(m.parent), children: m.children.map(pre) } : { ...m, id: pre(id), parent: m.parent && pre(m.parent) };
      maskRoot.set(n.id, pre(om.rootId));
    }
    if (maskRoot.size) doc = { ...doc, nodes: { ...doc.nodes, ...extra } };
  }
  const p = opts.precision ?? 3;
  const defs: string[] = [];
  const report = new Set<string>();
  const stats = { paths: 0, texts: 0, images: 0, rasterizedNodes: 0 };
  let seq = 0;
  const uid = (k: string) => `${k}${++seq}`;

  const paintRef = (paint: Paint, alpha: number): { value: string; opacity: number } | null => {
    switch (paint.type) {
      case 'none':
        return null;
      case 'solid':
        return { value: rgb(paint.color), opacity: paint.color.a * alpha };
      case 'linear':
      case 'radial': {
        const id = uid('g');
        // midpoints become in-between stops along the same curve the canvas draws
        const stops = renderStops(paint.stops)
          .map((s) => `<stop offset="${num(s.offset, 4)}" stop-color="${rgb(s.color)}"${s.color.a < 1 ? ` stop-opacity="${num(s.color.a, 4)}"` : ''}/>`)
          .join('');
        defs.push(
          paint.type === 'linear'
            ? `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${num(paint.x1, p)}" y1="${num(paint.y1, p)}" x2="${num(paint.x2, p)}" y2="${num(paint.y2, p)}">${stops}</linearGradient>`
            : `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${num(paint.cx, p)}" cy="${num(paint.cy, p)}" r="${num(paint.r, p)}" fx="${num(paint.fx, p)}" fy="${num(paint.fy, p)}">${stops}</radialGradient>`,
        );
        return { value: `url(#${id})`, opacity: alpha };
      }
      case 'pattern': {
        const bytes = src.assetBytes(paint.assetId);
        const meta = doc.assets[paint.assetId];
        if (!bytes || !meta) {
          report.add('A pattern fill references a missing image and was omitted.');
          return null;
        }
        const id = uid('pt');
        const w = meta.width ?? 1, h = meta.height ?? 1;
        defs.push(
          `<pattern id="${id}" patternUnits="userSpaceOnUse" width="${w}" height="${h}" patternTransform="translate(${num(paint.offsetX)} ${num(paint.offsetY)}) rotate(${num((paint.rotation * 180) / Math.PI)}) scale(${num(paint.scale, 5)})"><image href="${dataUrl(meta.mime, bytes)}" width="${w}" height="${h}"/></pattern>`,
        );
        return { value: `url(#${id})`, opacity: alpha };
      }
    }
  };

  const strokeAttrs = (s: Stroke, width: number): string => {
    let a = ` stroke-width="${num(width, p)}" stroke-linecap="${s.cap}" stroke-linejoin="${s.join}"`;
    if (s.join === 'miter') a += ` stroke-miterlimit="${num(s.miterLimit)}"`;
    if (s.dash.length && !hasAlignedDashes(s)) a += ` stroke-dasharray="${s.dash.map((d) => num(d)).join(' ')}"${s.dashOffset ? ` stroke-dashoffset="${num(s.dashOffset)}"` : ''}`;
    return a;
  };

  const pathEl = (n: PathNode): string => {
    stats.paths++;
    const base = displayGeometry(n);
    const parts: string[] = [];
    // the Appearance stack (v20): one element per fill / stroke, bottom to top
    for (const layer of paintStack(n)) {
      const pa = layer.paint;
      if (!pa.enabled) continue;
      const geo = hasPaintEffects(pa) ? paintGeometry(n, pa) : base;
      if (geo !== base) report.add('Vector effects on individual fills and strokes were exported as the resulting outlines.');
      const d = toSvgPathData(geo, p);
      const rule = geo.fillRule === 'evenodd' ? ' fill-rule="evenodd"' : '';
      // a paint's own blend mode: it blends with the paints beneath it in the same object (the object is isolated)
      const blend = pa.blendMode && pa.blendMode !== 'normal' ? ` style="mix-blend-mode:${pa.blendMode}"` : '';
      if (layer.kind === 'fill') {
        const pr = paintRef(pa.paint, pa.opacity);
        if (!pr) continue;
        parts.push(`<path d="${d}" fill="${pr.value}"${pr.opacity < 1 ? ` fill-opacity="${num(pr.opacity, 4)}"` : ''}${rule}${blend}/>`);
        continue;
      }
      const s = layer.paint;
      if (s.width <= 0) continue;
      const pr = paintRef(s.paint, s.opacity);
      if (!pr) continue;
      // arrowheads, brushes and variable widths become several shapes: they blend as one
      const out: string[] = [];
      // arrowheads: filled shapes in the stroke's paint; the line is shortened under them
      const arrows = hasArrowheads(s) ? strokeWithArrowheads(geo, s) : null;
      const line = arrows ? arrows.line : geo;
      let ld = arrows ? toSvgPathData(line, p) : d;
      if (arrows && arrows.heads.subpaths.length) {
        out.push(`<path d="${toSvgPathData(arrows.heads, p)}" fill="${pr.value}"${pr.opacity < 1 ? ` fill-opacity="${num(pr.opacity, 4)}"` : ''}/>`);
        report.add('Arrowheads were exported as filled shapes.');
      }
      if (line.subpaths.length) {
        if (s.brush) {
          out.push(`<path d="${toSvgPathData(calligraphicOutline(line, s.width, s.brush), p)}" fill="${pr.value}"${pr.opacity < 1 ? ` fill-opacity="${num(pr.opacity, 4)}"` : ''}/>`);
          report.add('Calligraphic brush strokes were exported as filled outlines.');
        } else if (s.widthProfile?.length) {
          const prof = s.widthProfile.slice().sort((a, b) => a.t - b.t);
          const fn = (t: number) => {
            for (let i = 0; i < prof.length - 1; i++) if (t <= prof[i + 1].t) return (prof[i].w + ((prof[i + 1].w - prof[i].w) * (t - prof[i].t)) / Math.max(1e-9, prof[i + 1].t - prof[i].t)) * s.width;
            return prof[prof.length - 1].w * s.width;
          };
          out.push(`<path d="${toSvgPathData(variableWidthOutline(line, fn), p)}" fill="${pr.value}"${pr.opacity < 1 ? ` fill-opacity="${num(pr.opacity, 4)}"` : ''}/>`);
          report.add('Variable-width strokes were exported as filled outlines.');
        } else {
          const op = pr.opacity < 1 ? ` stroke-opacity="${num(pr.opacity, 4)}"` : '';
          // dashes fitted to corners and ends: the dashes themselves as the path, stroked solid
          if (hasAlignedDashes(s)) {
            ld = toSvgPathData(cachedAlignedDashes(line, s), p);
            report.add('Dashes aligned to corners and path ends were exported as separate dash segments.');
          }
          if (s.align === 'center') out.push(`<path d="${ld}" fill="none" stroke="${pr.value}"${op}${strokeAttrs(s, s.width)}/>`);
          else if (s.align === 'inside') {
            const cid = uid('c');
            defs.push(`<clipPath id="${cid}"><path d="${d}"${rule}/></clipPath>`);
            out.push(`<path d="${ld}" fill="none" stroke="${pr.value}"${op}${strokeAttrs(s, s.width * 2)} clip-path="url(#${cid})"/>`);
          } else {
            const mid = uid('m');
            defs.push(`<mask id="${mid}" maskUnits="userSpaceOnUse" x="-100000" y="-100000" width="200000" height="200000"><rect x="-100000" y="-100000" width="200000" height="200000" fill="#fff"/><path d="${d}" fill="#000"${rule}/></mask>`);
            out.push(`<path d="${ld}" fill="none" stroke="${pr.value}"${op}${strokeAttrs(s, s.width * 2)} mask="url(#${mid})"/>`);
          }
        }
      }
      if (!out.length) continue;
      if (!blend) parts.push(...out);
      else if (out.length === 1) parts.push(out[0].replace(/\/>$/, `${blend}/>`));
      else parts.push(`<g${blend}>${out.join('')}</g>`);
    }
    return parts.join('');
  };

  const textEl = (n: TextNode): string => {
    stats.texts++;
    const layout = layoutText(n, src.measurer);
    const out: string[] = [];
    for (const line of layout.lines) {
      if (n.mode === 'area' && line.baseline + line.descent > n.boxHeight + 0.5 && line !== layout.lines[0]) {
        report.add(`Overflowing text in “${n.name}” was not exported (it is hidden in the editor too).`);
        break;
      }
      // Consecutive glyphs with the same style become one <text> with a per-character x list:
      // exact positions, but the words stay whole (searchable, editable elsewhere).
      let seg: { attrs: string; y: number; xs: string[]; text: string } | null = null;
      const flush = () => {
        if (seg && seg.text.trim()) out.push(`<text x="${seg.xs.join(' ')}" y="${num(seg.y, p)}"${seg.attrs} xml:space="preserve">${esc(seg.text)}</text>`);
        seg = null;
      };
      for (const g of line.glyphs) {
        if (g.text === '\n') {
          flush();
          continue;
        }
        const s = g.style;
        const font = ` font-family="${esc(cssFamily(s.fontFamily))}" font-size="${num(s.fontSize)}"${s.fontWeight !== 400 ? ` font-weight="${s.fontWeight}"` : ''}${s.fontStyle === 'italic' ? ' font-style="italic"' : ''}`;
        const deco = s.underline || s.strikethrough ? ` text-decoration="${[s.underline && 'underline', s.strikethrough && 'line-through'].filter(Boolean).join(' ')}"` : '';
        const fill = ` fill="${rgb(s.color)}"${s.color.a < 1 ? ` fill-opacity="${num(s.color.a, 4)}"` : ''}`;
        const needsT = g.rotation || s.horizontalScale !== 1 || s.verticalScale !== 1;
        if (g.ot && !g.isSpace) {
          // OpenType features choose glyphs that have no character of their own: the outlines from the font file
          flush();
          report.add('Text with OpenType features was exported as outlines (the glyphs the features choose have no characters of their own).');
          const k = s.fontSize / g.ot.face.upm;
          const place = `translate(${num(g.x, p)} ${num(g.y, p)})${g.rotation ? ` rotate(${num((g.rotation * 180) / Math.PI, 4)})` : ''}`;
          const scale = s.horizontalScale !== 1 || s.verticalScale !== 1 ? ` scale(${num(s.horizontalScale, 4)} ${num(s.verticalScale, 4)})` : '';
          const glyphs = g.ot.glyphs.map((gl) => {
            const d = g.ot!.face.pathData(gl.id);
            return d ? `<path transform="translate(${num(gl.x, p)} 0) scale(${num(k, 6)})" d="${d}"/>` : '';
          });
          const th = Math.max(0.5, s.fontSize / 15);
          const deco = g.vertical ? '' : `${s.underline ? `<rect y="${num(s.fontSize * 0.12, p)}" width="${num(g.advance, p)}" height="${num(th, p)}"/>` : ''}${s.strikethrough ? `<rect y="${num(-s.fontSize * 0.3, p)}" width="${num(g.advance, p)}" height="${num(th, p)}"/>` : ''}`;
          out.push(`<g transform="${place}"${fill} aria-label="${esc(g.text)}"><g${scale ? ` transform="${scale.trim()}"` : ''}>${glyphs.join('')}</g>${deco}</g>`);
          continue;
        }
        // SVG 1.1 and 2 count multi-unit clusters differently: keep those (and transformed glyphs) separate
        if (!needsT && g.text.length === 1) {
          const attrs = `${font}${fill}${deco}`;
          if (!seg || seg.attrs !== attrs || Math.abs(seg.y - g.y) > 1e-6) {
            flush();
            seg = { attrs, y: g.y, xs: [], text: '' };
          }
          seg.xs.push(num(g.x, p));
          seg.text += g.text;
          continue;
        }
        flush();
        if (g.isSpace && !s.underline && !s.strikethrough) continue;
        const t = needsT ? ` transform="translate(${num(g.x, p)} ${num(g.y, p)})${g.rotation ? ` rotate(${num((g.rotation * 180) / Math.PI, 4)})` : ''}${s.horizontalScale !== 1 || s.verticalScale !== 1 ? ` scale(${num(s.horizontalScale, 4)} ${num(s.verticalScale, 4)})` : ''}"` : ` x="${num(g.x, p)}" y="${num(g.y, p)}"`;
        out.push(`<text${t}${font}${fill}${deco} xml:space="preserve">${esc(g.text)}</text>`);
      }
      flush();
    }
    return out.join('');
  };

  const imageEl = (n: ImageNode): string => {
    const bytes = src.assetBytes(n.assetId);
    const meta = doc.assets[n.assetId];
    if (!bytes || !meta) {
      report.add(`Image “${n.name}” is missing its data and was omitted.`);
      return '';
    }
    stats.images++;
    const href = dataUrl(meta.mime, bytes);
    if (n.crop) return `<svg width="${n.crop.width}" height="${n.crop.height}" viewBox="${n.crop.x} ${n.crop.y} ${n.crop.width} ${n.crop.height}" overflow="hidden"><image href="${href}" width="${n.width}" height="${n.height}" preserveAspectRatio="none"/></svg>`;
    return `<image href="${href}" width="${n.width}" height="${n.height}" preserveAspectRatio="none"${n.smoothing ? '' : ' image-rendering="pixelated"'}/>`;
  };

  const rasterEl = (n: RasterNode): string => {
    const s = src.rasters.get(n.rasterId);
    if (!s) {
      report.add(`Pixel layer “${n.name}” has no pixel data and was omitted.`);
      return '';
    }
    const b = s.contentBounds();
    if (!b) return '';
    stats.images++;
    const buf = s.readRect(b.x, b.y, b.width, b.height);
    report.add('Pixel layers are embedded as PNG images (they are raster content).');
    return `<image href="${dataUrl('image/png', encodePng(b.width, b.height, buf, 4))}" x="${b.x}" y="${b.y}" width="${b.width}" height="${b.height}"/>`;
  };

  const svgFilter = (effects: Effect[], name: string): { attr: string; unsupported: Effect[] } => {
    const prims: string[] = [];
    const unsupported: Effect[] = [];
    for (const e of effects) {
      if (!e.enabled) continue;
      if (e.type === 'gaussianBlur') prims.push(`<feGaussianBlur stdDeviation="${num(e.radius)}"/>`);
      else if (e.type === 'dropShadow') prims.push(`<feDropShadow dx="${num(e.dx)}" dy="${num(e.dy)}" stdDeviation="${num(e.blur)}" flood-color="${rgb(e.color)}" flood-opacity="${num(e.opacity * e.color.a, 4)}"/>`);
      else if (e.type === 'outerGlow')
        prims.push(`<feDropShadow dx="0" dy="0" stdDeviation="${num(e.blur)}" flood-color="${rgb(e.color)}" flood-opacity="${num(e.opacity * e.color.a, 4)}"/>`);
      else if (e.type === 'adjustment' && e.adjustment.kind === 'invert') prims.push('<feComponentTransfer><feFuncR type="table" tableValues="1 0"/><feFuncG type="table" tableValues="1 0"/><feFuncB type="table" tableValues="1 0"/></feComponentTransfer>');
      else if (e.type === 'adjustment' && e.adjustment.kind === 'hueSaturation' && !e.adjustment.colorize && e.adjustment.lightness === 0)
        prims.push(`<feColorMatrix type="hueRotate" values="${num(e.adjustment.hue)}"/><feColorMatrix type="saturate" values="${num(1 + e.adjustment.saturation / 100, 4)}"/>`);
      else unsupported.push(e);
    }
    if (unsupported.length || !prims.length) return { attr: '', unsupported };
    const id = uid('f');
    defs.push(`<filter id="${id}" x="-50%" y="-50%" width="200%" height="200%" color-interpolation-filters="sRGB">${prims.join('')}</filter>`);
    void name;
    return { attr: ` filter="url(#${id})"`, unsupported };
  };

  /** Each entry is applied on its own nested <g>, so vector + raster masks combine. */
  const maskAttrs = (n: SceneNode): string[] => {
    const out: string[] = [];
    if (n.vectorMask?.enabled) {
      const d = toSvgPathData(n.vectorMask.geometry, p);
      if (n.vectorMask.inverted) {
        const id = uid('m');
        defs.push(`<mask id="${id}" maskUnits="userSpaceOnUse" x="-100000" y="-100000" width="200000" height="200000"><rect x="-100000" y="-100000" width="200000" height="200000" fill="#fff"/><path d="${d}" fill="#000"/></mask>`);
        out.push(` mask="url(#${id})"`);
      } else {
        const id = uid('c');
        defs.push(`<clipPath id="${id}"><path d="${d}"${n.vectorMask.geometry.fillRule === 'evenodd' ? ' clip-rule="evenodd"' : ''}/></clipPath>`);
        out.push(` clip-path="url(#${id})"`);
      }
    }
    const m = n.mask;
    if (m?.enabled) {
      const s = src.rasters.get(m.rasterId);
      if (s) {
        const buf = s.toBuffer();
        const gray = m.inverted ? buf.data.map((v) => 255 - v) : buf.data;
        const outside = m.inverted ? 255 - m.outside : m.outside;
        const id = uid('m');
        defs.push(
          `<mask id="${id}" maskUnits="userSpaceOnUse" x="-100000" y="-100000" width="200000" height="200000">${outside ? '<rect x="-100000" y="-100000" width="200000" height="200000" fill="#fff"/>' : ''}<rect x="${m.x}" y="${m.y}" width="${m.width}" height="${m.height}" fill="#000"/><image href="${dataUrl('image/png', encodePng(buf.width, buf.height, gray, 1))}" x="${m.x}" y="${m.y}" width="${m.width}" height="${m.height}" preserveAspectRatio="none"/></mask>`,
        );
        out.push(` mask="url(#${id})"`);
        report.add('Layer masks are exported as SVG luminance masks with an embedded PNG.');
      } else report.add(`The layer mask of “${n.name}” has no pixel data and was omitted.`);
    }
    return out;
  };

  /** opacity + blend mode (+ isolation) of a node, as attributes on its outermost element */
  const compositing = (n: SceneNode, isolate: boolean): string => {
    let a = '';
    if (n.opacity < 1) a += ` opacity="${num(n.opacity, 4)}"`;
    const style: string[] = [];
    if (n.blendMode !== 'normal') {
      if (NATIVE_BLEND_MODES.has(n.blendMode)) style.push(`mix-blend-mode:${n.blendMode}`);
      else report.add(`The blend mode "${n.blendMode}" has no SVG/CSS equivalent; affected objects use Normal in this SVG.`);
    }
    if (isolate) style.push('isolation:isolate');
    if (style.length) a += ` style="${style.join(';')}"`;
    return a;
  };

  /**
   * `bare`: the node's own content, transform and masks only — no opacity,
   * blend mode or effects. Used for the base of a clipping set, whose
   * compositing is applied to the whole set (as the renderer does).
   */
  const nodeEl = async (n: SceneNode, bare = false): Promise<string> => {
    if (!n.visible) return '';
    if (n.type === 'adjustment') {
      report.add(`Adjustment layer “${n.name}” cannot be represented in SVG and was omitted (use PNG export for an exact result).`);
      return '';
    }
    const fx = bare ? { attr: '', unsupported: [] as Effect[] } : svgFilter(n.effects, n.name);
    // fill opacity with effects cannot be expressed with an SVG filter: draw the object as an image
    if (!bare && (n.fillOpacity ?? 1) < 1 && !fx.unsupported.length) fx.unsupported.push(...n.effects.filter((e) => e.enabled));
    if (fx.unsupported.length) {
      const r = src.rasterizeNode ? await src.rasterizeNode(n.id) : null;
      if (r) {
        stats.rasterizedNodes++;
        report.add(`“${n.name}” uses effects SVG cannot express (${fx.unsupported.map((e) => e.type).join(', ')}); that object was exported as an image.`);
        // rasterized content is already in world space: undo ancestors' transforms by placing at root-level coordinates
        return `<image data-rasterized="${esc(n.name)}" href="${dataUrl('image/png', r.png)}" x="${num(r.x)}" y="${num(r.y)}" width="${num(r.width)}" height="${num(r.height)}"/>`;
      }
      report.add(`Effects on “${n.name}” (${fx.unsupported.map((e) => e.type).join(', ')}) are not supported in SVG and were dropped.`);
    }
    let inner = '';
    switch (n.type) {
      case 'group':
        inner = await childrenEl(n);
        break;
      case 'path':
        inner = pathEl(n);
        break;
      case 'text':
        inner = textEl(n);
        break;
      case 'image':
        inner = imageEl(n);
        break;
      case 'raster':
        inner = rasterEl(n);
        break;
    }
    if (!inner) return '';
    const nm = ` data-name="${esc(n.name)}"`;
    // masks/filters apply in the node's local space → nested inner groups
    let body = fx.attr ? `<g${fx.attr}>${inner}</g>` : inner;
    for (const a of maskAttrs(n).reverse()) body = `<g${a}>${body}</g>`;
    const omRoot = maskRoot.get(n.id);
    if (omRoot && n.opacityMask) body = `<g mask="url(#${await opacityMaskDef(n.opacityMask, omRoot)})">${body}</g>`;
    // fills / strokes with blend modes of their own blend inside the object: isolate it (as the renderer does)
    const iso = n.type === 'path' && hasPaintBlend(n);
    return `<g${matAttr(n.transform)}${bare ? (iso ? ' style="isolation:isolate"' : '') : compositing(n, n.type === 'group' || iso)}${nm}>${body}</g>`;
  };

  /** An opacity mask as an SVG luminance mask in the object's local space: artwork over black (Clip) or white; Invert inverts its colours. */
  const opacityMaskDef = async (om: OpacityMask, rootId: ID): Promise<string> => {
    const root = doc.nodes[rootId];
    const content = root?.type === 'group' ? await childrenEl(root) : '';
    const id = uid('om');
    const big = 'x="-100000" y="-100000" width="200000" height="200000"';
    let inner = `<rect ${big} fill="${om.clip ? '#000' : '#fff'}"/>${content}`;
    if (om.inverted) {
      const fid = uid('omi');
      defs.push(`<filter id="${fid}" filterUnits="userSpaceOnUse" ${big} color-interpolation-filters="sRGB"><feColorMatrix type="matrix" values="-1 0 0 0 1 0 -1 0 0 1 0 0 -1 0 1 0 0 0 1 0"/></filter>`);
      inner = `<g filter="url(#${fid})">${inner}</g>`;
    }
    defs.push(`<mask id="${id}" maskUnits="userSpaceOnUse" ${big}>${inner}</mask>`);
    report.add('Opacity masks were exported as SVG luminance masks.');
    return id;
  };

  const childrenEl = async (g: GroupNode): Promise<string> => {
    const out: string[] = [];
    const kids = g.children.map((c) => doc.nodes[c]).filter(Boolean);
    for (let i = 0; i < kids.length; i++) {
      const n = kids[i];
      const clipped: SceneNode[] = [];
      let j = i + 1;
      while (j < kids.length && kids[j].clipped) clipped.push(kids[j++]);
      if (!clipped.length) {
        out.push(await nodeEl(n));
        continue;
      }
      // Same model as the renderer: clipped layers composite onto the base made
      // opaque, the result takes exactly the base's alpha, and the base's
      // opacity, blend mode and effects apply to the whole set.
      i = j - 1;
      const base = await nodeEl(n, true);
      if (!base) continue;
      const baseId = uid('b');
      const mid = uid('m');
      const oid = uid('o');
      defs.push(`<mask id="${mid}" mask-type="alpha" maskUnits="userSpaceOnUse" x="-100000" y="-100000" width="200000" height="200000"><use href="#${baseId}"/></mask>`);
      defs.push(`<filter id="${oid}" color-interpolation-filters="sRGB"><feComponentTransfer><feFuncA type="linear" slope="0" intercept="1"/></feComponentTransfer></filter>`);
      const cl = (await Promise.all(clipped.map((c) => nodeEl(c)))).join('');
      const fx = svgFilter(n.effects, n.name);
      if (fx.unsupported.length) report.add(`Effects on “${n.name}” (${fx.unsupported.map((e) => e.type).join(', ')}) are not supported in SVG and were dropped.`);
      let set = `<g mask="url(#${mid})"><g filter="url(#${oid})"><g id="${baseId}">${base}</g></g>${cl}</g>`;
      if (fx.attr) set = `<g${fx.attr}>${set}</g>`;
      out.push(`<g${compositing(n, true)} data-name="${esc(n.name)} (clipping set)">${set}</g>`);
      report.add('Clipping masks are exported as SVG alpha masks.');
    }
    return out.join('');
  };

  const root = doc.nodes[doc.rootId] as GroupNode;
  const body = await childrenEl(root);
  const r = opts.region;
  const bg = opts.backgrounds
    ? doc.artboards
        .filter((ab) => ab.background && ab.x < r.x + r.width && ab.x + ab.width > r.x && ab.y < r.y + r.height && ab.y + ab.height > r.y)
        .map((ab) => `<rect x="${ab.x}" y="${ab.y}" width="${ab.width}" height="${ab.height}" fill="${rgb(ab.background!)}"${ab.background!.a < 1 ? ` fill-opacity="${num(ab.background!.a, 4)}"` : ''}/>`)
        .join('')
    : '';
  const svg =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<svg xmlns="http://www.w3.org/2000/svg" version="1.1" width="${num(r.width)}" height="${num(r.height)}" viewBox="${num(r.x)} ${num(r.y)} ${num(r.width)} ${num(r.height)}">` +
    `<!-- Generated by FORMATIVE -->` +
    (defs.length ? `<defs>${defs.join('')}</defs>` : '') +
    bg +
    body +
    `</svg>\n`;
  return { svg, report: [...report], stats };
}

/** Helper for geometry-only SVG of a path (used for clipboard interop). */
export function geometryToSvgPath(g: PathGeometry): string {
  return toSvgPathData(g);
}
