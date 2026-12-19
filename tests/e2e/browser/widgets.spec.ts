import { expect, test, type Page } from '@playwright/test';

async function workspace(page: Page, custom = false, allowQuotes = false) {
  if (!allowQuotes) await page.route('https://v1.hitokoto.cn/**', (r) => r.abort());
  await page.addInitScript((custom) => {
    let callback = 0;
    const read = () => JSON.parse(sessionStorage.getItem('board') ?? 'null');
    const widget = (id: string, x: number, y: number, w = 3) => ({
      instanceId: id,
      widgetId: id,
      pluginId: 'system',
      x,
      y,
      w,
      h: 2,
      settings: {},
    });
    const sample = {
      board: [
        widget('sync', 0, 0),
        widget('protection', 3, 0),
        widget('notifications', 6, 0),
        widget('storage', 0, 2),
        widget('database', 3, 2, 2),
        widget('photo', 6, 2),
      ],
    };
    Object.assign(window, {
      isTauri: true,
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
        transformCallback: () => ++callback,
        async invoke(command: string, args: Record<string, unknown> = {}) {
          switch (command) {
            case 'plugin:event|listen':
              return args.handler;
            case 'setting_set':
              if (args.key === 'ui.preferences')
                sessionStorage.setItem('prefs', JSON.stringify(args.value));
              return null;
            case 'setting_get':
              if (args.key === 'ui.preferences')
                return JSON.parse(
                  sessionStorage.getItem('prefs') ?? '{"theme":"light","collapsed":true}',
                );
              return args.key === 'onboarding.completed' ? true : null;
            case 'privacy_password_status':
              return { enabled: false, locked: false, retrySeconds: 0 };
            case 'plugin_list':
              if (sessionStorage.getItem('fixture-task'))
                return [
                  {
                    id: 'official.task-list',
                    name: '任务清单',
                    version: '1.0.0',
                    enabled: true,
                    permissions: [],
                    manifest: { entrypoints: { ui: 'ui/index.html' } },
                  },
                ];
              return sessionStorage.getItem('fixture-plugin')
                ? [
                    {
                      id: 'test.dissolve',
                      name: '示例',
                      version: '1.0.0',
                      enabled: true,
                      permissions: [],
                    },
                  ]
                : [];
            case 'plugin_uninstall':
              sessionStorage.removeItem('fixture-plugin');
              return null;
            case 'service_request': {
              if (args.operation === 'taskList.complete' || args.operation === 'taskList.undo') {
                sessionStorage.setItem('task-action', JSON.stringify(args.payload));
                sessionStorage.setItem(
                  'task-done-' + (args.payload as { id: string }).id,
                  String(args.operation === 'taskList.complete'),
                );
                return { version: 3 };
              }
              const due_date = new Date().toLocaleDateString('en-CA', {
                timeZone: 'Asia/Shanghai',
              });
              return {
                tasks: [
                  {
                    id: 't2',
                    version: 1,
                    priority: 3,
                    title: '预约还书',
                    completed: sessionStorage.getItem('task-done-t2') === 'true',
                    due_date,
                  },
                  {
                    id: 't1',
                    version: 2,
                    priority: 1,
                    title: '校对文稿',
                    due_date,
                    completed: sessionStorage.getItem('task-done-t1') === 'true',
                  },
                ],
              };
            }
            case 'plugin_contributions':
              if (sessionStorage.getItem('fixture-task'))
                return {
                  widgets: [
                    {
                      pluginId: 'official.task-list',
                      id: 'today-tasks',
                      name: '今日待办',
                      defaultSize: { w: 4, h: 5 },
                      group: '待办',
                    },
                    {
                      pluginId: 'official.task-list',
                      id: 'task-progress',
                      name: '任务进度',
                      group: '统计',
                      defaultSize: { w: 2, h: 2 },
                      preview: { value: '75%', progress: 75 },
                    },
                  ],
                };
              return {};
            case 'dashboard_load':
              return read() ?? (custom ? sample : {});
            case 'dashboard_save':
              sessionStorage.setItem('board', JSON.stringify(args.layouts));
              return args.layouts;
            case 'dashboard_image':
              if (args.encoded) {
                const n = Number(sessionStorage.getItem('photo-count')) + 1;
                const id = 'photo-' + n;
                sessionStorage.setItem('photo-count', String(n));
                sessionStorage.setItem(id, String(args.encoded));
                return { id };
              }
              return {
                dataUrl: 'data:image/webp;base64,' + sessionStorage.getItem(String(args.id)),
              };
            case 'data_storage_analysis':
              return {
                totalBytes: sessionStorage.getItem('large-data') ? 15555000000 : 12000000,
                categories: [{ id: 'database', bytes: 3000000 }],
                database: {
                  Ok: {
                    pageSize: 1000,
                    pageCount: sessionStorage.getItem('large-data') ? 9845678 : 3000,
                    tableBytes: 2400000,
                    indexBytes: 600000,
                    freeBytes: 0,
                    internalBytes: 0,
                  },
                },
              };
            case 'privacy_status':
              return {
                captureSupported: true,
                captureProtected: sessionStorage.getItem('protected') === 'true',
              };
            case 'privacy_set_capture_protection':
              sessionStorage.setItem('protected', String(args.enabled));
              return false;
            case 'sync_status':
              return {
                config: {
                  storageSourceEnabled: true,
                  storageSourceVerification: { state: 'healthy' },
                },
                configured: true,
                lastSyncAt: sessionStorage.getItem('sync'),
              };
            case 'sync_now':
              sessionStorage.setItem('sync', new Date().toISOString());
              return { issues: null };
            case 'notification_list':
              return [
                {
                  id: 'demo',
                  title: '工作进度',
                  source: 'core',
                  body: '示例消息',
                  read: false,
                  type: 0,
                  createdAt: new Date().toISOString(),
                },
              ];
            default:
              return null;
          }
        },
      },
    });
  }, custom);
  await page.goto('/');
  await expect(page.locator('.widget')).toHaveCount(custom ? 6 : 7);
}
test('widget board snaps, auto-saves on exit, replaces, dismisses and drops into trash', async ({
  page,
}) => {
  await workspace(page);
  const grid = page.locator('.dashboard-grid'),
    clock = grid.locator('[data-id=clock]');
  await page.getByRole('button', { name: '编辑主页' }).click();
  await page.getByRole('button', { name: '添加组件', exact: true }).click();
  await page.getByRole('button', { name: '图片 2×2' }).click();
  await expect(grid.locator('.widget')).toHaveCount(8);
  const square = (await grid.locator('[data-id=dial]').boundingBox())!;
  expect(square.width).toBeLessThanOrEqual(160);
  expect(square.height).toBeLessThanOrEqual(160);
  const grip = clock.locator('[data-corner=se]');
  const start = (await grip.boundingBox())!;
  const before = (await clock.boundingBox())!;
  await page.mouse.move(start.x + 11, start.y + 11);
  await page.mouse.down();
  await page.mouse.move(start.x - 70, start.y + 11, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await clock.boundingBox())!.width).toBeLessThan(before.width - 50);
  await page.getByRole('button', { name: '收起主页操作' }).click();
  await expect
    .poll(() =>
      page.evaluate(() => JSON.parse(sessionStorage.getItem('board') ?? '{}').board?.[0]?.w),
    )
    .toBe(3);
  await page.reload();
  await expect(clock).toBeVisible();
  await expect(clock.locator('.date-label')).toContainText('星期');
  await expect(clock.locator('.date-label svg')).toBeVisible();
  await expect(clock.locator('time')).toBeVisible();
  await expect(clock.locator('.day-scale')).toHaveCount(0);
  await clock.click({ button: 'right' });
  await expect(clock).toHaveAttribute('data-selected', 'true');
  await page.mouse.click(100, 95);
  await expect(page.getByRole('menu')).toBeHidden();
  await clock.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '替换小组件' }).click();
  await page.getByRole('button', { name: '数据库存储 2×2' }).click();
  await expect(clock).toHaveCount(0);
  await page.getByRole('button', { name: '编辑主页' }).click();
  const card = grid.locator('[data-id=database]');
  const pos = (await card.boundingBox())!,
    trash = (await page.locator('.trash-target').boundingBox())!;
  await page.mouse.move(pos.x + 30, pos.y + 30);
  await page.mouse.down();
  await page.mouse.move(trash.x + 48, trash.y + 40, { steps: 10 });
  await expect(page.locator('.trash-haze')).toHaveAttribute('data-hot', 'true');
  await page.mouse.up();
  await expect(card).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: '编辑主页' })).toBeVisible();
  await page.setViewportSize({ width: 780, height: 600 });
  await expect
    .poll(() => page.locator('main.content').evaluate((el) => el.scrollHeight - el.clientHeight))
    .toBe(0);
});
test('system widgets use the desktop services and store only an image reference', async ({
  page,
}) => {
  await workspace(page, true);
  await expect(page.locator('[data-id=storage]')).toContainText('12.00 MB');
  await expect(page.locator('[data-id=database]')).toContainText('3.00 MB');
  for (const id of ['storage', 'database']) {
    const track = page.locator('[data-id=' + id + '] .storage-track');
    await track.hover();
    await expect(track).toHaveCSS('animation-name', 'reveal-meter');
    await expect(track.locator('i').first()).toHaveCSS('animation-name', 'none');
  }
  await expect(page.locator('[data-id=storage] .storage-ring')).toContainText('25%');
  await expect(page.locator('[data-id=database] .storage-ring')).toContainText('100%');
  await expect(page.locator('[data-id=storage] .storage-ring svg')).toBeVisible();
  await page.getByRole('button', { name: '立即同步' }).click();
  await expect(page.locator('[data-id=sync]')).toContainText('同步成功');
  const slash = page.locator('.shield-slash:not(.shield-gap)');
  await expect(slash).toHaveCSS('opacity', '1');
  await page.getByRole('button', { name: '开启防截屏' }).click();
  await expect(page.locator('[data-id=protection]')).toContainText('已开启');
  await expect(slash).toHaveCSS('opacity', '0');
  await expect(slash).toHaveCSS('stroke-dashoffset', '1px');
  await page.getByRole('button', { name: '关闭防截屏' }).click();
  await expect(slash).toHaveCSS('stroke-dashoffset', '0px');
  await expect(slash).toHaveCSS('opacity', '1');
  await expect(page.locator('[data-id=notifications]')).toContainText('工作进度');
  await page.getByRole('button', { name: '打开通知中心' }).click();
  await expect(page.getByRole('heading', { name: '通知中心' })).toBeVisible();
  await page.keyboard.press('Escape');
  const file = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: '导入图片' }).click();
  await (
    await file
  ).setFiles({
    name: 'a.png',
    mimeType: 'image/png',
    buffer: await page.locator('[data-id=sync]').screenshot(),
  });
  await expect(page.getByAltText('主页图片')).toBeVisible();
  const saved = await page.evaluate(() => sessionStorage.getItem('board'));
  expect(saved).toContain('photo-1');
  expect(saved).not.toContain('base64');
  await page.reload();
  await expect(page.getByAltText('主页图片')).toBeVisible();
  await page.evaluate(() => sessionStorage.setItem('large-data', 'true'));
  await page.setViewportSize({ width: 780, height: 600 });
  await page.reload();
  const reading = page.locator('[data-id=database] .storage-reading');
  await expect(reading).toContainText('9.85 GB');
  await expect
    .poll(() => reading.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    .toBe(true);
});

