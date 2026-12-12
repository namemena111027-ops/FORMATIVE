/**
 * The fill / stroke proxy of the toolbar and the Control bar.
 *
 * Like the fill and stroke boxes of a desktop illustration editor, the proxy
 * shows the paint of the selected objects (the first fill and the first
 * stroke of each path, the colour of text) and edits go to them; with nothing
 * selected it shows — and edits — the paint that new objects get.
 */
import type { EditorEngine } from '../engine';
import type { GradientStop, Paint, PathNode, RGBA, SceneNode, TextNode } from '../../core/document/types';
import { updateNode } from '../../core/document/tree';
import { makeFill, makeStroke } from '../../core/document/factory';
import { localBounds } from '../../engine/render/bounds';
import { setFillPaint, setStrokePatch } from './vector';
import { applyTextStyle, currentTextStyle } from './text';

export type ProxyTarget = 'fill' | 'stroke';
/** What the proxy shows for one target. */
export type ProxyValue =
  /** the selection's paint (all alike), or the default for new objects */
  | { kind: 'paint'; paint: Paint; fromSelection: boolean }
  /** the selected objects differ */
  | { kind: 'mixed' };

const BLACK: RGBA = { r: 0, g: 0, b: 0, a: 1 };
const WHITE: RGBA = { r: 255, g: 255, b: 255, a: 1 };

const samePaint = (a: Paint, b: Paint): boolean => JSON.stringify(a) === JSON.stringify(b);

function paintOf(n: SceneNode, target: ProxyTarget): Paint | undefined {
  if (n.type === 'path') {
    const list = target === 'fill' ? (n as PathNode).fills : (n as PathNode).strokes;
    const first = list.find((x) => x.enabled !== false);
    return first ? first.paint : { type: 'none' };
  }
  if (n.type === 'text') {
    if (target === 'stroke') return { type: 'none' };
    const run = (n as TextNode).runs[0];
    return run ? { type: 'solid', color: run.style.color } : undefined;
  }
  return undefined;
}

/** The objects whose paint the proxy shows (paths and text in the selection). */
function painted(engine: EditorEngine): SceneNode[] {
  const s = engine.active();
  if (!s) return [];
  return s.selection.map((id) => s.doc.nodes[id]).filter((n): n is SceneNode => !!n && (n.type === 'path' || n.type === 'text'));
}

export function proxyValue(engine: EditorEngine, target: ProxyTarget): ProxyValue {
  const s = engine.active();
  // while editing text, the proxy is the colour of the text being typed
  if (s?.textEdit && target === 'fill') {
    const st = currentTextStyle(engine);
    if (st) return { kind: 'paint', paint: { type: 'solid', color: st.color }, fromSelection: true };
  }
  const nodes = painted(engine);
  if (nodes.length) {
    const paints = nodes.map((n) => paintOf(n, target)).filter((p): p is Paint => !!p);
    if (paints.length && paints.every((p) => samePaint(p, paints[0]))) return { kind: 'paint', paint: paints[0], fromSelection: true };
    if (paints.length) return { kind: 'mixed' };
  }
  const c = target === 'fill' ? engine.state.fill : engine.state.stroke;
  return { kind: 'paint', paint: c ? { type: 'solid', color: c } : { type: 'none' }, fromSelection: false };
}

/** A paint as a CSS background (gradients as CSS gradients; none and mixed are drawn by the caller). */
export function paintCss(p: Paint): string | undefined {
  const rgba = (c: RGBA) => `rgba(${c.r}, ${c.g}, ${c.b}, ${c.a})`;
  const stops = (st: GradientStop[]) => st.map((x) => `${rgba(x.color)} ${Math.round(x.offset * 100)}%`).join(', ');
  if (p.type === 'solid') return rgba(p.color);
  if (p.type === 'linear') return `linear-gradient(90deg, ${stops(p.stops)})`;
  if (p.type === 'radial') return `radial-gradient(circle, ${stops(p.stops)})`;
  return undefined;
}

/** The first colour of a paint (a gradient's first stop), for the colour picker. */
export function paintColor(p: Paint | undefined): RGBA | null {
  if (!p) return null;
  if (p.type === 'solid') return p.color;
  if (p.type === 'linear' || p.type === 'radial') return p.stops[0]?.color ?? null;
  return null;
}

/**
 * Set a solid colour (or none) on the target: the default for new objects
 * always, and the selected paths and text too. `coalesce` merges a drag in
 * the colour picker into one undo step.
 */
