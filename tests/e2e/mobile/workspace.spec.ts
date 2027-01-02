import { expect, test, type Page } from '@playwright/test';
import { appVersion } from '../fixtures/about';
import { start } from './workspace-fixture';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const layout = (page: Page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem('layout') ?? '{}'));

test('the startup icon is centered before the application script loads', async ({ page }) => {
  await page.route(
    '**/src/main.tsx*',
    (route) => route.fulfill({ contentType: 'text/javascript', body: '' }),
    { times: 1 },
  );
  await page.goto('/');
  const icon = page.getByRole('img', { name: '正在打开 Islune' });
  await expect(icon).toBeVisible();
  await icon.evaluate((element) => (element as HTMLImageElement).decode());
  for (const viewport of [
    { width: 320, height: 600 },
    { width: 720, height: 360 },
  ]) {
    await page.setViewportSize(viewport);
    const box = (await icon.boundingBox())!;
    expect(box.x + box.width / 2).toBeCloseTo(viewport.width / 2, 0);
    expect(box.y + box.height / 2).toBeCloseTo(viewport.height / 2, 0);
  }
  await start(page);
  await expect(button(page, '设置')).toBeVisible();
  await expect(icon).toHaveCount(0);
});

test('the Android loading screen uses the cached color until the workspace unlocks', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await start(page, 'cold');
  await expect(page.locator('.startup-splash')).toHaveAttribute('data-phase', 'loading');
  await expect(page.locator('.startup-name')).toHaveText('Islune');
  await expect(page.locator('.startup-splash')).toHaveAttribute('aria-busy', 'true');
  const root = page.locator('html');
  await expect(root).toHaveCSS('background-color', 'rgb(24, 26, 31)');
  await expect(root).not.toHaveAttribute('data-system-bars');
  await page.evaluate(() => window.dispatchEvent(new Event('release-vault')));
  await expect(button(page, '设置')).toBeVisible();
  await expect(root).toHaveAttribute('data-system-bars', 'light');
  await expect(root).toHaveCSS('background-color', 'rgb(255, 255, 255)');
});

test('a delayed Android surface color cannot overwrite loaded preferences', async ({ page }) => {
  await start(page, 'late-bars');
  const root = page.locator('html');
  await expect(root).toHaveAttribute('data-system-bars', 'light');
  await page.evaluate(() => window.dispatchEvent(new Event('release-bars')));
  await expect(root).toHaveAttribute('data-delayed-bars', 'answered');
  await expect(root).toHaveAttribute('data-theme', 'light');
});

test('onboarding creates one local vault, supports offline setup and walks through the four mobile lessons', async ({
  page,
}) => {
  await start(page, 'new');
  await expect(page.locator('.setup-next')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-follow-system', 'true');
  for (const heading of ['选择语言', '选择外观', '接收提醒']) {
    await page.locator('.setup-next').click();
    await expect(page.getByRole('heading', { name: heading })).toBeVisible();
    if (heading === '选择外观') {
      for (const [label, scheme] of [
        ['深色', 'dark'],
        ['浅色', 'light'],
      ] as const) {
        await page.getByText(label, { exact: true }).click();
        await expect(page.locator('html')).toHaveAttribute('data-system-bars', scheme);
        await expect(page.locator('html')).toHaveAttribute('data-follow-system', 'false');
      }
    }
  }
  await button(page, '允许系统通知').click();
  await expect(button(page, '已允许系统通知')).toBeVisible();
  await page.locator('.setup-next').click();
  await expect(page.getByText('已有设备在同步？从原设备快速配置')).toBeVisible();
  await page.locator('.setup-next').click();
  await expect(page.locator('html')).toHaveAttribute('data-first-run', /theme/);
  await expect(page.getByRole('alert')).toContainText('当前离线');
  await button(page, '稍后安装').click();
  await button(page, '进入 Islune').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('布置你的主页');
  await dialog.getByText('添加日期牌').click();
  await expect(dialog.locator('[data-id=date]')).toBeVisible();
  for (const text of ['打开或切换应用', '搜索和查看提醒', '在其他设备上使用']) {
    await dialog.getByText('下一步').click();
    await expect(dialog).toContainText(text);
  }
  await dialog.getByText('完成').click();
  await expect(button(page, '编辑主页')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute(
    'data-preferences',
    /"onboarding.completed":true/,
  );
});

test('an interrupted first run resumes without initializing the vault again', async ({ page }) => {
  await start(page, 'resume');
  await expect(button(page, '稍后安装')).toBeVisible();
  await expect(page.locator('html')).not.toHaveAttribute('data-first-run');
  await button(page, '稍后安装').click();
  await button(page, '进入 Islune').click();
  await button(page, '跳过').click();
  await expect(button(page, '编辑主页')).toBeVisible();
});

test('refreshing plugin permissions renews the home widget session without resetting its grid', async ({
  page,
}) => {
  await start(page, 'widget');
  const root = page.locator('html');
  await expect(root).toHaveAttribute('data-ready', '1');
  await page.evaluate(() => window.dispatchEvent(new Event('refresh-plugins')));
  await expect(root).toHaveAttribute('data-ready', '2');
  const [before, after] = JSON.parse((await root.getAttribute('data-routes'))!);
  expect(before.target).toMatchObject({ kind: 'widget', widgetId: 'reading' });
  expect(after.target).toEqual(before.target);
  expect(after.session).not.toBe(before.session);
  await expect(root).toHaveAttribute('data-closed-session', before.session);
});

test('replacing a disabled plugin tile keeps its slot and the surrounding rows', async ({
  page,
}) => {
  const slot = { x: 0, y: 2, w: 4, h: 2 };
  const original = {
    gridVersion: 2,
    portrait: [
      { ...slot, y: 0, pluginId: 'system', widgetId: 'clock', instanceId: 'above', settings: {} },
      {
        ...slot,
        pluginId: 'org.example.old',
        widgetId: 'reading',
        instanceId: 'old',
        settings: { title: '我的阅读' },
      },
      { ...slot, y: 4, pluginId: 'system', widgetId: 'year', instanceId: 'below', settings: {} },
    ],
  };
  await page.addInitScript((seed) => {
    if (!localStorage.getItem('layout')) localStorage.setItem('layout', JSON.stringify(seed));
  }, original);
  await start(page, 'widget');
  await expect(button(page, '插件未启用，前往管理')).toBeVisible();
  await button(page, '编辑主页').click();
  await button(page, '配置我的阅读').click();
  await button(page, '替换组件').click();
  await page.getByText('插件组件', { exact: true }).click();
  await button(page, '最近阅读 4×2').click();
  await button(page, '完成').click();
  await expect(button(page, '编辑主页')).toBeVisible();
  const saved = (await layout(page)).portrait;
  expect(saved).toHaveLength(3);
  expect(saved).toEqual(
    expect.arrayContaining([
      expect.objectContaining(original.portrait[0]),
      expect.objectContaining(original.portrait[2]),
      expect.objectContaining({ ...slot, pluginId: 'org.example.test', widgetId: 'reading' }),
    ]),
  );
  await page.reload();
  await expect(button(page, '最近阅读')).toBeVisible();
  await expect(button(page, '插件未启用，前往管理')).toHaveCount(0);
});

test('opening a reminder preserves an unfinished home edit, including its undo history', async ({
  page,
}) => {
  await start(page);
  await button(page, '编辑主页').click();
  await button(page, '配置界面主题').click();
  await button(page, '移除组件').click();
  const theme = page.locator('.mobile-grid [data-id=theme]');
  await expect(theme).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event('open-inbox')));
  const inbox = page.getByRole('dialog', { name: '通知中心' });
  await expect(inbox).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(inbox).toHaveCount(0);
  await expect(theme).toHaveCount(0);
  await button(page, '撤销').click();
  await expect(theme).toBeVisible();
  expect(await layout(page)).toEqual({});
});

