/**
 * The gradient annotator (Illustrator): with the Gradient tool, the selected
 * path's gradient is drawn as a bar from its start (round handle) to its end
 * (square handle), with the colour stops just below the bar.
 *
 * - drag the start: the whole gradient moves; drag the end: length and angle
 *   (a radial gradient: its radius; Shift keeps 45° steps)
 * - drag a stop along the bar: its location; drag it well away from the bar
 *   and release: it is removed (a gradient keeps two stops)
 * - click on the bar: a new stop with the colour the gradient has there
 * - a clicked stop is the chosen one: Delete / Backspace removes it
 * - between two stops, a diamond just above the bar is the midpoint (where
 *   the two colours mix half and half): drag it along the bar (13%–87% of
 *   the way between the stops); hidden when the stops are close on screen
 *
 * Each of these is one undo step.
 */
import type { ToolCtx, ToolPointer } from './types';
import type { DocSession } from '../app/session';
import type { ID } from '../core/document/types';
import type { Vec2 } from '../core/geometry/vec';
import { apply, invert } from '../core/geometry/matrix';
import { ACCENT, label } from './draw';
import { midpointOf, setMidpoint } from '../core/document/gradients';
import { type GradientPaint, gradientEnds, gradientTarget, insertStop, moveStop, removeStop, setFirstFill, withEnds } from '../app/ops/gradientEdit';

const STOP_GAP = 14; // stops sit this far below the bar (screen px)
const HIT = 7;
const REMOVE_DIST = 40; // a stop dragged this far from the bar is removed on release
const MID_GAP = 9; // midpoint diamonds sit this far above the bar (screen px)
const MID_MIN_PX = 22; // a midpoint is shown only when its two stops are this far apart on screen

type Drag =
  | { kind: 'start' | 'end'; id: ID; orig: GradientPaint; from: Vec2 }
  | { kind: 'stop'; id: ID; orig: GradientPaint; index: number; removing: boolean }
  /** `index`: the stretch's first stop, in offset order */
  | { kind: 'mid'; id: ID; orig: GradientPaint; index: number };

let drag: Drag | null = null;
/** the stop last clicked (Delete removes it) */
let chosen: { id: ID; index: number } | null = null;

/** the bar in screen space */
function bar(s: DocSession) {
  const t = gradientTarget(s);
  if (!t) return null;
  const { a, b } = gradientEnds(t.paint);
  const A = s.worldToScreen(apply(t.m, a)), B = s.worldToScreen(apply(t.m, b));
  const len = Math.hypot(B.x - A.x, B.y - A.y);
  const u = len > 1e-6 ? { x: (B.x - A.x) / len, y: (B.y - A.y) / len } : { x: 1, y: 0 };
  const nrm = { x: -u.y, y: u.x };
  const at = (k: number): Vec2 => ({ x: A.x + (B.x - A.x) * k + nrm.x * STOP_GAP, y: A.y + (B.y - A.y) * k + nrm.y * STOP_GAP });
  const above = (k: number): Vec2 => ({ x: A.x + (B.x - A.x) * k - nrm.x * MID_GAP, y: A.y + (B.y - A.y) * k - nrm.y * MID_GAP });
  /** location along the bar (0–1, not clamped) and distance from its line, for a screen point */
  const project = (p: Vec2) => ({ t: len > 1e-6 ? ((p.x - A.x) * u.x + (p.y - A.y) * u.y) / len : 0, d: Math.abs((p.x - A.x) * nrm.x + (p.y - A.y) * nrm.y) });
  return { ...t, A, B, len, at, above, project };
}

type Bar = NonNullable<ReturnType<typeof bar>>;

/** the midpoint diamonds shown: the stretch (its first stop, in offset order), the location on the bar and the screen point */
function midpoints(b: Bar): Array<{ index: number; t: number; p: Vec2 }> {
  const st = b.paint.stops.slice().sort((x, y) => x.offset - y.offset);
  const out: Array<{ index: number; t: number; p: Vec2 }> = [];
  for (let k = 0; k < st.length - 1; k++) {
    const a = st[k].offset, c = st[k + 1].offset;
    if ((c - a) * b.len < MID_MIN_PX) continue;
    const t = a + midpointOf(st[k]) * (c - a);
    out.push({ index: k, t, p: b.above(t) });
  }
  return out;
}

const near = (p: Vec2, q: Vec2, r = HIT) => Math.hypot(p.x - q.x, p.y - q.y) <= r;

function toLocal(s: DocSession, id: ID, world: Vec2): Vec2 | null {
  const inv = invert(gradientTarget(s)?.m ?? [1, 0, 0, 1, 0, 0]);
  return inv && gradientTarget(s)?.id === id ? apply(inv, world) : null;
}

