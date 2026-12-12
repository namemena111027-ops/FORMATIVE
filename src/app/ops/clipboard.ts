import type { EditorEngine } from '../engine';
import type { AssetMeta, GroupNode, ID, Paint, RasterNode, SceneNode, FormativeDocument, RasterMeta, Swatch, SymbolDef } from '../../core/document/types';
import type { DocSession } from '../session';
import { ancestors, cloneSubtrees, insertSubtree, worldMatrix, topLevelOnly, sortByRenderOrder, isEffectivelyLocked } from '../../core/document/tree';
import { apply, invert, multiply, translate, IDENTITY } from '../../core/geometry/matrix';
import { Surface } from '../../engine/raster/surface';
import { newId } from '../../core/document/ids';
import { selectionBounds } from '../../tools/common';
import { exportSvg } from '../../engine/render/svgExport';
import { placeImage, placeSvg, sniff } from './io';
import { paintTarget, selectionSampler } from './raster';
import { encodePng } from '../../engine/raster/png';
import { createText } from '../../core/document/factory';

/**
 * Clipboard (§50). Internal copies keep full editability (nodes, pixels,
 * assets) and always receive fresh ids on paste; the system clipboard gets an
 * SVG (vectors) or PNG (pixels) for other apps. External content is treated
 * as untrusted (SVG goes through the sanitizing importer).
 */
interface ClipData {
  roots: SceneNode[][];
  worlds: ReturnType<typeof worldMatrix>[];
  rasters: Map<string, { meta: RasterMeta; surface: Surface }>;
  assets: Map<string, { meta: AssetMeta; bytes: Uint8Array }>;
  /** definitions of copied symbol instances, so pasting into another document works */
  symbols: Map<string, SymbolDef>;
  /** global swatches the copied paints are linked to, so the links survive a paste into another document */
  swatches: Map<string, Swatch>;
  bounds: { x: number; y: number; width: number; height: number } | null;
  time: number;
  /** text written to the system clipboard; used to detect whether it changed since */
  systemText: string;
  /** pixel copy (a pixel selection): size of the PNG written to the system clipboard, to recognise it on paste */
  pixelSize?: { width: number; height: number };
}

let clip: ClipData | null = null;
/** set when the window lost focus after the last internal copy: the system clipboard may hold something newer */
let clipMaybeStale = false;
if (typeof window !== 'undefined') window.addEventListener('blur', () => (clipMaybeStale = true));

export function hasInternalClip(): boolean {
  return !!clip;
}

/**
 * Whether Ctrl/⌘+V should let the browser's paste event through (it carries
 * the system clipboard without a permission prompt): when nothing was copied
 * here, or the user switched to another app since (e.g. took a screenshot).
 * pasteFromSystem still prefers the internal copy when the system clipboard
 * holds what we put there.
 */
export function preferSystemPaste(): boolean {
  return !clip || clipMaybeStale;
}

/** Best effort: put the copy on the system clipboard for other apps (needs a user gesture; failures are ignored). */
export function writeSystemClipboard(r: { text?: string; png?: Uint8Array } | null): void {
  try {
    if (r?.png && navigator.clipboard && typeof ClipboardItem !== 'undefined') void navigator.clipboard.write([new ClipboardItem({ 'image/png': new Blob([r.png as BlobPart], { type: 'image/png' }) })]).catch(() => undefined);
    else if (r?.text) void navigator.clipboard?.writeText(r.text).catch(() => undefined);
  } catch {
    /* no clipboard access */
  }
}

/** width × height from a PNG header (null if the bytes are not a PNG) */
function pngSize(b: Uint8Array): { width: number; height: number } | null {
  if (b.length < 24 || b[0] !== 0x89 || b[1] !== 0x50 || b[2] !== 0x4e || b[3] !== 0x47) return null;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return { width: v.getUint32(16), height: v.getUint32(20) };
}

