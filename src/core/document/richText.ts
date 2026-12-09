import type { TextRun, TextStyle } from './types';

/**
 * Rich-text run editing. Offsets are UTF-16 code units in the plain text.
 * All functions are pure and always return at least one run so the style
 * at an empty text box is preserved.
 */

export function styleEqual(a: TextStyle, b: TextStyle): boolean {
  return (
    a.fontFamily === b.fontFamily && a.fontWeight === b.fontWeight && a.fontStyle === b.fontStyle && a.fontSize === b.fontSize &&
    a.color.r === b.color.r && a.color.g === b.color.g && a.color.b === b.color.b && a.color.a === b.color.a &&
    a.tracking === b.tracking && a.kerning === b.kerning && a.baselineShift === b.baselineShift &&
    a.horizontalScale === b.horizontalScale && a.verticalScale === b.verticalScale && a.underline === b.underline && a.strikethrough === b.strikethrough &&
    a.caps === b.caps && a.position === b.position && (a.features ?? []).join() === (b.features ?? []).join()
  );
}

/** a copy without unset optional fields (a cleared All Caps or Superscript leaves no `undefined` key behind) */
function cleanStyle(s: TextStyle): TextStyle {
  const out = { ...s, color: { ...s.color } };
  if (out.caps === undefined) delete out.caps;
  if (out.position === undefined) delete out.position;
  if (!out.features?.length) delete out.features;
  else out.features = [...new Set(out.features)].sort();
  return out;
}

/** a fixed patch, or one computed from each run's style (e.g. size + 2 for every size in a mixed range) */
export type StylePatch = Partial<TextStyle> | ((s: TextStyle) => Partial<TextStyle>);
const patched = (s: TextStyle, p: StylePatch): TextStyle => ({ ...s, ...(typeof p === 'function' ? p(s) : p) });

export function normalizeRuns(runs: TextRun[]): TextRun[] {
  const out: TextRun[] = [];
  for (const r of runs) {
    if (!r.text) continue;
    const last = out[out.length - 1];
    if (last && styleEqual(last.style, r.style)) out[out.length - 1] = { text: last.text + r.text, style: last.style };
    else out.push({ text: r.text, style: cleanStyle(r.style) });
  }
  if (!out.length) out.push({ text: '', style: runs[runs.length - 1]?.style ?? runs[0]?.style });
  return out;
}

/** Split runs so that `offset` falls on a run boundary; returns the index of the run starting there. */
function splitAt(runs: TextRun[], offset: number): { runs: TextRun[]; index: number } {
  const out: TextRun[] = [];
  let pos = 0;
  let index = -1;
  for (const r of runs) {
    const end = pos + r.text.length;
    if (offset > pos && offset < end) {
      out.push({ text: r.text.slice(0, offset - pos), style: r.style });
      index = out.length;
      out.push({ text: r.text.slice(offset - pos), style: r.style });
    } else {
      if (offset === pos && index < 0) index = out.length;
      out.push(r);
    }
    pos = end;
  }
  if (index < 0) index = out.length;
  return { runs: out, index };
}

/** Style that newly typed text at `offset` inherits (the character before it). */
export function styleAt(runs: TextRun[], offset: number): TextStyle {
  let pos = 0;
  for (const r of runs) {
    const end = pos + r.text.length;
    if (offset > pos && offset <= end) return r.style;
    pos = end;
  }
  return runs[0].style;
}

/** Replace [start, end) with `text` (inheriting style at start unless given). */
export function replaceRange(runs: TextRun[], start: number, end: number, text: string, style?: TextStyle): TextRun[] {
  const st = style ?? styleAt(runs, start);
  const a = splitAt(runs, start);
  const b = splitAt(a.runs, end);
  const before = b.runs.slice(0, a.index);
  const after = b.runs.slice(b.index);
  return normalizeRuns([...before, { text, style: st }, ...after]);
}

/** Apply a style patch to [start, end). */
export function applyStyle(runs: TextRun[], start: number, end: number, patch: StylePatch): TextRun[] {
  if (end <= start) return runs;
  const a = splitAt(runs, start);
  const b = splitAt(a.runs, end);
  const firstIdx = a.index;
  // a.index refers to a.runs; recompute boundary in b.runs
  let pos = 0;
  const out = b.runs.map((r) => {
    const s = pos;
    pos += r.text.length;
    return s >= start && pos <= end && r.text.length ? { text: r.text, style: patched(r.style, patch) } : r;
  });
  void firstIdx;
  return normalizeRuns(out);
}

/** Apply a patch to every run (whole-object styling from the Typography panel). */
export function applyStyleAll(runs: TextRun[], patch: StylePatch): TextRun[] {
  return normalizeRuns(runs.map((r) => ({ text: r.text, style: patched(r.style, patch) })));
}

/** Styles present in [start, end) — used to show "mixed" values in panels. */
export function stylesInRange(runs: TextRun[], start: number, end: number): TextStyle[] {
  const out: TextStyle[] = [];
  let pos = 0;
  for (const r of runs) {
    const e = pos + r.text.length;
    if (e > start && pos < Math.max(end, start + 1)) out.push(r.style);
    pos = e;
  }
  return out.length ? out : [styleAt(runs, start)];
}

/** Full-width ↔ half-width conversion for ASCII range (全半形轉換). */
export function toFullWidth(s: string): string {
  return s.replace(/[!-~]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0)).replace(/ /g, '\u3000');
}
export function toHalfWidth(s: string): string {
  return s.replace(/[\uFF01-\uFF5E]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/\u3000/g, ' ');
}