/** true when the press was on the annotator (the tool then does not start a new gradient) */
export function annotatorDown(ctx: ToolCtx, e: ToolPointer): boolean {
  const s = ctx.session;
  if (!s || e.button !== 0) return false;
  const g = bar(s);
  if (!g) return false;
  const stopIdx = g.paint.stops.findIndex((st) => near(e.screen, g.at(st.offset)));
  if (stopIdx >= 0) {
    chosen = { id: g.id, index: stopIdx };
    s.begin('history.gradientStop');
    drag = { kind: 'stop', id: g.id, orig: g.paint, index: stopIdx, removing: false };
    ctx.engine.ui.requestRender();
    return true;
  }
  const mid = midpoints(g).find((m) => near(e.screen, m.p, 6));
  if (mid) {
    s.begin('history.gradientMidpoint');
    drag = { kind: 'mid', id: g.id, orig: g.paint, index: mid.index };
    ctx.engine.ui.requestRender();
    return true;
  }
  const kind = near(e.screen, g.B, 8) ? 'end' : near(e.screen, g.A, 8) ? 'start' : null;
  if (kind) {
    const from = toLocal(s, g.id, e.world);
    if (!from) return false;
    s.begin('history.gradient');
    drag = { kind, id: g.id, orig: g.paint, from };
    return true;
  }
  const pr = g.project(e.screen);
  if (pr.t >= 0 && pr.t <= 1 && pr.d <= 5) {
    // a click on the bar adds a stop there
    const { stops, index } = insertStop(g.paint.stops, pr.t);
    ctx.engine.guard(() => s.execute('history.gradientStop', (d) => setFirstFill(d, g.id, { ...g.paint, stops })));
    chosen = { id: g.id, index };
    ctx.engine.ui.requestRender();
    return true;
  }
  return false;
}

export function annotatorMove(ctx: ToolCtx, e: ToolPointer): boolean {
  const s = ctx.session;
  const d = drag;
  if (!s || !d || !e.buttons) return !!d;
  if (d.kind === 'stop') {
    const g = bar(s);
    if (!g) return true;
    const pr = g.project(e.screen);
    const off = removeStop(d.orig.stops, d.index);
    // compare with the original bar: while a stop is out, the bar still has the same ends
    d.removing = !!off && pr.d > REMOVE_DIST + STOP_GAP;
    if (d.removing) {
      s.update((doc) => setFirstFill(doc, d.id, { ...d.orig, stops: off! }));
      chosen = null;
    } else {
      const { stops, index } = moveStop(d.orig.stops, d.index, pr.t);
      s.update((doc) => setFirstFill(doc, d.id, { ...d.orig, stops }));
      chosen = { id: d.id, index };
    }
    return true;
  }
  if (d.kind === 'mid') {
    const g = bar(s);
    if (!g) return true;
    const st = d.orig.stops.slice().sort((x, y) => x.offset - y.offset);
    const a = st[d.index].offset, c = st[d.index + 1].offset;
    if (c - a < 1e-9) return true;
    const stops = setMidpoint(d.orig.stops, d.index, (g.project(e.screen).t - a) / (c - a));
    s.update((doc) => setFirstFill(doc, d.id, { ...d.orig, stops }));
    return true;
  }
  const p = toLocal(s, d.id, e.world);
  if (!p) return true;
  const { a, b } = gradientEnds(d.orig);
  if (d.kind === 'start') {
    const dx = p.x - d.from.x, dy = p.y - d.from.y;
    s.update((doc) => setFirstFill(doc, d.id, withEnds(d.orig, { x: a.x + dx, y: a.y + dy }, { x: b.x + dx, y: b.y + dy })));
  } else {
    let nb = p;
    if (e.shift) {
      const ang = Math.round(Math.atan2(p.y - a.y, p.x - a.x) / (Math.PI / 4)) * (Math.PI / 4);
      const l = Math.hypot(p.x - a.x, p.y - a.y);
      nb = { x: a.x + Math.cos(ang) * l, y: a.y + Math.sin(ang) * l };
    }
    if (Math.hypot(nb.x - a.x, nb.y - a.y) > 1e-3) s.update((doc) => setFirstFill(doc, d.id, withEnds(d.orig, a, nb)));
  }
  return true;
}

export function annotatorUp(ctx: ToolCtx): boolean {
  const s = ctx.session;
  const d = drag;
  drag = null;
  if (!s || !d) return false;
  ctx.engine.guard(() => s.commit());
  ctx.engine.ui.requestRender();
  return true;
}

export function annotatorCancel(ctx: ToolCtx): void {
  if (drag && ctx.session?.inTransaction) ctx.session.cancel();
  drag = null;
}

