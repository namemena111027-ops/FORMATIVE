import type { ParagraphStyle, TextNode, TextRun, TextStyle } from '../../core/document/types';
import type { PathGeometry } from '../../core/geometry/path';
import { pointAtLength, subPathLength } from '../../core/geometry/path';
import type { Rect } from '../../core/geometry/rect';
import type { OTFace, ShapedGlyph } from './opentype';

/**
 * Text layout engine (§10, §44). Independent of the DOM: a `Measurer`
 * provides advance widths (Canvas measureText in the browser, a fixed-width
 * metric in tests), so layout is deterministic and testable.
 */

export interface Measurer {
  /** advance width of `text` set in `font` at 1× horizontal scale */
  width(text: string, style: TextStyle, autoKerning: boolean): number;
  /** ascent/descent as fractions of font size */
  metrics(style: TextStyle): { ascent: number; descent: number };
  /**
   * The font file a style is drawn with, when it can be read (bundled or
   * imported fonts): runs with OpenType features are shaped with it. Null
   * while it loads or when the browser draws the style with another font.
   */
  face?(style: TextStyle): OTFace | null;
  /** changes when fonts finish loading: layouts made before are stale */
  readonly epoch?: number;
}

/** glyphs of a cluster shaped with OpenType features, drawn as outlines */
export interface ShapedCluster {
  face: OTFace;
  /** glyph ids with their pen offsets from the cluster origin (before horizontal scale) */
  glyphs: Array<{ id: number; x: number }>;
}

export interface Glyph {
  text: string;
  /** offset of this cluster in the plain text (UTF-16 code units) */
  start: number;
  end: number;
  runIndex: number;
  style: TextStyle;
  /** pen position of the baseline-left of the cluster (local coords) */
  x: number;
  y: number;
  advance: number;
  /** rotation in radians (path text, vertical Latin) */
  rotation: number;
  /** vertical text: upright CJK cluster centred in the column */
  vertical: boolean;
  isSpace: boolean;
  /** OpenType features applied: draw these glyphs instead of `text` */
  ot?: ShapedCluster;
}

export interface Line {
  glyphs: Glyph[];
  start: number;
  end: number;
  baseline: number;
  top: number;
  height: number;
  ascent: number;
  descent: number;
  width: number;
  x: number;
  /** ended by an explicit newline */
  hard: boolean;
}

export interface TextLayout {
  lines: Line[];
  glyphs: Glyph[];
  bounds: Rect;
  /** area text: content that does not fit in the box */
  overflow: boolean;
  plain: string;
}

export function plainText(runs: TextRun[]): string {
  return runs.map((r) => r.text).join('');
}

const segmenter: { segment(s: string): Iterable<{ segment: string; index: number }> } | null =
  typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? new (Intl as unknown as { Segmenter: new (l: string, o: object) => { segment(s: string): Iterable<{ segment: string; index: number }> } }).Segmenter('zh-Hant', { granularity: 'grapheme' })
    : null;

/** Grapheme clusters (user-perceived characters) with their offsets. */
export function graphemes(s: string): Array<{ text: string; index: number }> {
  if (segmenter) return Array.from(segmenter.segment(s), (x) => ({ text: x.segment, index: x.index }));
  const out: Array<{ text: string; index: number }> = [];
  let i = 0;
  for (const ch of s) {
    // fallback: attach combining marks to the previous cluster
    if (out.length && /\p{M}/u.test(ch)) out[out.length - 1].text += ch;
    else out.push({ text: ch, index: i });
    i += ch.length;
  }
  return out;
}

const CJK_RE = /[\u2E80-\u2FFF\u3000-\u303F\u3040-\u30FF\u3100-\u312F\u3190-\u31FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFFEF]|[\u{20000}-\u{2FA1F}]/u;
export const isCJK = (c: string): boolean => CJK_RE.test(c);
/** Characters that must not start a line (行頭禁則). */
export const NO_LINE_START = new Set([...'、。，．・：；？！ー」』）〕］｝〉》】〙〗〟’”…‥ゝゞヽヾ々〻ぁぃぅぇぉっゃゅょゎゕゖァィゥェォッャュョヮヵヶ,.!?;:)]}%‰']);
/** Characters that must not end a line (行尾禁則). */
export const NO_LINE_END = new Set([...'「『（〔［｛〈《【〘〖〝‘“([{$£¥€']);
const isSpaceChar = (c: string) => c === ' ' || c === '　' || c === '\t';
/** Full-width (全形) characters are treated as one em wide in vertical layout. */
export const isFullWidth = (c: string): boolean => /[\u3000-\u303F\uFF01-\uFF60\uFFE0-\uFFE6]/.test(c) || isCJK(c);

