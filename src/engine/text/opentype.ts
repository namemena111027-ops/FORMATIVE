import type { Font } from 'opentype.js';
import { OT_FEATURES, type OTFeature } from '../../core/document/types';

export { OT_FEATURES, type OTFeature };

/**
 * OpenType glyph substitution (GSUB) for the OpenType panel (takeover §11.2).
 * opentype.js parses the font's tables; the lookups are applied here because
 * opentype.js 1.3 applies only a few of them (no class-based contextual
 * lookups, which most fonts use for fractions).
 *
 * Applied: single (1), multiple (2), alternate (3: the first alternate),
 * ligature (4), contextual (5) and chained contextual (6) in all three
 * formats, extension (7), reverse chained single (8); lookup flags (ignore
 * base glyphs, ligatures or marks, mark filtering sets, mark attachment
 * class) through GDEF. Not applied: GPOS other than pair kerning (marks are
 * not positioned), complex-script shaping (Arabic joining, Indic reordering),
 * feature variations.
 *
 * Font files a user imports are untrusted: every shaping call has a step
 * budget, a recursion limit and a buffer size limit.
 */

/** applied whenever a run is shaped (as browsers do) */
const REQUIRED = ['ccmp', 'locl', 'rlig'];
/** a panel option that switches on more than its own tag */
const ALSO: Partial<Record<string, string[]>> = { liga: ['clig'] };

type Coverage = { format: 1; glyphs: number[] } | { format: 2; ranges: Array<{ start: number; end: number; index: number }> };
type ClassDef = { format: 1; startGlyph: number; classes: number[] } | { format: 2; ranges: Array<{ start: number; end: number; classId: number }> };
interface LookupRecord { sequenceIndex: number; lookupListIndex: number }
interface ChainRule { backtrack: number[]; input: number[]; lookahead: number[]; lookupRecords: LookupRecord[] }
interface LangSys { reqFeatureIndex: number; featureIndexes: number[] }
interface Lookup { lookupType: number; lookupFlag: number; subtables: Sub[]; markFilteringSet?: number }
/** a parsed GSUB subtable (fields depend on the lookup type and format) */
interface Sub {
  substFormat: number;
  lookupType?: number;
  extension?: Sub;
  coverage?: Coverage;
  deltaGlyphId?: number;
  substitute?: number[];
  sequences?: number[][];
  alternateSets?: number[][];
  ligatureSets?: Array<Array<{ ligGlyph: number; components: number[] }>>;
  ruleSets?: Array<Array<{ input: number[]; lookupRecords: LookupRecord[] }>>;
  classDef?: ClassDef;
  classSets?: Array<Array<{ classes: number[]; lookupRecords: LookupRecord[] }>>;
  coverages?: Coverage[];
  lookupRecords?: LookupRecord[];
  chainRuleSets?: ChainRule[][];
  backtrackClassDef?: ClassDef;
  inputClassDef?: ClassDef;
  lookaheadClassDef?: ClassDef;
  chainClassSet?: ChainRule[][];
  backtrackCoverage?: Coverage[];
  inputCoverage?: Coverage[];
  lookaheadCoverage?: Coverage[];
  substitutes?: number[];
}
interface Gsub {
  scripts: Array<{ tag: string; script: { defaultLangSys?: LangSys; langSysRecords?: Array<{ tag: string; langSys: LangSys }> } }>;
  features: Array<{ tag: string; feature: { lookupListIndexes: number[] } }>;
  lookups: Lookup[];
}
interface Gdef { classDef?: ClassDef; markAttachClassDef?: ClassDef; markGlyphSets?: Coverage[] }

export function coverageIndex(c: Coverage | undefined | null, g: number): number {
  if (!c) return -1;
  if (c.format === 1) {
    let lo = 0, hi = c.glyphs.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1, v = c.glyphs[mid];
      if (v === g) return mid;
      if (v < g) lo = mid + 1;
      else hi = mid - 1;
    }
    return -1;
  }
  let lo = 0, hi = c.ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1, r = c.ranges[mid];
    if (g < r.start) hi = mid - 1;
    else if (g > r.end) lo = mid + 1;
    else return r.index + g - r.start;
  }
  return -1;
}

export function classOf(c: ClassDef | undefined | null, g: number): number {
  if (!c) return 0;
  if (c.format === 1) {
    const k = g - c.startGlyph;
    return k >= 0 && k < c.classes.length ? c.classes[k] : 0;
  }
  let lo = 0, hi = c.ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1, r = c.ranges[mid];
    if (g < r.start) hi = mid - 1;
    else if (g > r.end) lo = mid + 1;
    else return r.classId;
  }
  return 0;
}

