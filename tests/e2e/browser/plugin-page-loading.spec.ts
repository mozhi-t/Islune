import { expect, test } from '@playwright/test';
import { seedPluginCache } from '../fixtures/plugin-cache';

test('a packaged plugin page can be retried after failing to load', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'platform', { value: 'Win32' });
  });
  await page.clock.install();
  await page.route(
    'http://islune-official.official.notes.localhost/index.html?*',
    async (route) => {
      const attempt = new URL(route.request().url()).searchParams.get('attempt');
      if (attempt === '0') return route.fulfill({ status: 504 });
      await route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: '<h1>笔记</h1><script>parent.postMessage({type:"islune-plugin-ready"}, "*")</script>',
      });
    },
  );
  await page.goto('/notes?id=example');
  await seedPluginCache(page, {
    plugins: [
      {
        id: 'official.notes',
        name: '笔记',
        version: '1.0.0',
        official: true,
        enabled: true,
        manifest: { entrypoints: { ui: 'ui/index.html' } },
      },
    ],
  });
  const iframe = page.locator('iframe[title="笔记"]');
  await expect(iframe).toHaveAttribute('src', /route=%2Fnotes%3Fid%3Dexample/);
  const star = page.getByRole('status', { name: '正在加载页面' }).locator('.islune-star');
  await expect(star).toHaveCSS('width', '88px');
  expect(
    await star.evaluate((svg) =>
      svg.getAnimations({ subtree: true }).map(({ effect }) => effect?.getTiming().direction),
    ),
  ).toEqual(['alternate', 'alternate', 'alternate', 'alternate']);
  await page.clock.fastForward(11_000);
  await expect(page.getByText('插件页面加载失败')).toBeVisible();
  await page.getByRole('button', { name: '重试', exact: true }).click();
  await expect(iframe).toHaveAttribute('data-ready', 'true');
  await expect(iframe.contentFrame().getByRole('heading', { name: '笔记' })).toBeVisible();
});
