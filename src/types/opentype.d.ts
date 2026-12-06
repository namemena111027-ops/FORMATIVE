declare module 'opentype.js' {
  export interface PathCommand {
    type: 'M' | 'L' | 'C' | 'Q' | 'Z';
    x?: number; y?: number; x1?: number; y1?: number; x2?: number; y2?: number;
  }
  export interface Path {
    commands: PathCommand[];
    toPathData(decimalPlaces?: number): string;
  }
  export interface Glyph {
    index: number;
    name?: string | null;
    unicode?: number;
    unicodes?: number[];
    advanceWidth: number;
    getPath(x: number, y: number, fontSize: number): Path;
  }
  export interface GlyphSet {
    length: number;
    get(index: number): Glyph | undefined;
  }
  export interface Font {
    names: { fontFamily?: Record<string, string>; fontSubfamily?: Record<string, string> };
    tables: { os2?: { usWeightClass?: number; fsSelection?: number } };
    unitsPerEm: number;
    ascender: number;
    descender: number;
    numGlyphs: number;
    glyphs: GlyphSet;
    charToGlyph(c: string): Glyph;
    charToGlyphIndex(c: string): number;
    getKerningValue(left: number | Glyph, right: number | Glyph): number;
    getPath(text: string, x: number, y: number, fontSize: number, options?: { kerning?: boolean }): Path;
  }
  export function parse(buffer: ArrayBuffer): Font;
  const _default: { parse: typeof parse };
  export default _default;
}
