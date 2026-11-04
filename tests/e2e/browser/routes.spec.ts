import { expect, test } from '@playwright/test';

test('legacy calendar links redirect to Task List with query and anchor preserved', async ({
  page,
}) => {
  await page.goto('/calendar?date=2026-11-05&id=old-task#task');
  await expect(page).toHaveURL(/\/task-list\?date=2026-11-05&id=old-task#task$/);
  await expect(page.getByRole('heading', { name: '所有任务', exact: true })).toBeVisible();
});

test('every official tool loads its own page without a browser exception', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  for (const [path, title] of [
    ['/notes', '笔记'],
    ['/task-list', '所有任务'],
    ['/fragments', '碎片笔记'],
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

test('the actual fragments route loads its desktop layout stylesheet', async ({ page }) => {
  await page.goto('/fragments');
  const workspace = page.locator('.fragments-workspace');
  const composer = page.locator('.fragment-composer');
  await expect(workspace).toHaveCSS('display', 'grid');
  await expect(page.locator('.fragments-sidebar')).toBeVisible();
  await expect(page.getByRole('button', { name: '切换标签栏' })).toBeHidden();
  await expect(composer).toHaveCSS('border-radius', '12px');
  const columns = await workspace.evaluate((element) =>
    getComputedStyle(element).gridTemplateColumns.split(' '),
  );
  expect(Number.parseFloat(columns[0])).toBe(220);
  expect(Number.parseFloat(columns[1])).toBeGreaterThan(500);
  expect((await composer.boundingBox())!.height).toBeLessThan(350);
  await page.setViewportSize({ width: 780, height: 900 });
  await expect(workspace).toHaveCSS('display', 'block');
  await expect(page.locator('.fragments-sidebar')).toBeHidden();
  await expect(page.getByRole('button', { name: '切换标签栏' })).toBeVisible();
});