interface Cluster {
  text: string;
  start: number;
  end: number;
  runIndex: number;
  style: TextStyle;
  advance: number;
  /** can break after this cluster */
  breakAfter: boolean;
  isSpace: boolean;
  hard: boolean;
  ot?: ShapedCluster;
}


/**
 * Character panel options, with Illustrator's default sizes (Document Setup ▸
 * Type): superscript and subscript are 58.3 % of the size, raised or lowered
 * by 33.3 % of the size; small caps are capitals at 70 %.
 */
export const SCRIPT_SIZE = 0.583;
export const SCRIPT_POSITION = 0.333;
export const SMALL_CAPS_SIZE = 0.7;

/** the style a run's characters are drawn with: superscript / subscript applied */
export function drawnStyle(s: TextStyle): TextStyle {
  if (!s.position) return s;
  const up = s.position === 'superscript' ? 1 : -1;
  return { ...s, fontSize: s.fontSize * SCRIPT_SIZE, baselineShift: s.baselineShift + up * s.fontSize * SCRIPT_POSITION };
}

/**
 * What each character of a run shows: All Caps shows capitals; Small Caps
 * shows lower-case letters as smaller capitals. The text keeps its case, so
 * offsets, editing and search work on the typed text.
 */
function shownCharacters(run: TextRun, gs: Array<{ text: string }>): Array<{ text: string; style: TextStyle }> {
  const base = drawnStyle(run.style);
  const caps = run.style.caps;
  if (!caps) return gs.map((g) => ({ text: g.text, style: base }));
  const small = caps === 'smallCaps' ? { ...base, fontSize: base.fontSize * SMALL_CAPS_SIZE } : base;
  return gs.map((g) => {
    const up = g.text.toUpperCase();
    return { text: up, style: up === g.text ? base : small };
  });
}

/** Build clusters with advances (prefix-measured within same-style words so font kerning applies). */
function buildClusters(runs: TextRun[], para: ParagraphStyle, m: Measurer): Cluster[] {
  const clusters: Cluster[] = [];
  let offset = 0;
  runs.forEach((run, runIndex) => {
    const gs = graphemes(run.text);
    const shown = shownCharacters(run, gs);
    // split run into "words" for prefix measurement
    let wordStart = 0;
    const flushWord = (endIdx: number) => {
      if (endIdx <= wordStart) return;
      const word = gs.slice(wordStart, endIdx);
      const s = shown[wordStart].style;
      const extra = ((s.tracking + s.kerning) / 1000) * s.fontSize;
      if (s.features?.length && shapeWord(word, wordStart, s, extra)) {
        wordStart = endIdx;
        return;
      }
      let prev = 0;
      let acc = '';
      word.forEach((g, k) => {
        const text = shown[wordStart + k].text;
        acc += text;
        const w = para.autoKerning && word.length <= 48 ? m.width(acc, s, true) : prev + m.width(text, s, false);
        const adv = (w - prev) * s.horizontalScale + extra;
        prev = w;
        clusters.push({
          text, start: offset + g.index, end: offset + g.index + g.text.length, runIndex, style: s, advance: adv,
          breakAfter: false, isSpace: isSpaceChar(g.text), hard: g.text === '\n',
        });
      });
      wordStart = endIdx;
    };
    /**
     * OpenType features: the word's glyphs come from the font's substitution
     * tables. Glyphs that came from the same characters form one cluster (a
     * ligature covers all its characters). False when the font file cannot
     * be read or lacks a character: the word is set as usual.
     */
    const shapeWord = (word: Array<{ text: string; index: number }>, from: number, s: TextStyle, extra: number): boolean => {
      const face = m.face?.(s);
      if (!face || word.some((g) => g.text === '\n' || isSpaceChar(g.text))) return false;
      const parts = word.map((_, k) => shown[from + k].text);
      const owner: number[] = [];
      parts.forEach((p, k) => {
        for (let u = 0; u < p.length; u++) owner.push(k);
      });
      const out = face.shape(parts.join(''), s.features!, para.autoKerning);
      if (!out?.length) return false;
      const groups: Array<{ k: number; glyphs: ShapedGlyph[] }> = [];
      for (const g of out) {
        const k = owner[g.cluster] ?? 0;
        const last = groups[groups.length - 1];
        if (last && k <= last.k) last.glyphs.push(g);
        else groups.push({ k, glyphs: [g] });
      }
      groups[0].k = 0;
      const unit = s.fontSize / face.upm;
      groups.forEach((grp, j) => {
        const kEnd = j + 1 < groups.length ? groups[j + 1].k : word.length;
        let x = 0;
        const glyphs = grp.glyphs.map((g) => {
          const o = { id: g.id, x };
          x += g.advance * unit;
          return o;
        });
        const a = word[grp.k], b = word[kEnd - 1];
        clusters.push({
          text: parts.slice(grp.k, kEnd).join(''), start: offset + a.index, end: offset + b.index + b.text.length, runIndex, style: s,
          advance: x * s.horizontalScale + extra, breakAfter: false, isSpace: false, hard: false, ot: { face, glyphs },
        });
      });
      return true;
    };
    gs.forEach((g, i) => {
      // a word is measured in one style: small caps split it where the size changes
      if (i > 0 && shown[i].style !== shown[i - 1].style) flushWord(i);
      if (g.text === '\n' || isSpaceChar(g.text) || isCJK(g.text)) {
        flushWord(i);
        flushWord(i + 1);
      }
    });
    flushWord(gs.length);
    offset += run.text.length;
  });
  for (const c of clusters) if (c.hard) c.advance = 0;
  // break opportunities (UAX #14 subset + CJK kinsoku)
  for (let i = 0; i < clusters.length - 1; i++) {
    const a = clusters[i], b = clusters[i + 1];
    let ok = a.isSpace || a.text === '-' || a.text === '—' || isCJK(a.text) || isCJK(b.text);
    if (b.isSpace) ok = false;
    if (para.cjkLineBreak) {
      if (NO_LINE_START.has(b.text)) ok = false;
      if (NO_LINE_END.has(a.text)) ok = false;
    }
    a.breakAfter = ok;
  }
  return clusters;
}

