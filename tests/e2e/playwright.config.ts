import { defineConfig, devices } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../../', import.meta.url));
export default defineConfig({
  testDir: './browser',
  outputDir: '../../test-results/browser',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['html', { outputFolder: join(root, 'playwright-report'), open: 'never' }]],
  use: {
    baseURL: 'http://127.0.0.1:1590',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 1000 } },
    },
  ],
  webServer: {
    // Keep Vite in Playwright's process group so teardown also closes its pipes on Linux.
    command: 'node node_modules/vite/bin/vite.js --host 127.0.0.1',
    cwd: join(root, 'apps/desktop'),
    url: 'http://127.0.0.1:1590',
    reuseExistingServer: !process.env.CI,
    timeout: 90000,
  },
});
