import type { EditorEngine } from '../engine';
import type { ID, TextNode, TextStyle, ParagraphStyle } from '../../core/document/types';
import type { Vec2 } from '../../core/geometry/vec';
import { apply, invert } from '../../core/geometry/matrix';
import { worldMatrix, updateNode, removeNodes } from '../../core/document/tree';
import { offsetAtPoint, caretAt, offsetOnLine, plainText, graphemes } from '../../engine/text/layout';
import { cachedLayout } from '../../engine/render/bounds';
import { replaceRange, applyStyle, applyStyleAll, styleAt, type StylePatch } from '../../core/document/richText';

/** Enter in-place text editing (§44). Keyboard input then flows through the hidden textarea. */
export function beginTextEdit(engine: EditorEngine, nodeId: ID, world?: Vec2, selectAll = false): void {
  const s = engine.active();
  if (!s) return;
  const n = s.doc.nodes[nodeId];
  if (!n || n.type !== 'text') return;
  if (s.readOnly) {
    engine.toast('warning', 'toast.readOnly');
    return;
  }
  let off = plainText(n.runs).length;
  if (world) {
    const inv = invert(worldMatrix(s.doc, nodeId));
    if (inv) {
      const lp = apply(inv, world);
      off = offsetAtPoint(cachedLayout(n, s.res.measurer), lp.x, lp.y);
    }
  }
  s.textEdit = { nodeId, start: selectAll ? 0 : off, end: off, composing: '' };
  s.selection = [nodeId];
  if (engine.state.tool !== 'type' && engine.state.tool !== 'typePath') engine.setTool('type');
  engine.store.set({ activeTextNode: nodeId });
  s.touch();
}

/** Leave text editing. Empty text objects are removed (§44). */
export function endTextEdit(engine: EditorEngine): void {
  const s = engine.active();
  const id = engine.state.activeTextNode;
  engine.store.set({ activeTextNode: null });
  if (!s || !id) return;
  s.textEdit = null;
  const n = s.doc.nodes[id];
  if (n?.type === 'text' && plainText(n.runs).trim() === '' && n.mode !== 'path') {
    engine.guard(() => s.execute('history.deleteEmptyText', (doc) => removeNodes(doc, [id])));
  }
  s.touch();
}

/** Apply a textarea edit: replace [start, end) of the old text with `inserted`. */
export function applyTextInput(engine: EditorEngine, oldStart: number, oldEnd: number, inserted: string, caret: number): void {
  const s = engine.active();
  const te = s?.textEdit;
  if (!s || !te) return;
  const n = s.doc.nodes[te.nodeId] as TextNode | undefined;
  if (!n) return;
  engine.guard(() =>
    s.execute('history.typing', (doc) => updateNode<TextNode>(doc, te.nodeId, { runs: replaceRange(n.runs, oldStart, oldEnd, inserted), name: nameFor(replaceRange(n.runs, oldStart, oldEnd, inserted)) }), `typing:${te.nodeId}`),
  );
  s.textEdit = { ...te, start: caret, end: caret, composing: '' };
  s.touch();
}

function nameFor(runs: TextNode['runs']): string {
  const t = plainText(runs).replace(/\s+/g, ' ').trim();
  return t.slice(0, 24) || 'Text';
}

export function setTextSelection(engine: EditorEngine, start: number, end: number): void {
  const s = engine.active();
  if (!s?.textEdit) return;
  s.textEdit = { ...s.textEdit, start, end };
  s.touch();
}

export function setComposition(engine: EditorEngine, text: string): void {
  const s = engine.active();
  if (!s?.textEdit) return;
  s.textEdit = { ...s.textEdit, composing: text };
  s.touch();
}

/** Visual Up/Down caret movement using the real layout (not the textarea's). */
export function verticalCaret(engine: EditorEngine, dir: -1 | 1, offset: number): number {
  const s = engine.active();
  const te = s?.textEdit;
  if (!s || !te) return offset;
  const n = s.doc.nodes[te.nodeId] as TextNode;
  const layout = cachedLayout(n, s.res.measurer);
  const c = caretAt(layout, offset);
  const line = c.line + dir;
  if (line < 0) return 0;
  if (line >= layout.lines.length) return layout.plain.length;
  return offsetOnLine(layout, line, c.x);
}

/** Style changes from the Typography panel: selection range while editing, else whole objects. */
/**
 * Style the selected characters while editing, otherwise every character of
 * the selected text objects. `patch` may be computed per run (size + 2 for
 * every size of a mixed selection); `coalesce` merges repeated steps (a held
 * key) into one undo step.
 */
export function applyTextStyle(engine: EditorEngine, patch: StylePatch, coalesce?: string): void {
  const s = engine.active();
  if (!s) return;
  const te = s.textEdit;
  if (te && te.start !== te.end) {
    const [a, b] = te.start < te.end ? [te.start, te.end] : [te.end, te.start];
    engine.guard(() => s.execute('history.textStyle', (doc) => updateNode<TextNode>(doc, te.nodeId, { runs: applyStyle((doc.nodes[te.nodeId] as TextNode).runs, a, b, patch) }), coalesce));
    return;
  }
  const ids = (te ? [te.nodeId] : engine.editableSelection()).filter((id) => s.doc.nodes[id]?.type === 'text');
  if (!ids.length) return;
  engine.guard(() =>
    s.execute(
      'history.textStyle',
      (doc) => {
        let d = doc;
        for (const id of ids) d = updateNode<TextNode>(d, id, { runs: applyStyleAll((d.nodes[id] as TextNode).runs, patch) });
        return d;
      },
      coalesce,
    ),
  );
}