test('widget drag can cross the viewport, corner size follows fractional travel and respects minima', async ({
  page,
}) => {
  await workspace(page);
  const clock = page.locator('.widget[data-id=clock]');
  await page.getByRole('button', { name: '编辑主页' }).click();
  const original = (await clock.boundingBox())!;
  const grip = (await clock.locator('[data-corner=se]').boundingBox())!;
  await page.mouse.move(grip.x + 10, grip.y + 10);
  await page.mouse.down();
  await page.mouse.move(grip.x - 10, grip.y + 10);
  await expect
    .poll(async () => (await clock.boundingBox())!.width)
    .toBeCloseTo(original.width - 20, 0);
  await page.mouse.move(grip.x - 280, grip.y - 105);
  await expect(clock.locator('.widget-dimensions')).toHaveText('3 × 2');
  await page.mouse.up();
  await expect
    .poll(async () => (await clock.boundingBox())!.width)
    .toBeCloseTo((original.width + 12) * 0.75 - 12, 0);
  await clock.press('Shift+ArrowLeft');
  await expect
    .poll(async () => (await clock.boundingBox())!.width)
    .toBeCloseTo((original.width + 12) * 0.75 - 12, 0);
  await page.mouse.move(original.x + 48, original.y + 30);
  await page.mouse.down();
  await page.mouse.move(4, 4);
  await expect.poll(async () => (await clock.boundingBox())!.x).toBeCloseTo(-44, 0);
  await expect.poll(async () => (await clock.boundingBox())!.y).toBeCloseTo(-26, 0);
  await page.mouse.up();
  await expect.poll(async () => (await clock.boundingBox())!.x).toBeCloseTo(original.x, 0);
  await expect.poll(async () => (await clock.boundingBox())!.y).toBeCloseTo(original.y, 0);
});

