import { expect, test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';

test('calendar keeps compact dates and separates long task titles from metadata', async ({
  page,
}) => {
  await page.goto('/calendar');
  await expect(page.getByRole('heading', { name: '日程与任务', exact: true })).toBeVisible();
  await page.evaluate(async () => {
    const source = Array.from(document.scripts).find((script) =>
      script.src.includes('/src/main.tsx'),
    )!.src;
    const { queryClient } = await import(/* @vite-ignore */ source);
    const start = new Date();
    start.setHours(9, 0, 0, 0);
    await queryClient.cancelQueries({ queryKey: ['records', 'official.calendar'] });
    for (const [table, rows] of Object.entries({
      events: [
        {
          id: 'layout-event',
          title: '日程排版验证',
          start_at: start.toISOString(),
          end_at: new Date(+start + 3600000).toISOString(),
          timezone: 'Asia/Shanghai',
          all_day: 0,
        },
      ],
      tasks: [
        {
          id: 'layout-task',
          title: '很长的任务标题应当自然换行，时间和优先级在下方。'.repeat(4),
          due_at: start.toISOString(),
          priority: 2,
          completed: 0,
        },
      ],
      subtasks: [],
      categories: [],
    }))
      queryClient.setQueryData(['records', 'official.calendar', table, {}], rows);
  });
  await expect(page.locator('.calendar-event').first()).toBeVisible();
  for (const width of [1440, 780]) {
    await page.setViewportSize({ width, height: 1000 });
    const date = (await page.locator('.calendar-date.today').boundingBox())!;
    expect(date.width).toBeCloseTo(28, 0);
    expect(date.height).toBeCloseTo(28, 0);
    const task = page.locator('.task-details').first();
    const title = (await task.locator('strong').boundingBox())!;
    const metadata = (await task.locator(':scope > span').boundingBox())!;
    expect(metadata.y).toBeGreaterThanOrEqual(title.y + title.height + 6);
    const check = (await page.locator('.task-check').first().boundingBox())!;
    expect(check.width).toBeCloseTo(19, 0);
    expect(check.height).toBeCloseTo(19, 0);
    expect(
      await page
        .locator('.content')
        .evaluate((element) => element.scrollWidth - element.clientWidth),
    ).toBeLessThanOrEqual(1);
    await mkdir('.test-runtime/ui', { recursive: true });
    await task.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: `.test-runtime/ui/calendar-layout-${width}.png`,
      animations: 'disabled',
    });
  }
  await page.getByRole('button', { name: '日', exact: true }).click();
  await expect(page.locator('.hour-label').first()).toBeVisible();
  expect((await page.locator('.hour-label').first().boundingBox())!.height).toBeLessThanOrEqual(20);
});

test('widget choices fill equal columns and bookmark icon actions stay square', async ({
  page,
}) => {
  await page.goto('/');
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
