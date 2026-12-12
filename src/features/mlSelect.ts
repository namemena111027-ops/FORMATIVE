import type { InteractiveSegmenterLegacy } from '@mediapipe/tasks-vision';
import type { PixelBuffer } from '../engine/raster/surface';

/*
 * Object Selection (RAS-20) with a real machine-learning model: MediaPipe's
 * MagicTouch interactive segmentation model (Google, Apache-2.0; model card
 * dated 2023-03-13) running in WebAssembly on the CPU, in this browser.
 *
 * Privacy (§ local-first): the runtime and the model are files of this site
 * (`ml/`), fetched on first use only; the image never leaves the device and
 * no other host is contacted (checked by an E2E test that records every
 * request). Nothing is preloaded: the 15 MB runtime and 6 MB model are
 * downloaded the first time the tool is used, then cached for offline use.
 */
export const OBJECT_MODEL = {
  file: 'magic_touch.tflite',
  name: 'MediaPipe MagicTouch (interactive segmentation)',
  license: 'Apache-2.0',
  sha256: 'e24338a717c1b7ad8d159666677ef400babb7f33b8ad60c4d96db4ecf694cd25',
  bytes: 6_227_884,
} as const;

/** The model works at 512 × 512; larger images are downscaled to this long side first. */
const MAX_SIDE = 1024;
/** confidence above which a pixel belongs to the object */
const THRESHOLD = 0.5;

export type MlState = 'idle' | 'loading' | 'ready' | 'error';
let status: { state: MlState; error?: string } = { state: 'idle' };
const listeners = new Set<() => void>();
function setStatus(next: typeof status): void {
  status = next;
  for (const l of [...listeners]) l();
}
export const mlStatus = () => status;
export function onMlStatus(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** The model file must be exactly the reviewed one (pinned SHA-256); anything else is refused. */
export async function checkModelBytes(bytes: Uint8Array): Promise<void> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
  const hex = Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
  if (bytes.byteLength !== OBJECT_MODEL.bytes || hex !== OBJECT_MODEL.sha256) throw new Error('error.mlModelIntegrity');
}

export function mlBaseUrl(): string {
  return new URL(`${import.meta.env.BASE_URL}ml/`, location.href).href;
}

/**
 * MediaPipe uploads the input image through WebGL even when inference runs on
 * the CPU, so the feature needs WebGL 2 or 1. Without it (WebGL disabled,
 * some headless browsers) the tool says so instead of failing vaguely.
 */
export function hasWebGL(): boolean {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') || c.getContext('webgl'));
  } catch {
    return false;
  }
}

/**
 * MediaPipe Tasks (1.2.x) attaches a usage-statistics logger to every task that POSTs to a
 * Google endpoint once a minute and when the task closes. FORMATIVE sends nothing to third
 * parties (the page's CSP refuses the request anyway, with a console error each time), so the
 * logger is switched off: it is found by shape (an object with `flush` and `close` whose
 * transport has `send`) because the library's field names are minified. Setting `error` is the
 * library's own "logging failed" state: records are no longer queued and flush sends nothing.
 * Returns how many loggers were switched off.
 */
export function silenceTelemetry(task: object): number {
  type Logger = { flush: unknown; close: () => void; error?: unknown; o?: { send?: unknown } };
  const isLogger = (v: unknown): v is Logger => !!v && typeof v === 'object' && typeof (v as Logger).flush === 'function' && typeof (v as Logger).close === 'function' && typeof (v as Logger).o?.send === 'function';
  let n = 0;
  const seen = new Set<unknown>();
  const visit = (v: unknown, depth: number) => {
    // skip pixel buffers and arrays: the task also holds the wasm module and its heap views
    if (!v || typeof v !== 'object' || seen.has(v) || depth > 2 || Array.isArray(v) || ArrayBuffer.isView(v) || v instanceof ArrayBuffer) return;
    seen.add(v);
    if (isLogger(v)) {
      v.error = new Error('telemetry disabled');
      v.close(); // stops the one-minute timer; flush is a no-op once `error` is set
      n++;
      return;
    }
    for (const k of Object.keys(v)) visit((v as Record<string, unknown>)[k], depth + 1);
  };
  visit(task, 0);
  return n;
}

