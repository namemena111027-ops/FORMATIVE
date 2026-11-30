import { svgArcToCubics, quadToCubic } from './bezier';
import type { PathGeometry, PathPoint, SubPath, FillRule } from './path';
import { corner } from './path';

/**
 * Parse SVG path data (all commands, absolute & relative) into PathGeometry.
 * Throws on malformed data instead of returning partial garbage.
 */
export function parseSvgPathData(d: string, fillRule: FillRule = 'nonzero'): PathGeometry {
  const tokens = tokenize(d);
  const subpaths: SubPath[] = [];
  let cur: SubPath | null = null;
  let x = 0;
  let y = 0;
  let startX = 0;
  let startY = 0;
  let lastCtrl: { x: number; y: number } | null = null;
  let lastCmd = '';
  let i = 0;

  const num = (): number => {
    const t = tokens[i];
    if (t === undefined || typeof t !== 'number') throw new Error(`Invalid path data near token ${i}`);
    i++;
    return t;
  };
  const flag = (): boolean => {
    const v = num();
    if (v !== 0 && v !== 1) throw new Error('Invalid arc flag');
    return v === 1;
  };
  const ensure = (): SubPath => {
    if (!cur) {
      cur = { points: [corner(x, y)], closed: false };
      subpaths.push(cur);
    }
    return cur;
  };
  const lastPoint = (): PathPoint => {
    const sp = ensure();
    return sp.points[sp.points.length - 1];
  };
  const cubicTo = (x1: number, y1: number, x2: number, y2: number, ex: number, ey: number) => {
    const sp = ensure();
    const lp = lastPoint();
    lp.outX = x1;
    lp.outY = y1;
    if (lp !== sp.points[0] || sp.points.length > 1) {
      if (lp.kind === 'corner' && (Math.abs(lp.inX - lp.x) > 1e-9 || Math.abs(lp.inY - lp.y) > 1e-9)) {
        const ax = lp.x - lp.inX;
        const ay = lp.y - lp.inY;
        const bx = x1 - lp.x;
        const by = y1 - lp.y;
        const crossv = ax * by - ay * bx;
        if (Math.abs(crossv) < 1e-6 * Math.max(1, Math.hypot(ax, ay) * Math.hypot(bx, by)) && ax * bx + ay * by > 0) lp.kind = 'smooth';
      }
    }
    sp.points.push({ x: ex, y: ey, inX: x2, inY: y2, outX: ex, outY: ey, kind: 'corner' });
    x = ex;
    y = ey;
  };
  const lineTo = (ex: number, ey: number) => {
    ensure().points.push(corner(ex, ey));
    x = ex;
    y = ey;
  };

  while (i < tokens.length) {
    let cmd = tokens[i];
    if (typeof cmd === 'number') {
      // implicit repetition
      if (!lastCmd) throw new Error('Path data must start with a command');
      cmd = lastCmd === 'M' ? 'L' : lastCmd === 'm' ? 'l' : lastCmd;
    } else i++;
    const rel = cmd === cmd.toLowerCase();
    const C = cmd.toUpperCase();
    const ox = rel ? x : 0;
    const oy = rel ? y : 0;
    switch (C) {
      case 'M': {
        const nx = num() + ox;
        const ny = num() + oy;
        cur = { points: [corner(nx, ny)], closed: false };
        subpaths.push(cur);
        x = startX = nx;
        y = startY = ny;
        lastCtrl = null;
        break;
      }
      case 'L':
        lineTo(num() + ox, num() + oy);
        lastCtrl = null;
        break;
      case 'H':
        lineTo(num() + ox, y);
        lastCtrl = null;
        break;
      case 'V':
        lineTo(x, num() + oy);
        lastCtrl = null;
        break;
      case 'C': {
        const x1 = num() + ox, y1 = num() + oy, x2 = num() + ox, y2 = num() + oy, ex = num() + ox, ey = num() + oy;
        cubicTo(x1, y1, x2, y2, ex, ey);
        lastCtrl = { x: x2, y: y2 };
        break;
      }
      case 'S': {
        const x2 = num() + ox, y2 = num() + oy, ex = num() + ox, ey = num() + oy;
        const prevC: boolean = !!('CS'.includes(lastCmd.toUpperCase()) && lastCtrl);
        const x1: number = prevC ? 2 * x - lastCtrl!.x : x;
        const y1: number = prevC ? 2 * y - lastCtrl!.y : y;
        cubicTo(x1, y1, x2, y2, ex, ey);
        lastCtrl = { x: x2, y: y2 };
        break;
      }
      case 'Q': {
        const qx = num() + ox, qy = num() + oy, ex = num() + ox, ey = num() + oy;
        const c = quadToCubic({ x, y }, { x: qx, y: qy }, { x: ex, y: ey });
        cubicTo(c.p1.x, c.p1.y, c.p2.x, c.p2.y, ex, ey);
        lastCtrl = { x: qx, y: qy };
        break;
      }
      case 'T': {
        const ex = num() + ox, ey = num() + oy;
        const prevQ: boolean = !!('QT'.includes(lastCmd.toUpperCase()) && lastCtrl);
        const qx: number = prevQ ? 2 * x - lastCtrl!.x : x;
        const qy: number = prevQ ? 2 * y - lastCtrl!.y : y;
        const c = quadToCubic({ x, y }, { x: qx, y: qy }, { x: ex, y: ey });
        cubicTo(c.p1.x, c.p1.y, c.p2.x, c.p2.y, ex, ey);
        lastCtrl = { x: qx, y: qy };
        break;
      }
      case 'A': {
        const rx = num(), ry = num(), rot = num(), large = flag(), sweep = flag(), ex = num() + ox, ey = num() + oy;
        const cubics = svgArcToCubics(x, y, rx, ry, rot, large, sweep, ex, ey);
        for (const c of cubics) cubicTo(c.p1.x, c.p1.y, c.p2.x, c.p2.y, c.p3.x, c.p3.y);
        x = ex;
        y = ey;
        lastCtrl = null;
        break;
      }
      case 'Z': {
        if (cur) {
          const sp: SubPath = cur;
          const f = sp.points[0];
          const l = sp.points[sp.points.length - 1];
          if (sp.points.length > 1 && Math.abs(f.x - l.x) < 1e-9 && Math.abs(f.y - l.y) < 1e-9) {
            f.inX = l.inX;
            f.inY = l.inY;
            sp.points.pop();
          }
          sp.closed = true;
        }
        x = startX;
        y = startY;
        cur = null;
        lastCtrl = null;
        break;
      }
      default:
        throw new Error(`Unsupported path command ${cmd}`);
    }
    lastCmd = cmd;
    // After closing, a following command implicitly starts at the subpath start.
    if (C === 'Z' && i < tokens.length && typeof tokens[i] === 'string' && !'Mm'.includes(tokens[i] as string)) {
      cur = { points: [corner(x, y)], closed: false };
      subpaths.push(cur);
    }
  }
  return { subpaths: subpaths.filter((s) => s.points.length > 0), fillRule };
}

function tokenize(d: string): Array<string | number> {
  const out: Array<string | number> = [];
  const re = /([MmZzLlHhVvCcSsQqTtAa])|([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)|([\s,]+)/y;
  let pos = 0;
  while (pos < d.length) {
    re.lastIndex = pos;
    const m = re.exec(d);
    if (!m) throw new Error(`Invalid character in path data at ${pos}`);
    if (m[1]) out.push(m[1]);
    else if (m[2]) {
      const v = parseFloat(m[2]);
      if (!Number.isFinite(v)) throw new Error('Non-finite number in path data');
      out.push(v);
    }
    pos = re.lastIndex;
  }
  return out;
}
