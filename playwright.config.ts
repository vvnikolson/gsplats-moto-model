import { defineConfig } from '@playwright/test';

const baseURL = 'http://127.0.0.1:5180';

export default defineConfig({
  testDir: './tests',
  testMatch: 'gpu.spec.ts',
  workers: 1,
  timeout: 120000,
  expect: { timeout: 10000 },
  retries: 0,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL,
    channel: 'chrome',
    launchOptions: { executablePath: process.env.BROWSER_EXECUTABLE },
    viewport: { width: 1280, height: 900 },
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'npm run dev -- --mode test --host 127.0.0.1 --port 5180 --strictPort',
    url: baseURL,
  },
});
