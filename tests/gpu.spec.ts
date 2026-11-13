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
        // Three 0.186.1 awaits backend.dispose(), which destroys its owned GPUDevice.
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
test('MRT masks preserve hover, selection, clipping and SH output', async () => {
  await page.evaluate(async () => {
    const entry = '/tests/mrt-mask.mjs';
    return (await import(entry)).runMrtMaskChecks(window.gpuRenderer);
  });
});
test('Cross4 and dilation agree with independent CPU fields', async () => {
  await page.evaluate(async () => {
    const entry = '/tests/outline-filters.mjs';
    return (await import(entry)).runOutlineFilterChecks(window.gpuRenderer);
  });
});
test('Pyramid DoG agrees with independent convolution and retains selection', async () => {
  await page.evaluate(async () => {
    const entry = '/tests/pyramid-outline.mjs';
    return (await import(entry)).runPyramidOutlineChecks(window.gpuRenderer);
  });
});
test('X-ray combines independent full and visible support', async () => {
  await page.evaluate(async () => {
    const entry = '/tests/xray-outline.mjs';
    return (await import(entry)).runXrayOutlineChecks(window.gpuRenderer);
  });
});
test('opacity union accumulates faint splats and body attenuation', async () => {
  await page.evaluate(async () => {
    const entry = '/tests/xray-outline.mjs';
    return (await import(entry)).runOpacityUnionChecks(window.gpuRenderer);
  });
});
