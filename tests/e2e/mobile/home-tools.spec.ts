import { expect, test, type Page } from '@playwright/test';
import { start } from './workspace-fixture';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const back = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('android-back')));

test('home search uses the compact command palette and scrolls results under a fixed field', async ({
  page,
}) => {
  await start(page, 'tools');
  // Catch a transient focus too. Blurring an already focused input can flash the IME.
  await page.evaluate(() => {
    document.addEventListener('focusin', (event) => {
      if (event.target instanceof HTMLInputElement && event.target.closest('.command-palette'))
        document.documentElement.dataset.searchFocused = 'true';
    });
  });
  await button(page, '全局搜索').tap();
  const panel = page.getByRole('dialog', { name: '搜索与命令' });
  const input = panel.getByRole('searchbox', { name: '搜索内容与命令' });
  await expect(input).toBeVisible();
  await expect(panel.getByRole('region', { name: '快捷操作' })).toBeVisible();
  await expect(panel.getByText('上次阅读')).toBeVisible();
  const results = panel.locator('.command-results');
  for (const [width, height] of [
    [390, 844],
    [320, 568],
    [390, 416],
    [732, 320],
  ]) {
    await page.setViewportSize({ width, height });
    const box = (await panel.boundingBox())!;
    expect(box.width).toBeLessThanOrEqual(Math.min(460, width * 0.91));
    expect(box.height).toBeLessThanOrEqual(
      Math.min(460, Math.max(height * 0.57, 314), height - 24),
    );
    expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    const field = (await input.boundingBox())!;
    await results.evaluate((el) => (el.scrollTop = el.scrollHeight));
    await expect(results.getByRole('button', { name: '插件管理' })).toBeInViewport();
    expect((await input.boundingBox())!.y).toBeCloseTo(field.y, 0);
    await results.evaluate((el) => (el.scrollTop = 0));
  }
  await expect(input).not.toBeFocused();
  await expect(page.locator('html')).not.toHaveAttribute('data-search-focused', 'true');
  await input.tap();
  await expect(input).toBeFocused();
  const before = (await input.boundingBox())!.y;
  await input.fill('一段');
  await expect(panel.getByRole('button', { name: /一段内容/ })).toBeVisible();
  expect((await input.boundingBox())!.y).toBeCloseTo(before, 0);
  await button(page, '清空搜索').tap();
  await expect(input).toHaveValue('');
  await expect(panel.getByText('上次阅读')).toBeVisible();
  await input.fill('编辑中');
  await back(page);
  await expect(panel).toHaveCount(0);
  await button(page, '全局搜索').tap();
  await expect(input).toHaveValue('');
  await expect(input).not.toBeFocused();
});

test('empty notification filters keep their icon and message centered with room above and below', async ({
  page,
}) => {
  await start(page, 'existing');
  await button(page, '通知中心').tap();
  const center = page.getByRole('dialog', { name: '通知中心' });
  const empty = center.locator('.notice-empty');
  await expect(empty).toContainText('暂无通知');
  for (const [width, height] of [
    [390, 844],
    [320, 568],
    [740, 320],
    [568, 255],
  ]) {
    await page.setViewportSize({ width, height });
    const size = (await center.boundingBox())!;
    expect(size.height).toBeGreaterThanOrEqual(Math.min(300, height * 0.78));
    expect(size.height).toBeLessThanOrEqual(Math.min(360, height - 24));
    for (const name of ['全部', '未读', '已读']) {
      await center.getByRole('tab', { name, exact: true }).tap();
      await expect(empty).toBeInViewport({ ratio: 0.99 });
      await expect(empty.locator('small')).toBeInViewport({ ratio: 0.99 });
      expect((await center.boundingBox())!.height).toBeCloseTo(size.height, 0);
      const balance = await empty.evaluate((el) => {
        const first = el.firstElementChild!.getBoundingClientRect();
        const last = el.lastElementChild!.getBoundingClientRect();
        const body = el.closest('.notice-panel')!.getBoundingClientRect();
        return Math.abs(first.top - body.top - (body.bottom - last.bottom));
      });
      expect(balance).toBeLessThanOrEqual(2);
    }
  }
});

