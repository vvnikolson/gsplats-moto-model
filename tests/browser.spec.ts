import { expect, test } from '@playwright/test';

for (const fixture of [
  'domain-boundaries',
  'settings-inspector',
  'plain-viewer',
  'gaussian-foundation',
  'annotations-browser',
]) {
  test(fixture, async ({ page }) => {
    await page.goto(`/tests/${fixture}.html`);
    const result = page.locator('#result');
    // Hidden output is valid; the status marks completion, including fixture failures.
    await expect(result).toHaveAttribute('data-status', /^(passed|failed)$/);
    expect(await result.getAttribute('data-status'), (await result.textContent()) ?? '').toBe(
      'passed',
    );
  });
}

test('settings inspector ignores a pending import after hide or disposal', async ({ page }) => {
  const chunk = /\/src\/ui\/workspace\/settingsInspector\/index\.ts(?:\?|$)/;
  for (const action of ['hide', 'dispose']) {
    const request = page.waitForRequest(chunk);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(chunk, async (route) => {
      await gate;
      await route.continue();
    });
    await page.goto('/tests/settings-inspector.html?lifecycle');
    await expect(page.locator('#result')).toHaveAttribute('data-status', 'ready');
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
    await page.unroute(chunk);
  }
});
