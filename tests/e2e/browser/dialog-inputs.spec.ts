import { expect, test } from '@playwright/test';

test('glass dialog fields have no border or focus outline and quick capture keeps its shortcut', async ({
  page,
}, testInfo) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '主页', exact: true })).toBeVisible();
  await page.keyboard.press('Control+n');
  const capture = page.getByRole('dialog', { name: '捕捉这一刻', exact: true });
  const draft = capture.getByPlaceholder('此刻，你在想什么？');
  await expect(draft).toBeFocused();
  for (const field of await capture.locator('textarea, select').all()) {
    await expect(field).toHaveCSS('border-top-width', '0px');
    await expect(field).toHaveCSS('box-shadow', 'none');
    await expect(field).toHaveCSS('outline-style', 'none');
  }
  await draft.fill('无边框的玻璃弹窗输入');
  await expect(capture.getByRole('button', { name: '保存', exact: true })).toBeEnabled();
  await expect(capture).toHaveAttribute('data-dialog-phase', 'open');
  await capture.screenshot({ path: testInfo.outputPath('capture-borderless.png') });
  await page.keyboard.press('Escape');
  await expect(capture).toBeHidden();
  await page.goto('/subscriptions');
  await page
    .getByRole('toolbar', { name: '订阅与开销操作', exact: true })
    .getByRole('button', { name: '添加订阅', exact: true })
    .click();
  const dialog = page.getByRole('dialog', { name: '添加订阅', exact: true });
  const name = dialog.getByRole('textbox', { name: '服务名称', exact: true });
  await expect(name).toHaveCSS('border-top-width', '0px');
  await name.fill('共享输入框');
  await expect(name).toHaveValue('共享输入框');
  await page.emulateMedia({ forcedColors: 'active' });
  await expect(name).toHaveCSS('border-top-width', '1px');
});
