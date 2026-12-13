import { Store } from './store';
import { DocSession } from './session';
import { canDrawInside } from './ops/drawMode';
import type { DialogState, EditorState, ToastKind, ToolId, ToolOptions, Workspace } from './types';
import type { FormativeDocument, ID, RGBA, SceneNode, GroupNode } from '../core/document/types';
import { createDocument, type NewDocumentOptions } from '../core/document/factory';
import { insertNode, sortByRenderOrder, isEffectivelyLocked, isEffectivelyVisible } from '../core/document/tree';
import { defaultBrush } from '../engine/raster/brush';
import { RenderResources } from '../engine/render/resources';
import { readPackage, PackageError } from '../core/serialization/format';
import type { Tool } from '../tools/types';
import { getTool, toolbarGroup } from '../tools/registry';
import { fitView } from './viewportOps';
import type { SameKind } from './ops/selectSame';
import type { TransformMemory } from './ops/transform';
import { DEFAULT_VECTOR_WAND } from './ops/vectorSelect';
import { defaultPanelStates } from './panelLayout';

export const DEFAULT_OPTIONS = (): ToolOptions => ({
  brush: { ...defaultBrush({ r: 0, g: 0, b: 0, a: 1 }), size: 20 },
  eraser: { ...defaultBrush(), size: 40, hardness: 0.6 },
  clone: { ...defaultBrush(), size: 40, hardness: 0.5, aligned: true, sampleAll: false },
  tone: { ...defaultBrush(), size: 60, hardness: 0.3, range: 'midtones', exposure: 0.5, saturate: false },
  smudge: { ...defaultBrush(), size: 30, hardness: 0.5, strength: 0.5, fingerPainting: false, sampleAll: false },
  liquify: { size: 80, pressure: 0.5, mode: 'push' },
  distort: { mode: 'distort' },
  warp: { grid: 3 },
  shape: { cornerRadius: 16, sides: 6, starPoints: 5, starInner: 0.5, spiralTurns: 3, spiralDecay: 0.8, arcSweep: 90, arcClosed: false },
  rectGrid: { hDividers: 5, vDividers: 5, hSkew: 0, vSkew: 0, frame: true, fill: false },
  freeTransform: { mode: 'free' },
  polarGrid: { concentric: 5, radial: 5, concentricSkew: 0, radialSkew: 0, compound: false, fill: false },
  selection: { mode: 'replace', feather: 0, antialias: true },
  wand: { tolerance: 32, contiguous: true, sampleMerged: false },
  bucket: { tolerance: 32, contiguous: true, allLayers: false, antialias: true },
  quick: { size: 30, tolerance: 24, sampleMerged: true },
  objectSelect: { sampleMerged: true },
  text: { fontFamily: 'Inter, "Noto Sans TC", "PingFang TC", "Microsoft JhengHei", sans-serif', fontSize: 48, fontWeight: 400 },
  gradient: { kind: 'linear', stops: [{ offset: 0, color: { r: 0, g: 0, b: 0, a: 1 } }, { offset: 1, color: { r: 255, g: 255, b: 255, a: 1 } }] },
  crop: { ratio: 'free', deletePixels: false },
  eyedropper: { sample: 'merged' },
  pen: { rubberBand: true },
  pencil: { fidelity: 2.5, closeNearStart: true, fillNew: false, editSelected: true, within: 12 },
  vectorWand: { ...DEFAULT_VECTOR_WAND },
});

export const DEFAULT_PANELS = ['properties', 'appearance', 'color', 'typography', 'effects', 'layers', 'history', 'align', 'brush', 'swatches', 'symbols'];

export interface Ui {
  /** the canvas size; coverRight: the width of chrome drawn over its right edge (an overlay scroll bar) */
  viewportSize: { width: number; height: number; coverRight?: number };
  requestRender: () => void;
}

/**
 * EditorEngine: the controlled entry point for every change (§37). UI
 * components and tools call engine methods; nothing touches the document or
 * pixels directly.
 */
