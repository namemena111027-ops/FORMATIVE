import type { DocSession } from '../app/session';
import { type Mat, apply, multiply } from '../core/geometry/matrix';
import { tracePath, type PathGeometry } from '../core/geometry/path';
import type { Rect } from '../core/geometry/rect';
import type { Vec2 } from '../core/geometry/vec';
import { rectCorners } from '../core/geometry/rect';

export const ACCENT = '#2f8cff';
export const ACCENT_2 = '#ff4f9a';

/** Stroke a local-space geometry in screen space with a 1px hairline. */
export function strokeGeometry(g: CanvasRenderingContext2D, s: DocSession, geom: PathGeometry, m: Mat, color = ACCENT, width = 1, dash?: number[]): void {
  const v = multiply(s.viewMatrix(), m);
  g.save();
  g.beginPath();
  g.setTransform(...dprTransform(g, v));
  tracePath(g, geom);
  g.restore();
  g.save();
  g.strokeStyle = color;
  g.lineWidth = width;
  if (dash) g.setLineDash(dash);
  g.stroke();
  g.restore();
}

function dprTransform(g: CanvasRenderingContext2D, v: Mat): [number, number, number, number, number, number] {
  const t = g.getTransform();
  const dpr = t.a; // overlay context is pre-scaled by devicePixelRatio only
  return [v[0] * dpr, v[1] * dpr, v[2] * dpr, v[3] * dpr, v[4] * dpr, v[5] * dpr];
}

export function screenPoly(g: CanvasRenderingContext2D, pts: Vec2[], close = true): void {
  g.beginPath();
  pts.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
  if (close) g.closePath();
}

export function frameScreenCorners(s: DocSession, local: Rect, m: Mat): Vec2[] {
  const v = multiply(s.viewMatrix(), m);
  return rectCorners(local).map((c) => apply(v, c));
}

export function drawSquareHandle(g: CanvasRenderingContext2D, p: Vec2, size = 7, fill = '#fff', stroke = ACCENT): void {
  g.fillStyle = fill;
  g.strokeStyle = stroke;
  g.lineWidth = 1;
  g.fillRect(Math.round(p.x - size / 2) + 0.5, Math.round(p.y - size / 2) + 0.5, size - 1, size - 1);
  g.strokeRect(Math.round(p.x - size / 2) + 0.5, Math.round(p.y - size / 2) + 0.5, size - 1, size - 1);
}

export function drawCircleHandle(g: CanvasRenderingContext2D, p: Vec2, r = 3.5, fill = '#fff', stroke = ACCENT): void {
  g.beginPath();
  g.arc(p.x, p.y, r, 0, Math.PI * 2);
  g.fillStyle = fill;
  g.fill();
  g.strokeStyle = stroke;
  g.lineWidth = 1;
  g.stroke();
}

export function drawDashedRect(g: CanvasRenderingContext2D, a: Vec2, b: Vec2, color = ACCENT): void {
  g.save();
  g.strokeStyle = color;
  g.setLineDash([4, 3]);
  g.lineWidth = 1;
  g.strokeRect(Math.min(a.x, b.x) + 0.5, Math.min(a.y, b.y) + 0.5, Math.abs(b.x - a.x), Math.abs(b.y - a.y));
  g.fillStyle = 'rgba(47,140,255,0.08)';
  g.fillRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
  g.restore();
}

export function label(g: CanvasRenderingContext2D, text: string, p: Vec2): void {
  g.save();
  g.font = '11px system-ui, sans-serif';
  const w = g.measureText(text).width + 8;
  g.fillStyle = ACCENT;
  g.fillRect(p.x, p.y, w, 17);
  g.fillStyle = '#fff';
  g.fillText(text, p.x + 4, p.y + 12);
  g.restore();
}
