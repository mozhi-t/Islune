import { expect, test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { seedPluginCache } from '../fixtures/plugin-cache';

test('widget choices fill equal columns and bookmark icon actions stay square', async ({
  page,
}) => {
  await page.goto('/');
  const pluginId = 'test.widgets';
  await seedPluginCache(page, {
    plugins: [{ id: pluginId, enabled: true }],
    'plugin-contributions': {
      widgets: [
        { pluginId, id: 'short', name: '计时' },
        { pluginId, id: 'long', name: '带有较长标题的主页小组件' },
      ],
    },
  });
  await page.getByRole('button', { name: '编辑主页', exact: true }).click();
  await page.getByRole('button', { name: '添加组件', exact: true }).click();
  const choices = page.locator('.widget-option');
  await expect(choices.first()).toBeVisible();
  const widths = await choices.evaluateAll((elements) =>
    elements.map((element) => element.getBoundingClientRect().width),
  );
  expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(1);
  await mkdir('.test-runtime/ui', { recursive: true });
  await page.screenshot({
    path: '.test-runtime/ui/widget-picker-layout.png',
    animations: 'disabled',
  });
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '收藏入口', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '我的收藏', exact: true })).toBeVisible();
  await page.evaluate(async () => {
    const source = Array.from(document.scripts).find((script) =>
      script.src.includes('/src/main.tsx'),
    )!.src;
    const { queryClient } = await import(/* @vite-ignore */ source);
    await queryClient.cancelQueries({ queryKey: ['bookmarks'] });
    queryClient.setQueryData(
      ['bookmarks'],
      [{ path: '/notes', title: '笔记', createdAt: new Date().toISOString() }],
    );
  });
  const action = page.locator('.bookmark-row-actions button').first();
  await expect(action).toBeVisible();
  await page.getByRole('dialog', { name: '我的收藏', exact: true }).evaluate(async (element) => {
    await Promise.all(
      element
        .closest('.islune-dialog-container')!
        .getAnimations({ subtree: true })
        .map((animation) => animation.finished.catch(() => {})),
    );
  });
  const rect = (await action.boundingBox())!;
  expect(rect.width).toBeCloseTo(32, 0);
  expect(rect.height).toBeCloseTo(32, 0);
});
