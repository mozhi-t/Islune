import { expect, test, type Page } from '@playwright/test';

async function mockDesktopPreferences(page: Page) {
  await page.addInitScript(() => {
    const callbacks = new Map<number, (value: unknown) => void>();
    const events = new Map<number, string>();
    let nextCallback = 0;
    const read = (key: string) => JSON.parse(sessionStorage.getItem(key) ?? 'null');
    const write = (key: string, value: unknown) =>
      sessionStorage.setItem(key, JSON.stringify(value));
    const general = () => read('general.preferences') ?? {};
    const emit = (event: string) => {
      for (const [id, name] of events) {
        if (name === event) callbacks.get(id)?.({ event, id, payload: null });
      }
    };
    Object.assign(window, {
      isTauri: true,
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
        transformCallback(callback: (value: unknown) => void) {
          const id = ++nextCallback;
          callbacks.set(id, callback);
          return id;
        },
        async invoke(
          command: string,
          args: {
            event?: string;
            handler?: number;
            eventId?: number;
            key?: string;
            value?: unknown;
            preference?: { key: string; value: unknown };
            action?: string;
            remember?: boolean;
            enabled?: boolean;
          } = {},
        ) {
          switch (command) {
            case 'plugin:event|listen':
              events.set(args.handler!, args.event!);
              return args.handler;
            case 'plugin:event|unlisten':
              events.delete(args.eventId!);
              return;
            case 'privacy_password_status':
              return { enabled: false, locked: false };
            case 'plugin_list':
              return [{ id: 'official.task-list', enabled: true }];
            case 'setting_get':
              return args.key === 'onboarding.completed' ? true : read(args.key!);
            case 'setting_set':
              return write(args.key!, args.value);
            case 'general_preference_set': {
              const { key, value } = args.preference!;
              const preferences = { ...general(), [key]: value };
              write('general.preferences', preferences);
              return preferences;
            }
            case 'plugin:window|close': {
              const mode = general().closeMode ?? 'ask';
              if (mode === 'ask') emit('request-close-choice');
              else if (mode === 'exit') emit('request-exit');
              else write('close.action', 'tray');
              return;
            }
            case 'application_resolve_close':
              if (args.remember)
                write('general.preferences', { ...general(), closeMode: args.action });
              return write('close.action', args.action);
            case 'application_exit':
              return write('close.action', 'exit');
            case 'plugin:autostart|is_enabled':
              return read('autostart.enabled') === true;
            case 'plugin:autostart|enable':
              return write('autostart.enabled', true);
            case 'plugin:autostart|disable':
              return write('autostart.enabled', false);
            case 'rendering_status':
              return { supported: true, active: true, enabled: read('rendering.enabled') ?? true };
            case 'rendering_preference_set':
              write('rendering.enabled', args.enabled);
              return { supported: true, active: true, enabled: args.enabled };
            case 'plugin_contributions':
              return {};
            default:
              return null;
          }
        },
      },
    });
  });
}

test('closing can ask each time or remember the chosen action', async ({ page }, info) => {
  await mockDesktopPreferences(page);
  await page.goto('/settings?section=general');
  const mode = page.locator('#setting-close-to-tray').getByRole('button', { name: /关闭 Islune/ });
  const close = page.getByRole('button', { name: '关闭窗口', exact: true });
  const prompt = page.getByRole('dialog', { name: '关闭星序' });
  const remember = prompt.getByRole('checkbox', { name: '记住此次选择' });
  await expect(mode).toContainText('每次都询问');

  await close.click();
  await expect(remember).not.toBeChecked();
  await page.screenshot({ path: info.outputPath('close-islune.png'), animations: 'disabled' });
  const [dialogBox, trayBox, exitBox, rememberBox] = await Promise.all([
    prompt.boundingBox(),
    prompt.getByRole('button', { name: '隐藏到托盘' }).boundingBox(),
    prompt.getByRole('button', { name: '直接退出' }).boundingBox(),
    prompt.locator('.window-close-remember').boundingBox(),
  ]);
  const dialogCenter = dialogBox!.x + dialogBox!.width / 2;
  expect(trayBox!.width).toBeCloseTo(exitBox!.width, 0);
  expect(exitBox!.x - (trayBox!.x + trayBox!.width)).toBeLessThanOrEqual(12);
  expect((trayBox!.x + exitBox!.x + exitBox!.width) / 2).toBeCloseTo(dialogCenter, 0);
  expect(rememberBox!.x + rememberBox!.width / 2).toBeCloseTo(dialogCenter, 0);
  expect(rememberBox!.y).toBeGreaterThanOrEqual(exitBox!.y + exitBox!.height);
  await prompt.getByRole('button', { name: '隐藏到托盘' }).click();
  await expect(prompt).toHaveCount(0);
  await expect(mode).toContainText('每次都询问');
  expect(await page.evaluate(() => sessionStorage.getItem('close.action'))).toBe('"tray"');

  await close.click();
  await remember.press('Space');
  await expect(remember).toBeChecked();
  await prompt.getByRole('button', { name: '直接退出' }).click();
  await expect(prompt).toHaveCount(0);
  await expect(mode).toContainText('直接关闭');
  await page.evaluate(() => sessionStorage.removeItem('close.action'));
  await close.click();
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem('close.action')))
    .toBe('"exit"');
  await expect(prompt).toHaveCount(0);

  await mode.click();
  await page.getByRole('option', { name: '隐藏到托盘' }).click();
  await expect(mode).toContainText('隐藏到托盘');
  await close.click();
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem('close.action')))
    .toBe('"tray"');
  await expect(prompt).toHaveCount(0);
});

