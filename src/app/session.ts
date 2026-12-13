import type { FormativeDocument, ID } from '../core/document/types';
import { History, type Reversible } from '../core/history/history';
import { validateDocument, referencedRasters, nextRev, isAncestor } from '../core/document/tree';
import type { SelectionMask } from '../core/selections/selectionMask';
import type { Surface } from '../engine/raster/surface';
import { RenderResources } from '../engine/render/resources';
import { newId } from '../core/document/ids';
import { type Mat, compose, translate, rotation, scaling, invert, apply } from '../core/geometry/matrix';
import type { Vec2 } from '../core/geometry/vec';

export type SaveState = 'saved' | 'unsaved' | 'saving' | 'failed' | 'recovery';

export interface Viewport {
  zoom: number;
  panX: number;
  panY: number;
  /** radians */
  rotation: number;
}

export interface PathEditState {
  nodeId: ID;
  points: Array<{ sub: number; index: number }>;
}

export interface TextEditState {
  nodeId: ID;
  start: number;
  end: number;
  /** IME composition text being typed (not yet in the document) */
  composing: string;
}

interface Tx {
  /** editor-state-only change (e.g. pixel selection): undoable but not a document edit */
  editorOnly?: boolean;
  label: string;
  before: FormativeDocument;
  selectionBefore: ID[];
  effects: Reversible[];
  coalesce?: string;
}

export class TransactionError extends Error {}

/**
 * One open document: authoritative document state + editor state + viewport
 * (§5.2). All document mutations go through transactions so every change is
 * undoable, validated and versioned (§37).
 */
export class DocSession {
  readonly id = newId('ses');
  doc: FormativeDocument;
  readonly res: RenderResources;
  readonly history = new History();
  selection: ID[] = [];
  /** layer that raster tools paint on */
  activeLayer: ID | null = null;
  /** paint into the active layer's mask instead of its pixels */
  maskTarget = false;
  pathEdit: PathEditState | null = null;
  textEdit: TextEditState | null = null;
  rasterSelection: SelectionMask | null = null;
  /**
   * Quick Mask mode: the pixel selection as a one-channel mask the paint tools paint on
   * (255 = selected, 0 = masked; shown as a red overlay), over the canvas bounds at (x, y).
   * Editor state: not saved; leaving the mode turns it back into the pixel selection.
   */
  quickMask: { surface: Surface; x: number; y: number; fromNone: boolean } | null = null;
  /** artboard targeted by the artboard tool, crop and export */
  artboardId: ID | null = null;
  /** clone stamp source (world) */
  cloneSource: { x: number; y: number } | null = null;
  viewport: Viewport = { zoom: 1, panX: 0, panY: 0, rotation: 0 };
  /** View ▸ Outline: vectors as hairlines, no paint or effects (a view of this window, not saved in the file) */
  outlineView = false;
  /** View ▸ Pixel Preview: the canvas shows the 1× export pixels, enlarged (a view setting, not saved) */
  pixelPreview = false;
  /**
   * Isolation mode: the group edited on its own (a view of this window, not
   * saved in the file). Everything else is dimmed and cannot be picked; the
   * selection stays inside the group and new objects go into it.
   */
  isolated: ID | null = null;
  /**
   * The guide chosen with the Selection tool (View ▸ Guides): Delete removes
   * it, Release Guides turns it back into a path. Choosing objects clears it.
   * Not saved in the file.
   */
  selectedGuide: ID | null = null;
  /**
   * Align ▸ key object: one of the selected objects that the others are
   * aligned and spaced to, and that does not move (chosen by clicking a
   * selected object again with the Selection tool). Not saved in the file.
   */
  keyObject: ID | null = null;
  saveState: SaveState = 'saved';
  /** document revision persisted by the last successful save */
  savedRev: number;
  /** last autosave revision */
  autosavedRev: number;
  projectId: string;
  fileHandle: FileSystemFileHandle | null = null;
  readOnly = false;
  readOnlyReason = '';
  /** monotonically increasing on any editor-visible change (UI subscriptions) */
  version = 0;
  private tx: Tx | null = null;
  private lastCoalesce: { key: string; time: number } | null = null;
  /** The next change starts an undo step of its own even if it would merge with the last one (a value typed into a field and entered). */
  endCoalescing(): void {
    this.lastCoalesce = null;
  }
  private listeners = new Set<() => void>();
  /** called after every committed change (autosave scheduling) */
  onCommit: (() => void) | null = null;

