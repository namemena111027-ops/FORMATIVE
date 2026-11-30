import type { FormativeDocument, ID } from '../document/types';

/** A side effect outside the immutable document (e.g. pixel tile patches). */
export interface Reversible {
  undo(): void;
  redo(): void;
  /** approximate retained memory, for the history budget */
  bytes: number;
  /** release retained buffers when the entry is dropped */
  dispose?(): void;
}

export interface HistoryEntry {
  id: number;
  label: string;
  before: FormativeDocument;
  after: FormativeDocument;
  selectionBefore: ID[];
  selectionAfter: ID[];
  effects: Reversible[];
  bytes: number;
  time: number;
}

export interface HistoryOptions {
  maxEntries?: number;
  /** retained bytes for pixel patches before old entries are dropped */
  byteBudget?: number;
}

/**
 * Snapshot history. Documents are immutable with structural sharing, so keeping
 * before/after references costs only the changed nodes. Pixel edits are carried
 * as tile patches (Reversible), never as full-document copies (§16.4).
 */
export class History {
  private past: HistoryEntry[] = [];
  private future: HistoryEntry[] = [];
  private seq = 0;
  readonly maxEntries: number;
  readonly byteBudget: number;
  private listeners = new Set<() => void>();

  constructor(opts: HistoryOptions = {}) {
    this.maxEntries = opts.maxEntries ?? 200;
    this.byteBudget = opts.byteBudget ?? 768 * 1024 * 1024;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private emit() {
    for (const l of this.listeners) l();
  }

  push(e: Omit<HistoryEntry, 'id' | 'bytes' | 'time'>): HistoryEntry {
    const entry: HistoryEntry = { ...e, id: ++this.seq, bytes: e.effects.reduce((s, x) => s + x.bytes, 0), time: Date.now() };
    for (const f of this.future) f.effects.forEach((x) => x.dispose?.());
    this.future = [];
    this.past.push(entry);
    this.trim();
    this.emit();
    return entry;
  }

  private trim() {
    let total = this.past.reduce((s, e) => s + e.bytes, 0);
    while (this.past.length > this.maxEntries || (total > this.byteBudget && this.past.length > 1)) {
      const dropped = this.past.shift()!;
      total -= dropped.bytes;
      dropped.effects.forEach((x) => x.dispose?.());
    }
  }

  /** Most recent undoable entry (for coalescing consecutive edits like typing). */
  last(): HistoryEntry | undefined {
    return this.past[this.past.length - 1];
  }

  /** Replace the "after" state of the newest entry (coalesced typing / nudges). */
  amendLast(after: FormativeDocument, selectionAfter: ID[], effects: Reversible[] = []): void {
    const e = this.past[this.past.length - 1];
    if (!e) return;
    e.after = after;
    e.selectionAfter = selectionAfter;
    e.effects.push(...effects);
    e.bytes += effects.reduce((s, x) => s + x.bytes, 0);
    e.time = Date.now();
    for (const f of this.future) f.effects.forEach((x) => x.dispose?.());
    this.future = [];
    this.trim();
    this.emit();
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }
  get canRedo(): boolean {
    return this.future.length > 0;
  }

  /** Returns the entry undone; caller restores entry.before as the current document. */
  undo(): HistoryEntry | null {
    const e = this.past.pop();
    if (!e) return null;
    for (let i = e.effects.length - 1; i >= 0; i--) e.effects[i].undo();
    this.future.push(e);
    this.emit();
    return e;
  }

  redo(): HistoryEntry | null {
    const e = this.future.pop();
    if (!e) return null;
    for (const x of e.effects) x.redo();
    this.past.push(e);
    this.emit();
    return e;
  }

  /** Jump to a given entry in the history panel (undo/redo repeatedly). */
  entries(): { past: readonly HistoryEntry[]; future: readonly HistoryEntry[] } {
    return { past: this.past, future: this.future };
  }

  get totalBytes(): number {
    return [...this.past, ...this.future].reduce((s, e) => s + e.bytes, 0);
  }

  clear(): void {
    for (const e of [...this.past, ...this.future]) e.effects.forEach((x) => x.dispose?.());
    this.past = [];
    this.future = [];
    this.emit();
  }
}
