import { expect, test, type Page } from '@playwright/test';
import { start } from './workspace-fixture';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const tile = (page: Page, name: string) => page.locator('.mobile-board [data-id="' + name + '"]');

async function contact(
  page: Page,
  id: string,
  dx: number,
  dy: number,
  {
    hold,
    cancel,
    from,
  }: { hold?: boolean; cancel?: boolean; from?: 'gutter' | 'gap' | 'resize' } = {},
) {
  const card = tile(page, id);
  const target = from === 'resize' ? card.locator('[data-resize]') : card;
  await expect(target).toBeInViewport();
  const bounds = (await target.boundingBox())!;
  const x = bounds.x + (from === 'gutter' ? -4 : bounds.width / 2);
  const y = bounds.y + (from === 'gap' ? -4 : bounds.height / 2);
  const cdp = await page.context().newCDPSession(page);
  const move = (n: number) =>
    cdp.send('Input.dispatchTouchEvent', {
      type: n === 0 ? 'touchStart' : 'touchMove',
      touchPoints: [
        {
          x: x + (dx * n) / 8,
          y: y + (dy * n) / 8,
          radiusX: 10,
          radiusY: 10,
        },
      ],
    });
  try {
    await move(0);
    if (hold) {
      await expect(card).toHaveAttribute('data-drag', from === 'resize' ? 'resize' : 'move');
      await expect(button(page, '撤销')).toBeVisible();
    }
    for (let n = 1; n <= 8; n++) await move(n);
    await cdp.send('Input.dispatchTouchEvent', {
      type: cancel ? 'touchCancel' : 'touchEnd',
      touchPoints: [],
    });
  } finally {
    await cdp.detach();
  }
}

test('holding a tile enters edit mode, moves with the same finger and saves a bounded layout', async ({
  page,
}) => {
  await start(page);
  await expect(button(page, '编辑主页')).toBeEnabled();
  const alignment = await page
    .locator('.mobile-dashboard .mobile-page-heading')
    .evaluate((header) => {
      const [title, buttons] = Array.from(header.children).map((e) => e.getBoundingClientRect());
      return Math.abs(title.y + title.height / 2 - buttons.y - buttons.height / 2);
    });
  expect(alignment).toBeLessThan(2);
  await expect(
    page.locator('.mobile-dashboard').getByRole('button', { name: /快速记录|快速收集|快速新建/ }),
  ).toHaveCount(0);
  const date = tile(page, 'date');
  const theme = tile(page, 'theme');
  const lower = tile(page, 'year');
  const before = await lower.evaluate((el) => el.style.transform);
  await contact(page, 'date', 184, 0, { hold: true });
  await expect(button(page, '撤销')).toBeEnabled();
  await expect.poll(async () => (await date.boundingBox())!.x).toBeGreaterThan(170);
  await expect.poll(async () => (await theme.boundingBox())!.x).toBeLessThan(50);
  await button(page, '撤销').tap();
  await expect.poll(async () => (await date.boundingBox())!.x).toBeLessThan(50);
  await contact(page, 'date', 184, 0, { cancel: true });
  await expect(button(page, '撤销')).toBeDisabled();
  await contact(page, 'date', 0, -180, { hold: true });
  await expect(button(page, '撤销')).toBeEnabled();
  expect(await lower.evaluate((el) => el.style.transform)).toBe(before);
  await button(page, '完成').tap();
  await expect(button(page, '编辑主页')).toBeVisible();
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('layout')!).portrait);
  expect(saved).toHaveLength(8);
  expect(saved.slice(0, 3)).toMatchObject([{ y: 2 }, { x: 0, y: 0 }, { x: 2, y: 0 }]);
});

test('a newly added tile is revealed above the dock without moving the other cards', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 690 });
  await start(page);
  await button(page, '编辑主页').tap();
  const lower = tile(page, 'year');
  const before = await lower.evaluate((el) => el.style.transform);
  await button(page, '添加组件').tap();
  await button(page, '极简时钟 2×2').tap();
  const added = tile(page, 'compact-clock');
  await expect(added).toBeInViewport({ ratio: 1 });
  const dock = (await page.locator('.mobile-dock').boundingBox())!;
  await expect
    .poll(async () => {
      const rect = (await added.boundingBox())!;
      return rect.y + rect.height;
    })
    .toBeLessThan(dock.y);
  expect(await lower.evaluate((el) => el.style.transform)).toBe(before);
  await button(page, '撤销').tap();
  await expect(added).toHaveCount(0);
  await button(page, '取消编辑').tap();
});

