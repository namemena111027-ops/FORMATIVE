import type { EditorEngine } from '../engine';
import type { DocSession } from '../session';
import type { AssetMeta, ID, ImageNode, SceneNode, GroupNode, FormativeDocument } from '../../core/document/types';
import { createImage, createRaster } from '../../core/document/factory';
import { insertSubtree, worldMatrix, insertNode, removeNodes } from '../../core/document/tree';
import { sha256Hex } from '../../core/serialization/hash';
import { RenderResources } from '../../engine/render/resources';
import { importSvg } from '../../core/serialization/svgImport';
import { writePackage, looksLikePackage } from '../../core/serialization/format';
import { translate, scaling, compose, invert, multiply, IDENTITY } from '../../core/geometry/matrix';
import { newId } from '../../core/document/ids';
import { Surface } from '../../engine/raster/surface';
import { decodeImage } from '../../engine/render/resources';
import { renderRegion, artboardRegion } from '../../engine/render/renderer';
import { exportSvg } from '../../engine/render/svgExport';
import { ctx2d, type AnyCanvas } from '../../engine/render/canvas';
import { activeArtboard, registerRaster, nodePixels } from './raster';
import { selectionBounds } from '../../tools/common';
import { encodePng } from '../../engine/raster/png';
import { exportPsd } from '../../features/psdExport';
import { exportPdf } from '../../features/pdfExport';
import { pdfToDocument, PdfError, looksLikePdf } from '../../features/pdfImport';
import { importPsd } from '../../features/psdImport';
import { zipSync } from 'fflate';
import type { Rect } from '../../core/geometry/rect';

export const APP_VERSION: string = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'dev';

export type FileKind = 'formative' | 'png' | 'jpeg' | 'webp' | 'gif' | 'svg' | 'psd' | 'pdf' | 'unknown';

/** Identify files by their signature, never by extension alone (§54). */
export function sniff(bytes: Uint8Array): FileKind {
  const b = bytes;
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'webp';
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'gif';
  if (b.length >= 4 && b[0] === 0x38 && b[1] === 0x42 && b[2] === 0x50 && b[3] === 0x53) return 'psd';
  if (b.length >= 5 && looksLikePdf(b)) return 'pdf';
  if (looksLikePackage(b)) return 'formative';
  const head = new TextDecoder().decode(b.subarray(0, Math.min(b.length, 2048))).trimStart().toLowerCase();
  if (head.startsWith('<?xml') || head.startsWith('<svg') || head.startsWith('<!--') || head.startsWith('<!doctype svg')) if (head.includes('<svg')) return 'svg';
  return 'unknown';
}

const MIME: Partial<Record<FileKind, string>> = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
/** Images larger than this are refused before decoding (§54 "unreasonable size"). */
const MAX_IMAGE_PIXELS = 16384 * 16384;

/** Register an immutable image asset (content-addressed; identical bytes are stored once). */
export async function addImageAsset(s: DocSession, bytes: Uint8Array, mime: string, name: string): Promise<{ id: ID; width: number; height: number; doc: FormativeDocument }> {
  const sha = await sha256Hex(bytes);
  const existing = Object.values(s.doc.assets).find((a) => a.sha256 === sha);
  if (existing && s.res.images.get(existing.id)?.source) return { id: existing.id, width: existing.width!, height: existing.height!, doc: s.doc };
  const bmp = await decodeImage(bytes, mime);
  if (bmp.width * bmp.height > MAX_IMAGE_PIXELS) throw new Error('error.imageTooLarge');
  const id = existing?.id ?? newId('a');
  s.res.images.set(id, { bytes, mime, source: bmp, status: 'ready' });
  const meta: AssetMeta = { id, kind: 'image', mime, sha256: sha, byteLength: bytes.byteLength, name, width: bmp.width, height: bmp.height };
  return { id, width: bmp.width, height: bmp.height, doc: { ...s.doc, assets: { ...s.doc.assets, [id]: meta } } };
}