test('rotating with widget settings open applies the edit to its original layout', async ({
  page,
}) => {
  await start(page);
  await button(page, '编辑主页').click();
  await button(page, '配置界面主题').click();
  await expect(button(page, '移除组件')).toBeVisible();
  await page.setViewportSize({ width: 844, height: 390 });
  await button(page, '移除组件').click();
  await expect(page.getByText(/当前编辑横屏布局/)).toBeVisible();
  await button(page, '完成').click();
  await expect(button(page, '编辑主页')).toBeVisible();
  const saved = await layout(page);
  expect(saved.portrait).toHaveLength(7);
  expect(saved.landscape).toBeUndefined();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('.mobile-grid [data-id=theme]')).toHaveCount(0);
});

test('the compact database tile keeps the size and usage ring on the same line', async ({
  page,
}) => {
  await page.setViewportSize({ width: 512, height: 330 });
  await start(page);
  const tile = page.locator('.mobile-grid [data-id=database]');
  await expect(tile.locator('.size-number')).toHaveText('983.04 MB');
  await tile.scrollIntoViewIfNeeded();
  const reading = await tile.locator('.storage-reading').evaluate((row) => {
    const number = row.querySelector('.size-number')!.getBoundingClientRect();
    const ring = row.querySelector('.storage-ring')!.getBoundingClientRect();
    const track = row.parentElement!.querySelector('.storage-track')!.getBoundingClientRect();
    return {
      left: number.left - track.left,
      right: track.right - ring.right,
      gap: ring.left - number.right,
    };
  });
  expect(reading.left).toBeGreaterThanOrEqual(-1);
  expect(reading.right).toBeGreaterThanOrEqual(-1);
  expect(reading.gap).toBeGreaterThan(0);
});

test('the home theme control keeps every option and its selection inside a compact tile', async ({
  page,
}) => {
  await start(page);
  const tile = page.locator('.mobile-grid [data-id=theme]');
  const group = tile.getByRole('group', { name: '界面主题' });
  for (const [width, height] of [
    [320, 640],
    [512, 320],
    [844, 390],
  ]) {
    await page.setViewportSize({ width, height });
    await expect(group).toBeVisible();
    await group.scrollIntoViewIfNeeded();
    for (const name of ['深色', '跟随系统', '浅色']) {
      const option = group.getByRole('button', { name, exact: true });
      await option.tap();
      await expect(option).toHaveAttribute('aria-pressed', 'true');
      const position = await group.evaluate((el) => {
        const card = el.closest('.tile-content')!.getBoundingClientRect();
        const row = el.getBoundingClientRect();
        const selected = el.querySelector('[aria-pressed=true]')!.getBoundingClientRect();
        const highlight = getComputedStyle(el, '::before');
        const offset = new DOMMatrixReadOnly(highlight.transform).m41;
        const center =
          row.left + parseFloat(highlight.left) + offset + parseFloat(highlight.width) / 2;
        return {
          fits:
            row.left >= card.left &&
            row.right <= card.right &&
            row.top >=
              el.parentElement!.querySelector('.theme-current')!.getBoundingClientRect().bottom,
          distance: Math.abs(center - (selected.left + selected.width / 2)),
        };
      });
      expect(position.fits).toBe(true);
      expect(position.distance).toBeLessThan(1);
    }
  }
});