function lineMetrics(cl: Cluster[], m: Measurer, fallback: TextStyle) {
  let asc = 0, desc = 0, maxSize = 0;
  const list = cl.length ? cl : [{ style: fallback } as Cluster];
  for (const c of list) {
    const mt = m.metrics(c.style);
    // a raised character (positive shift) reaches higher above the baseline, a lowered one further below
    asc = Math.max(asc, mt.ascent * c.style.fontSize * c.style.verticalScale + c.style.baselineShift);
    desc = Math.max(desc, mt.descent * c.style.fontSize * c.style.verticalScale - c.style.baselineShift);
    maxSize = Math.max(maxSize, c.style.fontSize * c.style.verticalScale);
  }
  return { asc, desc, maxSize };
}

/** Lay out horizontal point/area text. */
export function layoutText(node: Pick<TextNode, 'runs' | 'paragraph' | 'mode' | 'boxWidth' | 'boxHeight' | 'writingMode' | 'path' | 'pathStartOffset'>, m: Measurer): TextLayout {
  if (node.mode === 'path' && node.path) return layoutOnPath(node, m);
  if (node.writingMode === 'vertical') return layoutVertical(node, m);
  const para = node.paragraph;
  const clusters = buildClusters(node.runs, para, m);
  const fallback = node.runs[node.runs.length - 1]?.style ?? node.runs[0]?.style;
  const area = node.mode === 'area';
  const maxWidth = area ? Math.max(1, node.boxWidth - para.indentLeft - para.indentRight) : Infinity;
  // split into paragraphs by hard breaks, then greedy-fill each
  const rawLines: Array<{ cl: Cluster[]; hard: boolean; first: boolean; paraEnd: boolean }> = [];
  let para0: Cluster[] = [];
  const paragraphs: Cluster[][] = [];
  for (const c of clusters) {
    para0.push(c);
    if (c.hard) {
      paragraphs.push(para0);
      para0 = [];
    }
  }
  paragraphs.push(para0);
  for (const p of paragraphs) {
    let line: Cluster[] = [];
    let width = 0;
    let lastBreak = -1;
    let first = true;
    const indent = () => (first ? para.indentFirst : 0);
    for (let i = 0; i < p.length; i++) {
      const c = p[i];
      line.push(c);
      if (c.hard) break;
      width += c.advance;
      const limit = maxWidth - indent();
      const trailingSpace = c.isSpace;
      if (width > limit + 1e-6 && !trailingSpace && line.length > 1) {
        let cut: number;
        if (lastBreak >= 0) cut = lastBreak + 1;
        else cut = line.length - 1; // emergency break inside a long word
        // kinsoku: pull a forbidden line-start char back onto the line (ぶら下げ-like)
        const rest = line.slice(cut);
        const head = line.slice(0, cut);
        rawLines.push({ cl: head, hard: false, first, paraEnd: false });
        first = false;
        line = rest;
        width = rest.reduce((s, x) => s + x.advance, 0);
        lastBreak = -1;
        for (let k = 0; k < line.length - 1; k++) if (line[k].breakAfter) lastBreak = k;
        continue;
      }
      if (c.breakAfter) lastBreak = line.length - 1;
    }
    const hard = line.length > 0 && line[line.length - 1].hard;
    rawLines.push({ cl: line, hard, first, paraEnd: true });
  }
  // vertical placement: baselines are fixed up below once pitches are known
  const lines: Line[] = [];
  let overflow = false;
  rawLines.forEach((rl) => {
    const { asc, desc, maxSize } = lineMetrics(rl.cl.filter((c) => !c.hard), m, fallback);
    const pitch = para.leading > 0 ? para.leading : maxSize * 1.2;
    const baseline = asc;
    const top = baseline - asc;
    const visible = rl.cl.filter((c) => !c.hard);
    // trailing spaces do not count toward alignment width
    let end = visible.length;
    while (end > 0 && visible[end - 1].isSpace) end--;
    const contentWidth = visible.slice(0, end).reduce((s, c) => s + c.advance, 0);
    const indent = (rl.first ? para.indentFirst : 0) + para.indentLeft;
    const avail = area ? node.boxWidth - para.indentLeft - para.indentRight - (rl.first ? para.indentFirst : 0) : contentWidth;
    let x = indent;
    let extraPerGap = 0;
    const gapCount = visible.slice(0, Math.max(0, end - 1)).filter((c) => c.breakAfter || c.isSpace).length;
    if (area) {
      if (para.align === 'center') x += (avail - contentWidth) / 2;
      else if (para.align === 'right') x += avail - contentWidth;
      else if (para.align === 'justify' && !rl.paraEnd && end > 1) extraPerGap = (avail - contentWidth) / (gapCount || end - 1);
    } else {
      // point text: alignment is relative to the anchor point
      if (para.align === 'center') x -= contentWidth / 2;
      else if (para.align === 'right') x -= contentWidth;
    }
    const glyphs: Glyph[] = [];
    for (let i = 0; i < rl.cl.length; i++) {
      const c = rl.cl[i];
      glyphs.push({
        text: c.text, start: c.start, end: c.end, runIndex: c.runIndex, style: c.style, x, y: baseline - c.style.baselineShift,
        advance: c.advance, rotation: 0, vertical: false, isSpace: c.isSpace, ot: c.ot,
      });
      x += c.advance;
      if (extraPerGap && i < end - 1 && (gapCount === 0 || c.breakAfter || c.isSpace)) x += extraPerGap;
    }
    const startOff = rl.cl.length ? rl.cl[0].start : clusters.length ? clusters[clusters.length - 1].end : 0;
    const endOff = rl.cl.length ? rl.cl[rl.cl.length - 1].end : startOff;
    lines.push({ glyphs, start: startOff, end: endOff, baseline, top, height: pitch, ascent: asc, descent: desc, width: contentWidth, x: glyphs[0]?.x ?? indent, hard: rl.hard });
  });
  // fix baselines so each line advances by its pitch from the previous baseline
  for (let i = 1; i < lines.length; i++) {
    const prev = lines[i - 1];
    const ln = lines[i];
    const extra = rawLines[i].first ? para.spaceBefore + (rawLines[i - 1].paraEnd ? para.spaceAfter : 0) : 0;
    const nb = prev.baseline + ln.height + extra;
    const d = nb - ln.baseline;
    ln.baseline = nb;
    ln.top += d;
    for (const g of ln.glyphs) g.y += d;
  }
  if (area) overflow = lines.some((l) => l.baseline + l.descent > node.boxHeight + 0.5);
  const all = lines.flatMap((l) => l.glyphs);
  let minX = Infinity, maxX = -Infinity;
  for (const l of lines) {
    const gl = l.glyphs.filter((g) => !g.isSpace && g.text !== '\n');
    if (!gl.length) continue;
    minX = Math.min(minX, gl[0].x);
    const last = gl[gl.length - 1];
    maxX = Math.max(maxX, last.x + last.advance);
  }
  if (!Number.isFinite(minX)) {
    minX = 0;
    maxX = 0;
  }
  const top = lines.length ? lines[0].top : 0;
  const bottom = lines.length ? lines[lines.length - 1].baseline + lines[lines.length - 1].descent : 0;
  const bounds: Rect = area ? { x: 0, y: 0, width: node.boxWidth, height: node.boxHeight } : { x: minX, y: top, width: maxX - minX, height: bottom - top };
  return { lines, glyphs: all, bounds, overflow, plain: plainText(node.runs) };
}