test('ordinary dashboard scrolling does not start a drag', async ({ page }) => {
  await start(page);
  await expect(button(page, '编辑主页')).toBeEnabled();
  const alignment = await page
    .locator('.mobile-dashboard .mobile-page-heading')
    .evaluate((header) => {
      const [title, buttons] = Array.from(header.children).map((e) => e.getBoundingClientRect());
      return Math.abs(title.y + title.height / 2 - buttons.y - buttons.height / 2);
    });
  expect(alignment).toBeLessThan(2);
  await contact(page, 'date', 5, -154);
  await expect
    .poll(() => page.locator('.mobile-route[data-active=true]').evaluate((el) => el.scrollTop))
    .toBeGreaterThan(20);
  await expect(button(page, '取消编辑')).toHaveCount(0);
});

for (const from of ['gutter', 'gap'] as const) {
  test(`swiping the ${from} while editing scrolls without picking up the adjacent tile`, async ({
    page,
  }) => {
    await start(page);
    await button(page, '编辑主页').tap();
    const date = tile(page, 'date');
    const before = await date.evaluate((el) => el.style.transform);
    await contact(page, 'date', 0, -175, { from });
    await expect(button(page, '撤销')).toBeDisabled();
    expect(await date.evaluate((el) => el.style.transform)).toBe(before);
    await expect
      .poll(() => page.locator('.mobile-route[data-active=true]').evaluate((el) => el.scrollTop))
      .toBeGreaterThan(20);
    await button(page, '取消编辑').tap();
    await expect(button(page, '编辑主页')).toBeVisible();
  });
}

test('dragging the corner still resizes a card without scrolling the page', async ({ page }) => {
  await start(page);
  await button(page, '编辑主页').tap();
  const clock = tile(page, 'clock');
  const height = async () => (await clock.boundingBox())!.height;
  const row = async () => (await tile(page, 'date').boundingBox())!.y;
  const before = await height();
  const top = await row();
  await contact(page, 'clock', 0, 99, { from: 'resize', hold: true });
  await expect.poll(height).toBeGreaterThan(before + 60);
  await expect
    .poll(async () => Math.abs((await row()) - top - ((await height()) - before)))
    .toBeLessThan(1);
  expect(await page.locator('.mobile-route[data-active=true]').evaluate((el) => el.scrollTop)).toBe(
    0,
  );
  await button(page, '撤销').tap();
  await expect.poll(height).toBe(before);
  await expect.poll(row).toBe(top);
});

test('a sideways edit still starts immediately and leaves the gutter available for scrolling', async ({
  page,
}) => {
  await start(page);
  await button(page, '编辑主页').tap();
  const board = page.locator('.mobile-board');
  await board.evaluate((el) => {
    el.addEventListener('touchmove', (event) => {
      el.dataset.contact = event.defaultPrevented ? 'drag' : 'scroll';
    });
  });
  await contact(page, 'date', 175, 0);
  await expect(board).toHaveAttribute('data-contact', 'drag');
  await expect(button(page, '撤销')).toBeEnabled();
  await button(page, '撤销').tap();
  await expect.poll(async () => (await tile(page, 'date').boundingBox())!.x).toBeLessThan(50);
  await contact(page, 'date', 0, -160, { from: 'gutter' });
  await expect(board).toHaveAttribute('data-contact', 'scroll');
  await expect(button(page, '撤销')).toBeDisabled();
});