export class EditorEngine {
  readonly store: Store<EditorState>;
  private sessions = new Map<string, DocSession>();
  private toastSeq = 0;
  private untitledSeq = 0;
  /** the number of the next "Untitled-N" document (counts up for the whole run, like a desktop editor) */
  nextUntitled(): number {
    return ++this.untitledSeq;
  }
  private currentTool: Tool | null = null;
  ui: Ui = { viewportSize: { width: 1200, height: 800 }, requestRender: () => {} };
  /** listeners for "document changed" (autosave, thumbnails) */
  onSessionCommit: ((s: DocSession) => void) | null = null;
  /** automation hook: when set and it returns true, runCommand only reports the id (shortcut dispatch tests) */
  commandSpy: ((id: string) => boolean) | null = null;
  /** the last Select ▸ Same command (Select ▸ Reselect repeats it) */
  lastSelectSame: SameKind | null = null;
  /** the last transform (Object ▸ Transform ▸ Transform Again repeats it) */
  lastTransform: TransformMemory | null = null;
  onSessionOpen: ((s: DocSession) => void) | null = null;
  onSessionClose: ((s: DocSession) => void) | null = null;

  constructor(initial?: Partial<EditorState>) {
    this.store = new Store<EditorState>({
      sessions: [],
      activeId: null,
      tool: 'select',
      groupTool: {},
      stripOpen: null,
      dockCollapsed: false,
      taskBar: true,
      narrow: false,
      colorTarget: 'fill',
      toolbarColumns: 2,
      options: DEFAULT_OPTIONS(),
      fill: { r: 255, g: 255, b: 255, a: 1 },
      stroke: { r: 0, g: 0, b: 0, a: 1 },
      strokeWidth: 1,
      drawMode: 'normal',
      workspace: 'essentials',
      theme: 'medium',
      lang: 'zh-TW',
      dockWidth: 265,
      refPoint: { u: 0.5, v: 0.5 },
      panels: defaultPanelStates(initial?.workspace ?? 'essentials'),
      panelStates: {},
      panelOrder: DEFAULT_PANELS,
      layouts: {},
      // the owner's design: Scale Corners and Scale Strokes & Effects off, and only snap to point among the snap options
      view: { rulers: false, grid: false, guides: true, guidesLocked: false, pixelGrid: true, scaleCorners: false, scaleStrokes: false, snap: { enabled: true, grid: false, guides: true, objects: false, artboards: true, points: true } },
      dialog: null,
      toasts: [],
      notices: [],
      noticesSeen: 0,
      contextMenu: null,
      palette: false,
      focusMode: false,
      recentCommands: [],
      keymap: { preset: 'formative', overrides: {} },
      rev: 0,
      home: true,
      activeTextNode: null,
      storageWarning: null,
      ...initial,
    });
  }

  get state(): EditorState {
    return this.store.get();
  }

  /** Bump UI revision (re-render subscribers). */
  notify(): void {
    this.store.set((s) => ({ rev: s.rev + 1 }));
    this.ui.requestRender();
  }

  // ── sessions ───────────────────────────────────────────────────────────
  active(): DocSession | null {
    const id = this.state.activeId;
    return id ? this.sessions.get(id) ?? null : null;
  }

  requireActive(): DocSession {
    const s = this.active();
    if (!s) throw new Error('No open document');
    return s;
  }

  session(id: string): DocSession | undefined {
    return this.sessions.get(id);
  }

  allSessions(): DocSession[] {
    return this.state.sessions.map((id) => this.sessions.get(id)!).filter(Boolean);
  }

  addSession(s: DocSession, activate = true): DocSession {
    this.sessions.set(s.id, s);
    s.subscribe(() => this.notify());
    s.onCommit = () => this.onSessionCommit?.(s);
    s.res.onChange(() => this.notify());
    this.store.set((st) => ({ sessions: [...st.sessions, s.id], activeId: activate ? s.id : st.activeId, home: false }));
    this.onSessionOpen?.(s);
    this.notify();
    return s;
  }