test('widget deletion dissolves once, supports undo, and respects reduced motion', async ({
  page,
}) => {
  await workspace(page);
  const clock = page.locator('.widget[data-id=clock]');
  await page.evaluate(() => {
    const observer = new MutationObserver((records) => {
      for (const record of records)
        for (const node of record.addedNodes) {
          if (node instanceof HTMLCanvasElement && node.matches('.widget-particles')) {
            document.body.dataset.dissolves = String(
              Number(document.body.dataset.dissolves ?? 0) + 1,
            );
          }
        }
    });
    observer.observe(document.body, { childList: true });
  });
  await clock.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '删除小组件' }).click();
  await expect(clock).toHaveCount(0);
  await expect(page.locator('body')).toHaveAttribute('data-dissolves', '1');
  await expect(page.locator('.widget-particles')).toHaveCount(0);
  await page.getByRole('button', { name: '编辑主页' }).click();
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(clock).toBeVisible();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await clock.press('Delete');
  await expect(clock).toHaveCount(0);
  await expect(page.locator('body')).toHaveAttribute('data-dissolves', '1');
});

test('widget particles also appear after successful plugin removal', async ({ page }) => {
  await workspace(page);
  await page.evaluate(() => sessionStorage.setItem('fixture-plugin', '1'));
  await page.goto('/settings?section=plugins');
  await page.getByRole('button', { name: '示例 · 卸载', exact: true }).click();
  await expect(page.locator('.widget-particles')).toHaveCount(0);
  await page.getByRole('button', { name: '确认卸载', exact: true }).click();
  await expect(page.locator('.widget-particles')).toHaveCount(1);
  await expect(page.locator('[data-plugin-id="test.dissolve"]')).toHaveCount(0);
  await expect(page.locator('.widget-particles')).toHaveCount(0);
});

