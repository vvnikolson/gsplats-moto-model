import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/tests/harness.html');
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
