import { expect, test, type Page } from '@playwright/test';

async function workspace(page: Page, preferences: Record<string, unknown> = {}) {
  await page.route('https://v1.hitokoto.cn/**', (route) => route.abort());
  await page.addInitScript((initial) => {
    let callback = 0;
    const sample = {
      board: [
        {
          instanceId: 'clock-1',
          widgetId: 'clock',
          pluginId: 'system',
          x: 0,
          y: 0,
          w: 4,
          h: 2,
          settings: {},
        },
        {
          instanceId: 'text-1',
          widgetId: 'text',
          pluginId: 'system',
          x: 4,
          y: 0,
          w: 2,
          h: 2,
          settings: {},
        },
      ],
    };
    const prefs = () => JSON.parse(sessionStorage.getItem('prefs') ?? 'null') ?? initial;
    Object.assign(window, {
      isTauri: true,
      __navAnimations: [] as { key?: string; id?: string }[],
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
        transformCallback: () => ++callback,
        async invoke(command: string, args: Record<string, unknown> = {}) {
          switch (command) {
            case 'plugin:event|listen':
              return args.handler;
            case 'setting_get':
              if (args.key === 'ui.preferences') return prefs();
              return args.key === 'onboarding.completed' ? true : null;
            case 'setting_set':
              if (args.key === 'ui.preferences')
                sessionStorage.setItem('prefs', JSON.stringify(args.value));
              return null;
            case 'plugin_list':
              return [
                {
                  id: 'official.notes',
                  manifest: {
                    entrypoints: { surface: 'embedded', ui: 'ui/index.html' },
                    contributes: { pages: [{ id: 'notes' }] },
                  },
                  name: '笔记',
                  version: '1.0.0',
                  enabled: true,
                  permissions: [],
                },
              ];
            case 'plugin_contributions':
              return {};
            case 'privacy_password_status':
              return { enabled: false, locked: false };
            case 'privacy_status':
              return { captureSupported: true, captureProtected: false };
            case 'sync_status':
              return {
                config: {
                  storageSourceEnabled: true,
                  storageSourceVerification: { state: 'healthy' },
                },
                configured: true,
              };
            case 'notification_list':
              return [];
            case 'dashboard_load':
              return JSON.parse(sessionStorage.getItem('board') ?? 'null') ?? sample;
            case 'dashboard_save':
              sessionStorage.setItem('board', JSON.stringify(args.layouts));
              return args.layouts;
            default:
              return null;
          }
        },
      },
    });
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      if (
        this instanceof HTMLElement &&
        this.closest('.sidebar') &&
        this.dataset.navKey &&
        typeof options === 'object' &&
        options?.id === 'sidebar-reflow'
      )
        (
          window as unknown as { __navAnimations: { key?: string; id?: string }[] }
        ).__navAnimations.push({ key: this.dataset.navKey, id: options.id });
      return animate.call(this, frames, options);
    };
  }, preferences);
  await page.goto('/');
  await expect(page.locator('.widget')).toHaveCount(2);
}

test('removing home hides its sidebar entry with smooth reflow and keeps the saved layout', async ({
  page,
}) => {
  await workspace(page);
  await page.getByRole('button', { name: '编辑主页' }).click();
  await page.getByRole('button', { name: '添加组件', exact: true }).click();
  await page.getByRole('button', { name: '自定义文本 2×2' }).click();
  await page.getByRole('button', { name: '收起主页操作' }).click();
  await expect
    .poll(() =>
      page.evaluate(() => JSON.parse(sessionStorage.getItem('board') ?? '{}').board?.length),
    )
    .toBe(3);

  const sidebar = page.locator('aside.sidebar');
  await expect(sidebar.getByRole('link', { name: '主页' })).toBeVisible();
  await page.goto('/settings?section=home-navigation');
  const remove = page
    .getByRole('region', { name: '主页', exact: true })
    .getByRole('switch', { name: '移除主页' });
  await expect(remove).not.toBeChecked();
  await remove.press('Space');
  await expect(remove).toBeChecked();
  await expect(sidebar.getByRole('link', { name: '主页' })).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as unknown as { __navAnimations: { key?: string; id?: string }[] }
        ).__navAnimations.some(
          (animation) => animation.key === '/notes' && animation.id === 'sidebar-reflow',
        ),
      ),
    )
    .toBe(true);

  await page.goto('/');
  await expect(page).toHaveURL(/\/notes$/);
  expect(
    await page.evaluate(() => JSON.parse(sessionStorage.getItem('board') ?? '{}').board?.length),
  ).toBe(3);

  await page.goto('/settings?section=home-navigation');
  const restore = page
    .getByRole('region', { name: '主页', exact: true })
    .getByRole('switch', { name: '移除主页' });
  await restore.press('Space');
  await expect(restore).not.toBeChecked();
  await expect(sidebar.getByRole('link', { name: '主页' })).toBeVisible();
  await page.goto('/');
  await expect(page.locator('.widget')).toHaveCount(3);
});

