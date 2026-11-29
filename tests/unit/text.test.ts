import { describe, expect, it } from 'vitest';
import { layoutText, monoMeasurer, graphemes, caretAt, offsetAtPoint, isCJK } from '../../src/engine/text/layout';
import { createText, defaultTextStyle } from '../../src/core/document/factory';
import { replaceRange, applyStyle, normalizeRuns, styleAt, toFullWidth, toHalfWidth, stylesInRange } from '../../src/core/document/richText';
import { parseSvgPathData } from '../../src/core/geometry/svgPath';
import type { TextNode } from '../../src/core/document/types';

const style = defaultTextStyle({ fontSize: 10 });
const area = (text: string, width: number, extra: Partial<TextNode> = {}): TextNode => ({ ...createText(text, { style: { fontSize: 10 }, mode: 'area', boxWidth: width, boxHeight: 1000 }), ...extra });

describe('grapheme clusters', () => {
  it('keeps emoji, combining marks and CJK as single clusters', () => {
    expect(graphemes('éa').length).toBe(2);
    expect(graphemes('👍🏽中').length).toBe(2);
    expect(graphemes('繁體').length).toBe(2);
    expect(isCJK('體')).toBe(true);
    expect(isCJK('a')).toBe(false);
  });
});

describe('line breaking', () => {
  it('point text only breaks at hard newlines', () => {
    const l = layoutText(createText('hello world\nsecond', { style: { fontSize: 10 } }), monoMeasurer);
    expect(l.lines.length).toBe(2);
    expect(l.lines[1].glyphs.map((g) => g.text).join('')).toBe('second');
  });

  it('area text wraps Latin at spaces', () => {
    // each letter 5px, space 2.5px; width 40 fits "aaaa bbbb"? (20+2.5+20=42.5) no → 2 lines
    const l = layoutText(area('aaaa bbbb cccc', 40), monoMeasurer);
    expect(l.lines.map((ln) => ln.glyphs.map((g) => g.text).join('').trim())).toEqual(['aaaa', 'bbbb', 'cccc']);
  });

  it('CJK breaks between ideographs but never puts closing punctuation at line start (禁則)', () => {
    // 10px per CJK char; width 50 → 5 chars per line. 6th char is '。' which must not start a line.
    const l = layoutText(area('一二三四五。六七', 50), monoMeasurer);
    const texts = l.lines.map((ln) => ln.glyphs.map((g) => g.text).join(''));
    for (const t of texts.slice(1)) expect('、。，」』）'.includes(t[0])).toBe(false);
    expect(texts.join('')).toBe('一二三四五。六七');
  });

  it('opening brackets do not end a line', () => {
    const l = layoutText(area('一二三四「五六」', 50), monoMeasurer);
    for (const ln of l.lines) expect(ln.glyphs.at(-1)!.text).not.toBe('「');
  });

  it('mixed Chinese / English wraps sensibly and long words break as a last resort', () => {
    const l = layoutText(area('中文English混排', 40), monoMeasurer);
    expect(l.lines.length).toBeGreaterThan(1);
    const all = l.lines.map((ln) => ln.glyphs.map((g) => g.text).join('')).join('');
    expect(all).toBe('中文English混排');
    const long = layoutText(area('abcdefghijklmnop', 30), monoMeasurer);
    expect(long.lines.length).toBeGreaterThan(2);
    for (const ln of long.lines) expect(ln.width).toBeLessThanOrEqual(30 + 1e-6);
  });

  it('reports overflow for area text that does not fit', () => {
    const n = area('一二三四五六七八九十', 20, { boxHeight: 15 } as Partial<TextNode>);
    expect(layoutText(n, monoMeasurer).overflow).toBe(true);
  });
});

