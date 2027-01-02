import { expect, test, type Page } from '@playwright/test';

async function mockDesktopPreferences(page: Page, packaged: string[] = [], external = false) {
  await page.addInitScript(
    ({ packaged, external }) => {
      Object.defineProperty(navigator, 'platform', { value: 'Win32' });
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
      window.addEventListener('mock-change', () => emit('data-changed'));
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
              pluginId?: string;
              operation?: string;
              id?: string;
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
                return packaged.length || external
                  ? packaged
                      .map((id) => ({
                        id: id.includes('.') ? id : 'official.' + id,
                        name:
                          (
                            {
                              notes: '笔记',
                              'task-list': '任务清单',
                              fragments: '碎片笔记',
                              subscriptions: '订阅管理',
                              'org.example.budget': '旅行预算',
                              whiteboard: '白板',
                            } as Record<string, string>
                          )[id] ?? id,
                        version: '1.0.0',
                        enabled: true,
                        grantedPermissions: ['storage.own'],
                        manifest: {
                          entrypoints: { surface: 'embedded', ui: 'ui/index.html' },
                          contributes: { pages: [{ id: id.split('.').at(-1) }] },
                        },
                      }))
                      .concat(
                        external
                          ? [
                              {
                                id: 'example.preview',
                                name: 'Preview',
                                version: '1.0.0',
                                enabled: true,
                                manifest: { entrypoints: { ui: '' } },
                              },
                            ]
                          : [],
                      )
                  : [
                      {
                        id: 'official.task-list',
                        name: '任务清单',
                        enabled: true,
                        manifest: {
                          entrypoints: { surface: 'embedded', ui: 'ui/index.html' },
                          contributes: { pages: [{ id: 'task-list' }] },
                        },
                      },
                    ];
              case 'plugin_settings_get':
                write('options.' + args.id, true);
                return { label: '示例选项' };
              case 'plugin_invoke':
                return { type: 'Input', id: 'name', props: { label: '示例输入', value: '' } };
              case 'database_request': {
                const key = 'requests.' + args.pluginId;
                write(key, [...(read(key) ?? []), args.operation]);
                if (read('failing.plugin') === args.pluginId) throw new Error('背景数据读取失败');
                return [{ id: 'sample', title: read('record.title') ?? '首屏数据' }];
              }
              case 'notification_list':
                write('requests.notifications', (read('requests.notifications') ?? 0) + 1);
                return [{ id: 'notice-1', title: '示例提醒', body: '示例内容' }];
              case 'setting_get':
                return args.key === 'onboarding.completed' ? true : read(args.key!);
              case 'setting_set':
                return write(args.key!, args.value);
              case 'dashboard_load':
                return read('dashboard') ?? { lg: [], md: [], sm: [], xs: [] };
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
                return {
                  supported: true,
                  active: true,
                  enabled: read('rendering.enabled') ?? true,
                };
              case 'rendering_preference_set':
                write('rendering.enabled', args.enabled);
                return { supported: true, active: true, enabled: args.enabled };
              case 'plugin_contributions':
                return external
                  ? {
                      pages: [
                        {
                          id: 'preview',
                          pluginId: 'example.preview',
                          name: '示例插件',
                          entrypoint: 'render',
                        },
                      ],
                      sidebar: [
                        {
                          id: 'preview',
                          pageId: 'preview',
                          pluginId: 'example.preview',
                          name: '示例插件',
                        },
                      ],
                    }
                  : {};
              default:
                return null;
            }
          },
        },
      });
    },
    { packaged, external },
  );
}