interface Slot { id: number; cluster: number }

export interface ShapedGlyph {
  id: number;
  /** UTF-16 offset in the shaped text of the first character this glyph came from */
  cluster: number;
  /** advance in font units, kerning with the next glyph included */
  advance: number;
}

const MAX_DEPTH = 6;

/** Applies a font's GSUB lookups to a glyph buffer. */
class Substituter {
  private steps = 0;
  private budget = 0;
  private limit = 0;
  constructor(private gsub: Gsub, private gdef: Gdef | undefined) {}

  run(buf: Slot[], lookups: number[]): Slot[] | null {
    this.steps = 0;
    this.budget = 2000 + buf.length * lookups.length * 40;
    this.limit = buf.length * 8 + 64;
    for (const li of lookups) {
      const lk = this.gsub.lookups[li];
      if (!lk) continue;
      const type = lk.lookupType === 7 ? lk.subtables[0]?.lookupType : lk.lookupType;
      if (type === 8) this.reverse(buf, lk);
      else
        for (let i = 0; i < buf.length; ) {
          if (this.over()) return null;
          if (this.skip(buf[i].id, lk)) {
            i++;
            continue;
          }
          // after a substitution: the index it returns (a deleted glyph returns `i`: the next glyph moved there)
          const r = this.applyAt(lk, buf, i, 0);
          i = r >= 0 ? r : i + 1;
        }
      if (this.over() || buf.length > this.limit) return null;
    }
    return buf;
  }

  private over(): boolean {
    return ++this.steps > this.budget;
  }

  private skip(id: number, lk: Lookup): boolean {
    const flag = lk.lookupFlag;
    if (!flag || !this.gdef) return false;
    const cls = classOf(this.gdef.classDef, id);
    if (cls === 1) return !!(flag & 2);
    if (cls === 2) return !!(flag & 4);
    if (cls === 3) {
      if (flag & 8) return true;
      if (flag & 0x10 && lk.markFilteringSet !== undefined) {
        const set = this.gdef.markGlyphSets?.[lk.markFilteringSet];
        if (set && coverageIndex(set, id) < 0) return true;
      }
      const mat = flag >> 8;
      if (mat && classOf(this.gdef.markAttachClassDef, id) !== mat) return true;
    }
    return false;
  }

  private next(buf: Slot[], j: number, lk: Lookup): number {
    let k = j + 1;
    while (k < buf.length && this.skip(buf[k].id, lk)) k++;
    return k < buf.length ? k : -1;
  }

  private prev(buf: Slot[], j: number, lk: Lookup): number {
    let k = j - 1;
    while (k >= 0 && this.skip(buf[k].id, lk)) k--;
    return k;
  }

  /** positions of `count` glyphs from `start` (start included) that pass `test`, or null */
  private matchInput(buf: Slot[], start: number, count: number, test: (id: number, k: number) => boolean, lk: Lookup): number[] | null {
    const pos = [start];
    let j = start;
    for (let k = 1; k < count; k++) {
      j = this.next(buf, j, lk);
      if (j < 0 || !test(buf[j].id, k)) return null;
      pos.push(j);
    }
    return pos;
  }

  private matchBack(buf: Slot[], start: number, count: number, test: (id: number, k: number) => boolean, lk: Lookup): boolean {
    let j = start;
    for (let k = 0; k < count; k++) {
      j = this.prev(buf, j, lk);
      if (j < 0 || !test(buf[j].id, k)) return false;
    }
    return true;
  }

  private matchAhead(buf: Slot[], last: number, count: number, test: (id: number, k: number) => boolean, lk: Lookup): boolean {
    let j = last;
    for (let k = 0; k < count; k++) {
      j = this.next(buf, j, lk);
      if (j < 0 || !test(buf[j].id, k)) return false;
    }
    return true;
  }

  /** applies a lookup at buf[i]; the index to continue from, or -1 when nothing applied */
  private applyAt(lk: Lookup, buf: Slot[], i: number, depth: number): number {
    for (const st of lk.subtables) {
      const type = lk.lookupType === 7 ? st.lookupType ?? 0 : lk.lookupType;
      const s = lk.lookupType === 7 ? st.extension : st;
      if (!s) continue;
      const r = this.apply(type, s, lk, buf, i, depth);
      if (r >= 0) return r;
    }
    return -1;
  }

