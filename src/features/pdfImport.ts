/**
 * PDF import (IO-15, Beta) — also used for PDF-compatible Illustrator (.ai) files.
 *
 * A partial, honest PDF reader: it parses the file structure (classic and
 * stream cross-reference tables, object streams, damaged-xref recovery) and
 * interprets page content streams into editable FORMATIVE objects:
 *   paths → path objects (fill, stroke, dash, caps/joins, fill rule)
 *   ExtGState → opacity and the 16 blend modes
 *   clipping paths → groups with a vector mask
 *   Form XObjects → recursed
 *   images (JPEG, Flate 8-bit Gray/RGB/CMYK, soft masks) → image objects
 *   text → editable point text (ToUnicode / simple encodings, Widths)
 * Everything it cannot represent is listed in the import report (shadings,
 * patterns, inline images, Type 3 fonts, …). Encrypted files are refused.
 * Input is untrusted: sizes, recursion and work are bounded.
 */
import { unzlibSync, inflateSync } from 'fflate';
import type { AssetMeta, BlendMode, FormativeDocument, ID, RGBA, SceneNode, Stroke, TextStyle } from '../core/document/types';
import { type Mat, IDENTITY, multiply } from '../core/geometry/matrix';
import type { PathGeometry, PathPoint, SubPath } from '../core/geometry/path';
import { createDocument, createGroup, createPath, createText, createImage, makeFill, makeStroke, solid, defaultTextStyle } from '../core/document/factory';
import { insertNode } from '../core/document/tree';
import { newId } from '../core/document/ids';
import type { Measurer } from '../engine/text/layout';
import { encodePng } from '../engine/raster/png';

export class PdfError extends Error {}

const LIMITS = { maxBytes: 512 * 1024 * 1024, maxInflated: 768 * 1024 * 1024, maxOps: 5_000_000, maxNodes: 200_000, maxDepth: 24, maxPages: 500, maxImagePixels: 16384 * 16384 };

// ── objects ─────────────────────────────────────────────────────────────────

type PdfObj = null | boolean | number | PdfName | PdfStr | PdfRef | PdfObj[] | PdfDict | PdfStream;
class PdfName {
  constructor(readonly v: string) {}
}
class PdfStr {
  constructor(readonly bytes: Uint8Array) {}
}
class PdfRef {
  constructor(readonly num: number, readonly gen: number) {}
}
class PdfDict {
  constructor(readonly map: Map<string, PdfObj>) {}
  get(k: string): PdfObj | undefined {
    return this.map.get(k);
  }
}
class PdfStream {
  constructor(readonly dict: PdfDict, readonly raw: Uint8Array) {}
}

const isWS = (c: number) => c === 0 || c === 9 || c === 10 || c === 12 || c === 13 || c === 32;
const isDelim = (c: number) => c === 40 || c === 41 || c === 60 || c === 62 || c === 91 || c === 93 || c === 123 || c === 125 || c === 47 || c === 37;

class Lexer {
  constructor(readonly b: Uint8Array, public p = 0) {}
  skipWS(): void {
    const b = this.b;
    for (;;) {
      while (this.p < b.length && isWS(b[this.p])) this.p++;
      if (b[this.p] === 37) {
        while (this.p < b.length && b[this.p] !== 10 && b[this.p] !== 13) this.p++;
      } else return;
    }
  }
  /** next token as a raw keyword/number/etc., or a parsed object for strings/names/arrays/dicts */
  token(): PdfObj | { kw: string } | undefined {
    this.skipWS();
    const b = this.b;
    if (this.p >= b.length) return undefined;
    const c = b[this.p];
    if (c === 47) {
      // name
      this.p++;
      let s = '';
      while (this.p < b.length && !isWS(b[this.p]) && !isDelim(b[this.p])) {
        if (b[this.p] === 35 && this.p + 2 < b.length) {
          s += String.fromCharCode(parseInt(String.fromCharCode(b[this.p + 1], b[this.p + 2]), 16) || 0);
          this.p += 3;
        } else s += String.fromCharCode(b[this.p++]);
      }
      return new PdfName(s);
    }
    if (c === 40) return this.literal();
    if (c === 60) {
      if (b[this.p + 1] === 60) {
        this.p += 2;
        return { kw: '<<' };
      }
      return this.hex();
    }
    if (c === 62 && b[this.p + 1] === 62) {
      this.p += 2;
      return { kw: '>>' };
    }
    if (c === 91 || c === 93 || c === 123 || c === 125) {
      this.p++;
      return { kw: String.fromCharCode(c) };
    }
    let s = '';
    while (this.p < b.length && !isWS(b[this.p]) && !isDelim(b[this.p])) s += String.fromCharCode(b[this.p++]);
    if (!s) {
      this.p++;
      return { kw: '' };
    }
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(s)) return parseFloat(s);
    if (s === 'true') return true;
    if (s === 'false') return false;
    if (s === 'null') return null;
    return { kw: s };
  }
  private literal(): PdfStr {
    const b = this.b;
    this.p++;
    const out: number[] = [];
    let depth = 1;
    while (this.p < b.length) {
      const c = b[this.p++];
      if (c === 92) {
        const n = b[this.p++];
        const map: Record<number, number> = { 110: 10, 114: 13, 116: 9, 98: 8, 102: 12, 40: 40, 41: 41, 92: 92 };
        if (n in map) out.push(map[n]);
        else if (n >= 48 && n <= 55) {
          let v = n - 48;
          for (let k = 0; k < 2 && b[this.p] >= 48 && b[this.p] <= 55; k++) v = v * 8 + (b[this.p++] - 48);
          out.push(v & 255);
        } else if (n === 13) {
          if (b[this.p] === 10) this.p++;
        } else if (n !== 10) out.push(n);
      } else if (c === 40) {
        depth++;
        out.push(c);
      } else if (c === 41) {
        if (--depth === 0) break;
        out.push(c);
      } else out.push(c);
    }
    return new PdfStr(Uint8Array.from(out));
  }
  private hex(): PdfStr {
    const b = this.b;
    this.p++;
    let s = '';
    while (this.p < b.length && b[this.p] !== 62) {
      if (!isWS(b[this.p])) s += String.fromCharCode(b[this.p]);
      this.p++;
    }
    this.p++;
    if (s.length % 2) s += '0';
    const out = new Uint8Array(s.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(s.substr(i * 2, 2), 16) || 0;
    return new PdfStr(out);
  }
}

/** Parse one object at the lexer position (references `n g R` resolved syntactically). */
function parseObject(lx: Lexer, depth = 0): PdfObj {
  if (depth > 64) throw new PdfError('PDF object nesting is too deep.');
  const t = lx.token();
  if (t === undefined) throw new PdfError('Unexpected end of PDF data.');
  if (t instanceof PdfName || t instanceof PdfStr || t === null || typeof t === 'boolean') return t;
  if (typeof t === 'number') {
    // maybe a reference: n g R
    const save = lx.p;
    const t2 = lx.token();
    if (typeof t2 === 'number' && Number.isInteger(t) && Number.isInteger(t2)) {
      const t3 = lx.token();
      if (t3 && typeof t3 === 'object' && 'kw' in t3 && t3.kw === 'R') return new PdfRef(t, t2);
    }
    lx.p = save;
    return t;
  }
  if ('kw' in (t as object)) {
    const kw = (t as { kw: string }).kw;
    if (kw === '[') {
      const arr: PdfObj[] = [];
      for (;;) {
        lx.skipWS();
        if (lx.b[lx.p] === 93) {
          lx.p++;
          return arr;
        }
        if (lx.p >= lx.b.length) throw new PdfError('Unterminated PDF array.');
        arr.push(parseObject(lx, depth + 1));
      }
    }
    if (kw === '<<') {
      const map = new Map<string, PdfObj>();
      for (;;) {
        lx.skipWS();
        if (lx.b[lx.p] === 62 && lx.b[lx.p + 1] === 62) {
          lx.p += 2;
          return new PdfDict(map);
        }
        if (lx.p >= lx.b.length) throw new PdfError('Unterminated PDF dictionary.');
        const k = lx.token();
        if (!(k instanceof PdfName)) throw new PdfError('Damaged PDF dictionary.');
        map.set(k.v, parseObject(lx, depth + 1));
      }
    }
  }
  return null;
}

