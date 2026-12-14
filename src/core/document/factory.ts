import { IDENTITY, type Mat } from '../geometry/matrix';
import type { PathGeometry } from '../geometry/path';
import { shapeToGeometry, type ShapeParams } from '../geometry/shapes';
import { newId } from './ids';
import { toPx } from './units';
import type {
  Adjustment, AdjustmentNode, Artboard, Fill, FormativeDocument, GroupNode, ImageNode, NodeBase, Paint, ParagraphStyle,
  PathNode, RasterNode, RGBA, Stroke, SymbolNode, TextNode, TextRun, TextStyle, Units,
} from './types';
import { FORMAT_VERSION, NO_BLEED } from './types';

export const rgba = (r: number, g: number, b: number, a = 1): RGBA => ({ r, g, b, a });
export const BLACK = rgba(0, 0, 0);
export const WHITE = rgba(255, 255, 255);

export const solid = (color: RGBA): Paint => ({ type: 'solid', color: { ...color } });

export function makeFill(paint: Paint, opacity = 1): Fill {
  return { id: newId('f'), paint, opacity, enabled: true };
}

export function makeStroke(paint: Paint, width = 1, opts: Partial<Stroke> = {}): Stroke {
  return {
    id: newId('s'),
    paint,
    width,
    cap: 'butt',
    join: 'miter',
    miterLimit: 10,
    dash: [],
    dashOffset: 0,
    align: 'center',
    opacity: 1,
    enabled: true,
    widthProfile: null,
    ...opts,
  };
}

function base(type: NodeBase['type'], name: string, transform: Mat = IDENTITY): Omit<NodeBase, 'type'> & { type: typeof type } {
  return {
    id: newId('n'),
    type,
    name,
    parent: null,
    transform,
    visible: true,
    locked: false,
    opacity: 1,
    blendMode: 'normal',
    clipped: false,
    mask: null,
    vectorMask: null,
    effects: [],
    rev: 0,
  };
}

export function createGroup(name = 'Group', children: string[] = []): GroupNode {
  return { ...base('group', name), type: 'group', children };
}

export function createPath(geometry: PathGeometry, opts: { name?: string; fills?: Fill[]; strokes?: Stroke[]; shape?: ShapeParams | null; transform?: Mat } = {}): PathNode {
  return {
    ...base('path', opts.name ?? 'Path', opts.transform),
    type: 'path',
    geometry,
    shape: opts.shape ?? null,
    fills: opts.fills ?? [makeFill(solid(WHITE))],
    strokes: opts.strokes ?? [makeStroke(solid(BLACK), 1)],
  };
}

export function createShape(shape: ShapeParams, opts: { name?: string; fills?: Fill[]; strokes?: Stroke[]; transform?: Mat } = {}): PathNode {
  const names: Record<ShapeParams['kind'], string> = {
    rect: 'Rectangle', ellipse: 'Ellipse', line: 'Line', polygon: 'Polygon', star: 'Star', arc: 'Arc', spiral: 'Spiral',
  };
  const openShape = shape.kind === 'line' || shape.kind === 'spiral' || (shape.kind === 'arc' && !shape.closed);
  return createPath(shapeToGeometry(shape), {
    name: opts.name ?? names[shape.kind],
    shape,
    fills: opts.fills ?? (openShape ? [] : undefined),
    strokes: opts.strokes,
    transform: opts.transform,
  });
}

export const defaultTextStyle = (overrides: Partial<TextStyle> = {}): TextStyle => ({
  fontFamily: 'Inter, "Noto Sans TC", "PingFang TC", "Microsoft JhengHei", sans-serif',
  fontWeight: 400,
  fontStyle: 'normal',
  fontSize: 36,
  color: { ...BLACK },
  tracking: 0,
  kerning: 0,
  baselineShift: 0,
  horizontalScale: 1,
  verticalScale: 1,
  underline: false,
  strikethrough: false,
  ...overrides,
});

export const defaultParagraph = (overrides: Partial<ParagraphStyle> = {}): ParagraphStyle => ({
  align: 'left',
  leading: 0,
  indentFirst: 0,
  indentLeft: 0,
  indentRight: 0,
  spaceBefore: 0,
  spaceAfter: 0,
  autoKerning: true,
  cjkLineBreak: true,
  ...overrides,
});

export function createText(
  text: string,
  opts: { name?: string; style?: Partial<TextStyle>; runs?: TextRun[]; paragraph?: Partial<ParagraphStyle>; mode?: TextNode['mode']; boxWidth?: number; boxHeight?: number; transform?: Mat; path?: PathGeometry | null } = {},
): TextNode {
  const runs = opts.runs ?? [{ text, style: defaultTextStyle(opts.style) }];
  const plain = runs.map((r) => r.text).join('');
  return {
    ...base('text', opts.name ?? (plain.slice(0, 24) || 'Text'), opts.transform),
    type: 'text',
    runs,
    paragraph: defaultParagraph(opts.paragraph),
    mode: opts.mode ?? 'point',
    boxWidth: opts.boxWidth ?? 300,
    boxHeight: opts.boxHeight ?? 200,
    path: opts.path ?? null,
    pathStartOffset: 0,
    writingMode: 'horizontal',
  };
}

