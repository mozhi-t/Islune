import { expect, test, type Page } from '@playwright/test';

interface TestStatus {
  kind: 'move' | 'reset' | 'encryptDatabase' | 'decryptDatabase';
  step: string;
  percent: number | null;
  phase: string;
  seconds: number | null;
  reduceMotion: boolean;
}

interface MaintenanceFixture {
  storageTest: {
    status: TestStatus;
    calls: string[];
    close: () => void;
  };
}

async function mockNative(
  page: Page,
  label: 'main' | 'storage-maintenance',
  initialStatus: Partial<TestStatus> = {},
  databaseEncrypted = true,
) {
  await page.addInitScript(
    ({ label, initialStatus, databaseEncrypted }) => {
      const callbacks = new Map<number, (value: unknown) => void>();
      const events = new Map<number, string>();
      const status: TestStatus = {
        kind: 'move',
        step: '数据准备中',
        percent: null,
        phase: 'working',
        seconds: null,
        reduceMotion: true,
        ...initialStatus,
      };
      const calls: string[] = [];
      const modeKey = 'ui.developerMode';
      const previewKey = 'ui.developer.previewTransitions';
      const previewEnabled = () =>
        localStorage.getItem(modeKey) === 'true' && localStorage.getItem(previewKey) === 'true';
      const emit = (event: string, payload: unknown) => {
        for (const [id, registered] of events) {
          if (registered === event) callbacks.get(id)?.({ event, id, payload });
        }
      };
      const close = () => emit('storage-exit-warning', { kind: status.kind, step: status.step });
      Object.assign(window, {
        isTauri: true,
        storageTest: { status, calls, close },
        __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
        __TAURI_INTERNALS__: {
          metadata: { currentWindow: { label }, currentWebview: { label } },
          transformCallback(callback: (value: unknown) => void) {
            const id = callbacks.size + 1;
            callbacks.set(id, callback);
            return id;
          },
          async invoke(
            command: string,
            args: {
              enabled?: boolean;
              token?: string;
              event?: string;
              handler?: number;
              eventId?: number;
              restart?: boolean;
              key?: string;
              value?: unknown;
              preview?: boolean;
              completionVisible?: boolean;
            },
          ) {
            switch (command) {
              case 'plugin:event|listen':
                events.set(args.handler!, args.event!);
                return args.handler;
              case 'plugin:event|unlisten':
                events.delete(args.eventId!);
                return;
              case 'plugin:window|close':
                return close();
              case 'data_info':
                return { dataDirectory: 'C:\\Islune\\data' };
              case 'plugin_list':
                return [];
              case 'setting_get':
                if (args.key === modeKey || args.key === previewKey)
                  return localStorage.getItem(args.key) === 'true';
                if (args.key === 'ui.preferences')
                  return JSON.parse(localStorage.getItem(args.key) ?? 'null');
                return args.key === 'onboarding.completed' ? true : null;
              case 'setting_set':
                if (args.key === modeKey || args.key === previewKey)
                  localStorage.setItem(args.key, String(args.value));
                if (args.key === 'ui.preferences')
                  localStorage.setItem(args.key, JSON.stringify(args.value));
                return;
              case 'privacy_status':
                return {
                  databaseEncrypted,
                  captureSupported: true,
                  captureProtected: localStorage.getItem('privacy.capture') === 'true',
                };
              case 'privacy_password_status':
                return {
                  enabled: false,
                  locked: false,
                  retrySeconds: 0,
                  attemptsRemaining: null,
                  idleMinutes: null,
                  verifyPluginInstall: false,
                  requireOnStartup: false,
                };
              case 'privacy_set_capture_protection':
                if (previewEnabled()) return true;
                localStorage.setItem('privacy.capture', String(args.enabled));
                return false;
              case 'database_encryption_prepare':
                return {
                  token: 'first-token',
                  preview: previewEnabled(),
                };
              case 'database_encryption_acknowledge':
                calls.push('acknowledged:' + args.token);
                return {
                  token: 'final-token',
                  preview: previewEnabled(),
                };
              case 'database_encryption_cancel':
                calls.push('cancelled:' + args.token);
                return;
              case 'storage_prepare':
                return {
                  token: 'test-token',
                  preview: previewEnabled(),
                };
              case 'storage_choose_destination':
                return 'D:\\Islune';
              case 'storage_begin':
                calls.push(args.preview ? 'preview' : 'begin');
                return new ArrayBuffer(0);
              case 'storage_maintenance_status':
                if (args.completionVisible && status.phase === 'done') {
                  status.seconds ??= 15;
                  calls.push('completion-visible');
                }
                return { ...status };
              case 'storage_maintenance_frame':
                return new ArrayBuffer(0);
              case 'storage_maintenance_ready':
                if (label === 'main') calls.push('unexpected-maintenance-ready');
                return;
              case 'startup_load':
                calls.push('unexpected-startup-load');
                return;
              case 'storage_maintenance_finish':
                calls.push(args.restart ? 'restart' : 'exit');
                return;
              default:
                return null;
            }
          },
        },
      });
    },
    { label, initialStatus, databaseEncrypted },
  );
}

