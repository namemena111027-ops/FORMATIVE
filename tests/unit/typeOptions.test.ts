// @vitest-environment happy-dom
/**
 * Character panel options (All Caps, Small Caps, Superscript, Subscript;
 * format v8) and the keyboard type adjustments (font size, tracking /
 * kerning, leading, baseline shift) — takeover §11.2 and shortcut table §7.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { layoutText, monoMeasurer, SCRIPT_POSITION, SCRIPT_SIZE, SMALL_CAPS_SIZE } from '../../src/engine/text/layout';
import { createDocument, createText } from '../../src/core/document/factory';
import { insertNode } from '../../src/core/document/tree';
import { normalizeRuns } from '../../src/core/document/richText';
import { checkDocumentSchema } from '../../src/core/serialization/schema';
import { EditorEngine } from '../../src/app/engine';
import { RenderResources } from '../../src/engine/render/resources';
import { nudgeText, toggleTextOption, setTextSelection, beginTextEdit, TYPE_STEP } from '../../src/app/ops/text';
import { textEditCommand } from '../../src/app/shortcuts';
import { runCommand } from '../../src/app/commands';
import type { TextNode, TextRun, TextStyle } from '../../src/core/document/types';

const base = createText('x', { style: { fontSize: 20 } }).runs[0].style;
const point = (runs: TextRun[]): TextNode => ({ ...createText(''), runs });
const sty = (p: Partial<TextStyle> = {}): TextStyle => ({ ...base, ...p });

describe('layout of Character panel options', () => {
  it('superscript and subscript: 58.3 % size, raised / lowered by 33.3 % of the size; the line makes room for them', () => {
    const l = layoutText(point([{ text: 'H', style: sty() }, { text: '2', style: sty({ position: 'subscript' }) }, { text: 'x', style: sty({ position: 'superscript' }) }]), monoMeasurer);
    const [h, sub, sup] = l.glyphs;
    expect(sub.style.fontSize).toBeCloseTo(20 * SCRIPT_SIZE);
    expect(sub.y - h.y).toBeCloseTo(20 * SCRIPT_POSITION);
    expect(h.y - sup.y).toBeCloseTo(20 * SCRIPT_POSITION);
    expect(sub.advance).toBeCloseTo(0.5 * 20 * SCRIPT_SIZE);
    // the subscript's descent (0.2 × 11.66 + 6.66) is below the normal descent (0.2 × 20): the line reaches down to it
    const line = l.lines[0];
    expect(line.descent).toBeCloseTo(0.2 * 20 * SCRIPT_SIZE + 20 * SCRIPT_POSITION);
    expect(line.ascent).toBeCloseTo(0.8 * 20); // the superscript (0.8 × 11.66 + 6.66 = 16) stays within the normal ascent
  });

  it('a baseline shift up extends the line upwards, down extends it downwards (not the other way round)', () => {
    const up = layoutText(point([{ text: 'a', style: sty() }, { text: 'b', style: sty({ baselineShift: 10 }) }]), monoMeasurer).lines[0];
    expect(up.ascent).toBeCloseTo(0.8 * 20 + 10);
    expect(up.descent).toBeCloseTo(0.2 * 20);
    const down = layoutText(point([{ text: 'a', style: sty() }, { text: 'b', style: sty({ baselineShift: -10 }) }]), monoMeasurer).lines[0];
    expect(down.ascent).toBeCloseTo(0.8 * 20);
    expect(down.descent).toBeCloseTo(0.2 * 20 + 10);
  });

  it('All Caps shows capitals and Small Caps shows lower case as 70 % capitals; the text and its offsets stay as typed', () => {
    const node = point([{ text: 'Ab c', style: sty({ caps: 'allCaps' }) }, { text: 'Xy', style: sty({ caps: 'smallCaps' }) }]);
    const l = layoutText(node, monoMeasurer);
    expect(l.glyphs.map((g) => g.text).join('')).toBe('AB CXY');
    expect(l.plain).toBe('Ab cXy');
    expect(l.glyphs.map((g) => [g.start, g.end])).toEqual([[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6]]);
    const [X, Y] = l.glyphs.slice(4);
    expect(X.style.fontSize).toBe(20); // already a capital
    expect(Y.style.fontSize).toBeCloseTo(20 * SMALL_CAPS_SIZE);
    expect(Y.x - X.x).toBeCloseTo(10); // X advances by its own (full) width
    // ß has a two-letter capital: one cluster, still one character of the text
    const ss = layoutText(point([{ text: 'ß', style: sty({ caps: 'allCaps' }) }]), monoMeasurer).glyphs;
    expect(ss.map((g) => [g.text, g.start, g.end])).toEqual([['SS', 0, 1]]);
  });

  it('runs with different options stay separate; a cleared option leaves no key behind; the schema checks the values', () => {
    const runs = normalizeRuns([{ text: 'a', style: sty() }, { text: 'b', style: sty({ caps: 'allCaps' }) }, { text: 'c', style: { ...sty(), caps: undefined } }]);
    expect(runs.map((r) => r.text)).toEqual(['a', 'b', 'c']);
    expect('caps' in runs[2].style).toBe(false);
    expect(normalizeRuns([{ text: 'a', style: sty() }, { text: 'c', style: { ...sty(), caps: undefined } }]).map((r) => r.text)).toEqual(['ac']);
    const ok = insertNode(createDocument({ width: 50, height: 50 }), point([{ text: 'a', style: sty({ caps: 'smallCaps', position: 'superscript' }) }]));
    expect(checkDocumentSchema(ok)).toEqual([]);
    const bad = insertNode(createDocument({ width: 50, height: 50 }), point([{ text: 'a', style: { ...sty(), caps: 'shout' as never } }]));
    expect(checkDocumentSchema(bad).length).toBeGreaterThan(0);
  });
});

describe('Character options and keyboard type adjustments (editor)', () => {
  function scene(runs: TextRun[]) {
    const t = { ...createText(''), runs, paragraph: { ...createText('').paragraph } };
    const doc = insertNode(createDocument({ width: 400, height: 300 }), t);
    const e = new EditorEngine();
    const s = e.openDocument(doc, new RenderResources(monoMeasurer));
    s.setSelection([t.id]);
    const node = () => s.doc.nodes[t.id] as TextNode;
    return { e, s, id: t.id, node };
  }

  it('toggles: on, then off; All Caps and Small Caps (Superscript and Subscript) replace each other; one undo step each', () => {
    const { e, s, node } = scene([{ text: 'abc', style: sty() }]);
    toggleTextOption(e, 'superscript');
    expect(node().runs[0].style.position).toBe('superscript');
    toggleTextOption(e, 'subscript');
    expect(node().runs[0].style.position).toBe('subscript');
    toggleTextOption(e, 'subscript');
    expect('position' in node().runs[0].style).toBe(false);
    toggleTextOption(e, 'allCaps');
    toggleTextOption(e, 'smallCaps');
    expect(node().runs[0].style.caps).toBe('smallCaps');
    s.undo();
    expect(node().runs[0].style.caps).toBe('allCaps');
    // while editing: only the selected characters
    beginTextEdit(e, node().id);
    setTextSelection(e, 1, 2);
    toggleTextOption(e, 'superscript');
    expect(node().runs.map((r) => [r.text, r.style.position ?? ''])).toEqual([['a', ''], ['b', 'superscript'], ['c', '']]);
  });

  it('font size ±2 for every size of a mixed selection; a held key is one undo step', () => {
    const { e, s, node } = scene([{ text: 'ab', style: sty({ fontSize: 10 }) }, { text: 'cd', style: sty({ fontSize: 30 }) }]);
    const steps = s.history.entries().past.length;
    nudgeText(e, 'size', 1);
    nudgeText(e, 'size', 1);
    expect(node().runs.map((r) => r.style.fontSize)).toEqual([10 + 2 * TYPE_STEP.size, 30 + 2 * TYPE_STEP.size]);
    expect(s.history.entries().past.length).toBe(steps + 1);
    for (let i = 0; i < 20; i++) nudgeText(e, 'size', -1);
    expect(node().runs[0].style.fontSize).toBe(0.5); // never below the smallest size
  });

  it('tracking for a selection; with a collapsed caret the pair at the caret is kerned; leading starts from Auto; baseline shift', () => {
    const { e, node } = scene([{ text: 'AVA', style: sty() }]);
    nudgeText(e, 'tracking', 1, 5);
    expect(node().runs[0].style.tracking).toBe(5 * TYPE_STEP.tracking);
    beginTextEdit(e, node().id);
    setTextSelection(e, 1, 1); // between A and V
    nudgeText(e, 'tracking', -1);
    expect(node().runs.map((r) => [r.text, r.style.kerning])).toEqual([['A', -TYPE_STEP.tracking], ['VA', 0]]);
    // leading is Auto (0): the first step starts from 1.2 × 20 = 24
    nudgeText(e, 'leading', 1);
    expect(node().paragraph.leading).toBe(24 + TYPE_STEP.leading);
    setTextSelection(e, 2, 3);
    nudgeText(e, 'baseline', 1);
    expect(node().runs.map((r) => [r.text, r.style.baselineShift])).toEqual([['A', 0], ['V', 0], ['A', TYPE_STEP.baseline]]);
  });

  afterEach(() => Object.defineProperty(navigator, 'platform', { value: 'Linux x86_64', configurable: true }));
  it('in the text box, the bound keys run the type commands; other keys are left to the text box', () => {
    Object.defineProperty(navigator, 'platform', { value: 'Linux x86_64', configurable: true });
    const { e, node } = scene([{ text: 'abc', style: sty() }]);
    const key = (init: KeyboardEventInit) => new KeyboardEvent('keydown', init);
    expect(textEditCommand(e, key({ key: 'ArrowRight', code: 'ArrowRight', altKey: true }))).toBe('type.trackingLoose');
    expect(textEditCommand(e, key({ key: '>', code: 'Period', ctrlKey: true, shiftKey: true }))).toBe('type.sizeUp');
    expect(textEditCommand(e, key({ key: 'ArrowUp', code: 'ArrowUp', altKey: true, shiftKey: true }))).toBe('type.baselineUp');
    expect(textEditCommand(e, key({ key: 'ArrowRight', code: 'ArrowRight' }))).toBeNull(); // caret movement
    expect(textEditCommand(e, key({ key: 'z', code: 'KeyZ', ctrlKey: true }))).toBeNull(); // undo stays with the text box
    expect(textEditCommand(e, key({ key: 'ArrowRight', code: 'ArrowRight', altKey: true, isComposing: true }))).toBeNull(); // IME
    beginTextEdit(e, node().id);
    setTextSelection(e, 0, 3);
    runCommand(e, 'type.sizeUp');
    expect(node().runs[0].style.fontSize).toBe(20 + TYPE_STEP.size);
  });
});