// ── filters ────────────────────────────────────────────────────────────────

class Budget {
  inflated = 0;
  ops = 0;
  nodes = 0;
}

function unpredict(data: Uint8Array, parms: PdfDict | null): Uint8Array {
  const pred = num(parms?.get('Predictor'), 1);
  if (pred < 10) return data;
  const colors = num(parms?.get('Colors'), 1), bpc = num(parms?.get('BitsPerComponent'), 8), cols = num(parms?.get('Columns'), 1);
  const bpp = Math.max(1, Math.ceil((colors * bpc) / 8));
  const rowLen = Math.ceil((colors * bpc * cols) / 8);
  const rows = Math.floor(data.length / (rowLen + 1));
  const out = new Uint8Array(rows * rowLen);
  for (let r = 0; r < rows; r++) {
    const f = data[r * (rowLen + 1)];
    for (let i = 0; i < rowLen; i++) {
      const v = data[r * (rowLen + 1) + 1 + i];
      const a = i >= bpp ? out[r * rowLen + i - bpp] : 0;
      const up = r > 0 ? out[(r - 1) * rowLen + i] : 0;
      const c = i >= bpp && r > 0 ? out[(r - 1) * rowLen + i - bpp] : 0;
      let p = 0;
      if (f === 1) p = a;
      else if (f === 2) p = up;
      else if (f === 3) p = (a + up) >> 1;
      else if (f === 4) {
        const pa = Math.abs(up - c), pb = Math.abs(a - c), pc = Math.abs(a + up - 2 * c);
        p = pa <= pb && pa <= pc ? a : pb <= pc ? up : c;
      }
      out[r * rowLen + i] = (v + p) & 255;
    }
  }
  return out;
}

function ascii85(data: Uint8Array): Uint8Array {
  const out: number[] = [];
  let tuple = 0, n = 0;
  for (let i = 0; i < data.length; i++) {
    const c = data[i];
    if (c === 126) break; // ~>
    if (isWS(c)) continue;
    if (c === 122 && n === 0) {
      out.push(0, 0, 0, 0);
      continue;
    }
    tuple = tuple * 85 + (c - 33);
    if (++n === 5) {
      out.push((tuple >>> 24) & 255, (tuple >>> 16) & 255, (tuple >>> 8) & 255, tuple & 255);
      tuple = 0;
      n = 0;
    }
  }
  if (n) {
    for (let k = n; k < 5; k++) tuple = tuple * 85 + 84;
    const bytes = [(tuple >>> 24) & 255, (tuple >>> 16) & 255, (tuple >>> 8) & 255, tuple & 255];
    out.push(...bytes.slice(0, n - 1));
  }
  return Uint8Array.from(out);
}

/** Decode a stream; returns null (with `why`) for filters we pass through or do not support. */
function decodeStream(doc: PdfFile, st: PdfStream, keepDct = false): { data: Uint8Array; dct: boolean } {
  const f = doc.resolve(st.dict.get('Filter'));
  const filters = (Array.isArray(f) ? f : f ? [f] : []).map((x) => (doc.resolve(x) as PdfName)?.v);
  const p = doc.resolve(st.dict.get('DecodeParms'));
  const parmsList = (Array.isArray(p) ? p : [p]).map((x) => doc.resolve(x) as PdfDict | null);
  let data = st.raw;
  for (let i = 0; i < filters.length; i++) {
    const name = filters[i];
    if (name === 'FlateDecode' || name === 'Fl') {
      let out: Uint8Array;
      try {
        out = unzlibSync(data);
      } catch {
        try {
          out = inflateSync(data.subarray(2));
        } catch {
          throw new PdfError('A compressed PDF stream is damaged.');
        }
      }
      doc.budget.inflated += out.length;
      if (doc.budget.inflated > LIMITS.maxInflated) throw new PdfError('PDF expands beyond safe limits.');
      data = unpredict(out, parmsList[i] instanceof PdfDict ? (parmsList[i] as PdfDict) : null);
    } else if (name === 'ASCIIHexDecode' || name === 'AHx') {
      const s = new TextDecoder('latin1').decode(data).replace(/[^0-9a-fA-F]/g, '');
      data = Uint8Array.from((s.length % 2 ? s + '0' : s).match(/.{2}/g) ?? [], (h) => parseInt(h, 16));
    } else if (name === 'ASCII85Decode' || name === 'A85') data = ascii85(data);
    else if ((name === 'DCTDecode' || name === 'DCT') && keepDct && i === filters.length - 1) return { data, dct: true };
    else throw new PdfError(`unsupported filter ${name}`);
  }
  return { data, dct: false };
}

const num = (o: PdfObj | undefined, d = 0): number => (typeof o === 'number' && Number.isFinite(o) ? o : d);

// ── file structure ─────────────────────────────────────────────────────────

class PdfFile {
  readonly offsets = new Map<number, number>(); // obj num → byte offset
  readonly inStream = new Map<number, [number, number]>(); // obj num → [objstm num, index]
  readonly cache = new Map<number, PdfObj>();
  trailer: PdfDict = new PdfDict(new Map());
  readonly budget = new Budget();
  repaired = false;

  constructor(readonly b: Uint8Array) {
    if (b.length > LIMITS.maxBytes) throw new PdfError('PDF file is too large.');
    const head = new TextDecoder('latin1').decode(b.subarray(0, 1024));
    if (!head.includes('%PDF-')) throw new PdfError('Not a PDF file.');
    try {
      this.readXref();
    } catch {
      this.repair();
    }
    if (!this.trailer.get('Root')) this.repair();
    if (this.trailer.get('Encrypt')) throw new PdfError('Encrypted PDF files are not supported.');
  }

  private readXref(): void {
    const tail = new TextDecoder('latin1').decode(this.b.subarray(Math.max(0, this.b.length - 2048)));
    const m = /startxref\s+(\d+)/.exec(tail.slice(tail.lastIndexOf('startxref')));
    if (!m) throw new PdfError('no startxref');
    let off: number | null = parseInt(m[1], 10);
    const seen = new Set<number>();
    let first = true;
    while (off !== null && !seen.has(off) && off < this.b.length) {
      seen.add(off);
      const lx = new Lexer(this.b, off);
      const t = lx.token();
      let trailer: PdfDict;
      if (t && typeof t === 'object' && 'kw' in t && t.kw === 'xref') {
        for (;;) {
          const a = lx.token();
          if (a && typeof a === 'object' && 'kw' in a && a.kw === 'trailer') break;
          const count = lx.token();
          if (typeof a !== 'number' || typeof count !== 'number') throw new PdfError('bad xref');
          for (let i = 0; i < count; i++) {
            const o = lx.token(), g = lx.token(), k = lx.token();
            const n = a + i;
            if (typeof o === 'number' && k && typeof k === 'object' && 'kw' in k && k.kw === 'n' && !this.offsets.has(n) && !this.inStream.has(n)) this.offsets.set(n, o);
            void g;
          }
        }
        trailer = parseObject(lx) as PdfDict;
        // hybrid files: an additional xref stream
        const xs = trailer.get('XRefStm');
        if (typeof xs === 'number') this.readXrefStream(xs);
      } else {
        const d = this.readXrefStream(off);
        trailer = d;
      }
      if (first) this.trailer = trailer;
      first = false;
      const prev = trailer.get('Prev');
      off = typeof prev === 'number' ? prev : null;
    }
  }

