import type { Fill, GradientStop, ID, Paint, PathNode, RGBA, SceneNode, Stroke, TextNode } from '../document/types';
import { createGroup, createPath, createText, makeFill, makeStroke, solid, defaultTextStyle } from '../document/factory';
import { type Mat, IDENTITY, compose, multiply, translate, scaling, rotation, skewing, about } from '../geometry/matrix';
import { parseSvgPathData } from '../geometry/svgPath';
import { ellipseSubPath, rectSubPath } from '../geometry/shapes';
import { corner, type PathGeometry } from '../geometry/path';
import { parseHex } from '../../engine/raster/color';
import { checkNodeSchema } from './schema';

/**
 * SVG import (§14.1, §21.3, §54). The input is untrusted: it is parsed as XML
 * (never inserted into the live DOM), scripts/event handlers/foreignObject and
 * any external references are discarded, and only a whitelisted set of
 * elements is converted to native FORMATIVE nodes.
 */

export interface SvgImportResult {
  /** subtree roots first (group containing all imported nodes) */
  nodes: SceneNode[];
  rootId: ID;
  width: number;
  height: number;
  /** embedded raster images found (data: URIs only) — caller stores them as assets */
  images: Array<{ nodeId: ID; mime: string; bytes: Uint8Array; width: number; height: number }>;
  report: string[];
}

export class SvgImportError extends Error {}

const MAX_SVG_BYTES = 50 * 1024 * 1024;
const MAX_ELEMENTS = 200000;
const ALLOWED_IMG = /^data:image\/(png|jpeg|jpg|webp|gif);base64,/i;

interface Style {
  fill: string;
  stroke: string;
  strokeWidth: number;
  fillOpacity: number;
  strokeOpacity: number;
  opacity: number;
  fillRule: 'nonzero' | 'evenodd';
  lineCap: Stroke['cap'];
  lineJoin: Stroke['join'];
  miterLimit: number;
  dash: number[];
  dashOffset: number;
  fontFamily: string;
  fontSize: number;
  fontWeight: number;
  fontStyle: 'normal' | 'italic';
  textAnchor: 'start' | 'middle' | 'end';
  display: boolean;
  visibility: boolean;
  color: string;
}

const initialStyle = (): Style => ({
  fill: 'black', stroke: 'none', strokeWidth: 1, fillOpacity: 1, strokeOpacity: 1, opacity: 1, fillRule: 'nonzero',
  lineCap: 'butt', lineJoin: 'miter', miterLimit: 4, dash: [], dashOffset: 0, fontFamily: 'sans-serif', fontSize: 16,
  fontWeight: 400, fontStyle: 'normal', textAnchor: 'start', display: true, visibility: true, color: 'black',
});

const NAMED: Record<string, string> = {
  black: '#000000', white: '#ffffff', red: '#ff0000', green: '#008000', blue: '#0000ff', yellow: '#ffff00', cyan: '#00ffff',
  magenta: '#ff00ff', gray: '#808080', grey: '#808080', silver: '#c0c0c0', maroon: '#800000', purple: '#800080', lime: '#00ff00',
  olive: '#808000', navy: '#000080', teal: '#008080', orange: '#ffa500', pink: '#ffc0cb', brown: '#a52a2a', gold: '#ffd700',
};

export function parseCssColor(v: string, current = 'black'): RGBA | null {
  const s = v.trim().toLowerCase();
  if (s === 'none' || s === 'transparent') return null;
  if (s === 'currentcolor') return parseCssColor(current);
  if (NAMED[s]) return parseHex(NAMED[s]);
  if (s.startsWith('#')) return parseHex(s);
  const m = s.match(/^rgba?\(([^)]+)\)$/);
  if (m) {
    const parts = m[1].split(/[\s,/]+/).filter(Boolean);
    const ch = (x: string) => (x.endsWith('%') ? (parseFloat(x) / 100) * 255 : parseFloat(x));
    const a = parts[3] !== undefined ? (parts[3].endsWith('%') ? parseFloat(parts[3]) / 100 : parseFloat(parts[3])) : 1;
    const c = { r: ch(parts[0]), g: ch(parts[1]), b: ch(parts[2]), a };
    return [c.r, c.g, c.b, c.a].every(Number.isFinite) ? c : null;
  }
  return null;
}