/** Vertical (縱排) layout: columns run top→bottom, right→left; CJK upright, Latin rotated 90°. */
function layoutVertical(node: Pick<TextNode, 'runs' | 'paragraph' | 'mode' | 'boxWidth' | 'boxHeight'>, m: Measurer): TextLayout {
  const para = node.paragraph;
  const clusters = buildClusters(node.runs, para, m);
  const area = node.mode === 'area';
  const maxH = area ? node.boxHeight : Infinity;
  const columns: Cluster[][] = [[]];
  let h = 0;
  for (const c of clusters) {
    if (c.hard) {
      columns[columns.length - 1].push(c);
      columns.push([]);
      h = 0;
      continue;
    }
    const adv = isFullWidth(c.text) ? c.style.fontSize : c.advance;
    if (h + adv > maxH && columns[columns.length - 1].length && !(para.cjkLineBreak && NO_LINE_START.has(c.text))) {
      columns.push([]);
      h = 0;
    }
    columns[columns.length - 1].push(c);
    h += adv + ((c.style.tracking / 1000) * c.style.fontSize);
  }
  const lines: Line[] = [];
  const maxSize = Math.max(...clusters.map((c) => c.style.fontSize), node.runs[0]?.style.fontSize ?? 12);
  const pitch = para.leading > 0 ? para.leading : maxSize * 1.2;
  const startX = area ? node.boxWidth - pitch / 2 : 0;
  columns.forEach((col, ci) => {
    const cx = startX - ci * pitch;
    let y = 0;
    const glyphs: Glyph[] = [];
    for (const c of col) {
      const full = isFullWidth(c.text);
      const adv = c.hard ? 0 : full ? c.style.fontSize : c.advance;
      glyphs.push({
        text: c.text, start: c.start, end: c.end, runIndex: c.runIndex, style: c.style,
        x: full ? cx - c.advance / 2 : cx - (c.style.fontSize * 0.35),
        y: full ? y + c.style.fontSize * 0.88 : y,
        // upright CJK is centred from its measured width: drawn as text; rotated Latin keeps its shaped glyphs
        advance: adv, rotation: full ? 0 : Math.PI / 2, vertical: true, isSpace: c.isSpace, ot: full ? undefined : c.ot,
      });
      y += adv + (c.hard ? 0 : (c.style.tracking / 1000) * c.style.fontSize);
    }
    lines.push({
      glyphs, start: col[0]?.start ?? 0, end: col[col.length - 1]?.end ?? 0, baseline: cx, top: 0, height: pitch,
      ascent: maxSize / 2, descent: maxSize / 2, width: y, x: cx, hard: !!col[col.length - 1]?.hard,
    });
  });
  const minX = startX - (columns.length - 1) * pitch - pitch / 2;
  const maxY = Math.max(0, ...lines.map((l) => l.width));
  const bounds: Rect = area ? { x: 0, y: 0, width: node.boxWidth, height: node.boxHeight } : { x: minX, y: 0, width: startX + pitch / 2 - minX, height: maxY };
  return { lines, glyphs: lines.flatMap((l) => l.glyphs), bounds, overflow: area && minX < -0.5, plain: plainText(node.runs) };
}

