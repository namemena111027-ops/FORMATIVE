import type { GradientStop, RGBA } from './types';

/**
 * Gradient midpoints (Illustrator's diamonds between colour stops, takeover
 * §9.3): `midpoint` on a stop is where, between it and the next stop, the two
 * colours are mixed half and half, as a fraction of the distance between
 * them (0.5, the default, is a straight blend). The blend follows
 * t / (t + c·(1 − t)) with c = m / (1 − m), so the midpoint m gets 50% —
 * this product's own curve (Illustrator does not publish the one it uses),
 * chosen because a part of it, or it reversed, is again such a curve: adding
 * a stop or reversing the gradient never changes the look.
 *
 * Renderers only blend linearly between stops, so `renderStops` adds
 * in-between stops along that curve; the canvas renderer, PDF (which draws
 * gradients through it) and SVG export all use it, so they agree.
 */

/** the range the Gradient panel offers (Illustrator: 13%–87%) */
export const MIDPOINT_MIN = 0.13;
export const MIDPOINT_MAX = 0.87;
/** the range the file format allows */
export const MIDPOINT_LIMIT = [0.01, 0.99] as const;

const byOffset = (a: GradientStop, b: GradientStop) => a.offset - b.offset;
const clampMid = (m: number) => Math.max(MIDPOINT_LIMIT[0], Math.min(MIDPOINT_LIMIT[1], m));

export const midpointOf = (s: GradientStop): number => (s.midpoint === undefined || s.midpoint === null || !Number.isFinite(s.midpoint) ? 0.5 : clampMid(s.midpoint));
const centred = (m: number) => Math.abs(m - 0.5) < 1e-9;

/** the curve's constant: c = m / (1 − m) puts 50% at m */
const curve = (m: number) => clampMid(m) / (1 - clampMid(m));

/** how far (0–1) from one stop's colour to the next at `t` (0–1 between the two stops) */
export function blendAt(t: number, m: number): number {
  const u = Math.max(0, Math.min(1, t));
  if (centred(m)) return u;
  const c = curve(m);
  return u / (u + c * (1 - u));
}

/** where (0–1 between two stops) the blend reaches `f` */
function blendInverse(f: number, m: number): number {
  const v = Math.max(0, Math.min(1, f));
  if (centred(m)) return v;
  const c = curve(m);
  return (v * c) / (1 - v + v * c);
}

const mix = (a: RGBA, b: RGBA, k: number): RGBA => ({
  r: a.r + (b.r - a.r) * k,
  g: a.g + (b.g - a.g) * k,
  b: a.b + (b.b - a.b) * k,
  a: a.a + (b.a - a.a) * k,
});

/** the gradient's colour at `t` (0–1), midpoints included; channels unrounded */
export function gradientColorAt(stops: readonly GradientStop[], t: number): RGBA {
  const st = stops.slice().sort(byOffset);
  if (!st.length) return { r: 0, g: 0, b: 0, a: 1 };
  if (t <= st[0].offset) return { ...st[0].color };
  for (let i = 0; i < st.length - 1; i++) {
    const s0 = st[i], s1 = st[i + 1];
    if (t <= s1.offset) {
      const span = s1.offset - s0.offset;
      const k = span > 1e-9 ? (t - s0.offset) / span : 1;
      return mix(s0.color, s1.color, blendAt(k, midpointOf(s0)));
    }
  }
  return { ...st[st.length - 1].color };
}

/**
 * Stops for a renderer that blends linearly: sorted, the midpoints dropped,
 * and where a midpoint is off centre, in-between stops spaced both evenly
 * along the way and evenly in colour (whole-number channels), so the
 * straight pieces stay within about 2% of the curve. Gradients without midpoints come back unchanged
 * (apart from sorting).
 */