export function applyProxyColor(engine: EditorEngine, target: ProxyTarget, color: RGBA | null, coalesce: string | null = 'proxy'): void {
  engine.setColors(target === 'fill' ? { fill: color } : { stroke: color });
  const s = engine.active();
  if (!s || s.readOnly) return;
  const sel = engine.editableSelection();
  const paint: Paint = color ? { type: 'solid', color } : { type: 'none' };
  engine.guard(() => {
    if (sel.some((id) => s.doc.nodes[id]?.type === 'path')) {
      if (target === 'fill') setFillPaint(engine, paint, 0, coalesce ? `${coalesce}:fill` : null);
      else setStrokePatch(engine, { paint }, 0, coalesce ? `${coalesce}:stroke` : null);
    }
    if (target === 'fill' && color && (s.textEdit || sel.some((id) => s.doc.nodes[id]?.type === 'text'))) applyTextStyle(engine, { color }, coalesce ?? undefined);
  });
}

/**
 * The Gradient button: give each selected path a linear gradient across its
 * own bounds (from the target's colour to white, or to black when that colour
 * is white); a path that already has one keeps it. With nothing selected
 * there is nothing to apply a gradient to (new objects start with a solid
 * colour), so it returns false.
 */
export function applyProxyGradient(engine: EditorEngine, target: ProxyTarget): boolean {
  const s = engine.active();
  if (!s || s.readOnly) return false;
  const ids = engine.editableSelection().filter((id) => s.doc.nodes[id]?.type === 'path');
  if (!ids.length) return false;
  engine.guard(() =>
    s.execute(target === 'fill' ? 'history.fill' : 'history.stroke', (doc) => {
      let d = doc;
      for (const id of ids) {
        const n = d.nodes[id] as PathNode;
        const cur = paintOf(n, target);
        if (cur && (cur.type === 'linear' || cur.type === 'radial')) continue;
        const base = paintColor(cur) ?? (target === 'fill' ? engine.state.fill : engine.state.stroke) ?? BLACK;
        const end = base.r > 240 && base.g > 240 && base.b > 240 ? BLACK : WHITE;
        const b = localBounds(d, n, s.res.measurer) ?? { x: 0, y: 0, width: 100, height: 100 };
        const paint: Paint = { type: 'linear', stops: [{ offset: 0, color: base }, { offset: 1, color: end }], x1: b.x, y1: b.y + b.height / 2, x2: b.x + b.width, y2: b.y + b.height / 2 };
        d = updateNode<PathNode>(d, id, (p) => {
          if (target === 'fill') {
            const fills = p.fills.slice();
            if (fills[0]) fills[0] = { ...fills[0], paint, enabled: true };
            else fills.push(makeFill(paint));
            return { fills };
          }
          const strokes = p.strokes.slice();
          if (strokes[0]) strokes[0] = { ...strokes[0], paint, enabled: true };
          return { strokes };
        });
      }
      return d;
    }),
  );
  return true;
}

/** Swap fill and stroke: of the selected paths (each keeps its own pair), and of the defaults. */
export function swapProxy(engine: EditorEngine): void {
  engine.setColors({ fill: engine.state.stroke, stroke: engine.state.fill });
  const s = engine.active();
  if (!s || s.readOnly) return;
  const ids = engine.editableSelection().filter((id) => s.doc.nodes[id]?.type === 'path');
  if (!ids.length) return;
  engine.guard(() =>
    s.execute('history.swapFillStroke', (doc) => {
      let d = doc;
      for (const id of ids)
        d = updateNode<PathNode>(d, id, (p) => {
          const f = p.fills.find((x) => x.enabled !== false)?.paint ?? { type: 'none' as const };
          const st = p.strokes.find((x) => x.enabled !== false);
          const sp = st?.paint ?? { type: 'none' as const };
          const fills = sp.type === 'none' ? p.fills.filter((x) => x.enabled === false) : p.fills.some((x) => x.enabled !== false) ? p.fills.map((x, i) => (i === p.fills.findIndex((y) => y.enabled !== false) ? { ...x, paint: sp } : x)) : [makeFill(sp), ...p.fills];
          let strokes = p.strokes;
          if (f.type === 'none') strokes = p.strokes.filter((x) => x !== st);
          else if (st) strokes = p.strokes.map((x) => (x === st ? { ...x, paint: f } : x));
          else strokes = [makeStroke(f, engine.state.strokeWidth || 1), ...p.strokes];
          return { fills, strokes };
        });
      return d;
    }),
  );
}

/** Default fill and stroke (white fill, black stroke), for the defaults and the selected paths. */
export function defaultProxy(engine: EditorEngine): void {
  applyProxyColor(engine, 'fill', WHITE, null);
  applyProxyColor(engine, 'stroke', BLACK, null);
}