  newDocument(opts: NewDocumentOptions): DocSession {
    const doc = createDocument(opts);
    return this.addSession(new DocSession(doc));
  }

  /** Open a document model whose rasters/assets are already loaded into `res`. */
  openDocument(doc: FormativeDocument, res: RenderResources, projectId?: string): DocSession {
    return this.addSession(new DocSession(doc, res, projectId));
  }

  async openPackage(bytes: Uint8Array, opts: { projectId?: string; name?: string; readOnly?: string } = {}): Promise<DocSession> {
    const pkg = await readPackage(bytes);
    const res = new RenderResources();
    for (const [id, s] of pkg.rasters) res.rasters.set(id, s);
    const decodes: Promise<void>[] = [];
    for (const [id, b] of pkg.assets) {
      const meta = pkg.doc.assets[id];
      if (meta.kind === 'image') decodes.push(res.addImage(id, b, meta.mime));
      else if (meta.kind === 'font' && meta.fontFamily) decodes.push(res.registerFont(id, meta.fontFamily, b, { weight: String(meta.fontWeight ?? 400), style: meta.fontStyle ?? 'normal' }).catch(() => undefined));
      if (!res.images.has(id)) res.images.set(id, { bytes: b, mime: meta.mime, source: null, status: meta.kind === 'font' ? 'ready' : 'pending' });
    }
    const s = this.openDocument(pkg.doc, res, opts.projectId ?? pkg.doc.id);
    if (opts.readOnly) {
      s.readOnly = true;
      s.readOnlyReason = opts.readOnly;
    }
    if (pkg.warnings.length) this.dialog({ kind: 'report', title: 'report.recovered', items: pkg.warnings });
    if (pkg.migratedFrom !== null) this.toast('info', 'toast.migrated', String(pkg.migratedFrom));
    await Promise.all(decodes);
    this.notify();
    return s;
  }

  activate(id: string): void {
    if (!this.sessions.has(id)) return;
    this.currentTool?.cancel?.(this.toolContext());
    this.store.set({ activeId: id, home: false });
    this.notify();
  }

  /** Close a session. Unsaved changes require `force` (the UI asks first, §12.4). */
  closeSession(id: string, force = false): boolean {
    const s = this.sessions.get(id);
    if (!s) return true;
    if (s.dirty && !force) return false;
    if (s === this.active()) this.currentTool?.cancel?.(this.toolContext());
    this.onSessionClose?.(s);
    s.dispose();
    this.sessions.delete(id);
    this.store.set((st) => {
      const sessions = st.sessions.filter((x) => x !== id);
      const idx = st.sessions.indexOf(id);
      const activeId = st.activeId === id ? sessions[Math.min(idx, sessions.length - 1)] ?? null : st.activeId;
      return { sessions, activeId, home: sessions.length === 0 ? true : st.home };
    });
    this.notify();
    return true;
  }

  // ── tools ──────────────────────────────────────────────────────────────
  /**
   * spring: a temporary switch (Space → hand). A tool that can be suspended
   * (e.g. the pen between clicks) keeps its in-progress state for when it returns.
   */
  setTool(id: ToolId, opts: { spring?: boolean } = {}): void {
    if (this.state.tool === id && this.currentTool) return;
    const ctx = this.toolContext();
    if (!(opts.spring && this.currentTool?.suspendable?.(ctx))) this.currentTool?.deactivate?.(ctx);
    const t = getTool(id);
    this.currentTool = t;
    const group = toolbarGroup(id) ?? t.meta.group;
    this.store.set((s) => ({ tool: id, groupTool: group ? { ...s.groupTool, [group]: id } : s.groupTool }));
    t.activate?.(ctx);
    this.notify();
  }

  tool(): Tool {
    if (!this.currentTool) this.currentTool = getTool(this.state.tool);
    return this.currentTool;
  }

  toolContext() {
    return { engine: this, session: this.active() };
  }