function parseLength(v: string | null, ref = 100, fallback = 0): number {
  if (v === null || v === undefined || v === '') return fallback;
  const m = String(v).trim().match(/^([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)(px|pt|pc|mm|cm|in|em|ex|%)?$/i);
  if (!m) return fallback;
  const n = parseFloat(m[1]);
  if (!Number.isFinite(n) || Math.abs(n) > 1e9) return fallback;
  switch ((m[2] ?? 'px').toLowerCase()) {
    case 'pt': return (n * 4) / 3;
    case 'pc': return n * 16;
    case 'mm': return (n * 96) / 25.4;
    case 'cm': return (n * 96) / 2.54;
    case 'in': return n * 96;
    case 'em': return n * 16;
    case 'ex': return n * 8;
    case '%': return (n / 100) * ref;
    default: return n;
  }
}

/** x/y on <text> may be a list (one value per character): the first value positions the text. */
function firstLength(v: string | null): number {
  return parseLength(v ? v.trim().split(/[\s,]+/)[0] : v);
}

export function parseTransform(t: string | null): Mat {
  if (!t) return IDENTITY;
  let m: Mat = IDENTITY;
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g;
  let r: RegExpExecArray | null;
  while ((r = re.exec(t))) {
    const a = r[2].split(/[\s,]+/).filter(Boolean).map(Number);
    if (a.some((x) => !Number.isFinite(x))) continue;
    let k: Mat = IDENTITY;
    switch (r[1]) {
      case 'matrix': if (a.length === 6) k = a as unknown as Mat; break;
      case 'translate': k = translate(a[0] ?? 0, a[1] ?? 0); break;
      case 'scale': k = scaling(a[0] ?? 1, a[1] ?? a[0] ?? 1); break;
      case 'rotate': {
        const rot = rotation(((a[0] ?? 0) * Math.PI) / 180);
        k = a.length >= 3 ? about(rot, { x: a[1], y: a[2] }) : rot;
        break;
      }
      case 'skewX': k = skewing(((a[0] ?? 0) * Math.PI) / 180, 0); break;
      case 'skewY': k = skewing(0, ((a[0] ?? 0) * Math.PI) / 180); break;
    }
    const next = multiply(m, k);
    // overflow (e.g. scale(1e300) twice) must not produce non-finite geometry
    if (next.every((v) => Number.isFinite(v) && Math.abs(v) < 1e12)) m = next;
  }
  return m;
}

function styleDecls(el: Element): Map<string, string> {
  const map = new Map<string, string>();
  const props = ['fill', 'stroke', 'stroke-width', 'fill-opacity', 'stroke-opacity', 'opacity', 'fill-rule', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'stroke-dasharray', 'stroke-dashoffset', 'font-family', 'font-size', 'font-weight', 'font-style', 'text-anchor', 'display', 'visibility', 'color'];
  for (const p of props) {
    const v = el.getAttribute(p);
    if (v !== null) map.set(p, v);
  }
  const st = el.getAttribute('style');
  if (st)
    for (const decl of st.split(';')) {
      const i = decl.indexOf(':');
      if (i < 0) continue;
      const k = decl.slice(0, i).trim().toLowerCase();
      const v = decl.slice(i + 1).trim().replace(/!important$/, '').trim();
      if (/url\(\s*['"]?(?!#)/i.test(v) || /expression|javascript:/i.test(v)) continue; // no external refs
      map.set(k, v);
    }
  return map;
}

function inherit(parent: Style, el: Element): Style {
  const s = { ...parent, dash: parent.dash.slice() };
  const d = styleDecls(el);
  const g = (k: string) => d.get(k);
  if (g('color')) s.color = g('color')!;
  if (g('fill')) s.fill = g('fill')!;
  if (g('stroke')) s.stroke = g('stroke')!;
  if (g('stroke-width')) s.strokeWidth = parseLength(g('stroke-width')!, 100, 1);
  if (g('fill-opacity')) s.fillOpacity = clamp01(parseFloat(g('fill-opacity')!));
  if (g('stroke-opacity')) s.strokeOpacity = clamp01(parseFloat(g('stroke-opacity')!));
  s.opacity = g('opacity') ? clamp01(parseFloat(g('opacity')!)) : 1; // opacity is not inherited
  if (g('fill-rule')) s.fillRule = g('fill-rule') === 'evenodd' ? 'evenodd' : 'nonzero';
  if (g('stroke-linecap')) s.lineCap = (['butt', 'round', 'square'].includes(g('stroke-linecap')!) ? g('stroke-linecap') : 'butt') as Stroke['cap'];
  if (g('stroke-linejoin')) s.lineJoin = (['miter', 'round', 'bevel'].includes(g('stroke-linejoin')!) ? g('stroke-linejoin') : 'miter') as Stroke['join'];
  if (g('stroke-miterlimit')) {
    const ml = parseFloat(g('stroke-miterlimit')!);
    s.miterLimit = Number.isFinite(ml) && ml >= 1 ? Math.min(ml, 1000) : 4;
  }
  if (g('stroke-dasharray')) s.dash = g('stroke-dasharray') === 'none' ? [] : g('stroke-dasharray')!.split(/[\s,]+/).map(Number).filter((x) => Number.isFinite(x) && x >= 0 && x <= 1e6).slice(0, 1000);
  if (g('stroke-dashoffset')) {
    const o = parseFloat(g('stroke-dashoffset')!);
    s.dashOffset = Number.isFinite(o) && Math.abs(o) < 1e9 ? o : 0;
  }
  if (g('font-family')) s.fontFamily = g('font-family')!.replace(/["']/g, '');
  if (g('font-size')) s.fontSize = parseLength(g('font-size')!, parent.fontSize, parent.fontSize);
  if (g('font-weight')) {
    const w = g('font-weight')!;
    s.fontWeight = w === 'bold' ? 700 : w === 'normal' ? 400 : Math.max(1, Math.min(1000, parseInt(w, 10) || 400));
  }
  if (g('font-style')) s.fontStyle = g('font-style') === 'italic' || g('font-style') === 'oblique' ? 'italic' : 'normal';
  if (g('text-anchor')) s.textAnchor = (['start', 'middle', 'end'].includes(g('text-anchor')!) ? g('text-anchor') : 'start') as Style['textAnchor'];
  if (g('display') === 'none') s.display = false;
  if (g('visibility')) s.visibility = g('visibility') !== 'hidden' && g('visibility') !== 'collapse';
  return s;
}

const clamp01 = (v: number) => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 1);

function decodeBase64(s: string): Uint8Array {
  const bin = atob(s.replace(/\s+/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function importSvg(text: string, opts: { name?: string } = {}): SvgImportResult {
  if (text.length > MAX_SVG_BYTES) throw new SvgImportError('SVG file is too large to import safely.');
  if (/<!ENTITY/i.test(text)) throw new SvgImportError('SVG files with custom XML entities are not supported (entity expansion attacks).');
  const parser = new DOMParser();
  const xml = parser.parseFromString(text, 'image/svg+xml');
  const err = xml.getElementsByTagName('parsererror')[0];
  if (err) throw new SvgImportError('The SVG file is not well-formed XML.');
  const svg = xml.documentElement;
  if (!svg || svg.nodeName.toLowerCase() !== 'svg') throw new SvgImportError('Not an SVG document.');
  const all = svg.getElementsByTagName('*');
  if (all.length > MAX_ELEMENTS) throw new SvgImportError('SVG has too many elements.');
  const report = new Set<string>();
  // sanitize: drop dangerous elements and attributes before reading anything
  for (const bad of ['script', 'foreignObject', 'iframe', 'object', 'embed', 'audio', 'video', 'animate', 'animateTransform', 'animateMotion', 'set', 'a']) {
    const list = Array.from(svg.getElementsByTagName(bad));
    if (list.length) {
      if (bad === 'a') list.forEach((el) => el.replaceWith(...Array.from(el.childNodes)));
      else list.forEach((el) => el.remove());
      report.add(bad === 'script' ? 'Scripts were removed for security.' : bad === 'a' ? 'Hyperlinks were removed.' : `<${bad}> elements are not supported and were removed.`);
    }
  }
  for (const el of Array.from(svg.getElementsByTagName('*')).concat([svg])) {
    for (const attr of Array.from(el.attributes)) {
      const n = attr.name.toLowerCase();
      if (n.startsWith('on')) {
        el.removeAttribute(attr.name);
        report.add('Event-handler attributes were removed for security.');
      } else if ((n === 'href' || n === 'xlink:href') && !attr.value.startsWith('#') && !ALLOWED_IMG.test(attr.value)) {
        el.removeAttribute(attr.name);
        report.add('External references (links to files or URLs) were removed; only embedded images are imported.');
      }
    }
  }
  if (svg.getElementsByTagName('style').length) report.add('<style> stylesheets are not applied; inline styles and attributes are imported.');

  const vb = (svg.getAttribute('viewBox') ?? '').split(/[\s,]+/).map(Number);
  const hasVB = vb.length === 4 && vb.every(Number.isFinite) && vb[2] > 0 && vb[3] > 0;
  const width = parseLength(svg.getAttribute('width'), 100, hasVB ? vb[2] : 300) || (hasVB ? vb[2] : 300);
  const height = parseLength(svg.getAttribute('height'), 100, hasVB ? vb[3] : 150) || (hasVB ? vb[3] : 150);
  const rootM: Mat = hasVB ? compose(scaling(width / vb[2], height / vb[3]), translate(-vb[0], -vb[1])) : IDENTITY;

  const byId = new Map<string, Element>();
  for (const el of Array.from(svg.getElementsByTagName('*'))) {
    const id = el.getAttribute('id');
    if (id) byId.set(id, el);
  }

  const nodes: SceneNode[] = [];
  const images: SvgImportResult['images'] = [];
  const root = createGroup(opts.name ?? 'Imported SVG');
  root.transform = rootM;
  nodes.push(root);

  const gradientPaint = (id: string, s: Style, opacity: number): Paint | null => {
    const el = byId.get(id);
    if (!el) return null;
    const tag = el.nodeName;
    if (tag !== 'linearGradient' && tag !== 'radialGradient') {
      report.add(`Paint server <${tag}> is not supported; a solid fallback was used.`);
      return null;
    }
    // stops may be inherited via href
    let stopsEl: Element = el;
    let guard = 0;
    while (!stopsEl.getElementsByTagName('stop').length && guard++ < 8) {
      const h = stopsEl.getAttribute('href') ?? stopsEl.getAttribute('xlink:href');
      const nx = h?.startsWith('#') ? byId.get(h.slice(1)) : undefined;
      if (!nx) break;
      stopsEl = nx;
    }
    const stops: GradientStop[] = Array.from(stopsEl.getElementsByTagName('stop')).map((st) => {
      const d = styleDecls(st);
      const c = parseCssColor(d.get('stop-color') ?? 'black', s.color) ?? { r: 0, g: 0, b: 0, a: 0 };
      const so = d.get('stop-opacity');
      const off = st.getAttribute('offset') ?? '0';
      return { offset: Math.max(0, Math.min(1, off.endsWith('%') ? parseFloat(off) / 100 : parseFloat(off) || 0)), color: { ...c, a: c.a * (so ? clamp01(parseFloat(so)) : 1) * opacity } };
    });
    if (!stops.length) return null;
    if ((el.getAttribute('gradientUnits') ?? 'objectBoundingBox') === 'objectBoundingBox') report.add('Gradients in objectBoundingBox units were converted approximately.');
    if (el.getAttribute('gradientTransform')) report.add('Gradient transforms were applied to gradient end points (approximate for skews).');
    const gt = parseTransform(el.getAttribute('gradientTransform'));
    const P = (x: number, y: number) => ({ x: gt[0] * x + gt[2] * y + gt[4], y: gt[1] * x + gt[3] * y + gt[5] });
    if (tag === 'linearGradient') {
      const a = P(parseLength(el.getAttribute('x1'), 1, 0), parseLength(el.getAttribute('y1'), 1, 0));
      const b = P(parseLength(el.getAttribute('x2'), 1, 1), parseLength(el.getAttribute('y2'), 1, 0));
      return { type: 'linear', stops, x1: a.x, y1: a.y, x2: b.x, y2: b.y };
    }
    const c = P(parseLength(el.getAttribute('cx'), 1, 0.5), parseLength(el.getAttribute('cy'), 1, 0.5));
    const f = P(parseLength(el.getAttribute('fx'), 1, parseLength(el.getAttribute('cx'), 1, 0.5)), parseLength(el.getAttribute('fy'), 1, parseLength(el.getAttribute('cy'), 1, 0.5)));
    const r = parseLength(el.getAttribute('r'), 1, 0.5) * Math.sqrt(Math.abs(gt[0] * gt[3] - gt[1] * gt[2]));
    return { type: 'radial', stops, cx: c.x, cy: c.y, r, fx: f.x, fy: f.y };
  };

  const toPaint = (v: string, s: Style, opacity: number, bbox: { x: number; y: number; w: number; h: number } | null): Paint | null => {
    const url = v.match(/^url\(\s*['"]?#([^'")\s]+)['"]?\s*\)/);
    if (url) {
      const gp = gradientPaint(url[1], s, opacity);
      if (gp && bbox && (byId.get(url[1])?.getAttribute('gradientUnits') ?? 'objectBoundingBox') === 'objectBoundingBox') {
        const map = (x: number, y: number) => ({ x: bbox.x + x * bbox.w, y: bbox.y + y * bbox.h });
        if (gp.type === 'linear') {
          const a = map(gp.x1, gp.y1), b = map(gp.x2, gp.y2);
          return { ...gp, x1: a.x, y1: a.y, x2: b.x, y2: b.y };
        }
        if (gp.type === 'radial') {
          const c = map(gp.cx, gp.cy), f = map(gp.fx, gp.fy);
          return { ...gp, cx: c.x, cy: c.y, fx: f.x, fy: f.y, r: gp.r * Math.max(bbox.w, bbox.h) };
        }
      }
      if (gp) return gp;
      const fb = v.replace(/^url\([^)]*\)\s*/, '');
      if (fb) return toPaint(fb, s, opacity, bbox);
      return null;
    }
    const c = parseCssColor(v, s.color);
    return c ? solid({ ...c, a: c.a * opacity }) : null;
  };

  const shapeNode = (el: Element, s: Style, geom: PathGeometry, name: string): PathNode => {
    const bboxPts = geom.subpaths.flatMap((sp) => sp.points);
    const xs = bboxPts.map((p) => p.x), ys = bboxPts.map((p) => p.y);
    const bbox = xs.length ? { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) } : null;
    const fills: Fill[] = [];
    const fp = s.fill !== 'none' ? toPaint(s.fill, s, s.fillOpacity, bbox) : null;
    if (fp) fills.push(makeFill(fp));
    const strokes: Stroke[] = [];
    const sp = s.stroke !== 'none' ? toPaint(s.stroke, s, s.strokeOpacity, bbox) : null;
    if (sp && s.strokeWidth > 0) strokes.push(makeStroke(sp, s.strokeWidth, { cap: s.lineCap, join: s.lineJoin, miterLimit: s.miterLimit, dash: s.dash, dashOffset: s.dashOffset }));
    const n = createPath({ ...geom, fillRule: s.fillRule }, { name: el.getAttribute('id') ?? name, fills, strokes });
    n.opacity = s.opacity;
    n.visible = s.visibility;
    return n;
  };

  let count = 0;
  const walk = (el: Element, parentId: ID, parentStyle: Style, depth: number, useStack: Set<Element>) => {
    if (depth > 64) {
      report.add('Nesting deeper than 64 levels was truncated.');
      return;
    }
    if (++count > MAX_ELEMENTS) return;
    const tag = el.nodeName;
    if (['defs', 'linearGradient', 'radialGradient', 'clipPath', 'mask', 'pattern', 'filter', 'symbol', 'marker', 'style', 'title', 'desc', 'metadata'].includes(tag)) {
      if (tag === 'pattern') report.add('Pattern paint servers are not imported.');
      if (tag === 'filter') report.add('SVG filters are not imported.');
      if (tag === 'marker') report.add('Markers are not imported.');
      return;
    }
    const s = inherit(parentStyle, el);
    if (!s.display) return;
    const t = parseTransform(el.getAttribute('transform'));
    const parent = nodes.find((n) => n.id === parentId) as SceneNode & { children: ID[] };
    const add = (n: SceneNode) => {
      n.transform = multiply(t, n.transform);
      n.parent = parentId;
      parent.children.push(n.id);
      nodes.push(n);
      if (el.getAttribute('mask')) report.add('SVG masks are not imported; the masked content is shown unmasked.');
      const cp = el.getAttribute('clip-path')?.match(/#([^)'"]+)/);
      if (cp) {
        const clipEl = byId.get(cp[1]);
        const shapes = clipEl ? Array.from(clipEl.children) : [];
        const g = shapes.length === 1 ? elementGeometry(shapes[0]) : null;
        if (g) n.vectorMask = { geometry: { ...g, subpaths: g.subpaths }, enabled: true, inverted: false };
        else report.add('A clip-path with several shapes was not imported.');
      }
      return n;
    };
    switch (tag) {
      case 'svg':
      case 'g': {
        const g = createGroup(el.getAttribute('id') ?? (tag === 'svg' ? 'SVG' : 'Group'));
        g.opacity = s.opacity;
        g.visible = s.visibility;
        if (tag === 'svg' && el !== svg) {
          const x = firstLength(el.getAttribute('x')), y = firstLength(el.getAttribute('y'));
          g.transform = translate(x, y);
        }
        add(g);
        // ancestors are tracked so a <use> pointing at an ancestor (a cycle) is rejected
        const anc = new Set(useStack).add(el);
        for (const c of Array.from(el.children)) walk(c, g.id, s, depth + 1, anc);
        return;
      }
      case 'use': {
        const h = el.getAttribute('href') ?? el.getAttribute('xlink:href');
        const ref = h?.startsWith('#') ? byId.get(h.slice(1)) : undefined;
        if (!ref || useStack.has(ref)) {
          if (ref) report.add('Recursive <use> references were ignored.');
          return;
        }
        const g = createGroup('Use');
        g.transform = translate(parseLength(el.getAttribute('x')), parseLength(el.getAttribute('y')));
        g.opacity = s.opacity;
        add(g);
        const next = new Set(useStack).add(ref);
        if (ref.nodeName === 'symbol') for (const c of Array.from(ref.children)) walk(c, g.id, s, depth + 1, next);
        else walk(ref, g.id, s, depth + 1, next);
        return;
      }
      case 'path':
      case 'rect':
      case 'circle':
      case 'ellipse':
      case 'line':
      case 'polyline':
      case 'polygon': {
        let geom: PathGeometry | null = null;
        try {
          geom = elementGeometry(el);
        } catch {
          report.add(`A <${tag}> with invalid geometry was skipped.`);
          return;
        }
        if (!geom || !geom.subpaths.length) return;
        if (tag === 'line' || tag === 'polyline') s.fill = tag === 'line' ? 'none' : s.fill;
        add(shapeNode(el, s, geom, tag[0].toUpperCase() + tag.slice(1)));
        return;
      }
      case 'text': {
        const content = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
        if (!content) return;
        if (el.getElementsByTagName('tspan').length) report.add('Multi-span SVG text was imported as a single editable text object.');
        if (el.getElementsByTagName('textPath').length) report.add('SVG textPath was imported as straight text.');
        const color = parseCssColor(s.fill, s.color) ?? { r: 0, g: 0, b: 0, a: 1 };
        const style = defaultTextStyle({ fontFamily: s.fontFamily, fontSize: s.fontSize, fontWeight: s.fontWeight, fontStyle: s.fontStyle, color: { ...color, a: color.a * s.fillOpacity } });
        const tn: TextNode = createText(content, { style, paragraph: { align: s.textAnchor === 'middle' ? 'center' : s.textAnchor === 'end' ? 'right' : 'left' } });
        const x = firstLength(el.getAttribute('x')), y = firstLength(el.getAttribute('y'));
        // SVG text y is the baseline; FORMATIVE point text origin is the top of the first line
        tn.transform = translate(x, y - s.fontSize * 0.8);
        tn.opacity = s.opacity;
        add(tn);
        return;
      }
      case 'image': {
        const href = el.getAttribute('href') ?? el.getAttribute('xlink:href') ?? '';
        const m = href.match(ALLOWED_IMG);
        if (!m) return;
        const mime = `image/${m[1].toLowerCase() === 'jpg' ? 'jpeg' : m[1].toLowerCase()}`;
        let bytes: Uint8Array;
        try {
          bytes = decodeBase64(href.slice(href.indexOf(',') + 1));
        } catch {
          report.add('An embedded image could not be decoded.');
          return;
        }
        const w = parseLength(el.getAttribute('width'), width, 0), h = parseLength(el.getAttribute('height'), height, 0);
        const g = createGroup('Image placeholder');
        g.transform = translate(parseLength(el.getAttribute('x')), parseLength(el.getAttribute('y')));
        add(g);
        images.push({ nodeId: g.id, mime, bytes, width: w, height: h });
        return;
      }
      default:
        report.add(`<${tag}> elements are not supported and were skipped.`);
    }
  };
  for (const c of Array.from(svg.children)) walk(c, root.id, inherit(initialStyle(), svg), 1, new Set());
  const clean = dropInvalidNodes(nodes, root.id);
  if (clean.length < nodes.length) report.add(`${nodes.length - clean.length} element(s) had invalid or out-of-range values and were skipped.`);
  if (clean.length === 1) report.add('The SVG contained no supported drawable content.');
  return { nodes: clean, rootId: root.id, width, height, images: images.filter((im) => clean.some((n) => n.id === im.nodeId)), report: [...report] };
}

/** Last line of defence: every imported node must pass the document schema; invalid ones (and their subtrees) are removed. */
function dropInvalidNodes(nodes: SceneNode[], rootId: ID): SceneNode[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const bad = new Set<ID>();
  for (const n of nodes) if (n.id !== rootId && checkNodeSchema(n).length) bad.add(n.id);
  if (!bad.size) return nodes;
  const doomed = new Set<ID>();
  const mark = (id: ID) => {
    if (doomed.has(id)) return;
    doomed.add(id);
    const n = byId.get(id);
    if (n?.type === 'group') n.children.forEach(mark);
  };
  bad.forEach(mark);
  for (const n of nodes) if (n.type === 'group' && !doomed.has(n.id)) n.children = n.children.filter((c) => !doomed.has(c));
  return nodes.filter((n) => !doomed.has(n.id));
}

/** Geometry of a basic SVG shape element in its own coordinates. */
export function elementGeometry(el: Element): PathGeometry | null {
  const L = (a: string, d = 0) => parseLength(el.getAttribute(a), 100, d);
  switch (el.nodeName) {
    case 'path': {
      const d = el.getAttribute('d');
      return d ? parseSvgPathData(d) : null;
    }
    case 'rect': {
      const w = L('width'), h = L('height');
      if (w <= 0 || h <= 0) return null;
      const rx = el.hasAttribute('rx') ? L('rx') : L('ry');
      return { subpaths: [rectSubPath(L('x'), L('y'), w, h, rx)], fillRule: 'nonzero' };
    }
    case 'circle': {
      const r = L('r');
      return r > 0 ? { subpaths: [ellipseSubPath(L('cx'), L('cy'), r, r)], fillRule: 'nonzero' } : null;
    }
    case 'ellipse': {
      const rx = L('rx'), ry = L('ry');
      return rx > 0 && ry > 0 ? { subpaths: [ellipseSubPath(L('cx'), L('cy'), rx, ry)], fillRule: 'nonzero' } : null;
    }
    case 'line':
      return { subpaths: [{ closed: false, points: [corner(L('x1'), L('y1')), corner(L('x2'), L('y2'))] }], fillRule: 'nonzero' };
    case 'polyline':
    case 'polygon': {
      const nums = (el.getAttribute('points') ?? '').split(/[\s,]+/).filter(Boolean).map(Number);
      if (nums.some((n) => !Number.isFinite(n))) throw new Error('bad points');
      const pts = [];
      for (let i = 0; i + 1 < nums.length; i += 2) pts.push(corner(nums[i], nums[i + 1]));
      return pts.length >= 2 ? { subpaths: [{ closed: el.nodeName === 'polygon', points: pts }], fillRule: 'nonzero' } : null;
    }
  }
  return null;
}
