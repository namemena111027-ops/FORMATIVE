import { defineConfig, devices } from '@playwright/test';

// E2E runs against the production build served under the real GitHub Pages
// base path (/FORMATIVE/) so path bugs are caught before deploy.
const externalBase = process.env.E2E_BASE_URL;

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }], ['junit', { outputFile: 'test-results/e2e-junit.xml' }]] : 'list',
  use: {
    baseURL: externalBase ?? 'http://localhost:4173/FORMATIVE/',
    viewport: { width: 1440, height: 900 },
    trace: 'off',
    launchOptions: process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {},
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
    ...(process.env.E2E_ALL_BROWSERS
      ? [
          { name: 'firefox', use: { ...devices['Desktop Firefox'], viewport: { width: 1440, height: 900 } } },
          { name: 'webkit', use: { ...devices['Desktop Safari'], viewport: { width: 1440, height: 900 } } },
        ]
      : []),
  ],
  webServer: externalBase
    ? undefined
    : {
        command: 'npm run preview',
        url: 'http://localhost:4173/FORMATIVE/',
        reuseExistingServer: !process.env.CI,
        timeout: 60_000,
      },
});
