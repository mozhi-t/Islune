import { seedPluginCache } from '../fixtures/plugin-cache';
import { expect, test, type Locator } from '@playwright/test';

async function expectFocusRingFitsDialog(field: Locator) {
  await expect(field).toBeFocused();
  const clearance = await field.evaluate((element) => {
    const fieldBounds = element.getBoundingClientRect();
    const bodyBounds = element.closest('.dialog-body')!.getBoundingClientRect();
    return Math.min(
      fieldBounds.top - bodyBounds.top,
      bodyBounds.bottom - fieldBounds.bottom,
      fieldBounds.left - bodyBounds.left,
      bodyBounds.right - fieldBounds.right,
    );
  });
  expect(clearance).toBeGreaterThanOrEqual(2);
}

test('HeroUI dialog inputs retain keyboard capture, labels and visible focus', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('heading', { name: '主页', exact: true }).waitFor();
  await seedPluginCache(page, { 'capture-targets': [{ id: 'example.journal', name: '收件箱' }] });
  await page.keyboard.press('Control+Shift+Space');
  const capture = page.getByRole('dialog', { name: '捕捉这一刻', exact: true });
  const draft = capture.getByPlaceholder('此刻，你在想什么？');
  await expectFocusRingFitsDialog(draft);
  await draft.fill('HeroUI 快速捕捉');
  await expect(capture.getByRole('button', { name: '保存', exact: true })).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(capture).toBeHidden();
});

test('the command palette shows an inset focus state in a compact window', async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 480 });
  await page.goto('/settings');
  await page.getByRole('button', { name: '搜索与命令', exact: true }).click();
  const palette = page.getByRole('dialog', { name: '搜索与命令' });
  const search = palette.getByRole('searchbox', { name: '搜索内容与命令' });
  await expect(search).toBeFocused();
  const searchGroup = palette.locator('[data-slot="search-field-group"]');
  await expect(searchGroup).toHaveCSS('box-shadow', /inset/);
  await expect(searchGroup).toHaveCSS('outline-style', 'none');
  const footer = palette.locator('.command-footer');
  await expect(footer).toBeInViewport();
  await search.press('ArrowUp');
  await expect(palette.getByRole('button', { name: '设置', exact: true })).toBeFocused();
  await expect(search).toBeInViewport();
  await expect(footer).toBeInViewport();
  await search.fill('数据管理');
  await search.press('Escape');
  await expect(palette).toBeHidden();
});

test('global dialogs keep their button styling on settings and plugin pages', async ({ page }) => {
  for (const route of ['/settings', '/notes']) {
    await page.goto(route);
    const searchTrigger = page.getByRole('button', { name: '搜索与命令', exact: true });
    await searchTrigger.click();
    const palette = page.getByRole('dialog', { name: '搜索与命令' });
    const row = palette.getByRole('button', { name: '快速新建', exact: true });
    await expect(row).toHaveCSS('border-top-width', '0px');
    await expect(row).toHaveCSS('box-shadow', 'none');
    await palette.getByRole('searchbox').fill('笔记');
    const clear = palette.getByRole('button', { name: '清空搜索' });
    await expect(clear).toHaveCSS('border-top-width', '0px');
    await page.keyboard.press('Escape');
    await expect(palette).toBeHidden();
    await expect(searchTrigger).toBeFocused();

    await searchTrigger.click();
    await palette.getByRole('button', { name: '清空搜索' }).click();
    await row.click();
    const capture = page.getByRole('dialog', { name: '捕捉这一刻' });
    await expect(capture.getByRole('button', { name: '保存', exact: true })).toHaveCSS(
      'border-top-width',
      '0px',
    );
    await page.keyboard.press('Escape');
    await expect(capture).toBeHidden();

    await page.getByRole('button', { name: '通知中心', exact: true }).click();
    const notifications = page.getByRole('dialog', { name: '通知中心' });
    await expect(notifications.getByRole('button', { name: '关闭', exact: true })).toHaveCSS(
      'border-top-width',
      '0px',
    );
    await page.keyboard.press('Escape');
    await expect(notifications).toBeHidden();
  }
});