  private readXrefStream(off: number): PdfDict {
    const st = this.parseIndirectAt(off);
    if (!(st instanceof PdfStream)) throw new PdfError('bad xref stream');
    const W = (st.dict.get('W') as number[]).map((x) => num(x));
    const size = num(st.dict.get('Size'));
    const index = (st.dict.get('Index') as number[] | undefined) ?? [0, size];
    const data = decodeStream(this, st).data;
    const rec = W[0] + W[1] + W[2];
    let p = 0;
    const field = (w: number, d: number) => {
      if (!w) return d;
      let v = 0;
      for (let k = 0; k < w; k++) v = v * 256 + data[p++];
      return v;
    };
    for (let s = 0; s < index.length; s += 2) {
      for (let i = 0; i < index[s + 1] && p + rec <= data.length; i++) {
        const n = index[s] + i;
        const type = field(W[0], 1), f2 = field(W[1], 0), f3 = field(W[2], 0);
        if (this.offsets.has(n) || this.inStream.has(n)) continue;
        if (type === 1) this.offsets.set(n, f2);
        else if (type === 2) this.inStream.set(n, [f2, f3]);
      }
    }
    return st.dict;
  }

  /** Damaged cross-reference: find every "n g obj" and the trailer by scanning. */
  private repair(): void {
    this.repaired = true;
    this.offsets.clear();
    this.inStream.clear();
    const s = new TextDecoder('latin1').decode(this.b);
    const re = /(\d+)\s+(\d+)\s+obj\b/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(s))) this.offsets.set(parseInt(m[1], 10), m.index);
    let root: PdfObj | undefined;
    const tr = s.lastIndexOf('trailer');
    if (tr >= 0) {
      try {
        const lx = new Lexer(this.b, tr + 7);
        const d = parseObject(lx);
        if (d instanceof PdfDict) {
          this.trailer = d;
          root = d.get('Root');
        }
      } catch {
        /* keep scanning */
      }
    }
    if (!root) {
      for (const n of this.offsets.keys()) {
        const o = this.get(n);
        if (o instanceof PdfStream && (o.dict.get('Type') as PdfName)?.v === 'XRef' && o.dict.get('Root')) {
          this.trailer = o.dict;
          break;
        }
        if (o instanceof PdfDict && (o.get('Type') as PdfName)?.v === 'Catalog') {
          this.trailer = new PdfDict(new Map([['Root', new PdfRef(n, 0)]]));
          break;
        }
      }
    }
    if (!this.trailer.get('Root')) throw new PdfError('The PDF structure is damaged beyond repair.');
  }

  private parseIndirectAt(off: number): PdfObj {
    const lx = new Lexer(this.b, off);
    lx.token();
    lx.token();
    const kw = lx.token();
    if (!(kw && typeof kw === 'object' && 'kw' in kw && kw.kw === 'obj')) throw new PdfError('bad object');
    const obj = parseObject(lx);
    lx.skipWS();
    if (obj instanceof PdfDict && new TextDecoder('latin1').decode(this.b.subarray(lx.p, lx.p + 6)) === 'stream') {
      let p = lx.p + 6;
      if (this.b[p] === 13) p++;
      if (this.b[p] === 10) p++;
      let len = this.resolve(obj.get('Length'));
      let end = typeof len === 'number' ? p + len : -1;
      const tail = new TextDecoder('latin1').decode(this.b.subarray(Math.max(0, end), Math.max(0, end) + 20));
      if (end < 0 || end > this.b.length || !/^\s*endstream/.test(tail)) {
        // wrong /Length: search for endstream
        const idx = indexOf(this.b, 'endstream', p);
        if (idx < 0) throw new PdfError('Unterminated PDF stream.');
        end = idx;
        while (end > p && (this.b[end - 1] === 10 || this.b[end - 1] === 13)) end--;
        len = end - p;
      }
      return new PdfStream(obj, this.b.subarray(p, end));
    }
    return obj;
  }

  get(n: number): PdfObj {
    if (this.cache.has(n)) return this.cache.get(n)!;
    this.cache.set(n, null); // cycle guard
    let o: PdfObj = null;
    try {
      const off = this.offsets.get(n);
      if (off !== undefined) o = this.parseIndirectAt(off);
      else {
        const loc = this.inStream.get(n);
        if (loc) {
          const st = this.get(loc[0]);
          if (st instanceof PdfStream) {
            const data = decodeStream(this, st).data;
            const N = num(st.dict.get('N')), first = num(st.dict.get('First'));
            const lx = new Lexer(data, 0);
            const pairs: number[] = [];
            for (let i = 0; i < N * 2; i++) pairs.push(num(lx.token() as PdfObj));
            for (let i = 0; i < N; i++) if (pairs[i * 2] === n) o = parseObject(new Lexer(data, first + pairs[i * 2 + 1]));
          }
        }
      }
    } catch {
      o = null;
    }
    this.cache.set(n, o);
    return o;
  }

  resolve(o: PdfObj | undefined, depth = 0): PdfObj {
    if (o instanceof PdfRef && depth < 32) return this.resolve(this.get(o.num), depth + 1);
    return o === undefined ? null : o;
  }
  dict(o: PdfObj | undefined): PdfDict | null {
    const r = this.resolve(o);
    if (r instanceof PdfDict) return r;
    if (r instanceof PdfStream) return r.dict;
    return null;
  }
}

function indexOf(b: Uint8Array, s: string, from: number): number {
  const first = s.charCodeAt(0);
  outer: for (let i = from; i <= b.length - s.length; i++) {
    if (b[i] !== first) continue;
    for (let k = 1; k < s.length; k++) if (b[i + k] !== s.charCodeAt(k)) continue outer;
    return i;
  }
  return -1;
}

// ── fonts and text decoding ────────────────────────────────────────────────

const WIN_ANSI_EXTRA: Record<number, number> = { 128: 0x20ac, 130: 0x201a, 131: 0x192, 132: 0x201e, 133: 0x2026, 134: 0x2020, 135: 0x2021, 136: 0x2c6, 137: 0x2030, 138: 0x160, 139: 0x2039, 140: 0x152, 142: 0x17d, 145: 0x2018, 146: 0x2019, 147: 0x201c, 148: 0x201d, 149: 0x2022, 150: 0x2013, 151: 0x2014, 152: 0x2dc, 153: 0x2122, 154: 0x161, 155: 0x203a, 156: 0x153, 158: 0x17e, 159: 0x178 };
const GLYPH_NAMES: Record<string, number> = { space: 32, quotesingle: 39, grave: 96, bullet: 0x2022, endash: 0x2013, emdash: 0x2014, quoteleft: 0x2018, quoteright: 0x2019, quotedblleft: 0x201c, quotedblright: 0x201d, ellipsis: 0x2026, fi: 0xfb01, fl: 0xfb02, Euro: 0x20ac };

interface FontInfo {
  family: string;
  weight: number;
  italic: boolean;
  twoByte: boolean;
  toUni: Map<number, string> | null;
  diff: Map<number, string> | null;
  widths: (code: number) => number; // in 1/1000 em
  type3: boolean;
}