test('widgets animate their own details without zooming the card', async ({ page }) => {
  await workspace(page);
  for (const [id, detail, name] of [
    ['clock', '.digital time span', 'pulse-colon'],
    ['dial', '.tick-mark', 'sweep-dial'],
    ['year', '.elapsed-track', 'reveal-meter'],
    ['sync', '.sync-widget strong svg', 'orbit-sync'],
  ]) {
    const card = page.locator('.widget[data-id="' + id + '"]');
    await card.hover();
    await expect(card.locator(detail).first()).toHaveCSS('animation-name', name);
    if (id === 'clock' || id === 'dial')
      await expect(card.locator(detail).first()).toHaveCSS('animation-iteration-count', 'infinite');
    await expect(card.locator('.tile-content')).toHaveCSS('transform', 'none');
  }
  const shield = page.locator('.protection');
  await shield.hover();
  const waves = () =>
    shield.evaluate((el) =>
      ['::before', '::after'].map((p) => getComputedStyle(el, p).animationIterationCount),
    );
  await expect.poll(waves).toEqual(['infinite', 'infinite']);
  await page.mouse.move(3, 3);
  await expect.poll(waves).toEqual(['1', '1']);
  await shield.hover();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect
    .poll(() => shield.evaluate((el) => getComputedStyle(el, '::before').animationName))
    .toBe('none');
  await expect(page.locator('.sync-widget strong svg')).toHaveCSS('animation-name', 'none');
});

test('widget year precision cycles independently, fits and persists on reload', async ({
  page,
}) => {
  await workspace(page);
  const value = page.locator('.elapsed-value');
  const button = page.getByRole('button', { name: /今年已过/ });
  const initialSize = await value
    .locator('b')
    .evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  for (const places of [1, 2, 3, 4, 5, 6]) {
    await button.click();
    await expect(value.locator('[data-show=true]')).toHaveCount(places + 1);
  }
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          JSON.parse(sessionStorage.getItem('board') ?? '{}').board?.find(
            (x: { widgetId: string }) => x.widgetId === 'year',
          )?.settings.precision,
      ),
    )
    .toBe(6);
  await page.reload();
  await expect(value.locator('[data-show=true]')).toHaveCount(7);
  const reading = await button.getAttribute('aria-label');
  await expect.poll(() => button.getAttribute('aria-label')).not.toBe(reading);
  await expect(button).toHaveAttribute('aria-label', /今年已过 \d+\.\d{6}%/);
  expect(
    await value.locator('b').evaluate((el) => parseFloat(getComputedStyle(el).fontSize)),
  ).toBeLessThan(initialSize);
  await page.setViewportSize({ width: 780, height: 600 });
  await expect
    .poll(() => value.locator('b').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    .toBe(true);
  expect(await value.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await button.click();
  await expect(value.locator('[data-show=true]')).toHaveCount(0);
});