test('closing can ask each time or remember the chosen action', async ({ page }, info) => {
  await mockDesktopPreferences(page);
  await page.goto('/settings?section=general');
  const mode = page.locator('#setting-close-to-tray').getByRole('button', { name: /关闭 Islune/ });
  const close = page.getByRole('button', { name: '关闭窗口', exact: true });
  const prompt = page.getByRole('dialog', { name: '关闭 Islune' });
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
  await expect(content.locator('.setting-row > div:first-child p')).toHaveCount(10);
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
  const preload = page.getByRole('switch', { name: '预加载插件数据' });
  const retain = page.getByRole('switch', { name: '插件页面缓存' });
  await expect(preload).toHaveAccessibleDescription(/打开更快，但可能占用更多内存/);
  await expect(retain).toHaveAccessibleDescription(
    '切换插件时暂存页面，返回时可从上次的位置继续操作',
  );

  for (const toggle of [autostart, position, onTop, preload, retain]) {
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
  for (const toggle of [autostart, position, onTop, preload, retain])
    await expect(toggle).toBeChecked();
  for (const toggle of [gpu, size]) await expect(toggle).not.toBeChecked();
  await page.getByRole('combobox', { name: '搜索设置' }).fill('预加载');
  await page.getByRole('option', { name: /预加载插件数据/ }).click();
  await expect(preload).toBeFocused();
  await page.getByRole('combobox', { name: '搜索设置' }).fill('墓碑');
  await page.getByRole('option', { name: /插件页面缓存/ }).click();
  await expect(retain).toBeFocused();
});

async function mockOfficialPages(page: Page, requestWrite = false) {
  const loads: string[] = [];
  await page.route('http://islune-surface.*.plugins.localhost/index.html?*', (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.has('widget')) {
      return route.fulfill({
        contentType: 'text/html',
        body: '<script>parent.postMessage({type:"islune-plugin-ready"}, "*")</script>',
      });
    }
    loads.push(url.host.split('.')[2]);
    return route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: `<h1></h1><script>
        const send = (message) => parent.postMessage(message, '*');
        window.addEventListener('message', ({ data }) => {
          if (data.type === 'islune-plugin-response' && data.ok)
            document.querySelector('h1').textContent = data.value[0].title;
          if (data.type === 'islune-plugin-flush')
            send({ type: 'islune-plugin-flushed', id: data.id });
        });
        send({ type: 'islune-plugin-ready' });
        send({
          type: 'islune-plugin-request', id: 'initial', command: 'database_request',
          args: { operation: 'select', payload: { table: 'documents' } },
        });
        ${
          requestWrite
            ? `send({
          type: 'islune-plugin-request', id: 'write', command: 'database_request',
          args: { operation: 'insert', payload: { table: 'documents' } },
        });`
            : ''
        }
      </script>`,
    });
  });
  return loads;
}

test('startup reads every packaged plugin once and keeps only recently visited pages mounted', async ({
  page,
}) => {
  const official = ['notes', 'task-list', 'fragments', 'subscriptions', 'whiteboard'];
  await mockDesktopPreferences(page, official, true);
  const loads = await mockOfficialPages(page);
  await page.goto('/settings?section=general');
  const preload = page.getByRole('switch', { name: '预加载插件数据' });
  await expect(preload).not.toBeChecked();
  await preload.press('Space');
  await expect(preload).toBeChecked();
  await page.getByRole('switch', { name: '插件页面缓存' }).press('Space');
  // The startup pass only begins on the next launch.
  await expect(page.locator('.plugin-surface-frame')).toHaveCount(0);
  await page.evaluate(() => {
    sessionStorage.setItem('failing.plugin', JSON.stringify('official.fragments'));
  });
  await page.goto('/');

  await expect.poll(() => [...loads], { timeout: 15_000 }).toEqual(official);
  for (const id of official) {
    await expect
      .poll(() => page.evaluate((key) => sessionStorage.getItem('requests.official.' + key), id))
      .toBe('["select"]');
  }
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem('options.example.preview')))
    .toBe('true');
  const hidden = page.locator('main .plugin-surface[hidden]');
  await expect(hidden).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem('requests.notifications'))).toBeNull();

  const notes = page.locator('iframe[title="笔记"]');
  await page.getByRole('link', { name: '笔记', exact: true }).click();
  const notesHeading = notes.contentFrame().getByRole('heading', { name: '首屏数据' });
  await expect(notesHeading).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem('requests.official.notes'))).toBe(
    '["select"]',
  );
  await notesHeading.evaluate((node) => {
    node.setAttribute('data-retained', 'yes');
    window.parent.postMessage({ type: 'islune-plugin-route', route: '/notes?id=sample' }, '*');
  });
  await expect(page).toHaveURL(/\/notes\?id=sample$/);
  await page.getByRole('link', { name: '任务清单', exact: true }).click();
  await expect(notes).toBeHidden();
  await expect(notes).toHaveCount(1);
  await page.getByRole('link', { name: '笔记', exact: true }).click();
  await expect(page).toHaveURL(/\/notes\?id=sample$/);
  await expect(notesHeading).toHaveAttribute('data-retained', 'yes');
  expect(loads.filter((id) => id === 'notes')).toHaveLength(2);

  await page.evaluate(() => sessionStorage.removeItem('failing.plugin'));
  await page.getByRole('link', { name: '碎片笔记', exact: true }).click();
  await expect(
    page.frameLocator('iframe[title="碎片笔记"]').getByRole('heading', { name: '首屏数据' }),
  ).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem('requests.official.fragments'))).toBe(
    '["select","select"]',
  );

  for (const title of ['订阅管理', '白板']) {
    await page.getByRole('link', { name: title, exact: true }).click();
    await expect(page.locator(`iframe[title="${title}"]`)).toBeVisible();
  }
  await expect(hidden).toHaveCount(4);

  const example = page.getByRole('link', { name: '示例插件', exact: true });
  await example.click();
  const input = page.getByRole('textbox', { name: '示例输入' });
  await input.fill('保留的输入');
  await expect(page.locator('iframe[title="任务清单"]')).toHaveCount(0);
  await expect(hidden).toHaveCount(4);
  await page.getByRole('link', { name: '主页', exact: true }).click();
  await expect(input).toBeHidden();
  await example.click();
  await expect(input).toHaveValue('保留的输入');

  await page.getByRole('link', { name: '设置', exact: true }).click();
  await page.getByRole('button', { name: '通用', exact: true }).click();
  await page.getByRole('switch', { name: '插件页面缓存' }).press('Space');
  await expect(hidden).toHaveCount(0);
  await example.click();
  await expect(input).toHaveValue('');
});