/** Place an image as an embedded (non-destructive) image object or as a pixel layer. */
export async function placeImage(engine: EditorEngine, bytes: Uint8Array, mime: string, name: string, opts: { asPixels?: boolean; at?: { x: number; y: number } } = {}): Promise<ID> {
  const s = engine.requireActive();
  const a = await addImageAsset(s, bytes, mime, name);
  const ab = activeArtboard(s);
  let scale = 1;
  if (ab && (a.width > ab.width || a.height > ab.height)) scale = Math.min(ab.width / a.width, ab.height / a.height);
  const cx = opts.at?.x ?? (ab ? ab.x + ab.width / 2 : 0);
  const cy = opts.at?.y ?? (ab ? ab.y + ab.height / 2 : 0);
  const world = compose(translate(cx - (a.width * scale) / 2, cy - (a.height * scale) / 2), scaling(scale));
  const ip = engine.insertionPoint(s);
  const pinv = invert(ip.parent === s.doc.rootId ? s.doc.nodes[s.doc.rootId].transform : worldMatrix(s.doc, ip.parent)) ?? IDENTITY;
  let nodeId = '';
  s.execute(opts.asPixels ? 'history.placePixels' : 'history.place', (doc0) => {
    let doc: FormativeDocument = { ...doc0, assets: { ...doc0.assets, ...a.doc.assets } };
    let node: SceneNode;
    if (opts.asPixels) {
      const img = s.res.imagePixels(a.id)!;
      const surf = new Surface(img.width, img.height);
      surf.fromBuffer({ width: img.width, height: img.height, channels: 4, data: img.data });
      const r = registerRaster(s, doc, surf);
      doc = r.doc;
      node = createRaster(r.id, img.width, img.height, { name: name.replace(/\.[^.]+$/, ''), transform: multiply(pinv, world) });
    } else node = createImage(a.id, a.width, a.height, { name: name.replace(/\.[^.]+$/, ''), transform: multiply(pinv, world) });
    nodeId = node.id;
    return insertNode(doc, node, ip.parent, ip.index);
  });
  s.setSelection([nodeId]);
  return nodeId;
}

/** Import SVG text into the active document as editable vector nodes. Returns the compatibility report. */
export async function placeSvg(engine: EditorEngine, text: string, name: string, at?: { x: number; y: number }): Promise<string[]> {
  const s = engine.requireActive();
  const r = importSvg(text, { name: name.replace(/\.svg$/i, '') });
  // embedded images → assets
  const imageNodes = new Map<ID, ImageNode>();
  let assetsDoc = s.doc;
  for (const img of r.images) {
    try {
      const a = await addImageAsset({ ...s, doc: assetsDoc } as DocSession, img.bytes, img.mime, 'svg-image');
      assetsDoc = { ...assetsDoc, assets: { ...assetsDoc.assets, ...a.doc.assets } };
      const w = img.width || a.width, h = img.height || a.height;
      const n = createImage(a.id, a.width, a.height, { transform: scaling(w / a.width, h / a.height) });
      imageNodes.set(img.nodeId, n);
    } catch {
      r.report.push('An embedded image could not be decoded.');
    }
  }
  const ab = activeArtboard(s);
  const root = r.nodes[0];
  const cx = at?.x ?? (ab ? ab.x + ab.width / 2 : 0), cy = at?.y ?? (ab ? ab.y + ab.height / 2 : 0);
  root.transform = multiply(translate(cx - r.width / 2, cy - r.height / 2), root.transform);
  const ip = engine.insertionPoint(s);
  s.execute('history.importSvg', (doc0) => {
    let d: FormativeDocument = { ...doc0, assets: { ...doc0.assets, ...assetsDoc.assets } };
    d = insertSubtree(d, r.nodes, ip.parent, ip.index);
    for (const [placeholder, img] of imageNodes) d = insertNode(d, img, placeholder);
    return d;
  });
  s.setSelection([root.id]);
  return r.report;
}