async function enableDeveloperMode(page: Page) {
  const mode = page.getByRole('switch', { name: '开发者模式' });
  await expect(mode).toBeEnabled();
  await mode.press('Space');
  await expect(mode).toBeChecked();
}

test('developer mode gates all controls and suspends saved previews when off', async ({ page }) => {
  await mockNative(page, 'main');
  await page.goto('/settings?section=about');
  await page.evaluate(() => localStorage.setItem('ui.developer.previewTransitions', 'true'));
  await page.getByRole('combobox', { name: '搜索设置' }).fill('开发者模式');
  await page.getByRole('option', { name: '开发者模式' }).click();
  const mode = page.getByRole('switch', { name: '开发者模式' });
  const preview = page.getByRole('switch', { name: '仅预演设置动效' });
  const buttons = ['测试通知', '预演开屏', '成功', '部分失败', '全部失败', '预演验证', '复制信息'];
  const checkDisabled = async () => {
    await expect(mode).toBeEnabled();
    await expect(mode).not.toBeChecked();
    await expect(preview).toBeDisabled();
    await expect(preview).not.toBeChecked();
    for (const name of buttons)
      await expect(page.getByRole('button', { name, exact: true })).toBeDisabled();
  };
  await checkDisabled();
  await enableDeveloperMode(page);
  await expect(preview).toBeChecked();
  for (const name of buttons)
    await expect(page.getByRole('button', { name, exact: true })).toBeEnabled();
  await page.reload();
  await expect(mode).toBeChecked();
  await mode.press('Space');
  await checkDisabled();
  await page.reload();
  await checkDisabled();
  await page.getByRole('button', { name: '隐私与数据安全', exact: true }).click();
  await expect(page.getByRole('switch', { name: '防截屏模式' })).toBeEnabled();
  await expect(page.getByText('当前处于预演模式，开关仅演示效果')).toHaveCount(0);
});

