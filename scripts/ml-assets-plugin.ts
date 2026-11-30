import type { Plugin } from 'vite';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Ships the MediaPipe WebAssembly runtime (from the pinned npm package) as
 * files of this site under `ml/wasm/`, so Object Selection never loads code
 * from another host. The model itself lives in `public/ml/`. Dev: served from
 * node_modules; build: emitted as assets. They are excluded from the service
 * worker's install-time precache (21 MB) and cached on first use instead.
 */
const FILES = ['vision_wasm_internal.js', 'vision_wasm_internal.wasm'];
const dir = fileURLToPath(new URL('../node_modules/@mediapipe/tasks-vision/wasm/', import.meta.url));

export function mlAssetsPlugin(): Plugin {
  return {
    name: 'formative-ml-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const m = req.url?.match(/\/ml\/wasm\/([\w.]+)(\?.*)?$/);
        if (!m || !FILES.includes(m[1]) || !existsSync(dir + m[1])) return next();
        res.setHeader('Content-Type', m[1].endsWith('.wasm') ? 'application/wasm' : 'text/javascript');
        res.end(readFileSync(dir + m[1]));
      });
    },
    generateBundle() {
      for (const f of FILES) this.emitFile({ type: 'asset', fileName: `ml/wasm/${f}`, source: readFileSync(dir + f) });
    },
  };
}
