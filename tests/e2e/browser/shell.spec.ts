import { expect, test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { seedPluginCache } from '../fixtures/plugin-cache';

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
  await page.keyboard.press('Control+Shift+f');
  const palette = page.getByRole('dialog', { name: '搜索与命令' });
  await expect(palette).toBeVisible();
  const title = palette.getByRole('heading', { name: '搜索与命令', exact: true });
  await expect(title).toBeInViewport();
  expect((await title.boundingBox())!.height).toBeGreaterThan(16);
  const firstResult = palette.getByRole('button', { name: '快速新建', exact: true });
  await expect(palette.getByRole('searchbox')).toBeFocused();
  await expect(firstResult).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  const rows = await palette
    .getByRole('region', { name: '导航' })
    .getByRole('button')
    .evaluateAll((elements) =>
      elements.map((element) => ({
        height: element.getBoundingClientRect().height,
        iconOffset:
          element.querySelector('svg')!.getBoundingClientRect().left -
          element.getBoundingClientRect().left,
        overflow: element.scrollWidth - element.clientWidth,
      })),
    );
  expect(rows.length).toBeGreaterThan(0);
  for (const row of rows) {
    expect(row.height).toBeGreaterThanOrEqual(36);
    expect(row.height).toBeLessThan(48);
    expect(row.iconOffset).toBeLessThanOrEqual(14);
    expect(row.overflow).toBeLessThanOrEqual(0);
  }
  await visualSnapshot(page, 'command-palette-layout.png');
  await page.keyboard.press('ArrowDown');
  await expect(firstResult).toBeFocused();
  await expect(firstResult).toHaveCSS('outline-style', 'solid');
  await page.keyboard.press('End');
  await expect(palette.getByRole('button', { name: '设置', exact: true })).toBeFocused();
  await page.keyboard.press('Home');
  await expect(firstResult).toBeFocused();
  const search = palette.getByRole('searchbox');
  await search.fill('  插件管理  ');
  await search.press('Enter');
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

test('plugin management uses the settings route and opens a searchable marketplace', async ({
  page,
}) => {
  await page.goto('/plugins');
  await expect(page).toHaveURL(/\/settings\?section=plugins$/);
  await expect(page.getByRole('link', { name: '插件管理' })).toHaveCount(0);
  const opened = page.waitForEvent('popup');
  await page.getByRole('button', { name: '浏览', exact: true }).click();
  const market = await opened;
  await expect(market.getByRole('heading', { name: '插件市场' })).toBeVisible();
  await seedPluginCache(market, {
    'plugin-catalog': {
      allowThirdParty: false,
      thirdParty: [],
      official: [
        { id: 'official.whiteboard', name: '白板', official: true, version: '1.0.0' },
        { id: 'official.task-list', name: '任务清单', official: true, version: '1.0.0' },
      ],
    },
  });
  await market.getByRole('searchbox', { name: '搜索插件' }).fill('白板');
  await expect(market.getByRole('tabpanel').getByText('白板', { exact: true })).toBeVisible();
  await expect(market.getByRole('tabpanel').getByText('任务清单', { exact: true })).toHaveCount(0);
  await market.getByRole('tab', { name: '第三方插件' }).click();
  await expect(market.getByText('第三方插件已被禁用')).toBeVisible();
});

test('installed plugins use the inline controls, right sheets and a compact action menu', async ({
  page,
}) => {
  await page.goto('/settings?section=plugins');
  await seedPluginCache(page, {
    plugins: [
      {
        id: 'test.example',
        name: '示例',
        version: '1.0.0',
        enabled: true,
        permissions: ['storage.own'],
        settings: {
          schemaVersion: 1,
          groups: [
            {
              id: 'preferences',
              title: '偏好设置',
              options: [{ key: 'saveHistory', type: 'boolean', label: '记录历史', default: true }],
            },
          ],
        },
      },
    ],
  });
  const installed = page.getByRole('region', { name: '已安装插件' });
  const settings = installed.getByRole('button', { name: '示例 · 设置', exact: true });
  await expect(settings).toBeVisible();
  await expect(installed.getByRole('button', { name: '示例 · 卸载', exact: true })).toBeDisabled();
  await settings.click();
  const options = page.getByRole('dialog', { name: '示例插件-设置项' });
  await expect(options.getByRole('switch', { name: '记录历史' })).toBeVisible();
  const closePanel = options.getByRole('button', { name: '关闭面板' });
  await expect(closePanel).toHaveClass(/button--outline/);
  await expect(closePanel).toHaveCSS('border-top-width', '1px');
  await expect(options.getByRole('button', { name: '保存', exact: true })).toHaveAttribute(
    'data-outline-tone',
    'accent',
  );
  await expect
    .poll(async () => {
      const pane = (await options.boundingBox())!;
      return pane.x + pane.width;
    })
    .toBeCloseTo(page.viewportSize()!.width, 0);
  await closePanel.press('Enter');
  await expect(options).toBeHidden();

  await page.setViewportSize({ width: 780, height: 600 });
  await expect(settings).toBeHidden();
  await installed.getByRole('button', { name: '示例 · 更多选项', exact: true }).click();
  await page.getByRole('menuitem', { name: '权限' }).click();
  const permissions = page.getByRole('dialog', { name: '示例插件-权限管理' });
  await expect(permissions.getByText('保存自身数据')).toBeVisible();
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
  await expect(page.getByRole('button', { name: '浏览', exact: true })).toBeVisible();
  await expect(page.locator('body')).not.toHaveCSS('overflow-x', 'scroll');
  await visualSnapshot(page, 'plugins-dark.png');
});
