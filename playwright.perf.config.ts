import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/perf',
  testMatch: '*.spec.ts',
  timeout: 300_000,
  workers: 1,
  reporter: [['list']],
  use: { baseURL: 'http://localhost:4173/FORMATIVE/', viewport: { width: 1440, height: 900 }, trace: 'off' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } }],
  webServer: { command: 'npm run preview', url: 'http://localhost:4173/FORMATIVE/', reuseExistingServer: true, timeout: 60_000 },
});