test('widget picker fits seven calendar styles and shows populated previews for older task plugins', async ({
  page,
}) => {
  await workspace(page);
  await page.evaluate(() => sessionStorage.setItem('fixture-task', '1'));
  await page.reload();
  const task = page.locator('.widget[data-id=today-tasks]');
  await expect(task.locator('.compact-line').first()).toContainText('校对文稿');
  await expect(task.locator('.priority-mark').first()).toHaveAttribute('data-priority', '1');
  await expect(task).not.toContainText('查看全部');
  await test.info().attach('legacy-task', {
    body: await task.screenshot({ animations: 'disabled' }),
    contentType: 'image/png',
  });
  await task.getByRole('checkbox', { name: '完成 校对文稿' }).press('Space');
  await expect(task).not.toContainText('校对文稿');
  expect(
    await page.evaluate(() => JSON.parse(sessionStorage.getItem('task-action') ?? 'null')),
  ).toMatchObject({ id: 't1', expectedVersion: 2, completed: true });
  await page.getByRole('button', { name: '编辑主页' }).click();
  await page.getByRole('button', { name: '添加组件', exact: true }).click();
  await expect(page.locator('.dialog-heading .picker-head')).toBeVisible();
  const gallery = page.locator('.widget-gallery');
  await expect(gallery.locator('.example')).toHaveCount(23);
  const dates = gallery.locator('section').filter({ hasText: '日期与进度' }).locator('.example');
  await expect(dates).toHaveCount(7);
  await expect(
    gallery.locator('section').filter({ hasText: '日期与进度' }).locator('[data-id=day-progress]'),
  ).toContainText('今日已过');
  await expect
    .poll(() =>
      dates.evaluateAll(
        (nodes) => new Set(nodes.map((el) => Math.round(el.getBoundingClientRect().bottom))).size,
      ),
    )
    .toBe(1);
  await page.getByText('插件组件', { exact: true }).click();
  const example = gallery.locator('.example-card[data-id=today-tasks]');
  const stats = gallery.locator('.example-card[data-id=task-progress]');
  await expect(stats).toContainText('75%');
  await expect(stats).toContainText('已完成 18');
  await expect(stats).toContainText('未完成 6');
  const today = gallery.locator('.example-card[data-id=today-progress]');
  await expect(today).toContainText('已完成 2');
  await expect(today).toContainText('未完成 3');
  await expect
    .poll(async () => {
      const [left, right] = await Promise.all([example.boundingBox(), stats.boundingBox()]);
      return Math.abs(left!.y + left!.height - (right!.y + right!.height));
    })
    .toBeLessThan(1);
  await expect(example).toContainText('整理会议记录');
  await expect(example).not.toContainText('预约还书');
  await expect(example.locator('.priority-mark')).toHaveCount(3);
  await expect(gallery.getByRole('button', { name: '今日待办 4×2' })).toBeVisible();
  await gallery.getByRole('button', { name: '今日任务进度 3×2' }).click();
  await page.getByRole('button', { name: '收起主页操作' }).click();
  const card = page.locator('.widget[data-id=today-progress]');
  await expect(card).toContainText('50%');
  await expect(card).toContainText('已完成 1');
  await expect(card).toContainText('未完成 1');
  await task.getByRole('checkbox', { name: '完成 预约还书' }).press('Space');
  await expect(card).toContainText('100%');
  await expect(card).toContainText('未完成 0');
});

test('widget daily progress rolls changing digits once per second and respects reduced motion', async ({
  page,
}) => {
  await workspace(page);
  await page.getByRole('button', { name: '编辑主页' }).click();
  await page.getByRole('button', { name: '添加组件', exact: true }).click();
  await page.getByRole('button', { name: '今日已过 3×2' }).click();
  await page.getByRole('button', { name: '收起主页操作' }).click();
  const daily = page.locator('.widget[data-id=day-progress]');
  await expect(daily.locator('button')).toHaveAttribute('aria-label', /今日已过 \d+\.\d{4}%/);
  await expect(daily).not.toContainText(/\d{1,2}:\d{2}/);
  const elapsed = await daily.locator('button').evaluate(
    (el) =>
      new Promise<number>((resolve) => {
        let last = 0;
        const watch = new MutationObserver(() => {
          const now = performance.now();
          if (last) {
            watch.disconnect();
            resolve(now - last);
          }
          last = now;
        });
        watch.observe(el, { attributes: true, attributeFilter: ['aria-label'] });
      }),
  );
  expect(elapsed).toBeGreaterThan(700);
  expect(elapsed).toBeLessThan(1300);
  const changed = daily.locator('.rolling-digit[data-previous]').last();
  await expect(changed).toHaveCSS('animation-name', 'roll-digit');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(changed).toHaveCSS('animation-name', 'none');
});

test('widget daily verses stay stable during a visit, reload from cache and fall back offline', async ({
  page,
}) => {
  let calls = 0;
  await page.route('https://v1.hitokoto.cn/**', (r) =>
    r.fulfill({
      headers: { 'Access-Control-Allow-Origin': '*' },
      json: { hitokoto: '测试金句' + ++calls, from_who: '测试作者' },
    }),
  );
  await page.clock.install({ time: new Date(2026, 3, 1, 12, 0, 0) });
  await workspace(page, false, true);
  const verse = page.locator('.widget[data-id=quote] .verse>span');
  await expect(verse).toContainText('测试金句', { timeout: 10000 });
  const shown = await verse.innerText();
  await page.clock.fastForward(90000);
  expect(await verse.innerText()).toBe(shown);
  await page.reload();
  await expect(verse).toContainText('测试金句');
  expect(calls).toBe(3);
  await page.route('https://v1.hitokoto.cn/**', (r) => r.abort());
  await page.clock.fastForward(86400000);
  await expect(verse).not.toContainText('测试金句');
  await expect(verse).toContainText('——');
});

