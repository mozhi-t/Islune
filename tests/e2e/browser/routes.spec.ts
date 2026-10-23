import { expect, test } from '@playwright/test';

test('every official tool loads its own page without a browser exception', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  for (const [path, title] of [
    ['/notes', '笔记'],
    ['/calendar', '日程与任务'],
    ['/ideas', '碎片想法'],
    ['/subscriptions', '订阅与开销'],
    ['/whiteboard', '白板'],
    ['/settings', '设置'],
  ]) {
    await page.goto(path);
    await expect(page.getByRole('heading', { name: title, exact: true }).first()).toBeVisible();
    await expect(page.getByText('页面暂时无法显示')).toHaveCount(0);
  }
  expect(errors).toEqual([]);
});
