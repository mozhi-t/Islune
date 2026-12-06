import { expect, test, type Locator } from '@playwright/test';
import { mkdir } from 'node:fs/promises';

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
  await page.keyboard.press('Control+Shift+Space');
  const capture = page.getByRole('dialog', { name: '捕捉这一刻', exact: true });
  const draft = capture.getByPlaceholder('此刻，你在想什么？');
  await expectFocusRingFitsDialog(draft);
  await draft.fill('HeroUI 快速捕捉');
  await expect(capture.getByRole('button', { name: '保存', exact: true })).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(capture).toBeHidden();
  await page.goto('/subscriptions');
  await page
    .getByRole('toolbar', { name: '订阅与开销操作', exact: true })
    .getByRole('button', { name: '添加订阅', exact: true })
    .click();
  const dialog = page.getByRole('dialog', { name: '添加订阅', exact: true });
  const name = dialog.getByRole('textbox', { name: '服务名称', exact: true });
  await dialog.getByRole('textbox', { name: '分类', exact: true }).focus();
  await dialog
    .locator('label')
    .filter({ hasText: /^服务名称$/ })
    .click();
  await expect(name).toBeFocused();
  await name.fill('共享输入框');
  await expect(name).toHaveValue('共享输入框');
  await expect(name).toHaveAttribute('data-slot', 'input');
  await expect(name).toHaveClass(/input--secondary/);
  await expect(name).toHaveCSS('border-radius', '12px');
  await mkdir('.test-runtime/ui', { recursive: true });
  await page.screenshot({
    path: '.test-runtime/ui/unified-subscription-form.png',
    animations: 'disabled',
  });
  await page.emulateMedia({ forcedColors: 'active' });
  await expect(dialog).toHaveCSS('border-top-width', '1px');
});

test('subscription steppers enforce cycle bounds and match the currency precision', async ({
  page,
}) => {
  await page.goto('/subscriptions');
  await page
    .getByRole('toolbar', { name: '订阅与开销操作' })
    .getByRole('button', { name: '添加订阅' })
    .click();
  const dialog = page.getByRole('dialog', { name: '添加订阅' });
  const amount = page.getByRole('textbox', { name: '费用', exact: true });
  const amountField = dialog.locator('[data-slot="number-field"]').filter({ has: amount });
  const increment = amountField.locator('[slot="increment"]');
  const decrement = amountField.locator('[slot="decrement"]');
  await expect(decrement).toBeDisabled();
  await increment.click();
  await expect(amount).toHaveValue('0.01');
  await dialog.getByRole('button', { name: '币种' }).click();
  await page.getByRole('option', { name: 'KWD', exact: true }).click();
  await increment.click();
  await expect(amount).toHaveValue('0.011');

  const interval = page.getByRole('textbox', { name: '每隔几个周期' });
  await interval.fill('121');
  await interval.press('Tab');
  await expect
    .poll(() => interval.evaluate((input: HTMLInputElement) => input.validity.valid))
    .toBe(false);
  await interval.fill('120');
  await interval.press('Tab');
  await expect
    .poll(() => interval.evaluate((input: HTMLInputElement) => input.validity.valid))
    .toBe(true);
  const intervalField = dialog.locator('[data-slot="number-field"]').filter({ has: interval });
  await expect(intervalField.locator('[slot="increment"]')).toBeDisabled();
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