test('preloading keeps home widgets up to date without reloading their frames', async ({
  page,
}) => {
  await mockDesktopPreferences(page, ['notes']);
  await page.addInitScript(() => {
    sessionStorage.setItem(
      'dashboard',
      JSON.stringify({
        board: [
          {
            instanceId: 'quick',
            pluginId: 'official.notes',
            widgetId: 'quick-note',
            x: 0,
            y: 0,
            w: 4,
            h: 3,
            settings: {},
          },
          {
            instanceId: 'recent',
            pluginId: 'official.notes',
            widgetId: 'recent-notes',
            x: 4,
            y: 0,
            w: 4,
            h: 3,
            settings: {},
          },
        ],
      }),
    );
  });
  let loads = 0;
  await page.route('http://islune-surface.*.plugins.localhost/index.html?*', (route) => {
    loads++;
    return route.fulfill({
      contentType: 'text/html',
      body: `<h1></h1><script>
        const send = (message) => parent.postMessage(message, '*');
        const read = () => send({ type: 'islune-plugin-request', id: 'read', command: 'database_request',
          args: { operation: 'select', payload: { table: 'documents' } } });
        window.addEventListener('message', ({ data }) => {
          if (data.type === 'islune-plugin-refresh') read();
          if (data.type === 'islune-plugin-response' && data.ok)
            document.querySelector('h1').textContent = data.value[0].title;
        });
        send({ type: 'islune-plugin-ready' });
        send({ type: 'islune-plugin-route', route: '/notes' });
        send({ type: 'islune-plugin-request', id: 'write', command: 'database_request', args: { operation: 'insert' } });
        read();
      </script>`,
    });
  });
  await page.goto('/settings?section=general');
  const toggle = page.getByRole('switch', { name: '预加载插件数据' });
  await expect(toggle).not.toBeChecked();
  await expect(page.locator('.dashboard-grid')).toHaveCount(0);
  await toggle.press('Space');
  const frame = page.locator('iframe[title="quick-note"]');
  const heading = frame.contentFrame().locator('h1');
  const recent = page.frameLocator('[data-instance="recent"] iframe').locator('h1');
  await expect(heading).toHaveText('首屏数据');
  await expect(recent).toContainText('首屏数据');
  await expect(frame).toBeHidden();
  await expect(page.getByRole('button', { name: '编辑主页' })).toHaveCount(0);
  await expect(page).toHaveURL(/settings/);
  expect(await page.evaluate(() => sessionStorage.getItem('requests.official.notes'))).toBe(
    '["select","select"]',
  );
  const home = page.getByRole('link', { name: '主页', exact: true });
  await home.click();
  await expect(heading).toBeVisible();
  await page.getByRole('link', { name: '设置', exact: true }).click();
  await expect(frame).toBeHidden();
  await page.evaluate(() => {
    sessionStorage.setItem('record.title', JSON.stringify('更新后的笔记'));
    dispatchEvent(new Event('mock-change'));
  });
  await expect(heading).toHaveText('更新后的笔记');
  await expect(recent).toContainText('更新后的笔记');
  await home.click();
  await expect(heading).toBeVisible();
  expect(loads).toBe(2);
  await page.getByRole('link', { name: '设置', exact: true }).click();
  await page.getByRole('button', { name: '通用', exact: true }).click();
  await toggle.press('Space');
  await expect(frame).toHaveCount(0);
});