test('notification center shares three counted filters, compact cards and independent scrolling', async ({
  page,
}) => {
  await start(page, 'many-notices');
  await button(page, '通知中心，9 条未读').tap();
  const center = page.getByRole('dialog', { name: '通知中心' });
  const tabs = center.getByRole('tablist', { name: '通知分类' });
  const all = tabs.getByRole('tab', { name: '全部', exact: true });
  const read = tabs.getByRole('tab', { name: '已读', exact: true });
  const unread = tabs.getByRole('tab', { name: '未读', exact: true });
  await expect(all).toHaveText('全部18');
  await expect(unread).toHaveText('未读9');
  await expect(read).toHaveText('已读9');
  const list = center.locator('.notice-list');
  for (const [width, height] of [
    [390, 844],
    [320, 568],
    [740, 320],
  ]) {
    await page.setViewportSize({ width, height });
    const box = (await center.boundingBox())!;
    expect(box.width).toBeLessThanOrEqual(Math.min(460, width * 0.91));
    expect(box.height).toBeLessThanOrEqual(
      Math.min(460, Math.max(height * 0.57, 314), height - 24),
    );
    expect(await list.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await expect(button(page, '清空')).toBeInViewport();
    await expect(button(page, '全部标记为已读')).toBeInViewport();
    await list.evaluate((el) => (el.scrollTop = el.scrollHeight));
    await expect(list.getByText('消息18', { exact: true })).toBeInViewport();
    await expect(all).toBeInViewport();
  }
  await page.setViewportSize({ width: 320, height: 600 });
  await read.tap();
  await expect(list.locator('.notice-card')).toHaveCount(9);
  await expect(list.getByText('消息1', { exact: true })).toHaveCount(0);
  await unread.tap();
  await expect(list.getByText('消息1', { exact: true })).toBeVisible();
  await list.getByText('消息3', { exact: true }).tap();
  await expect(unread).toHaveText('未读8');
  await expect(read).toHaveText('已读10');
  await button(page, '清空').tap();
  await button(page, '取消').tap();
  await expect(unread).toHaveText('未读8');
  await button(page, '全部标记为已读').tap();
  await expect(unread).toHaveText('未读0');
  await expect(center.getByText('没有未读通知')).toBeVisible();
  expect((await center.boundingBox())!.height).toBeGreaterThanOrEqual(300);
  await all.tap();
  await list.getByText('消息1', { exact: true }).tap();
  await expect(center).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '同步与备份', level: 1 })).toBeVisible();
});

test('settings searches in place and clears with its reset button or Android back', async ({
  page,
}) => {
  await start(page);
  await button(page, '设置').tap();
  const search = page.getByRole('searchbox', { name: '搜索设置' });
  const categories = page.getByRole('navigation', { name: '设置分类' });
  const results = page.getByRole('navigation', { name: '设置搜索结果' });
  await expect(search).not.toBeFocused();
  await search.tap();
  await expect(search).toBeFocused();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(categories).toBeVisible();
  await search.fill('插件 页面');
  await expect(results.getByText('插件页面缓存')).toBeVisible();
  await expect(categories).toHaveCount(0);
  await button(page, '清空搜索').tap();
  await expect(categories).toBeVisible();
  await search.fill('通');
  await page.setViewportSize({ width: 320, height: 380 });
  await expect(results).toBeVisible();
  await back(page);
  await expect(search).toHaveValue('');
  await expect(categories).toBeVisible();
  await search.fill('预览开屏动画');
  await search.press('Enter');
  await expect(page.locator('#setting-startup-preview')).toHaveAttribute('data-search-hit', '');
  await back(page);
  await back(page);
  await expect(search).toHaveValue('');
  await expect(categories).toBeVisible();
});

for (const mode of ['install', 'reinstall'] as const) {
  test(
    'permission review on ' + mode + ' respects the first install or an empty saved choice',
    async ({ page }) => {
      await start(page, mode);
      await button(page, '设置').tap();
      await page.locator('[data-settings-row="plugins"]').tap();
      await button(page, '安装插件').tap();
      const review = page.getByRole('dialog', { name: '确认安装插件' });
      const first = mode === 'install';
      const own = review.getByRole('switch', { name: '保存自身数据' });
      const notifications = review.getByRole('switch', { name: '发送通知' });
      await expect(own).toBeChecked({ checked: first });
      await expect(notifications).toBeChecked({ checked: first });
      if (first) {
        await review.locator('.permission-options [data-slot="switch-control"]').last().tap();
        await expect(notifications).not.toBeChecked();
      }
      await button(page, '安装').tap();
      await page
        .getByRole('dialog', { name: '验证隐私密码' })
        .locator('input[aria-label="验证隐私密码"]')
        .fill('123456');
      await expect(page.locator('html')).toHaveAttribute(
        'data-install',
        JSON.stringify({
          id: 'staged-1',
          permissions: first ? ['storage.own'] : [],
          allowUnsigned: false,
        }),
      );
    },
  );
}

test('first-run plugin review selects all requested permissions and respects a refusal', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 570 });
  await start(page, 'setup-install');
  await page.getByText('手机记事', { exact: true }).tap();
  await button(page, '下一步').tap();
  const review = page.getByRole('dialog', { name: '确认安装手机记事' });
  await expect(review.getByRole('checkbox', { name: '保存自身数据' })).toBeChecked();
  await expect(review.getByRole('checkbox', { name: '发送通知' })).toBeChecked();
  await expect(page.locator('html')).not.toHaveAttribute('data-setup-grants');
  await button(page, '取消').tap();
  await expect(review).toHaveCount(0);
  await expect(page.locator('html')).not.toHaveAttribute('data-setup-grants');
  await button(page, '下一步').tap();
  await review.getByText('发送通知', { exact: true }).tap();
  await expect(review.getByRole('checkbox', { name: '发送通知' })).not.toBeChecked();
  await button(page, '确认安装').tap();
  await expect(page.locator('html')).toHaveAttribute('data-setup-grants', '["storage.own"]');
  await expect(button(page, '进入 Islune')).toBeVisible();
});