test('developer mode previews the startup animation in place and can replay it', async ({
  page,
}) => {
  await mockNative(page, 'main');
  await page.goto('/settings?section=about&page=developer');
  const toggle = page.getByRole('switch', { name: '仅预演设置动效' });
  const launch = page.getByRole('button', { name: '预演开屏' });
  const splash = page.locator('.startup-splash');
  await enableDeveloperMode(page);
  await expect(launch).toBeDisabled();
  await expect(toggle).toBeEnabled();
  await toggle.press('Space');
  await expect(launch).toBeEnabled();

  await launch.press('Enter');
  await expect(splash).toHaveAttribute('data-phase', 'intro');
  await expect(page.locator('#root')).toHaveAttribute('inert', '');
  await expect(splash).toHaveAttribute('data-phase', 'loading');
  await expect(splash).toHaveAttribute('data-phase', 'reveal');
  await expect(splash).toHaveCount(0);
  await expect(launch).toBeFocused();
  await expect(page).toHaveURL(/\/settings\?section=about&page=developer$/);

  await launch.press('Enter');
  await expect(splash).toHaveAttribute('data-phase', 'intro');
  await page.keyboard.press('Escape');
  await expect(splash).toHaveCount(0);
  await expect(launch).toBeFocused();

  await page.goto('/settings?section=appearance');
  const select = page.getByRole('button', { name: /开屏动画样式/ });
  await expect(select).toContainText('绚丽');
  await select.click();
  await page.getByRole('option', { name: '粒子', exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('ui.preferences')))
    .toContain('"startupAnimation":"particles"');
  await page.reload();
  await expect(select).toContainText('粒子');

  await page.goto('/settings?section=about&page=developer');
  await expect(launch).toBeEnabled();
  await launch.press('Enter');
  await expect(splash).toHaveAttribute('data-animation', 'particles');
  await expect(splash.locator('.startup-particles')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(splash).toHaveCount(0);
  await expect(launch).toBeFocused();
  expect(
    await page.evaluate(() => (window as unknown as MaintenanceFixture).storageTest.calls),
  ).not.toContain('unexpected-startup-load');
});

test('developer settings keep storage previews in the main window', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await mockNative(page, 'main');
  await page.clock.install();
  await page.goto('/settings?section=about');
  await page.getByRole('button', { name: '进入开发者选项' }).click();
  await expect(page.getByRole('heading', { name: /关于.*开发者选项/ })).toBeVisible();
  await enableDeveloperMode(page);
  const toggle = page.getByRole('switch', { name: '仅预演设置动效' });
  await expect(toggle).not.toBeChecked();
  await expect(toggle).toBeEnabled();
  await toggle.press('Space');
  await expect(toggle).toBeChecked();
  await page.reload();
  await expect(toggle).toBeChecked();
  await page.getByRole('link', { name: '关于', exact: true }).click();
  await expect(page.getByRole('button', { name: '进入开发者选项' })).toBeVisible();
  const search = page.getByRole('combobox', { name: '搜索设置' });
  await search.fill('仅预演设置动效');
  await page.getByRole('option', { name: '仅预演设置动效' }).click();
  await expect(toggle).toBeFocused();
  await page.getByRole('button', { name: '数据管理', exact: true }).click();

  await page.getByRole('button', { name: '更改目录', exact: true }).click();
  let confirmation = page.getByRole('alertdialog');
  await expect(confirmation.getByText('动效预演', { exact: true })).toBeVisible();
  await confirmation.getByRole('button', { name: '选择文件夹' }).click();
  await expect(confirmation.getByText('D:\\Islune')).toBeVisible();
  await page.clock.fastForward(5_100);
  await confirmation.getByRole('button', { name: '确认迁移', exact: true }).click();
  const preview = page.getByRole('dialog', { name: '数据维护动画预演' });
  await expect(preview.getByRole('heading', { name: '数据迁移中…' })).toBeVisible();
  await page.clock.fastForward(1_200);
  await expect(preview.getByRole('status')).toHaveText('正在复制数据文件');
  await preview.getByRole('button', { name: '关闭窗口' }).click();
  await page
    .getByRole('alertdialog', { name: /正在迁移数据.*预演/ })
    .getByRole('button', { name: '继续等待' })
    .click();
  await page.clock.fastForward(5_000);
  await expect(preview.getByRole('heading', { name: '迁移已完成' })).toBeVisible();
  await preview.getByRole('button', { name: /模拟重新启动软件/ }).click();
  await expect(preview).toBeHidden();

  await page.getByRole('button', { name: '重置数据', exact: true }).click();
  confirmation = page.getByRole('alertdialog', { name: '重置用户数据' });
  await expect(confirmation.getByText('动效预演', { exact: true })).toBeVisible();
  await page.clock.fastForward(5_100);
  await confirmation.getByRole('button', { name: '确认重置', exact: true }).click();
  await expect(preview.getByRole('heading', { name: '数据重置中…' })).toBeVisible();
  await page.clock.fastForward(3_600);
  await expect(preview.getByRole('button', { name: '模拟重新启动软件（15 秒）' })).toBeVisible();
  await page.clock.fastForward(15_200);
  await expect(preview).toBeHidden();
  await expect(page.getByText('C:\\Islune\\data', { exact: true })).toBeVisible();
  expect(
    await page.evaluate(() => (window as unknown as MaintenanceFixture).storageTest.calls),
  ).toEqual(['preview', 'preview']);
});

