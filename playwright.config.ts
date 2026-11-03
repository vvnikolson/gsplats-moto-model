import { defineConfig } from '@playwright/test';

const baseURL = 'http://127.0.0.1:5180';

export default defineConfig({
  testDir: './tests',
  testMatch: 'browser.spec.ts',
  // Keep GPU acceptance checks from competing for the same device.
  workers: 1,
  timeout: 120000,
  expect: { timeout: 90000 },
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL,
    channel: 'chrome',
    launchOptions: { executablePath: process.env.BROWSER_EXECUTABLE },
    viewport: { width: 1280, height: 900 },
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'npm run dev -- --host 127.0.0.1 --port 5180 --strictPort',
    url: baseURL,
  },
});