/** Text on a path: clusters follow arc length; rotation from the tangent. Re-runs whenever the path changes. */
function layoutOnPath(node: Pick<TextNode, 'runs' | 'paragraph' | 'path' | 'pathStartOffset'>, m: Measurer): TextLayout {
  const path = node.path as PathGeometry;
  const sp = path.subpaths[0];
  const clusters = buildClusters(node.runs, node.paragraph, m).filter((c) => !c.hard);
  const total = sp ? subPathLength(sp) : 0;
  const content = clusters.reduce((s, c) => s + c.advance, 0);
  let s = node.pathStartOffset;
  if (node.paragraph.align === 'center') s += (total - content) / 2;
  else if (node.paragraph.align === 'right') s += total - content;
  const glyphs: Glyph[] = [];
  let overflow = false;
  for (const c of clusters) {
    const mid = s + c.advance / 2;
    if (mid > total + 1e-6 || mid < 0 || !sp) {
      overflow = true;
      s += c.advance;
      continue;
    }
    const at = pointAtLength(sp, mid)!;
    const ang = Math.atan2(at.tangent.y, at.tangent.x);
    // pen position: back off half an advance along the tangent, shift along the normal by baseline shift
    const nx = -at.tangent.y, ny = at.tangent.x;
    glyphs.push({
      text: c.text, start: c.start, end: c.end, runIndex: c.runIndex, style: c.style,
      x: at.point.x - (at.tangent.x * c.advance) / 2 - nx * c.style.baselineShift,
      y: at.point.y - (at.tangent.y * c.advance) / 2 - ny * c.style.baselineShift,
      advance: c.advance, rotation: ang, vertical: false, isSpace: c.isSpace, ot: c.ot,
    });
    s += c.advance;
  }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const g of glyphs) {
    const fs = g.style.fontSize;
    minX = Math.min(minX, g.x - fs);
    minY = Math.min(minY, g.y - fs);
    maxX = Math.max(maxX, g.x + fs);
    maxY = Math.max(maxY, g.y + fs);
  }
  const bounds = glyphs.length ? { x: minX, y: minY, width: maxX - minX, height: maxY - minY } : { x: 0, y: 0, width: 0, height: 0 };
  const line: Line = { glyphs, start: 0, end: plainText(node.runs).length, baseline: 0, top: 0, height: 0, ascent: 0, descent: 0, width: content, x: 0, hard: false };
  return { lines: [line], glyphs, bounds, overflow, plain: plainText(node.runs) };
}