  private apply(type: number, s: Sub, lk: Lookup, buf: Slot[], i: number, depth: number): number {
    const g = buf[i].id;
    switch (type) {
      case 1: {
        const ci = coverageIndex(s.coverage, g);
        if (ci < 0) return -1;
        const id = s.substFormat === 1 ? (g + (s.deltaGlyphId ?? 0)) & 0xffff : s.substitute?.[ci];
        if (id === undefined) return -1;
        buf[i].id = id;
        return i + 1;
      }
      case 2: {
        const ci = coverageIndex(s.coverage, g);
        const seq = ci < 0 ? undefined : s.sequences?.[ci];
        if (!seq) return -1;
        if (buf.length + seq.length > this.limit) return -1;
        buf.splice(i, 1, ...seq.map((id) => ({ id, cluster: buf[i].cluster })));
        return i + seq.length;
      }
      case 3: {
        const ci = coverageIndex(s.coverage, g);
        const alt = ci < 0 ? undefined : s.alternateSets?.[ci];
        if (!alt?.length) return -1;
        buf[i].id = alt[0];
        return i + 1;
      }
      case 4: {
        const ci = coverageIndex(s.coverage, g);
        const set = ci < 0 ? undefined : s.ligatureSets?.[ci];
        if (!set) return -1;
        for (const lig of set) {
          const pos = this.matchInput(buf, i, lig.components.length + 1, (id, k) => id === lig.components[k - 1], lk);
          if (!pos) continue;
          buf[i].id = lig.ligGlyph;
          buf[i].cluster = Math.min(...pos.map((p) => buf[p].cluster));
          for (let k = pos.length - 1; k >= 1; k--) buf.splice(pos[k], 1);
          return i + 1;
        }
        return -1;
      }
      case 5:
        return this.context(s, lk, buf, i, depth);
      case 6:
        return this.chain(s, lk, buf, i, depth);
      default:
        return -1;
    }
  }

  private context(s: Sub, lk: Lookup, buf: Slot[], i: number, depth: number): number {
    const g = buf[i].id;
    if (s.substFormat === 1) {
      const ci = coverageIndex(s.coverage, g);
      for (const rule of (ci < 0 ? undefined : s.ruleSets?.[ci]) ?? []) {
        const pos = this.matchInput(buf, i, rule.input.length + 1, (id, k) => id === rule.input[k - 1], lk);
        if (pos) return this.records(buf, pos, rule.lookupRecords, depth);
      }
      return -1;
    }
    if (s.substFormat === 2) {
      if (coverageIndex(s.coverage, g) < 0) return -1;
      for (const rule of s.classSets?.[classOf(s.classDef, g)] ?? []) {
        const pos = this.matchInput(buf, i, rule.classes.length + 1, (id, k) => classOf(s.classDef, id) === rule.classes[k - 1], lk);
        if (pos) return this.records(buf, pos, rule.lookupRecords, depth);
      }
      return -1;
    }
    const cov = s.coverages ?? [];
    if (!cov.length || coverageIndex(cov[0], g) < 0) return -1;
    const pos = this.matchInput(buf, i, cov.length, (id, k) => coverageIndex(cov[k], id) >= 0, lk);
    return pos ? this.records(buf, pos, s.lookupRecords ?? [], depth) : -1;
  }

  private chain(s: Sub, lk: Lookup, buf: Slot[], i: number, depth: number): number {
    const g = buf[i].id;
    if (s.substFormat === 1 || s.substFormat === 2) {
      let rules: ChainRule[];
      let back: (id: number) => number, inp: (id: number) => number, ahead: (id: number) => number;
      if (s.substFormat === 1) {
        const ci = coverageIndex(s.coverage, g);
        rules = (ci < 0 ? undefined : s.chainRuleSets?.[ci]) ?? [];
        back = inp = ahead = (id) => id;
      } else {
        if (coverageIndex(s.coverage, g) < 0) return -1;
        rules = s.chainClassSet?.[classOf(s.inputClassDef, g)] ?? [];
        back = (id) => classOf(s.backtrackClassDef, id);
        inp = (id) => classOf(s.inputClassDef, id);
        ahead = (id) => classOf(s.lookaheadClassDef, id);
      }
      for (const rule of rules) {
        const pos = this.matchInput(buf, i, rule.input.length + 1, (id, k) => inp(id) === rule.input[k - 1], lk);
        if (!pos) continue;
        if (!this.matchBack(buf, i, rule.backtrack.length, (id, k) => back(id) === rule.backtrack[k], lk)) continue;
        if (!this.matchAhead(buf, pos[pos.length - 1], rule.lookahead.length, (id, k) => ahead(id) === rule.lookahead[k], lk)) continue;
        return this.records(buf, pos, rule.lookupRecords, depth);
      }
      return -1;
    }
    const input = s.inputCoverage ?? [], bt = s.backtrackCoverage ?? [], la = s.lookaheadCoverage ?? [];
    if (!input.length || coverageIndex(input[0], g) < 0) return -1;
    const pos = this.matchInput(buf, i, input.length, (id, k) => coverageIndex(input[k], id) >= 0, lk);
    if (!pos) return -1;
    if (!this.matchBack(buf, i, bt.length, (id, k) => coverageIndex(bt[k], id) >= 0, lk)) return -1;
    if (!this.matchAhead(buf, pos[pos.length - 1], la.length, (id, k) => coverageIndex(la[k], id) >= 0, lk)) return -1;
    return this.records(buf, pos, s.lookupRecords ?? [], depth);
  }