export async function copySelection(engine: EditorEngine, cut = false): Promise<{ text?: string; png?: Uint8Array } | null> {
  const s = engine.requireActive();
  // pixel copy when a pixel selection is active on a pixel target
  if (s.rasterSelection) {
    try {
      const t = paintTarget(s);
      if (!t.isMask) {
        const sel = selectionSampler(s, t.surfaceToWorld)!;
        const b = s.rasterSelection.bounds();
        if (b) {
          const buf = t.surface.toBuffer();
          for (let y = 0; y < t.surface.height; y++) for (let x = 0; x < t.surface.width; x++) buf.data[(y * t.surface.width + x) * 4 + 3] *= sel(x, y);
          const surf = new Surface(t.surface.width, t.surface.height);
          surf.fromBuffer(buf);
          const cb = surf.contentBounds();
          if (cb) {
            const crop = surf.readRect(cb.x, cb.y, cb.width, cb.height);
            const png = encodePng(cb.width, cb.height, crop);
            // internal copy: one pixel layer holding just the selected pixels, where they were
            // (Paste in Place puts it back at the same spot; Paste centres it in the view)
            const cropped = new Surface(cb.width, cb.height);
            cropped.writeRect(0, 0, cb.width, cb.height, crop);
            const src = t.node as RasterNode;
            const rid = newId('r');
            const layer: RasterNode = { ...structuredClone(src), id: newId('n'), parent: null, name: `${src.name} copy`, rasterId: rid, width: cb.width, height: cb.height, mask: null, opacityMask: null, effects: [], opacity: 1, fillOpacity: 1, blendMode: 'normal', clipped: false, lockAlpha: false, transform: IDENTITY, rev: 0 };
            const world = multiply(t.surfaceToWorld, translate(cb.x, cb.y));
            const corners = [apply(world, { x: 0, y: 0 }), apply(world, { x: cb.width, y: 0 }), apply(world, { x: 0, y: cb.height }), apply(world, { x: cb.width, y: cb.height })];
            const xs = corners.map((p) => p.x);
            const ys = corners.map((p) => p.y);
            const bounds = { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
            const rasters = new Map([[rid, { meta: { id: rid, width: cb.width, height: cb.height, channels: 4 as const }, surface: cropped }]]);
            clip = { roots: [[layer]], worlds: [world], rasters, assets: new Map(), symbols: new Map(), swatches: new Map(), bounds, time: Date.now(), systemText: '', pixelSize: { width: cb.width, height: cb.height } };
            clipMaybeStale = false;
            if (cut) (await import('./layers')).deleteSelection(engine);
            return { png };
          }
        }
      }
    } catch {
      /* fall through to object copy */
    }
  }
  const ids = sortByRenderOrder(s.doc, topLevelOnly(s.doc, s.selection));
  if (!ids.length) return null;
  const { roots } = cloneSubtrees(s.doc, ids);
  const rasters = new Map<string, { meta: RasterMeta; surface: Surface }>();
  const assets = new Map<string, { meta: AssetMeta; bytes: Uint8Array }>();
  const symbols = new Map<string, SymbolDef>();
  for (const list of roots) for (const n of list) if (n.type === 'symbol' && s.doc.symbols[n.symbolId]) symbols.set(n.symbolId, structuredClone(s.doc.symbols[n.symbolId]));
  const scan: SceneNode[][] = [...roots, ...[...symbols.values()].map((d) => Object.values(d.nodes))];
  // opacity mask artwork travels inside its object and can use patterns, swatches and fonts too
  for (const list of scan.slice()) for (const n of list) if (n.opacityMask) scan.push(Object.values(n.opacityMask.nodes));
  const swatches = new Map<string, Swatch>();
  const families = new Set<string>();
  const collectPaint = (p: Paint) => {
    if (p.type === 'pattern') {
      const bytes = s.res.imageBytes(p.assetId);
      if (bytes && s.doc.assets[p.assetId]) assets.set(p.assetId, { meta: s.doc.assets[p.assetId], bytes });
    }
    if (p.type === 'solid' && p.swatchId) {
      const sw = s.doc.swatches.find((x) => x.id === p.swatchId);
      if (sw) swatches.set(sw.id, structuredClone(sw));
    }
  };
  for (const list of scan)
    for (const n of list) {
      if (n.type === 'path') for (const x of [...n.fills, ...n.strokes]) collectPaint(x.paint);
      if (n.type === 'text') for (const r of n.runs) for (const f of r.style.fontFamily.split(',')) families.add(f.trim().replace(/^["']|["']$/g, '').toLowerCase());
      if (n.type === 'raster') {
        const surf = s.res.rasters.get(n.rasterId);
        if (surf) rasters.set(n.rasterId, { meta: s.doc.rasters[n.rasterId], surface: surf.clone() });
      }
      if (n.mask) {
        const surf = s.res.rasters.get(n.mask.rasterId);
        if (surf) rasters.set(n.mask.rasterId, { meta: s.doc.rasters[n.mask.rasterId], surface: surf.clone() });
      }
      if (n.type === 'image') {
        const bytes = s.res.imageBytes(n.assetId);
        if (bytes) assets.set(n.assetId, { meta: s.doc.assets[n.assetId], bytes });
      }
    }
  // fonts imported into this document that the copied text uses (else the paste would fall back to another font)
  for (const a of Object.values(s.doc.assets))
    if (a.kind === 'font' && a.fontFamily && families.has(a.fontFamily.toLowerCase())) {
      const bytes = s.res.imageBytes(a.id);
      if (bytes) assets.set(a.id, { meta: a, bytes });
    }
  const bounds = selectionBounds(s, ids);
  let svgText = '';
  const root = s.doc.nodes[s.doc.rootId];
  if (bounds && root.type === 'group') {
    try {
      // an SVG of just the copied top-level objects, for pasting into other apps
      const only: FormativeDocument = { ...s.doc, nodes: { ...s.doc.nodes, [root.id]: { ...root, children: ids.filter((id) => s.doc.nodes[id].parent === root.id) } } };
      svgText = (await exportSvg(only, { measurer: s.res.measurer, rasters: s.res.rasters, assetBytes: (id) => s.res.imageBytes(id) }, { region: bounds, backgrounds: false, adjustments: 'omit' })).svg;
    } catch {
      svgText = '';
    }
  }
  clip = { roots, worlds: ids.map((id) => worldMatrix(s.doc, id)), rasters, assets, symbols, swatches, bounds, time: Date.now(), systemText: svgText };
  clipMaybeStale = false;
  if (cut) (await import('./layers')).deleteSelection(engine);
  return { text: svgText };
}

/**
 * Where Paste in Front / Paste in Back insert (Illustrator): directly above the
 * front-most / below the back-most selected object, else at the top / bottom
 * of the active layer.
 */
function stackPoint(s: DocSession, where: 'front' | 'back'): { parent: ID; index: number | undefined } {
  const sel = sortByRenderOrder(s.doc, s.selection.filter((id) => s.doc.nodes[id]));
  const ref = where === 'front' ? sel[sel.length - 1] : sel[0];
  const n = ref ? s.doc.nodes[ref] : undefined;
  if (n?.parent && !isEffectivelyLocked(s.doc, n.parent)) {
    const i = (s.doc.nodes[n.parent] as GroupNode).children.indexOf(n.id);
    return { parent: n.parent, index: where === 'front' ? i + 1 : i };
  }
  // isolation mode: the top / bottom of the isolated group
  if (s.isolated && s.doc.nodes[s.isolated]) return { parent: s.isolated, index: where === 'front' ? undefined : 0 };
  // the current layer: the top-level group that holds the active item (else the document root)
  const chain = s.activeLayer && s.doc.nodes[s.activeLayer] ? [s.activeLayer, ...ancestors(s.doc, s.activeLayer)] : [];
  const top = chain.find((id) => s.doc.nodes[id]?.parent === s.doc.rootId);
  const layer = top ? s.doc.nodes[top] : undefined;
  const parent = layer?.type === 'group' && !layer.live && !isEffectivelyLocked(s.doc, layer.id) ? layer.id : s.doc.rootId;
  return { parent, index: where === 'front' ? undefined : 0 };
}

/** Paste internal content. inPlace keeps positions; otherwise centre on the viewport. `stack` = Paste in Front / Back (always in place). */
export function pasteInternal(engine: EditorEngine, inPlace = false, stack?: 'front' | 'back'): ID[] {
  const s = engine.requireActive();
  if (!clip) return [];
  const c = clip;
  if (stack) inPlace = true;
  const ip = stack ? stackPoint(s, stack) : engine.insertionPoint(s);
  const pinv = invert(ip.parent === s.doc.rootId ? s.doc.nodes[s.doc.rootId].transform : worldMatrix(s.doc, ip.parent)) ?? IDENTITY;
  let offset = { x: 0, y: 0 };
  if (!inPlace && c.bounds) {
    const vs = engine.ui.viewportSize;
    const center = s.screenToWorld({ x: vs.width / 2, y: vs.height / 2 });
    offset = { x: center.x - (c.bounds.x + c.bounds.width / 2), y: center.y - (c.bounds.y + c.bounds.height / 2) };
  }
  // fresh ids every paste (copying twice must not create shared state)
  const fresh = c.roots.map((list) => {
    const idMap = new Map<string, string>();
    const copies = list.map((n) => {
      const x = structuredClone(n);
      idMap.set(n.id, newId('n'));
      return x;
    });
    for (const x of copies) {
      x.id = idMap.get(x.id)!;
      if (x.parent && idMap.has(x.parent)) x.parent = idMap.get(x.parent)!;
      if (x.type === 'group') x.children = x.children.map((k) => idMap.get(k) ?? k);
    }
    return copies;
  });
  const out: ID[] = [];
  s.execute('history.paste', (doc0) => {
    let d = doc0;
    const rasterMap = new Map<string, string>();
    for (const [oldId, r] of c.rasters) {
      const id = newId('r');
      s.res.rasters.set(id, r.surface.clone());
      rasterMap.set(oldId, id);
      d = { ...d, rasters: { ...d.rasters, [id]: { ...r.meta, id } } };
    }
    for (const [aid, a] of c.assets) {
      if (d.assets[aid]) continue;
      if (a.meta.kind === 'font') {
        // the same font file is already in this document under another id: the text finds it by family
        if (Object.values(d.assets).some((x) => x.kind === 'font' && x.sha256 === a.meta.sha256)) continue;
        d = { ...d, assets: { ...d.assets, [aid]: a.meta } };
        if (!s.res.images.has(aid)) {
          s.res.images.set(aid, { bytes: a.bytes, mime: a.meta.mime, source: null, status: 'ready' });
          if (a.meta.fontFamily) void s.res.registerFont(aid, a.meta.fontFamily, a.bytes, { weight: String(a.meta.fontWeight ?? 400), style: a.meta.fontStyle ?? 'normal' }).catch(() => undefined);
        }
        continue;
      }
      d = { ...d, assets: { ...d.assets, [aid]: a.meta } };
      if (!s.res.images.has(aid)) void s.res.addImage(aid, a.bytes, a.meta.mime);
    }
    // linked global swatches this document does not have yet (a swatch with the same id stays as it is here)
    const missingSwatches = [...c.swatches.values()].filter((sw) => !d.swatches.some((x) => x.id === sw.id));
    if (missingSwatches.length) d = { ...d, swatches: [...d.swatches, ...missingSwatches.map((sw) => structuredClone(sw))] };
    // symbol definitions the target document does not have yet (pixels remapped like above)
    for (const [sid, def] of c.symbols) {
      if (d.symbols[sid]) continue;
      const copy = structuredClone(def);
      for (const n of Object.values(copy.nodes)) {
        if (n.type === 'raster') n.rasterId = rasterMap.get(n.rasterId) ?? n.rasterId;
        if (n.mask) n.mask = { ...n.mask, rasterId: rasterMap.get(n.mask.rasterId) ?? n.mask.rasterId };
      }
      d = { ...d, symbols: { ...d.symbols, [sid]: copy } };
    }
    let idx = ip.index;
    fresh.forEach((list, i) => {
      for (const n of list) {
        if (n.type === 'raster') n.rasterId = rasterMap.get(n.rasterId) ?? n.rasterId;
        if (n.mask) n.mask = { ...n.mask, rasterId: rasterMap.get(n.mask.rasterId) ?? n.mask.rasterId };
      }
      list[0].transform = multiply(pinv, multiply(translate(offset.x, offset.y), c.worlds[i]));
      d = insertSubtree(d, list, ip.parent, idx);
      if (idx !== undefined) idx++;
      out.push(list[0].id);
    });
    // pasting pixels drops the pixel selection in the same undo step (as in Photoshop),
    // so the next stroke paints the whole new layer
    const prevSel = s.rasterSelection;
    if (c.pixelSize && prevSel) {
      s.rasterSelection = null;
      s.addEffect({ undo: () => (s.rasterSelection = prevSel), redo: () => (s.rasterSelection = null), bytes: prevSel.data.byteLength });
    }
    return d;
  });
  s.setSelection(out);
  return out;
}

/** Handle a system paste event (images, SVG text, plain text). */
export async function pasteFromSystem(engine: EditorEngine, data: DataTransfer | null, inPlace = false): Promise<void> {
  const files = data ? Array.from(data.files) : [];
  const text = data?.getData('text/plain') ?? '';
  const fileBytes = await Promise.all(files.map(async (f) => new Uint8Array(await f.arrayBuffer())));
  // internal content wins if the system clipboard still holds what we put there
  // (for a pixel copy: our PNG, recognised by its size — the system may re-encode it)
  const ours = (b: Uint8Array) => {
    const z = clip?.pixelSize && pngSize(b);
    return !!z && z.width === clip!.pixelSize!.width && z.height === clip!.pixelSize!.height;
  };
  if (clip && (!text || text === clip.systemText) && (!files.length || (files.length === 1 && ours(fileBytes[0])))) {
    if (engine.active()) pasteInternal(engine, inPlace);
    return;
  }
  if (!files.length && !text) return;
  if (!engine.active()) engine.newDocument({ width: 1200, height: 800, name: 'Pasted' });
  for (const [i, f] of files.entries()) {
    const bytes = fileBytes[i];
    const kind = sniff(bytes);
    if (kind === 'png' || kind === 'jpeg' || kind === 'webp' || kind === 'gif') {
      const asPixels = engine.state.workspace === 'raster' || engine.state.workspace === 'photo';
      await placeImage(engine, bytes, `image/${kind}`, f.name || 'Pasted image', { asPixels });
      return;
    }
    if (kind === 'svg') {
      await placeSvg(engine, new TextDecoder().decode(bytes), 'Pasted SVG');
      return;
    }
  }
  if (text) {
    if (/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(text)) {
      const report = await placeSvg(engine, text, 'Pasted SVG');
      if (report.length) engine.dialog({ kind: 'report', title: 'report.svg', items: report });
      return;
    }
    const s = engine.requireActive();
    const vs = engine.ui.viewportSize;
    const c = s.screenToWorld({ x: vs.width / 2, y: vs.height / 2 });
    const o = engine.state.options.text;
    engine.addNodes('history.paste', [createText(text.slice(0, 20000), { style: { fontFamily: o.fontFamily, fontSize: o.fontSize, fontWeight: o.fontWeight }, transform: translate(c.x, c.y) })]);
    return;
  }
  if (clip && engine.active()) pasteInternal(engine, inPlace);
}