describe('typography', () => {
  it('tracking and horizontal scale change advances', () => {
    const base = layoutText(createText('abc', { style: { fontSize: 10 } }), monoMeasurer).bounds.width;
    const tracked = layoutText(createText('abc', { style: { fontSize: 10, tracking: 100 } }), monoMeasurer).bounds.width;
    expect(tracked).toBeCloseTo(base + 3 * 1, 6); // tracking (1/1000 em) is added after every cluster
    const scaled = layoutText(createText('abc', { style: { fontSize: 10, horizontalScale: 2 } }), monoMeasurer).bounds.width;
    expect(scaled).toBeCloseTo(base * 2, 6);
  });

  it('leading sets baseline pitch; paragraph spacing adds space', () => {
    const n = createText('a\nb\nc', { style: { fontSize: 10 }, paragraph: { leading: 30 } });
    const l = layoutText(n, monoMeasurer);
    expect(l.lines[1].baseline - l.lines[0].baseline).toBeCloseTo(30);
    const sp = layoutText(createText('a\nb', { style: { fontSize: 10 }, paragraph: { leading: 30, spaceAfter: 5, spaceBefore: 5 } }), monoMeasurer);
    expect(sp.lines[1].baseline - sp.lines[0].baseline).toBeCloseTo(40);
  });

  it('alignment center/right/justify in area text', () => {
    const c = layoutText(area('ab', 100, { paragraph: { ...createText('').paragraph, align: 'center' } }), monoMeasurer);
    expect(c.lines[0].glyphs[0].x).toBeCloseTo(45);
    const r = layoutText(area('ab', 100, { paragraph: { ...createText('').paragraph, align: 'right' } }), monoMeasurer);
    expect(r.lines[0].glyphs[0].x).toBeCloseTo(90);
    const j = layoutText(area('aa bb cc dd ee ff', 40, { paragraph: { ...createText('').paragraph, align: 'justify' } }), monoMeasurer);
    const first = j.lines[0];
    const vis = first.glyphs.filter((g) => !g.isSpace);
    const last = vis[vis.length - 1];
    expect(last.x + last.advance).toBeCloseTo(40, 4);
  });

  it('baseline shift moves glyphs', () => {
    const runs = [{ text: 'a', style }, { text: 'b', style: { ...style, baselineShift: 4 } }];
    const l = layoutText({ ...createText(''), runs }, monoMeasurer);
    expect(l.glyphs[0].y - l.glyphs[1].y).toBeCloseTo(4);
  });

  it('vertical text stacks CJK top to bottom', () => {
    const n = { ...createText('直排文字', { style: { fontSize: 10 } }), writingMode: 'vertical' as const };
    const l = layoutText(n, monoMeasurer);
    const ys = l.glyphs.map((g) => g.y);
    for (let i = 1; i < ys.length; i++) expect(ys[i]).toBeGreaterThan(ys[i - 1]);
    expect(new Set(l.glyphs.map((g) => Math.round(g.x))).size).toBe(1);
  });

  it('text on path follows the path and re-lays out when the path changes', () => {
    const n = { ...createText('abcdef', { style: { fontSize: 10 } }), mode: 'path' as const, path: parseSvgPathData('M0 0L100 0') };
    const l = layoutText(n, monoMeasurer);
    expect(l.glyphs.every((g) => Math.abs(g.rotation) < 1e-9)).toBe(true);
    const n2 = { ...n, path: parseSvgPathData('M0 0L0 100') };
    const l2 = layoutText(n2, monoMeasurer);
    expect(l2.glyphs[0].rotation).toBeCloseTo(Math.PI / 2);
    expect(l2.glyphs[3].y).toBeGreaterThan(l2.glyphs[0].y);
    const short = { ...n, path: parseSvgPathData('M0 0L12 0') };
    expect(layoutText(short, monoMeasurer).overflow).toBe(true);
  });
});

describe('caret mapping', () => {
  it('caret and click offsets agree', () => {
    const l = layoutText(createText('abc\ndef', { style: { fontSize: 10 } }), monoMeasurer);
    const c = caretAt(l, 5);
    expect(c.line).toBe(1);
    expect(c.x).toBeCloseTo(5);
    expect(offsetAtPoint(l, c.x + 0.1, (c.top + c.bottom) / 2)).toBe(5);
    expect(offsetAtPoint(l, 1000, 1)).toBe(3);
  });
});

describe('rich text runs', () => {
  const runs = [{ text: 'Hello', style }];
  it('insert/replace inherits style and merges runs', () => {
    const r = replaceRange(runs, 5, 5, ' world');
    expect(r.length).toBe(1);
    expect(r[0].text).toBe('Hello world');
    const d = replaceRange(r, 0, 6, '');
    expect(d[0].text).toBe('world');
    const empty = replaceRange(runs, 0, 5, '');
    expect(empty.length).toBe(1);
    expect(empty[0].style.fontSize).toBe(10);
  });

  it('applyStyle splits runs and styleAt reports it', () => {
    const r = applyStyle(runs, 1, 3, { fontWeight: 700 });
    expect(r.map((x) => x.text)).toEqual(['H', 'el', 'lo']);
    expect(styleAt(r, 2).fontWeight).toBe(700);
    expect(styleAt(r, 1).fontWeight).toBe(400);
    expect(stylesInRange(r, 0, 5).length).toBe(3);
    const back = applyStyle(r, 1, 3, { fontWeight: 400 });
    expect(normalizeRuns(back).length).toBe(1);
  });

  it('full/half width conversion', () => {
    expect(toFullWidth('AB 1!')).toBe('ＡＢ　１！');
    expect(toHalfWidth('ＡＢ　１！')).toBe('AB 1!');
  });
});