test('storage confirmations require five seconds and a valid migration destination', async ({
  page,
}) => {
  await mockNative(page, 'main');
  await page.clock.install();
  await page.goto('/settings?section=data');
  await page.getByRole('button', { name: '更改目录', exact: true }).click();
  const confirmation = page.getByRole('alertdialog', { name: '更改数据存储目录' });
  await expect(confirmation.getByText('C:\\Islune\\data')).toBeVisible();
  await confirmation.getByRole('button', { name: '选择文件夹' }).click();
  await expect(confirmation.getByText('D:\\Islune')).toBeVisible();
  const migrate = confirmation.getByRole('button', { name: /确认迁移/ });
  await expect(migrate).toBeDisabled();
  await page.clock.fastForward(5_100);
  await expect(migrate).toBeEnabled();
  await confirmation.getByRole('button', { name: '取消' }).click();
  await expect(confirmation).toBeHidden();
  await page.getByRole('button', { name: '重置数据', exact: true }).click();
  const reset = page.getByRole('alertdialog', { name: '重置用户数据' });
  await expect(reset.getByText('无法撤销', { exact: true })).toBeVisible();
  await expect(reset.getByRole('button', { name: /确认重置/ })).toBeDisabled();
  await page.clock.fastForward(5_100);
  await reset.getByRole('button', { name: '确认重置', exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as MaintenanceFixture).storageTest.calls))
    .toEqual(['begin']);
});

test('maintenance warns on close and exposes completion actions after work finishes', async ({
  page,
}) => {
  await page.setViewportSize({ width: 520, height: 430 });
  await mockNative(page, 'storage-maintenance');
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '数据迁移中…' })).toBeVisible();
  const progress = page.getByRole('progressbar');
  await expect(progress).not.toHaveAttribute('aria-valuenow');
  await page.evaluate(() =>
    Object.assign((window as unknown as MaintenanceFixture).storageTest.status, {
      step: '正在校验数据文件',
      percent: 64,
    }),
  );
  await expect(progress).toHaveAttribute('aria-valuenow', '64');
  await page.getByRole('button', { name: '关闭窗口' }).click();
  const warning = page.getByRole('alertdialog');
  await expect(warning).toContainText('当前步骤为正在校验数据文件');
  await expect(warning.getByRole('button')).toHaveCount(1);
  await warning.getByRole('button', { name: '继续等待' }).click();
  await expect(warning).toBeHidden();
  await page.evaluate(() =>
    Object.assign((window as unknown as MaintenanceFixture).storageTest.status, {
      percent: 100,
      phase: 'done',
      seconds: 15,
    }),
  );
  await expect(progress).toHaveAttribute('aria-valuenow', '100');
  await expect(page.getByRole('heading', { name: '迁移已完成' })).toBeVisible();
  await page.getByRole('button', { name: '重新启动软件（15 秒）' }).click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as MaintenanceFixture).storageTest.calls))
    .toEqual(['completion-visible', 'restart']);
});

test('a fast reset fills the bar and rolls the percentage before showing completion', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await mockNative(page, 'storage-maintenance', {
    kind: 'reset',
    percent: 100,
    phase: 'done',
    reduceMotion: false,
  });
  await page.goto('/');
  const progress = page.getByRole('progressbar');
  const fill = progress.locator('.progress-bar__fill');
  const percent = page.locator('.storage-maintenance__percent');
  await expect(progress).toHaveAttribute('aria-valuenow', '100');
  await expect(page.getByRole('heading', { name: '数据重置中…' })).toBeVisible();
  await expect(page.getByRole('button', { name: /重新启动软件/ })).toHaveCount(0);
  await expect
    .poll(() =>
      fill.evaluate((element) => new DOMMatrixReadOnly(getComputedStyle(element).transform).a),
    )
    .toBeLessThan(1);
  await expect(percent.locator('.storage-digit-glyph').first()).toHaveCSS(
    'animation-name',
    /storage-digit-exit/,
  );
  await expect(page.getByRole('heading', { name: '重置已完成' })).toBeVisible();
  await expect(page.getByRole('button', { name: '重新启动软件（15 秒）' })).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as MaintenanceFixture).storageTest.calls))
    .toEqual(['completion-visible']);
});

