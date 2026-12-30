import { defineConfig } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const baseURL = 'http://127.0.0.1:43128';

export default defineConfig({
  testDir: './mobile',
  outputDir: '../../test-results/mobile',
  forbidOnly: !!process.env.CI,
  use: {
    baseURL,
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: 'reduce',
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 43128',
    cwd: fileURLToPath(new URL('../../apps/mobile/', import.meta.url)),
    url: baseURL,
    timeout: 90000,
  },
});
