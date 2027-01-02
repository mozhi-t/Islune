import { expect, test, type Locator, type Page } from '@playwright/test';
import { appVersion } from '../fixtures/about';
import { start } from './workspace-fixture';

const button = (scope: Page | Locator, name: string) =>
  scope.getByRole('button', { name, exact: true });

async function settings(page: Page, name: string) {
  await button(page, '设置').tap();
  await page.locator('[data-settings-row="' + name + '"]').tap();
  await expect(page.locator('.settings-stage')).toHaveAttribute('data-moving', 'false');
}

async function hold(page: Page, command?: string) {
  await page.evaluate((command) => {
    if (command) {
      document.documentElement.dataset.holdCommand = command;
    } else {
      delete document.documentElement.dataset.holdCommand;
      window.dispatchEvent(new Event('release-command'));
    }
  }, command);
}

test('the bell has a red corner dot and the small actions read once or confirm deletion', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await start(page, 'many-notices');
  const bell = button(page, '通知中心，9 条未读');
  const dot = bell.locator('.notification-bell i');
  await expect(dot).toBeVisible();
  const position = await dot.evaluate((el) => {
    const parent = el.closest('button')!.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    const color = getComputedStyle(el).backgroundColor;
    const marker = document.createElement('i');
    marker.style.backgroundColor = 'var(--danger)';
    el.appendChild(marker);
    const danger = getComputedStyle(marker).backgroundColor;
    marker.remove();
    return {
      red: color === danger,
      upperRight: box.x > parent.x + parent.width / 2 && box.bottom < parent.y + parent.height / 2,
    };
  });
  expect(position).toEqual({ red: true, upperRight: true });
  await bell.tap();
  const panel = page.getByRole('dialog', { name: '通知中心' });
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 600 });
    for (const name of ['清空', '全部标记为已读']) {
      const action = button(panel, name);
      await expect(action).toBeInViewport();
      await expect(action.locator('svg')).toBeVisible();
      const box = (await action.boundingBox())!;
      expect(Math.max(box.width, box.height)).toBeLessThanOrEqual(34);
    }
  }
  const markAll = button(panel, '全部标记为已读');
  await hold(page, 'notification_read');
  await markAll.tap();
  await expect(markAll).toBeDisabled();
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await hold(page);
  await expect(panel.getByRole('tab', { name: '未读', exact: true })).toHaveText('未读0');
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await expect(page.locator('html')).toHaveAttribute('data-notice-reads', '1');
  await page.setViewportSize({ width: 390, height: 844 });
  await button(panel, '清空').tap();
  const confirm = page.getByRole('dialog', { name: '删除通知' });
  await expect(confirm).toBeVisible();
  const bounds = (await confirm.boundingBox())!;
  expect(bounds.width).toBeLessThanOrEqual(310);
  expect(bounds.height).toBeLessThanOrEqual(160);
  await confirm.getByText('取消', { exact: true }).tap();
  await expect(panel.getByRole('tab', { name: '全部', exact: true })).toHaveText('全部18');
  await button(panel, '关闭').tap();
  await expect(page.locator('.notification-bell i')).toHaveCount(0);
});