export function renderStops(stops: readonly GradientStop[], samples = 24): GradientStop[] {
  const st = stops.slice().sort(byOffset);
  const out: GradientStop[] = [];
  st.forEach((s0, i) => {
    out.push({ offset: s0.offset, color: s0.color });
    const s1 = st[i + 1];
    const m = midpointOf(s0);
    if (!s1 || centred(m) || s1.offset - s0.offset <= 1e-6) return;
    const ts = new Set<number>();
    for (let j = 1; j < samples; j++) {
      ts.add(j / samples);
      ts.add(blendInverse(j / samples, m));
    }
    const span = s1.offset - s0.offset;
    let last = 0;
    for (const t of [...ts].sort((a, b) => a - b)) {
      if (t - last < 1e-4 || t > 1 - 1e-4) continue;
      last = t;
      const c = mix(s0.color, s1.color, blendAt(t, m));
      out.push({ offset: s0.offset + span * t, color: { r: Math.round(c.r), g: Math.round(c.g), b: Math.round(c.b), a: Math.round(c.a * 1000) / 1000 } });
    }
  });
  return out;
}

/** whether any stop (but the last) has an off-centre midpoint */
export const hasMidpoints = (stops: readonly GradientStop[]): boolean => {
  const st = stops.slice().sort(byOffset);
  return st.slice(0, -1).some((s) => !centred(midpointOf(s)));
};

/** a stop without its midpoint (the default, centred) */
const plain = ({ midpoint: _m, ...rest }: GradientStop): GradientStop => rest;
const withMid = (s: GradientStop, m: number): GradientStop => (centred(m) ? plain(s) : { ...s, midpoint: clampMid(m) });

/**
 * A new stop at `t` with the colour the gradient has there; the midpoints
 * on either side are set so the gradient looks the same.
 */
export function splitAt(stops: readonly GradientStop[], t: number): { stops: GradientStop[]; index: number } {
  const st = stops.slice().sort(byOffset);
  const tt = Math.max(0, Math.min(1, t));
  const raw = gradientColorAt(st, tt);
  const color: RGBA = { r: Math.round(raw.r), g: Math.round(raw.g), b: Math.round(raw.b), a: Math.round(raw.a * 1000) / 1000 };
  const i = st.findIndex((s, k) => k < st.length - 1 && tt > s.offset && tt < st[k + 1].offset);
  if (i < 0) {
    const stop = { offset: tt, color };
    const out = [...st, stop].sort(byOffset);
    return { stops: out, index: out.indexOf(stop) };
  }
  const s0 = st[i], s1 = st[i + 1];
  const m = midpointOf(s0);
  const u = (tt - s0.offset) / (s1.offset - s0.offset);
  const f = blendAt(u, m);
  // each part is again such a curve: its midpoint is where that part's blend reaches half
  const m1 = centred(m) ? 0.5 : blendInverse(f / 2, m) / u;
  const m2 = centred(m) ? 0.5 : (blendInverse((1 + f) / 2, m) - u) / (1 - u);
  const stop = withMid({ offset: tt, color }, m2);
  const out = [...st.slice(0, i), withMid(s0, m1), stop, ...st.slice(i + 1)];
  return { stops: out, index: i + 1 };
}

/** stop `index` removed (at least two stay; null: not removed); the joined stretch blends straight */
export function removeStopAt(stops: readonly GradientStop[], index: number): GradientStop[] | null {
  const st = stops.slice().sort(byOffset);
  if (st.length <= 2 || index < 0 || index >= st.length) return null;
  const out = st.filter((_, i) => i !== index);
  if (index > 0) out[index - 1] = plain(out[index - 1]);
  return out;
}

/** the gradient reversed: offsets mirrored, each midpoint mirrored and moved to the stop that now starts its stretch */
export function reverseStops(stops: readonly GradientStop[]): GradientStop[] {
  const st = stops.slice().sort(byOffset);
  const n = st.length;
  return st
    .map((_, k) => {
      const src = st[n - 1 - k];
      const seg = n - 2 - k; // the stretch that now starts here was the one from st[seg] to st[seg + 1]
      const s = plain({ ...src, offset: 1 - src.offset });
      return seg >= 0 ? withMid(s, 1 - midpointOf(st[seg])) : s;
    });
}

/** the midpoint of the stretch starting at stop `index` set to `m` (clamped to the panel's 13%–87%) */
export function setMidpoint(stops: readonly GradientStop[], index: number, m: number): GradientStop[] {
  const st = stops.slice().sort(byOffset);
  if (index < 0 || index >= st.length - 1) return st;
  return st.map((s, i) => (i === index ? withMid(s, Math.max(MIDPOINT_MIN, Math.min(MIDPOINT_MAX, m))) : s));
}
