import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    let items = [
      {
        id: 'download',
        title: '正在下载更新包',
        body: 'Islune v1.6.0',
        type: 1,
        version: '1.6.0',
        priority: 0,
      },
      {
        id: 'failure',
        title: '自动检查更新失败',
        body: '无法连接到更新服务器，请检查网络连接后重试。',
        kind: 'error',
        action: 'check',
        type: 2,
      },
      {
        id: 'task',
        title: '任务即将到期',
        body: '整理本周的产品反馈',
        resourceRef: { pluginId: 'official.task-list', resourceId: 'abc' },
        type: 2,
      },
      {
        id: 'ordinary',
        title: '工作区备份已完成',
        body: '今天的备份已保存到本地。',
        kind: 'success',
        type: 0,
      },
      { id: 'info', title: '专注完成', body: '起身休息一下吧。', type: 0 },
    ].map((n, i) => ({
      ...n,
      createdAt: new Date(Date.now() - i * 600000).toISOString(),
      source: n.resourceRef?.pluginId ?? 'Islune',
      read: i > 2,
    }));
    const callbacks: ((event: unknown) => void)[] = [];
    const label = location.search === '?popup' ? 'notification-popup' : 'main';
    Object.assign(window, {
      isTauri: true,
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label }, currentWebview: { label } },
        transformCallback: (callback: (event: unknown) => void) => callbacks.push(callback),
        async invoke(
          command: string,
          args: {
            key?: string;
            value?: unknown;
            id?: string;
            ids?: string[];
            message?: unknown;
            event?: string;
            handler?: number;
          } = {},
        ) {
          switch (command) {
            case 'plugin:event|listen':
              if (args.event === 'desktop-update-status' && args.handler) {
                const receive = callbacks[args.handler - 1];
                window.addEventListener('test-progress', () =>
                  receive({
                    payload: {
                      progress: 52,
                      update: { version: '1.6.0', changes: {} },
                      preferences: {},
                    },
                  }),
                );
              }
              return 1;
            case 'privacy_password_status':
              return { enabled: false, locked: false };
            case 'setting_get':
              if (args.key === 'ui.developerMode')
                return sessionStorage.getItem(args.key) === 'true';
              return args.key === 'onboarding.completed' ? true : null;
            case 'setting_set':
              if (args.key === 'ui.developerMode')
                sessionStorage.setItem(args.key, String(args.value));
              return;
            case 'plugin_list':
              return [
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
            case 'plugin_contributions':
              return {};
            case 'desktop_update_status':
              return { progress: 42, update: { version: '1.6.0', changes: {} }, preferences: {} };
            case 'notification_popup_snapshot':
              return { items: [items[0], { ...items[2], resource: items[2].resourceRef }] };
            case 'notification_popup_action':
              sessionStorage.setItem('closed', String(args.id));
              return;
            case 'notification_snapshot':
              return { unread: items.filter((n) => !n.read).length, pending: [] };
            case 'notification_list':
              return structuredClone(items);
            case 'notification_delete':
              items = items.filter((n) => n.id !== args.id && !args.ids?.includes(n.id));
              return;
            case 'notification_read':
              items.forEach((n) => {
                if (!args.id || n.id === args.id) n.read = true;
              });
              return;
            case 'notification_send':
              sessionStorage.setItem('sent', JSON.stringify(args.message));
              return true;
            default:
              return null;
          }
        },
      },
    });
    localStorage.setItem(
      'islune.software-update.snooze',
      '1.6.0:' + new Date().toLocaleDateString('en-CA'),
    );
  });
});
test('notification center filters history, marks and deletes entries and updates the badge', async ({
  page,
}) => {
  await page.goto('/settings');
  const bell = page.getByRole('button', { name: '通知中心', exact: true });
  await expect(bell.locator('i')).toBeVisible();
  await bell.click();
  const panel = page.getByRole('dialog', { name: '通知中心' });
  await expect(panel.getByRole('article')).toHaveCount(5);
  await expect(panel.locator('.software-update-progress .storage-rolling-value')).toHaveText('42');
  const bar = panel.getByRole('progressbar');
  await expect(bar).toHaveAttribute('aria-valuenow', '42');
  await expect(bar.locator('[data-slot="progress-bar-fill"]')).toBeVisible();
  await expect(panel.getByRole('button', { name: '全部标记为已读' })).toHaveClass(
    /button--outline/,
  );
  await panel.screenshot({ path: '.test-runtime/notifications.png', animations: 'disabled' });
  await panel.getByRole('tab', { name: '已读', exact: true }).click();
  const list = panel.locator('.notice-list');
  await expect(list).toHaveCSS('overflow-x', 'hidden');
  await expect(list).toHaveCSS('overflow-y', 'auto');
  await expect(panel.getByRole('article')).toHaveCount(2);
  await expect(panel.locator('.notice-list')).toHaveCSS('opacity', '1');
  await panel.getByRole('button', { name: '删除通知 专注完成' }).click();
  await expect(panel.getByRole('article')).toHaveCount(1);
  await panel.getByRole('tab', { name: '未读', exact: true }).click();
  await expect(panel.getByRole('article')).toHaveCount(3);
  await panel.getByText('自动检查更新失败').click();
  await expect(panel.getByRole('article')).toHaveCount(2);
  await panel.getByRole('button', { name: '全部标记为已读' }).click();
  await expect(panel.getByText('没有未读通知').first()).toBeVisible();
  await expect(bell.locator('i')).toHaveCount(0);
  await panel.getByRole('tab', { name: '全部', exact: true }).click();
  await panel.getByRole('button', { name: '查看任务' }).click();
  await expect(page).toHaveURL(/task-list\?id=abc/);
});
test('download percentages roll and clearing affects only the selected tab', async ({ page }) => {
  await page.goto('/settings');
  const bell = page.getByRole('button', { name: '通知中心', exact: true });
  await bell.click();
  const panel = page.getByRole('dialog', { name: '通知中心' });
  const clear = panel.getByRole('button', { name: '清空', exact: true });
  const tab = (name: string) => panel.getByRole('tab', { name, exact: true });
  await expect(panel.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '42');
  await page.evaluate(() => window.dispatchEvent(new Event('test-progress')));
  await expect(panel.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '52');
  await expect(panel.locator('.storage-digit-glyph[data-roll-in]').first()).toBeAttached();
  await panel.locator('.notice-list').evaluate((el) => (el.scrollTop = el.scrollHeight));
  await tab('已读').click();
  await expect(panel.getByRole('article')).toHaveCount(2);
  await expect(panel.locator('.notice-overlay')).toHaveCount(0);
  await clear.click();
  await expect(panel.locator('canvas.notice-overlay')).toBeAttached();
  await expect(panel.getByText('没有已读通知')).toBeVisible();
  await expect(clear).toBeDisabled();
  await tab('全部').click();
  await expect(panel.getByRole('article')).toHaveCount(3);
  await tab('未读').click();
  await tab('全部').click();
  await tab('未读').click();
  await expect(panel.locator('.notice-overlay')).toHaveCount(0);
  await clear.click();
  await expect(panel.getByText('没有未读通知')).toBeVisible();
  await expect(bell.locator('i')).toHaveCount(0);
  await tab('全部').click();
  await expect(panel.getByText('暂无通知')).toBeVisible();
});