test('official widgets keep the tile gradient while the frame is still on the previous theme', async ({
  page,
}) => {
  await mockDesktopPreferences(page, ['subscriptions']);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => {
    const size = { y: 0, w: 4, h: 3, settings: {} };
    sessionStorage.setItem('ui.preferences', JSON.stringify({ theme: 'light' }));
    sessionStorage.setItem(
      'dashboard',
      JSON.stringify({
        board: [
          {
            ...size,
            x: 0,
            instanceId: 'cost',
            pluginId: 'official.subscriptions',
            widgetId: 'monthly-cost',
          },
          { ...size, x: 4, instanceId: 'theme', pluginId: 'system', widgetId: 'theme' },
        ],
      }),
    );
  });
  // The fixture supplies its own transparent document, as an embedded package would.
  const sheet = `:root:has(#root > .widget-body), :root:has(#root > .widget-body) body {
    background: transparent;
    color-scheme: only light;
  }
  :root[data-theme="dark"]:has(#root > .widget-body) body { color-scheme: dark; }`;
  await page.route('http://islune-surface.*.plugins.localhost/index.html?*', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html data-theme="light"><style>
      :root, body { background: white; margin: 0; color-scheme: light; }
      :root[data-theme="dark"], :root[data-theme="dark"] body { background: #181a1f; color-scheme: dark; }
      ${sheet}
      </style><body><div id="root"><div class="widget-body"></div></div>
      <script>parent.postMessage({type:'islune-plugin-ready'}, '*')</script></body></html>`,
    }),
  );
  await page.goto('/');
  const frame = page.locator('iframe[title="monthly-cost"]');
  await expect(frame).toHaveAttribute('data-ready', 'true');
  const box = (await frame.boundingBox())!;
  const clip = { x: box.x + 12, y: box.y + 12, width: 70, height: 32 };
  for (const [label, theme] of [
    ['深色', 'dark'],
    ['浅色', 'light'],
  ]) {
    await page.locator('.theme-switch').getByRole('button', { name: label, exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    // Compare actual pixels. Chromium can paint an opaque canvas even when the
    // document's computed background is transparent.
    await frame.evaluate((el) => (el.style.visibility = 'hidden'));
    const gradient = await page.screenshot({ clip });
    await frame.evaluate((el) => el.style.removeProperty('visibility'));
    expect((await page.screenshot({ clip })).equals(gradient)).toBe(true);
    await frame
      .contentFrame()
      .locator('html')
      .evaluate((root, value) => {
        root.dataset.theme = value;
        root.querySelector('.widget-body')!.setAttribute('data-view', 'monthly-cost');
      }, theme);
    await expect(frame.contentFrame().locator('body')).toHaveCSS('color-scheme', new RegExp(theme));
    expect((await page.screenshot({ clip })).equals(gradient)).toBe(true);
  }
});

test('preparing the subscriptions page defers exchange rates until the page opens', async ({
  page,
}) => {
  await checkRatePreload(page, 'subscriptions', '订阅管理');
});

test('third-party pages can read exchange rates when opened after preloading', async ({ page }) => {
  await checkRatePreload(page, 'org.example.budget', '旅行预算');
});

async function checkRatePreload(page: Page, plugin: string, title: string) {
  await mockDesktopPreferences(page, [plugin]);
  let requests = 0;
  await page.route('https://api.frankfurter.dev/v2/rates?*', (route) => {
    requests++;
    return route.fulfill({
      headers: { 'Access-Control-Allow-Origin': '*' },
      json: [{ base: 'USD', quote: 'CNY', rate: 7, date: new Date().toISOString().slice(0, 10) }],
    });
  });
  await page.route('http://islune-surface.*.plugins.localhost/index.html?*', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<h1></h1><output></output><script>
        const send = (message) => parent.postMessage(message, '*');
        window.addEventListener('message', ({ data }) => {
          if (data.type !== 'islune-plugin-response' || !data.ok) return;
          if (data.id === 'local') document.querySelector('h1').textContent = data.value[0].title;
          if (data.id === 'rates') document.querySelector('output').textContent = data.value.CNY.rate;
        });
        send({ type: 'islune-plugin-ready' });
        send({ type: 'islune-plugin-request', id: 'rates', command: 'service_request',
          args: { operation: 'exchangeRates.latest', payload: {} } });
        send({ type: 'islune-plugin-request', id: 'local', command: 'database_request',
          args: { operation: 'select', payload: { table: 'services' } } });
      </script>`,
    }),
  );
  await page.goto('/settings?section=general');
  const preload = page.getByRole('switch', { name: '预加载插件数据' });
  await preload.press('Space');
  await expect(preload).toBeChecked();
  const link = page.getByRole('link', { name: title, exact: true });
  const frame = page.locator(`iframe[title="${title}"]`);
  await link.focus();
  await expect(frame.contentFrame().locator('h1')).toHaveText('首屏数据');
  await expect(frame).toBeHidden();
  expect(requests).toBe(0);
  await link.press('Enter');
  await expect(frame.contentFrame().locator('output')).toHaveText('7');
  expect(requests).toBe(1);
}

