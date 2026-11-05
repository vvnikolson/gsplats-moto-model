import { expect, test } from '@playwright/test';

for (const fixture of [
  'domain-boundaries',
  'outline-ui',
  'annotation-ui',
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