test('dissolved notifications stay hidden until the list finishes closing the gap', async ({
  page,
}) => {
  await page.goto('/settings');
  await page.getByRole('button', { name: '通知中心', exact: true }).click();
  const panel = page.getByRole('dialog', { name: '通知中心' });
  await expect(panel.getByRole('article')).toHaveCount(5);
  for (const action of ['删除通知 正在下载更新包', '清空']) {
    const ids = await panel
      .locator('.notice-list article')
      .evaluateAll(
        (rows, all) =>
          rows
            .map((row) => row.getAttribute('data-notice-id')!)
            .filter((id) => all || id === 'download'),
        action === '清空',
      );
    expect(ids.length).toBeGreaterThan(0);
    await panel.getByRole('button', { name: action, exact: true }).click();
    const canvas = panel.locator('canvas.notice-overlay');
    await expect(canvas).toBeAttached();
    const flashes = await panel.evaluate(async (root, removed) => {
      const visible = new Set<string>();
      let finishedAt = 0;
      // Scan by ID across the entire panel, including replacement DOM nodes and
      // overlay copies. Keep checking through the empty-state and layout transitions.
      while (!finishedAt || performance.now() - finishedAt < 350) {
        await new Promise(requestAnimationFrame);
        if (root.querySelector('canvas.notice-overlay')) continue;
        finishedAt ||= performance.now();
        for (const row of root.querySelectorAll<HTMLElement>('[data-notice-id]')) {
          const id = row.dataset.noticeId!;
          if (!removed.includes(id)) continue;
          const style = getComputedStyle(row);
          if (style.visibility !== 'hidden' && Number(style.opacity) > 0) visible.add(id);
        }
      }
      return [...visible];
    }, ids);
    expect(flashes).toEqual([]);
    if (action !== '清空') {
      await expect(panel.getByRole('article')).toHaveCount(4);
      await panel.locator('.notice-list').evaluate((list) => (list.scrollTop = list.scrollHeight));
    }
  }
  await expect(panel.getByText('暂无通知')).toBeVisible();
});