test('widget custom text saves both axes, cycles on click and scales with the card', async ({
  page,
}) => {
  await workspace(page);
  await page.getByRole('button', { name: '编辑主页' }).click();
  await page.getByRole('button', { name: '添加组件', exact: true }).click();
  await page.getByRole('button', { name: '自定义文本 2×2' }).click();
  const tile = page.locator('.widget[data-id=text]');
  await tile.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '修改文本' }).click();
  const editor = page.getByRole('dialog', { name: '修改文本' });
  await editor.getByRole('textbox').fill('慢慢来\n也很好');
  await editor.getByRole('tab', { name: '靠左' }).click();
  await editor.getByRole('tab', { name: '底部' }).click();
  await editor.getByRole('button', { name: '应用' }).click();
  await page.getByRole('button', { name: '收起主页操作' }).click();
  const area = tile.locator('.personal-text');
  await expect(area).toHaveCSS('text-align', 'left');
  await expect(area).toHaveCSS('justify-content', 'flex-end');
  await tile.click();
  await expect(area).toHaveCSS('text-align', 'center');
  await page.reload();
  await expect(area).toHaveCSS('text-align', 'center');
  await expect(area).toHaveCSS('justify-content', 'flex-end');
  await expect(area.locator('span').first()).toHaveText('慢慢来 也很好');
  await page.getByRole('button', { name: '编辑主页' }).click();
  const size = () => area.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  const before = await size();
  const grip = (await tile.locator('[data-corner=se]').boundingBox())!;
  await page.mouse.move(grip.x + 10, grip.y + 10);
  await page.mouse.down();
  await page.mouse.move(grip.x + 95, grip.y + 95, { steps: 8 });
  await page.mouse.up();
  await expect.poll(size).toBeGreaterThan(before + 3);
});

test('widget photo collage supports six thumbnails, cancellation, dissolution and clearing', async ({
  page,
}) => {
  await workspace(page, true);
  const tile = page.locator('.widget[data-id=photo]');
  const replace = async () => {
    await tile.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '替换图片' }).click();
  };
  const dialog = page.getByRole('dialog', { name: '替换图片' });
  const add = dialog.getByRole('button', { name: '添加图片' });
  const file = {
    name: 'a.png',
    mimeType: 'image/png',
    buffer: await page.locator('[data-id=sync]').screenshot(),
  };
  await replace();
  await dialog.locator('input[type=file]').setInputFiles(Array(7).fill(file));
  await expect(dialog.locator('.personal-images img')).toHaveCount(6);
  await expect(add).toHaveCount(0);
  await dialog.getByRole('button', { name: '删除第 2 张图片' }).click();
  await expect(page.locator('canvas.widget-particles')).toBeAttached();
  await expect(add).toBeVisible();
  await dialog.getByRole('button', { name: '取消' }).click();
  expect(await page.evaluate(() => sessionStorage.getItem('photo-count'))).toBeNull();
  await replace();
  await dialog.locator('input[type=file]').setInputFiles(Array(6).fill(file));
  await expect(dialog.locator('.personal-images img')).toHaveCount(6);
  await dialog.getByRole('button', { name: '应用' }).click();
  await expect(tile.locator('img')).toHaveCount(6);
  await expect(tile.locator('input[type=file]')).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem('board')))
    .toContain('photo-6');
  await page.reload();
  await expect(tile.locator('img')).toHaveCount(6);
  await tile.click();
  await expect(dialog).toHaveCount(0);
  await replace();
  for (let n = 6; n > 0; n--)
    await dialog.getByRole('button', { name: '删除第 ' + n + ' 张图片' }).click();
  await dialog.getByRole('button', { name: '应用' }).click();
  await expect(tile.getByRole('button', { name: '导入图片' })).toBeVisible();
  await page.reload();
  await expect(tile.getByRole('button', { name: '导入图片' })).toBeVisible();
});

