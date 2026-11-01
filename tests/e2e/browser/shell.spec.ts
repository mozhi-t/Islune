import { expect, test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

async function visualSnapshot(page: import('@playwright/test').Page, name: string) {
  const directory = new URL('../../../.test-runtime/ui/', import.meta.url);
  await mkdir(directory, { recursive: true });
  await page.screenshot({ path: fileURLToPath(new URL(name, directory)), animations: 'disabled' });
}

test('browser preview makes its storage boundary explicit and offers one personal home', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByText('浏览器正在显示界面预览。')).toBeVisible();
  await expect(page.getByRole('heading', { name: '主页', exact: true })).toBeVisible();
  await expect(page.getByRole('navigation', { name: '主要导航' })).toBeVisible();
  await expect(page.getByRole('button', { name: /工作空间|切换空间|新建空间/ })).toHaveCount(0);
  await expect(page.getByText('请通过 pnpm dev 启动 Islune 桌面程序。').first()).toBeVisible();
  await visualSnapshot(page, 'dashboard-light.png');
});

test('command palette and quick capture work from the keyboard', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '主页', exact: true })).toBeVisible();
  await page.keyboard.press('Control+k');
  const palette = page.getByRole('dialog', { name: '搜索与命令' });
  await expect(palette).toBeVisible();
  const rows = await palette.locator('.command-result').evaluateAll((elements) =>
    elements.map((element) => ({
      height: element.getBoundingClientRect().height,
      iconOffset:
        element.querySelector('svg')!.getBoundingClientRect().left -
        element.getBoundingClientRect().left,
      overflow: element.scrollWidth - element.clientWidth,
    })),
  );
  for (const row of rows) {
    expect(row.height).toBeGreaterThanOrEqual(56);
    expect(row.iconOffset).toBeLessThanOrEqual(14);
    expect(row.overflow).toBeLessThanOrEqual(0);
  }
  await visualSnapshot(page, 'command-palette-layout.png');
  await page.keyboard.press('ArrowDown');
  await expect(palette.getByRole('button', { name: /快速新建/ })).toBeFocused();
  await page.keyboard.press('End');
  await expect(palette.getByRole('button', { name: '设置 打开页面' })).toBeFocused();
  await page.keyboard.press('Home');
  await expect(palette.getByRole('button', { name: /快速新建/ })).toBeFocused();
  await palette.getByRole('button', { name: /插件管理/ }).click();
  await expect(page.getByRole('heading', { name: '插件管理', exact: true })).toBeVisible();
  await page.keyboard.press('Control+Shift+Space');
  const capture = page.getByRole('dialog', { name: '捕捉这一刻' });
  await expect(capture).toBeVisible();
  await expect(capture.getByRole('button', { name: '保存' })).toBeDisabled();
  await capture.getByPlaceholder('此刻，你在想什么？').fill('A preview-only draft');
  await expect(capture.getByRole('button', { name: '保存' })).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(capture).toBeHidden();
});

test('plugin discovery presents real local sources and local updates', async ({ page }) => {
  await page.goto('/plugins');
  await page.getByRole('tab', { name: '发现', exact: true }).click();
  await expect(page.getByRole('heading', { name: '专注计时器', exact: true })).toBeVisible();
  await expect(page.getByText('plugins/examples/focus-timer/dist/')).toBeVisible();
  await page.getByRole('tab', { name: '更新', exact: true }).click();
  await expect(page.getByRole('heading', { name: '从本地安装包更新' })).toBeVisible();
  await expect(page.getByRole('button', { name: '选择更新包' })).toBeEnabled();
});

test('dashboard editing offers undo and restores its local preview state', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '编辑主页', exact: true }).click();
  await expect(page.getByRole('button', { name: '保存布局', exact: true })).toBeVisible();
  for (const name of ['撤销', '重做']) {
    const button = page.getByRole('button', { name, exact: true });
    await expect(button).toBeDisabled();
    await expect(button).toHaveClass(/icon-button/);
    await expect(button).toHaveCSS('opacity', '1');
    await expect(button).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await expect(button).toHaveCSS('backdrop-filter', 'none');
  }
  await expect(page.locator('[data-action-island]')).toHaveAttribute('data-action-phase', 'open');
  await expect(page.locator('.widget-empty').filter({ hasText: '正在读取' })).toHaveCount(0);
  await visualSnapshot(page, 'dashboard-actions-opaque.png');
  const before = await page.locator('.widget').count();
  await page.getByRole('button', { name: '删除组件', exact: true }).first().click();
  await expect(page.locator('.widget')).toHaveCount(before - 1);
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(page.locator('.widget')).toHaveCount(before);
  await page.getByRole('button', { name: '重做', exact: true }).click();
  await expect(page.locator('.widget')).toHaveCount(before - 1);
});

test('the white redesign remains readable with a dark system theme and reduced motion', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await page.goto('/plugins');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('main.content')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(page.getByRole('heading', { name: '插件管理', exact: true })).toBeVisible();
  await page.getByRole('tab', { name: '发现', exact: true }).click();
  await expect(page.getByRole('button', { name: '选择安装包' })).toBeVisible();
  await expect(page.locator('body')).not.toHaveCSS('overflow-x', 'scroll');
  await visualSnapshot(page, 'plugins-dark.png');
});
