import { defineConfig } from '@playwright/test';
import browser from './playwright.config.ts';

const baseURL = 'http://127.0.0.1:5181';

export default defineConfig({
  ...browser,
  projects: [{ name: 'preview', testMatch: 'inspector-preview.spec.ts' }],
  testMatch: 'inspector-preview.spec.ts',
  use: { ...browser.use, baseURL, viewport: { width: 900, height: 440 } },
  webServer: {
    command: 'npm run build && npm run preview -- --host 127.0.0.1 --port 5181 --strictPort',
    url: baseURL,
  },
});
