/**
 * OpenType features (format v10; takeover §11.2): GSUB shaping with the real
 * bundled Inter file and with a test font of known glyphs, the work limits
 * for hostile fonts, layout, editing, SVG export, and which font file a
 * style is drawn with.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import opentype from 'opentype.js';
import type { Font } from 'opentype.js';
import { OTFace } from '../../src/engine/text/opentype';
import { FontFiles } from '../../src/engine/text/fontFiles';
import { caretAt, layoutText, monoMeasurer, type Measurer } from '../../src/engine/text/layout';
import { createDocument, createText } from '../../src/core/document/factory';
import { insertNode } from '../../src/core/document/tree';
import { normalizeRuns } from '../../src/core/document/richText';
import { checkDocumentSchema } from '../../src/core/serialization/schema';
import { migrate } from '../../src/core/serialization/migrations';
import { exportSvg } from '../../src/engine/render/svgExport';
import { RasterStore } from '../../src/engine/raster/surface';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { toggleOTFeature, setOTFigure, setOTPosition, otFigure, otPosition, beginTextEdit, setTextSelection } from '../../src/app/ops/text';
import type { TextNode, TextRun, TextStyle } from '../../src/core/document/types';
import { buildTestFont, G, TEST_FAMILY } from '../helpers/otTestFont';

const parse = (b: ArrayBuffer): Font => opentype.parse(b);
const fileBuffer = (p: string) => {
  const b = readFileSync(p);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};
const inter = new OTFace('inter', parse(fileBuffer('node_modules/@fontsource/inter/files/inter-latin-400-normal.woff')));
const testFace = new OTFace('test', parse(buildTestFont()));
const names = (face: OTFace, text: string, f: string[]) => face.shape(text, f, false)?.map((g) => face.font.glyphs.get(g.id)?.name);

describe('GSUB shaping', () => {
  it('bundled Inter: Fractions (class-based chained contexts) make numerator, fraction slash and denominator', () => {
    expect([...inter.features()].sort()).toEqual(expect.arrayContaining(['calt', 'frac', 'numr', 'dnom', 'tnum', 'pnum']));
    expect(names(inter, '1/2', [])).toEqual(['one', 'slash', 'two']);
    expect(names(inter, '1/2', ['frac'])).toEqual(['one.numr', 'fraction', 'two.dnom']);
    // only digits around the slash: the words stay as they are
    expect(names(inter, '21/32 and', ['frac'])).toEqual(['two.numr', 'one.numr', 'fraction', 'three.dnom', 'two.dnom', 'space', 'a', 'n', 'd']);
    expect(inter.shape('1/2', ['frac'], false)!.map((g) => g.cluster)).toEqual([0, 1, 2]);
  });

  it('bundled Inter: Tabular figures have one width; contextual alternates join -> into an arrow', () => {
    const tab = inter.shape('1478', ['tnum'], false)!;
    expect(new Set(tab.map((g) => g.advance)).size).toBe(1);
    expect(new Set(inter.shape('1478', [], false)!.map((g) => g.advance)).size).toBeGreaterThan(1);
    expect(names(inter, '->', ['calt'])).toEqual(['arrowright']);
  });

  it('a character the font lacks: no shaping (the browser falls back to another font for it)', () => {
    expect(inter.shape('a中', ['frac'], false)).toBeNull();
  });

  it('test font: standard and discretionary ligatures, stylistic alternates, a stylistic set, ordinals; off by default', () => {
    expect(names(testFace, 'fia', [])).toEqual(['f', 'i', 'a']);
    expect(names(testFace, 'fia', ['liga'])).toEqual(['f_i', 'a']);
    expect(testFace.shape('fia', ['liga'], false)!.map((g) => [g.cluster, g.advance])).toEqual([[0, 500], [2, 500]]);
    expect(names(testFace, 'Tha', ['liga'])).toEqual(['T', 'h', 'a']);
    expect(names(testFace, 'Tha', ['dlig'])).toEqual(['T_h', 'a']);
    expect(names(testFace, 'a', ['salt'])).toEqual(['a.salt']);
    expect(names(testFace, 'a', ['ss02'])).toEqual(['a.ss02']);
    expect(names(testFace, 'o', ['ordn'])).toEqual(['o.ordn']);
    expect([...testFace.features()].sort()).toEqual(['dlig', 'liga', 'ordn', 'salt', 'ss02']);
  });

  it('hostile fonts: a lookup that calls itself, or one that multiplies glyphs, stops within the limits', () => {
    // a parsed font object with a crafted GSUB: lookup 0 is a context rule applying lookup 0 again at the same glyph,
    // lookup 1 replaces a glyph with 50 glyphs (and is applied by lookup 0 too)
    const cov = { format: 1 as const, glyphs: [1] };
    const gsub = {
      scripts: [{ tag: 'latn', script: { defaultLangSys: { reqFeatureIndex: 0xffff, featureIndexes: [0] } } }],
      features: [{ tag: 'liga', feature: { lookupListIndexes: [0, 1] } }],
      lookups: [
        { lookupType: 5, lookupFlag: 0, subtables: [{ substFormat: 3, coverages: [cov], lookupRecords: [{ sequenceIndex: 0, lookupListIndex: 0 }, { sequenceIndex: 0, lookupListIndex: 1 }] }] },
        { lookupType: 2, lookupFlag: 0, subtables: [{ substFormat: 1, coverage: cov, sequences: [Array(50).fill(1)] }] },
      ],
    };
    const fake = {
      unitsPerEm: 1000, tables: { gsub }, charToGlyphIndex: () => 1, getKerningValue: () => 0,
      glyphs: { length: 2, get: () => ({ index: 1, advanceWidth: 500, getPath: () => ({ commands: [], toPathData: () => '' }) }) },
    } as unknown as Font;
    const face = new OTFace('hostile', fake);
    const t0 = performance.now();
    const out = face.shape('a'.repeat(200), ['liga'], false);
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(out === null || out.length <= 200 * 8 + 64).toBe(true);
  });
});

const style = (p: Partial<TextStyle> = {}): TextStyle => ({ ...createText('x', { style: { fontSize: 100 } }).runs[0].style, fontFamily: TEST_FAMILY, ...p });
const textNode = (runs: TextRun[]): TextNode => ({ ...createText(''), runs });
const withFace: Measurer = { ...monoMeasurer, face: (s) => (s.fontFamily.startsWith(TEST_FAMILY) ? testFace : null), epoch: 0 };

describe('layout with OpenType features', () => {
  it('a ligature is one cluster covering both characters, drawn with the font glyph; widths come from the font', () => {
    const l = layoutText(textNode([{ text: 'fia', style: style({ features: ['liga'] }) }]), withFace);
    expect(l.glyphs.map((g) => [g.text, g.start, g.end, g.ot?.glyphs.map((x) => x.id)])).toEqual([['fi', 0, 2, [G.f_i]], ['a', 2, 3, [G.a]]]);
    expect(l.glyphs.map((g) => g.advance)).toEqual([50, 50]); // 500 / 1000 × 100
    expect(l.plain).toBe('fia');
    // the caret inside the ligature sits in proportion along it
    expect(caretAt(l, 1).x).toBeCloseTo(25);
    expect(caretAt(l, 2).x).toBeCloseTo(50);
  });

  it('no readable font file (or no features): set as before, without glyph ids', () => {
    const plain = layoutText(textNode([{ text: 'fia', style: style() }]), withFace);
    expect(plain.glyphs.every((g) => !g.ot)).toBe(true);
    const unread = layoutText(textNode([{ text: 'fia', style: style({ features: ['liga'] }) }]), monoMeasurer);
    expect(unread.glyphs.map((g) => g.text)).toEqual(['f', 'i', 'a']);
    expect(unread.glyphs.every((g) => !g.ot)).toBe(true);
  });

  it('tracking is added per cluster; All Caps shapes the capitals; spaces are not shaped', () => {
    const l = layoutText(textNode([{ text: 'fi a', style: style({ features: ['liga'], tracking: 100 }) }]), withFace);
    expect(l.glyphs.map((g) => g.text)).toEqual(['fi', ' ', 'a']);
    expect(l.glyphs[0].advance).toBeCloseTo(50 + 10);
    expect(l.glyphs[1].ot).toBeUndefined();
    // the test font has no capitals: All Caps text falls back to normal setting
    const caps = layoutText(textNode([{ text: 'fi', style: style({ features: ['liga'], caps: 'allCaps' }) }]), withFace);
    expect(caps.glyphs.every((g) => !g.ot)).toBe(true);
  });
});

describe('OpenType panel editing', () => {
  function scene(text: string) {
    const t = textNode([{ text, style: style() }]);
    const doc = insertNode(createDocument({ width: 400, height: 300 }), t);
    const e = new EditorEngine();
    const s = e.openDocument(doc, new RenderResources(monoMeasurer));
    s.setSelection([t.id]);
    return { e, s, node: () => s.doc.nodes[t.id] as TextNode };
  }

  it('toggles a feature on the selected characters; Figure and Position choices replace each other; one undo step each', () => {
    const { e, s, node } = scene('fi 1/2');
    toggleOTFeature(e, 'liga');
    expect(node().runs[0].style.features).toEqual(['liga']);
    beginTextEdit(e, node().id);
    setTextSelection(e, 3, 6);
    toggleOTFeature(e, 'frac');
    expect(node().runs.map((r) => [r.text, r.style.features])).toEqual([['fi ', ['liga']], ['1/2', ['frac', 'liga']]]);
    setOTFigure(e, 'tabularOldstyle');
    expect(otFigure(node().runs[1].style)).toBe('tabularOldstyle');
    setOTFigure(e, 'proportionalLining');
    expect(node().runs[1].style.features).toEqual(['frac', 'liga', 'lnum', 'pnum']);
    setOTPosition(e, 'numerator');
    setOTPosition(e, 'superior');
    expect(otPosition(node().runs[1].style)).toBe('superior');
    expect(node().runs[1].style.features).not.toContain('numr');
    s.undo();
    expect(otPosition(node().runs[1].style)).toBe('numerator');
    toggleOTFeature(e, 'frac'); // on in the selection: off
    expect(node().runs[1].style.features).not.toContain('frac');
  });

  it('runs that differ only in features stay separate; switching the last one off leaves no key', () => {
    const runs = normalizeRuns([{ text: 'a', style: style({ features: ['liga'] }) }, { text: 'b', style: style() }, { text: 'c', style: style({ features: [] }) }]);
    expect(runs.map((r) => r.text)).toEqual(['a', 'bc']);
    expect('features' in runs[1].style).toBe(false);
    expect(normalizeRuns([{ text: 'x', style: style({ features: ['salt', 'liga', 'liga'] }) }])[0].style.features).toEqual(['liga', 'salt']);
  });
});

describe('export and font files', () => {
  it('SVG export writes shaped clusters as outlines (with the text as their label) and the rest as text', async () => {
    const t = textNode([{ text: 'fi ao', style: style({ features: ['liga'] }) }]);
    const doc = insertNode(createDocument({ width: 400, height: 300 }), t);
    const r = await exportSvg(doc, { measurer: withFace, rasters: new RasterStore(), assetBytes: () => undefined }, { region: { x: 0, y: 0, width: 400, height: 300 }, backgrounds: false, adjustments: 'omit' });
    expect(r.svg).toContain('aria-label="fi"');
    expect((r.svg.match(/<path /g) ?? []).length).toBe(3); // fi, a, o
    expect(r.svg).not.toContain('<text');
    expect(r.report.join(' ')).toMatch(/OpenType features/);
  });

  it('the file a style is drawn with: document fonts first, the nearest weight, never an installed font listed earlier or a missing italic', async () => {
    let changed = 0;
    const files = new FontFiles(() => changed++, (f) => f === 'Arial');
    const bytes = new Uint8Array(buildTestFont());
    files.addDocumentFont({ key: 'reg', family: TEST_FAMILY, weight: 400, style: 'normal', load: async () => bytes });
    files.addDocumentFont({ key: 'bold', family: TEST_FAMILY, weight: 700, style: 'normal', load: async () => bytes });
    const st = (fontFamily: string, p: Partial<TextStyle> = {}) => style({ fontFamily, ...p });
    expect(files.source(st(`${TEST_FAMILY}, sans-serif`))?.key).toBe('reg');
    expect(files.source(st(TEST_FAMILY, { fontWeight: 600 }))?.key).toBe('bold');
    expect(files.source(st(`Arial, ${TEST_FAMILY}`))).toBeNull();
    expect(files.source(st(`Missing, ${TEST_FAMILY}`))?.key).toBe('reg');
    expect(files.source(st(TEST_FAMILY, { fontStyle: 'italic' }))).toBeNull();
    // parsed on first use: null until ready, then the same face; the epoch changes so layouts are made again
    const e0 = files.epoch;
    expect(files.face(st(TEST_FAMILY))).toBeNull();
    await files.idle();
    expect(files.face(st(TEST_FAMILY))?.features().has('liga')).toBe(true);
    expect(files.epoch).toBeGreaterThan(e0);
    expect(changed).toBe(1);
    // a file that cannot be parsed fails quietly (no features)
    files.addDocumentFont({ key: 'bad', family: 'Broken', weight: 400, style: 'normal', load: async () => new Uint8Array([1, 2, 3]) });
    files.face(st('Broken'));
    await files.idle();
    expect(files.face(st('Broken'))).toBeNull();
  });

  it('format v10: the schema accepts known feature tags once each; v9 files migrate unchanged', () => {
    const doc = (features: unknown) => insertNode(createDocument({ width: 50, height: 50 }), textNode([{ text: 'a', style: { ...style(), features } as TextStyle }]));
    expect(checkDocumentSchema(doc(['liga', 'ss20', 'frac']))).toEqual([]);
    expect(checkDocumentSchema(doc(['kern'])).length).toBeGreaterThan(0);
    expect(checkDocumentSchema(doc(['liga', 'liga'])).length).toBeGreaterThan(0);
    expect(checkDocumentSchema(doc('liga')).length).toBeGreaterThan(0);
    const v9 = { ...createDocument({ width: 10, height: 10 }), formatVersion: 9 } as Record<string, unknown>;
    expect(migrate(v9, 9).applied[0]).toBe(9);
  });
});
