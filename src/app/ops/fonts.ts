import type { EditorEngine } from '../engine';
import type { DocSession } from '../session';
import type { AssetMeta, ID, PathNode, TextNode, TextStyle, GroupNode } from '../../core/document/types';
import { createGroup, createPath, makeFill, solid } from '../../core/document/factory';
import { insertNode, removeNodes, updateNode } from '../../core/document/tree';
import { type Mat, compose, translate, rotation, scaling, apply } from '../../core/geometry/matrix';
import { corner, type PathGeometry, type SubPath } from '../../core/geometry/path';
import { quadToCubic } from '../../core/geometry/bezier';
import { sha256Hex } from '../../core/serialization/hash';
import { newId } from '../../core/document/ids';
import { cachedLayout } from '../../engine/render/bounds';
import { applyStyleAll } from '../../core/document/richText';
import { toFullWidth, toHalfWidth } from '../../core/document/richText';
import { normalizeRuns } from '../../core/document/richText';
import interRegular from '@fontsource/inter/files/inter-latin-400-normal.woff?url';
import interBold from '@fontsource/inter/files/inter-latin-700-normal.woff?url';
import type { Font, Path as OTPath } from 'opentype.js';
import { setBuiltinFontFiles } from '../../engine/text/fontFiles';

/**
 * Font management (§45). Browsers cannot read arbitrary system font files, so
 * outlines (Create Outlines) are available for the bundled Inter (SIL OFL) and
 * for fonts the user imports into the document. Missing fonts keep their
 * original reference; rendering falls back to the next family in the list.
 */

interface FontSource {
  family: string;
  weight: number;
  style: 'normal' | 'italic';
  load(): Promise<Uint8Array>;
  /** document asset id for imported fonts */
  assetId?: ID;
}

const builtin: FontSource[] = [
  { family: 'Inter', weight: 400, style: 'normal', load: () => fetch(interRegular).then((r) => r.arrayBuffer()).then((b) => new Uint8Array(b)) },
  { family: 'Inter', weight: 700, style: 'normal', load: () => fetch(interBold).then((r) => r.arrayBuffer()).then((b) => new Uint8Array(b)) },
];

// the bundled files can be read: OpenType features and the Glyphs panel work with them
setBuiltinFontFiles(builtin.map((b) => ({ key: `builtin:${b.family}:${b.weight}:${b.style}`, family: b.family, weight: b.weight, style: b.style, load: b.load })));

let builtinLoaded: Promise<void> | null = null;

/** Register the bundled fonts with the browser so canvas text and outlines match. */
export function loadBuiltinFonts(): Promise<void> {
  if (builtinLoaded) return builtinLoaded;
  builtinLoaded = (async () => {
    if (typeof FontFace === 'undefined') return;
    for (const f of builtin) {
      try {
        const bytes = await f.load();
        const face = new FontFace(f.family, bytes.buffer as ArrayBuffer, { weight: String(f.weight), style: f.style });
        await face.load();
        (document as Document & { fonts: FontFaceSet }).fonts.add(face);
      } catch (e) {
        console.warn('Built-in font failed to load', e);
      }
    }
  })();
  return builtinLoaded;
}

/** Families offered in the Typography panel (availability is checked at runtime). */
export const COMMON_FAMILIES = [
  'Inter', 'Noto Sans TC', 'Noto Serif TC', 'PingFang TC', 'Microsoft JhengHei', 'Heiti TC', 'Source Han Sans TC',
  'Arial', 'Helvetica', 'Georgia', 'Times New Roman', 'Courier New', 'system-ui', 'sans-serif', 'serif', 'monospace',
];

export function familyAvailable(family: string): boolean {
  if (typeof document === 'undefined' || !(document as Document & { fonts?: FontFaceSet }).fonts) return true;
  if (['sans-serif', 'serif', 'monospace', 'system-ui', 'cursive', 'fantasy'].includes(family)) return true;
  try {
    return (document as Document & { fonts: FontFaceSet }).fonts.check(`16px "${family}"`, 'A');
  } catch {
    return false;
  }
}