test('changing the landscape layout leaves the portrait layout intact after a reload', async ({
  page,
}) => {
  await start(page);
  const tile = page.locator('.mobile-grid [data-id=theme]');
  await expect(tile).toBeVisible();
  await button(page, '编辑主页').click();
  await button(page, '完成').click();
  await expect(button(page, '编辑主页')).toBeVisible();
  const saved = await layout(page);
  expect(saved.gridVersion).toBe(2);
  expect(saved.portrait).toHaveLength(8);
  expect(saved.landscape).toBeUndefined();
  await page.setViewportSize({ width: 844, height: 390 });
  await button(page, '编辑主页').click();
  await expect(page.getByText(/当前编辑横屏布局/)).toBeVisible();
  await button(page, '配置界面主题').click();
  await button(page, '移除组件').click();
  await expect(tile).toHaveCount(0);
  await button(page, '撤销').click();
  await expect(tile).toBeVisible();
  await button(page, '重做').click();
  await expect(tile).toHaveCount(0);
  await button(page, '完成').click();
  await expect(button(page, '编辑主页')).toBeVisible();
  const next = await layout(page);
  expect(next.portrait).toEqual(saved.portrait);
  expect(next.landscape).toHaveLength(7);
  expect(next.board).toBeUndefined();
  await page.reload();
  await expect(button(page, '编辑主页')).toBeVisible();
  await expect(tile).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(tile).toBeVisible();
});