function parseCMap(data: Uint8Array): Map<number, string> {
  const s = new TextDecoder('latin1').decode(data);
  const map = new Map<number, string>();
  const hexToStr = (h: string) => {
    let out = '';
    for (let i = 0; i + 4 <= h.length; i += 4) out += String.fromCharCode(parseInt(h.substr(i, 4), 16));
    if (h.length % 4 === 2) out += String.fromCharCode(parseInt(h.slice(-2), 16));
    return out;
  };
  for (const block of s.split('beginbfchar').slice(1)) {
    const body = block.split('endbfchar')[0];
    for (const m of body.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g)) map.set(parseInt(m[1], 16), hexToStr(m[2]));
  }
  for (const block of s.split('beginbfrange').slice(1)) {
    const body = block.split('endbfrange')[0];
    for (const m of body.matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<([0-9a-fA-F]*)>|\[([^\]]*)\])/g)) {
      const lo = parseInt(m[1], 16), hi = parseInt(m[2], 16);
      if (hi - lo > 65535) continue;
      if (m[4] !== undefined) {
        const base = hexToStr(m[4]);
        const last = base.charCodeAt(base.length - 1);
        for (let c = lo; c <= hi; c++) map.set(c, base.slice(0, -1) + String.fromCharCode(last + (c - lo)));
      } else {
        const items = [...(m[5] ?? '').matchAll(/<([0-9a-fA-F]*)>/g)].map((x) => hexToStr(x[1]));
        for (let c = lo; c <= hi && c - lo < items.length; c++) map.set(c, items[c - lo]);
      }
    }
  }
  return map;
}

function fontInfo(file: PdfFile, fd: PdfDict | null, cache: Map<PdfDict, FontInfo>): FontInfo {
  if (fd && cache.has(fd)) return cache.get(fd)!;
  const sub = (file.resolve(fd?.get('Subtype')) as PdfName)?.v ?? 'Type1';
  const baseRaw = (file.resolve(fd?.get('BaseFont')) as PdfName)?.v ?? 'Helvetica';
  const base = baseRaw.replace(/^[A-Z]{6}\+/, '');
  const lower = base.toLowerCase();
  const weight = /black|heavy/.test(lower) ? 900 : /extrabold|ultrabold/.test(lower) ? 800 : /semibold|demibold/.test(lower) ? 600 : /bold/.test(lower) ? 700 : /light/.test(lower) ? 300 : 400;
  const italic = /italic|oblique/.test(lower);
  const fam0 = base.split(/[-,]/)[0].replace(/(MT|PS|Std|Pro)$/, '').replace(/([a-z])([A-Z])/g, '$1 $2');
  const generic = /times|serif|mincho|song|ming/i.test(base) && !/sans/i.test(base) ? 'serif' : /courier|mono/i.test(base) ? 'monospace' : 'sans-serif';
  const family = `"${fam0}", ${generic === 'serif' ? '"Noto Serif TC", ' : '"Noto Sans TC", '}${generic}`;
  const tu = file.resolve(fd?.get('ToUnicode'));
  let toUni: Map<number, string> | null = null;
  if (tu instanceof PdfStream) {
    try {
      toUni = parseCMap(decodeStream(file, tu).data);
    } catch {
      toUni = null;
    }
  }
  let diff: Map<number, string> | null = null;
  const enc = file.resolve(fd?.get('Encoding'));
  if (enc instanceof PdfDict) {
    const d = file.resolve(enc.get('Differences'));
    if (Array.isArray(d)) {
      diff = new Map();
      let code = 0;
      for (const x of d) {
        const v = file.resolve(x);
        if (typeof v === 'number') code = v;
        else if (v instanceof PdfName) diff.set(code++, v.v);
      }
    }
  }
  const twoByte = sub === 'Type0';
  let widths: (c: number) => number = () => 500;
  if (twoByte) {
    const desc = file.resolve((file.resolve(fd?.get('DescendantFonts')) as PdfObj[] | null)?.[0]);
    const dd = desc instanceof PdfDict ? desc : null;
    const dw = num(file.resolve(dd?.get('DW')), 1000);
    const W = file.resolve(dd?.get('W'));
    const wm = new Map<number, number>();
    if (Array.isArray(W)) {
      for (let i = 0; i < W.length && wm.size < 100000; ) {
        const c0 = num(file.resolve(W[i]));
        const nx = file.resolve(W[i + 1]);
        if (Array.isArray(nx)) {
          nx.forEach((w, k) => wm.set(c0 + k, num(file.resolve(w), dw)));
          i += 2;
        } else {
          const c1 = num(nx), w = num(file.resolve(W[i + 2]), dw);
          for (let c = c0; c <= c1 && c - c0 < 65536; c++) wm.set(c, w);
          i += 3;
        }
      }
    }
    widths = (c) => wm.get(c) ?? dw;
  } else {
    const fc = num(file.resolve(fd?.get('FirstChar')), 0);
    const W = file.resolve(fd?.get('Widths'));
    const fdesc = file.dict(fd?.get('FontDescriptor'));
    const missing = num(file.resolve(fdesc?.get('MissingWidth')), 0);
    if (Array.isArray(W)) widths = (c) => num(file.resolve(W[c - fc]), missing || 500);
  }
  const info: FontInfo = { family, weight, italic, twoByte, toUni, diff, widths, type3: sub === 'Type3' };
  if (fd) cache.set(fd, info);
  return info;
}

function decodeText(f: FontInfo, bytes: Uint8Array): Array<{ code: number; text: string }> {
  const out: Array<{ code: number; text: string }> = [];
  const step = f.twoByte ? 2 : 1;
  for (let i = 0; i + step <= bytes.length; i += step) {
    const code = f.twoByte ? (bytes[i] << 8) | bytes[i + 1] : bytes[i];
    let text = f.toUni?.get(code);
    if (text === undefined && !f.twoByte) {
      const g = f.diff?.get(code);
      if (g) text = g in GLYPH_NAMES ? String.fromCodePoint(GLYPH_NAMES[g]) : /^uni([0-9A-F]{4})$/i.test(g) ? String.fromCharCode(parseInt(g.slice(3), 16)) : g.length === 1 ? g : '';
      else text = String.fromCharCode(WIN_ANSI_EXTRA[code] ?? code);
    }
    out.push({ code, text: text ?? '' });
  }
  return out;
}

// ── content interpretation ─────────────────────────────────────────────────

const BM: Record<string, BlendMode> = {
  Normal: 'normal', Compatible: 'normal', Multiply: 'multiply', Screen: 'screen', Overlay: 'overlay', Darken: 'darken', Lighten: 'lighten', ColorDodge: 'color-dodge', ColorBurn: 'color-burn',
  HardLight: 'hard-light', SoftLight: 'soft-light', Difference: 'difference', Exclusion: 'exclusion', Hue: 'hue', Saturation: 'saturation', Color: 'color', Luminosity: 'luminosity',
};

interface GState {
  ctm: Mat;
  fill: RGBA;
  stroke: RGBA;
  fillSpace: number; // components
  strokeSpace: number;
  lineWidth: number;
  cap: Stroke['cap'];
  join: Stroke['join'];
  miter: number;
  dash: number[];
  dashPhase: number;
  fillAlpha: number;
  strokeAlpha: number;
  blend: BlendMode;
  container: ID;
  // text
  font: FontInfo | null;
  fontSize: number;
  charSpace: number;
  wordSpace: number;
  hScale: number;
  leading: number;
  rise: number;
  render: number;
}

/** PDF matrix product "a × b" (apply a, then b) in FORMATIVE's column convention. */
const pdfMul = (a: Mat, b: Mat): Mat => multiply(b, a);
// copies: the operand array is reused for the next operator
const toMat = (a: PdfObj[] | null | undefined): Mat | null => (Array.isArray(a) && a.length === 6 && a.every((x) => typeof x === 'number' && Number.isFinite(x)) ? ([...a] as unknown as Mat) : null);
const cmyk = (c: number, m: number, y: number, k: number): RGBA => ({ r: 255 * (1 - c) * (1 - k), g: 255 * (1 - m) * (1 - k), b: 255 * (1 - y) * (1 - k), a: 1 });
const clamp01 = (v: number) => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);
function colorFrom(vals: number[]): RGBA {
  const v = vals.map(clamp01);
  if (v.length >= 4) return cmyk(v[0], v[1], v[2], v[3]);
  if (v.length === 3) return { r: v[0] * 255, g: v[1] * 255, b: v[2] * 255, a: 1 };
  return { r: v[0] * 255, g: v[0] * 255, b: v[0] * 255, a: 1 };
}