  /** nested lookups of a matched context; returns the index after the matched input */
  private records(buf: Slot[], pos: number[], recs: LookupRecord[], depth: number): number {
    let end = pos[pos.length - 1] + 1;
    if (depth >= MAX_DEPTH) return end;
    for (const rec of recs) {
      if (this.over()) return end;
      const at = pos[rec.sequenceIndex];
      const nested = this.gsub.lookups[rec.lookupListIndex];
      if (at === undefined || at >= buf.length || !nested) continue;
      const before = buf.length;
      this.applyAt(nested, buf, at, depth + 1);
      const delta = buf.length - before;
      if (delta) {
        for (let k = rec.sequenceIndex + 1; k < pos.length; k++) pos[k] += delta;
        end += delta;
      }
    }
    return Math.max(end, pos[0] + 1);
  }

  private reverse(buf: Slot[], lk: Lookup): void {
    for (let i = buf.length - 1; i >= 0; i--) {
      if (this.over()) return;
      if (this.skip(buf[i].id, lk)) continue;
      for (const st of lk.subtables) {
        const s = lk.lookupType === 7 ? st.extension : st;
        if (!s) continue;
        const ci = coverageIndex(s.coverage, buf[i].id);
        if (ci < 0) continue;
        const bt = s.backtrackCoverage ?? [], la = s.lookaheadCoverage ?? [];
        if (!this.matchBack(buf, i, bt.length, (id, k) => coverageIndex(bt[k], id) >= 0, lk)) continue;
        if (!this.matchAhead(buf, i, la.length, (id, k) => coverageIndex(la[k], id) >= 0, lk)) continue;
        const id = s.substitutes?.[ci];
        if (id !== undefined) buf[i].id = id;
        break;
      }
    }
  }
}

/** the OpenType script tag of a piece of text (the first letter decides) */
function scriptOf(text: string): string {
  for (const ch of text) {
    if (/\p{Script=Latin}/u.test(ch)) return 'latn';
    if (/\p{Script=Cyrillic}/u.test(ch)) return 'cyrl';
    if (/\p{Script=Greek}/u.test(ch)) return 'grek';
  }
  return 'latn';
}

/**
 * A parsed font file used for shaping, drawing and outlines. `key` names the
 * source (document font asset id, or the bundled font).
 */
export class OTFace {
  readonly upm: number;
  private gsub: Gsub | undefined;
  private gdef: Gdef | undefined;
  private shaped = new Map<string, ShapedGlyph[] | null>();
  private paths = new Map<number, string>();
  private featureSets = new Map<string, Set<string>>();
  private encodedList: Array<{ id: number; cp: number }> | null = null;

  constructor(readonly key: string, readonly font: Font) {
    this.upm = font.unitsPerEm || 1000;
    const t = font.tables as unknown as { gsub?: Gsub; gdef?: Gdef };
    this.gsub = t.gsub && Array.isArray(t.gsub.lookups) ? t.gsub : undefined;
    this.gdef = t.gdef;
  }

  private langSys(script: string): LangSys | undefined {
    const scripts = this.gsub?.scripts ?? [];
    const s = scripts.find((x) => x.tag === script) ?? scripts.find((x) => x.tag === 'DFLT') ?? scripts.find((x) => x.tag === 'latn') ?? scripts[0];
    return s?.script.defaultLangSys;
  }

  /** feature tags the font offers for a script (default language) */
  features(script = 'latn'): ReadonlySet<string> {
    let set = this.featureSets.get(script);
    if (!set) {
      set = new Set<string>();
      const ls = this.langSys(script);
      if (ls && this.gsub) for (const fi of ls.featureIndexes) {
        const f = this.gsub.features[fi];
        if (f) set.add(f.tag);
      }
      this.featureSets.set(script, set);
    }
    return set;
  }