test('turning off expanded home warns before deleting out-of-range widgets', async ({ page }) => {
  await workspace(page, { expandDashboard: true });
  await page.evaluate(() => {
    sessionStorage.setItem(
      'board',
      JSON.stringify({
        board: [
          {
            instanceId: 'clock-1',
            widgetId: 'clock',
            pluginId: 'system',
            x: 0,
            y: 10,
            w: 4,
            h: 2,
            settings: {},
          },
          {
            instanceId: 'text-1',
            widgetId: 'text',
            pluginId: 'system',
            x: 0,
            y: 0,
            w: 2,
            h: 2,
            settings: {},
          },
        ],
      }),
    );
  });
  await page.reload();
  await expect(page.locator('.widget')).toHaveCount(2);
  await expect(page.locator('.dashboard-grid')).toHaveClass(/expandable/);
  await page.goto('/settings?section=home-navigation');
  const expand = page
    .getByRole('region', { name: '主页', exact: true })
    .getByRole('switch', { name: '扩展主页摆放范围' });
  await expect(expand).toBeChecked();

  await expand.press('Space');
  const dialog = page.getByRole('dialog', { name: '关闭扩展主页摆放范围？' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('以下 1 个超出固定范围的小组件将被删除');
  await expect(dialog.getByRole('listitem')).toHaveText(['数字时钟']);
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(expand).toBeChecked();
  expect(
    await page.evaluate(() => JSON.parse(sessionStorage.getItem('board') ?? '{}').board?.length),
  ).toBe(2);

  await expand.press('Space');
  await page
    .getByRole('dialog', { name: '关闭扩展主页摆放范围？' })
    .getByRole('button', { name: '继续', exact: true })
    .click();
  await expect(expand).not.toBeChecked();
  await expect
    .poll(() =>
      page.evaluate(() =>
        JSON.parse(sessionStorage.getItem('board') ?? '{}').board?.map(
          (item: { widgetId: string }) => item.widgetId,
        ),
      ),
    )
    .toEqual(['text']);
  await page.goto('/');
  await expect(page.locator('.widget')).toHaveCount(1);
  await expect(page.locator('.dashboard-grid')).not.toHaveClass(/expandable/);

  await page.goto('/settings?section=home-navigation');
  const reopen = page
    .getByRole('region', { name: '主页', exact: true })
    .getByRole('switch', { name: '扩展主页摆放范围' });
  await reopen.press('Space');
  await expect(reopen).toBeChecked();
  await reopen.press('Space');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(reopen).not.toBeChecked();
});

test('expanded home scrolls, grows rows slowly at the bottom and shrinks unused rows', async ({
  page,
}) => {
  await workspace(page, { expandDashboard: true });
  const grid = page.locator('.dashboard-grid');
  const board = page.locator('.dashboard-board');
  const clock = grid.locator('[data-id=clock]');
  await expect(grid).toHaveClass(/expandable/);
  const initial = (await board.boundingBox())!;
  const gridBox = (await grid.boundingBox())!;
  expect(await grid.evaluate((element) => element.scrollHeight - element.clientHeight)).toBe(0);

  await page.getByRole('button', { name: '编辑主页' }).click();
  await expect(grid).toHaveCSS('background-image', 'none');
  await expect(board).toHaveCSS('background-image', /radial-gradient/);
  const start = (await clock.boundingBox())!;
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(gridBox.x + gridBox.width - 100, gridBox.y + gridBox.height - 10, {
    steps: 10,
  });
  await page.waitForTimeout(220);
  expect((await board.boundingBox())!.height).toBeCloseTo(initial.height, 0);
  await expect
    .poll(async () => (await board.boundingBox())!.height)
    .toBeGreaterThan(initial.height + 40);
  const grown = (await board.boundingBox())!.height;
  expect(grown).toBeLessThan(initial.height + 480);
  await page.mouse.up();
  await page.getByRole('button', { name: '收起主页操作' }).click();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const saved = JSON.parse(sessionStorage.getItem('board') ?? '{}').board as
          { widgetId: string; y: number; page?: number }[] | undefined;
        const clock = saved?.find((item) => item.widgetId === 'clock');
        return clock ? { page: clock.page, low: clock.y >= 10 } : undefined;
      }),
    )
    .toEqual({ page: 0, low: true });
  expect((await board.boundingBox())!.height).toBeGreaterThan(initial.height + 40);
  await expect
    .poll(() => grid.evaluate((element) => element.scrollHeight - element.clientHeight))
    .toBeGreaterThan(40);

  await page.getByRole('button', { name: '编辑主页' }).click();
  await grid.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  const currentGrid = (await grid.boundingBox())!;
  const low = (await clock.boundingBox())!;
  await page.mouse.move(low.x + low.width / 2, low.y + low.height / 2);
  await page.mouse.down();
  await page.mouse.move(currentGrid.x + currentGrid.width - 100, currentGrid.y + 10, { steps: 10 });
  await expect.poll(() => grid.evaluate((element) => element.scrollTop)).toBe(0);
  await page.mouse.up();
  await page.getByRole('button', { name: '收起主页操作' }).click();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const saved = JSON.parse(sessionStorage.getItem('board') ?? '{}').board as
          { widgetId: string; y: number }[] | undefined;
        return saved?.find((item) => item.widgetId === 'clock')?.y;
      }),
    )
    .toBe(0);
  await expect.poll(async () => (await board.boundingBox())!.height).toBeCloseTo(initial.height, 0);
});
