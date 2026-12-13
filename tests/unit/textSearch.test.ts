import { describe, expect, it } from 'vitest';
import { findAll, isMatchAt, replaceAllInRuns, changeCaseRuns } from '../../src/core/document/textSearch';
import type { TextRun, TextStyle } from '../../src/core/document/types';

const st = (fontWeight: number): TextStyle => ({
  fontFamily: 'Inter', fontWeight, fontStyle: 'normal', fontSize: 24, color: { r: 0, g: 0, b: 0, a: 1 },
  tracking: 0, kerning: 0, baselineShift: 0, horizontalScale: 1, verticalScale: 1, underline: false, strikethrough: false,
});
const plain = (runs: TextRun[]) => runs.map((r) => r.text).join('');
const any = { matchCase: false, wholeWord: false };

describe('find', () => {
  it('finds every match, case-insensitive by default, non-overlapping', () => {
    expect(findAll('Cat cat CAT', 'cat', any)).toEqual([[0, 3], [4, 7], [8, 11]]);
    expect(findAll('Cat cat CAT', 'cat', { ...any, matchCase: true })).toEqual([[4, 7]]);
    expect(findAll('aaaa', 'aa', any)).toEqual([[0, 2], [2, 4]]);
    expect(findAll('abc', '', any)).toEqual([]);
  });

  it('whole word skips matches inside longer words (Latin and digits)', () => {
    expect(findAll('cat concat cats cat_1 (cat)', 'cat', { ...any, wholeWord: true })).toEqual([[0, 3], [23, 26]]);
    expect(findAll('café cafe', 'caf', { ...any, wholeWord: true })).toEqual([]);
  });

  it('works on CJK and surrogate pairs', () => {
    expect(findAll('設計與設計師', '設計', any)).toEqual([[0, 2], [3, 5]]);
    expect(findAll('a😀b😀', '😀', any)).toEqual([[1, 3], [4, 6]]);
    expect(isMatchAt('a😀b', 1, 3, '😀', any)).toBe(true);
    expect(isMatchAt('a😀b', 0, 1, '😀', any)).toBe(false);
  });
});

describe('replace all', () => {
  it('replaces across runs, keeps styles, counts', () => {
    const runs: TextRun[] = [{ text: 'red fox, ', style: st(400) }, { text: 'Red', style: st(700) }, { text: ' sky', style: st(400) }];
    const r = replaceAllInRuns(runs, 'red', 'blue', any);
    expect(r.count).toBe(2);
    expect(plain(r.runs)).toBe('blue fox, blue sky');
    // the bold word stays bold
    expect(r.runs.find((x) => x.text === 'blue' && x.style.fontWeight === 700)).toBeTruthy();
    // a match spanning two runs takes the first character's style
    const span = replaceAllInRuns([{ text: 'ab', style: st(400) }, { text: 'cd', style: st(700) }], 'bc', 'X', any);
    expect(plain(span.runs)).toBe('aXd');
    expect(span.runs[0]).toEqual({ text: 'aX', style: st(400) });
  });

  it('replacement may contain the query (no infinite loop) or be empty', () => {
    expect(plain(replaceAllInRuns([{ text: 'a a', style: st(400) }], 'a', 'aa', any).runs)).toBe('aa aa');
    expect(plain(replaceAllInRuns([{ text: 'x-y-z', style: st(400) }], '-', '', any).runs)).toBe('xyz');
    expect(replaceAllInRuns([{ text: 'abc', style: st(400) }], 'q', 'z', any).count).toBe(0);
  });
});

describe('change case', () => {
  const one = (t: string) => [{ text: t, style: st(400) }];
  const cc = (t: string, mode: Parameters<typeof changeCaseRuns>[1]) => plain(changeCaseRuns(one(t), mode));

  it('upper, lower, title, sentence', () => {
    expect(cc('Hello wOrld', 'upper')).toBe('HELLO WORLD');
    expect(cc('Hello wOrld', 'lower')).toBe('hello world');
    expect(cc("the QUICK brown fox's tail-end, don't stop", 'title')).toBe("The Quick Brown Fox's Tail-End, Don't Stop");
    expect(cc('hELLO. how ARE you? fine!great\nnew line', 'sentence')).toBe('Hello. How are you? Fine!great\nNew line');
  });

  it('keeps run styles and text outside the range; uses context before the range', () => {
    const runs: TextRun[] = [{ text: 'hello ', style: st(400) }, { text: 'big', style: st(700) }, { text: ' world', style: st(400) }];
    const up = changeCaseRuns(runs, 'upper', 6, 9);
    expect(up).toEqual([{ text: 'hello ', style: st(400) }, { text: 'BIG', style: st(700) }, { text: ' world', style: st(400) }]);
    // title case starting mid-word does not capitalise
    expect(plain(changeCaseRuns(one('heLLO wORLD'), 'title', 2, 11))).toBe('hello World');
    // sentence case after a full stop capitalises the first letter in range
    expect(plain(changeCaseRuns(one('Done. next'), 'sentence', 6))).toBe('Done. Next');
  });

  it('CJK text is unchanged and length changes stay in their run', () => {
    expect(cc('中文 Text', 'upper')).toBe('中文 TEXT');
    const r = changeCaseRuns([{ text: 'straße', style: st(400) }, { text: '!', style: st(700) }], 'upper');
    expect(r).toEqual([{ text: 'STRASSE', style: st(400) }, { text: '!', style: st(700) }]);
  });
});