  setOptions(patch: Partial<ToolOptions> | ((o: ToolOptions) => Partial<ToolOptions>)): void {
    this.store.set((s) => ({ options: { ...s.options, ...(typeof patch === 'function' ? patch(s.options) : patch) } }));
    this.ui.requestRender();
  }

  setColors(patch: Partial<Pick<EditorState, 'fill' | 'stroke' | 'strokeWidth'>>): void {
    this.store.set(patch);
    const fill = this.state.fill;
    if (fill) this.setOptions((o) => ({ brush: { ...o.brush, color: fill } }));
  }

  /**
   * Switch workspace. Each workspace keeps its own layout and panel states:
   * the current ones are put aside and the new workspace's come back (its
   * defaults the first time).
   */
  setWorkspace(w: Workspace): void {
    this.store.set((s) =>
      s.workspace === w
        ? {}
        : { workspace: w, panelStates: { ...s.panelStates, [s.workspace]: s.panels, [w]: undefined }, panels: s.panelStates[w] ?? defaultPanelStates(w) },
    );
    this.notify();
  }

  // ── feedback ───────────────────────────────────────────────────────────
  toast(kind: ToastKind, message: string, detail?: string, action?: { label: string; run: () => void }, sticky = false): number {
    const id = ++this.toastSeq;
    this.store.set((s) => ({ toasts: [...s.toasts.slice(-4), { id, kind, message, detail, action, sticky }], notices: [...s.notices.slice(-49), { id, kind, message, detail, time: Date.now() }] }));
    if (!sticky) setTimeout(() => this.dismissToast(id), kind === 'error' ? 9000 : 4500);
    return id;
  }

  /** A message for the notifications list only, without a toast (something worth knowing, not urgent). */
  notice(kind: ToastKind, message: string, detail?: string): void {
    const id = ++this.toastSeq;
    this.store.set((s) => ({ notices: [...s.notices.slice(-49), { id, kind, message, detail, time: Date.now() }] }));
  }

  dismissToast(id: number): void {
    this.store.set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
  }

  dialog(d: DialogState | null): void {
    this.store.set({ dialog: d });
  }

  /** Run an action, turning exceptions into user-facing errors (§67). */
  guard<T>(fn: () => T, errorKey = 'error.operation'): T | undefined {
    try {
      return fn();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.toast('error', errorKey, msg);
      logUnexpected(e, msg);
      return undefined;
    }
  }

  async guardAsync<T>(fn: () => Promise<T>, errorKey = 'error.operation'): Promise<T | undefined> {
    try {
      return await fn();
    } catch (e) {
      const msg = e instanceof PackageError || e instanceof Error ? e.message : String(e);
      this.toast('error', errorKey, msg);
      logUnexpected(e, msg);
      return undefined;
    }
  }

  // ── selection helpers ──────────────────────────────────────────────────
  selectedNodes(): SceneNode[] {
    const s = this.active();
    if (!s) return [];
    return s.selection.map((id) => s.doc.nodes[id]).filter(Boolean);
  }

  /** Editable selection: excludes locked or hidden nodes (§38). */
  editableSelection(): ID[] {
    const s = this.active();
    if (!s) return [];
    return s.selection.filter((id) => s.doc.nodes[id] && !isEffectivelyLocked(s.doc, id) && isEffectivelyVisible(s.doc, id));
  }

  /**
   * The layers a Layer-menu command acts on: the editable selection, or, with nothing selected,
   * the active layer (Photoshop: Layer ▸ Layer Mask ▸ Disable works on the highlighted layer after
   * Deselect, which clears the object selection but keeps the active layer).
   */
  layerTargets(): ID[] {
    const ids = this.editableSelection();
    if (ids.length) return ids;
    const s = this.active();
    const a = s?.activeLayer;
    return s && a && s.doc.nodes[a] && !isEffectivelyLocked(s.doc, a) && isEffectivelyVisible(s.doc, a) ? [a] : [];
  }

  select(ids: ID[]): void {
    const s = this.active();
    if (!s) return;
    s.pathEdit = null;
    s.setSelection(ids);
  }

