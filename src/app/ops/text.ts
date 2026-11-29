import type { EditorEngine } from '../engine';
import type { ID, TextNode, TextStyle, ParagraphStyle } from '../../core/document/types';
import type { Vec2 } from '../../core/geometry/vec';
import { apply, invert } from '../../core/geometry/matrix';
import { worldMatrix, updateNode, removeNodes } from '../../core/document/tree';
import { offsetAtPoint, caretAt, offsetOnLine, plainText } from '../../engine/text/layout';
import { cachedLayout } from '../../engine/render/bounds';
import { replaceRange, applyStyle, applyStyleAll, styleAt } from '../../core/document/richText';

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
export function applyTextStyle(engine: EditorEngine, patch: Partial<TextStyle>): void {
  const s = engine.active();
  if (!s) return;
  const te = s.textEdit;
  if (te && te.start !== te.end) {
    const [a, b] = te.start < te.end ? [te.start, te.end] : [te.end, te.start];
    const n = s.doc.nodes[te.nodeId] as TextNode;
    engine.guard(() => s.execute('history.textStyle', (doc) => updateNode<TextNode>(doc, te.nodeId, { runs: applyStyle(n.runs, a, b, patch) })));
    return;
  }
  const ids = (te ? [te.nodeId] : engine.editableSelection()).filter((id) => s.doc.nodes[id]?.type === 'text');
  if (!ids.length) return;
  engine.guard(() =>
    s.execute('history.textStyle', (doc) => {
      let d = doc;
      for (const id of ids) d = updateNode<TextNode>(d, id, { runs: applyStyleAll((d.nodes[id] as TextNode).runs, patch) });
      return d;
    }),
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
