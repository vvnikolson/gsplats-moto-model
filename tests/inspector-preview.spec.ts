import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

/** Vite manifest fields used to identify requests after content hashes change. */
interface ManifestChunk {
  file: string;
  imports?: string[];
  css?: string[];
  isEntry?: boolean;
  isDynamicEntry?: boolean;
}

test('production loads inspector assets only on activation and keeps the panel on toggle', async ({
  page,
}) => {
  const manifest: Record<string, ManifestChunk> = JSON.parse(
    readFileSync('dist/.vite/manifest.json', 'utf8'),
  );
  function assets(roots: readonly string[]): Set<string> {
    const seen = new Set(roots);
    const files = new Set<string>();
    for (const key of seen) {
      const chunk = manifest[key]!;
      files.add('/' + chunk.file);
      for (const dependency of chunk.imports ?? []) {
        seen.add(dependency);
      }
      for (const css of chunk.css ?? []) {
        files.add('/' + css);
      }
    }
    return files;
  }
  const entries = Object.entries(manifest);
  const startup = assets(entries.filter(([, chunk]) => chunk.isEntry).map(([key]) => key));
  const debug = assets(entries.filter(([, chunk]) => chunk.isDynamicEntry).map(([key]) => key));
  const inspector = manifest['src/ui/workspace/settingsInspector/index.ts'];
  expect(inspector?.isDynamicEntry).toBe(true);
  const lazy = new Set([...debug].filter((file) => !startup.has(file)));
  const requested: string[] = [];
  page.on('request', (request) => requested.push(new URL(request.url()).pathname));

  await page.goto('/');
  const panel = page.locator('body > [data-settings-inspector]');
  await expect(panel).toHaveCount(0);
  expect(requested.filter((file) => lazy.has(file))).toEqual([]);
  const preloads = await page
    .locator('link[rel=modulepreload]')
    .evaluateAll((links) => links.map((link) => new URL((link as HTMLLinkElement).href).pathname));
  expect(preloads.filter((file) => lazy.has(file))).toEqual([]);

  await page.keyboard.press('Control+Shift+KeyD');
  await expect(panel).toBeVisible();
  expect(requested.filter((file) => file === '/' + inspector!.file)).toHaveLength(1);
  await panel.getByRole('button', { name: 'Annotations', exact: true }).click();
  const optics = panel.getByRole('button', { name: 'Optics', exact: true });
  await optics.click();
  // Folder height is animated. Capture scroll only after the available scroll range settles.
  await expect
    .poll(() => panel.evaluate((element) => element.getAnimations({ subtree: true }).length))
    .toBe(0);
  const scroll = await panel.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
    return element.scrollTop;
  });
  expect(scroll).toBeGreaterThan(0);
  const initialPanel = await panel.elementHandle();

  await page.keyboard.press('Control+Shift+KeyD');
  await expect(panel).toHaveCSS('opacity', '0');
  expect(
    await panel.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(rect.left + 8, rect.top + 8));
    }),
  ).toBe(false);
  await page.keyboard.press('Control+Shift+KeyD');
  await expect(panel).toHaveCSS('opacity', '1');
  await expect(panel.getByText('Depth blur', { exact: true })).toBeVisible();
  expect(await panel.evaluate((element) => element.scrollTop)).toBe(scroll);
  expect(await panel.evaluate((element, before) => element === before, initialPanel)).toBe(true);
  expect(requested.filter((file) => file === '/' + inspector!.file)).toHaveLength(1);

  const urlContext = await page.context().browser()!.newContext();
  try {
    const urlPage = await urlContext.newPage();
    await urlPage.goto(new URL('/?debug', page.url()).href);
    await expect(urlPage.locator('body > [data-settings-inspector]')).toBeVisible();
  } finally {
    await urlContext.close();
  }
});