/** Open or place dropped / picked files. */
/** Open a PDF (or PDF-compatible .ai) file as a new document; images become embedded image assets. */
export async function importPdf(engine: EditorEngine, bytes: Uint8Array, fileName: string): Promise<{ report: string[] }> {
  const res = new RenderResources();
  let r;
  try {
    r = await pdfToDocument(bytes, fileName, res.measurer, sha256Hex);
  } catch (e) {
    if (e instanceof PdfError) throw new Error(e.message);
    throw e;
  }
  await Promise.all(r.images.map((img) => res.addImage(img.id, img.bytes, img.mime).catch(() => undefined)));
  for (const img of r.images) if (!res.images.has(img.id)) res.images.set(img.id, { bytes: img.bytes, mime: img.mime, source: null, status: 'pending' });
  const s = engine.openDocument(r.doc, res);
  engine.fitToScreen();
  void s;
  return { report: /\.ai$/i.test(fileName) ? ['Illustrator file read through its PDF-compatible content; Illustrator-only editing data (live effects, symbols, artboard settings) is not available.', ...r.report] : r.report };
}

export async function importFiles(engine: EditorEngine, files: File[], at?: { x: number; y: number }): Promise<void> {
  for (const f of files) {
    if (f.size > 1024 * 1024 * 1024) {
      engine.toast('error', 'error.fileTooLarge', f.name);
      continue;
    }
    const bytes = new Uint8Array(await f.arrayBuffer());
    const kind = sniff(bytes);
    try {
      if (kind === 'formative') {
        await engine.openPackage(bytes, { name: f.name });
        continue;
      }
      if (kind === 'psd') {
        const r = await importPsd(engine, bytes, f.name);
        if (r.report.length) engine.dialog({ kind: 'report', title: 'report.psd', items: r.report });
        continue;
      }
      if (kind === 'pdf') {
        const r = await importPdf(engine, bytes, f.name);
        if (r.report.length) engine.dialog({ kind: 'report', title: 'report.pdf', items: r.report });
        continue;
      }
      if (kind === 'unknown') {
        engine.toast('error', 'error.unknownFormat', f.name);
        continue;
      }
      if (!engine.active()) {
        // open as a new document sized to the content
        if (kind === 'svg') {
          const r = importSvg(new TextDecoder().decode(bytes));
          engine.newDocument({ name: f.name.replace(/\.[^.]+$/, ''), width: Math.round(r.width), height: Math.round(r.height) });
        } else {
          const bmp = await decodeImage(bytes, MIME[kind]!);
          if (bmp.width * bmp.height > MAX_IMAGE_PIXELS) throw new Error('error.imageTooLarge');
          engine.newDocument({ name: f.name.replace(/\.[^.]+$/, ''), width: bmp.width, height: bmp.height });
        }
      }
      if (kind === 'svg') {
        const report = await placeSvg(engine, new TextDecoder().decode(bytes), f.name, at);
        if (report.length) engine.dialog({ kind: 'report', title: 'report.svg', items: report });
      } else {
        const asPixels = engine.state.workspace === 'raster' || engine.state.workspace === 'photo';
        await placeImage(engine, bytes, MIME[kind]!, f.name, { asPixels, at });
      }
    } catch (e) {
      engine.toast('error', 'error.importFailed', `${f.name}: ${(e as Error).message}`);
    }
  }
}

// ── export ──────────────────────────────────────────────────────────────────

export type ExportFormat = 'png' | 'jpeg' | 'webp' | 'svg' | 'pdf' | 'psd' | 'formative';

export interface ExportOptions {
  format: ExportFormat;
  /** artboard ids, or 'selection' / 'all-content' */
  target: 'artboard' | 'all-artboards' | 'selection';
  artboardIds?: ID[];
  scale: number;
  transparent: boolean;
  quality: number;
  ppi?: number;
  /** PDF: include the document bleed (default true) */
  bleed?: boolean;
}

