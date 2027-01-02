import { expect, test, type Page } from '@playwright/test';
import { start } from './workspace-fixture';

const dock = (page: Page) => page.getByRole('navigation', { name: '主导航' });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

async function swipe(page: Page, dx: number, dy: number, origin = 0.5) {
  const bar = dock(page);
  await expect(bar).toBeVisible();
  const box = (await bar.boundingBox())!;
  const cdp = await page.context().newCDPSession(page);
  try {
    for (let n = 0; n <= 6; n++) {
      await cdp.send('Input.dispatchTouchEvent', {
        type: n === 0 ? 'touchStart' : 'touchMove',
        touchPoints: [
          {
            x: box.x + box.width * origin + (dx * n) / 6,
            y: box.y + box.height / 2 + (dy * n) / 6,
          },
        ],
      });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally {
    await cdp.detach();
  }
}

test('swipes move one tab at a time without also triggering the tab under the finger', async ({
  page,
}) => {
  await start(page, 'links');
  await expect(dock(page)).toHaveAttribute('data-gestures', 'true');
  await swipe(page, -126, 0, 0.82);
  await expect(dock(page)).toHaveAttribute('data-section', 'apps');
  await swipe(page, -98, 2);
  await expect(dock(page)).toHaveAttribute('data-section', 'settings');
  await swipe(page, -98, 0);
  await expect(button(page, '快捷手势')).toBeVisible();
  await swipe(page, 113, 2, 0.17);
  await expect(dock(page)).toHaveAttribute('data-section', 'apps');
  await swipe(page, 90, 0);
  await expect(dock(page)).toHaveAttribute('data-section', 'home');
  await swipe(page, 5, -126, 0.8);
  await expect(page.getByRole('searchbox', { name: '搜索内容与命令' })).toBeVisible();
  await expect(page.getByRole('searchbox', { name: '搜索内容与命令' })).not.toBeFocused();
  await page.keyboard.press('Escape');
  await button(page, '编辑主页').tap();
  await swipe(page, 0, -99);
  await expect(page.getByRole('searchbox', { name: '搜索内容与命令' })).toBeVisible();
  await expect(page.getByRole('searchbox', { name: '搜索内容与命令' })).not.toBeFocused();
  await page.keyboard.press('Escape');
  await expect(button(page, '取消编辑')).toBeVisible();
  await button(page, '取消编辑').tap();
  await button(page, '设置').tap();
  await expect(button(page, '快捷手势')).toBeVisible();
});

test('gesture choices apply immediately, survive panel remounts and can be disabled and reset', async ({
  page,
}) => {
  await start(page);
  await button(page, '设置').tap();
  await button(page, '快捷手势').tap();
  await expect(button(page, '配置外接键盘')).toHaveAttribute('aria-expanded', 'false');
  const up = page.locator('#setting-gesture-up .islune-select');
  await up.tap();
  await page.getByRole('option', { name: '通知中心' }).tap();
  await expect(page.locator('html')).toHaveAttribute('data-preferences', /"up":"notifications"/);
  await swipe(page, 0, -98);
  await expect(page.getByRole('dialog', { name: '通知中心' })).toBeVisible();
  await page.keyboard.press('Escape');
  await button(page, '设置').tap();
  await button(page, '快捷手势').tap();
  await expect(up).toContainText('通知中心');
  const toggle = page.locator('#setting-gestures [data-slot="switch-control"]');
  await toggle.tap();
  await expect(dock(page)).toHaveAttribute('data-gestures', 'false');
  await swipe(page, 0, -98);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await button(page, '恢复默认手势').tap();
  await expect(dock(page)).toHaveAttribute('data-gestures', 'true');
  await expect(up).toContainText('全局搜索');
  await expect(button(page, '恢复默认手势')).toBeDisabled();
});

test('hidden home removes that gesture destination and leaves compact search tappable', async ({
  page,
}) => {
  await start(page, 'no-home');
  await expect(dock(page)).toHaveAttribute('data-gestures', 'true');
  await swipe(page, 99, 0);
  await expect(dock(page)).toHaveAttribute('data-section', 'apps');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await swipe(page, -98, 0);
  await button(page, '快捷手势').tap();
  await page.locator('#setting-gesture-left .islune-select').tap();
  await expect(page.getByRole('option', { name: '下一页' })).toBeVisible();
  await expect(page.getByRole('option', { name: '主页' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await dock(page).getByRole('button', { name: /搜索/ }).tap();
  await expect(page.getByRole('searchbox', { name: '搜索内容与命令' })).toBeVisible();
  await expect(page.getByRole('searchbox', { name: '搜索内容与命令' })).not.toBeFocused();
});

test('mobile outlines apply only to actions, leaving navigation and setting links plain', async ({
  page,
}) => {
  await start(page);
  const nav = dock(page);
  await expect(nav.locator('button.button--ghost')).toHaveCount(3);
  await expect(nav).toHaveCSS('border-top-width', '0px');
  await expect(nav.locator('.mobile-dock-indicator')).toHaveCSS('border-top-width', '0px');
  for (const shape of [nav, nav.locator('.mobile-dock-indicator'), nav.locator('button').first()]) {
    await expect(shape).toHaveCSS('border-top-left-radius', '999px');
  }
  await expect(button(page, '编辑主页')).toHaveCSS('border-top-left-radius', '12px');
  await expect(page.locator('.theme-tile .tile-action.button--outline')).toHaveCount(0);
  await button(page, '设置').tap();
  const categories = page.getByRole('navigation', { name: '设置分类' });
  await expect(categories.locator('.settings-link.button--ghost')).toHaveCount(11);
  await expect(page.getByRole('searchbox', { name: '搜索设置' })).toBeEditable();
  await expect(button(page, '搜索设置')).toHaveCount(0);
  await expect(button(page, '快捷手势')).toHaveCSS('box-shadow', 'none');
  await button(page, '快捷手势').tap();
  await expect(button(page, '返回设置')).toHaveClass(/button--ghost/);
  await expect(button(page, '返回设置')).toHaveCSS('box-shadow', 'none');
  await expect(button(page, '恢复默认手势')).toHaveClass(/button--outline/);
  await button(page, '返回设置').tap();
  await button(page, '外观').tap();
  await expect(button(page, '预演开屏')).toHaveCount(0);
  await button(page, '返回设置').tap();
  await button(page, '关于').tap();
  await button(page, '进入开发者选项').tap();
  await expect(button(page, '预演开屏')).toHaveClass(/button--outline/);
  await expect(button(page, '预演开屏')).toHaveCSS('border-style', 'solid');
});