test('the plugin manager keeps all actions in one footer while content scrolls and messages fit the text', async ({
  page,
}) => {
  await start(page, 'options');
  await settings(page, 'plugins');
  await button(page, '管理离线读物').tap();
  const panel = page.getByRole('dialog', { name: '离线读物' });
  const footer = panel.locator('.dialog-footer');
  for (const [width, height] of [
    [390, 844],
    [320, 568],
    [568, 290],
  ]) {
    await page.setViewportSize({ width, height });
    await expect(footer).toBeInViewport({ ratio: 0.99 });
    const positions = [];
    for (const label of ['卸载', '插件设置', '完成']) {
      const action = button(footer, label);
      await expect(action).toBeInViewport({ ratio: 0.99 });
      positions.push((await action.boundingBox())!.y);
    }
    expect(Math.max(...positions) - Math.min(...positions)).toBeLessThan(2);
    const top = (await footer.boundingBox())!.y;
    await panel.evaluate((el) => {
      for (const child of el.querySelectorAll('*'))
        if (getComputedStyle(child).overflowY === 'auto') child.scrollTop = child.scrollHeight;
    });
    await expect.poll(async () => (await footer.boundingBox())!.y).toBeCloseTo(top, 0);
  }
  await page.setViewportSize({ width: 320, height: 568 });
  await hold(page, 'plugin_enable');
  await panel.locator('[data-slot="switch-control"]').first().tap();
  await expect(button(footer, '完成')).toBeDisabled();
  await expect(footer.locator('svg.spin')).toHaveCount(0);
  await hold(page);
  const toast = page
    .locator('.islune-toast-region [data-slot="toast"]')
    .filter({ hasText: '插件已停用' });
  await expect(toast).toBeVisible();
  await expect(button(footer, '插件设置')).toBeDisabled();
  await expect(button(footer, '完成')).toBeEnabled();
  const size = (await toast.boundingBox())!;
  expect(size.width).toBeLessThan(200);
  expect(size.height).toBeLessThanOrEqual(40);
  expect(Math.abs(size.x + size.width / 2 - 160)).toBeLessThan(2);
});

test('only the active plugin toolbar icon is replaced during import and refresh', async ({
  page,
}) => {
  await start(page, 'install');
  await settings(page, 'plugins');
  const upload = button(page, '安装插件');
  const refresh = button(page, '刷新已安装插件');
  await expect(upload).toBeEnabled();
  const initial = await upload.boundingBox();
  for (const [command, active, idle] of [
    ['plugin_cached_list', refresh, upload],
    ['plugin_inspect', upload, refresh],
  ] as const) {
    await hold(page, command);
    await active.tap();
    await expect(active.locator('svg.spin')).toHaveCount(1);
    await expect(active.locator('svg')).toHaveCount(1);
    await expect(idle.locator('svg')).toHaveCount(1);
    await expect(idle.locator('svg.spin')).toHaveCount(0);
    expect((await upload.boundingBox())!.width).toBe(initial!.width);
    await hold(page);
    if (active === refresh) await expect(refresh).toBeEnabled();
  }
  await expect(page.getByRole('dialog', { name: '确认安装插件' })).toBeVisible();
  await expect(page.locator('#setting-package svg.spin')).toHaveCount(0);
});

test('the catalog can be searched, inspected and closed without pushing the settings list', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await start(page, 'install');
  await settings(page, 'plugins');
  const root = page.locator('html');
  await expect(root).not.toHaveAttribute('data-catalog-loads', /./);
  await button(page, '浏览').tap();
  const market = page.getByRole('dialog', { name: '插件市场' });
  const search = market.getByLabel('搜索插件', { exact: true });
  await search.fill('其他');
  await expect(market.getByText('没有匹配的目录插件')).toBeVisible();
  await search.fill('手机');
  await expect(market.getByText('手机记事')).toBeVisible();
  await hold(page, 'plugin_catalog_inspect');
  await button(market, '查看并安装').tap();
  await expect(button(market, '查看并安装').locator('svg.spin')).toHaveCount(1);
  await expect(button(market, '完成')).toBeDisabled();
  await hold(page);
  const review = page.getByRole('dialog', { name: '安装插件' });
  await expect(review).toBeVisible();
  await expect(review.locator('input:checked')).toHaveCount(2);
  await button(review, '取消').tap();
  await expect(search).toHaveValue('手机');
  await button(market, '刷新目录').tap();
  await expect(root).toHaveAttribute('data-catalog-loads', '2');
  await button(market, '查看并安装').tap();
  await expect(review.getByRole('switch', { name: '发送通知' })).toBeChecked();
  await review.locator('[data-slot="switch-control"]').last().tap();
  await button(review, '确认安装').tap();
  await expect(root).toHaveAttribute('data-catalog-grants', JSON.stringify(['storage.own']));
  await expect(review).toBeHidden();
  await button(market, '完成').tap();
  await expect(market).toBeHidden();
  await expect(button(page, '安装插件')).toBeVisible();
});

