import { test, type Page } from '@playwright/test';
import type { WebGPURenderer } from 'three/webgpu';

declare global {
  interface Window {
    gpuRenderer: WebGPURenderer;
  }
}

let page: Page;
test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await page.goto('/tests/harness.html');
  await page.evaluate(async () => {
    const entry = '/tests/gaussian-foundation.mjs';
    window.gpuRenderer = await (await import(entry)).createGpuRenderer();
  });
});

test.beforeEach(async () => {
  await page.evaluate(() => {
    const renderer = window.gpuRenderer;
    renderer.setRenderTarget(null);
    renderer.setMRT(null);
    renderer.setPixelRatio(1);
    renderer.setSize(64, 64);
    renderer.setClearColor(0, 0);
    renderer.info.reset();
  });
});

test.afterEach(async () => {
  await page.evaluate(() => {
    window.gpuRenderer.setRenderTarget(null);
    window.gpuRenderer.setMRT(null);
  });
});

test.afterAll(async () => {
  if (!page) {
    return;
  }
  try {
    await page.evaluate(async () => {
      const renderer = window.gpuRenderer;
      if (renderer?.hasInitialized()) {
        await renderer.setAnimationLoop(null);
        // Await backend disposal before another test acquires its GPU device.
        await renderer.dispose();
      }
    });
  } finally {
    await page.close();
  }
});

test('Gaussian part IDs survive compute reordering and native draw sorting', async () => {
  await page.evaluate(async () => {
    const entry = '/tests/gaussian-foundation.mjs';
    return (await import(entry)).runGaussianFoundationChecks(window.gpuRenderer);
  });
});
test('Pyramid DoG composites MRT highlights and releases its render targets', async () => {
  await page.evaluate(async () => {
    const entry = '/tests/mrt-mask.mjs';
    return (await import(entry)).runMrtMaskChecks(window.gpuRenderer);
  });
});