test('widget theme follows desktop preferences, preserves other settings and restores system mode', async ({
  page,
}) => {
  await workspace(page);
  await page.getByRole('button', { name: '编辑主页' }).click();
  await page.getByRole('button', { name: '添加组件', exact: true }).click();
  await page.getByRole('button', { name: '界面主题 2×2' }).click();
  await page.getByRole('button', { name: '收起主页操作' }).click();
  const tile = page.locator('.widget[data-id=theme]');
  const strip = tile.locator('.theme-switch');
  const scene = tile.locator('.theme-scene');
  const icon = scene.locator('svg');
  const outline = icon.locator('path').first();
  await expect(icon).toHaveAttribute('data-icon', 'light');
  await expect(icon).toHaveAttribute('fill', 'none');
  await outline.evaluate((path) => {
    path.addEventListener('transitionrun', (event) => {
      if (event instanceof TransitionEvent && event.propertyName === 'd')
        path.dataset.morphing = path.closest('svg')!.dataset.icon;
    });
  });
  const distanceToSelected = () =>
    strip.evaluate((node) => {
      const marker = getComputedStyle(node, '::before');
      const selected = node.querySelector<HTMLElement>('[aria-pressed=true]')!;
      return Math.abs(
        parseFloat(marker.left) + new DOMMatrixReadOnly(marker.transform).m41 - selected.offsetLeft,
      );
    });
  await strip.evaluate((node) => {
    const capture = document.startViewTransition.bind(document);
    document.startViewTransition = (update) => {
      const marker = getComputedStyle(node, '::before');
      const selected = node.querySelector<HTMLElement>('[aria-pressed=true]')!;
      const distance =
        parseFloat(marker.left) + new DOMMatrixReadOnly(marker.transform).m41 - selected.offsetLeft;
      const artwork = node.parentElement!.querySelector('.theme-scene path')!;
      node.dataset.settledAtCapture = String(
        Math.abs(distance) < 0.6 && !artwork.getAnimations().some((a) => a.playState === 'running'),
      );
      return capture(update);
    };
    node.addEventListener('transitionrun', (event) => {
      if (
        event instanceof TransitionEvent &&
        event.pseudoElement === '::before' &&
        event.propertyName === 'transform'
      )
        node.dataset.sliding = 'true';
    });
  });
  await tile.getByRole('button', { name: '深色', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(tile.getByRole('button', { name: '深色', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(strip).toHaveAttribute('data-sliding', 'true');
  await expect(outline).toHaveAttribute('data-morphing', 'dark');
  await expect(icon).toHaveAttribute('data-icon', 'dark');
  await expect(strip).toHaveAttribute('data-settled-at-capture', 'true');
  await expect.poll(distanceToSelected).toBeLessThan(0.6);
  await tile.getByRole('button', { name: '切换至跟随系统' }).click();
  await expect(outline).toHaveAttribute('data-morphing', 'system');
  await expect(icon).toHaveAttribute('data-icon', 'system');
  await expect.poll(distanceToSelected).toBeLessThan(0.6);
  await expect
    .poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem('prefs') ?? 'null')))
    .toEqual({ theme: 'system', collapsed: true });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.reload();
  await expect(tile.locator('.theme-current')).toHaveText('跟随系统');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(icon).toHaveAttribute('data-icon', 'system');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect
    .poll(() =>
      strip.evaluate((node) => parseFloat(getComputedStyle(node, '::before').transitionDuration)),
    )
    .toBeLessThan(0.001);
  await tile.getByRole('button', { name: '浅色', exact: true }).click();
  await expect(icon).toHaveAttribute('data-icon', 'light');
  await expect(outline).toHaveCSS('transition-duration', '0s');
  await expect.poll(distanceToSelected).toBeLessThan(0.6);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});

test('widget photo display options, grain assembly and direct dragging survive save', async ({
  page,
}) => {
  await workspace(page, true);
  const tile = page.locator('.widget[data-id=photo]');
  const dialog = page.getByRole('dialog', { name: '替换图片' });
  const editPhotos = async () => {
    await tile.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '替换图片' }).click();
    await expect(dialog).toBeVisible();
  };
  const apply = async () => {
    await dialog.getByRole('button', { name: '应用' }).click();
    await expect(dialog).toBeHidden();
  };
  await editPhotos();
  const files = await Promise.all(
    ['sync', 'storage', 'protection'].map(async (id) => ({
      name: id + '.png',
      mimeType: 'image/png',
      buffer: await page.locator('[data-id=' + id + ']').screenshot(),
    })),
  );
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      if (document.querySelector('.photo-grains')) {
        sessionStorage.setItem('assembled', 'true');
        observer.disconnect();
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
  await dialog.locator('input[type=file]').setInputFiles(files);
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('assembled'))).toBe('true');
  const thumbs = dialog.locator('.personal-thumbnail');
  await expect(thumbs).toHaveCount(3);
  // Measure both slots in the same layout pass while the dialog recentres around the preview.
  const row = await dialog.locator('.personal-images').evaluate((node) =>
    Array.from(node.querySelectorAll<HTMLElement>('.personal-thumbnail,.photo-add'), (tile) => ({
      x: tile.offsetLeft,
      y: tile.offsetTop,
      width: tile.offsetWidth,
      add: tile.classList.contains('photo-add'),
    })),
  );
  expect(row.map((tile) => tile.add)).toEqual([false, false, false, true]);
  expect(row[3].x).toBeGreaterThan(row[2].x + row[2].width);
  expect(row[3].y).toBe(row[2].y);
  for (const [label, fit] of [
    ['拉伸填满', 'fill'],
    ['裁剪填满', 'cover'],
    ['完整显示', 'contain'],
  ]) {
    await dialog.getByRole('tab', { name: label }).click();
    await expect(dialog.locator('.photo-collage img').first()).toHaveCSS('object-fit', fit);
  }
  await apply();
  await page.reload();
  await expect(tile.locator('.photo-collage img').first()).toHaveCSS('object-fit', 'contain');
  await editPhotos();
  await dialog.getByRole('tab', { name: '拖动切换' }).click();
  await expect(dialog.locator('.photo-swipe')).toBeVisible();
  await apply();
  await page.reload();
  const frame = tile.locator('.photo-swipe');
  const track = frame.locator('.photo-track');
  const dots = frame.locator('.photo-dots');
  await expect(dots).toBeHidden();
  // Read the transition origin on the first frame, before the controls reach their resting position.
  await dots.evaluate((node) => {
    const recordEntry = (event: TransitionEvent) => {
      if (event.target !== node || event.propertyName !== 'transform') return;
      const y = new DOMMatrixReadOnly(getComputedStyle(node).transform).m42;
      node.dataset.entrySide = y > 0 ? 'bottom' : 'top';
      node.removeEventListener('transitionrun', recordEntry);
    };
    node.addEventListener('transitionrun', recordEntry);
  });
  await expect(frame).toHaveCSS('overflow', 'hidden');
  await expect(frame).not.toHaveCSS('border-radius', '0px');
  await expect(track.locator('img')).toHaveCount(3);
  const offset = () =>
    track.evaluate((node) => new DOMMatrixReadOnly(getComputedStyle(node).transform).m41);
  // Let the entrance scale finish before comparing viewport coordinates with CSS translations.
  await tile.locator('.tile-content').evaluate(async (node) => {
    await Promise.all(node.getAnimations().map((animation) => animation.finished));
  });
  const box = (await frame.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.8, box.y + 35);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.4, box.y + 35, { steps: 6 });
  await expect(dots).toHaveCSS('opacity', '1');
  await expect(dots).toHaveAttribute('data-entry-side', 'bottom');
  const pulled = -(await offset()) / box.width;
  expect(pulled).toBeGreaterThan(0.32);
  expect(pulled).toBeLessThan(0.39);
  await page.mouse.up();
  await expect.poll(async () => Math.abs((await offset()) + box.width)).toBeLessThan(1);
  await expect(frame.getByRole('button', { name: '显示第 2 张图片' })).toHaveAttribute(
    'aria-current',
    'true',
  );
  await expect(dots).toBeHidden();
  await frame.press('ArrowRight');
  await expect(dots).toHaveCSS('opacity', '1');
  await expect.poll(async () => Math.abs((await offset()) + box.width * 2)).toBeLessThan(1);
  await page.mouse.move(box.x + 20, box.y + 35);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.8, box.y + 35, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => Math.abs((await offset()) + box.width)).toBeLessThan(1);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(track).toHaveCSS('transition-duration', '0s');
  await frame.getByRole('button', { name: '显示第 1 张图片' }).click();
  await expect.poll(offset).toBe(0);
  await expect(dots).toBeHidden();
  await page.getByRole('button', { name: '编辑主页' }).click();
  await page.mouse.move(box.x + box.width * 0.8, box.y + 35);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.3, box.y + 35, { steps: 6 });
  expect(await offset()).toBe(0);
  await page.mouse.up();
  expect(await page.evaluate(() => sessionStorage.getItem('photo-count'))).toBe('3');
});