for (const resize of [false, true]) {
  const area = resize ? 'resize corner' : 'tile';
  test(`quick vertical swipes over the ${area} scroll while editing without changing the grid`, async ({
    page,
  }) => {
    await start(page);
    await button(page, '编辑主页').tap();
    const route = page.locator('.mobile-route[data-active=true]');
    const snapshot = () =>
      page
        .locator('.mobile-board [data-instance-id]')
        .evaluateAll((tiles) => tiles.map((t) => t.getAttribute('style')));
    const before = await snapshot();
    await contact(page, 'date', 2, -160, { from: resize ? 'resize' : undefined });
    await expect.poll(() => route.evaluate((el) => el.scrollTop)).toBeGreaterThan(20);
    expect(await snapshot()).toEqual(before);
    await expect(button(page, '撤销')).toBeDisabled();
    await expect(page.locator('.mobile-board .landing')).toHaveCount(0);
  });

  test(`wheel input over the ${area} cancels a pending edit and never commits the preview`, async ({
    page,
  }) => {
    await start(page);
    await button(page, '编辑主页').tap();
    const route = page.locator('.mobile-route[data-active=true]');
    const card = tile(page, 'clock');
    const target = resize ? card.locator('[data-resize]') : card;
    const before = await card.getAttribute('style');
    const box = (await target.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + 100, { steps: 4 });
    await expect(card).toHaveAttribute('data-drag', resize ? 'resize' : 'move');
    await page.mouse.wheel(0, 165);
    await expect.poll(() => route.evaluate((el) => el.scrollTop)).toBeGreaterThan(20);
    await page.mouse.up();
    await expect(card).not.toHaveAttribute('data-drag');
    await expect(button(page, '撤销')).toBeDisabled();
    await expect(card).toHaveAttribute('style', before!);
    await expect(page.locator('.mobile-board .landing')).toHaveCount(0);
  });
}

test('notification and alarm access are separate rows on narrow phones and the tour is a developer tool', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await start(page);
  await button(page, '设置').tap();
  await page.locator('[data-settings-row="notifications"]').tap();
  for (const id of ['android-channel', 'exact-alarm']) {
    const row = page.locator('#setting-' + id);
    await expect(row).toBeVisible();
    await expect(row.getByRole('button')).toHaveCount(1);
    const line = await row.evaluate((r) => {
      const left = r.firstElementChild!.getBoundingClientRect();
      const right = r.lastElementChild!.getBoundingClientRect();
      return (
        right.left >= left.right &&
        Math.abs(right.y + right.height / 2 - left.y - left.height / 2) < 4 &&
        r.scrollWidth <= r.clientWidth + 1
      );
    });
    expect(line).toBe(true);
  }
  await button(page, '允许系统通知').tap();
  await expect(button(page, '已允许系统通知')).toBeVisible();
  await button(page, '设置准时提醒').tap();
  await expect(button(page, '已允许准时提醒')).toBeVisible();
  await expect(button(page, '已允许系统通知')).toBeVisible();
  await button(page, '返回设置').tap();
  await button(page, '通用').tap();
  await expect(button(page, '重新体验')).toHaveCount(0);
  await button(page, '返回设置').tap();
  await button(page, '关于').tap();
  await button(page, '进入开发者选项').tap();
  await expect(button(page, '重新体验')).toBeVisible();
});

test('retention keeps the native session by default and frees it when turned off', async ({
  page,
}) => {
  await start(page);
  const root = page.locator('html');
  await button(page, '应用').tap();
  await expect(root).toHaveAttribute('data-ready', '1');
  const [{ session }] = JSON.parse((await root.getAttribute('data-routes'))!);
  await button(page, '主页').tap();
  await expect(root).toHaveAttribute('data-parked', session);
  await expect(page.locator('.mobile-plugin-frame')).toBeHidden();
  await button(page, '应用，阅读').tap();
  await expect(root).toHaveAttribute('data-resumed', session);
  await expect(page.locator('.mobile-plugin-frame')).toBeVisible();
  await expect(root).not.toHaveAttribute('data-closed-session');
  await expect(root).toHaveAttribute('data-ready', '1');
  await button(page, '设置').tap();
  await button(page, '通用').tap();
  await page.locator('#setting-retain-plugin-pages [data-slot="switch-control"]').tap();
  await expect(root).toHaveAttribute('data-preferences', /"retainPluginPages":false/);
  await expect(root).toHaveAttribute('data-closed-session', session);
  await expect(page.locator('.mobile-plugin-frame')).toHaveCount(0);
});

test('a saved opt-out still closes the plugin when leaving its page', async ({ page }) => {
  await start(page, 'cache-off');
  const root = page.locator('html');
  await button(page, '应用').tap();
  await expect(root).toHaveAttribute('data-ready', '1');
  const [{ session }] = JSON.parse((await root.getAttribute('data-routes'))!);
  await button(page, '设置').tap();
  await expect(root).toHaveAttribute('data-closed-session', session);
  await expect(page.locator('.mobile-plugin-frame')).toHaveCount(0);
  await button(page, '通用').tap();
  await expect(page.getByRole('switch', { name: '插件页面缓存' })).not.toBeChecked();
});