/** First available family of a CSS font list; reports missing families (§45). */
export function resolveFamily(list: string): { used: string; missing: string[] } {
  const fams = list.split(',').map((f) => f.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
  const missing: string[] = [];
  for (const f of fams) {
    if (familyAvailable(f)) return { used: f, missing };
    missing.push(f);
  }
  return { used: 'sans-serif', missing };
}

async function parseFont(bytes: Uint8Array): Promise<Font> {
  const ot = await import('opentype.js');
  const parse = (ot as unknown as { parse?: typeof ot.parse; default?: { parse: typeof ot.parse } }).parse ?? ot.default.parse;
  return parse(bytes.slice().buffer as ArrayBuffer);
}

/** Import a TTF/OTF/WOFF font into the document (embedded asset, saved with the file). */
export async function importFontFile(engine: EditorEngine, file: File): Promise<string> {
  const s = engine.requireActive();
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length > 64 * 1024 * 1024) throw new Error('error.fontTooLarge');
  let font: Font;
  try {
    font = await parseFont(bytes);
  } catch {
    throw new Error('error.fontInvalid');
  }
  const family = font.names.fontFamily?.en ?? Object.values(font.names.fontFamily ?? {})[0] ?? file.name.replace(/\.[^.]+$/, '');
  const weight = font.tables.os2?.usWeightClass ?? 400;
  const italic = !!((font.tables.os2?.fsSelection ?? 0) & 1);
  const sha = await sha256Hex(bytes);
  const id = Object.values(s.doc.assets).find((a) => a.sha256 === sha)?.id ?? newId('font');
  const meta: AssetMeta = { id, kind: 'font', mime: 'font/otf', sha256: sha, byteLength: bytes.length, name: file.name, fontFamily: family, fontWeight: weight, fontStyle: italic ? 'italic' : 'normal' };
  await s.res.registerFont(id, family, bytes, { weight: String(weight), style: italic ? 'italic' : 'normal' });
  s.res.images.set(id, { bytes, mime: meta.mime, source: null, status: 'ready' });
  s.execute('history.importFont', (doc) => ({ ...doc, assets: { ...doc.assets, [id]: meta } }));
  engine.toast('info', 'toast.fontImported', family);
  return family;
}

