import { expect, test } from '@playwright/test';
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPluginUI } from '../../../packages/plugin-cli/src/ui-build.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const csp =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";
let directory: string;

test.beforeAll(async () => {
  // The cold build includes all optional libraries, fonts and the shared style bundle.
  test.setTimeout(120_000);
  directory = await mkdtemp(join(root, '.test-runtime/ui-vendors-'));
  await mkdir(join(directory, 'src'));
  await copyFile(join(root, 'tests/e2e/fixtures/ui-vendors.tsx'), join(directory, 'src/ui.tsx'));
  await buildPluginUI(directory, { entrypoints: { ui: 'ui/index.html' } });
  await writeFile(
    join(directory, 'ui/index.html'),
    '<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><link rel="stylesheet" href="./plugin-ui.css"></head><body><div id="root"></div><script type="module" src="./plugin-ui.js"></script></body></html>',
  );
});

test('all optional host visual libraries render in the plugin sandbox with local assets', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/*', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    const resource = pathname.startsWith('/__vendor_ui__/')
      ? pathname.slice('/__vendor_ui__/'.length)
      : pathname.startsWith('/excalidraw/')
        ? pathname.slice(1)
        : null;
    if (resource === null) return route.continue();
    const ui = resolve(directory, 'ui');
    const path = resolve(ui, resource);
    if (!path.startsWith(`${ui}${sep}`)) return route.abort();
    const types: Record<string, string> = {
      html: 'text/html',
      js: 'text/javascript',
      css: 'text/css',
      woff2: 'font/woff2',
      woff: 'font/woff',
      svg: 'image/svg+xml',
      png: 'image/png',
    };
    await route.fulfill({
      body: await readFile(path),
      contentType: types[path.split('.').at(-1)!] ?? 'application/octet-stream',
      headers: { 'Content-Security-Policy': csp },
    });
  });
  await page.goto('/__vendor_ui__/index.html');
  await expect(page.getByRole('heading', { name: '完整视图库验证' })).toBeVisible();
  const editor = page
    .getByRole('region', { name: '共享富文本编辑器' })
    .locator('[contenteditable="true"]');
  await editor.fill('插件使用同款富文本编辑器');
  await expect(editor).toContainText('插件使用同款富文本编辑器');
  await expect(page.getByRole('region', { name: '共享图表' }).locator('.recharts-bar')).toHaveCount(
    1,
  );
  await expect(page.getByText('可复用网格项')).toBeVisible();
  const board = page.getByRole('region', { name: '共享白板' });
  await expect(board.locator('.excalidraw')).toBeVisible();
  await expect(board.locator('canvas').first()).toBeVisible();
  expect(
    await page.evaluate(
      () => (window as Window & { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH,
    ),
  ).toContain('/excalidraw/');
  await page.screenshot({ path: join(directory, 'preview.png'), fullPage: true });
  expect(errors).toEqual([]);
});