export interface ExportedFile {
  name: string;
  blob: Blob;
  report: string[];
}

function canvasToBlob(c: AnyCanvas, type: string, quality: number): Promise<Blob> {
  if ('convertToBlob' in c) return (c as OffscreenCanvas).convertToBlob({ type, quality });
  return new Promise((res, rej) => (c as HTMLCanvasElement).toBlob((b) => (b ? res(b) : rej(new Error('Encoding failed'))), type, quality));
}

/** Insert a pHYs chunk so the PNG carries the document resolution (§51.4). */
async function withPhys(png: Blob, ppi: number): Promise<Blob> {
  const bytes = new Uint8Array(await png.arrayBuffer());
  const ppm = Math.round(ppi / 0.0254);
  const chunk = new Uint8Array(21);
  const dv = new DataView(chunk.buffer);
  dv.setUint32(0, 9);
  chunk.set([0x70, 0x48, 0x59, 0x73], 4);
  dv.setUint32(8, ppm);
  dv.setUint32(12, ppm);
  chunk[16] = 1;
  const crcData = chunk.subarray(4, 17);
  let c = 0xffffffff;
  for (const b of crcData) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  dv.setUint32(17, (c ^ 0xffffffff) >>> 0);
  const ihdrEnd = 8 + 25;
  const out = new Uint8Array(bytes.length + 21);
  out.set(bytes.subarray(0, ihdrEnd));
  out.set(chunk, ihdrEnd);
  out.set(bytes.subarray(ihdrEnd), ihdrEnd + 21);
  return new Blob([out], { type: 'image/png' });
}

