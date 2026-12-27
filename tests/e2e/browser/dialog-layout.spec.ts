import { expect, test, type Locator } from '@playwright/test';
import { seedPluginCache } from '../fixtures/plugin-cache';

async function expectSingleScrollSurface(dialog: Locator) {
  await expect(dialog).toBeVisible();
  await dialog.evaluate(async (element) => {
    await Promise.all(
      element
        .parentElement!.getAnimations({ subtree: true })
        .filter((animation) => animation.timeline === document.timeline)
        .map((animation) => animation.finished.catch(() => {})),
    );
  });
  const dimensions = await dialog.evaluate((element) => {
    const body = element.querySelector('.dialog-body')!;
    const header = element.querySelector('.dialog-header')!;
    const style = getComputedStyle(element);
    return {
      width: element.clientWidth,
      scroll: element.scrollWidth,
      height: element.clientHeight,
      scrollHeight: element.scrollHeight,
      overflow: style.overflow,
      bodyWidth: body.clientWidth,
      bodyScroll: body.scrollWidth,
      headerVisible: header.getBoundingClientRect().top >= element.getBoundingClientRect().top,
      bodyOverflow: getComputedStyle(body).overflowY,
    };
  });
  expect(dimensions.scroll).toBeLessThanOrEqual(dimensions.width + 1);
  expect(dimensions.bodyScroll).toBeLessThanOrEqual(dimensions.bodyWidth + 1);
  expect(dimensions.scrollHeight).toBeLessThanOrEqual(dimensions.height + 1);
  expect(dimensions.headerVisible).toBe(true);
  expect(dimensions.bodyOverflow).toBe('auto');
  await expect(dialog.locator('.dialog-header')).toBeVisible();
  await expect(dialog.getByRole('button', { name: '关闭', exact: true })).toBeVisible();
}

for (const colorScheme of ['light', 'dark'] as const) {
  test(`widget picker keeps one unclipped ${colorScheme} dialog surface`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 780, height: 600 });
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await page.goto('/');
    const pluginId = 'test.widgets';
    await seedPluginCache(page, {
      plugins: [{ id: pluginId, enabled: true }],
      'plugin-contributions': { widgets: [] },
    });
    await page.getByRole('button', { name: '编辑主页', exact: true }).click();
    const add = page.getByRole('button', { name: '添加组件', exact: true });
    await add.click();
    const dialog = page.getByRole('dialog', { name: '添加小组件' });
    await expect(dialog.locator('.widget-option')).toHaveCount(23);
    await dialog.getByRole('tab', { name: '插件组件' }).click();
    await expect(dialog.locator('.widget-option')).toHaveCount(0);
    await expectSingleScrollSurface(dialog);
    expect(
      await dialog.locator('.dialog-body').evaluate((element) => element.scrollHeight),
    ).toBeLessThanOrEqual(
      await dialog.locator('.dialog-body').evaluate((element) => element.clientHeight + 1),
    );
    await testInfo.attach(`widgets-empty-${colorScheme}`, {
      body: await dialog.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });
    await seedPluginCache(page, {
      'plugin-contributions': {
        widgets: Array.from({ length: 100 }, (_, index) => ({
          pluginId,
          id: `widget-${index}`,
          name: `第 ${index + 1} 个组件 · ${'中文与长名称边界'.repeat(9)}`,
        })),
      },
    });
    await expect(dialog.locator('.widget-option')).toHaveCount(100);
    await expectSingleScrollSurface(dialog);
    const header = (await dialog.locator('.dialog-header').boundingBox())!;
    const body = dialog.locator('.dialog-body');
    expect(
      await body.evaluate((element) => element.scrollHeight - element.clientHeight),
    ).toBeGreaterThan(100);
    await body.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(dialog.locator('.widget-option').last()).toBeInViewport();
    expect((await dialog.locator('.dialog-header').boundingBox())!.y).toBeCloseTo(header.y, 1);
    await expectSingleScrollSurface(dialog);
    await testInfo.attach(`widgets-last-item-${colorScheme}`, {
      body: await dialog.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });
    await dialog.getByRole('button', { name: '关闭', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(add).toBeFocused();
  });
}

test('widget previews fit the value regardless of the package or widget ID', async ({
  page,
}, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  const pluginId = 'org.example.readings';
  await seedPluginCache(page, {
    plugins: [{ id: pluginId, enabled: true, name: '示例插件' }],
    'plugin-contributions': {
      widgets: ['monthly-cost', 'today', 'total'].map((id, i) => ({
        pluginId,
        id,
        name: ['读数 A', '读数 B', '累计读数'][i],
        defaultSize: { w: 4, h: 3 },
        preview: { value: i === 2 ? '12345.67' : '42' },
      })),
    },
  });
  await page.getByRole('button', { name: '编辑主页', exact: true }).click();
  await page.getByRole('button', { name: '添加组件', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '添加小组件' });
  await dialog.getByRole('tab', { name: '插件组件' }).click();
  const values = dialog.locator('.plugin-preview > b');
  await expect(values).toHaveCount(3);
  const sizes = await values.evaluateAll((items) =>
    items.map((item) => parseFloat(getComputedStyle(item).fontSize)),
  );
  expect(sizes[0]).toBe(sizes[1]);
  expect(sizes[2]).toBeLessThan(sizes[0]);
  await testInfo.attach('widget-previews', {
    body: await dialog.screenshot({ animations: 'disabled' }),
    contentType: 'image/png',
  });
});