/** Find font bytes for a style: imported document fonts first, then bundled fonts. */
async function fontFor(s: DocSession, style: TextStyle): Promise<Font | null> {
  const fams = style.fontFamily.split(',').map((f) => f.trim().replace(/^["']|["']$/g, ''));
  const docFonts: FontSource[] = Object.values(s.doc.assets)
    .filter((a) => a.kind === 'font' && a.fontFamily)
    .map((a) => ({ family: a.fontFamily!, weight: a.fontWeight ?? 400, style: a.fontStyle ?? 'normal', assetId: a.id, load: async () => s.res.imageBytes(a.id)! }));
  const all = [...docFonts, ...builtin];
  for (const fam of fams) {
    const cands = all.filter((f) => f.family.toLowerCase() === fam.toLowerCase());
    if (!cands.length) continue;
    cands.sort((a, b) => Math.abs(a.weight - style.fontWeight) - Math.abs(b.weight - style.fontWeight) + (a.style === style.fontStyle ? 0 : 1000) - (b.style === style.fontStyle ? 0 : 1000));
    const bytes = await cands[0].load();
    if (bytes) return parseFont(bytes);
  }
  return null;
}

function glyphGeometry(font: Font, text: string, size: number, m: Mat): SubPath[] {
  return pathGeometry(font.getPath(text, 0, 0, size, { kerning: false }), m);
}

function pathGeometry(path: OTPath, m: Mat): SubPath[] {
  const subs: SubPath[] = [];
  let cur: SubPath | null = null;
  let last = { x: 0, y: 0 };
  const P = (x: number, y: number) => apply(m, { x, y });
  for (const c of path.commands) {
    if (c.type === 'M') {
      cur = { closed: false, points: [] };
      subs.push(cur);
      const p = P(c.x!, c.y!);
      cur.points.push(corner(p.x, p.y));
      last = { x: c.x!, y: c.y! };
    } else if (c.type === 'L' && cur) {
      const p = P(c.x!, c.y!);
      cur.points.push(corner(p.x, p.y));
      last = { x: c.x!, y: c.y! };
    } else if ((c.type === 'Q' || c.type === 'C') && cur) {
      const cub = c.type === 'Q' ? quadToCubic(last, { x: c.x1!, y: c.y1! }, { x: c.x!, y: c.y! }) : { p0: last, p1: { x: c.x1!, y: c.y1! }, p2: { x: c.x2!, y: c.y2! }, p3: { x: c.x!, y: c.y! } };
      const prev = cur.points[cur.points.length - 1];
      const h1 = P(cub.p1.x, cub.p1.y), h2 = P(cub.p2.x, cub.p2.y), e = P(cub.p3.x, cub.p3.y);
      prev.outX = h1.x;
      prev.outY = h1.y;
      cur.points.push({ x: e.x, y: e.y, inX: h2.x, inY: h2.y, outX: e.x, outY: e.y, kind: 'corner' });
      last = { x: c.x!, y: c.y! };
    } else if (c.type === 'Z' && cur) {
      const f = cur.points[0], l = cur.points[cur.points.length - 1];
      if (cur.points.length > 1 && Math.abs(f.x - l.x) < 1e-6 && Math.abs(f.y - l.y) < 1e-6) {
        f.inX = l.inX;
        f.inY = l.inY;
        cur.points.pop();
      }
      cur.closed = true;
    }
  }
  return subs.filter((sp) => sp.points.length > 1);
}

/** Type ▸ Create Outlines (§10.5): text becomes editable vector paths (no longer editable as text). */
export async function textToOutlines(engine: EditorEngine, confirmed = false): Promise<void> {
  const s = engine.requireActive();
  const ids = engine.editableSelection().filter((id) => s.doc.nodes[id]?.type === 'text');
  if (!ids.length) throw new Error('error.noText');
  if (!confirmed) {
    engine.dialog({ kind: 'confirm', title: 'confirm.outlinesTitle', message: 'confirm.outlinesBody', confirmLabel: 'action.createOutlines', onConfirm: () => void engine.guardAsync(() => textToOutlines(engine, true)) });
    return;
  }
  const results: Array<{ id: ID; group: GroupNode; paths: PathNode[] }> = [];
  for (const id of ids) {
    const n = s.doc.nodes[id] as TextNode;
    const layout = cachedLayout(n, s.res.measurer);
    const byColor = new Map<string, { color: TextStyle['color']; subs: SubPath[] }>();
    const missing = new Set<string>();
    const fontCache = new Map<string, Font | null>();
    for (const g of layout.glyphs) {
      if (g.isSpace || g.text === '\n') continue;
      if (g.ot) {
        // OpenType features: the glyphs the features chose, from the same font file
        const m = compose(translate(g.x, g.y), rotation(g.rotation), scaling(g.style.horizontalScale, g.style.verticalScale));
        const ck = `${g.style.color.r},${g.style.color.g},${g.style.color.b},${g.style.color.a}`;
        if (!byColor.has(ck)) byColor.set(ck, { color: g.style.color, subs: [] });
        for (const gl of g.ot.glyphs) {
          const glyph = g.ot.face.font.glyphs.get(gl.id);
          if (glyph) byColor.get(ck)!.subs.push(...pathGeometry(glyph.getPath(gl.x, 0, g.style.fontSize), m));
        }
        continue;
      }
      const key = `${g.style.fontFamily}|${g.style.fontWeight}|${g.style.fontStyle}`;
      if (!fontCache.has(key)) fontCache.set(key, await fontFor(s, g.style));
      const font = fontCache.get(key);
      if (!font) throw new Error(`error.noOutlineFont:${resolveFamily(g.style.fontFamily).used}`);
      if (font.charToGlyph(g.text).index === 0) {
        missing.add(g.text);
        continue;
      }
      const m = compose(translate(g.x, g.y), rotation(g.rotation), scaling(g.style.horizontalScale, g.style.verticalScale));
      const ck = `${g.style.color.r},${g.style.color.g},${g.style.color.b},${g.style.color.a}`;
      if (!byColor.has(ck)) byColor.set(ck, { color: g.style.color, subs: [] });
      byColor.get(ck)!.subs.push(...glyphGeometry(font, g.text, g.style.fontSize, m));
    }
    if (missing.size) throw new Error(`error.glyphsMissing:${[...missing].slice(0, 12).join('')}`);
    const group = createGroup(`${n.name} (outlines)`);
    group.transform = n.transform;
    group.opacity = n.opacity;
    group.blendMode = n.blendMode;
    const paths = [...byColor.values()].map(({ color, subs }) => {
      const geom: PathGeometry = { subpaths: subs, fillRule: 'nonzero' };
      return createPath(geom, { name: 'Glyphs', fills: [makeFill(solid(color))], strokes: [] });
    });
    results.push({ id, group, paths });
  }
  s.execute('history.outlines', (doc) => {
    let d = doc;
    for (const r of results) {
      const n = d.nodes[r.id];
      const p = d.nodes[n.parent ?? d.rootId] as GroupNode;
      d = insertNode(d, r.group, p.id, p.children.indexOf(r.id) + 1);
      for (const path of r.paths) d = insertNode(d, path, r.group.id);
      d = removeNodes(d, [r.id]);
    }
    return d;
  });
  s.setSelection(results.map((r) => r.group.id));
}

export function convertWidth(engine: EditorEngine, to: 'full' | 'half'): void {
  const s = engine.requireActive();
  const ids = engine.editableSelection().filter((id) => s.doc.nodes[id]?.type === 'text');
  s.execute('history.convertWidth', (doc) => {
    let d = doc;
    for (const id of ids) d = updateNode<TextNode>(d, id, (n) => ({ runs: normalizeRuns(n.runs.map((r) => ({ ...r, text: to === 'full' ? toFullWidth(r.text) : toHalfWidth(r.text) }))) }));
    return d;
  });
}

export function toggleWritingMode(engine: EditorEngine): void {
  const s = engine.requireActive();
  const ids = engine.editableSelection().filter((id) => s.doc.nodes[id]?.type === 'text');
  s.execute('history.writingMode', (doc) => {
    let d = doc;
    for (const id of ids) d = updateNode<TextNode>(d, id, (n) => ({ writingMode: n.writingMode === 'vertical' ? 'horizontal' : 'vertical' }));
    return d;
  });
}

export { applyStyleAll };