test('startup opens the chosen tool or the last visited page', async ({ page }) => {
  await mockDesktopPreferences(page);
  await page.goto('/settings?section=general');
  const startup = page
    .locator('#setting-restore-session')
    .getByRole('button', { name: /启动时打开/ });
  await expect(startup).toContainText('主页');
  await startup.click();
  await page.getByRole('option', { name: '任务清单', exact: true }).click();
  await expect(startup).toContainText('任务清单');
  await page.goto('/');
  await expect(page).toHaveURL(/\/task-list$/);

  await page.goto('/settings?section=general');
  await startup.click();
  await page.getByRole('option', { name: '上次打开的页面' }).click();
  await expect(startup).toContainText('上次打开的页面');
  await page.getByRole('button', { name: '外观', exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem('ui.lastPage')))
    .toBe('"/settings?section=appearance"');
  await page.goto('/');
  await expect(page).toHaveURL(/\/settings\?section=appearance$/);
});

test('startup and window toggles persist and GPU changes request a restart', async ({
  page,
}, info) => {
  await mockDesktopPreferences(page);
  await page.setViewportSize({ width: 780, height: 600 });
  await page.goto('/settings?section=general');
  const content = page.getByRole('region', { name: '通用内容', exact: true });
  await expect(content.getByRole('heading', { level: 3 })).toHaveText([
    '语言与地区',
    '启动与退出',
    '窗口',
    '性能',
  ]);
  await expect(content.locator('.setting-row > div:first-child p')).toHaveCount(8);
  for (const id of ['setting-close-to-tray', 'setting-restore-session']) {
    const row = page.locator(`#${id}`);
    await expect(row.getByRole('button')).toBeVisible();
    expect((await row.boundingBox())?.height).toBeLessThan(70);
  }
  const autostart = page.getByRole('switch', { name: '开机自启' });
  const gpu = page.getByRole('switch', { name: '启用 GPU 硬件加速渲染' });
  const position = page.getByRole('switch', { name: '记住窗口位置' });
  const size = page.getByRole('switch', { name: '记住窗口大小' });
  const onTop = page.getByRole('switch', { name: '窗口置顶' });

  for (const toggle of [autostart, position, onTop]) {
    await expect(toggle).not.toBeChecked();
    await toggle.press('Space');
    await expect(toggle).toBeChecked();
  }
  for (const toggle of [gpu, size]) {
    await expect(toggle).toBeChecked();
    await toggle.press('Space');
    await expect(toggle).not.toBeChecked();
  }
  await expect(page.getByText('请重启 Islune 以应用 GPU 硬件加速设置')).toBeVisible();
  await expect(page.getByText('待重启生效')).toBeVisible();
  await page.screenshot({ path: info.outputPath('general-settings.png'), animations: 'disabled' });
  await page.reload();
  for (const toggle of [autostart, position, onTop]) await expect(toggle).toBeChecked();
  for (const toggle of [gpu, size]) await expect(toggle).not.toBeChecked();
});
