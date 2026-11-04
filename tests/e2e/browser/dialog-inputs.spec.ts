import { expect, test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';

test('HeroUI dialog inputs retain keyboard capture, labels and visible focus', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('heading', { name: '主页', exact: true }).waitFor();
  await page.keyboard.press('Control+n');
  const capture = page.getByRole('dialog', { name: '捕捉这一刻', exact: true });
  const draft = capture.getByPlaceholder('此刻，你在想什么？');
  await expect(draft).toBeFocused();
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
  await expect(name).toHaveCSS('border-radius', '8px');
  await mkdir('.test-runtime/ui', { recursive: true });
  await page.screenshot({
    path: '.test-runtime/ui/unified-subscription-form.png',
    animations: 'disabled',
  });
  await page.emulateMedia({ forcedColors: 'active' });
  await expect(dialog).toHaveCSS('border-top-width', '1px');
});
