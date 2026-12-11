import type { AppearanceRef, Fill, ID, Stroke } from './types';

/**
 * The Appearance stack (format v20): the order an object's fills and strokes
 * are drawn in, bottom to top. `appearance` lists them by id; without it the
 * order is every fill, then every stroke (as before v20).
 *
 * A stored stack is read leniently, so that edits which add or remove a fill
 * or stroke without touching the stack never lose a paint or draw one twice:
 * ids that name nothing, or that repeat, are skipped; a fill missing from the
 * stack is drawn just above the topmost listed fill (at the bottom when no
 * fill is listed); a stroke missing from it is drawn on top. Missing ones
 * keep their array order.
 */
export type PaintLayer = { kind: 'fill'; paint: Fill } | { kind: 'stroke'; paint: Stroke };

interface Painted {
  fills: Fill[];
  strokes: Stroke[];
  appearance?: AppearanceRef[];
}

export function paintStack(n: Painted): PaintLayer[] {
  const fills: PaintLayer[] = n.fills.map((paint) => ({ kind: 'fill', paint }));
  const strokes: PaintLayer[] = n.strokes.map((paint) => ({ kind: 'stroke', paint }));
  if (!n.appearance) return [...fills, ...strokes];
  const byKey = new Map<string, PaintLayer>();
  for (const l of [...fills, ...strokes]) if (!byKey.has(key(l.kind, l.paint.id))) byKey.set(key(l.kind, l.paint.id), l);
  const out: PaintLayer[] = [];
  const used = new Set<PaintLayer>();
  for (const r of n.appearance) {
    const l = byKey.get(key(r.kind, r.id));
    if (!l || used.has(l)) continue;
    used.add(l);
    out.push(l);
  }
  const missingFills = fills.filter((l) => !used.has(l));
  if (missingFills.length) {
    let at = 0;
    out.forEach((l, i) => {
      if (l.kind === 'fill') at = i + 1;
    });
    out.splice(at, 0, ...missingFills);
  }
  for (const l of strokes) if (!used.has(l)) out.push(l);
  return out;
}

const key = (kind: string, id: ID) => `${kind}:${id}`;

export const refOf = (l: PaintLayer): AppearanceRef => ({ kind: l.kind, id: l.paint.id });

/** true when `stack` is the order drawn without an `appearance` list (all fills, then all strokes, in array order) */
export function isDefaultOrder(n: Painted, stack: AppearanceRef[]): boolean {
  const def = [...n.fills.map((f) => key('fill', f.id)), ...n.strokes.map((s) => key('stroke', s.id))];
  return stack.length === def.length && stack.every((r, i) => key(r.kind, r.id) === def[i]);
}

/** the value to store for a stack: undefined when it is the default order */
export function storedOrder(n: Painted, stack: AppearanceRef[]): AppearanceRef[] | undefined {
  return isDefaultOrder(n, stack) ? undefined : stack.map((r) => ({ kind: r.kind, id: r.id }));
}

/**
 * Moves the paint at stack position `from` (0 = bottom) to position `to`; the
 * new `appearance` value (undefined for the default order).
 */
export function movedOrder(n: Painted, from: number, to: number): AppearanceRef[] | undefined {
  const stack = paintStack(n).map(refOf);
  if (from < 0 || from >= stack.length) return n.appearance;
  const [r] = stack.splice(from, 1);
  stack.splice(Math.max(0, Math.min(stack.length, to)), 0, r);
  return storedOrder(n, stack);
}

/**
 * The stack of `n` with its fills and strokes renamed — for copies that give
 * them fresh ids (graphic styles, blend steps). `fills` / `strokes` are the
 * renamed arrays, index for index with `n`'s.
 */
export function renamedOrder(n: Painted, fills: Array<{ id: ID }>, strokes: Array<{ id: ID }>): AppearanceRef[] | undefined {
  if (!n.appearance) return undefined;
  const map = new Map<string, ID>();
  n.fills.forEach((f, i) => fills[i] && map.set(key('fill', f.id), fills[i].id));
  n.strokes.forEach((s, i) => strokes[i] && map.set(key('stroke', s.id), strokes[i].id));
  const out: AppearanceRef[] = [];
  for (const l of paintStack(n)) {
    const id = map.get(key(l.kind, l.paint.id));
    if (id !== undefined) out.push({ kind: l.kind, id });
  }
  return out;
}

/** does any enabled fill or stroke have vector effects of its own? */
export const hasPaintEffects = (p: { pathEffects?: Array<{ enabled: boolean }> }): boolean => !!p.pathEffects?.some((e) => e.enabled);

/**
 * Does an enabled fill or stroke use a blend mode of its own? Such an object
 * is composited as one isolated group: its paints blend with the paints
 * beneath them in the same object, and the result is drawn with the object's
 * own opacity and blend mode (renderer, SVG `isolation: isolate`).
 */
export function hasPaintBlend(n: { fills: Fill[]; strokes: Stroke[] }): boolean {
  for (const p of n.fills) if (p.enabled && p.blendMode && p.blendMode !== 'normal') return true;
  for (const p of n.strokes) if (p.enabled && p.blendMode && p.blendMode !== 'normal') return true;
  return false;
}
