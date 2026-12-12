import type { TextRun } from './types';
import { normalizeRuns, replaceRange, styleAt } from './richText';

/**
 * Find / Replace and Change Case on rich text. Pure functions; offsets are
 * UTF-16 code units in the plain text (as in richText.ts). Every change keeps
 * the runs' styles: replaced text takes the style of the first replaced
 * character, case changes stay inside the run they came from.
 */

export interface FindOptions {
  matchCase: boolean;
  /** only matches with no letter, digit or underscore right before or after */
  wholeWord: boolean;
}

export type CaseMode = 'upper' | 'lower' | 'title' | 'sentence';

const WORD = /[\p{L}\p{N}\p{M}_]/u;
const isWordChar = (c: string | undefined) => !!c && WORD.test(c);

/** All non-overlapping matches of `query` in `text`, left to right, as [start, end) pairs. */
export function findAll(text: string, query: string, opts: FindOptions): Array<[number, number]> {
  if (!query) return [];
  const hay = opts.matchCase ? text : text.toLowerCase();
  const needle = opts.matchCase ? query : query.toLowerCase();
  // lower-casing can change the length (e.g. 'İ'); only then fall back to a slower exact scan
  const sameLength = hay.length === text.length && needle.length === query.length;
  const out: Array<[number, number]> = [];
  let from = 0;
  while (from <= text.length - query.length) {
    let i: number;
    if (sameLength) i = hay.indexOf(needle, from);
    else {
      i = -1;
      for (let k = from; k <= text.length - query.length; k++)
        if (text.slice(k, k + query.length).localeCompare(query, undefined, { sensitivity: opts.matchCase ? 'variant' : 'accent' }) === 0) {
          i = k;
          break;
        }
    }
    if (i < 0) break;
    const end = i + query.length;
    if (!opts.wholeWord || (!isWordChar(charBefore(text, i)) && !isWordChar(charAt(text, end)))) {
      out.push([i, end]);
      from = end;
    } else from = i + 1;
  }
  return out;
}

function charBefore(text: string, i: number): string | undefined {
  if (i <= 0) return undefined;
  const c = text.charCodeAt(i - 1);
  return c >= 0xdc00 && c <= 0xdfff && i >= 2 ? text.slice(i - 2, i) : text[i - 1];
}
function charAt(text: string, i: number): string | undefined {
  if (i >= text.length) return undefined;
  return String.fromCodePoint(text.codePointAt(i)!);
}

/** Does [start, end) of `text` match `query` with these options (the current match before a Replace)? */
export function isMatchAt(text: string, start: number, end: number, query: string, opts: FindOptions): boolean {
  return findAll(text, query, opts).some(([a, b]) => a === start && b === end);
}

/** Replace every match in the runs; returns the new runs and how many were replaced. */
export function replaceAllInRuns(runs: TextRun[], query: string, replacement: string, opts: FindOptions): { runs: TextRun[]; count: number } {
  const text = runs.map((r) => r.text).join('');
  const matches = findAll(text, query, opts);
  let out = runs;
  // right to left so earlier offsets stay valid
  for (let i = matches.length - 1; i >= 0; i--) out = replaceMatch(out, matches[i][0], matches[i][1], replacement);
  return { runs: out, count: matches.length };
}

/** Replace [start, end) with text in the style of its first character (not the one before it, as typing does). */
export function replaceMatch(runs: TextRun[], start: number, end: number, replacement: string): TextRun[] {
  return replaceRange(runs, start, end, replacement, styleAt(runs, Math.min(end, start + 1)));
}

const SENTENCE_END = /[.!?。！？‼⁇⁈⁉]/u;

/**
 * Change the case of [start, end) (default: all) like Type ▸ Change Case:
 * UPPERCASE, lowercase, Title Case (first letter of every word capitalised,
 * the rest lower case) and Sentence case (first letter of every sentence
 * capitalised, the rest lower case). The text before `start` decides whether
 * the range starts a word or a sentence. Scripts without case are unchanged.
 */
export function changeCaseRuns(runs: TextRun[], mode: CaseMode, start = 0, end = Infinity): TextRun[] {
  const plain = runs.map((r) => r.text).join('');
  const a = Math.max(0, Math.min(start, plain.length));
  const b = Math.max(a, Math.min(end, plain.length));
  if (a === b) return runs;
  // context from the text before the range
  let inWord = isWordChar(charBefore(plain, a));
  const sentence: SentenceState = { start: true, pendingEnd: false };
  if (mode === 'sentence') for (const ch of plain.slice(0, a)) stepSentence(sentence, ch);
  let pos = 0;
  const out: TextRun[] = [];
  for (const r of runs) {
    const rs = pos, re = pos + r.text.length;
    pos = re;
    if (re <= a || rs >= b) {
      out.push(r);
      continue;
    }
    let text = r.text.slice(0, Math.max(0, a - rs));
    let i = Math.max(a, rs) - rs;
    const stop = Math.min(b, re) - rs;
    while (i < stop) {
      const ch = String.fromCodePoint(r.text.codePointAt(i)!);
      i += ch.length;
      let mapped: string;
      if (mode === 'upper') mapped = ch.toUpperCase();
      else if (mode === 'lower') mapped = ch.toLowerCase();
      else if (mode === 'title') {
        // an apostrophe inside a word does not start a new one (don't, l'été)
        const apostrophe = ch === "'" || ch === '’';
        mapped = isLetter(ch) ? (inWord ? ch.toLowerCase() : ch.toUpperCase()) : ch;
        inWord = isWordChar(ch) || (apostrophe && inWord);
      } else {
        mapped = isLetter(ch) ? (sentence.start ? ch.toUpperCase() : ch.toLowerCase()) : ch;
        stepSentence(sentence, ch);
      }
      text += mapped;
    }
    text += r.text.slice(stop);
    out.push({ text, style: r.style });
  }
  return normalizeRuns(out);
}

const isLetter = (c: string) => /\p{L}/u.test(c);

interface SentenceState {
  /** the next letter starts a sentence */
  start: boolean;
  /** a . ! ? was seen; the next white space starts a sentence */
  pendingEnd: boolean;
}

/** Sentence case: a letter or digit ends the start of a sentence; . ! ? and a space, a CJK full stop or a line break begin one. */
function stepSentence(st: SentenceState, ch: string): void {
  if (ch === '\n' || ch === '\r' || ch === '\u2029' || /[。！？]/u.test(ch)) {
    st.start = true;
    st.pendingEnd = false;
  } else if (SENTENCE_END.test(ch)) st.pendingEnd = true;
  else if (/\s/u.test(ch)) {
    if (st.pendingEnd) st.start = true;
    st.pendingEnd = false;
  } else {
    st.pendingEnd = false;
    if (/[\p{L}\p{N}]/u.test(ch)) st.start = false;
  }
}
