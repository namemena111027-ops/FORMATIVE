/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { serviceWorkerPlugin } from './scripts/sw-plugin';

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

export default defineConfig(({ command }) => ({
  base: command === 'serve' && !process.env.BASE_PATH ? '/' : base,
  plugins: [react(), serviceWorkerPlugin({ version: `${pkg.version}-${sha.slice(0, 8)}` })],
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
