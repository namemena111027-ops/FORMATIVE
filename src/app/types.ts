import type { VectorWandOptions } from './ops/vectorSelect';
import type { KeymapState } from './keymap';
import type { Layouts } from './panelLayout';
import type { RGBA, GradientStop, ID } from '../core/document/types';
import type { BrushSettings } from '../engine/raster/brush';
import type { SelectionOp } from '../core/selections/selectionMask';

export type ToolId =
  | 'select' | 'direct' | 'pen' | 'addAnchor' | 'deleteAnchor' | 'convertAnchor' | 'curvature'
  | 'rect' | 'roundRect' | 'ellipse' | 'line' | 'polygon' | 'star' | 'arc' | 'spiral'
  | 'type' | 'typePath' | 'brush' | 'eraser' | 'paintBucket' | 'magicEraser' | 'clone' | 'heal' | 'dodge' | 'burn' | 'sponge' | 'smudge'
  | 'marqueeRect' | 'marqueeEllipse' | 'lasso' | 'polyLasso' | 'magicWand'
  | 'crop' | 'eyedropper' | 'gradient' | 'hand' | 'zoom' | 'shapeBuilder' | 'artboard' | 'liquify' | 'distort' | 'quickSelect' | 'warp' | 'livePaint' | 'objectSelect' | 'pencil' | 'smooth' | 'pathEraser' | 'join' | 'scissors' | 'knife' | 'width' | 'rectGrid' | 'polarGrid' | 'freeTransform' | 'rotate' | 'reflect' | 'scale' | 'shear' | 'groupSelect' | 'vectorWand' | 'vectorLasso';

export type Workspace = 'essentials' | 'vector' | 'raster' | 'hybrid' | 'typography' | 'photo' | 'illustration';

export interface ToolOptions {
  brush: BrushSettings;
  eraser: BrushSettings;
  /** Clone Stamp and Healing Brush: aligned source; read the source from all visible layers (merged) instead of the painted layer */
  clone: BrushSettings & { aligned: boolean; sampleAll: boolean };
  tone: BrushSettings & { range: 'shadows' | 'midtones' | 'highlights'; exposure: number; saturate: boolean };
  /** Smudge tool: strength 0..1, start with the foreground colour, read colours from all visible layers */
  smudge: BrushSettings & { strength: number; fingerPainting: boolean; sampleAll: boolean };
  liquify: { size: number; pressure: number; mode: 'push' | 'restore' };
  distort: { mode: 'distort' | 'perspective' };
  warp: { grid: 2 | 3 | 4 | 5 };
  shape: { cornerRadius: number; sides: number; starPoints: number; starInner: number; spiralTurns: number; spiralDecay: number; arcSweep: number; arcClosed: boolean };
  /** Rectangular Grid tool (skews in %, −100…100) */
  rectGrid: { hDividers: number; vDividers: number; hSkew: number; vSkew: number; frame: boolean; fill: boolean };
  /** Polar Grid tool (skews in %, −100…100) */
  /** Free Transform tool: what dragging a corner does (Ctrl/⌘ and Ctrl/⌘+Alt+Shift choose the distorts for one drag) */
  freeTransform: { mode: 'free' | 'perspective' | 'distort' };
  polarGrid: { concentric: number; radial: number; concentricSkew: number; radialSkew: number; compound: boolean; fill: boolean };
  selection: { mode: SelectionOp; feather: number; antialias: boolean };
  wand: { tolerance: number; contiguous: boolean; sampleMerged: boolean };
  /** Paint Bucket and Magic Eraser */
  bucket: { tolerance: number; contiguous: boolean; allLayers: boolean; antialias: boolean };
  quick: { size: number; tolerance: number; sampleMerged: boolean };
  objectSelect: { sampleMerged: boolean };
  text: { fontFamily: string; fontSize: number; fontWeight: number };
  gradient: { kind: 'linear' | 'radial'; stops: GradientStop[] };
  crop: { ratio: 'free' | '1:1' | '4:3' | '3:2' | '16:9' | 'original'; deletePixels: boolean };
  eyedropper: { sample: 'merged' | 'layer' };
  pen: { rubberBand: boolean };
  /** Direct Selection: Delete on anchors removes the segments around them so the path breaks (Illustrator); absent = follow the keyboard preset */
  direct?: { deleteSplits?: boolean };
  /** fidelity: curve-fit tolerance in screen px (higher = smoother, fewer anchors) */
  /** editSelected (default on) and within (screen px, default 12): Edit selected paths; absent in older saved preferences */
  pencil: { fidelity: number; closeNearStart: boolean; fillNew: boolean; editSelected?: boolean; within?: number };
  /** Magic Wand for vector objects (Illustrator's Magic Wand panel) */
  vectorWand: VectorWandOptions;
}

