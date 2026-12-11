import { FORMAT_VERSION } from '../document/types';

/**
 * Ordered migrations: entry N upgrades a raw document JSON from version N to N+1.
 * v1 → v2: symbol definitions were added (`symbols`), empty for older files.
 * v2 → v3: groups may carry a live generator (`live`: Repeat / Blend). No
 *          existing data changes; the version bump makes builds that only
 *          know v2 refuse v3 files instead of silently dropping the copies.
 * v3 → v4: layer styles (inner shadow / glow, bevel, stroke, colour and
 *          gradient overlay, satin) may appear in `effects`. Identity
 *          migration; v3 builds refuse files that use them.
 * v4 → v5: document bleed (`bleed`, four sides in document pixels), zero
 *          for older files; v4 builds refuse v5 files instead of dropping it.
 * v5 → v6: paths may carry vector effects (`pathEffects`: Round Corners,
 *          Zig Zag, Roughen, Pucker & Bloat). Identity migration; v5 builds
 *          refuse v6 files instead of drawing the paths without them.
 * v6 → v7: global swatches (`swatches[].global`) and solid paints linked to
 *          them (`swatchId`). Identity migration; v6 builds refuse v7 files
 *          instead of silently losing the links.
 * v7 → v8: the Transform vector effect (`pathEffects[].type: 'transform'`),
 *          the Feather effect (`effects[].type: 'feather'`), and text styles
 *          with All Caps / Small Caps (`caps`) and Superscript / Subscript
 *          (`position`). Identity migration; v7 builds refuse v8 files
 *          instead of drawing without them.
 * v8 → v9: the Warp vector effect (`pathEffects[].type: 'warp'`) and the
 *          Transform effect's reference point (`originX`, `originY`; the
 *          centre when absent). Identity migration; v8 builds refuse v9 files.
 * v9 → v10: OpenType features on text styles (`features`: liga, frac, ss01 …).
 *          Identity migration; v9 builds refuse v10 files instead of drawing
 *          the text without them.
 * v10 → v11: stroke arrowheads (`arrowStart`, `arrowEnd`: shape and scale;
 *          `arrowPlacement`). Identity migration; v10 builds refuse v11 files
 *          instead of drawing the lines without their heads.
 * v11 → v12: path guides (`guides[].axis: 'path'` with `geometry`, and the
 *          `name`, `fills`, `strokes` of the path they were made from).
 *          Identity migration; v11 builds refuse v12 files instead of
 *          dropping those guides.
 * v12 → v13: opacity masks (`opacityMask` on any node: the mask artwork as a
 *          small scene, with `enabled`, `clip`, `inverted`). Identity
 *          migration; v12 builds refuse v13 files instead of drawing the
 *          objects unmasked.
 * v13 → v14: graphic styles (`graphicStyles` on the document, `graphicStyle`
 *          on any node). Identity migration (absent means none); v13 builds
 *          refuse v14 files instead of dropping the styles on save.
 * v14 → v15: live rectangle corners (`radii` and `cornerTypes` on rect
 *          shapes: each corner's radius and round / inverted / chamfer type).
 *          Identity migration (absent means `radius` on all four, round);
 *          v14 builds refuse v15 files instead of evening out the corners
 *          on the next edit.
 * v15 → v16: gradient midpoints (`midpoint` on a gradient stop: where the
 *          blend to the next stop is half way). Identity migration (absent
 *          means a straight blend); v15 builds refuse v16 files instead of
 *          drawing straight blends.
 * v16 → v17: calligraphic brushes (`brush` on a stroke: an elliptical nib's
 *          angle and roundness). Identity migration (absent means an
 *          ordinary stroke); v16 builds refuse v17 files instead of drawing
 *          brushed strokes as plain ones.
 * v17 → v18: dashes aligned to corners and path ends (`dashAlign` on a
 *          stroke). Identity migration (absent means the pattern exactly as
 *          given); v17 builds refuse v18 files instead of drawing the
 *          dashes unaligned.
 * v18 → v19: tints of global swatches (`tint` on a solid paint linked to a
 *          swatch). Identity migration (absent means 100 %); v18 builds
 *          refuse v19 files instead of turning the tints into plain
 *          colours on the next swatch edit.
 * v19 → v20: the Appearance stack — `appearance` (the drawing order of a
 *          path's fills and strokes) and, on each fill and stroke, its own
 *          `blendMode` and vector effects (`pathEffects`). Identity
 *          migration (absent means fills under strokes, normal, none);
 *          v19 builds refuse v20 files instead of drawing the paints in
 *          the wrong order without their effects.
 * Migrations never touch the caller's object.
 */
type RawDoc = Record<string, unknown>;
export const migrations: Record<number, (doc: RawDoc) => RawDoc> = {
  1: (doc) => ({ ...doc, symbols: doc.symbols && typeof doc.symbols === 'object' ? doc.symbols : {} }),
  2: (doc) => ({ ...doc }),
  3: (doc) => ({ ...doc }),
  4: (doc) => ({ ...doc, bleed: { top: 0, right: 0, bottom: 0, left: 0 } }),
  5: (doc) => ({ ...doc }),
  6: (doc) => ({ ...doc }),
  7: (doc) => ({ ...doc }),
  8: (doc) => ({ ...doc }),
  9: (doc) => ({ ...doc }),
  10: (doc) => ({ ...doc }),
  11: (doc) => ({ ...doc }),
  12: (doc) => ({ ...doc }),
  13: (doc) => ({ ...doc }),
  14: (doc) => ({ ...doc }),
  15: (doc) => ({ ...doc }),
  16: (doc) => ({ ...doc }),
  17: (doc) => ({ ...doc }),
  18: (doc) => ({ ...doc }),
  19: (doc) => ({ ...doc }),
};

export class FutureFormatError extends Error {
  constructor(readonly version: number) {
    super(`This file was written by a newer FORMATIVE (format v${version}); this build supports up to v${FORMAT_VERSION}.`);
  }
}

export function migrate(doc: RawDoc, from: number): { doc: RawDoc; applied: number[] } {
  if (!Number.isInteger(from) || from < 1) throw new Error(`Invalid format version ${from}`);
  if (from > FORMAT_VERSION) throw new FutureFormatError(from);
  const applied: number[] = [];
  let cur = doc;
  for (let v = from; v < FORMAT_VERSION; v++) {
    const m = migrations[v];
    if (!m) throw new Error(`No migration from format v${v}`);
    cur = m(cur);
    applied.push(v);
  }
  return { doc: { ...cur, formatVersion: FORMAT_VERSION }, applied };
}
