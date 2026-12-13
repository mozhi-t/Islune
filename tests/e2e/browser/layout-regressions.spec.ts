import { expect, test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { seedPluginCache } from '../fixtures/plugin-cache';

test('dragging a dashboard widget across plugin frames keeps it under the pointer', async ({
  page,
}) => {
  const pluginId = 'official.notes';
  const frameUrl = `http://islune-official.${pluginId}.localhost/**`;
  let frameLoads = 0;
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'platform', { value: 'Win32' });
  });
  await page.route(frameUrl, async (route) => {
    frameLoads += 1;
    await route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: `<p>测试小组件</p><script>parent.postMessage({type: 'islune-plugin-ready'}, '*')</script>`,
    });
  });
  await page.goto('/');
  await seedPluginCache(page, {
    plugins: [
      {
        id: pluginId,
        enabled: true,
        version: '1.0.0',
        manifest: { entrypoints: { ui: 'ui/index.html' } },
      },
    ],
  });
  const card = page
    .locator('.widget')
    .filter({ has: page.locator('iframe[title="recent-notes"]') });
  const frame = card.locator('iframe');
  await expect(frame).toBeVisible();
  await page.getByRole('button', { name: '编辑主页', exact: true }).click();

  const heading = card.locator('.widget-drag');
  const start = (await heading.boundingBox())!;
  const before = (await card.boundingBox())!;
  const x = start.x + 40;
  const y = start.y + start.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await expect(card).toHaveClass(/react-draggable-dragging/);
  await expect(frame).toHaveCSS('pointer-events', 'none');
  await page.mouse.move(x, y + 85);
  await expect.poll(async () => (await card.boundingBox())!.y - before.y).toBeCloseTo(85, 0);
  await page.mouse.move(x + 7, y + 85);
  await expect.poll(async () => (await card.boundingBox())!.x - before.x).toBeCloseTo(7, 0);
  const placeholder = page.locator('.dashboard-grid .react-grid-placeholder');
  await expect(placeholder).toHaveCSS(
    'border-radius',
    await card.evaluate((el) => getComputedStyle(el).borderRadius),
  );
  const preview = (await placeholder.boundingBox())!;
  expect(preview.width).toBe(before.width);
  expect(preview.height).toBe(before.height);
  expect(await placeholder.evaluate((el) => getComputedStyle(el).backgroundColor)).toMatch(
    /^rgb\((\d+), \1, \1\)$/,
  );
  await page.locator('.dashboard-grid').evaluate((grid) => {
    grid.addEventListener('transitionrun', (event) => {
      const { target, propertyName } = event as TransitionEvent;
      if (propertyName !== 'transform' || !(target instanceof HTMLElement)) return;
      if (target.matches('.react-grid-placeholder, .widget:not(.react-draggable-dragging)')) {
        target.dataset.movedWithTransition = 'true';
      }
    });
  });
  await page.mouse.move(x - before.width - 16, y + 12);
  await expect
    .poll(async () => (await card.boundingBox())!.x - before.x)
    .toBeCloseTo(-before.width - 16, 0);
  await expect(placeholder).toHaveAttribute('data-moved-with-transition', 'true');
  await expect(
    page.locator('.dashboard-grid .widget[data-moved-with-transition]').first(),
  ).toBeVisible();
  await placeholder.evaluate(async (el) => {
    await Promise.all(el.getAnimations().map((animation) => animation.finished));
  });
  const landing = (await placeholder.boundingBox())!;
  const originalUrl = await frame.getAttribute('src');
  await page.mouse.up();
  await expect(placeholder).toHaveCount(0);
  await expect(frame).toHaveCSS('pointer-events', 'auto');
  await expect.poll(async () => (await card.boundingBox())!.x).toBeCloseTo(landing.x, 0);
  await expect.poll(async () => (await card.boundingBox())!.y).toBeCloseTo(landing.y, 0);
  await expect(frame).toHaveAttribute('src', originalUrl!);
  expect(frameLoads).toBe(1);
  const undo = page.getByRole('button', { name: '撤销', exact: true });
  await expect(undo).toBeEnabled();
  await undo.click();
  await expect.poll(async () => (await card.boundingBox())!.x).toBeCloseTo(before.x, 0);
  await expect.poll(async () => (await card.boundingBox())!.y).toBeCloseTo(before.y, 0);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect
    .poll(() => card.evaluate((el) => parseFloat(getComputedStyle(el).transitionDuration)))
    .toBeLessThan(0.001);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 12, y);
  await expect.poll(async () => (await card.boundingBox())!.x).toBeCloseTo(before.x - 12, 0);
  await page.mouse.up();
  await expect.poll(async () => (await card.boundingBox())!.x).toBeCloseTo(before.x, 0);
});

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