export interface ViewSettings {
  rulers: boolean;
  grid: boolean;
  guides: boolean;
  /** View ▸ Lock Guides: guides cannot be chosen, moved or deleted on the canvas */
  guidesLocked: boolean;
  pixelGrid: boolean;
  /** View ▸ Show Transparency Grid: artboards show a checkerboard where nothing is painted */
  transparencyGrid?: boolean;
  /** Scale Corners: live rectangle corners scale with the rectangle (on unless false) */
  scaleCorners?: boolean;
  /** Align ▸ Use Preview Bounds: align and distribute by the painted bounds (stroke width and effects included) */
  previewBounds?: boolean;
  /** Scale Strokes & Effects (Properties panel, Scale dialog): absent or true = strokes and effects scale with the objects */
  scaleStrokes?: boolean;
  /** Preferences ▸ Keyboard Increment: how far an arrow key moves the selection, in document px (Shift: ten times); absent = 1 */
  keyIncrement?: number;
  snap: { enabled: boolean; grid: boolean; guides: boolean; objects: boolean; artboards: boolean; points: boolean };
}

export type ToastKind = 'info' | 'success' | 'warning' | 'error';
export interface Toast {
  id: number;
  kind: ToastKind;
  message: string;
  detail?: string;
  action?: { label: string; run: () => void };
  sticky?: boolean;
}

export type DialogState =
  | { kind: 'new-document' }
  | { kind: 'export' }
  | { kind: 'image-size' }
  | { kind: 'canvas-size' }
  /** Object ▸ Artboards ▸ Rearrange */
  | { kind: 'arrange-artboards' }
  | { kind: 'export-screens' }
  | { kind: 'new-guides' }
  | { kind: 'grid-options' }
  | { kind: 'document-setup' }
  | { kind: 'preferences' }
  | { kind: 'split-grid' }
  | { kind: 'filter'; filter: string }
  | { kind: 'adjustment'; adjustment: string; destructive: boolean }
  | { kind: 'about' }
  | { kind: 'shortcuts' }
  | { kind: 'report'; title: string; items: string[] }
  | { kind: 'confirm'; title: string; message: string; confirmLabel: string; danger?: boolean; onConfirm: () => void; onAlt?: { label: string; run: () => void } }
  | { kind: 'projects' }
  | { kind: 'templates' }
  | { kind: 'offset-path' }
  /** Object ▸ Generate Vector (image trace) */
  | { kind: 'generate-vector' }
  /** Edit ▸ Find and Replace */
  | { kind: 'find-replace' }
  | { kind: 'blend' }
  | { kind: 'repeat' }
  /** Object ▸ Transform dialogs and the transform tools' Alt-click (origin null = the selection's centre) */
  | { kind: 'transform'; op: 'move' | 'rotate' | 'reflect' | 'scale' | 'shear' | 'each'; origin: { x: number; y: number } | null }
  | { kind: 'prompt'; title: string; label: string; value: string; onSubmit: (v: string) => void };

export interface PanelState {
  collapsed: boolean;
  visible: boolean;
}

export interface EditorState {
  sessions: string[];
  activeId: string | null;
  tool: ToolId;
  /** last used tool per tool group (toolbar remembers the visible member) */
  groupTool: Record<string, ToolId>;
  /** which of the toolbar's fill / stroke boxes is in front (the Color, Gradient and None buttons act on it) */
  colorTarget: 'fill' | 'stroke';
  /** the toolbar in one or two columns */
  toolbarColumns: 1 | 2;
  options: ToolOptions;
  fill: RGBA | null;
  stroke: RGBA | null;
  strokeWidth: number;
  workspace: Workspace;
  /** UI brightness ('system' follows the OS: light or medium dark) */
  theme: 'dark' | 'medium' | 'light' | 'system';
  lang: 'zh-TW' | 'en';
  dockWidth: number;
  /** Properties ▸ Transform reference point within the selection bounds (0, 0.5 or 1 each; Illustrator's default is the centre) */
  refPoint: { u: number; v: number };
  /** panel states (collapsed, hidden) of the current workspace */
  panels: Record<string, PanelState>;
  /** panel states of the other workspaces, put back when switching to them */
  panelStates: Partial<Record<Workspace, Record<string, PanelState>>>;
  panelOrder: string[];
  /** the panel open from the icon strip beside the dock (not saved) */
  stripOpen: string | null;
  /** the dock is collapsed to icons (its groups join the icon strip; saved) */
  dockCollapsed: boolean;
  /** the contextual task bar over the canvas is shown (Window menu; saved) */
  taskBar: boolean;
  /** the window is phone-narrow: the dock always shows as icons with a side drawer (not saved) */
  narrow: boolean;
  /** per-workspace panel arrangement: docked groups (tabs) and floating windows */
  layouts: Layouts;
  view: ViewSettings;
  dialog: DialogState | null;
  toasts: Toast[];
  /** every message shown this run (the menu bar's notifications list), newest last */
  notices: Array<{ id: number; kind: ToastKind; message: string; detail?: string; time: number }>;
  /** the id of the newest notice the notifications list has shown */
  noticesSeen: number;
  /** toolbar draw mode: where new objects go (Draw Normal / Draw Behind / Draw Inside the selected object) */
  drawMode: 'normal' | 'behind' | 'inside';
  contextMenu: { x: number; y: number } | null;
  palette: boolean;
  focusMode: boolean;
  recentCommands: string[];
  /** keyboard shortcuts: preset + user overrides (saved with the preferences) */
  keymap: KeymapState;
  /** bumped whenever a session changes (selector invalidation) */
  rev: number;
  /** show the start screen (project manager) */
  home: boolean;
  activeTextNode: ID | null;
  storageWarning: string | null;
}