test('widget text font and size preview, persist and return to automatic sizing', async ({
  page,
}) => {
  await workspace(page);
  const tile = page.locator('.widget[data-id=clock]');
  await tile.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '替换小组件' }).click();
  await page.getByRole('button', { name: '自定义文本 2×2' }).click();
  const text = page.locator('.widget[data-id=text]');
  const edit = async () => {
    await text.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '修改文本' }).click();
  };
  const dialog = page.getByRole('dialog', { name: '修改文本' });
  await edit();
  await dialog.getByRole('textbox').fill('山间');
  await dialog.locator('.islune-select [data-slot=select-trigger]').click();
  await page.getByRole('option', { name: '楷体' }).click();
  const slider = dialog.getByRole('slider', { name: '字号' });
  await slider.press('Home');
  await slider.press('ArrowRight');
  await expect(dialog.locator('.text-preview .personal-text')).toHaveCSS('font-size', '11px');
  await dialog.getByRole('button', { name: '应用' }).click();
  await text.click();
  await page.reload();
  const label = text.locator('.personal-text');
  await expect(label).toHaveCSS('font-size', '11px');
  await expect(label).toHaveCSS('font-family', /KaiTi/);
  await edit();
  await dialog.getByRole('button', { name: '恢复自动字号' }).click();
  await dialog.getByRole('button', { name: '应用' }).click();
  await expect
    .poll(() => label.evaluate((node) => parseFloat(getComputedStyle(node).fontSize)))
    .toBeGreaterThan(20);
});