export function safeName(n: string): string {
  // strip path separators, reserved characters and control characters from file names
  // eslint-disable-next-line no-control-regex
  return (n.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').trim() || 'untitled').slice(0, 120);
}

export function exportRegions(engine: EditorEngine, o: ExportOptions): Array<{ name: string; region: Rect; artboardId: ID | null }> {
  const s = engine.requireActive();
  if (o.target === 'selection') {
    const b = selectionBounds(s);
    if (!b) throw new Error('error.nothingSelected');
    return [{ name: `${s.doc.name}-selection`, region: b, artboardId: null }];
  }
  const abs = o.target === 'all-artboards' ? s.doc.artboards : s.doc.artboards.filter((a) => (o.artboardIds?.length ? o.artboardIds.includes(a.id) : a.id === activeArtboard(s)?.id));
  return abs.map((a) => ({ name: s.doc.artboards.length > 1 ? `${s.doc.name}-${a.name}` : s.doc.name, region: artboardRegion(a), artboardId: a.id }));
}

export async function exportDocument(engine: EditorEngine, o: ExportOptions): Promise<ExportedFile[]> {
  const s = engine.requireActive();
  if (o.format === 'formative') return [{ name: `${safeName(s.doc.name)}.formative`, blob: new Blob([(await packageBytes(s)) as BlobPart], { type: 'application/vnd.formative+zip' }), report: [] }];
  if (o.format === 'pdf') {
    const r = await exportPdf(s, { artboardIds: o.target === 'all-artboards' ? s.doc.artboards.map((a) => a.id) : exportRegions(engine, o).map((x) => x.artboardId!).filter(Boolean), bleed: o.bleed !== false });
    return [{ name: `${safeName(s.doc.name)}.pdf`, blob: new Blob([r.bytes as BlobPart], { type: 'application/pdf' }), report: r.report }];
  }
  const out: ExportedFile[] = [];
  for (const reg of exportRegions(engine, o)) {
    if (o.format === 'svg') {
      const r = await exportSvg(s.doc, {
        measurer: s.res.measurer,
        rasters: s.res.rasters,
        assetBytes: (id) => s.res.imageBytes(id),
        rasterizeNode: async (id) => {
          const p = nodePixels(s, id, 1);
          return p ? { png: encodePng(p.buf.width, p.buf.height, p.buf.data), x: p.worldRect.x, y: p.worldRect.y, width: p.worldRect.width, height: p.worldRect.height } : null;
        },
      }, { region: reg.region, backgrounds: !o.transparent, adjustments: 'omit' });
      out.push({ name: `${safeName(reg.name)}.svg`, blob: new Blob([r.svg], { type: 'image/svg+xml' }), report: r.report });
      continue;
    }
    if (o.format === 'psd') {
      const r = exportPsd(s, { region: reg.region, scale: o.scale, transparent: o.transparent, artboardId: reg.artboardId, ppi: (o.ppi ?? s.doc.ppi) * o.scale });
      out.push({ name: `${safeName(reg.name)}${o.scale !== 1 ? `@${o.scale}x` : ''}.psd`, blob: new Blob([r.bytes as BlobPart], { type: 'image/vnd.adobe.photoshop' }), report: r.report });
      continue;
    }
    const type = o.format === 'png' ? 'image/png' : o.format === 'jpeg' ? 'image/jpeg' : 'image/webp';
    const transparent = o.transparent && o.format !== 'jpeg';
    const ab = s.doc.artboards.find((a) => a.id === reg.artboardId);
    const matte = o.format === 'jpeg' ? ab?.background ?? { r: 255, g: 255, b: 255, a: 1 } : null;
    const { canvas, warnings } = renderRegion(s.doc, s.res, { region: reg.region, scale: o.scale, backgrounds: !transparent, matte });
    let blob = await canvasToBlob(canvas, type, o.quality);
    if (o.format === 'png') blob = await withPhys(blob, (o.ppi ?? s.doc.ppi) * o.scale);
    out.push({ name: `${safeName(reg.name)}${o.scale !== 1 ? `@${o.scale}x` : ''}.${o.format === 'jpeg' ? 'jpg' : o.format}`, blob, report: warnings });
  }
  return out;
}

/** Bundle several exports into a zip (batch export). */
export async function zipFiles(files: ExportedFile[]): Promise<Blob> {
  const entries: Record<string, Uint8Array> = {};
  for (const f of files) entries[f.name] = new Uint8Array(await f.blob.arrayBuffer());
  return new Blob([zipSync(entries, { level: 0 }) as BlobPart], { type: 'application/zip' });
}

export function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

/** Thumbnail of the first artboard (≤ 256 px) for project lists and the package preview. */
export function thumbnail(s: DocSession, max = 256): Uint8Array | null {
  const ab = s.doc.artboards[0];
  if (!ab) return null;
  try {
    const scale = Math.min(1, max / Math.max(ab.width, ab.height));
    const { canvas } = renderRegion(s.doc, s.res, { region: artboardRegion(ab), scale, backgrounds: true });
    const img = ctx2d(canvas).getImageData(0, 0, canvas.width, canvas.height);
    return encodePng(img.width, img.height, img.data, 4, 1);
  } catch {
    return null;
  }
}

export async function packageBytes(s: DocSession, level: 0 | 1 | 6 = 6, withPreview = true): Promise<Uint8Array> {
  const preview = withPreview ? thumbnail(s) : null;
  return writePackage({ doc: s.doc, rasters: (id) => s.res.rasters.get(id), assets: (id) => s.res.imageBytes(id), preview, appVersion: APP_VERSION, level });
}

/** Remove a placeholder group left by an SVG import whose image failed. */
export function prunePlaceholders(doc: FormativeDocument): FormativeDocument {
  const empty = Object.values(doc.nodes).filter((n) => n.type === 'group' && n.name === 'Image placeholder' && (n as GroupNode).children.length === 0).map((n) => n.id);
  return empty.length ? removeNodes(doc, empty) : doc;
}