test('navigation intent reuses its prepared page and defers writes until it opens', async ({
  page,
}) => {
  await mockDesktopPreferences(page, ['notes']);
  const loads = await mockOfficialPages(page, true);
  await page.goto('/settings?section=general');
  const preload = page.getByRole('switch', { name: '预加载插件数据' });
  await preload.press('Space');
  await expect(preload).toBeChecked();

  const notesLink = page.getByRole('link', { name: '笔记', exact: true });
  const frame = page.locator('iframe[title="笔记"]');
  const heading = frame.contentFrame().locator('h1');
  await notesLink.focus();
  await expect(heading).toHaveText('首屏数据');
  await expect(frame).toBeHidden();
  await heading.evaluate((node) => node.setAttribute('data-preloaded', 'yes'));
  expect(await page.evaluate(() => sessionStorage.getItem('requests.official.notes'))).toBe(
    '["select"]',
  );

  await notesLink.press('Enter');
  await expect(heading).toBeVisible();
  await expect(heading).toHaveAttribute('data-preloaded', 'yes');
  expect(loads).toEqual(['notes']);
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem('requests.official.notes')))
    .toBe('["select","insert"]');

  const notifications = page.getByRole('button', { name: '通知中心', exact: true });
  await notifications.hover();
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem('requests.notifications')))
    .toBe('1');
  await notifications.click();
  await expect(page.getByRole('dialog', { name: '通知中心' }).getByText('示例提醒')).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem('requests.notifications'))).toBe('1');
});

test('retained pages expire after ten minutes in the background and reopening resets the timer', async ({
  page,
}) => {
  await page.clock.install();
  await mockDesktopPreferences(page, ['notes', 'task-list']);
  await mockOfficialPages(page);
  await page.goto('/settings?section=general');
  const retain = page.getByRole('switch', { name: '插件页面缓存' });
  await retain.press('Space');
  await expect(retain).toBeChecked();
  const notes = page.locator('iframe[title="笔记"]');
  const taskList = page.locator('iframe[title="任务清单"]');
  const notesLink = page.getByRole('link', { name: '笔记', exact: true });
  const tasksLink = page.getByRole('link', { name: '任务清单', exact: true });

  await notesLink.click();
  await expect(notes).toBeVisible();
  await tasksLink.click();
  await expect(notes).toBeHidden();
  await page.clock.fastForward(9 * 60_000);
  await expect(notes).toHaveCount(1);
  await notesLink.click();
  await expect(notes).toBeVisible();
  await tasksLink.click();
  await expect(notes).toBeHidden();
  await page.clock.fastForward(2 * 60_000);
  await expect(notes).toHaveCount(1);
  await page.clock.fastForward(8 * 60_000);
  await expect(notes).toHaveCount(0);
  await expect(taskList).toBeVisible();
});

test('official plugin requests host feedback and receives the undo action', async ({ page }) => {
  await mockDesktopPreferences(page, ['notes']);
  await mockOfficialPages(page);
  await page.goto('/notes');
  const frame = page.frameLocator('iframe[title="笔记"]');
  await frame.locator('h1').waitFor();
  await frame.locator('h1').evaluate((node) => {
    window.addEventListener('message', (e) => {
      if (e.data.type === 'islune-notification-action' && e.data.id === 'undo')
        node.textContent = '已撤回';
    });
    window.parent.postMessage(
      {
        type: 'islune-plugin-request',
        id: 'n1',
        command: 'notification_send',
        args: { id: 'undo', title: '笔记已移入回收站', action: '撤回', temporary: true },
      },
      '*',
    );
  });
  const toast = page.locator('[data-slot="toast"]').filter({ hasText: '笔记已移入回收站' });
  await toast.getByRole('button', { name: '撤回' }).click();
  await expect(frame.locator('h1')).toHaveText('已撤回');
});
