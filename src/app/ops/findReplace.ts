import type { EditorEngine } from '../engine';
import type { FormativeDocument, ID, TextNode } from '../../core/document/types';
import { walk, updateNode, isEffectivelyLocked, isEffectivelyVisible } from '../../core/document/tree';
import { findAll, isMatchAt, replaceAllInRuns, replaceMatch, changeCaseRuns, type CaseMode, type FindOptions } from '../../core/document/textSearch';
import { plainText } from '../../engine/text/layout';

/** One match: characters [start, end) of a text object. */
export interface TextMatch {
  nodeId: ID;
  start: number;
  end: number;
}

/** Text objects Find and Replace searches: visible and unlocked, in layer order from the top. */
export function searchableText(doc: FormativeDocument): TextNode[] {
  const out: TextNode[] = [];
  walk(doc, (n) => {
    if (n.type === 'text' && isEffectivelyVisible(doc, n.id) && !isEffectivelyLocked(doc, n.id)) out.push(n);
  });
  return out.reverse();
}

/**
 * The next match after `from` (the current match, or the start), wrapping
 * around the document; `backward` searches towards the top.
 */
export function findNext(doc: FormativeDocument, query: string, opts: FindOptions, from: TextMatch | null, backward = false): TextMatch | null {
  const nodes = searchableText(doc);
  if (!query || !nodes.length) return null;
  const all: TextMatch[] = [];
  for (const n of nodes) for (const [start, end] of findAll(plainText(n.runs), query, opts)) all.push({ nodeId: n.id, start, end });
  if (!all.length) return null;
  if (!from) return backward ? all[all.length - 1] : all[0];
  const order = (m: TextMatch) => nodes.findIndex((n) => n.id === m.nodeId);
  const fromIdx = order(from);
  const cmp = (m: TextMatch) => {
    const d = order(m) - fromIdx;
    return d !== 0 ? d : m.start - from.start;
  };
  if (backward) {
    const prev = [...all].reverse().find((m) => cmp(m) < 0);
    return prev ?? all[all.length - 1];
  }
  return all.find((m) => cmp(m) > 0) ?? all[0];
}

/** How many matches the document has (for the dialog's status line). */
export function countMatches(doc: FormativeDocument, query: string, opts: FindOptions): number {
  if (!query) return 0;
  return searchableText(doc).reduce((k, n) => k + findAll(plainText(n.runs), query, opts).length, 0);
}

/** Select the text object of a match so the canvas shows where it is. */
export function showMatch(engine: EditorEngine, m: TextMatch): void {
  const s = engine.requireActive();
  engine.select([m.nodeId]);
  s.touch();
}

/**
 * Replace the current match (if it still matches) with `replacement`, as one
 * undo step. Returns the replaced range, from which Find Next continues.
 */
export function replaceCurrent(engine: EditorEngine, m: TextMatch, query: string, replacement: string, opts: FindOptions): TextMatch | null {
  const s = engine.requireActive();
  const n = s.doc.nodes[m.nodeId];
  if (n?.type !== 'text' || isEffectivelyLocked(s.doc, n.id) || !isMatchAt(plainText(n.runs), m.start, m.end, query, opts)) return null;
  s.execute('history.replaceText', (doc) => updateNode<TextNode>(doc, m.nodeId, (t) => ({ runs: replaceMatch(t.runs, m.start, m.end, replacement) })));
  return { nodeId: m.nodeId, start: m.start, end: m.start + replacement.length };
}

/** Replace every match in every searchable text object, as one undo step. Returns the count. */
export function replaceAll(engine: EditorEngine, query: string, replacement: string, opts: FindOptions): number {
  const s = engine.requireActive();
  if (!query) return 0;
  const targets = searchableText(s.doc)
    .map((n) => ({ id: n.id, ...replaceAllInRuns(n.runs, query, replacement, opts) }))
    .filter((r) => r.count > 0);
  const count = targets.reduce((k, r) => k + r.count, 0);
  if (!count) return 0;
  s.execute('history.replaceText', (doc) => {
    let d = doc;
    for (const r of targets) d = updateNode<TextNode>(d, r.id, { runs: r.runs });
    return d;
  });
  return count;
}

/**
 * Type ▸ Change Case: the selected characters while editing text, otherwise
 * every character of the selected text objects. One undo step; styles stay
 * with their characters.
 */
export function changeCase(engine: EditorEngine, mode: CaseMode): void {
  const s = engine.requireActive();
  const te = s.textEdit;
  if (te && te.start !== te.end) {
    const [a, b] = te.start < te.end ? [te.start, te.end] : [te.end, te.start];
    const before = plainText((s.doc.nodes[te.nodeId] as TextNode).runs).length;
    s.execute('history.changeCase', (doc) => updateNode<TextNode>(doc, te.nodeId, (n) => ({ runs: changeCaseRuns(n.runs, mode, a, b) })));
    // ß → SS changes the length: keep the same characters selected
    const delta = plainText((s.doc.nodes[te.nodeId] as TextNode).runs).length - before;
    s.textEdit = te.start < te.end ? { ...te, end: te.end + delta } : { ...te, start: te.start + delta };
    s.touch();
    return;
  }
  const ids = (te ? [te.nodeId] : engine.editableSelection()).filter((id) => s.doc.nodes[id]?.type === 'text');
  if (!ids.length) throw new Error('error.needText');
  s.execute('history.changeCase', (doc) => {
    let d = doc;
    for (const id of ids) d = updateNode<TextNode>(d, id, (n) => ({ runs: changeCaseRuns(n.runs, mode) }));
    return d;
  });
  if (te) {
    const len = plainText((s.doc.nodes[te.nodeId] as TextNode).runs).length;
    s.textEdit = { ...te, start: Math.min(te.start, len), end: Math.min(te.end, len) };
    s.touch();
  }
}
