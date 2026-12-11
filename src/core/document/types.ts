import type { Mat } from '../geometry/matrix';
import type { PathGeometry } from '../geometry/path';
import type { ShapeParams } from '../geometry/shapes';
import type { LineCap, LineJoin } from '../geometry/offset';
import type { Arrowhead, ArrowPlacement } from '../geometry/arrowheads';
import type { PathEffectBody } from '../geometry/vectorEffects';
import type { CalligraphicBrush } from '../geometry/calligraphic';

export type ID = string;

/** Native format version written by this build. Bump + add a migration when the schema changes. */
export const FORMAT_VERSION = 20;

export type Units = 'px' | 'mm' | 'cm' | 'pt' | 'in';

export const BLEND_MODES = [
  'normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn',
  'hard-light', 'soft-light', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity',
  // Photoshop modes with no Canvas 2D / CSS / PDF equivalent (composited in software)
  'dissolve', 'linear-burn', 'linear-dodge', 'darker-color', 'lighter-color', 'vivid-light', 'linear-light', 'pin-light', 'hard-mix', 'subtract', 'divide',
] as const;

/** The 16 W3C modes that Canvas 2D, CSS (SVG) and PDF implement natively. */
export const NATIVE_BLEND_MODES: ReadonlySet<string> = new Set(['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light', 'soft-light', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity']);
export type BlendMode = (typeof BLEND_MODES)[number];
/** v20: the modes one fill or stroke may use on its own (Appearance panel) — the ones Canvas 2D, SVG and PDF all draw natively */
export const PAINT_BLEND_MODES = ['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light', 'soft-light', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity'] as const;
export type PaintBlendMode = (typeof PAINT_BLEND_MODES)[number];

/** sRGB colour: r,g,b in 0..255, a in 0..1 (straight alpha). */
export interface RGBA {
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface GradientStop {
  offset: number;
  color: RGBA;
  /**
   * v16: where, between this stop and the next, the two colours are mixed
   * half and half, as a fraction of the distance (0.01–0.99; absent: 0.5, a
   * straight blend). Ignored on the last stop. See core/document/gradients.
   */
  midpoint?: number;
}

/** Gradient coordinates are in the object's local user space. */
export type Paint =
  | { type: 'none' }
  /**
   * `swatchId` (format v7): linked to a global swatch, whose colour edits it
   * follows; `tint` (format v19): a tint of that swatch, 0–100 % (absent:
   * 100 %, the swatch itself), mixed with white. `color` is always the
   * colour drawn.
   */
  | { type: 'solid'; color: RGBA; swatchId?: ID; tint?: number }
  | { type: 'linear'; stops: GradientStop[]; x1: number; y1: number; x2: number; y2: number }
  | { type: 'radial'; stops: GradientStop[]; cx: number; cy: number; r: number; fx: number; fy: number }
  | { type: 'pattern'; assetId: ID; scale: number; rotation: number; offsetX: number; offsetY: number };

/**
 * v20 (Appearance stack): what one fill or stroke may carry of its own.
 * `blendMode` blends this paint with what is drawn beneath it (absent:
 * normal); `pathEffects` are vector effects applied, in order, to the
 * object's drawn outline for this paint only (after the object's own vector
 * effects; absent: none).
 */
export interface PaintAppearance {
  blendMode?: PaintBlendMode;
  pathEffects?: PathEffect[];
}

export interface Fill extends PaintAppearance {
  id: ID;
  paint: Paint;
  opacity: number;
  enabled: boolean;
}

/**
 * v20: one entry of an object's appearance stack — a fill or a stroke by id,
 * listed bottom (drawn first) to top. See core/document/appearance.ts for how
 * a stack that misses or repeats ids is read.
 */
export interface AppearanceRef {
  kind: 'fill' | 'stroke';
  id: ID;
}

export type StrokeAlign = 'center' | 'inside' | 'outside';

/** where the dash pattern goes: exactly as given from the path's start, or fitted to corners and path ends */
export type DashAlign = 'exact' | 'corners';

export interface Stroke extends PaintAppearance {
  id: ID;
  paint: Paint;
  width: number;
  cap: LineCap;
  join: LineJoin;
  miterLimit: number;
  dash: number[];
  dashOffset: number;
  /**
   * v18: 'corners' fits the dashes to the path — a dash centred on every
   * corner, whole dashes at the ends of an open path, the pattern scaled a
   * little in each stretch to fit; the offset does not apply. Absent or
   * 'exact': the pattern as given, from the start of the path.
   */
  dashAlign?: DashAlign;
  align: StrokeAlign;
  opacity: number;
  enabled: boolean;
  /** Variable width: multipliers of `width` at normalized path length t (sorted by t). */
  widthProfile: Array<{ t: number; w: number }> | null;
  /** Arrowheads on the ends of open subpaths (format v11); absent = none. */
  arrowStart?: Arrowhead | null;
  arrowEnd?: Arrowhead | null;
  /** where the tip goes: beyond the end of the path (default) or at it */
  arrowPlacement?: ArrowPlacement;
  /**
   * v17: a calligraphic brush — the stroke is what an elliptical nib (as long
   * as `width`) leaves along the path; absent: an ordinary stroke. Dashes,
   * alignment and the width profile do not apply to a brushed stroke.
   */
  brush?: CalligraphicBrush | null;
}

export type Adjustment =
  | { kind: 'brightnessContrast'; brightness: number; contrast: number }
  | { kind: 'exposure'; exposure: number; offset: number; gamma: number }
  | { kind: 'levels'; inBlack: number; inWhite: number; gamma: number; outBlack: number; outWhite: number }
  | { kind: 'curves'; points: Array<[number, number]>; r?: Array<[number, number]>; g?: Array<[number, number]>; b?: Array<[number, number]> }
  | { kind: 'hueSaturation'; hue: number; saturation: number; lightness: number; colorize: boolean }
  | { kind: 'vibrance'; vibrance: number; saturation: number }
  | {
      kind: 'colorBalance';
      shadows: [number, number, number];
      midtones: [number, number, number];
      highlights: [number, number, number];
      preserveLuminosity: boolean;
    }
  | { kind: 'blackWhite'; reds: number; yellows: number; greens: number; cyans: number; blues: number; magentas: number }
  | { kind: 'invert' }
  | { kind: 'threshold'; level: number }
  | { kind: 'posterize'; levels: number };

export type AdjustmentKind = Adjustment['kind'];

export type EffectBody =
  | { type: 'gaussianBlur'; radius: number }
  | { type: 'motionBlur'; angle: number; distance: number }
  | { type: 'dropShadow'; dx: number; dy: number; blur: number; color: RGBA; opacity: number }
  | { type: 'outerGlow'; blur: number; color: RGBA; opacity: number }
  | { type: 'noise'; amount: number; monochrome: boolean; seed: number }
  | { type: 'unsharpMask'; amount: number; radius: number; threshold: number }
  /** format v8: the edges fade from transparent at the outline to opaque `radius` inside (Illustrator: Stylize ▸ Feather) */
  | { type: 'feather'; radius: number }
  | { type: 'adjustment'; adjustment: Adjustment }
  // ── layer styles (format v4) ──
  | { type: 'innerShadow'; dx: number; dy: number; blur: number; choke: number; color: RGBA; opacity: number }
  | { type: 'innerGlow'; blur: number; choke: number; source: 'edge' | 'center'; color: RGBA; opacity: number }
  | { type: 'bevel'; style: 'inner' | 'outer' | 'emboss' | 'pillow'; direction: 'up' | 'down'; depth: number; size: number; soften: number; angle: number; altitude: number; highlight: RGBA; highlightOpacity: number; shadow: RGBA; shadowOpacity: number }
  | { type: 'layerStroke'; size: number; position: 'outside' | 'inside' | 'center'; color: RGBA; opacity: number }
  | { type: 'colorOverlay'; color: RGBA; opacity: number }
  | { type: 'gradientOverlay'; stops: GradientStop[]; angle: number; style: 'linear' | 'radial'; reverse: boolean; opacity: number }
  | { type: 'satin'; dx: number; dy: number; blur: number; invert: boolean; color: RGBA; opacity: number };

/** Effects that draw on, around or beneath the content without changing its pixels first (Photoshop-style layer styles). */
export const LAYER_STYLE_TYPES = ['innerShadow', 'innerGlow', 'bevel', 'layerStroke', 'colorOverlay', 'gradientOverlay', 'satin'] as const;

export type Effect = { id: ID; enabled: boolean } & EffectBody;
export type EffectType = EffectBody['type'];

/** Raster layer mask in node-local coordinates (1 mask px = 1 local unit). */
export interface LayerMask {
  rasterId: ID;
  x: number;
  y: number;
  width: number;
  height: number;
  enabled: boolean;
  inverted: boolean;
  /** value outside the mask bitmap: 255 reveals, 0 hides */
  outside: 0 | 255;
}

export interface VectorMask {
  geometry: PathGeometry;
  enabled: boolean;
  inverted: boolean;
}

/**
 * Opacity mask (format v13, Illustrator's Transparency panel): the mask
 * artwork is a small scene of its own (`nodes`, `rootId` a group), in the
 * masked object's local coordinates, so it follows the object. Its luminance
 * sets the object's opacity: white shows, black hides. `clip`: outside the
 * artwork the object is hidden (else shown); `inverted`: dark shows instead.
 * The artwork is vector only (paths, text, groups) and has no opacity masks
 * of its own.
 */
export interface OpacityMask {
  rootId: ID;
  nodes: Record<ID, SceneNode>;
  enabled: boolean;
  clip: boolean;
  inverted: boolean;
}

export type NodeType = 'group' | 'path' | 'text' | 'image' | 'raster' | 'adjustment' | 'symbol';

export interface NodeBase {
  id: ID;
  type: NodeType;
  name: string;
  parent: ID | null;
  /** local → parent */
  transform: Mat;
  visible: boolean;
  locked: boolean;
  opacity: number;
  blendMode: BlendMode;
  /** Clipping mask: content clipped to the nearest unclipped sibling below. */
  clipped: boolean;
  mask: LayerMask | null;
  vectorMask: VectorMask | null;
  /** opacity mask (format v13); absent or null for none */
  opacityMask?: OpacityMask | null;
  /**
   * The graphic style last applied to the object (format v14; absent or null
   * for none). Redefine Graphic Style updates the objects that still have this
   * style's appearance; once the appearance is edited the link has no effect.
   */
  graphicStyle?: ID | null;
  effects: Effect[];
  /**
   * Fill opacity 0..1 (format v4; absent = 1): fades the object's own pixels
   * but not its layer styles or drop shadow, unlike `opacity`.
   */
  fillOpacity?: number;
  /** object revision; bumped on every committed change (cache keys, §80.2) */
  rev: number;
}

/**
 * Live generators (VEC-24, format v3). A group with a generator draws its
 * children (the editable sources) plus copies or intermediate steps computed
 * from them at render time; editing a source updates the result.
 */
export type LiveGenerator =
  | { kind: 'repeatGrid'; cols: number; rows: number; gapX: number; gapY: number }
  | { kind: 'repeatRadial'; count: number; radius: number; angle: number }
  | { kind: 'blend'; steps: number }
  | { kind: 'livePaint'; fills: LivePaintFill[] };

/**
 * Live Paint: a colour for the region of the sources' arrangement that
 * contains (x, y) in the group's local space. When the sources change, the
 * colour follows whatever region is at that point.
 */
export interface LivePaintFill {
  x: number;
  y: number;
  color: RGBA;
}

export interface GroupNode extends NodeBase {
  type: 'group';
  children: ID[];
  /** live Repeat / Blend (format v3); absent or null for an ordinary group */
  live?: LiveGenerator | null;
  /**
   * Pass Through (format v4): the group is not composited on its own, so
   * adjustment layers and blend modes inside it act on everything beneath
   * the group. Applies while the group has full opacity, Normal mode and no
   * mask or effects; otherwise the group is isolated as usual.
   */
  passThrough?: boolean;
}

export interface PathNode extends NodeBase {
  type: 'path';
  geometry: PathGeometry;
  /** live shape parameters; null once anchors are edited directly */
  shape: ShapeParams | null;
  fills: Fill[];
  strokes: Stroke[];
  /**
   * Vector effects (format v6; absent = none): Round Corners, Zig Zag,
   * Roughen, Pucker & Bloat, applied in order to the outline that is drawn,
   * exported and hit-tested. `geometry` keeps the editable anchors.
   */
  pathEffects?: PathEffect[];
  /**
   * v20: the order fills and strokes are drawn in, bottom to top, so they
   * can interleave (a stroke under a fill, a fill between two strokes).
   * Absent: every fill, then every stroke, in array order.
   */
  appearance?: AppearanceRef[];
}

export type PathEffect = { id: ID; enabled: boolean } & PathEffectBody;

/** OpenType features a text style may switch on (OpenType panel; format v10) */
export const OT_FEATURES = [
  'liga', 'calt', 'dlig', 'swsh', 'salt', 'titl', 'ordn', 'frac',
  'tnum', 'pnum', 'lnum', 'onum', 'sups', 'subs', 'numr', 'dnom',
  'ss01', 'ss02', 'ss03', 'ss04', 'ss05', 'ss06', 'ss07', 'ss08', 'ss09', 'ss10',
  'ss11', 'ss12', 'ss13', 'ss14', 'ss15', 'ss16', 'ss17', 'ss18', 'ss19', 'ss20',
] as const;
export type OTFeature = (typeof OT_FEATURES)[number];

export interface TextStyle {
  fontFamily: string;
  fontWeight: number;
  fontStyle: 'normal' | 'italic';
  fontSize: number;
  color: RGBA;
  /** 1/1000 em added after every character */
  tracking: number;
  /** 1/1000 em manual kerning added after each character of the run (used on single-char runs) */
  kerning: number;
  baselineShift: number;
  horizontalScale: number;
  verticalScale: number;
  underline: boolean;
  strikethrough: boolean;
  /**
   * Character panel ▸ All Caps / Small Caps (format v8): how letters are
   * shown; the text itself keeps its case (search, editing and export of the
   * text are unchanged). Small caps are drawn as capitals at 70 % size.
   */
  caps?: 'allCaps' | 'smallCaps';
  /** Character panel ▸ Superscript / Subscript (format v8): 58.3 % size, raised / lowered by 33.3 % of the size */
  position?: 'superscript' | 'subscript';
  /**
   * OpenType panel (format v10): feature tags switched on (sorted, from
   * `OT_FEATURES`), e.g. "liga", "frac", "ss02". Applied from the font file
   * when it can be read (bundled or imported fonts); otherwise the text is
   * drawn without them.
   */
  features?: string[];
}

export interface TextRun {
  text: string;
  style: TextStyle;
}

export interface ParagraphStyle {
  align: 'left' | 'center' | 'right' | 'justify';
  /** px; 0 = auto (1.2 × largest font size on the line) */
  leading: number;
  indentFirst: number;
  indentLeft: number;
  indentRight: number;
  spaceBefore: number;
  spaceAfter: number;
  /** auto font kerning (font's kern table) */
  autoKerning: boolean;
  /** CJK line-breaking rules (kinsoku) */
  cjkLineBreak: boolean;
}

export type TextMode = 'point' | 'area' | 'path';

export interface TextNode extends NodeBase {
  type: 'text';
  runs: TextRun[];
  paragraph: ParagraphStyle;
  mode: TextMode;
  /** area text box size (local units); ignored for point text */
  boxWidth: number;
  boxHeight: number;
  /** baseline path for path text (local coordinates) */
  path: PathGeometry | null;
  pathStartOffset: number;
  writingMode: 'horizontal' | 'vertical';
}

export interface ImageNode extends NodeBase {
  type: 'image';
  assetId: ID;
  /** natural pixel size of the asset */
  width: number;
  height: number;
  /** non-destructive crop in image pixels */
  crop: { x: number; y: number; width: number; height: number } | null;
  smoothing: boolean;
}

export interface RasterNode extends NodeBase {
  type: 'raster';
  rasterId: ID;
  width: number;
  height: number;
  /** lock transparent pixels (painting preserves alpha) */
  lockAlpha: boolean;
}

export interface AdjustmentNode extends NodeBase {
  type: 'adjustment';
  adjustment: Adjustment;
}

/** An instance of a symbol: renders the definition's content through its own transform/opacity/effects. */
export interface SymbolNode extends NodeBase {
  type: 'symbol';
  symbolId: ID;
}

export type SceneNode = GroupNode | PathNode | TextNode | ImageNode | RasterNode | AdjustmentNode | SymbolNode;

/**
 * A symbol definition (format v2): a self-contained scene (its own node map
 * with a root group) in the definition's local coordinates. Instances never
 * nest inside definitions; editing the definition updates every instance.
 */
export interface SymbolDef {
  id: ID;
  name: string;
  rootId: ID;
  nodes: Record<ID, SceneNode>;
}

export interface Artboard {
  id: ID;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** null = transparent */
  background: RGBA | null;
}

export interface AssetMeta {
  id: ID;
  kind: 'image' | 'font';
  mime: string;
  sha256: string;
  byteLength: number;
  name: string;
  width?: number;
  height?: number;
  fontFamily?: string;
  fontWeight?: number;
  fontStyle?: 'normal' | 'italic';
}

export interface RasterMeta {
  id: ID;
  width: number;
  height: number;
  channels: 1 | 4;
}

/**
 * A ruler guide (a line across the canvas at `position` on the other axis),
 * or (format v12) a path guide made from a path with View ▸ Guides ▸ Make
 * Guides: the path's geometry and world transform (the guide is drawn at
 * transform · geometry), with its name, fills and strokes kept so Release
 * Guides gives the same path back.
 */
export type Guide = AxisGuide | PathGuide;
export interface AxisGuide {
  id: ID;
  axis: 'x' | 'y';
  position: number;
}
export interface PathGuide {
  id: ID;
  axis: 'path';
  geometry: PathGeometry;
  transform: Mat;
  name?: string;
  fills?: Fill[];
  strokes?: Stroke[];
  /** v20 */
  appearance?: AppearanceRef[];
}

export interface Swatch {
  id: ID;
  name: string;
  color: RGBA;
  /** format v7: objects filled or stroked from a global swatch change colour when it is edited */
  global?: boolean;
}

/**
 * A saved appearance (Graphic Styles panel, format v14): fills, strokes and
 * vector effects (paths only), effects, opacity, blend mode and fill opacity.
 */
export interface GraphicStyle {
  id: ID;
  name: string;
  fills: Fill[];
  strokes: Stroke[];
  pathEffects: PathEffect[];
  /** v20: the drawing order of the fills and strokes (absent: fills, then strokes) */
  appearance?: AppearanceRef[];
  effects: Effect[];
  opacity: number;
  blendMode: BlendMode;
  fillOpacity: number;
}

export interface Bleed {
  top: number;
  right: number;
  bottom: number;
  left: number;
}
export const NO_BLEED: Bleed = { top: 0, right: 0, bottom: 0, left: 0 };

export interface FormativeDocument {
  id: ID;
  name: string;
  formatVersion: number;
  created: string;
  modified: string;
  units: Units;
  /** pixels per inch used for unit conversion & print output */
  ppi: number;
  colorSpace: 'srgb';
  artboards: Artboard[];
  rootId: ID;
  nodes: Record<ID, SceneNode>;
  assets: Record<ID, AssetMeta>;
  rasters: Record<ID, RasterMeta>;
  /** symbol definitions (format v2+) */
  symbols: Record<ID, SymbolDef>;
  guides: Guide[];
  swatches: Swatch[];
  /** Graphic Styles panel (format v14; absent = none) */
  graphicStyles?: GraphicStyle[];
  grid: { size: number; subdivisions: number };
  /** print bleed around every artboard, in document pixels (format v5+); written to PDF as the bleed box */
  bleed: Bleed;
  /** document revision; bumped on every committed change */
  rev: number;
}