export function createImage(assetId: string, width: number, height: number, opts: { name?: string; transform?: Mat } = {}): ImageNode {
  return { ...base('image', opts.name ?? 'Image', opts.transform), type: 'image', assetId, width, height, crop: null, smoothing: true };
}

export function createSymbolInstance(symbolId: string, opts: { name?: string; transform?: Mat } = {}): SymbolNode {
  return { ...base('symbol', opts.name ?? 'Symbol', opts.transform), type: 'symbol', symbolId };
}

export function createRaster(rasterId: string, width: number, height: number, opts: { name?: string; transform?: Mat } = {}): RasterNode {
  return { ...base('raster', opts.name ?? 'Pixel Layer', opts.transform), type: 'raster', rasterId, width, height, lockAlpha: false };
}

export function defaultAdjustment(kind: Adjustment['kind']): Adjustment {
  switch (kind) {
    case 'brightnessContrast':
      return { kind, brightness: 0, contrast: 0 };
    case 'exposure':
      return { kind, exposure: 0, offset: 0, gamma: 1 };
    case 'levels':
      return { kind, inBlack: 0, inWhite: 255, gamma: 1, outBlack: 0, outWhite: 255 };
    case 'curves':
      return { kind, points: [[0, 0], [255, 255]] };
    case 'hueSaturation':
      return { kind, hue: 0, saturation: 0, lightness: 0, colorize: false };
    case 'vibrance':
      return { kind, vibrance: 0, saturation: 0 };
    case 'colorBalance':
      return { kind, shadows: [0, 0, 0], midtones: [0, 0, 0], highlights: [0, 0, 0], preserveLuminosity: true };
    case 'blackWhite':
      return { kind, reds: 40, yellows: 60, greens: 40, cyans: 60, blues: 20, magentas: 80 };
    case 'invert':
      return { kind };
    case 'threshold':
      return { kind, level: 128 };
    case 'posterize':
      return { kind, levels: 4 };
  }
}

export function createAdjustmentLayer(adjustment: Adjustment, name?: string): AdjustmentNode {
  const labels: Record<Adjustment['kind'], string> = {
    brightnessContrast: 'Brightness/Contrast', exposure: 'Exposure', levels: 'Levels', curves: 'Curves',
    hueSaturation: 'Hue/Saturation', vibrance: 'Vibrance', colorBalance: 'Color Balance', blackWhite: 'Black & White',
    invert: 'Invert', threshold: 'Threshold', posterize: 'Posterize',
  };
  return { ...base('adjustment', name ?? labels[adjustment.kind]), type: 'adjustment', adjustment };
}

export interface NewDocumentOptions {
  name?: string;
  width: number;
  height: number;
  units?: Units;
  ppi?: number;
  background?: RGBA | null;
}

/**
 * The largest artboard area in document pixels: a pixel layer covers its artboard, and pixel
 * surfaces stop at 16384 × 16384 (engine/raster/surface.ts). New Document and artboard edits keep
 * within it; a document opened from a larger SVG keeps its size (a pixel layer then reports the limit).
 */
export const MAX_ARTBOARD_PIXELS = 16384 * 16384;

/** Whether an artboard of this size in document pixels can be made (and can take a pixel layer). */
export function artboardSizeOk(width: number, height: number): boolean {
  return Number.isFinite(width) && Number.isFinite(height) && Math.round(width) * Math.round(height) <= MAX_ARTBOARD_PIXELS;
}

export function createDocument(opts: NewDocumentOptions): FormativeDocument {
  const units = opts.units ?? 'px';
  const ppi = opts.ppi ?? 72;
  const w = Math.max(1, Math.round(toPx(opts.width, units, ppi)));
  const h = Math.max(1, Math.round(toPx(opts.height, units, ppi)));
  const root = createGroup('Root');
  const now = new Date().toISOString();
  const artboard: Artboard = {
    id: newId('ab'),
    name: 'Artboard 1',
    x: 0,
    y: 0,
    width: w,
    height: h,
    background: opts.background === undefined ? { ...WHITE } : opts.background,
  };
  return {
    id: newId('doc'),
    name: opts.name ?? 'Untitled',
    formatVersion: FORMAT_VERSION,
    created: now,
    modified: now,
    units,
    ppi,
    colorSpace: 'srgb',
    artboards: [artboard],
    rootId: root.id,
    nodes: { [root.id]: root },
    assets: {},
    rasters: {},
    symbols: {},
    guides: [],
    swatches: defaultSwatches(),
    grid: { size: 20, subdivisions: 4 },
    bleed: { ...NO_BLEED },
    rev: 0,
  };
}

export function defaultSwatches() {
  const colors: Array<[string, RGBA]> = [
    ['Black', rgba(0, 0, 0)], ['White', rgba(255, 255, 255)], ['Gray', rgba(128, 128, 128)],
    ['Red', rgba(230, 57, 70)], ['Orange', rgba(244, 140, 6)], ['Yellow', rgba(255, 209, 102)],
    ['Green', rgba(42, 157, 143)], ['Teal', rgba(6, 214, 160)], ['Blue', rgba(17, 138, 178)],
    ['Indigo', rgba(58, 12, 163)], ['Violet', rgba(114, 9, 183)], ['Pink', rgba(247, 37, 133)],
  ];
  return colors.map(([name, color]) => ({ id: newId('sw'), name, color }));
}
