import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

test.beforeAll(() => {
  const recorded = JSON.parse(readFileSync('tests/moto-model.json', 'utf8')) as {
    files: { name: string; bytes: number; sha256: string }[];
  };
  for (const file of recorded.files) {
    const bytes = readFileSync('public/models/moto/' + file.name);
    expect(bytes.length, file.name).toBe(file.bytes);
    expect(createHash('sha256').update(bytes).digest('hex'), file.name).toBe(file.sha256);
  }
});

test.beforeEach(async ({ page }) => {
  await page.goto('/tests/harness.html');
});

test('plain viewer owns real assembly, configuration and canvas cleanup', async ({ page }) => {
  await page.evaluate(async () => {
    const entry = '/tests/plain-viewer.mjs';
    return (await import(entry)).runPlainViewerChecks();
  });
});

test('real workspace restores URL before its first loaded frame and saves the committed pose', async ({
  page,
}) => {
  await page.evaluate(async () => {
    const entry = '/tests/plain-viewer.mjs';
    return (await import(entry)).runCameraUrlChecks();
  });
  await page.screenshot({ path: test.info().outputPath('camera-pose.png') });
});
test('real workspace keeps annotation projection, selection and idle work coherent', async ({
  page,
}) => {
  await page.evaluate(async () => {
    const entry = '/tests/annotations-browser.mjs';
    return (await import(entry)).runAnnotationsAcceptance();
  });
});
test('real model retains crash bars and bounded coverage at every sampled angle', async ({
  page,
}) => {
  await page.evaluate(async () => {
    const entry = '/tests/annotations-browser.mjs';
    return (await import(entry)).checkRealAngles();
  });
});

test('real display modes pause observations and retain manual camera navigation', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.evaluate(async () => {
    const entry = '/tests/annotations-browser.mjs';
    return (await import(entry)).runRealDisplayModes();
  });
  const parts = page.getByRole('navigation', { name: 'Motorcycle parts' });
  const mirror = parts.getByRole('button', { name: 'Right mirror' });
  await mirror.focus();
  await page.keyboard.press('Enter');
  await expect(mirror).toHaveAttribute('aria-pressed', 'true');
  await page.screenshot({ path: test.info().outputPath('display-modes.png') });
});
