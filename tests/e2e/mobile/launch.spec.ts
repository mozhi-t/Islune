import { expect, test, type Page } from '@playwright/test';
import { start } from './workspace-fixture';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

async function expectParticles(page: Page, selector: string) {
  const layer = page.locator(selector);
  await expect(layer).toBeVisible();
  const painted = await layer.evaluate(
    (canvas: HTMLCanvasElement) =>
      new Promise<boolean>((resolve) => {
        const context = canvas.getContext('2d')!;
        function sample() {
          if (!canvas.isConnected) return resolve(false);
          const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
          if (pixels.some((alpha, i) => i % 4 === 3 && alpha > 20)) resolve(true);
          else requestAnimationFrame(sample);
        }
        sample();
      }),
  );
  expect(painted).toBe(true);
  await expect(layer).toHaveCount(0);
}

test.use({ reducedMotion: 'no-preference' });

test('the desktop intro waits for the Android dashboard before its particle reveal', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await start(page, 'particles');
  const splash = page.locator('.startup-splash');
  await expect(splash).toHaveAttribute('data-phase', 'loading');
  await expect(splash).toHaveAttribute('data-animation', 'particles');
  await expect(page.locator('.startup-workspace')).toHaveAttribute('inert', '');
  await expect(page.locator('html')).toHaveAttribute('data-dashboard-loads', '1');
  await expect(splash.locator('.startup-mark .islune-star')).toBeVisible();
  await expect(splash.locator('.startup-name')).toHaveText('Islune');
  const box = (await splash.locator('.startup-brand').boundingBox())!;
  expect(box.x).toBeGreaterThan(0);
  expect(box.x + box.width / 2).toBeCloseTo(160, 0);
  await expect(page.locator('canvas.startup-particles')).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event('release-dashboard')));
  await expectParticles(page, 'canvas.startup-particles');
  await expect(splash).toHaveCount(0);
  await expect(button(page, '编辑主页')).toBeVisible();
  await expect(page.locator('.startup-workspace')).not.toHaveAttribute('inert');
});

test('the default glow, particle preference and preview use the mobile workspace', async ({
  page,
}) => {
  await start(page);
  const splash = page.locator('.startup-splash');
  await expect(splash).toHaveAttribute('data-animation', 'vivid');
  await expect(splash).toHaveAttribute('data-phase', 'reveal');
  await expect(splash.locator('.startup-lights span')).toHaveCount(4);
  await expect(splash).toHaveCount(0);
  await button(page, '设置').tap();
  await button(page, '外观').tap();
  await page.locator('#setting-startup-animation .islune-select').tap();
  await page.getByRole('option', { name: '粒子' }).tap();
  await expect(page.locator('html')).toHaveAttribute(
    'data-preferences',
    /"startupAnimation":"particles"/,
  );
  const preview = page.locator('#setting-startup-preview button');
  await expect(preview).toHaveCount(0);
  await button(page, '返回设置').tap();
  await button(page, '关于').tap();
  await button(page, '进入开发者选项').tap();
  await preview.tap();
  await expect(splash).toHaveAttribute('data-animation', 'particles');
  await expectParticles(page, 'canvas.startup-particles');
  await expect(page.locator('#root')).not.toHaveAttribute('inert');
  await preview.tap();
  await expect(splash).toHaveAttribute('data-phase', 'loading');
  await page.evaluate(() => window.dispatchEvent(new Event('android-back')));
  await expect(splash).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '开发者选项', exact: true })).toBeVisible();
  await expect(page.locator('#root')).not.toHaveAttribute('inert');
});

test('a locked launch only reveals the privacy screen', async ({ page }) => {
  await start(page, 'locked');
  await expect(page.locator('.startup-splash')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '输入隐私密码以进入软件' })).toBeVisible();
  await expect(page.locator('html')).not.toHaveAttribute('data-dashboard-loads');
  await expect(page.locator('.mobile-shell')).toHaveCount(0);
});

test('the saved motion preference suppresses complex effects on launch and removal', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const observer = new MutationObserver(() => {
      if (document.querySelector('.startup-particles, .widget-particles')) {
        document.documentElement.dataset.particles = 'unexpected';
      }
    });
    observer.observe(document, { subtree: true, childList: true });
  });
  await start(page, 'reduced');
  await button(page, '编辑主页').tap();
  await button(page, '配置界面主题').tap();
  await button(page, '移除组件').tap();
  await expect(page.locator('.mobile-grid [data-id=theme]')).toHaveCount(0);
  await expect(page.locator('html')).not.toHaveAttribute('data-particles');
});

test('Android outline actions preserve their tones and card removal can still be undone', async ({
  page,
}) => {
  await start(page);
  await button(page, '编辑主页').tap();
  await expect(button(page, '完成')).toHaveAttribute('data-outline-tone', 'accent');
  await button(page, '配置界面主题').tap();
  const remove = button(page, '移除组件');
  await expect(remove).toHaveAttribute('data-outline-tone', 'danger');
  await expect(remove).toHaveClass(/button--outline/);
  await expect(remove).toHaveCSS('border-style', 'solid');
  await expect(button(page, '完成')).toHaveClass(/button--outline/);
  await remove.tap();
  await expectParticles(page, '.widget-particles');
  await button(page, '撤销').tap();
  await expect(button(page, '配置界面主题')).toBeVisible();
});

test('deleting a notification dissolves visible ink and preserves the other messages', async ({
  page,
}) => {
  await start(page, 'notices');
  await button(page, '通知中心').tap();
  await button(page, '删除阅读提醒').tap();
  await button(page, '删除').tap();
  await expectParticles(page, '.mobile-notices canvas.notice-overlay');
  await expect(page.locator('[data-notice-id=sample]')).toHaveCount(0);
  await expect(page.locator('[data-notice-id=keep]')).toBeVisible();
  await expect(page.locator('.mobile-notices .notice-overlay')).toHaveCount(0);
});