test('search hides desktop-only contributions and opens the selected page with a fresh session', async ({
  page,
}) => {
  await start(page);
  await button(page, '全局搜索').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).not.toContainText('桌面专用');
  await dialog.getByRole('button', { name: '阅读' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-routes', /"pageId":"reader"/);
  const routes = JSON.parse((await page.locator('html').getAttribute('data-routes'))!);
  expect(routes).toHaveLength(1);
  expect(routes[0]).toMatchObject({
    id: 'org.example.test',
    target: { kind: 'page', pageId: 'reader' },
  });
  expect(routes[0].session).toMatch(/^[0-9a-f-]{36}$/);
});

test('phone settings search focuses a matching panel and omits desktop-only actions', async ({
  page,
}) => {
  await start(page);
  await page.setViewportSize({ width: 360, height: 670 });
  await button(page, '设置').click();
  const field = page.getByRole('searchbox', { name: '搜索设置' });
  await field.fill('托盘');
  await expect(page.getByText('没有找到相关设置')).toBeVisible();
  await field.fill('截图');
  await page
    .getByRole('navigation', { name: '设置搜索结果' })
    .getByRole('button', { name: /防截屏/ })
    .click();
  const hit = page.locator('#setting-capture');
  await expect(hit).toHaveAttribute('data-search-hit', '');
  await expect(hit).toBeInViewport();
  await expect(page.getByText('本地数据库加密', { exact: true })).toBeVisible();
  await button(page, '返回设置').click();
  await expect(field).toHaveValue('');
  await field.fill('扫码');
  await page
    .getByRole('navigation', { name: '设置搜索结果' })
    .getByRole('button', { name: /克隆同步配置/ })
    .click();
  const clone = page.locator('#setting-sync-clone');
  await expect(clone).toHaveAttribute('data-search-hit', '');
  await expect(clone).toBeInViewport();
  await expect(page.locator('#setting-sync-now')).not.toContainText('T08:15:19.678923');
  await expect(page.locator('#setting-sync-now')).toContainText('2026');
  await button(page, '开始克隆').click();
  await expect(page.getByText('我是新设备')).toBeVisible();
});

test('a narrow phone can edit a custom theme color while the keyboard reduces the viewport', async ({
  page,
}) => {
  await start(page);
  await page.setViewportSize({ width: 320, height: 568 });
  await button(page, '设置').click();
  await page.locator('[data-settings-row="appearance"]').click();
  const select = page.locator('#setting-accent-color .select__trigger');
  await select.click();
  await page.getByRole('option', { name: '自定义颜色' }).click();
  const picker = page.getByRole('dialog', { name: '自定义主题色' });
  const hex = picker.getByRole('textbox', { name: '十六进制颜色' });
  const apply = picker.getByRole('button', { name: '应用颜色' });
  await expect(picker).toBeVisible();
  await expect(apply).toBeInViewport({ ratio: 1 });
  await hex.fill('#654321');
  await picker.getByRole('button', { name: '取消' }).tap();
  await expect(picker).toHaveCount(0);
  await expect(select).toContainText('蓝色');
  await select.tap();
  await page.getByRole('option', { name: '自定义颜色' }).tap();
  await expect(hex).toHaveValue(/#086ad8/i);
  await hex.focus();
  await page.setViewportSize({ width: 320, height: 306 });
  await hex.fill('#604090');
  await expect(hex).toBeInViewport();
  await expect(apply).toBeInViewport({ ratio: 0.99 });
  await apply.tap();
  await page.setViewportSize({ width: 320, height: 568 });
  await expect(select).toContainText('自定义颜色');
  await button(page, '编辑自定义颜色').tap();
  await expect(hex).toHaveValue(/#604090/i);
  await page.keyboard.press('Escape');
  await expect(picker).toHaveCount(0);
  await expect(page.locator('html')).toHaveAttribute('data-preferences', /604090/);
  await expect(page.locator('.mobile-dock [aria-current="page"]')).toHaveCSS(
    'color',
    'rgb(96, 64, 144)',
  );
  await button(page, '应用').tap();
  await expect(button(page, '应用，阅读')).toHaveAttribute('aria-current', 'page');
  const root = page.locator('html');
  await expect(root).toHaveAttribute('data-ready', '1');
  expect(JSON.parse((await root.getAttribute('data-plugin-theme'))!)).toMatchObject({
    accent: '#604090',
    foreground: '#fff',
    coloredAccent: true,
  });
});

test('hiding home preserves the grid and keeps search, capture and the inbox in the dock', async ({
  page,
}) => {
  await start(page, 'tools');
  await button(page, '编辑主页').click();
  await button(page, '配置界面主题').click();
  await button(page, '移除组件').click();
  await button(page, '完成').click();
  await expect(button(page, '编辑主页')).toBeVisible();
  const before = await layout(page);
  expect(before.portrait).toHaveLength(7);
  await page.setViewportSize({ width: 320, height: 598 });
  await button(page, '设置').click();
  await page.locator('[data-settings-row="home-navigation"]').click();
  const toggle = page.locator('#setting-remove-home [data-slot="switch-control"]');
  await toggle.tap();
  await expect(page.locator('html')).toHaveAttribute('data-preferences', /"removeHome":true/);
  await expect(button(page, '主页')).toHaveCount(0);
  await expect(page.locator('.mobile-dashboard')).toHaveCount(0);
  const search = button(page, '搜索');
  await search.click();
  const field = page.getByRole('searchbox', { name: '搜索内容与命令' });
  await expect(field).toBeVisible();
  await expect(field).not.toBeFocused();
  await expect(page.getByRole('button', { name: /新建阅读记录/ })).toBeVisible();
  await button(page, '快速新建').click();
  await expect(page.getByRole('textbox', { name: '收集内容' })).toBeVisible();
  await button(page, '取消').click();
  await search.click();
  await button(page, '通知中心').click();
  await expect(page.getByRole('dialog', { name: '通知中心' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await toggle.tap();
  await button(page, '主页').click();
  await expect(button(page, '编辑主页')).toBeVisible();
  await expect(page.locator('.mobile-grid [data-id=theme]')).toHaveCount(0);
  expect(await layout(page)).toEqual(before);
});

test('hidden home starts in apps without loading widgets or losing notification links', async ({
  page,
}) => {
  await start(page, 'no-home');
  const root = page.locator('html');
  await expect(button(page, '应用，阅读')).toHaveAttribute('aria-current', 'page');
  await expect(root).toHaveAttribute('data-ready', '1');
  await expect(root).not.toHaveAttribute('data-dashboard-loads');
  await page.evaluate(() => window.dispatchEvent(new Event('open-inbox')));
  await expect(page.getByRole('dialog', { name: '通知中心' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(button(page, '应用，阅读')).toHaveAttribute('aria-current', 'page');
  await expect(root).not.toHaveAttribute('data-dashboard-loads');
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent('mobile-shell-back', { cancelable: true })),
  );
  await expect(root).toHaveAttribute('data-finished', 'true');
});

test('a delayed startup preference cannot mount a plugin before the selected settings page', async ({
  page,
}) => {
  await start(page, 'start-in-settings');
  const root = page.locator('html');
  await expect(root).toHaveAttribute('data-inventory-loaded', 'true');
  await expect(root).toHaveAttribute('data-landing-pending', 'true');
  await expect(root).not.toHaveAttribute('data-dashboard-loads');
  await page.evaluate(() => window.dispatchEvent(new Event('release-landing')));
  await expect(button(page, '设置')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('[data-settings-row="general"]')).toBeVisible();
  await expect(root).not.toHaveAttribute('data-routes');
  await expect(root).not.toHaveAttribute('data-preferences', /"ui.mobileNavigation":""/);
  await button(page, '应用，阅读').click();
  await expect(root).toHaveAttribute('data-ready', '1');
});

test('reset explains the impact and only opens Android app information on confirmation', async ({
  page,
}) => {
  await start(page);
  await page.setViewportSize({ width: 320, height: 568 });
  await button(page, '设置').click();
  await page.locator('[data-settings-row="data"]').click();
  const root = page.locator('html');
  const reset = button(page, '重置数据');
  await reset.click();
  await expect(page.getByText(/仅打开设置不会删除内容/)).toBeVisible();
  await button(page, '取消').click();
  await expect(root).not.toHaveAttribute('data-app-settings');
  await reset.click();
  await button(page, '打开应用信息').click();
  await expect(root).toHaveAttribute('data-app-settings', '1');
  await expect(reset).toBeEnabled();
});

test('mobile settings search indexes shared providers, licenses and notification schedules', async ({
  page,
}) => {
  await start(page);
  await page.setViewportSize({ width: 320, height: 568 });
  await button(page, '设置').click();
  const term = page.getByRole('searchbox', { name: '搜索设置' });
  for (const [query, label] of [
    ['Cloudflare', '存储源设置'],
    ['自动勿扰', '按时段开启'],
    ['华为', '界面字体'],
  ]) {
    await term.fill(query);
    await expect(page.getByText(label, { exact: true })).toBeVisible();
  }
  await term.fill('HeroUI');
  await page.getByText('使用的项目', { exact: true }).click();
  await expect(page.locator('#setting-about-dependencies')).toHaveAttribute('data-search-hit', '');
  const root = page.locator('html');
  await expect(root).not.toHaveAttribute('data-external-url');
  const list = page.getByRole('region', { name: '使用的项目' });
  await list.getByRole('link', { name: /HeroUI/ }).click();
  await expect(root).toHaveAttribute('data-external-url', 'https://github.com/heroui-inc/heroui');
  expect(await list.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
});

test('Android updates respect the channel, cancellation and verification before export', async ({
  page,
}) => {
  await start(page);
  await page.setViewportSize({ width: 320, height: 636 });
  const root = page.locator('html');
  await button(page, '设置').click();
  await page.locator('[data-settings-row="update"]').click();
  const latest = button(page, '检查更新');
  await expect(page.getByText('当前版本 v' + appVersion)).toBeVisible();
  await expect(page.getByText('发布版会单独安装，无法覆盖此版本。')).toBeVisible();
  await expect(latest).toBeEnabled();
  await expect(root).toHaveAttribute('data-update-checks', '1');
  await expect(root).toHaveAttribute('data-update-channel', 'stable');
  await expect(root).not.toHaveAttribute('data-downloads');
  await expect(page.getByRole('switch', { name: '启动时检查更新' })).toBeChecked();
  await latest.click();
  await expect(page.getByText('当前通道没有适用于此设备的新版本。')).toBeVisible();
  await expect(root).toHaveAttribute('data-update-channel', 'stable');
  await page.locator('#setting-update-channel .select__trigger').click();
  await page.getByRole('option', { name: '正式版+beta版' }).click();
  await expect(root).toHaveAttribute('data-preferences', /"includeBeta":true/);
  await latest.click();
  await expect(root).toHaveAttribute('data-update-channel', 'beta');
  await expect(page.getByText('笔记图片导出')).toBeVisible();
  const download = button(page, '下载安装包');
  const save = button(page, '保存安装包');
  await download.click();
  await expect(page.getByRole('progressbar', { name: '安装包下载进度' })).toHaveAttribute(
    'aria-valuenow',
    '42',
  );
  await button(page, '取消下载').click();
  await expect(save).toHaveCount(0);
  await download.click();
  await expect(page.getByRole('alert')).toContainText('软件更新签名校验失败');
  await expect(save).toHaveCount(0);
  await expect(root).not.toHaveAttribute('data-exports');
  await download.click();
  await expect(save).toBeEnabled();
  await expect(page.getByText('软件更新签名校验失败')).toHaveCount(0);
  const body = page.locator('.settings-detail .settings-page');
  expect(await body.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await save.click();
  await expect(root).toHaveAttribute('data-exports', '1');
  await expect(save).toBeEnabled();
  await save.click();
  await expect(root).toHaveAttribute('data-exports', '2');
  await expect(page.getByRole('alert')).toContainText('安装包已失效，请重新下载');
  await expect(save).toHaveCount(0);
  await download.click();
  await expect(save).toBeEnabled();
  await expect(page.getByText('安装包已失效，请重新下载')).toHaveCount(0);
  await save.click();
  await expect(root).toHaveAttribute('data-exports', '3');
  await expect(download).toBeEnabled();
  await expect(root).toHaveAttribute('data-downloads', '4');
  await page.locator('#setting-update-channel .select__trigger').click();
  await page.getByRole('option', { name: '仅正式版' }).click();
  await expect(download).toHaveCount(0);
  await expect(root).toHaveAttribute('data-update-checks', '3');
});

test('a saved opt-out survives relaunch and still allows a manual update check', async ({
  page,
}) => {
  await start(page);
  const root = page.locator('html');
  await expect(root).toHaveAttribute('data-update-checks', '1');
  const showUpdates = async () => {
    await button(page, '设置').tap();
    await page.locator('[data-settings-row="update"]').tap();
    await expect(button(page, '检查更新')).toBeEnabled();
  };
  await showUpdates();
  const auto = page.getByRole('switch', { name: '启动时检查更新' });
  await expect(auto).toBeChecked();
  await page.locator('#setting-update-startup [data-slot="switch-control"]').tap();
  await expect(auto).not.toBeChecked();
  await expect(root).toHaveAttribute('data-preferences', /"onStart":false/);
  await page.reload();
  await showUpdates();
  await expect(auto).not.toBeChecked();
  await expect(root).not.toHaveAttribute('data-update-checks');
  await button(page, '检查更新').tap();
  await expect(root).toHaveAttribute('data-update-checks', '1');
  await expect(root).not.toHaveAttribute('data-downloads');
});

test('startup checks the saved Android update channel without downloading an APK', async ({
  page,
}) => {
  await start(page, 'updates');
  const root = page.locator('html');
  await expect(root).toHaveAttribute('data-update-checks', '1');
  await expect(root).toHaveAttribute('data-update-channel', 'beta');
  await button(page, '设置').click();
  await page.locator('[data-settings-row="update"]').click();
  await expect(page.getByText('笔记图片导出')).toBeVisible();
  await expect(page.getByText('发布版会单独安装，无法覆盖此版本。')).toHaveCount(0);
  await expect(root).not.toHaveAttribute('data-downloads');
  await expect(root).toHaveAttribute('data-update-checks', '1');
});

test('shared storage and key links scroll to the matching phone settings', async ({ page }) => {
  await start(page);
  await page.setViewportSize({ width: 360, height: 570 });
  await page.locator('[data-id="database"]').getByRole('button').click();
  const usage = page.locator('#setting-database-usage');
  await expect(usage).toHaveAttribute('data-search-hit', '');
  await expect(usage).toBeInViewport();
  await button(page, '返回设置').click();
  await page.locator('[data-settings-row="sync"]').click();
  const backup = page.locator('#setting-cloud-key-backup');
  const setup = backup.getByRole('link', { name: '去设置保护口令', exact: true });
  await expect(backup.locator('p > a:last-child')).toHaveText('去设置保护口令');
  await expect(backup.getByRole('switch', { name: '云端秘钥备份' })).toBeDisabled();
  for (const width of [320, 360, 412]) {
    await page.setViewportSize({ width, height: 570 });
    const inline = await setup.evaluate((link) => {
      const text = link.parentElement!.getBoundingClientRect();
      const target = link.getBoundingClientRect();
      const controls = link
        .closest('.setting-row')!
        .querySelector('.key-protection-control')!
        .getBoundingClientRect();
      return (
        text.right <= controls.left &&
        target.left >= text.left - 1 &&
        target.right <= text.right + 1 &&
        target.bottom <= text.bottom + 1
      );
    });
    expect(inline).toBe(true);
  }
  await setup.tap();
  const passphrase = page.locator('#setting-protection-passphrase');
  await expect(passphrase).toHaveAttribute('data-search-hit', '');
  await expect(passphrase).toBeInViewport();
  await button(page, '返回设置').click();
  await page.locator('[data-settings-row="privacy"]').click();
  await expect(passphrase).toBeVisible();
  await expect(passphrase).not.toHaveAttribute('data-search-hit', '');
});

test('plugins without a web page can open and save shared settings from search and management', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 624 });
  await start(page, 'options');
  await button(page, '全局搜索').click();
  await page.getByRole('searchbox', { name: '搜索内容与命令' }).fill('离线读物设置');
  await button(page, '离线读物设置').click();
  const panel = page.getByRole('dialog', { name: '离线读物设置' });
  const field = panel.getByRole('textbox', { name: '默认分组名称' });
  await expect(field).toHaveValue('每日阅读');
  await expect(panel.getByText('本周已阅读三篇')).toBeVisible();
  await expect(panel.getByText('阅读统计', { exact: true })).toHaveCount(1);
  const count = panel.getByRole('textbox', { name: '每天阅读篇数' });
  await expect(count).toHaveValue('3');
  for (const action of ['增加', '减少']) {
    const step = panel.getByRole('button', { name: action + '每天阅读篇数' });
    const area = (await step.boundingBox())!;
    expect(Math.min(area.width, area.height)).toBeGreaterThanOrEqual(44);
    await step.tap();
    await expect(count).toHaveValue(action === '增加' ? '4' : '3');
  }
  await field.fill('周末清单');
  const body = panel.locator('.islune-sheet-body');
  expect(await body.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await page.setViewportSize({ width: 320, height: 316 });
  const save = panel.getByRole('button', { name: '保存', exact: true });
  await expect(save).toBeInViewport();
  await save.click();
  await expect(page.locator('html')).toHaveAttribute('data-plugin-options', /周末清单/);
  await panel.getByRole('button', { name: '关闭', exact: true }).click();
  await page.setViewportSize({ width: 710, height: 345 });
  await button(page, '设置').click();
  await page.locator('[data-settings-row="plugins"]').click();
  await button(page, '管理离线读物').click();
  await button(page, '插件设置').click();
  await expect(field).toHaveValue('周末清单');
  await page.keyboard.press('Escape');
  await expect(panel).not.toBeVisible();
  await expect(button(page, '管理离线读物')).toBeVisible();
});

test('a repeated catalog check error does not flood the inbox on restart or hide manual results', async ({
  page,
}) => {
  await start(page, 'catalog-error');
  const count = () =>
    page.evaluate(() => JSON.parse(localStorage.getItem('catalogNotices') ?? '[]').length);
  await expect.poll(count).toBe(1);
  await page.reload();
  const root = page.locator('html');
  await expect(root).toHaveAttribute('data-history-checked', 'true');
  await button(page, '设置').click();
  await page.locator('[data-settings-row="plugins"]').click();
  await button(page, '检查更新').click();
  await expect(root).toHaveAttribute('data-manual-error', '发布页暂时不可用');
  expect(await count()).toBe(1);

  await page.evaluate(() => localStorage.setItem('catalogFailure', '清单版本不兼容'));
  await page.reload();
  await expect.poll(count).toBe(2);
  await page.evaluate(() => {
    const history = JSON.parse(localStorage.getItem('catalogNotices')!);
    history[1].createdAt = new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString();
    localStorage.setItem('catalogNotices', JSON.stringify(history));
  });
  await page.reload();
  await expect.poll(count).toBe(3);
});

test('local plugin review keeps the selected file and permissions until installation or dismissal', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 600 });
  await start(page, 'cache');
  await button(page, '设置').click();
  await page.locator('[data-settings-row="plugins"]').click();
  const root = page.locator('html');
  const choose = button(page, '安装插件');
  await choose.click();
  await expect(root).toHaveAttribute('data-cancelled', 'staged-1');
  await page.locator('#setting-third-party-plugins [data-slot="switch-control"]').tap();
  await expect(page.getByRole('switch', { name: '允许安装本地插件包' })).toBeChecked();
  await choose.click();
  const review = page.getByRole('dialog', { name: '确认更新插件' });
  await expect(review.getByText('org.example.offline', { exact: true })).toBeVisible();
  await expect(review.getByText('v1.2.3 → v1.3.0 · Android Lab')).toBeVisible();
  await expect(review.getByText('未签名的本地包')).toBeVisible();
  const confirm = review.getByRole('button', { name: '更新', exact: true });
  for (const control of [confirm, review.getByRole('button', { name: '关闭' })]) {
    const box = (await control.boundingBox())!;
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
  }
  await expect(confirm).toBeDisabled();
  await expect(review.getByRole('switch', { name: '保存自身数据' })).toBeChecked();
  const rows = review.locator('.setting-row:has(> .islune-switch)');
  expect(await rows.count()).toBeGreaterThanOrEqual(3);
  for (const row of await rows.all()) {
    const inline = await row.evaluate((element) => {
      const label = element.firstElementChild!.getBoundingClientRect();
      const control = element.lastElementChild!.getBoundingClientRect();
      return (
        label.right <= control.left &&
        control.top < label.bottom &&
        control.bottom > label.top &&
        element.scrollWidth <= element.clientWidth + 1
      );
    });
    expect(inline).toBe(true);
  }
  await expect(review.getByRole('switch', { name: '发送通知' })).not.toBeChecked();
  await review.locator('summary').tap();
  await expect(review.getByText('SHA-256 ' + 'ab'.repeat(32))).toBeVisible();
  await expect(review.locator('summary')).toHaveCSS('min-height', '44px');
  expect(
    await review.locator('.dialog-body').evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1);
  expect(await review.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  const permission = review.getByRole('switch', { name: '确认安装未签名插件' });
  await review.locator('[data-slot="switch-control"]').last().tap();
  await expect(permission).toBeChecked();
  await confirm.click();
  const prompt = page.getByRole('dialog', { name: '验证隐私密码' });
  await prompt.getByRole('button', { name: '关闭' }).click();
  await expect(permission).toBeChecked();
  await expect(root).toHaveAttribute('data-cancelled', 'staged-1');
  await confirm.click();
  await prompt.locator('input[aria-label="验证隐私密码"]').fill('123456');
  await expect(review).toBeHidden();
  await expect(root).toHaveAttribute('data-inspections', '2');
  await expect(root).toHaveAttribute(
    'data-install',
    JSON.stringify({ id: 'staged-2', permissions: ['storage.own'], allowUnsigned: true }),
  );
  await choose.click();
  await expect(permission).not.toBeChecked();
  await review.getByRole('button', { name: '取消', exact: true }).click();
  await expect(root).toHaveAttribute('data-cancelled', 'staged-3');
});

test('offline plugin restoration checks device, local installation and the privacy password', async ({
  page,
}) => {
  await start(page, 'cache');
  await page.setViewportSize({ width: 320, height: 640 });
  await button(page, '设置').click();
  await page.locator('[data-settings-row="plugins"]').click();
  const search = page.getByRole('searchbox');
  await search.fill('android lab');
  await expect(button(page, '管理甲')).toHaveCount(0);
  await button(page, '管理离线读物').click();
  await button(page, '卸载').click();
  const keep = page.getByRole('checkbox', { name: '保留插件数据和设置' });
  await expect(keep).toBeChecked();
  await page.getByText('保留插件数据和设置', { exact: true }).click();
  await expect(button(page, '卸载并清除数据')).toBeVisible();
  const unchecked = page.getByRole('dialog').locator('[data-slot="checkbox-control"]');
  await expect(unchecked).toHaveCSS('border-top-width', '1px');
  await expect(unchecked).toHaveCSS('width', '20px');
  await button(page, '取消').click();
  await button(page, '卸载').click();
  await expect(keep).toBeChecked();
  await button(page, '确认卸载').click();
  const root = page.locator('html');
  await expect(root).toHaveAttribute('data-uninstall', /"purge":false/);
  const restore = button(page, '离线重装离线读物');
  await expect(restore).toBeDisabled();
  await expect(
    page.getByText('请先开启「允许安装本地插件包」', { exact: true }).first(),
  ).toBeVisible();
  await expect(button(page, '离线重装桌面缓存')).toHaveCount(0);
  const permission = page.getByRole('switch', { name: '允许安装本地插件包' });
  await expect(permission).not.toBeChecked();
  await page.locator('#setting-third-party-plugins [data-slot="switch-control"]').tap();
  await expect(permission).toBeChecked();
  await restore.click();
  const input = page.locator('input[aria-label="验证隐私密码"]');
  await expect(input).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: '关闭' }).click();
  await expect(root).not.toHaveAttribute('data-restored');
  await restore.click();
  await input.fill('123456');
  await expect(root).toHaveAttribute('data-restored', 'org.example.offline');
  await expect(restore).toHaveCount(0);
  await expect(button(page, '管理离线读物')).toBeEnabled();
  await expect(search).toHaveValue('');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('clearing plugin data requires an explicit choice and a separate confirmation', async ({
  page,
}) => {
  await start(page, 'cache');
  await button(page, '设置').click();
  await page.locator('[data-settings-row="plugins"]').click();
  await button(page, '管理离线读物').click();
  await button(page, '卸载').click();
  await page.getByText('保留插件数据和设置', { exact: true }).click();
  await expect(page.getByText(/云端文件和已有备份会保留/)).toBeVisible();
  await expect(page.locator('html')).not.toHaveAttribute('data-uninstall');
  await button(page, '卸载并清除数据').click();
  await expect(page.locator('html')).toHaveAttribute('data-uninstall', /"purge":true/);
  await expect(button(page, '离线重装离线读物')).toBeDisabled();
});

for (const cache of [true, false]) {
  test(`a resource link opens its mobile provider and Back restores the source note (cache ${cache ? 'on' : 'off'})`, async ({
    page,
  }) => {
    await start(page, 'links');
    if (!cache) {
      await button(page, '设置').tap();
      await button(page, '通用').tap();
      await page.locator('#setting-retain-plugin-pages [data-slot="switch-control"]').tap();
      await expect(page.getByRole('switch', { name: '插件页面缓存' })).not.toBeChecked();
      await button(page, '主页').tap();
    }
    await button(page, '全局搜索').click();
    await page.getByRole('dialog').getByRole('button', { name: '阅读', exact: true }).click();
    const host = page.locator('html');
    await expect(host).toHaveAttribute('data-routes', /org.example.test/);
    await page.evaluate(() => {
      const follow = (detail: string) =>
        window.dispatchEvent(new CustomEvent('follow', { detail }));
      follow('/reader?id=original');
      follow('/settings?section=privacy');
      follow('/plugin/org.example.desktop/desktop');
      follow('/plugin/org.example.linked/reader?id=linked%20record#part');
    });
    await expect(host).toHaveAttribute('data-routes', /linked%20record/);
    const frames = page.locator('.mobile-plugin-frame[aria-busy=false]');
    await expect(frames).toHaveCount(cache ? 2 : 1);
    await expect(frames.filter({ visible: true })).toHaveCount(1);
    const visits = JSON.parse((await host.getAttribute('data-routes'))!);
    expect(visits).toMatchObject([
      { id: 'org.example.test' },
      { id: 'org.example.linked', target: { route: '/reader?id=linked%20record#part' } },
    ]);
    if (cache) {
      await expect(host).toHaveAttribute('data-parked', visits[0].session);
      await expect(host).toHaveAttribute('data-resumed', visits[1].session);
    }
    await page.evaluate(() =>
      window.dispatchEvent(new CustomEvent('mobile-shell-back', { cancelable: true })),
    );
    if (cache) {
      await expect(host).toHaveAttribute('data-resumed', visits[0].session);
      await expect(host).toHaveAttribute('data-parked', visits[1].session);
      await expect(host).not.toHaveAttribute('data-closed-session');
      expect(JSON.parse((await host.getAttribute('data-routes'))!)).toEqual(visits);
    } else {
      await expect(host).toHaveAttribute('data-routes', /id=original/);
      expect(JSON.parse((await host.getAttribute('data-routes'))!)).toMatchObject([
        ...visits,
        { id: 'org.example.test', target: { route: '/reader?id=original' } },
      ]);
    }
    await expect(frames.filter({ visible: true })).toHaveCount(1);
  });
}

test('successive Android shares wait in order for review while another dialog is open', async ({
  page,
}) => {
  await start(page, 'tools');
  await button(page, '全局搜索').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.evaluate(() => {
    for (const detail of ['第一段文字', '第二段文字', '第三段文字'])
      window.dispatchEvent(new CustomEvent('share-text', { detail }));
  });
  await page.keyboard.press('Escape');
  const dialog = page.getByRole('dialog', { name: '快速收集' });
  const text = dialog.getByRole('textbox', { name: '收集内容' });
  await expect(text).toHaveValue('第一段文字');
  await expect(dialog.getByText('第二段文字')).toBeVisible();
  await button(page, '忽略').click();
  await expect(dialog.getByText('第三段文字')).toBeVisible();
  await expect(button(page, '保存')).toBeDisabled();
  await button(page, '添加到草稿').click();
  await expect(text).toHaveValue('第一段文字\n第三段文字');
  await expect(button(page, '保存')).toBeEnabled();
  await expect(page.locator('html')).not.toHaveAttribute('data-captured');
});

test('a burst of shares warns about overflow without discarding earlier text', async ({ page }) => {
  await start(page, 'tools');
  await page.evaluate(() => {
    for (let i = 0; i < 10; i++)
      window.dispatchEvent(new CustomEvent('share-text', { detail: '段落' + i }));
  });
  const dialog = page.getByRole('dialog', { name: '快速收集' });
  const text = dialog.getByRole('textbox', { name: '收集内容' });
  await expect(text).toHaveValue('段落0');
  for (let i = 1; i < 8; i++) {
    await expect(dialog.getByText('段落' + i, { exact: true })).toBeVisible();
    await button(page, '忽略').click();
  }
  await expect(dialog.getByRole('alert')).toContainText('后续内容未接收');
  await expect(text).toHaveValue('段落0');
  await expect(button(page, '保存')).toBeEnabled();
});

test('shared text cannot overwrite or save a draft without review', async ({ page }) => {
  await start(page, 'tools');
  await page.setViewportSize({ width: 320, height: 568 });
  await expect(button(page, '快速收集')).toHaveCount(0);
  await button(page, '全局搜索').click();
  await button(page, '快速新建').click();
  const dialog = page.getByRole('dialog');
  const field = dialog.getByRole('textbox', { name: '收集内容' });
  await field.fill('保留这段草稿');
  await button(page, '取消').click();
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent('share-text', { detail: '从系统分享的内容' })),
  );
  await expect(field).toHaveValue('保留这段草稿');
  await expect(button(page, '保存')).toBeDisabled();
  await expect(page.locator('html')).not.toHaveAttribute('data-captured');
  await button(page, '添加到草稿').click();
  await expect(field).toHaveValue('保留这段草稿\n从系统分享的内容');
  await page.setViewportSize({ width: 320, height: 340 });
  await expect(button(page, '保存')).toBeInViewport();
  await button(page, '保存').click();
  await expect(page.locator('html')).toHaveAttribute(
    'data-captured',
    JSON.stringify({ target: 'org.example.test', content: '保留这段草稿\n从系统分享的内容' }),
  );
  await expect(dialog).toHaveCount(0);
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent('share-text', { detail: '新的分享' })),
  );
  await expect(field).toHaveValue('新的分享');
});

test('a completed official update offers the guarded Android restart on small phones', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 520 });
  await start(page);
  await expect(button(page, '编辑主页')).toBeEnabled();
  await page.evaluate(() => window.dispatchEvent(new Event('plugin-updated')));
  const dialog = page.getByRole('dialog', { name: '插件更新成功' });
  const restart = dialog.getByRole('button', { name: /立即重启/ });
  await expect(restart).toBeInViewport();
  await expect(dialog).toContainText('阅读');
  await restart.click();
  await expect(page.locator('html')).toHaveAttribute('data-restart', '1');
});

