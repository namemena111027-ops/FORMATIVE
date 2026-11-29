/** Image helpers shared by tests that inspect files produced by external tools. */
import { execFileSync } from 'node:child_process';
import { unzlibSync } from 'fflate';

export const has = (cmd: string) => {
  try {
    execFileSync('sh', ['-c', `command -v ${cmd}`], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

export interface Img { width: number; height: number; channels: number; data: Uint8Array }

export function parsePpm(buf: Buffer): Img {
  // P6\n<w> <h>\n255\n<data>
  let pos = 0;
  const tokens: string[] = [];
  while (tokens.length < 4) {
    while (/\s/.test(String.fromCharCode(buf[pos]))) pos++;
    let t = '';
    while (!/\s/.test(String.fromCharCode(buf[pos]))) t += String.fromCharCode(buf[pos++]);
    tokens.push(t);
  }
  pos++;
  if (tokens[0] !== 'P6') throw new Error('not a binary PPM');
  return { width: +tokens[1], height: +tokens[2], channels: 3, data: new Uint8Array(buf.subarray(pos)) };
}

/** Minimal PNG decoder (8-bit RGB/RGBA, non-interlaced) — enough for rsvg-convert output. */
export function parsePng(buf: Buffer): Img {
  let pos = 8;
  let width = 0, height = 0, colorType = 0;
  const idat: Buffer[] = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    const body = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      if (body[8] !== 8) throw new Error('only 8-bit PNG supported');
      colorType = body[9];
      if (body[12] !== 0) throw new Error('interlaced PNG not supported');
    } else if (type === 'IDAT') idat.push(body);
    pos += 12 + len;
  }
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (!channels) throw new Error('unsupported PNG colour type');
  const raw = unzlibSync(new Uint8Array(Buffer.concat(idat)));
  const stride = width * channels;
  const out = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const v = raw[y * (stride + 1) + 1 + x];
      const a = x >= channels ? out[y * stride + x - channels] : 0;
      const b = y > 0 ? out[(y - 1) * stride + x] : 0;
      const c = x >= channels && y > 0 ? out[(y - 1) * stride + x - channels] : 0;
      let p = 0;
      if (f === 1) p = a;
      else if (f === 2) p = b;
      else if (f === 3) p = (a + b) >> 1;
      else if (f === 4) {
        const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
        p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      out[y * stride + x] = (v + p) & 255;
    }
  }
  return { width, height, channels, data: out };
}

/** RGB at (x, y), composited over white when the image has alpha. */
export function px(img: Img, x: number, y: number): [number, number, number] {
  const i = (y * img.width + x) * img.channels;
  const d = img.data;
  if (img.channels === 3) return [d[i], d[i + 1], d[i + 2]];
  const a = d[i + 3] / 255;
  return [0, 1, 2].map((k) => Math.round(d[i + k] * a + 255 * (1 - a))) as [number, number, number];
}

/**
 * Per-pixel comparison of two same-size images (RGB over white). With
 * `radius` > 0 each pixel of `a` is compared with the closest-matching pixel of
 * `b` within that radius, which tolerates sub-pixel antialiasing differences
 * between two rasterizers while still catching misplaced or missing content.
 */
export function diffStats(a: Img, b: Img, radius = 0): { mean: number; over48: number; max: number } {
  if (a.width !== b.width || a.height !== b.height) throw new Error(`size ${a.width}×${a.height} ≠ ${b.width}×${b.height}`);
  let sum = 0, over = 0, max = 0;
  for (let y = 0; y < a.height; y++)
    for (let x = 0; x < a.width; x++) {
      const p = px(a, x, y);
      let d = 255;
      for (let dy = -radius; dy <= radius; dy++)
        for (let dx = -radius; dx <= radius; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= b.width || yy >= b.height) continue;
          const q = px(b, xx, yy);
          d = Math.min(d, Math.max(Math.abs(p[0] - q[0]), Math.abs(p[1] - q[1]), Math.abs(p[2] - q[2])));
        }
      sum += d;
      if (d > 48) over++;
      if (d > max) max = d;
    }
  const n = a.width * a.height;
  return { mean: sum / n, over48: over / n, max };
}