test('notification tabs support keyboard navigation with reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/settings');
  await page.getByRole('button', { name: '通知中心', exact: true }).click();
  const panel = page.getByRole('dialog', { name: '通知中心' });
  await expect(panel.getByRole('article')).toHaveCount(5);
  const tabs = panel.getByRole('tablist', { name: '通知分类' });
  await tabs.getByRole('tab', { name: '全部' }).press('ArrowRight');
  await expect(tabs.getByRole('tab', { name: '已读' })).toHaveAttribute('aria-selected', 'true');
  await expect(panel.getByRole('tabpanel', { name: '已读' }).getByRole('article')).toHaveCount(2);
  await expect(panel.locator('.notice-list')).toHaveCSS('transform', 'none');
  await panel.getByRole('button', { name: '清空', exact: true }).click();
  await expect(panel.locator('canvas.notice-overlay')).toHaveCount(0);
  await expect(panel.getByText('没有已读通知')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
});

test('desktop alerts slide in with the app identity and a transparent close button', async ({
  page,
}) => {
  await page.setViewportSize({ width: 388, height: 280 });
  await page.goto('/?popup');
  const cards = page.locator('.notification-popup-card');
  await expect(cards).toHaveCount(2);
  await expect(cards.first()).toHaveCSS('animation-name', 'notification-popup-enter');
  await expect(cards.first()).toHaveCSS('height', '112px');
  await expect(cards.last()).toHaveCSS('height', '144px');
  await expect(cards.first().getByText('Islune', { exact: true })).toBeVisible();
  await expect(cards.first().locator('img')).toHaveJSProperty('complete', true);
  await expect(cards.last().getByRole('button', { name: '查看详情' })).toBeVisible();
  const close = cards.first().getByRole('button', { name: '关闭提醒' });
  await close.hover();
  await expect(close).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(close).toHaveCSS('box-shadow', 'none');
  await page.screenshot({ path: '.test-runtime/notification-stack.png', animations: 'disabled' });
  await close.click();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('closed'))).toBe('download');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(cards.first()).toHaveCSS('animation-name', 'none');
});

test('developer test passes the requested lifetime, title, content and delay to the host', async ({
  page,
}) => {
  await page.goto('/settings?section=about&page=developer');
  const mode = page.getByRole('switch', { name: '开发者模式' });
  await expect(mode).toBeEnabled();
  await mode.press('Space');
  await page.getByRole('button', { name: '测试通知' }).click();
  const panel = page.getByRole('dialog', { name: '通知测试' });
  await panel.getByRole('textbox', { name: '标题' }).fill('托盘测试');
  await panel.getByRole('textbox', { name: '内容' }).fill('后台消息');
  await panel.getByRole('spinbutton', { name: '延迟（秒）' }).fill('5');
  await panel.getByRole('button', { name: /临时通知/ }).click();
  await page.getByRole('option', { name: '长期通知' }).click();
  await panel.screenshot({ path: '.test-runtime/notification-test.png', animations: 'disabled' });
  await panel.getByRole('button', { name: '延迟发送' }).click();
  await expect
    .poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem('sent') ?? 'null')))
    .toMatchObject({ title: '托盘测试', body: '后台消息', delay: 5, temporary: false });
});