  /** Where new objects are inserted: above the active layer, in its parent (Photoshop-style). */
  /**
   * Where a new object goes. Draw Normal: above the last selected object (or
   * the active layer). Draw Behind: below it instead (the bottom when there is
   * nothing to refer to). Draw Inside: above the selected object and clipped
   * to it (`clipped`), so what is drawn shows only inside that object.
   */
  insertionPoint(s: DocSession): { parent: ID; index: number | undefined; clipped?: boolean } {
    const ref = s.selection[s.selection.length - 1] ?? s.activeLayer;
    const n = ref ? s.doc.nodes[ref] : undefined;
    const mode = this.state.drawMode;
    // isolation mode: new objects go into the isolated group (on top, unless placed above an object inside it)
    if (s.isolated && s.doc.nodes[s.isolated] && !(n && s.isInsideIsolation(n.id))) return { parent: s.isolated, index: mode === 'behind' ? 0 : undefined };
    if (n && n.parent && !isEffectivelyLocked(s.doc, n.parent)) {
      const p = s.doc.nodes[n.parent] as GroupNode;
      const at = p.children.indexOf(n.id);
      if (mode === 'inside' && canDrawInside(s)) return { parent: p.id, index: at + 1, clipped: true };
      return { parent: p.id, index: mode === 'behind' ? at : at + 1 };
    }
    return { parent: s.doc.rootId, index: mode === 'behind' ? 0 : undefined };
  }

  /** a new object as the current draw mode places it (clipped to the object below for Draw Inside) */
  placed<T extends SceneNode>(ip: { clipped?: boolean }, node: T): T {
    return ip.clipped ? { ...node, clipped: true } : node;
  }

  /** Insert nodes (one transaction) and select them. */
  addNodes(label: string, nodes: SceneNode[], opts: { parent?: ID; index?: number; clipped?: boolean; select?: boolean } = {}): ID[] {
    const s = this.requireActive();
    const ip = opts.parent ? { parent: opts.parent, index: opts.index, clipped: opts.clipped } : this.insertionPoint(s);
    s.execute(label, (doc) => {
      let d = doc;
      let idx = ip.index;
      for (const n of nodes) {
        d = insertNode(d, this.placed(ip, n), ip.parent, idx);
        if (idx !== undefined) idx++;
      }
      return d;
    });
    const ids = nodes.map((n) => n.id);
    if (opts.select !== false) s.setSelection(ids);
    return ids;
  }

  orderedSelection(): ID[] {
    const s = this.active();
    return s ? sortByRenderOrder(s.doc, s.selection) : [];
  }

  // ── viewport ───────────────────────────────────────────────────────────
  fitToScreen(artboardOnly = true): void {
    const s = this.active();
    if (!s) return;
    s.viewport = fitView(s, this.ui.viewportSize, artboardOnly);
    s.touch();
  }

  setZoom(zoom: number, anchor?: { x: number; y: number }): void {
    const s = this.active();
    if (!s) return;
    const z = Math.max(0.01, Math.min(256, zoom));
    const a = anchor ?? { x: this.ui.viewportSize.width / 2, y: this.ui.viewportSize.height / 2 };
    const w = s.screenToWorld(a);
    s.viewport = { ...s.viewport, zoom: z };
    const p = s.worldToScreen(w);
    s.viewport = { ...s.viewport, panX: s.viewport.panX + a.x - p.x, panY: s.viewport.panY + a.y - p.y };
    s.touch();
  }

  // ── helpers for UI ─────────────────────────────────────────────────────
  defaultFill(): RGBA | null {
    return this.state.fill;
  }
}

/**
 * A refusal the user is told about (its message is a message key such as
 * `error.scissorsEnd`) is not a fault: it goes to the toast only. Anything
 * else is a real error and keeps its stack in the console.
 */
function logUnexpected(e: unknown, msg: string): void {
  if (/^(error|reason|toast)\.[A-Za-z0-9_.]+$/.test(msg)) console.info(`[formative] ${msg}`);
  else console.error(e);
}