/**
 * Character panel ▸ All Caps, Small Caps, Superscript, Subscript: switched
 * on, or off when the current style already has it (like Illustrator's
 * toggles). All Caps and Small Caps exclude each other, as do Superscript
 * and Subscript.
 */
export function toggleTextOption(engine: EditorEngine, option: 'allCaps' | 'smallCaps' | 'superscript' | 'subscript'): void {
  const st = currentTextStyle(engine);
  if (!st) throw new Error('error.needText');
  if (option === 'allCaps' || option === 'smallCaps') applyTextStyle(engine, { caps: st.caps === option ? undefined : option });
  else applyTextStyle(engine, { position: st.position === option ? undefined : option });
}

/** Illustrator's default increments (Preferences ▸ Type): size, leading and baseline shift 2 pt, tracking 20/1000 em */
export const TYPE_STEP = { size: 2, leading: 2, baseline: 2, tracking: 20 } as const;

/**
 * Keyboard type adjustments (Illustrator: Ctrl+Shift+> / <, Alt+← / →,
 * Alt+↑ / ↓, Alt+Shift+↑ / ↓). Tracking with a collapsed caret kerns the
 * pair at the caret (manual kerning after the character before it).
 * Repeated presses of one key are one undo step.
 */
export function nudgeText(engine: EditorEngine, what: 'size' | 'tracking' | 'leading' | 'baseline', dir: 1 | -1, times = 1): void {
  const s = engine.active();
  if (!s || !currentTextStyle(engine)) throw new Error('error.needText');
  const key = `typeNudge:${what}`;
  const d = dir * TYPE_STEP[what] * times;
  if (what === 'size') return applyTextStyle(engine, (st) => ({ fontSize: Math.min(5000, Math.max(0.5, st.fontSize + d)) }), key);
  if (what === 'baseline') return applyTextStyle(engine, (st) => ({ baselineShift: st.baselineShift + d }), key);
  if (what === 'tracking') {
    const te = s.textEdit;
    if (te && te.start === te.end) {
      // the character (grapheme) just before the caret
      const at = te.end;
      const prev = graphemes(plainText((s.doc.nodes[te.nodeId] as TextNode).runs)).filter((g) => g.index < at).pop();
      if (!prev) return;
      engine.guard(() =>
        s.execute('history.textStyle', (doc) => updateNode<TextNode>(doc, te.nodeId, { runs: applyStyle((doc.nodes[te.nodeId] as TextNode).runs, prev.index, at, (st) => ({ kerning: st.kerning + d })) }), `${key}:kern`),
      );
      return;
    }
    return applyTextStyle(engine, (st) => ({ tracking: st.tracking + d }), key);
  }
  // leading is a paragraph value here; Auto (0) starts from 1.2 × the largest size
  const ids = (s.textEdit ? [s.textEdit.nodeId] : engine.editableSelection()).filter((id) => s.doc.nodes[id]?.type === 'text');
  engine.guard(() =>
    s.execute(
      'history.paragraph',
      (doc) => {
        let out = doc;
        for (const id of ids) {
          const n = out.nodes[id] as TextNode;
          const cur = n.paragraph.leading > 0 ? n.paragraph.leading : Math.max(...n.runs.map((r) => r.style.fontSize)) * 1.2;
          out = updateNode<TextNode>(out, id, { paragraph: { ...n.paragraph, leading: Math.max(0.5, Math.round((cur + d) * 100) / 100) } });
        }
        return out;
      },
      key,
    ),
  );
}

export function applyParagraph(engine: EditorEngine, patch: Partial<ParagraphStyle>): void {
  const s = engine.active();
  if (!s) return;
  const ids = (s.textEdit ? [s.textEdit.nodeId] : engine.editableSelection()).filter((id) => s.doc.nodes[id]?.type === 'text');
  if (!ids.length) return;
  engine.guard(() =>
    s.execute('history.paragraph', (doc) => {
      let d = doc;
      for (const id of ids) d = updateNode<TextNode>(d, id, (n) => ({ paragraph: { ...n.paragraph, ...patch } }));
      return d;
    }),
  );
}

/** Style shown in the Typography panel (caret position while editing, else first selected text). */
export function currentTextStyle(engine: EditorEngine): TextStyle | null {
  const s = engine.active();
  if (!s) return null;
  const te = s.textEdit;
  if (te) {
    const n = s.doc.nodes[te.nodeId] as TextNode | undefined;
    if (n) return styleAt(n.runs, Math.min(te.start, te.end) + (te.start === te.end ? 0 : 1));
  }
  const n = s.selection.map((id) => s.doc.nodes[id]).find((x) => x?.type === 'text') as TextNode | undefined;
  return n ? n.runs[0].style : null;
}
