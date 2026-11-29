import { useRef, useState } from 'react';
import { curveLut } from '../../engine/filters/adjustments';
import { useTr } from '../context';

/** Curves: drag points, click to add, double-click a point to remove (monotone cubic interpolation). */
export function CurveEditor({ points, onChange, onCommit }: { points: Array<[number, number]>; onChange: (p: Array<[number, number]>) => void; onCommit?: () => void }) {
  const t = useTr();
  const ref = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const S = 180;
  const lut = curveLut(points);
  const d = Array.from(lut, (v, i) => `${i ? 'L' : 'M'}${(i / 255) * S} ${S - (v / 255) * S}`).join('');
  const toVal = (e: React.PointerEvent): [number, number] => {
    const r = ref.current!.getBoundingClientRect();
    return [Math.round(Math.max(0, Math.min(255, ((e.clientX - r.left) / r.width) * 255))), Math.round(Math.max(0, Math.min(255, (1 - (e.clientY - r.top) / r.height) * 255)))];
  };
  return (
    <svg
      ref={ref}
      className="curve-editor"
      viewBox={`0 0 ${S} ${S}`}
      width={S}
      height={S}
      role="img"
      aria-label={t('adj.curves')}
      onPointerDown={(e) => {
        const [x, y] = toVal(e);
        const i = points.findIndex(([px, py]) => Math.abs(px - x) < 10 && Math.abs(py - y) < 14);
        (e.target as Element).setPointerCapture(e.pointerId);
        if (i >= 0) setDrag(i);
        else {
          const next = [...points, [x, y] as [number, number]].sort((a, b) => a[0] - b[0]);
          onChange(next);
          setDrag(next.findIndex((p) => p[0] === x && p[1] === y));
        }
      }}
      onPointerMove={(e) => {
        if (drag === null || !e.buttons) return;
        const next = points.slice();
        next[drag] = toVal(e);
        onChange(next);
      }}
      onPointerUp={() => {
        setDrag(null);
        onCommit?.();
      }}
      onDoubleClick={(e) => {
        const [x, y] = toVal(e as unknown as React.PointerEvent);
        const i = points.findIndex(([px, py]) => Math.abs(px - x) < 10 && Math.abs(py - y) < 14);
        if (i > 0 && i < points.length - 1) {
          onChange(points.filter((_, k) => k !== i));
          onCommit?.();
        }
      }}
    >
      <rect x={0} y={0} width={S} height={S} className="curve-bg" />
      {[0.25, 0.5, 0.75].map((k) => (
        <g key={k} className="curve-grid">
          <line x1={k * S} y1={0} x2={k * S} y2={S} />
          <line x1={0} y1={k * S} x2={S} y2={k * S} />
        </g>
      ))}
      <path d={d} className="curve-line" />
      {points.map(([x, y], i) => (
        <circle key={i} cx={(x / 255) * S} cy={S - (y / 255) * S} r={4} className="curve-pt" />
      ))}
    </svg>
  );
}