let loading: Promise<InteractiveSegmenterLegacy> | null = null;
export function loadObjectSegmenter(): Promise<InteractiveSegmenterLegacy> {
  if (!loading) {
    setStatus({ state: 'loading' });
    const p = (async () => {
      if (!hasWebGL()) throw new Error('error.mlNeedsWebGL');
      const [vision, model] = await Promise.all([
        import('@mediapipe/tasks-vision'),
        fetch(`${mlBaseUrl()}${OBJECT_MODEL.file}`).then(async (r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return new Uint8Array(await r.arrayBuffer());
        }),
      ]);
      await checkModelBytes(model);
      const fileset = await vision.FilesetResolver.forVisionTasks(`${mlBaseUrl()}wasm`);
      const seg = await vision.InteractiveSegmenterLegacy.createFromOptions(fileset, {
        baseOptions: { modelAssetBuffer: model, delegate: 'CPU' },
        outputConfidenceMasks: true,
        outputCategoryMask: false,
      });
      silenceTelemetry(seg);
      return seg;
    })();
    loading = p;
    p.then(
      () => setStatus({ state: 'ready' }),
      (e: unknown) => {
        loading = null;
        setStatus({ state: 'error', error: e instanceof Error ? e.message : String(e) });
      },
    );
  }
  return loading;
}

/** RGBA (straight alpha) → opaque RGB over white, downscaled so the long side is ≤ MAX_SIDE. */
function modelInput(buf: PixelBuffer): ImageData {
  const k = Math.min(1, MAX_SIDE / Math.max(buf.width, buf.height));
  const w = Math.max(1, Math.round(buf.width * k));
  const h = Math.max(1, Math.round(buf.height * k));
  const out = new ImageData(w, h);
  const ch = buf.channels;
  for (let y = 0; y < h; y++) {
    const sy = Math.min(buf.height - 1, Math.floor(((y + 0.5) * buf.height) / h));
    for (let x = 0; x < w; x++) {
      const sx = Math.min(buf.width - 1, Math.floor(((x + 0.5) * buf.width) / w));
      const i = (sy * buf.width + sx) * ch;
      const o = (y * w + x) * 4;
      if (ch === 1) {
        out.data[o] = out.data[o + 1] = out.data[o + 2] = buf.data[i];
      } else {
        const a = buf.data[i + 3] / 255;
        out.data[o] = buf.data[i] * a + 255 * (1 - a);
        out.data[o + 1] = buf.data[i + 1] * a + 255 * (1 - a);
        out.data[o + 2] = buf.data[i + 2] * a + 255 * (1 - a);
      }
      out.data[o + 3] = 255;
    }
  }
  return out;
}

/** Bilinear resample of a confidence mask to (W, H) and threshold to 0/255. */
export function resampleMask(m: Float32Array, w: number, h: number, W: number, H: number, threshold = THRESHOLD): Uint8Array {
  const out = new Uint8Array(W * H);
  const at = (x: number, y: number) => m[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))];
  for (let Y = 0; Y < H; Y++) {
    const fy = ((Y + 0.5) * h) / H - 0.5;
    const y0 = Math.floor(fy), ty = fy - y0;
    for (let X = 0; X < W; X++) {
      const fx = ((X + 0.5) * w) / W - 0.5;
      const x0 = Math.floor(fx), tx = fx - x0;
      const v = (at(x0, y0) * (1 - tx) + at(x0 + 1, y0) * tx) * (1 - ty) + (at(x0, y0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1) * tx) * ty;
      if (v > threshold) out[Y * W + X] = 255;
    }
  }
  return out;
}

/** Mask (0/255, size of `buf`) of the object under pixel (x, y) of `buf`. */
export async function segmentObject(buf: PixelBuffer, x: number, y: number): Promise<Uint8Array> {
  if (!(x >= 0 && y >= 0 && x < buf.width && y < buf.height)) throw new Error('error.objectSelectOutside');
  const seg = await loadObjectSegmenter();
  const img = modelInput(buf);
  let out: Uint8Array | null = null;
  seg.segment(img, { keypoint: { x: x / buf.width, y: y / buf.height } }, (r) => {
    const m = r.confidenceMasks?.[0];
    if (!m) return;
    out = resampleMask(m.getAsFloat32Array(), m.width, m.height, buf.width, buf.height);
  });
  if (!out) throw new Error('error.objectSelectFailed');
  // an empty mask is reported instead of silently clearing the selection
  if (!(out as Uint8Array).some((v) => v)) throw new Error('error.objectSelectNothing');
  return out;
}
