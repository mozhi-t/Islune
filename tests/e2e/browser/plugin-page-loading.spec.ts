import { expect, test } from '@playwright/test';

test('a failed lazy import can be reloaded and the built-in plugin pages open', async ({
  page,
}) => {
  await page.route(
    '**/src/pages/notes/Notes.tsx*',
    (route) => route.fulfill({ status: 504, body: 'Outdated Optimize Dep' }),
    { times: 1 },
  );
  await page.goto('/');
  const navigation = page.getByRole('navigation', { name: '主要导航' });
  await navigation.getByRole('link', { name: '笔记', exact: true }).click();
  await expect(page.getByText('页面暂时无法显示')).toBeVisible();
  await expect(page.getByText(/Failed to fetch dynamically imported module/)).toBeVisible();
  await page.getByRole('button', { name: '重新加载' }).click();
  await expect(page.getByRole('complementary', { name: '笔记侧栏' })).toBeVisible();

  await navigation.getByRole('link', { name: '任务清单' }).click();
  await expect(page.locator('.task-list-page')).toBeVisible();
  for (const title of ['碎片笔记', '订阅与开销', '白板']) {
    await navigation.getByRole('link', { name: title, exact: true }).click();
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
  }
});