  constructor(doc: FormativeDocument, res?: RenderResources, projectId?: string) {
    this.doc = doc;
    this.res = res ?? new RenderResources();
    this.savedRev = doc.rev;
    this.autosavedRev = doc.rev;
    this.projectId = projectId ?? doc.id;
    this.history.subscribe(() => this.touch());
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  touch(): void {
    this.version++;
    for (const l of [...this.listeners]) l();
  }

  get dirty(): boolean {
    return this.doc.rev !== this.savedRev;
  }

  get inTransaction(): boolean {
    return !!this.tx;
  }

  get transactionLabel(): string | null {
    return this.tx?.label ?? null;
  }

  begin(label: string, coalesce?: string, editorOnly = false): void {
    if (this.readOnly && !editorOnly) throw new TransactionError(this.readOnlyReason || 'This document is read-only.');
    if (this.tx) this.commit();
    this.tx = { label, before: this.doc, selectionBefore: this.selection.slice(), effects: [], coalesce, editorOnly };
  }

  /** Live update inside a transaction (no history entry until commit). */
  update(fn: (doc: FormativeDocument) => FormativeDocument): void {
    if (!this.tx) throw new TransactionError('update() outside a transaction');
    this.doc = fn(this.doc);
    this.touch();
  }

  addEffect(e: Reversible | null): void {
    if (!e) return;
    if (!this.tx) throw new TransactionError('addEffect() outside a transaction');
    this.tx.effects.push(e);
  }

  commit(): boolean {
    const tx = this.tx;
    if (!tx) return false;
    this.tx = null;
    if (tx.before === this.doc && !tx.effects.length) {
      this.touch();
      return false;
    }
    if (tx.before === this.doc && tx.effects.length && !tx.editorOnly) {
      // pixel-only change: bump the document revision so save state / caches notice
      this.doc = { ...this.doc, rev: nextRev(this.doc.rev) };
    }
    const issues = validateDocument(this.doc);
    if (issues.length) {
      // never let an invalid document become current state (§80)
      for (let i = tx.effects.length - 1; i >= 0; i--) tx.effects[i].undo();
      this.doc = tx.before;
      this.selection = tx.selectionBefore;
      this.touch();
      throw new TransactionError(`Change rejected: ${issues[0].message}`);
    }
    // every committed change gets a fresh document revision, also when only
    // document-level fields changed (name, symbols, swatches …): the save state
    // and autosave compare revisions
    if (this.doc !== tx.before) this.doc = { ...this.doc, modified: new Date().toISOString(), rev: nextRev(Math.max(this.doc.rev, tx.before.rev)) };
    const now = Date.now();
    const last = this.history.last();
    if (tx.coalesce && this.lastCoalesce?.key === tx.coalesce && now - this.lastCoalesce.time < 1500 && last) {
      this.history.amendLast(this.doc, this.selection.slice(), tx.effects);
    } else {
      this.history.push({ label: tx.label, before: tx.before, after: this.doc, selectionBefore: tx.selectionBefore, selectionAfter: this.selection.slice(), effects: tx.effects });
    }
    this.lastCoalesce = tx.coalesce ? { key: tx.coalesce, time: now } : null;
    this.markChanged();
    return true;
  }

  cancel(): void {
    const tx = this.tx;
    if (!tx) return;
    this.tx = null;
    for (let i = tx.effects.length - 1; i >= 0; i--) tx.effects[i].undo();
    this.doc = tx.before;
    this.selection = tx.selectionBefore.filter((id) => this.doc.nodes[id]);
    this.touch();
  }

  /** Atomic change: any exception rolls everything back and is re-thrown (§43, §67). */
  execute<T = void>(label: string, fn: (doc: FormativeDocument) => FormativeDocument | { doc: FormativeDocument; result: T }, coalesce?: string): T | undefined {
    this.begin(label, coalesce);
    let result: T | undefined;
    try {
      const r = fn(this.doc);
      if (r && typeof r === 'object' && 'doc' in r && 'result' in r) {
        this.doc = (r as { doc: FormativeDocument }).doc;
        result = (r as { result: T }).result;
      } else this.doc = r as FormativeDocument;
    } catch (e) {
      this.cancel();
      throw e;
    }
    this.commit();
    return result;
  }

  private markChanged() {
    this.saveState = this.dirty ? 'unsaved' : 'saved';
    this.pruneSelection();
    this.touch();
    this.onCommit?.();
  }

  pruneSelection(): void {
    this.selection = this.selection.filter((id) => this.doc.nodes[id] && id !== this.doc.rootId);
    if (this.activeLayer && !this.doc.nodes[this.activeLayer]) this.activeLayer = null;
    if (this.pathEdit && !this.doc.nodes[this.pathEdit.nodeId]) this.pathEdit = null;
    if (this.textEdit && !this.doc.nodes[this.textEdit.nodeId]) this.textEdit = null;
    if (this.isolated && (this.isolated === this.doc.rootId || this.doc.nodes[this.isolated]?.type !== 'group')) this.isolated = null;
    if (this.isolated) this.selection = this.selection.filter((id) => this.isInsideIsolation(id));
    if (this.keyObject && !this.selection.includes(this.keyObject)) this.keyObject = null;
    if (this.selectedGuide && !this.doc.guides.some((g) => g.id === this.selectedGuide)) this.selectedGuide = null;
  }

  /** inside the isolated group (always true when nothing is isolated) */
  isInsideIsolation(id: ID): boolean {
    return !this.isolated || isAncestor(this.doc, this.isolated, id);
  }

  undo(): boolean {
    if (this.tx) {
      this.cancel();
      return true;
    }
    const e = this.history.undo();
    if (!e) return false;
    this.doc = e.before;
    this.selection = e.selectionBefore.filter((id) => this.doc.nodes[id]);
    this.lastCoalesce = null;
    this.markChanged();
    return true;
  }

  redo(): boolean {
    if (this.tx) this.commit();
    const e = this.history.redo();
    if (!e) return false;
    this.doc = e.after;
    this.selection = e.selectionAfter.filter((id) => this.doc.nodes[id]);
    this.lastCoalesce = null;
    this.markChanged();
    return true;
  }

  /** Jump the history panel to a past entry index (0 = oldest) or -1 for the initial state. */
  jumpTo(targetPastLength: number): void {
    while (this.history.entries().past.length > targetPastLength && this.undo());
    while (this.history.entries().past.length < targetPastLength && this.redo());
  }

  /** the key object while it is one of two or more selected objects */
  validKeyObject(): ID | null {
    const k = this.keyObject;
    return k && this.selection.length > 1 && this.selection.includes(k) && this.doc.nodes[k] ? k : null;
  }

  setSelection(ids: ID[]): void {
    this.selection = ids.filter((id) => this.doc.nodes[id] && id !== this.doc.rootId);
    // choosing objects (or nothing) un-chooses a guide
    this.selectedGuide = null;
    if (this.keyObject && !this.selection.includes(this.keyObject)) this.keyObject = null;
    // choosing something outside the isolated group (e.g. in the Layers panel) leaves isolation mode
    if (this.isolated && !this.selection.every((id) => this.isInsideIsolation(id))) this.isolated = null;
    if (this.selection.length) this.activeLayer = this.selection[this.selection.length - 1];
    this.maskTarget = this.maskTarget && !!this.activeLayer && !!this.doc.nodes[this.activeLayer]?.mask;
    this.touch();
  }

  markSaved(rev: number): void {
    this.savedRev = rev;
    this.saveState = this.doc.rev === rev ? 'saved' : 'unsaved';
    this.touch();
  }

  /** Rasters still reachable from the document or any history snapshot (GC roots). */
  liveRasterIds(): Set<string> {
    const keep = referencedRasters(this.doc);
    const { past, future } = this.history.entries();
    for (const e of [...past, ...future]) {
      for (const id of referencedRasters(e.before)) keep.add(id);
      for (const id of referencedRasters(e.after)) keep.add(id);
    }
    return keep;
  }

  // ── viewport ────────────────────────────────────────────────────────────
  /** world → screen (CSS px) */
  viewMatrix(): Mat {
    const v = this.viewport;
    return compose(translate(v.panX, v.panY), rotation(v.rotation), scaling(v.zoom));
  }
  screenToWorld(p: Vec2): Vec2 {
    const inv = invert(this.viewMatrix());
    return inv ? apply(inv, p) : p;
  }
  worldToScreen(p: Vec2): Vec2 {
    return apply(this.viewMatrix(), p);
  }

  dispose(): void {
    this.history.clear();
    this.res.dispose();
    this.listeners.clear();
  }
}
