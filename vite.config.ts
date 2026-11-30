/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { serviceWorkerPlugin } from './scripts/sw-plugin';
import { mlAssetsPlugin } from './scripts/ml-assets-plugin';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

function gitSha(): string {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA;
  try {
    return execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return 'unknown';
  }
}

const sha = gitSha();
const buildDate = new Date().toISOString();

// GitHub Pages serves the project at /FORMATIVE/. BASE_PATH lets local tooling override it.
const base = process.env.BASE_PATH ?? '/FORMATIVE/';

// Strict CSP for the production build (dev needs inline scripts for HMR).
// 'wasm-unsafe-eval' only allows compiling WebAssembly (the local Object Selection model runtime), not eval of JS.
const CSP = "default-src 'self'; img-src 'self' data: blob:; font-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; connect-src 'self' blob: data:; object-src 'none'; base-uri 'self'; form-action 'none'";
const cspPlugin = {
  name: 'formative-csp',
  apply: 'build' as const,
  transformIndexHtml: (html: string) => html.replace('<meta charset="UTF-8" />', `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`),
};

export default defineConfig(({ command, isPreview }) => ({
  // dev server runs at /, build + preview use the real Pages base path
  base: command === 'serve' && !isPreview && !process.env.BASE_PATH ? '/' : base,
  plugins: [react(), cspPlugin, mlAssetsPlugin(), serviceWorkerPlugin({ version: `${pkg.version}-${sha.slice(0, 8)}` })],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __COMMIT_SHA__: JSON.stringify(sha),
    __BUILD_DATE__: JSON.stringify(buildDate),
  },
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    sourcemap: true,
    chunkSizeWarningLimit: 1500,
  },
  test: {
    include: ['tests/unit/**/*.test.ts', 'tests/integration/**/*.test.ts', 'tests/rendering/**/*.test.ts'],
    environment: 'node',
    testTimeout: 20000,
  },
}));
