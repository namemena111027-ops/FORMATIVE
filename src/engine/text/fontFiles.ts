import type { TextStyle } from '../../core/document/types';
import { OTFace } from './opentype';

/**
 * Font files whose tables can be read (§45): the bundled fonts and the fonts
 * imported into a document. Browsers do not expose system font files, so
 * OpenType features (and the Glyphs panel) work only with these.
 *
 * Files are parsed on first use (opentype.js loads then); until a file is
 * ready `face()` returns null and the text is drawn without its features;
 * `changed` is called when it becomes ready, so the text is set again.
 */
export interface FontFileSource {
  /** document font asset id, or `builtin:<family>:<weight>` */
  key: string;
  family: string;
  weight: number;
  style: 'normal' | 'italic';
  load(): Promise<Uint8Array | null | undefined>;
}

let builtinSources: FontFileSource[] = [];
/** bundled fonts are parsed once for all documents */
const builtinFaces = new Map<string, Promise<OTFace | null>>();

/** The app's bundled fonts (set once at start-up). */
export function setBuiltinFontFiles(list: FontFileSource[]): void {
  builtinSources = list;
}

const GENERIC = new Set(['sans-serif', 'serif', 'monospace', 'system-ui', 'cursive', 'fantasy', 'ui-sans-serif', 'ui-serif', 'ui-monospace']);

/** Is a family installed (drawn by the browser from a file we cannot read)? */
function browserHas(family: string): boolean {
  if (GENERIC.has(family.toLowerCase())) return true;
  const fonts = typeof document !== 'undefined' ? (document as Document & { fonts?: FontFaceSet }).fonts : undefined;
  if (!fonts) return false;
  try {
    return fonts.check(`16px "${family}"`, 'A');
  } catch {
    return false;
  }
}

async function parseFace(key: string, bytes: Uint8Array): Promise<OTFace> {
  const ot = await import('opentype.js');
  const parse = (ot as unknown as { parse?: typeof ot.parse }).parse ?? ot.default.parse;
  return new OTFace(key, parse(bytes.slice().buffer as ArrayBuffer));
}

export function familyList(css: string): string[] {
  return css.split(',').map((f) => f.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
}

export class FontFiles {
  private docSources: FontFileSource[] = [];
  private faces = new Map<string, OTFace | 'loading' | 'failed'>();
  private loading = new Set<Promise<void>>();
  /** increases whenever a face becomes ready or a source is added */
  epoch = 0;

  constructor(private changed: () => void = () => {}, private installed: (family: string) => boolean = browserHas) {}

  addDocumentFont(src: FontFileSource): void {
    this.docSources = [...this.docSources.filter((d) => d.key !== src.key), src];
    this.faces.delete(src.key);
    this.epoch++;
  }

  /**
   * The readable file the browser draws a style with: the first family of
   * the list that is either one of ours or installed decides. Null for an
   * installed font, or when only a different style (italic) exists — the
   * browser would synthesize it, our outlines would not match.
   */
  source(style: TextStyle): FontFileSource | null {
    const all = [...this.docSources, ...builtinSources];
    for (const fam of familyList(style.fontFamily)) {
      const cands = all.filter((f) => f.family.toLowerCase() === fam.toLowerCase());
      if (cands.length) {
        const same = cands.filter((f) => f.style === style.fontStyle);
        if (!same.length) return null;
        same.sort((a, b) => Math.abs(a.weight - style.fontWeight) - Math.abs(b.weight - style.fontWeight) || a.weight - b.weight);
        return same[0];
      }
      if (this.installed(fam)) return null;
    }
    return null;
  }

  /** the parsed file for a style, or null (not readable, still loading, or failed) */
  face(style: TextStyle): OTFace | null {
    const src = this.source(style);
    if (!src) return null;
    const e = this.faces.get(src.key);
    if (e instanceof OTFace) return e;
    if (!e) this.load(src);
    return null;
  }

  /** resolves when every load started so far has finished */
  async idle(): Promise<void> {
    while (this.loading.size) await Promise.all([...this.loading]);
  }

  private load(src: FontFileSource): void {
    this.faces.set(src.key, 'loading');
    const builtin = builtinSources.includes(src);
    let p = builtin ? builtinFaces.get(src.key) : undefined;
    if (!p) {
      p = src.load().then((bytes) => (bytes ? parseFace(src.key, bytes) : null)).catch(() => null);
      if (builtin) builtinFaces.set(src.key, p);
    }
    const done = p.then((face) => {
      if (this.faces.get(src.key) !== 'loading') return; // replaced meanwhile
      this.faces.set(src.key, face ?? 'failed');
      this.epoch++;
      this.changed();
    });
    this.loading.add(done);
    void done.finally(() => this.loading.delete(done));
  }
}