test('later progress updates animate the bar and roll the changed digits', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await mockNative(page, 'storage-maintenance', { percent: 26, reduceMotion: false });
  await page.goto('/');
  const progress = page.getByRole('progressbar');
  const fill = progress.locator('.progress-bar__fill');
  await expect(progress).toHaveAttribute('aria-valuenow', '26');
  await expect(fill).toHaveCSS('transform', 'matrix(0.26, 0, 0, 1, 0, 0)');
  await page.evaluate(() => {
    (window as unknown as MaintenanceFixture).storageTest.status.percent = 64;
  });
  await expect(progress).toHaveAttribute('aria-valuenow', '64');
  const glyphs = page.locator('.storage-maintenance__percent .storage-digit-glyph');
  await expect(glyphs).toHaveCount(6);
  await expect(glyphs.last()).toHaveCSS('animation-name', /storage-digit-settle/);
  await expect(fill).toHaveCSS('transform', 'matrix(0.64, 0, 0, 1, 0, 0)');
});

test('privacy toggles reflect native state and decryption requires two confirmations', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await mockNative(page, 'main');
  await page.clock.install();
  await page.goto('/settings?section=privacy');
  const capture = page.getByRole('switch', { name: '防截屏模式' });
  const encryption = page.getByRole('switch', { name: '本地数据库加密' });
  await expect(page.getByText('阻止系统截屏捕获 Islune 窗口')).toBeVisible();
  await expect(page.getByText('加密本机数据库，防止直接读取其中的记录')).toBeVisible();
  await expect(capture).toBeEnabled();
  await expect(capture).not.toBeChecked();
  await capture.press('Space');
  await expect(capture).toBeChecked();
  await page.reload();
  await expect(capture).toBeChecked();
  await expect(encryption).toBeChecked();
  await encryption.press('Space');

  const first = page.getByRole('alertdialog', { name: '关闭本地数据库加密' });
  await expect(first).toContainText('关闭后，本地数据库将以明文保存。');
  const proceed = first.getByRole('button', { name: /^继续/ });
  await expect(proceed).toBeDisabled();
  await page.clock.fastForward(5_100);
  await expect(proceed).toBeEnabled();
  await proceed.click();
  const final = page.getByRole('alertdialog', { name: '最后确认' });
  const decrypt = final.getByRole('button', { name: /^解密数据库/ });
  await expect(final).toBeVisible();
  await expect(final.getByRole('button', { name: '取消' })).toBeFocused();
  await expect(decrypt).toBeDisabled();
  await page.clock.fastForward(5_100);
  await expect(decrypt).toBeEnabled();
  await final.getByRole('button', { name: '取消' }).click();
  await expect(encryption).toBeChecked();
  await encryption.press('Space');
  await expect(proceed).toBeDisabled();
  await page.clock.fastForward(5_200);
  await proceed.click();
  await expect(decrypt).toBeDisabled();
  await page.clock.fastForward(5_200);
  await decrypt.click();

  await expect
    .poll(() => page.evaluate(() => (window as unknown as MaintenanceFixture).storageTest.calls))
    .toEqual([
      'acknowledged:first-token',
      'cancelled:final-token',
      'acknowledged:first-token',
      'begin',
    ]);
});

