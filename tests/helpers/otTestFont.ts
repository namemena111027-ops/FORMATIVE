/**
 * A small OpenType font built with opentype.js for the OpenType tests: every
 * glyph is a rectangle of a known size, and its GSUB table has a standard
 * ligature, a discretionary ligature, stylistic alternates, a stylistic set
 * and ordinals. (The bundled Inter subset has fractions and figures but no
 * ligatures or alternates.)
 *
 * Glyphs (units per em 1000; [left, bottom, right, top], advance):
 *   f [50,0,250,700] 300 · i [50,0,150,500] 200 · f_i [50,0,450,900] 500 (liga: f i)
 *   a [50,0,450,450] 500 · a.salt [50,0,450,650] 500 (salt) · a.ss02 [50,0,450,250] 500 (ss02)
 *   T [50,0,550,700] 600 · h [50,0,450,700] 500 · T_h [50,0,1050,950] 1100 (dlig: T h)
 *   o [50,0,450,450] 500 · o.ordn [50,300,350,700] 400 (ordn) · space 300
 */
import opentype from 'opentype.js';

interface OtPath { moveTo(x: number, y: number): void; lineTo(x: number, y: number): void; close(): void }
interface OtFontOut {
  toArrayBuffer(): ArrayBuffer;
  substitution: { add(feature: string, sub: { sub: number | number[]; by: number | number[] }): void };
}
interface OtBuilder {
  Path: new () => OtPath;
  Glyph: new (o: { name: string; unicode?: number; advanceWidth: number; path: OtPath }) => unknown;
  Font: new (o: { familyName: string; styleName: string; unitsPerEm: number; ascender: number; descender: number; glyphs: unknown[] }) => OtFontOut;
}
const ot = opentype as unknown as OtBuilder;

export const TEST_FAMILY = 'FormativeOTTest';

/** glyph ids in the built font */
export const G = { notdef: 0, space: 1, f: 2, i: 3, f_i: 4, a: 5, a_salt: 6, a_ss02: 7, T: 8, h: 9, T_h: 10, o: 11, o_ordn: 12 } as const;

function rect(l: number, b: number, r: number, t: number): OtPath {
  const p = new ot.Path();
  p.moveTo(l, b);
  p.lineTo(r, b);
  p.lineTo(r, t);
  p.lineTo(l, t);
  p.close();
  return p;
}

export function buildTestFont(family = TEST_FAMILY): ArrayBuffer {
  const g = (name: string, adv: number, path: OtPath, ch?: string) => new ot.Glyph({ name, unicode: ch?.codePointAt(0), advanceWidth: adv, path });
  const glyphs = [
    g('.notdef', 500, new ot.Path()),
    g('space', 300, new ot.Path(), ' '),
    g('f', 300, rect(50, 0, 250, 700), 'f'),
    g('i', 200, rect(50, 0, 150, 500), 'i'),
    g('f_i', 500, rect(50, 0, 450, 900)),
    g('a', 500, rect(50, 0, 450, 450), 'a'),
    g('a.salt', 500, rect(50, 0, 450, 650)),
    g('a.ss02', 500, rect(50, 0, 450, 250)),
    g('T', 600, rect(50, 0, 550, 700), 'T'),
    g('h', 500, rect(50, 0, 450, 700), 'h'),
    g('T_h', 1100, rect(50, 0, 1050, 950)),
    g('o', 500, rect(50, 0, 450, 450), 'o'),
    g('o.ordn', 400, rect(50, 300, 350, 700)),
  ];
  const font = new ot.Font({ familyName: family, styleName: 'Regular', unitsPerEm: 1000, ascender: 800, descender: -200, glyphs });
  // opentype.js needs the features in alphabetical order
  font.substitution.add('dlig', { sub: [G.T, G.h], by: G.T_h });
  font.substitution.add('liga', { sub: [G.f, G.i], by: G.f_i });
  font.substitution.add('salt', { sub: G.a, by: [G.a_salt] });
  font.substitution.add('ss02', { sub: G.a, by: G.a_ss02 });
  // the writer has no Ordinals: written as Stylistic Set 3, then the feature's tag is renamed
  font.substitution.add('ss03', { sub: G.o, by: G.o_ordn });
  const bytes = new Uint8Array(font.toArrayBuffer());
  const at: number[] = [];
  for (let k = 0; k + 4 <= bytes.length; k++) if (bytes[k] === 0x73 && bytes[k + 1] === 0x73 && bytes[k + 2] === 0x30 && bytes[k + 3] === 0x33) at.push(k);
  if (at.length !== 1) throw new Error(`expected one ss03 tag, found ${at.length}`);
  bytes.set([0x6f, 0x72, 0x64, 0x6e], at[0]); // "ordn"
  return bytes.buffer;
}
