import { expect, test } from '@playwright/test';

test('legacy calendar links redirect to Task List with query and anchor preserved', async ({
  page,
}) => {
  await page.goto('/calendar?date=2026-11-05&id=old-task#task');
  await expect(page).toHaveURL(/\/task-list\?date=2026-11-05&id=old-task#task$/);
  await expect(page.getByText('这个插件不可用')).toBeVisible();
});

test('official deep links show the install state when packages are unavailable', async ({ page }) => {
  for (const path of ['/notes', '/task-list', '/fragments', '/subscriptions', '/whiteboard']) {
    await page.goto(path);
    await expect(page.getByText('这个插件不可用')).toBeVisible();
    await expect(page.getByRole('button', { name: '管理插件' })).toBeVisible();
  }
  await page.getByRole('button', { name: '管理插件' }).click();
  await expect(page).toHaveURL(/section=plugins/);
});