export interface PdfImportImage {
  id: string;
  bytes: Uint8Array;
  mime: string;
  width: number;
  height: number;
}
export interface PdfImportResult {
  doc: FormativeDocument;
  images: PdfImportImage[];
  report: string[];
  pages: number;
}

/**
 * Parse PDF bytes into a FORMATIVE document (1 pt = 1 px, one artboard per
 * page). Image assets are returned separately: the caller registers them
 * (sha-256, decoding) because that is asynchronous.
 */
export function parsePdfToDocument(bytes: Uint8Array, name: string, measurer: Measurer): PdfImportResult {
  const file = new PdfFile(bytes);
  const report = new Set<string>();
  if (file.repaired) report.add('The PDF cross-reference table was damaged; objects were recovered by scanning the file.');
  const catalog = file.dict(file.trailer.get('Root'));
  if (!catalog) throw new PdfError('The PDF has no document catalog.');
  // page tree
  const pages: PdfDict[] = [];
  const inherited = new Map<PdfDict, { res: PdfDict | null; mb: number[] | null; rot: number }>();
  const walk = (node: PdfDict | null, res: PdfDict | null, mb: number[] | null, rot: number, depth: number) => {
    if (!node || depth > 64 || pages.length >= LIMITS.maxPages) return;
    const r = file.dict(node.get('Resources')) ?? res;
    const m = (file.resolve(node.get('MediaBox')) as number[] | null) ?? mb;
    const ro = typeof file.resolve(node.get('Rotate')) === 'number' ? (file.resolve(node.get('Rotate')) as number) : rot;
    const type = (file.resolve(node.get('Type')) as PdfName)?.v;
    const kids = file.resolve(node.get('Kids'));
    if (type === 'Pages' || Array.isArray(kids)) {
      for (const k of (kids as PdfObj[]) ?? []) walk(file.dict(k), r, m, ro, depth + 1);
    } else {
      pages.push(node);
      inherited.set(node, { res: r, mb: m, rot: ro });
    }
  };
  walk(file.dict(catalog.get('Pages')), null, null, 0, 0);
  if (!pages.length) throw new PdfError('The PDF has no pages.');
  if (pages.length >= LIMITS.maxPages) report.add(`Only the first ${LIMITS.maxPages} pages were imported.`);

  let doc = createDocument({ name: name.replace(/\.(pdf|ai)$/i, ''), width: 100, height: 100, ppi: 72, units: 'pt' } as Parameters<typeof createDocument>[0]);
  doc = { ...doc, artboards: [] };
  const images: PdfImportImage[] = [];
  const fontCache = new Map<PdfDict, FontInfo>();
  const imageCache = new Map<PdfStream, PdfImportImage | null>();
  let offX = 0;

  const addNode = (n: SceneNode, parent: ID) => {
    if (++file.budget.nodes > LIMITS.maxNodes) throw new PdfError('The PDF contains too many objects to import.');
    doc = insertNode(doc, n, parent);
  };

  pages.forEach((pg, pi) => {
    const inh = inherited.get(pg)!;
    const box = ((file.resolve(pg.get('CropBox')) as number[] | null) ?? inh.mb ?? [0, 0, 612, 792]).map((x) => num(file.resolve(x)));
    const [x0, y0, x1, y1] = [Math.min(box[0], box[2]), Math.min(box[1], box[3]), Math.max(box[0], box[2]), Math.max(box[1], box[3])];
    const rot = (((inh.rot % 360) + 360) % 360) as 0 | 90 | 180 | 270;
    const w0 = x1 - x0, h0 = y1 - y0;
    const W = rot === 90 || rot === 270 ? h0 : w0, H = rot === 90 || rot === 270 ? w0 : h0;
    if (!(W > 0 && H > 0) || W > 1e6 || H > 1e6) {
      report.add(`Page ${pi + 1} has an invalid size and was skipped.`);
      return;
    }
    doc = { ...doc, artboards: [...doc.artboards, { id: newId('ab'), name: `Page ${pi + 1}`, x: offX, y: 0, width: W, height: H, background: { r: 255, g: 255, b: 255, a: 1 } }] };
    // PDF user space (y up) → page space (y down) → world (offset)
    let base: Mat = [1, 0, 0, -1, -x0, y1];
    if (rot === 90) base = [0, 1, 1, 0, -y0, -x0];
    else if (rot === 180) base = [-1, 0, 0, 1, x1, -y0];
    else if (rot === 270) base = [0, -1, -1, 0, y1, x1];
    base = multiply([1, 0, 0, 1, offX, 0], base);
    const group = createGroup(`Page ${pi + 1}`);
    addNode(group, doc.rootId);
    const gs: GState = {
      ctm: base, fill: { r: 0, g: 0, b: 0, a: 1 }, stroke: { r: 0, g: 0, b: 0, a: 1 }, fillSpace: 1, strokeSpace: 1, lineWidth: 1, cap: 'butt', join: 'miter', miter: 10, dash: [], dashPhase: 0,
      fillAlpha: 1, strokeAlpha: 1, blend: 'normal', container: group.id, font: null, fontSize: 12, charSpace: 0, wordSpace: 0, hScale: 1, leading: 0, rise: 0, render: 0,
    };
    const contents = file.resolve(pg.get('Contents'));
    const parts = (Array.isArray(contents) ? contents : [contents]).map((c) => file.resolve(c)).filter((c): c is PdfStream => c instanceof PdfStream);
    const chunks: Uint8Array[] = [];
    for (const c of parts) {
      try {
        chunks.push(decodeStream(file, c).data);
      } catch (e) {
        report.add(`Part of page ${pi + 1} could not be decoded (${(e as Error).message}).`);
      }
    }
    const total = chunks.reduce((a, c) => a + c.length + 1, 0);
    const content = new Uint8Array(total);
    let o = 0;
    for (const c of chunks) {
      content.set(c, o);
      o += c.length;
      content[o++] = 10;
    }
    interpret(content, inh.res, gs, 0);
    offX += W + 40;
  });

  // ── interpreter (closure over doc/report) ──
  function interpret(data: Uint8Array, res: PdfDict | null, start: GState, depth: number): void {
    if (depth > LIMITS.maxDepth) {
      report.add('Deeply nested form objects were skipped.');
      return;
    }
    const lx = new Lexer(data);
    const stack: GState[] = [];
    let g: GState = { ...start, dash: start.dash.slice() };
    const ops: PdfObj[] = [];
    let path: SubPath[] = [];
    let cur: SubPath | null = null;
    let cx = 0, cy = 0, sx = 0, sy = 0;
    let pendingClip: 'nonzero' | 'evenodd' | null = null;
    // text state
    let tm: Mat = IDENTITY, tlm: Mat = IDENTITY;
    let lastText: { node: ID; endX: number; y: Mat; style: string } | null = null;

    const P = (x: number, y: number) => {
      const m = g.ctm;
      return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] };
    };
    const corner = (x: number, y: number): PathPoint => {
      const q = P(x, y);
      return { x: q.x, y: q.y, inX: q.x, inY: q.y, outX: q.x, outY: q.y, kind: 'corner' };
    };
    const moveTo = (x: number, y: number) => {
      cur = { closed: false, points: [corner(x, y)] };
      path.push(cur);
      cx = sx = x;
      cy = sy = y;
    };
    const lineTo = (x: number, y: number) => {
      if (!cur) moveTo(cx, cy);
      cur!.points.push(corner(x, y));
      cx = x;
      cy = y;
    };
    const curveTo = (x1: number, y1: number, x2: number, y2: number, x3: number, y3: number) => {
      if (!cur) moveTo(cx, cy);
      const last = cur!.points[cur!.points.length - 1];
      const a = P(x1, y1), b = P(x2, y2), c = P(x3, y3);
      last.outX = a.x;
      last.outY = a.y;
      cur!.points.push({ x: c.x, y: c.y, inX: b.x, inY: b.y, outX: c.x, outY: c.y, kind: 'corner' });
      cx = x3;
      cy = y3;
    };
    const closePath = () => {
      if (cur && cur.points.length) {
        // a closing segment that ends on the first anchor folds into it
        const pts = cur.points;
        const f = pts[0], l = pts[pts.length - 1];
        if (pts.length > 1 && Math.abs(f.x - l.x) < 1e-9 && Math.abs(f.y - l.y) < 1e-9) {
          f.inX = l.inX;
          f.inY = l.inY;
          pts.pop();
        }
        cur.closed = true;
      }
      cur = null;
      cx = sx;
      cy = sy;
    };
    const scaleOf = (m: Mat) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1;
    const paint = (fill: 'nonzero' | 'evenodd' | null, stroke: boolean) => {
      const subs = path.filter((sp) => sp.points.length > (sp.closed ? 0 : 1) || sp.points.length > 0);
      if (pendingClip) {
        const clip: PathGeometry = { subpaths: subs.map((sp) => ({ ...sp, closed: true })), fillRule: pendingClip };
        if (clip.subpaths.length) {
          const cg = createGroup('Clip Group');
          cg.vectorMask = { geometry: clip, enabled: true, inverted: false };
          addNode(cg, g.container);
          g = { ...g, container: cg.id };
        }
        pendingClip = null;
      }
      if ((fill || stroke) && subs.length) {
        const geometry: PathGeometry = { subpaths: subs, fillRule: fill === 'evenodd' ? 'evenodd' : 'nonzero' };
        const sc = scaleOf(g.ctm);
        const fills = fill ? [makeFill(solid(g.fill), g.fillAlpha)] : [];
        const strokes = stroke ? [makeStroke(solid(g.stroke), Math.max(0, g.lineWidth * sc) || sc * 0.5, { cap: g.cap, join: g.join, miterLimit: Math.max(1, Math.min(1000, g.miter)), dash: g.dash.map((d) => Math.max(0, d * sc)), dashOffset: g.dashPhase * sc, opacity: g.strokeAlpha })] : [];
        const n = createPath(geometry, { name: 'Path', fills, strokes });
        n.blendMode = g.blend;
        addNode(n, g.container);
        lastText = null;
      }
      path = [];
      cur = null;
    };
    const showText = (bytes: Uint8Array, adjust: number[] | null) => {
      const f = g.font;
      if (!f) return;
      if (f.type3) report.add('Type 3 (drawn) fonts are not imported.');
      const items = decodeText(f, bytes);
      let text = '';
      const Trm0 = pdfMul(pdfMul([g.fontSize * g.hScale, 0, 0, g.fontSize, 0, g.rise], tm), g.ctm);
      let adv = 0; // in text space units
      for (const it of items) {
        text += it.text;
        const w0 = f.widths(it.code) / 1000;
        adv += (w0 * g.fontSize + g.charSpace + (it.code === 32 && !f.twoByte ? g.wordSpace : 0)) * g.hScale;
      }
      if (adjust) for (const a of adjust) adv -= (a / 1000) * g.fontSize * g.hScale;
      tm = pdfMul([1, 0, 0, 1, adv, 0], tm);
      if (g.render === 3 || g.render === 7 || !text.trim()) return; // invisible text (e.g. OCR layers) or spaces only
      // glyph-space to world; our text: local y down, baseline at y = ascent
      const sEff = Math.hypot(Trm0[2], Trm0[3]) || 1;
      const style: TextStyle = defaultTextStyle({ fontFamily: f.family, fontWeight: f.weight, fontStyle: f.italic ? 'italic' : 'normal', fontSize: sEff, color: { ...g.fill, a: 1 } });
      const asc = measurer.metrics(style).ascent * sEff;
      const T: Mat = multiply(Trm0, [1 / sEff, 0, 0, -1 / sEff, 0, asc / sEff]);
      const key = `${f.family}|${f.weight}|${f.italic}|${sEff.toFixed(2)}|${g.fill.r},${g.fill.g},${g.fill.b}|${T.slice(0, 4).map((v) => v.toFixed(4)).join(',')}`;
      const startX = Trm0[4], startY = Trm0[5];
      const prev = lastText as { node: ID; endX: number; y: Mat; style: string } | null;
      // continue the previous text object when this run starts where it ended (kerning splits)
      if (prev && prev.style === key && Math.abs(prev.y[5] - startY) < sEff * 0.2 && Math.abs(prev.endX - startX) < sEff * 0.6) {
        const nd = doc.nodes[prev.node];
        if (nd?.type === 'text') {
          const gap = startX - prev.endX > sEff * 0.25 ? ' ' : '';
          doc = { ...doc, nodes: { ...doc.nodes, [nd.id]: { ...nd, runs: [{ ...nd.runs[0], text: nd.runs[0].text + gap + text }], name: (nd.runs[0].text + gap + text).slice(0, 24) } } };
          const endP = pdfMul(pdfMul([g.fontSize * g.hScale, 0, 0, g.fontSize, 0, g.rise], tm), g.ctm);
          lastText = { ...prev, endX: endP[4] };
          return;
        }
      }
      const node = createText(text, { style, transform: T, name: text.slice(0, 24) });
      node.opacity = clamp01(g.fillAlpha);
      node.blendMode = g.blend;
      addNode(node, g.container);
      const endP = pdfMul(pdfMul([g.fontSize * g.hScale, 0, 0, g.fontSize, 0, g.rise], tm), g.ctm);
      lastText = { node: node.id, endX: endP[4], y: Trm0, style: key };
    };
    const xobject = (nm: string) => {
      const xo = file.resolve(file.dict(res?.get('XObject'))?.get(nm));
      if (!(xo instanceof PdfStream)) return;
      const sub = (file.resolve(xo.dict.get('Subtype')) as PdfName)?.v;
      if (sub === 'Form') {
        const m = toMat(file.resolve(xo.dict.get('Matrix')) as PdfObj[]) ?? IDENTITY;
        let data: Uint8Array;
        try {
          data = decodeStream(file, xo).data;
        } catch (e) {
          report.add(`A form object could not be decoded (${(e as Error).message}).`);
          return;
        }
        const inner: GState = { ...g, ctm: pdfMul(m, g.ctm) };
        // the form's bounding box clips its content
        const bb = (file.resolve(xo.dict.get('BBox')) as number[] | null)?.map((v) => num(file.resolve(v)));
        if (bb && bb.length === 4) {
          const q = (x: number, y: number) => {
            const mm = inner.ctm;
            return { x: mm[0] * x + mm[2] * y + mm[4], y: mm[1] * x + mm[3] * y + mm[5] };
          };
          const pts = [q(bb[0], bb[1]), q(bb[2], bb[1]), q(bb[2], bb[3]), q(bb[0], bb[3])];
          const cg = createGroup('Form');
          cg.vectorMask = { geometry: { subpaths: [{ closed: true, points: pts.map((p) => ({ x: p.x, y: p.y, inX: p.x, inY: p.y, outX: p.x, outY: p.y, kind: 'corner' as const })) }], fillRule: 'nonzero' }, enabled: true, inverted: false };
          addNode(cg, g.container);
          inner.container = cg.id;
        }
        interpret(data, file.dict(xo.dict.get('Resources')) ?? res, inner, depth + 1);
      } else if (sub === 'Image') {
        const img = imageFrom(xo);
        if (!img) return;
        // image space: unit square, y up → our image: (0..w, 0..h), y down
        const T = multiply(g.ctm, [1 / img.width, 0, 0, -1 / img.height, 0, 1]);
        const n = createImage(img.id, img.width, img.height, { name: 'Image', transform: T });
        n.opacity = clamp01(g.fillAlpha);
        n.blendMode = g.blend;
        addNode(n, g.container);
      }
      lastText = null;
    };
    const imageFrom = (st: PdfStream): PdfImportImage | null => {
      if (imageCache.has(st)) return imageCache.get(st)!;
      let result: PdfImportImage | null = null;
      try {
        const w = num(file.resolve(st.dict.get('Width'))), h = num(file.resolve(st.dict.get('Height')));
        if (!(w > 0 && h > 0) || w * h > LIMITS.maxImagePixels) throw new PdfError('invalid image size');
        const dec = decodeStream(file, st, true);
        if (dec.dct) result = { id: newId('a'), bytes: dec.data.slice(), mime: 'image/jpeg', width: w, height: h };
        else {
          const bpc = num(file.resolve(st.dict.get('BitsPerComponent')), 8);
          const cs = file.resolve(st.dict.get('ColorSpace'));
          let comps = 3;
          const csName = cs instanceof PdfName ? cs.v : Array.isArray(cs) ? (file.resolve(cs[0]) as PdfName)?.v : 'DeviceRGB';
          if (csName === 'DeviceGray' || csName === 'CalGray') comps = 1;
          else if (csName === 'DeviceCMYK') comps = 4;
          else if (csName === 'ICCBased' && Array.isArray(cs)) comps = num(file.dict(cs[1])?.get('N'), 3);
          else if (csName === 'Indexed') throw new PdfError('indexed-colour images are not supported');
          if (st.dict.get('ImageMask') === true) throw new PdfError('stencil masks are not supported');
          if (bpc !== 8) throw new PdfError(`${bpc}-bit images are not supported`);
          if (dec.data.length < w * h * comps) throw new PdfError('image data is truncated');
          const rgba = new Uint8ClampedArray(w * h * 4);
          for (let i = 0; i < w * h; i++) {
            const p = i * comps;
            let c: RGBA;
            if (comps === 1) c = { r: dec.data[p], g: dec.data[p], b: dec.data[p], a: 1 };
            else if (comps === 4) c = cmyk(dec.data[p] / 255, dec.data[p + 1] / 255, dec.data[p + 2] / 255, dec.data[p + 3] / 255);
            else c = { r: dec.data[p], g: dec.data[p + 1], b: dec.data[p + 2], a: 1 };
            rgba[i * 4] = c.r;
            rgba[i * 4 + 1] = c.g;
            rgba[i * 4 + 2] = c.b;
            rgba[i * 4 + 3] = 255;
          }
          const sm = file.resolve(st.dict.get('SMask'));
          if (sm instanceof PdfStream && num(file.resolve(sm.dict.get('Width'))) === w && num(file.resolve(sm.dict.get('Height'))) === h) {
            const a = decodeStream(file, sm).data;
            for (let i = 0; i < w * h && i < a.length; i++) rgba[i * 4 + 3] = a[i];
          }
          result = { id: newId('a'), bytes: encodePng(w, h, rgba), mime: 'image/png', width: w, height: h };
        }
        if (comps4(st, file)) report.add('CMYK images were converted to RGB without colour management.');
      } catch (e) {
        report.add(`An image was skipped (${(e as Error).message}).`);
        result = null;
      }
      if (result) images.push(result);
      imageCache.set(st, result);
      return result;
    };

    for (;;) {
      if (++file.budget.ops > LIMITS.maxOps) throw new PdfError('The PDF page content is too complex to import.');
      let t: PdfObj | { kw: string } | undefined;
      try {
        lx.skipWS();
        const c = lx.b[lx.p];
        t = c === 91 || (c === 60 && lx.b[lx.p + 1] === 60) ? parseObject(lx) : lx.token();
      } catch {
        report.add('Part of a page content stream was damaged and skipped.');
        break;
      }
      if (t === undefined) break;
      if (!(t && typeof t === 'object' && 'kw' in t)) {
        ops.push(t as PdfObj);
        if (ops.length > 10000) ops.length = 0;
        continue;
      }
      const op = t.kw;
      const n = (i: number) => num(ops[i]);
      try {
        switch (op) {
          case 'q':
            if (stack.length < 256) stack.push({ ...g, dash: g.dash.slice() });
            break;
          case 'Q':
            if (stack.length) g = stack.pop()!;
            break;
          case 'cm': {
            const m = toMat(ops as PdfObj[]);
            if (m) g.ctm = pdfMul(m, g.ctm);
            break;
          }
          case 'w': g.lineWidth = Math.max(0, n(0)); break;
          case 'J': g.cap = (['butt', 'round', 'square'] as const)[Math.max(0, Math.min(2, n(0)))]; break;
          case 'j': g.join = (['miter', 'round', 'bevel'] as const)[Math.max(0, Math.min(2, n(0)))]; break;
          case 'M': g.miter = n(0) || 10; break;
          case 'd': {
            const arr = ops[0];
            g.dash = Array.isArray(arr) ? arr.map((x) => Math.max(0, num(x))).filter(Number.isFinite).slice(0, 1000) : [];
            if (g.dash.every((x) => x === 0)) g.dash = [];
            g.dashPhase = n(1);
            break;
          }
          case 'gs': {
            const e = file.dict(file.dict(res?.get('ExtGState'))?.get((ops[0] as PdfName)?.v ?? ''));
            if (e) {
              const ca = file.resolve(e.get('ca')), CA = file.resolve(e.get('CA'));
              if (typeof ca === 'number') g.fillAlpha = clamp01(ca);
              if (typeof CA === 'number') g.strokeAlpha = clamp01(CA);
              const bm = file.resolve(e.get('BM'));
              const bmName = bm instanceof PdfName ? bm.v : Array.isArray(bm) ? (file.resolve(bm[0]) as PdfName)?.v : undefined;
              if (bmName) {
                if (BM[bmName]) g.blend = BM[bmName];
                else report.add(`Blend mode ${bmName} is not supported and was imported as Normal.`);
              }
              const lw = file.resolve(e.get('LW'));
              if (typeof lw === 'number') g.lineWidth = Math.max(0, lw);
              if (file.resolve(e.get('SMask')) instanceof PdfDict) report.add('Soft masks (luminosity/alpha masks) are not imported.');
            }
            break;
          }
          case 'm': moveTo(n(0), n(1)); break;
          case 'l': lineTo(n(0), n(1)); break;
          case 'c': curveTo(n(0), n(1), n(2), n(3), n(4), n(5)); break;
          case 'v': curveTo(cx, cy, n(0), n(1), n(2), n(3)); break;
          case 'y': curveTo(n(0), n(1), n(2), n(3), n(2), n(3)); break;
          case 'h': closePath(); break;
          case 're': {
            const [x, y, w, h] = [n(0), n(1), n(2), n(3)];
            moveTo(x, y);
            lineTo(x + w, y);
            lineTo(x + w, y + h);
            lineTo(x, y + h);
            closePath();
            break;
          }
          case 'S': paint(null, true); break;
          case 's': closePath(); paint(null, true); break;
          case 'f': case 'F': paint('nonzero', false); break;
          case 'f*': paint('evenodd', false); break;
          case 'B': paint('nonzero', true); break;
          case 'B*': paint('evenodd', true); break;
          case 'b': closePath(); paint('nonzero', true); break;
          case 'b*': closePath(); paint('evenodd', true); break;
          case 'n': paint(null, false); break;
          case 'W': pendingClip = 'nonzero'; break;
          case 'W*': pendingClip = 'evenodd'; break;
          case 'g': g.fill = colorFrom([n(0)]); g.fillSpace = 1; break;
          case 'G': g.stroke = colorFrom([n(0)]); g.strokeSpace = 1; break;
          case 'rg': g.fill = colorFrom([n(0), n(1), n(2)]); g.fillSpace = 3; break;
          case 'RG': g.stroke = colorFrom([n(0), n(1), n(2)]); g.strokeSpace = 3; break;
          case 'k': g.fill = colorFrom([n(0), n(1), n(2), n(3)]); g.fillSpace = 4; report.add('CMYK colours were converted to RGB without colour management.'); break;
          case 'K': g.stroke = colorFrom([n(0), n(1), n(2), n(3)]); g.strokeSpace = 4; report.add('CMYK colours were converted to RGB without colour management.'); break;
          case 'cs': case 'CS': {
            const nm = (ops[0] as PdfName)?.v;
            let comps = nm === 'DeviceGray' ? 1 : nm === 'DeviceCMYK' ? 4 : nm === 'DeviceRGB' ? 3 : 0;
            if (!comps && nm) {
              const c = file.resolve(file.dict(res?.get('ColorSpace'))?.get(nm));
              const cname = Array.isArray(c) ? (file.resolve(c[0]) as PdfName)?.v : (c as PdfName)?.v;
              if (cname === 'ICCBased' && Array.isArray(c)) comps = num(file.dict(c[1])?.get('N'), 3);
              else if (cname === 'DeviceGray' || cname === 'CalGray') comps = 1;
              else if (cname === 'DeviceCMYK') comps = 4;
              else if (cname === 'DeviceRGB' || cname === 'CalRGB') comps = 3;
              else if (cname === 'Pattern') report.add('Pattern and shading fills are not imported (shown in a neutral grey).');
              else if (cname) report.add(`Colour space ${cname} is approximated.`);
            }
            if (op === 'cs') g.fillSpace = comps || 1;
            else g.strokeSpace = comps || 1;
            break;
          }
          case 'sc': case 'scn': case 'SC': case 'SCN': {
            const nums = ops.filter((x): x is number => typeof x === 'number');
            if (ops.some((x) => x instanceof PdfName)) {
              report.add('Pattern and shading fills are not imported (shown in a neutral grey).');
              const grey = { r: 160, g: 160, b: 160, a: 1 };
              if (op === 'sc' || op === 'scn') g.fill = grey;
              else g.stroke = grey;
            } else if (nums.length) {
              const c = colorFrom(nums.length >= 4 ? nums.slice(0, 4) : nums.length >= 3 ? nums.slice(0, 3) : [nums[0]]);
              if (op === 'sc' || op === 'scn') g.fill = c;
              else g.stroke = c;
            }
            break;
          }
          case 'sh': report.add('Shading (smooth gradient) operators are not imported.'); break;
          case 'Do': xobject((ops[0] as PdfName)?.v ?? ''); break;
          case 'BI': {
            // inline image: skip its binary data up to "EI"
            const at = indexOf(lx.b, 'ID', lx.p);
            let e = at >= 0 ? at + 2 : lx.b.length;
            for (;;) {
              e = indexOf(lx.b, 'EI', e);
              if (e < 0 || (isWS(lx.b[e - 1]) && (e + 2 >= lx.b.length || isWS(lx.b[e + 2])))) break;
              e += 2;
            }
            lx.p = e < 0 ? lx.b.length : e + 2;
            report.add('Inline images were skipped.');
            break;
          }
          case 'BT': tm = IDENTITY; tlm = IDENTITY; break;
          case 'ET': lastText = null; break;
          case 'Tf': {
            const fd = file.dict(file.dict(res?.get('Font'))?.get((ops[0] as PdfName)?.v ?? ''));
            g.font = fontInfo(file, fd, fontCache);
            g.fontSize = n(1) || 12;
            break;
          }
          case 'Tc': g.charSpace = n(0); break;
          case 'Tw': g.wordSpace = n(0); break;
          case 'Tz': g.hScale = n(0) / 100 || 1; break;
          case 'TL': g.leading = n(0); break;
          case 'Ts': g.rise = n(0); break;
          case 'Tr': g.render = n(0); break;
          case 'Td': tlm = pdfMul([1, 0, 0, 1, n(0), n(1)], tlm); tm = tlm; break;
          case 'TD': g.leading = -n(1); tlm = pdfMul([1, 0, 0, 1, n(0), n(1)], tlm); tm = tlm; break;
          case 'Tm': { const m = toMat(ops as PdfObj[]); if (m) { tm = m; tlm = m; } break; }
          case 'T*': tlm = pdfMul([1, 0, 0, 1, 0, -g.leading], tlm); tm = tlm; break;
          case 'Tj': if (ops[0] instanceof PdfStr) showText((ops[0] as PdfStr).bytes, null); break;
          case "'": tlm = pdfMul([1, 0, 0, 1, 0, -g.leading], tlm); tm = tlm; if (ops[0] instanceof PdfStr) showText((ops[0] as PdfStr).bytes, null); break;
          case '"': g.wordSpace = n(0); g.charSpace = n(1); tlm = pdfMul([1, 0, 0, 1, 0, -g.leading], tlm); tm = tlm; if (ops[2] instanceof PdfStr) showText((ops[2] as PdfStr).bytes, null); break;
          case 'TJ': {
            const arr = ops[0];
            if (Array.isArray(arr)) {
              // join the pieces into one run; numbers adjust spacing
              const pieces: number[] = [];
              const adj: number[] = [];
              for (const x of arr) {
                if (x instanceof PdfStr) pieces.push(...x.bytes);
                else if (typeof x === 'number') adj.push(x);
              }
              showText(Uint8Array.from(pieces), adj);
            }
            break;
          }
          default:
            break;
        }
      } catch (e) {
        if (e instanceof PdfError) throw e;
        report.add(`An unexpected construct in the page content (operator ${op}) was skipped: ${(e as Error).message}`);
      }
      ops.length = 0;
    }
  }

  report.add(`Imported ${doc.artboards.length} page(s) as artboards (1 pt = 1 px). Paths, text and images are editable; text uses the closest available font.`);
  return { doc, images, report: [...report], pages: doc.artboards.length };
}

function comps4(st: PdfStream, file: PdfFile): boolean {
  const cs = file.resolve(st.dict.get('ColorSpace'));
  return cs instanceof PdfName && cs.v === 'DeviceCMYK';
}

/** Detect PDF data (also PDF-compatible .ai files) by signature, not extension. */
export function looksLikePdf(bytes: Uint8Array): boolean {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 1024));
  return head.includes('%PDF-');
}


/**
 * Complete import: parses the PDF and registers its images as document
 * assets (SHA-256, content-addressed), so the result validates and saves.
 */
export async function pdfToDocument(bytes: Uint8Array, name: string, measurer: Measurer, sha256: (b: Uint8Array) => Promise<string>): Promise<PdfImportResult> {
  const r = parsePdfToDocument(bytes, name, measurer);
  const assets: Record<ID, AssetMeta> = {};
  for (const img of r.images) assets[img.id] = { id: img.id, kind: 'image', mime: img.mime, sha256: await sha256(img.bytes), byteLength: img.bytes.byteLength, name: `${name} image`, width: img.width, height: img.height };
  return { ...r, doc: { ...r.doc, assets: { ...r.doc.assets, ...assets } } };
}