test('attachment scan explains protected files and updates the result only on confirmation', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await start(page, 'existing');
  await settings(page, 'data');
  const scan = button(page, '扫描遗留文件');
  await scan.tap();
  const dialog = page.getByRole('dialog', { name: '清理遗留附件' });
  await expect(dialog.getByText(/已保留 7 个.*4 份恢复快照/)).toBeVisible();
  await button(dialog, '取消').tap();
  await expect(page.locator('html')).toHaveAttribute('data-cleanup', 'scan ');
  await scan.tap();
  await button(dialog, '确认清理').tap();
  await expect(page.locator('html')).toHaveAttribute('data-cleanup', 'scan scan clean ');
  await expect(page.getByText(/上次清理 3 个文件/)).toBeVisible();
});

test('sync and backup interval controls share the line with the label even on narrow phones', async ({
  page,
}) => {
  await start(page, 'existing');
  await settings(page, 'sync');
  const controls = page.locator('.settings-detail:not([hidden]) .settings-interval-input');
  await expect(controls.first()).toBeVisible();
  for (const width of [320, 360, 430]) {
    await page.setViewportSize({ width, height: 640 });
    for (const control of await controls.all()) {
      const geometry = await control.evaluate((el) => {
        const label = el.previousElementSibling!.getBoundingClientRect();
        const box = el.getBoundingClientRect();
        return {
          inline: label.right <= box.left && box.bottom > label.top && box.top < label.bottom,
          contained: el.scrollWidth <= el.clientWidth + 1,
          input: el.querySelector('input')!.getBoundingClientRect().width,
        };
      });
      expect(geometry.inline && geometry.contained).toBe(true);
      expect(geometry.input).toBeGreaterThanOrEqual(44);
    }
  }
});

test('a long reminder scrolls within a compact toast in landscape', async ({ page }) => {
  await page.setViewportSize({ width: 568, height: 283 });
  await start(page, 'existing');
  await expect(button(page, '通知中心')).toBeVisible();
  await expect(page.locator('.startup-splash')).toHaveCount(0);
  await page.evaluate(() =>
    window.dispatchEvent(
      new CustomEvent('test-reminder', {
        detail: { title: '同步提醒', body: '这条通知中有很长的内容。'.repeat(60) + 'x'.repeat(84) },
      }),
    ),
  );
  const message = page
    .locator('.islune-toast-region [data-slot="toast"]')
    .filter({ hasText: '同步提醒' });
  await expect(message).toBeInViewport({ ratio: 0.99 });
  const box = (await message.boundingBox())!;
  expect(box.height).toBeLessThanOrEqual(90);
  expect(box.width).toBeLessThanOrEqual(328);
  const result = await message.locator('[data-slot="toast-content"]').evaluate((el) => {
    el.scrollTop = el.scrollHeight;
    return { horizontal: el.scrollWidth - el.clientWidth, vertical: el.scrollTop };
  });
  expect(result.horizontal).toBeLessThanOrEqual(1);
  expect(result.vertical).toBeGreaterThan(0);
});

test('developer diagnostics only copy local runtime information when explicitly requested', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (value: string) => {
          document.documentElement.dataset.copied = String(value);
        },
      },
    });
  });
  await start(page, 'existing');
  await settings(page, 'about');
  await button(page, '进入开发者选项').tap();
  const copy = button(page, '复制信息');
  await expect(copy).toBeDisabled();
  await expect(button(page, '预演开屏')).toBeVisible();
  await page.locator('#setting-developer [data-slot="switch-control"]').tap();
  const enable = page.getByRole('dialog', { name: '开启开发者模式？' });
  await button(enable, '开启').tap();
  await expect(copy).toBeEnabled();
  await expect(page.locator('html')).not.toHaveAttribute('data-copied', /./);
  await copy.tap();
  await expect(page.locator('html')).toHaveAttribute(
    'data-copied',
    'Islune v' +
      appVersion +
      ' · Android · Tauri 2\n' +
      (await page.evaluate(() => navigator.userAgent)),
  );
  await expect(page.getByText('已复制运行环境', { exact: true }).first()).toBeVisible();
});
