import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { buildPluginUI } from '../../../packages/plugin-cli/src/ui-build.mjs';

const example = new URL('../../../plugins/examples/mobile-ui/', import.meta.url);
const manifest = JSON.parse(await readFile(new URL('manifest.json', example), 'utf8'));

test.beforeAll(async () => {
  test.setTimeout(120_000);
  await buildPluginUI(fileURLToPath(example), manifest);
});

test('a single plugin can share controls, switch a label and load a separate phone page', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    Object.defineProperty(window, 'IsluneHost', {
      value: {
        async invoke(entrypoint: string, value: unknown) {
          const defaults = { name: '我的组件', enabled: true, level: 50, accent: 'blue' };
          if (entrypoint === 'load')
            return JSON.parse(localStorage.getItem('record') ?? 'null') ?? defaults;
          if (entrypoint === 'save') localStorage.setItem('record', JSON.stringify(value));
          return value;
        },
      },
    });
  });
  await page.route('**/demo/ui/*', async (route) => {
    const file = new URL(route.request().url()).pathname.split('/').at(-1)!;
    if (!/^(index\.html|mobile\.html|plugin-ui(\.mobile)?\.(js|css))$/.test(file))
      return route.abort();
    const html = file.endsWith('.html');
    const source = await readFile(new URL('ui/' + file, example), 'utf8');
    await route.fulfill({
      body: source,
      contentType: html ? 'text/html' : file.endsWith('.css') ? 'text/css' : 'text/javascript',
      headers: {
        'Content-Security-Policy':
          "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:",
      },
    });
  });
  await page.setViewportSize({ width: 320, height: 636 });
  await page.goto('/demo/' + manifest.entrypoints.ui);
  const desktopSave = page.getByRole('button', { name: '保存', exact: true });
  await expect(desktopSave).toBeEnabled();
  await expect(desktopSave).toHaveClass(/button--primary/);
  await expect(page.locator('.demo-mobile')).toHaveCount(0);

  // Use the document-start script that Android injects into the plugin WebView.
  const host = await readFile(
    new URL('../../../apps/mobile/src-tauri/android/AndroidHost.kt', import.meta.url),
    'utf8',
  );
  const script = host.match(/val DEVICE_SCRIPT = """([\s\S]*?)"""/)?.[1];
  if (!script) throw new Error('The Android device script is missing');
  await page.addInitScript({ content: script });
  await page.reload();
  const save = page.getByRole('button', { name: '保存到主页' });
  await expect(save).toBeEnabled();
  await page.evaluate(() => {
    Reflect.get(
      window,
      '__isluneHostEvent',
    )({
      type: 'islune-plugin-theme',
      theme: 'light',
      accent: '#604090',
      coloredAccent: true,
      foreground: '#fff',
      reduced: true,
      contrast: true,
    });
  });
  await expect(page.locator('html.reduce-motion.high-contrast')).toHaveAttribute(
    'data-colored-accent',
  );
  await expect(save).toHaveClass(/button--outline/);
  await expect(save).toHaveAttribute('data-outline-tone', 'accent');
  await expect(save).toHaveCSS('border-style', 'solid');
  await expect(save).toHaveCSS('color', 'rgb(96, 64, 144)');
  await expect(save).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(page.getByRole('button', { name: '恢复默认值' })).toHaveClass(/button--outline/);
  await expect(page.locator('.demo-mobile')).toHaveCount(0);
  const name = page.getByRole('textbox').first();
  await expect(name).toHaveCSS('min-height', '44px');
  await name.fill('共享内容');
  await save.tap();
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('record')))
    .toContain('共享内容');

  await page.goto('/demo/' + manifest.entrypoints.mobileUi);
  await expect(page.getByLabel('组件预览')).toContainText('共享内容');
  for (const size of [
    { width: 320, height: 636 },
    { width: 852, height: 393 },
  ]) {
    await page.setViewportSize(size);
    await expect(save).toBeInViewport();
    await expect(page.locator('.demo-mobile')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  }
  await page.getByRole('button', { name: '恢复默认值' }).tap();
  await expect(page.getByRole('dialog')).toBeInViewport();
  await expect(page.getByRole('button', { name: '取消' })).toHaveClass(/button--outline/);
  await page.getByRole('button', { name: '取消' }).tap();
  expect(errors).toEqual([]);
});
