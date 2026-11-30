import { Surface, TILE } from '../../engine/raster/surface';

const MAGIC = [0x46, 0x52, 0x53, 0x54]; // "FRST"
const CODEC_VERSION = 1;

/**
 * Sparse tile encoding for a Surface:
 *   magic(4) ver(u8) channels(u8) fill(u8) reserved(u8) width(u32) height(u32) tileSize(u16) pad(u16) count(u32)
 *   count × [ index(u32) | TILE*TILE*channels bytes ]
 * Lossless; the ZIP container deflates it.
 */
export function encodeSurface(s: Surface): Uint8Array {
  const tileBytes = TILE * TILE * s.channels;
  const indices: number[] = [];
  s.tiles.forEach((t, i) => {
    if (t) indices.push(i);
  });
  const out = new Uint8Array(24 + indices.length * (4 + tileBytes));
  const dv = new DataView(out.buffer);
  out.set(MAGIC, 0);
  dv.setUint8(4, CODEC_VERSION);
  dv.setUint8(5, s.channels);
  dv.setUint8(6, s.fill);
  dv.setUint32(8, s.width, true);
  dv.setUint32(12, s.height, true);
  dv.setUint16(16, TILE, true);
  dv.setUint32(20, indices.length, true);
  let o = 24;
  for (const i of indices) {
    dv.setUint32(o, i, true);
    out.set(s.tiles[i]!, o + 4);
    o += 4 + tileBytes;
  }
  return out;
}

export class RasterDecodeError extends Error {}

export function decodeSurface(bytes: Uint8Array, expect?: { width: number; height: number; channels: number }): Surface {
  if (bytes.length < 24 || MAGIC.some((m, i) => bytes[i] !== m)) throw new RasterDecodeError('Not a FORMATIVE raster');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ver = dv.getUint8(4);
  if (ver > CODEC_VERSION) throw new RasterDecodeError(`Raster codec v${ver} is newer than supported`);
  const channels = dv.getUint8(5);
  if (channels !== 1 && channels !== 4) throw new RasterDecodeError('Bad channel count');
  const fill = dv.getUint8(6);
  const width = dv.getUint32(8, true);
  const height = dv.getUint32(12, true);
  const tile = dv.getUint16(16, true);
  const count = dv.getUint32(20, true);
  if (tile !== TILE) throw new RasterDecodeError(`Unsupported tile size ${tile}`);
  if (expect && (expect.width !== width || expect.height !== height || expect.channels !== channels)) throw new RasterDecodeError('Raster header does not match document metadata');
  const s = new Surface(width, height, channels, fill);
  const tileBytes = TILE * TILE * channels;
  if (bytes.length !== 24 + count * (4 + tileBytes)) throw new RasterDecodeError('Raster data truncated');
  let o = 24;
  for (let k = 0; k < count; k++) {
    const i = dv.getUint32(o, true);
    if (i >= s.tiles.length) throw new RasterDecodeError('Tile index out of range');
    s.tiles[i] = new Uint8ClampedArray(bytes.slice(o + 4, o + 4 + tileBytes).buffer);
    o += 4 + tileBytes;
  }
  return s;
}
