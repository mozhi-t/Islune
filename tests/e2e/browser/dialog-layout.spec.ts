import { expect, test, type Locator, type Page } from '@playwright/test';

async function bookmarkFixture(page: Page, count: number) {
  await page.evaluate(async (count) => {
    // Use the already mounted application's exact module URL (including Vite's
    // HMR timestamp), so this layout fixture neither remounts React nor adds an
    // IPC mock. Browser preview never writes personal desktop data.
    const source = Array.from(document.scripts).find((script) =>
      script.src.includes('/src/main.tsx'),
    )!.src;
    const { queryClient } = await import(/* @vite-ignore */ source);
    await queryClient.cancelQueries({ queryKey: ['bookmarks'] });
    queryClient.setQueryData(
      ['bookmarks'],
      Array.from({ length: count }, (_, index) => ({
        path: `/notes?id=bookmark-${index}`,
        title: `第 ${index + 1} 个收藏 · ${'中文与长名称边界'.repeat(9)}`,
      })),
    );
  }, count);
}

async function expectSingleScrollSurface(dialog: Locator) {
  await expect(dialog).toBeVisible();
  await dialog.evaluate(async (element) => {
    await Promise.all(
      element
        .parentElement!.getAnimations({ subtree: true })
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
  test(`bookmark empty and long states keep one unclipped ${colorScheme} dialog surface`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 780, height: 600 });
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await page.goto('/whiteboard');
    await bookmarkFixture(page, 0);
    await page.getByRole('button', { name: '收藏入口', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '我的收藏', exact: true });
    await expect(dialog.getByText('还没有收藏，点击上方星标收藏当前页面。')).toBeVisible();
    await expectSingleScrollSurface(dialog);
    expect(
      await dialog.locator('.dialog-body').evaluate((element) => element.scrollHeight),
    ).toBeLessThanOrEqual(
      await dialog.locator('.dialog-body').evaluate((element) => element.clientHeight + 1),
    );
    await testInfo.attach(`bookmarks-empty-${colorScheme}`, {
      body: await dialog.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });
    await bookmarkFixture(page, 100);
    await expect(dialog.locator('.bookmark-link')).toHaveCount(100);
    await expectSingleScrollSurface(dialog);
    const header = (await dialog.locator('.dialog-header').boundingBox())!;
    const body = dialog.locator('.dialog-body');
    expect(
      await body.evaluate((element) => element.scrollHeight - element.clientHeight),
    ).toBeGreaterThan(100);
    await body.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(dialog.locator('.bookmark-link').last()).toBeVisible();
    expect((await dialog.locator('.dialog-header').boundingBox())!.y).toBeCloseTo(header.y, 1);
    await expectSingleScrollSurface(dialog);
    await testInfo.attach(`bookmarks-last-item-${colorScheme}`, {
      body: await dialog.screenshot({ animations: 'disabled' }),
      contentType: 'image/png',
    });
    await dialog.getByRole('button', { name: '关闭', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('button', { name: '收藏入口', exact: true })).toBeFocused();
  });
}

test('a long subscription form scrolls inside the dialog while its heading and close control stay reachable', async ({
  page,
}) => {
  await page.setViewportSize({ width: 780, height: 600 });
  await page.goto('/subscriptions');
  await page
    .getByRole('toolbar', { name: '订阅与开销操作', exact: true })
    .getByRole('button', { name: '添加订阅', exact: true })
    .click();
  const dialog = page.getByRole('dialog', { name: '添加订阅', exact: true });
  await expectSingleScrollSurface(dialog);
  const header = (await dialog.locator('.dialog-header').boundingBox())!;
  const body = dialog.locator('.dialog-body');
  const footer = dialog.locator('.dialog-footer');
  await expect(footer).toBeVisible();
  // Form actions belong to the fixed dialog shell, outside the one scrollable
  // body. Keep them actionable even when the final form fields are offscreen.
  const footerBefore = (await footer.boundingBox())!;
  await expect(dialog.getByRole('button', { name: '保存订阅', exact: true })).toBeVisible();
  expect(
    await body.evaluate((element) => element.scrollHeight - element.clientHeight),
  ).toBeGreaterThan(10);
  await body.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(dialog.getByRole('button', { name: '保存订阅', exact: true })).toBeVisible();
  expect((await dialog.locator('.dialog-header').boundingBox())!.y).toBeCloseTo(header.y, 1);
  expect((await footer.boundingBox())!.y).toBeCloseTo(footerBefore.y, 1);
  await expectSingleScrollSurface(dialog);
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(dialog).toBeHidden();
});