/** Delete / Backspace: remove the chosen stop */
export function annotatorKey(ctx: ToolCtx, e: KeyboardEvent): boolean {
  const s = ctx.session;
  if (!s || (e.key !== 'Delete' && e.key !== 'Backspace')) return false;
  const g = gradientTarget(s);
  if (!g || !chosen || chosen.id !== g.id) return false;
  const stops = removeStop(g.paint.stops, chosen.index);
  if (!stops) return true; // two stops left: nothing to remove, and the object stays
  ctx.engine.guard(() => s.execute('history.gradientStop', (d) => setFirstFill(d, g.id, { ...g.paint, stops })));
  chosen = null;
  ctx.engine.ui.requestRender();
  return true;
}

/** the chosen stop of the selected gradient (for tests and the options bar) */
export function chosenStop(s: DocSession | null): number | null {
  const g = s && gradientTarget(s);
  return g && chosen && chosen.id === g.id && chosen.index < g.paint.stops.length ? chosen.index : null;
}

export function drawAnnotator(ctx: ToolCtx, g: CanvasRenderingContext2D): void {
  const s = ctx.session;
  if (!s) return;
  const b = bar(s);
  if (!b) return;
  g.save();
  // a radial gradient: its circle (through the object's transform)
  if (b.paint.type === 'radial') {
    const p = b.paint;
    g.beginPath();
    for (let i = 0; i <= 64; i++) {
      const q = s.worldToScreen(apply(b.m, { x: p.cx + Math.cos((i / 64) * Math.PI * 2) * p.r, y: p.cy + Math.sin((i / 64) * Math.PI * 2) * p.r }));
      if (i) g.lineTo(q.x, q.y);
      else g.moveTo(q.x, q.y);
    }
    g.setLineDash([4, 3]);
    g.strokeStyle = ACCENT;
    g.lineWidth = 1;
    g.stroke();
    g.setLineDash([]);
  }
  g.beginPath();
  g.moveTo(b.A.x, b.A.y);
  g.lineTo(b.B.x, b.B.y);
  g.strokeStyle = '#fff';
  g.lineWidth = 4;
  g.stroke();
  g.strokeStyle = '#333';
  g.lineWidth = 1.5;
  g.stroke();
  // start: round; end: square
  g.beginPath();
  g.arc(b.A.x, b.A.y, 5, 0, Math.PI * 2);
  g.fillStyle = '#fff';
  g.fill();
  g.strokeStyle = ACCENT;
  g.lineWidth = 1.5;
  g.stroke();
  g.fillStyle = '#fff';
  g.fillRect(b.B.x - 4, b.B.y - 4, 8, 8);
  g.strokeRect(b.B.x - 4, b.B.y - 4, 8, 8);
  const ch = chosenStop(s);
  b.paint.stops.forEach((st, i) => {
    const p = b.at(st.offset);
    g.beginPath();
    g.arc(p.x, p.y, 6, 0, Math.PI * 2);
    g.fillStyle = `rgba(${st.color.r},${st.color.g},${st.color.b},${st.color.a})`;
    g.fill();
    g.strokeStyle = '#fff';
    g.lineWidth = 2;
    g.stroke();
    g.beginPath();
    g.arc(p.x, p.y, i === ch ? 8.5 : 7, 0, Math.PI * 2);
    g.strokeStyle = i === ch ? ACCENT : 'rgba(0,0,0,0.6)';
    g.lineWidth = i === ch ? 2 : 1;
    g.stroke();
  });
  // midpoints: small diamonds above the bar
  const active = drag?.kind === 'mid' && drag.id === b.id ? drag.index : -1;
  for (const m of midpoints(b)) {
    g.beginPath();
    g.moveTo(m.p.x, m.p.y - 4.5);
    g.lineTo(m.p.x + 4.5, m.p.y);
    g.lineTo(m.p.x, m.p.y + 4.5);
    g.lineTo(m.p.x - 4.5, m.p.y);
    g.closePath();
    g.fillStyle = m.index === active ? ACCENT : '#fff';
    g.fill();
    g.strokeStyle = m.index === active ? ACCENT : 'rgba(0,0,0,0.7)';
    g.lineWidth = 1;
    g.stroke();
    if (m.index === active) {
      const st = b.paint.stops.slice().sort((x, y) => x.offset - y.offset);
      label(g, `${Math.round(midpointOf(st[m.index]) * 100)}%`, { x: m.p.x + 8, y: m.p.y - 18 });
    }
  }
  g.restore();
}

/** cursor hint: over a handle or stop */
export function annotatorHover(s: DocSession | null, screen: Vec2): boolean {
  if (!s) return false;
  const b = bar(s);
  if (!b) return false;
  if (b.paint.stops.some((st) => near(screen, b.at(st.offset))) || midpoints(b).some((m) => near(screen, m.p, 6)) || near(screen, b.A, 8) || near(screen, b.B, 8)) return true;
  const pr = b.project(screen);
  return pr.t >= 0 && pr.t <= 1 && pr.d <= 5;
}