/** Caret geometry for a text offset (local coordinates). */
export function caretAt(layout: TextLayout, offset: number): { x: number; top: number; bottom: number; line: number } {
  for (let li = 0; li < layout.lines.length; li++) {
    const l = layout.lines[li];
    const isLast = li === layout.lines.length - 1;
    for (const g of l.glyphs) {
      if (offset <= g.start && g.text !== '\n') return { x: g.x, top: l.top, bottom: l.baseline + l.descent, line: li };
      // inside a ligature (one cluster for several characters): in proportion along it
      if (g.ot && offset < g.end && !g.rotation) return { x: g.x + (g.advance * (offset - g.start)) / (g.end - g.start), top: l.top, bottom: l.baseline + l.descent, line: li };
      if (g.text === '\n' && offset <= g.start) return { x: g.x, top: l.top, bottom: l.baseline + l.descent, line: li };
    }
    if (offset <= l.end || isLast) {
      const vis = l.glyphs.filter((g) => g.text !== '\n');
      const last = vis[vis.length - 1];
      const nextStartsHere = li + 1 < layout.lines.length && offset >= layout.lines[li + 1].start && !l.hard;
      if (!nextStartsHere || isLast) return { x: last ? last.x + last.advance : l.x, top: l.top, bottom: l.baseline + l.descent, line: li };
    }
  }
  return { x: 0, top: 0, bottom: 0, line: 0 };
}

/** Text offset nearest to a local point (for click-to-place-caret). */
export function offsetAtPoint(layout: TextLayout, x: number, y: number): number {
  if (!layout.lines.length) return 0;
  let li = layout.lines.findIndex((l) => y < l.baseline + l.descent);
  if (li < 0) li = layout.lines.length - 1;
  const l = layout.lines[li];
  for (const g of l.glyphs) {
    if (g.text === '\n') return g.start;
    if (x < g.x + g.advance / 2) return g.start;
  }
  const vis = l.glyphs.filter((g) => g.text !== '\n');
  return vis.length ? vis[vis.length - 1].end : l.start;
}

/** Character offset at visual line `line`, horizontally nearest to x (Up/Down caret movement). */
export function offsetOnLine(layout: TextLayout, line: number, x: number): number {
  const l = layout.lines[Math.max(0, Math.min(layout.lines.length - 1, line))];
  if (!l) return 0;
  return offsetAtPoint(layout, x, l.baseline);
}

/** Simple fixed-advance measurer for tests / headless use: CJK = 1em, other = 0.5em, space = 0.25em. */
export const monoMeasurer: Measurer = {
  width: (t, s) => {
    let w = 0;
    for (const g of graphemes(t)) w += (isFullWidth(g.text) ? 1 : g.text === ' ' ? 0.25 : 0.5) * s.fontSize;
    return w;
  },
  metrics: () => ({ ascent: 0.8, descent: 0.2 }),
};
