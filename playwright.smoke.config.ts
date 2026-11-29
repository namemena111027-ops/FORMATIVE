import { defineConfig, devices } from '@playwright/test';

// Post-deploy smoke test against the public URL (§88.1). Requires E2E_BASE_URL.
const base = process.env.E2E_BASE_URL;
if (!base) throw new Error('E2E_BASE_URL is required for the smoke test');

export default defineConfig({
  testDir: 'tests/smoke',
  timeout: 60_000,
  retries: 2,
  reporter: [['list']],
  use: { baseURL: base.endsWith('/') ? base : `${base}/`, trace: 'off', viewport: { width: 1440, height: 900 } },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } }],
});