test('developer mode previews capture protection and both database conversions', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await mockNative(page, 'main');
  await page.clock.install();
  await page.goto('/settings?section=about');
  await page.getByRole('button', { name: '进入开发者选项' }).click();
  const developerPreview = page.getByRole('switch', { name: '仅预演设置动效' });
  await enableDeveloperMode(page);
  await expect(developerPreview).toBeEnabled();
  await developerPreview.press('Space');
  await expect(developerPreview).toBeChecked();
  await page.getByRole('button', { name: '隐私与数据安全', exact: true }).click();

  const capture = page.getByRole('switch', { name: '防截屏模式' });
  const encryption = page.getByRole('switch', { name: '本地数据库加密' });
  await expect(page.getByText('当前处于预演模式，开关仅演示效果')).toBeVisible();
  await expect(capture).toBeEnabled();
  await expect(capture).not.toBeChecked();
  await capture.press('Space');
  await expect(capture).toBeChecked();

  await expect(encryption).toBeChecked();
  await encryption.press('Space');
  const first = page.getByRole('alertdialog', { name: '关闭本地数据库加密' });
  await expect(first.getByText('动效预演', { exact: true })).toBeVisible();
  const proceed = first.getByRole('button', { name: /^继续/ });
  await expect(proceed).toBeDisabled();
  await page.clock.fastForward(5_100);
  await proceed.click();

  const final = page.getByRole('alertdialog', { name: '最后确认' });
  await expect(final.getByText('动效预演', { exact: true })).toBeVisible();
  const decrypt = final.getByRole('button', { name: /^解密数据库/ });
  await expect(decrypt).toBeDisabled();
  await page.clock.fastForward(5_100);
  await decrypt.click();

  const preview = page.getByRole('dialog', { name: '数据库转换动效预演' });
  await expect(preview.getByRole('heading', { name: '数据库解密中…' })).toBeVisible();
  await page.clock.fastForward(2_000);
  await expect(preview.getByRole('status')).toHaveText('正在准备数据库');
  const preparing = preview.getByRole('progressbar', { name: '正在准备数据库，执行中' });
  await expect
    .poll(async () => Number(await preparing.getAttribute('aria-valuenow')))
    .toBeGreaterThan(30);
  await page.clock.fastForward(1_200);
  await expect(preview.getByRole('status')).toHaveText('正在解密数据库');

  await preview.getByRole('button', { name: '展开全部步骤' }).click();
  const previewViewport = preview.getByRole('region', { name: '数据库步骤滚动区' });
  await expect(previewViewport).toHaveCSS('scrollbar-width', 'none');
  await previewViewport.hover();
  await page.mouse.wheel(0, 180);
  const scrollPosition = () => previewViewport.evaluate((element) => element.scrollTop);
  await expect.poll(scrollPosition).toBe(24);
  await page.mouse.wheel(0, -180);
  await expect.poll(scrollPosition).toBe(0);

  await page.clock.fastForward(9_100);
  await preview.getByRole('button', { name: /模拟立即重启/ }).click();
  await expect(preview).toBeHidden();
  await expect(encryption).not.toBeChecked();

  await encryption.press('Space');
  const confirm = page.getByRole('alertdialog', { name: '开启本地数据库加密' });
  await expect(confirm.getByText('动效预演', { exact: true })).toBeVisible();
  await confirm.getByRole('button', { name: '加密数据库', exact: true }).click();
  await expect(preview.getByRole('heading', { name: '数据库加密中…' })).toBeVisible();
  await page.clock.fastForward(12_300);
  await expect(preview.getByRole('button', { name: '模拟立即重启（15 秒）' })).toBeVisible();
  await page.clock.fastForward(15_300);
  await expect(preview).toBeHidden();
  await expect(encryption).toBeChecked();

  expect(
    await page.evaluate(() => (window as unknown as MaintenanceFixture).storageTest.calls),
  ).toEqual(['acknowledged:first-token', 'preview', 'preview']);
  await page.reload();
  await expect(capture).toBeEnabled();
  await expect(capture).not.toBeChecked();
  await expect(encryption).toBeChecked();
});

