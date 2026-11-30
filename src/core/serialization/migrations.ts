import { FORMAT_VERSION } from '../document/types';

/**
 * Ordered migrations: entry N upgrades a raw document JSON from version N to N+1.
 * v1 → v2: symbol definitions were added (`symbols`), empty for older files.
 * Migrations never touch the caller's object.
 */
type RawDoc = Record<string, unknown>;
export const migrations: Record<number, (doc: RawDoc) => RawDoc> = {
  1: (doc) => ({ ...doc, symbols: doc.symbols && typeof doc.symbols === 'object' ? doc.symbols : {} }),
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