  /** GSUB lookups for a set of feature tags, in lookup-list order */
  lookups(tags: ReadonlySet<string>, script = 'latn'): number[] {
    const ls = this.langSys(script);
    if (!ls || !this.gsub) return [];
    const ids = new Set<number>();
    const fis = [...ls.featureIndexes];
    if (ls.reqFeatureIndex !== undefined && ls.reqFeatureIndex !== 0xffff) fis.push(ls.reqFeatureIndex);
    for (const fi of fis) {
      const f = this.gsub.features[fi];
      if (f && (tags.has(f.tag) || fi === ls.reqFeatureIndex)) for (const l of f.feature.lookupListIndexes) ids.add(l);
    }
    return [...ids].sort((a, b) => a - b);
  }

  glyphIndex(ch: string): number {
    return this.font.charToGlyphIndex(ch);
  }

  advance(id: number): number {
    return this.font.glyphs.get(id)?.advanceWidth ?? 0;
  }

  /**
   * Glyphs for `text` with the given features. Null when a character has no
   * glyph in this font (the browser's font fallback draws it instead) or the
   * font's lookups exceed the work limits.
   */
  shape(text: string, features: readonly string[], kerning: boolean): ShapedGlyph[] | null {
    const key = `${kerning ? 1 : 0}|${features.join(',')}|${text}`;
    if (this.shaped.has(key)) return this.shaped.get(key)!;
    const res = this.doShape(text, features, kerning);
    if (this.shaped.size > 4000) this.shaped.clear();
    this.shaped.set(key, res);
    return res;
  }

  private doShape(text: string, features: readonly string[], kerning: boolean): ShapedGlyph[] | null {
    let buf: Slot[] | null = [];
    let i = 0;
    for (const ch of text) {
      const id = this.glyphIndex(ch);
      if (!id) return null;
      buf.push({ id, cluster: i });
      i += ch.length;
    }
    if (this.gsub) {
      const script = scriptOf(text);
      const tags = new Set<string>(REQUIRED);
      for (const f of features) {
        tags.add(f);
        for (const x of ALSO[f] ?? []) tags.add(x);
      }
      buf = new Substituter(this.gsub, this.gdef).run(buf, this.lookups(tags, script));
      if (!buf) return null;
    }
    const marks = this.gdef?.classDef;
    return buf.map((s, k) => {
      let adv = marks && classOf(marks, s.id) === 3 ? 0 : this.advance(s.id);
      if (kerning && k + 1 < buf!.length) adv += this.font.getKerningValue(s.id, buf![k + 1].id) || 0;
      return { id: s.id, cluster: s.cluster, advance: adv };
    });
  }

  /** every glyph with a character of its own (the Glyphs panel), in code point order */
  encoded(): Array<{ id: number; cp: number }> {
    if (!this.encodedList) {
      const out: Array<{ id: number; cp: number }> = [];
      const n = Math.min(this.font.numGlyphs || this.font.glyphs.length, 70000);
      for (let id = 1; id < n; id++) {
        const g = this.font.glyphs.get(id);
        for (const cp of g?.unicodes?.length ? g.unicodes : g?.unicode !== undefined ? [g.unicode] : []) if (cp > 0x1f) out.push({ id, cp });
      }
      this.encodedList = out.sort((a, b) => a.cp - b.cp);
    }
    return this.encodedList;
  }

  /**
   * Alternates of one character (Glyphs panel ▸ Alternates for Current
   * Selection): for each feature, the glyph it substitutes when it changes
   * the default one.
   */
  alternates(ch: string, tags: readonly string[]): Array<{ tag: string; id: number }> {
    const base = this.shape(ch, [], false);
    if (!base || base.length !== 1) return [];
    const out: Array<{ tag: string; id: number }> = [];
    for (const tag of tags) {
      if (!this.features(scriptOf(ch)).has(tag)) continue;
      const alt = this.shape(ch, [tag], false);
      if (alt?.length === 1 && alt[0].id !== base[0].id) out.push({ tag, id: alt[0].id });
    }
    return out;
  }

  /** a glyph's outline as SVG path data in font units, y downwards, origin on the baseline */
  pathData(id: number): string {
    let d = this.paths.get(id);
    if (d === undefined) {
      const g = this.font.glyphs.get(id);
      d = g ? g.getPath(0, 0, this.upm).toPathData(2) : '';
      if (this.paths.size > 5000) this.paths.clear();
      this.paths.set(id, d);
    }
    return d;
  }
}