test('database maintenance centers the steps and rolls the total percentage', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 520, height: 430 });
  await mockNative(page, 'storage-maintenance', {
    kind: 'decryptDatabase',
    step: '正在准备数据库',
    reduceMotion: false,
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '数据库解密中…' })).toBeFocused();
  const surface = page.getByRole('main');
  const content = surface.locator('.storage-maintenance__content');
  const viewport = page.getByRole('region', { name: '数据库步骤滚动区' });
  const list = page.getByRole('list', { name: '数据库维护步骤' });
  const rows = list.getByRole('listitem');
  const current = list.locator('[aria-current="step"]');
  const toggle = page.getByRole('button', { name: /^(展开全部步骤|收起步骤)$/ });
  const total = page.getByRole('progressbar', { name: '总进度' });
  const percent = page.locator('.storage-maintenance__percent');

  async function expectContentCentered() {
    const body = (await surface.boundingBox())!;
    const box = (await content.boundingBox())!;
    expect(box.x + box.width / 2).toBeCloseTo(body.x + body.width / 2, 0);
    expect(box.y + box.height / 2).toBeCloseTo(body.y + body.height / 2, 0);
  }

  async function expectToggleAtListTop() {
    await expect
      .poll(async () => {
        const viewBox = await viewport.boundingBox();
        const buttonBox = await toggle.boundingBox();
        return (
          !!viewBox &&
          !!buttonBox &&
          buttonBox.x > viewBox.x + viewBox.width &&
          Math.abs(buttonBox.y - viewBox.y) < 1
        );
      })
      .toBe(true);
  }

  async function expectCurrentAtOffset(offset: number) {
    await expect
      .poll(async () => {
        const viewBox = await viewport.boundingBox();
        const rowBox = await current.boundingBox();
        return viewBox && rowBox ? Math.round(rowBox.y - viewBox.y) : null;
      })
      .toBe(offset);
    await expectToggleAtListTop();
  }

  await expect(rows).toHaveCount(1);
  await expect(viewport).toHaveCSS('height', '34px');
  await expect(list).toHaveCSS('border-top-width', '0px');
  await expect(current).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(toggle).toHaveText('');
  await expect(total).toHaveAttribute('aria-valuenow', '0');
  await expect(total.locator('.progress-bar__track')).toHaveCSS('height', '6px');
  const barBox = (await total.boundingBox())!;
  const viewportBox = (await viewport.boundingBox())!;
  expect(barBox.x).toBeCloseTo(viewportBox.x, 0);
  const percentBox = (await percent.boundingBox())!;
  expect(percentBox.x).toBeGreaterThan(barBox.x + barBox.width);
  expect(barBox.width + percentBox.width).toBeLessThan(330);
  await expectContentCentered();
  await page.screenshot({ path: testInfo.outputPath('database-maintenance-collapsed.png') });

  await toggle.press('Enter');
  await expect(rows).toHaveCount(4);
  await expect(viewport).toHaveCSS('height', '112px');
  await expect(viewport).toHaveCSS('overflow-y', 'auto');
  await expect(viewport).toHaveCSS('scrollbar-width', 'none');
  await expectContentCentered();
  await expectToggleAtListTop();

  await page.evaluate(() =>
    Object.assign((window as unknown as MaintenanceFixture).storageTest.status, {
      step: '正在解密数据库',
      percent: 35,
    }),
  );
  await expect(list.getByRole('progressbar', { name: '正在准备数据库，已完成' })).toHaveAttribute(
    'aria-valuenow',
    '100',
  );
  await expect(list.getByRole('progressbar', { name: '正在解密数据库，执行中' })).toHaveAttribute(
    'aria-valuenow',
    '35',
  );
  await expect(total).toHaveAttribute('aria-valuenow', '33');
  await expect(percent.locator('.storage-digit-glyph:not(:last-child)').first()).toHaveCSS(
    'animation-name',
    /storage-digit-exit/,
  );
  await expectCurrentAtOffset(16);
  expect(await viewport.evaluate((element) => element.scrollTop)).toBe(18);
  await page.screenshot({ path: testInfo.outputPath('database-maintenance-expanded.png') });

  await page.setViewportSize({ width: 520, height: 300 });
  await expect(viewport).toHaveCSS('height', '108px');
  await expectCurrentAtOffset(16);
  await expect(viewport).toHaveAttribute('data-top-bottom-scroll', 'true');

  await page.evaluate(() =>
    Object.assign((window as unknown as MaintenanceFixture).storageTest.status, {
      step: '正在应用更改',
      percent: 40,
    }),
  );
  await expect(current).toContainText('正在应用更改');
  await expect(total).toHaveAttribute('aria-valuenow', '85');
  await expectCurrentAtOffset(74);
  expect(await viewport.evaluate((element) => element.scrollHeight)).toBe(136);
  await expect(viewport).toHaveAttribute('data-top-scroll', 'true');
  await page.screenshot({ path: testInfo.outputPath('database-maintenance-scroll-shadow.png') });
  await toggle.click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('正在应用更改');
  await page.setViewportSize({ width: 520, height: 430 });

  await page.evaluate(() =>
    Object.assign((window as unknown as MaintenanceFixture).storageTest.status, {
      phase: 'done',
      step: '正在应用更改',
      percent: 100,
    }),
  );
  await expect(total).toHaveAttribute('aria-valuenow', '100');
  await expect(page.getByRole('heading', { name: '数据库解密已完成' })).toBeVisible();
  await expect(page.getByRole('button', { name: '立即重启（15 秒）' })).toBeVisible();
});