test('a failed plugin startup keeps the command pending until a successful retry', async ({
  page,
}) => {
  await start(page, 'tools');
  await page.evaluate(() => window.dispatchEvent(new Event('outdated-webview')));
  await button(page, '全局搜索').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('searchbox').fill('新建');
  await dialog.getByRole('button', { name: /新建阅读记录/ }).click();
  const root = page.locator('html');
  await expect(page.getByRole('alert')).toContainText('请更新 Android System WebView');
  await expect(root).not.toHaveAttribute('data-launch');
  await button(page, '重试').click();
  await expect(root).toHaveAttribute('data-launch', /"command":"new"/);
  await expect(root).toHaveAttribute('data-launch-count', '1');
});

test('the Android search panel lists recent content and dispatches only enabled mobile commands', async ({
  page,
}) => {
  await start(page, 'tools');
  await button(page, '全局搜索').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('上次阅读')).toBeVisible();
  await expect(dialog).not.toContainText('桌面命令');
  await dialog.getByRole('searchbox').fill('新建');
  await dialog.getByRole('button', { name: /新建阅读记录/ }).click();
  const root = page.locator('html');
  await expect(root).toHaveAttribute(
    'data-invoked',
    JSON.stringify({ id: 'org.example.test', entrypoint: 'create', payload: null }),
  );
  await expect(root).toHaveAttribute('data-launch', /"command":"new"/);
  await expect(root).toHaveAttribute('data-routes', /"pageId":"reader"/);
  await page.evaluate(() => window.dispatchEvent(new Event('refresh-plugins')));
  await expect(root).toHaveAttribute('data-ready', '2');
  await expect(root).toHaveAttribute('data-launch-count', '1');
});

test('search forwards a selected provider payload and excludes desktop-only results', async ({
  page,
}) => {
  await start(page, 'tools');
  await button(page, '全局搜索').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('searchbox').fill('一段');
  const result = dialog.getByRole('button', { name: /一段内容/ });
  await expect(result).toBeVisible();
  await expect(dialog).not.toContainText('隐藏内容');
  await result.click();
  await expect(page.locator('html')).toHaveAttribute('data-routes', /reader\?id=a%20b/);
  await expect(page.locator('html')).toHaveAttribute('data-launch', /"highlight":3/);
  await page.evaluate(() => window.dispatchEvent(new Event('refresh-plugins')));
  await expect(page.locator('html')).toHaveAttribute('data-launch-count', '2');
  await expect(page.locator('html')).toHaveAttribute('data-launch', /"highlight":3/);
});
