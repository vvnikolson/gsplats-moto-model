import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/tests/harness.html');
});

for (const width of [1280, 360]) {
  test(`display modes preserve focus, preview and warm observations at width ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(async () => {
      const entry = '/tests/domain-boundaries.mjs';
      return (await import(entry)).runDisplayModeChecks();
    });
  });
}

test('hidden HUD panels do not obstruct a shifted canvas', async ({ page }) => {
  await page.evaluate(async () => {
    const entry = '/tests/domain-boundaries.mjs';
    return (await import(entry)).checkHiddenHudObstacles();
  });
});

test('DOM activation cannot retain selection when focus is lost before its first camera frame', async ({
  page,
}) => {
  await page.evaluate(async () => {
    const entry = '/tests/domain-boundaries.mjs';
    return (await import(entry)).checkUnobservedFocusLoss();
  });
});

test('workspace uses canonical activation and the real synchronous Vue bridge', async ({
  page,
}) => {
  await page.evaluate(async () => {
    const entry = '/tests/domain-boundaries.mjs';
    return (await import(entry)).runWorkspaceChecks();
  });
});

test('annotation component measures real DOM and retires stale interaction', async ({ page }) => {
  await page.evaluate(async () => {
    const entry = '/tests/annotation-component.mjs';
    return (await import(entry)).checkComponent();
  });
});

test('camera HUD saves full precision URLs and restores them on a mobile viewport', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await page.evaluate(async () => {
    const entry = '/tests/camera-browser.mjs';
    await (await import(entry)).checkCameraRoundTrip();
  });
});

test('invalid camera URLs preserve the overview', async ({ page }) => {
  await page.evaluate(async () => {
    const entry = '/tests/camera-browser.mjs';
    await (await import(entry)).checkInvalidCameraUrls();
  });
});

for (const mode of ['failure', 'superseded', 'unmount']) {
  test(`camera restoration respects load lifetime after ${mode}`, async ({ page }) => {
    await page.evaluate(async (mode) => {
      const entry = '/tests/camera-browser.mjs';
      await (await import(entry)).checkCameraLoadLifetime(mode);
    }, mode);
  });
}

test('camera link remains usable when clipboard is denied', async ({ page }) => {
  await page.evaluate(async () => {
    const entry = '/tests/camera-browser.mjs';
    await (await import(entry)).checkCameraClipboardFailure();
  });
});

test('workspace commits catalogs with their scene and retains the old model after replacement failure', async ({
  page,
}) => {
  await page.evaluate(async () => {
    const entry = '/tests/camera-browser.mjs';
    await (await import(entry)).checkSceneReplacement();
  });
});

test('clipboard status cannot outlive the camera view it saved', async ({ page }) => {
  await page.evaluate(async () => {
    const entry = '/tests/camera-browser.mjs';
    await (await import(entry)).checkCameraClipboardLifetime();
  });
});

for (const mode of ['syntax', 'semantic', 'history']) {
  test(`temporary camera status follows its view after ${mode} failure`, async ({ page }) => {
    await page.evaluate(async (mode) => {
      const entry = '/tests/camera-browser.mjs';
      await (await import(entry)).checkTemporaryCameraStatus(mode);
    }, mode);
  });
}

test('labels remain reactive for the displayed model without leaking replacement labels', async ({
  page,
}) => {
  await page.evaluate(async () => {
    const entry = '/tests/camera-browser.mjs';
    await (await import(entry)).checkReactiveSceneLabels();
  });
});

test('settings inspector binds descriptors, fractions and drag lifetime', async ({ page }) => {
  await page.evaluate(async () => {
    const entry = '/tests/settings-inspector.mjs';
    return (await import(entry)).runSettingsInspectorChecks();
  });
});

for (const action of ['hide', 'dispose']) {
  test(`settings inspector rejects pending activation after ${action}`, async ({ page }) => {
    await page.evaluate(async () => {
      const entry = '/tests/settings-inspector.mjs';
      (await import(entry)).mountInspector();
    });
    const chunk = /\/src\/ui\/workspace\/settingsInspector\/index\.ts(?:\?|$)/;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(chunk, async (route) => {
      await gate;
      await route.continue();
    });
    try {
      const request = page.waitForRequest(chunk);
      await page.keyboard.press('Control+Shift+KeyD');
      const url = (await request).url();
      if (action === 'hide') {
        await page.keyboard.press('Control+Shift+KeyD');
      } else {
        await page.getByRole('button', { name: 'Dispose inspector' }).click();
      }
      release();
      await page.evaluate(async (entry) => {
        await import(entry);
      }, url);
      const panel = page.locator('[data-settings-inspector]');
      await expect(panel).toHaveCount(0);
      if (action === 'hide') {
        await page.keyboard.press('Control+Shift+KeyD');
        await expect(panel).toBeVisible();
      }
    } finally {
      release();
      await page.unroute(chunk);
    }
  });
}
