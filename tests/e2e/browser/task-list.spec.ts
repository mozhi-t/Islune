import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPluginUI } from '../../../packages/plugin-cli/src/ui-build.mjs';
const root = fileURLToPath(new URL('../../../', import.meta.url));
let directory: string;
const holidayEndpoint = 'https://cdn.jsdelivr.net/gh/NateScarlet/holiday-cn@master/*.json';
test.beforeAll(async () => {
  test.setTimeout(120000);
  directory = await mkdtemp(join(root, '.test-runtime/task-list-'));
  await mkdir(join(directory, 'src'));
  await writeFile(
    join(directory, 'src/ui.tsx'),
    `import ${JSON.stringify(join(root, 'tests/e2e/fixtures/task-list.tsx').replaceAll('\\', '/'))};`,
  );
  await buildPluginUI(directory, { entrypoints: { ui: 'ui/index.html' } });
  await writeFile(
    join(directory, 'ui/index.html'),
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><link rel="stylesheet" href="./plugin-ui.css"></head><body style="margin:0"><div id="root"></div><script type="module" src="./plugin-ui.js"></script></body></html>',
  );
});
test.beforeEach(async ({ page }) => {
  await page.route(holidayEndpoint, (route) => route.abort());
  await page.route('**/__task_list__/**', async (route) => {
    const path = resolve(
      directory,
      'ui',
      new URL(route.request().url()).pathname.split('/').at(-1)!,
    );
    if (!path.startsWith(resolve(directory, 'ui') + sep)) return route.abort();
    await route.fulfill({
      body: await readFile(path),
      contentType: path.endsWith('.js')
        ? 'text/javascript'
        : path.endsWith('.css')
          ? 'text/css'
          : 'text/html',
    });
  });
  await page.goto('/__task_list__/index.html');
  await expect(page.locator('.task-list-row')).toHaveCount(4);
  await expect(page.locator('.task-list-row.is-focused')).toHaveCount(0);
});

async function grabTask(page: Page, source: Locator, target: Locator) {
  const from = (await source.boundingBox())!;
  const to = (await target.boundingBox())!;
  const x = from.x + from.width / 2;
  const y = from.y + from.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 8, y, { steps: 2 });
  await page.mouse.move(to.x + to.width / 2, to.y + Math.min(45, to.height / 2), { steps: 12 });
  await expect(target).toHaveAttribute('data-drop-over', 'true');
}

test('month cells show fixed, lunar and solar-term festivals on their dates', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-02-17T12:00:00Z'));
  await page.reload();
  await page.getByRole('button', { name: '月视图', exact: true }).click();
  const table = page.getByRole('table', { name: '任务月历' });
  await expect(table.locator('[data-date="2026-02-16"] .task-month-festival')).toHaveText('除夕');
  await expect(table.locator('[data-date="2026-02-17"] .task-month-festival')).toHaveText('春节');
  await page.getByRole('button', { name: '上个月' }).click();
  await expect(table.locator('[data-date="2026-01-01"] .task-month-festival')).toHaveText('元旦');
  for (let step = 0; step < 3; step++) {
    await page.getByRole('button', { name: '下个月' }).click();
  }
  await expect(table.locator('[data-date="2026-04-05"] .task-month-festival')).toHaveText('清明节');
  await expect(table.locator('[data-date="2026-04-04"] .task-month-festival')).toHaveCount(0);
  await expect(table.locator('[data-date="2026-04-20"] .task-month-term')).toHaveText('谷雨');
});

test('holiday cache lasts three calendar months and preserves its data when refresh fails', async ({
  page,
}) => {
  const year = 2026;
  const cacheKey = 'task-list.holiday-cn.v1.2026';
  const fetchedAt = Date.parse('2026-01-31T12:00:00Z');
  const oldDays = [
    { date: '2026-05-01', name: '劳动节', isOffDay: true },
    { date: '2026-05-05', name: '劳动节', isOffDay: true },
    { date: '2026-05-09', name: '劳动节', isOffDay: false },
  ];
  const freshDays = [...oldDays, { date: '2026-05-02', name: '劳动节', isOffDay: true }];
  let requests = 0;
  let result: 'offline' | 'invalid' | 'updated' = 'offline';
  await page.route(holidayEndpoint, (route) => {
    requests++;
    if (result === 'offline') return route.abort();
    return route.fulfill({
      headers: { 'access-control-allow-origin': '*' },
      json: { year: result === 'updated' ? year : 2025, days: freshDays },
    });
  });
  await page.evaluate(
    ({ cacheKey, year, fetchedAt, oldDays }) => {
      localStorage.setItem(cacheKey, JSON.stringify({ year, fetchedAt, days: oldDays }));
    },
    { cacheKey, year, fetchedAt, oldDays },
  );
  const openMay = async () => {
    await page.reload();
    await page.getByRole('button', { name: '月视图', exact: true }).click();
    await page.getByRole('button', { name: '下个月' }).click();
    await expect(page.getByRole('heading', { name: '2026年5月' })).toBeVisible();
    await expect(page.locator('[data-date="2026-05-01"] [data-holiday="off"]')).toBeVisible();
    await expect(page.locator('[data-date="2026-05-09"] [data-holiday="work"]')).toBeVisible();
    await expect(page.locator('[data-date="2026-05-01"] .task-month-festival')).toHaveText(
      '劳动节',
    );
    await expect(page.locator('[data-date="2026-05-05"] .task-month-term')).toHaveText('立夏');
    await expect(
      page.locator(
        '[data-date="2026-05-05"] .task-month-festival, [data-date="2026-05-09"] .task-month-festival',
      ),
    ).toHaveCount(0);
  };
  await page.clock.setFixedTime(new Date('2026-04-30T11:59:59Z'));
  await openMay();
  expect(requests).toBe(0);

  await page.clock.setFixedTime(new Date('2026-04-30T12:00:00Z'));
  await openMay();
  await expect.poll(() => requests).toBeGreaterThan(0);
  expect(
    await page.evaluate((key) => JSON.parse(localStorage.getItem(key)!), cacheKey),
  ).toMatchObject({ fetchedAt, days: oldDays });

  result = 'invalid';
  const failed = requests;
  await openMay();
  await expect.poll(() => requests).toBeGreaterThan(failed);
  await expect(page.locator('[data-date="2026-05-02"] .task-month-holiday')).toHaveCount(0);

  result = 'updated';
  await openMay();
  await expect(page.locator('[data-date="2026-05-02"] [data-holiday="off"]')).toBeVisible();
  expect(
    await page.evaluate((key) => JSON.parse(localStorage.getItem(key)!), cacheKey),
  ).toMatchObject({ fetchedAt: Date.parse('2026-04-30T12:00:00Z'), days: freshDays });
  const refreshed = requests;
  await openMay();
  await expect(page.locator('[data-date="2026-05-02"] [data-holiday="off"]')).toBeVisible();
  expect(requests).toBe(refreshed);
});

test('year view summarizes dates and opens the selected month', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2024-02-15T12:00:00Z'));
  await page.reload();
  await page.getByRole('button', { name: '年视图', exact: true }).click();
  await expect(page.getByRole('heading', { name: '2024年', exact: true })).toBeVisible();
  const year = page.locator('.task-year');
  await expect(year.getByRole('table')).toHaveCount(12);
  await expect(year.getByRole('button', { name: '2024-02-15，1 项任务' })).toHaveAttribute(
    'data-density',
    '1',
  );
  await expect(year.getByRole('button', { name: '2024-02-29，0 项任务' })).toBeVisible();
  await page.getByRole('button', { name: '上一年' }).click();
  await expect(page.getByRole('heading', { name: '2023年', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '今天', exact: true }).click();
  await expect(year.getByRole('button', { name: '2024-02-15，1 项任务' })).toBeVisible();
  await mkdir(join(root, '.test-runtime/ui'), { recursive: true });
  await page.screenshot({
    path: join(root, '.test-runtime/ui/task-year.png'),
    animations: 'disabled',
  });
  await year.getByRole('button', { name: '2024-06-08，0 项任务' }).press('Enter');
  await expect(page.getByRole('heading', { name: '2024年6月' })).toBeVisible();
  await expect(page.getByRole('button', { name: '新建 2024-06-08 的任务' })).toBeFocused();
});

test('week and agenda use the same dated tasks with exact deadline times', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2024-02-15T12:00:00Z'));
  await page.reload();
  await expect(page.locator('.task-list-row')).toHaveCount(4);
  await page.evaluate(() => {
    const { tasks } = (window as any).taskFixture;
    Object.assign(tasks[0], { due_time: '00:15' });
    Object.assign(tasks[1], { due_time: '14:30' });
    tasks.push({ ...tasks[1], id: 'early', title: '上午任务', due_time: '09:45' });
    tasks.push({ ...tasks[1], id: 'late', title: '深夜任务', due_time: '23:45', completed: 1 });
    tasks.push({ ...tasks[1], id: 'untimed', title: '未定时任务', due_time: null });
    window.dispatchEvent(new Event('task-list-changed'));
  });
  await page.getByRole('button', { name: '周视图', exact: true }).click();
  const week = page.getByRole('table', { name: '任务周历' });
  await expect(week.locator('[data-date="2024-02-15"][data-hour="14"] time')).toHaveText('14:30');
  await expect(week.locator('[data-date="2024-02-14"][data-hour="0"] time')).toHaveText('00:15');
  await expect(week.locator('[data-date="2024-02-15"][data-hour="23"] time')).toHaveText('23:45');
  await expect(week.locator('[data-date="2024-02-15"][data-hour="24"]')).toContainText(
    '未定时任务',
  );
  await expect(week.locator('[data-task-id="none"]')).toHaveCount(0);
  await mkdir(join(root, '.test-runtime/ui'), { recursive: true });
  await page.screenshot({
    path: join(root, '.test-runtime/ui/task-week.png'),
    animations: 'disabled',
  });
  await page.getByRole('button', { name: '下一周' }).click();
  await expect(week.getByRole('button', { name: '新建 2024-02-18 的任务' })).toBeVisible();
  await page.getByRole('button', { name: '日程视图', exact: true }).click();
  const agenda = page.locator('.task-agenda');
  await expect(agenda.locator('[data-date="2024-02-15"] .task-agenda-time')).toHaveText([
    '未设时间',
    '09:45',
    '14:30',
    '23:45',
  ]);
  await expect(agenda.locator('[data-task-id="late"]')).toHaveAttribute('data-completed', 'true');
  const connector = await agenda.evaluate((element) => {
    const style = getComputedStyle(element, '::before');
    const bounds = element.getBoundingClientRect();
    const center = (selector: string) => {
      const item = element.querySelector(selector)!.getBoundingClientRect();
      return item.top + item.height / 2;
    };
    return {
      width: style.borderInlineStartWidth,
      start:
        bounds.top + Number.parseFloat(style.top) - center('section:first-child li:first-child'),
      end:
        bounds.bottom -
        Number.parseFloat(style.bottom) -
        center('section:last-child li:last-child'),
    };
  });
  expect(connector.width).toBe('1px');
  expect(Math.abs(connector.start)).toBeLessThanOrEqual(1);
  expect(Math.abs(connector.end)).toBeLessThanOrEqual(1);
  const agendaTask = agenda.locator('[data-task-id="today"]');
  const agendaTitle = agendaTask.getByRole('button', { name: '完成任务清单的交互设计' });
  await agendaTitle.hover();
  await expect(agendaTask).not.toHaveAttribute('data-draggable');
  await expect(agendaTitle).not.toHaveAttribute('title');
  await expect(agendaTitle).not.toHaveCSS('cursor', 'grab');
  await page.setViewportSize({ width: 780, height: 1000 });
  expect(
    await page.locator('.task-content').evaluate((pane) => pane.scrollWidth - pane.clientWidth),
  ).toBeLessThanOrEqual(1);
  await page.screenshot({
    path: join(root, '.test-runtime/ui/task-agenda.png'),
    animations: 'disabled',
  });
  await page.getByRole('button', { name: '下个月' }).click();
  await expect(page.getByText('这个月暂无日程')).toBeVisible();
});

test('month view navigates across years and shows dated tasks and daily overflow', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.clock.setFixedTime(new Date('2024-02-15T12:00:00Z'));
  await page.reload();
  await expect(page.locator('.task-list-row')).toHaveCount(4);
  await page.evaluate(() => {
    const { tasks } = (window as any).taskFixture;
    Object.assign(tasks[1], { due_time: '14:30', series_id: 'repeat' });
    for (let index = 1; index <= 4; index++) {
      tasks.push({
        ...tasks[1],
        id: `extra-${index}`,
        title: `当天任务 ${index}`,
        completed: index === 4 ? 1 : 0,
      });
    }
    tasks.push({ ...tasks[1], id: 'trashed', deleted_at: '2024-02-15T00:00:00Z' });
    window.dispatchEvent(new Event('task-list-changed'));
  });
  const nav = page.getByRole('button', { name: '月视图', exact: true });
  await nav.focus();
  await nav.press('Enter');
  await expect(nav).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { name: '2024年2月' })).toBeVisible();
  const month = page.getByRole('table', { name: '任务月历' });
  await expect(month.getByRole('columnheader').first()).toHaveText('周日');
  await expect(month.locator('.task-month-day').first()).toHaveAttribute('data-date', '2024-01-28');
  await expect(month.locator('.task-month-day').first()).toHaveAttribute('data-outside-month');
  await expect(month.locator('[data-date="2024-02-29"]')).toBeVisible();
  await expect(month.locator('[data-task-id="none"], [data-task-id="trashed"]')).toHaveCount(0);
  const today = month.locator('[data-date="2024-02-15"]');
  await expect(today.locator('[aria-current="date"]')).toBeVisible();
  await expect(today.locator('.task-month-entry')).toHaveCount(3);
  await today.getByRole('button', { name: /还有 2 项/ }).click();
  await expect(today.locator('.task-month-entry')).toHaveCount(5);
  await expect(today.locator('[data-task-id="today"] time')).toHaveText('14:30');
  await mkdir(join(root, '.test-runtime/ui'), { recursive: true });
  for (const width of [1440, 780]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect(month.getByRole('columnheader')).toHaveCount(7);
    expect(
      await page.locator('.task-content').evaluate((pane) => pane.scrollWidth - pane.clientWidth),
    ).toBeLessThanOrEqual(1);
    await page.screenshot({
      path: join(root, `.test-runtime/ui/task-month-${width}.png`),
      animations: 'disabled',
    });
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  const completed = today.locator('[data-task-id="extra-4"]');
  await expect(completed).toHaveAttribute('data-completed', 'true');
  await completed.getByRole('checkbox').press('Space');
  await expect(completed).not.toHaveAttribute('data-completed');
  await completed.locator('.task-month-checkbox').click();
  await expect(completed).toHaveAttribute('data-completed', 'true');
  await today.getByRole('button', { name: /完成任务清单的交互设计/ }).click();
  await expect(page.getByRole('heading', { name: '编辑任务' })).toBeVisible();
  await page
    .locator('[data-slot="sheet-footer"]')
    .getByText('取消', { exact: true })
    .press('Enter');

  await page.getByRole('button', { name: '上个月' }).click();
  await page.getByRole('button', { name: '上个月' }).click();
  await expect(page.getByRole('heading', { name: '2023年12月' })).toBeVisible();
  await page.getByRole('button', { name: '下个月' }).click();
  await expect(page.getByRole('heading', { name: '2024年1月' })).toBeVisible();
  await page.getByRole('button', { name: '今天', exact: true }).click();
  await expect(page.getByRole('heading', { name: '2024年2月' })).toBeVisible();
  await month.getByRole('button', { name: '新建 2024-02-29 的任务' }).click();
  await page.getByRole('textbox', { name: '任务描述', exact: true }).fill('闰日任务');
  await page.getByRole('button', { name: '保存任务' }).click();
  await expect(month.locator('[data-date="2024-02-29"]').getByText('闰日任务')).toBeVisible();
});

test('month drag preserves task settings and leaves the original date on cancel or conflict', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date('2024-02-01T12:00:00Z'));
  await page.reload();
  await expect(page.locator('.task-list-row')).toHaveCount(4);
  await page.evaluate(() => {
    const { tasks } = (window as any).taskFixture;
    Object.assign(tasks[1], {
      due_time: '14:30',
      timezone: 'Europe/Paris',
      notify_enabled: 1,
      reminder_offsets: [5, 60],
      series_id: 'repeat',
    });
    window.dispatchEvent(new Event('task-list-changed'));
  });
  await page.getByRole('button', { name: '月视图', exact: true }).click();
  const entry = page.locator('[data-task-id="today"]');
  await expect(entry.locator('time')).toHaveText('14:30');
  const source = entry.locator('.task-month-entry-title');
  const otherMonth = page.locator('[data-date="2024-01-31"]');
  const original = page.locator('[data-date="2024-02-01"]');
  await grabTask(page, source, otherMonth);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(original.locator(entry)).toBeVisible();
  expect(await page.evaluate(() => (window as any).taskFixture.lastSave)).toBeUndefined();

  await grabTask(page, source, original);
  await page.mouse.up();
  expect(await page.evaluate(() => (window as any).taskFixture.lastSave)).toBeUndefined();

  await grabTask(page, source, otherMonth);
  await page.mouse.move(10, 10);
  await page.mouse.up();
  expect(await page.evaluate(() => (window as any).taskFixture.lastSave)).toBeUndefined();

  await grabTask(page, source, otherMonth);
  await page.evaluate(() => {
    (window as any).taskFixture.nextSaveError = {
      code: 'INVALID_ARGUMENT',
      message: '该时间在任务时区不存在',
    };
  });
  await page.mouse.up();
  await expect(page.getByText('该时间在任务时区不存在', { exact: true })).toBeVisible();
  await expect(original.locator(entry)).toBeVisible();

  await grabTask(page, source, otherMonth);
  await page.mouse.up();
  await expect(otherMonth.locator(entry)).toBeVisible();
  expect(await page.evaluate(() => (window as any).taskFixture.lastSave.values)).toEqual({
    due_date: '2024-01-31',
  });
  expect(await page.evaluate(() => (window as any).taskFixture.tasks[1])).toMatchObject({
    due_time: '14:30',
    timezone: 'Europe/Paris',
    notify_enabled: 1,
    reminder_offsets: [5, 60],
    series_id: 'repeat',
  });

  await grabTask(page, source, original);
  await page.evaluate(() => (window as any).taskFixture.tasks[1].version++);
  await page.mouse.up();
  await expect(page.getByText('任务已在其他位置修改', { exact: true })).toBeVisible();
  await expect(otherMonth.locator(entry)).toBeVisible();
});

test('quadrants keep priority order at narrow widths and move tasks into empty quadrants', async ({
  page,
}) => {
  await page.evaluate(() => {
    const { tasks } = (window as any).taskFixture;
    tasks[3].completed = 1;
    Object.assign(tasks[0], {
      title: '窄窗口中的长任务标题'.repeat(15),
      tags: ['长标签'.repeat(20)],
      pinned: 1,
      series_id: 'repeat',
      due_time: '14:30',
      due_at: `${tasks[0].due_date}T14:30:00+08:00`,
    });
    window.dispatchEvent(new Event('task-list-changed'));
  });
  await page.getByRole('button', { name: '四象限', exact: true }).click();
  const quadrants = page.locator('.task-quadrant');
  await expect(quadrants).toHaveCount(4);
  await expect(quadrants.locator('h2')).toHaveText([
    '高优先级',
    '中优先级',
    '低优先级',
    '无优先级',
  ]);
  const high = page.getByRole('region', { name: '高优先级' });
  const none = page.getByRole('region', { name: '无优先级' });
  await expect(none.getByText('暂无任务')).toBeVisible();
  await expect(page.locator('#task-none')).toHaveCount(0);
  await expect(high.locator('time')).toContainText('14:30');
  for (const width of [1440, 961, 801, 780]) {
    await page.setViewportSize({ width, height: 1000 });
    const positions = await quadrants.evaluateAll((panels) =>
      panels.map((panel) => {
        const rect = panel.getBoundingClientRect();
        return { x: rect.x, y: rect.y };
      }),
    );
    expect(positions[0].x).toBe(positions[2].x);
    expect(positions[1].x).toBeGreaterThan(positions[0].x);
    expect(positions[1].y).toBe(positions[0].y);
    expect(positions[2].y).toBeGreaterThan(positions[0].y);
    expect(
      await page.locator('.task-content').evaluate((pane) => pane.scrollWidth - pane.clientWidth),
    ).toBeLessThanOrEqual(1);
    expect(
      await high.locator('time').evaluate((time) => {
        const end = time.getBoundingClientRect().right;
        return end - time.parentElement!.getBoundingClientRect().right;
      }),
    ).toBeLessThanOrEqual(1);
    await mkdir(join(root, '.test-runtime/ui'), { recursive: true });
    await page.screenshot({
      path: join(root, `.test-runtime/ui/task-quadrants-${width}.png`),
      animations: 'disabled',
    });
  }
  await grabTask(page, high.locator('.task-priority-grip'), none);
  await page.mouse.up();
  await expect(none.locator('#task-past')).toBeVisible();
  await expect(high.getByText('暂无任务')).toBeVisible();
  expect(await page.evaluate(() => (window as any).taskFixture.lastSave.values)).toEqual({
    priority: 0,
  });
  await high.getByRole('button', { name: '新建高优先级任务' }).click();
  await expect(page.getByRole('radio', { name: '高', exact: true })).toBeChecked();
  await page
    .locator('[data-slot="sheet-footer"]')
    .getByText('取消', { exact: true })
    .press('Enter');
  await page.getByRole('button', { name: '展开分类导航' }).click();
  await page.getByRole('button', { name: /^所有任务/ }).click();
  await expect(page.locator('#task-past')).toHaveAttribute('style', /priority-0/);
});

test('groups tasks, filters navigation, edits inline and changes priority', async ({ page }) => {
  await expect(page.locator('.task-group-heading')).toContainText([
    '已过期',
    '今天',
    '明天',
    '无日期',
  ]);
  await page.getByRole('button', { name: /今天任务/ }).click();
  await expect(page.locator('.task-list-row')).toHaveCount(1);
  await page.locator('.task-text').dblclick();
  await page.getByRole('textbox', { name: '编辑任务描述' }).fill('原位编辑后的任务');
  await page.getByRole('textbox', { name: '编辑任务描述' }).press('Enter');
  await expect(page.locator('.task-text')).toHaveText('原位编辑后的任务');
  await page.getByRole('button', { name: '原位编辑后的任务更多操作' }).click();
  await page.getByRole('menuitem', { name: '更改优先级' }).click();
  await page.getByRole('menuitemradio', { name: '高', exact: true }).click();
  await expect(page.locator('.task-list-row')).toHaveAttribute('style', /priority-1/);
});
test('rapid view changes keep returning tasks visible and actionable', async ({ page }) => {
  const nav = page.getByRole('complementary', { name: '任务分类导航' });
  for (const name of [/^今天任务/, /^个人备忘 \d+$/, /^工作任务 \d+$/, /^所有任务/]) {
    await nav.getByRole('button', { name }).dispatchEvent('click');
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
    );
  }
  await expect(page.locator('.task-list-row')).toHaveCount(4);
  for (const row of await page.locator('.task-list-row').all()) {
    await expect(row).toHaveCSS('opacity', '1');
    await expect(row).toHaveCSS('transform', 'none');
    await expect(row).toBeInViewport();
  }
  await page.locator('#task-today .task-checkbox').click();
  await expect(page.locator('.task-list-row')).toHaveCount(3);
});
test('view changes reveal populated lists with motion and show empty views immediately', async ({
  page,
}) => {
  const groups = page.locator('.task-groups');
  expect(await groups.evaluate((element) => element.getAnimations().length)).toBe(0);
  const transition = await page
    .getByRole('button', { name: /^今天任务/ })
    .evaluate(async (button: HTMLButtonElement) => {
      button.click();
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const groups = document.querySelector('.task-groups')!;
      const [animation] = groups.getAnimations();
      return {
        rows: Array.from(groups.querySelectorAll('.task-list-row'), (row) => row.id),
        keyframes: (animation?.effect as KeyframeEffect | undefined)?.getKeyframes(),
      };
    });
  expect(transition.rows).toEqual(['task-today']);
  expect(transition.keyframes).toEqual([
    expect.objectContaining({ opacity: '0.5', transform: 'translateY(14px)', filter: 'blur(4px)' }),
    expect.objectContaining({ opacity: '1', transform: 'translateY(0px)', filter: 'blur(0px)' }),
  ]);
  await expect(groups).toHaveCSS('opacity', '1');
  await expect(groups).toHaveCSS('transform', 'none');
  await expect(groups).toHaveCSS('filter', 'none');

  const empty = await page
    .getByRole('button', { name: /^回收站/ })
    .evaluate(async (button: HTMLButtonElement) => {
      button.click();
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const groups = document.querySelector('.task-groups')!;
      const policy = document.querySelector('.task-trash-policy')!;
      return {
        title: groups.querySelector('.empty h3')?.textContent,
        animations: groups.getAnimations().length + policy.getAnimations().length,
      };
    });
  expect(empty).toEqual({ title: '回收站是空的', animations: 0 });

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.getByRole('button', { name: /^今天任务/ }).click();
  await expect(groups.locator('#task-today')).toBeVisible();
  expect(await groups.evaluate((element) => element.getAnimations().length)).toBe(0);
});
test('title transitions animate only changed words and respect reduced motion', async ({
  page,
}) => {
  const paused = await page.addStyleTag({
    content: '.animated-title-incoming, .animated-title-outgoing { animation-play-state: paused; }',
  });
  const heading = page.locator('.task-heading h1');
  await page.getByRole('button', { name: /^今天任务/ }).click();
  await expect(heading).toHaveAccessibleName('今天任务');
  await expect(heading.locator('.animated-title-outgoing')).toHaveText('所有');
  await expect(heading.locator('.animated-title-incoming')).toHaveText('今天');
  await expect(heading.locator('.animated-title-outgoing')).toHaveCSS('filter', 'none');
  await expect(heading.locator('.animated-title-incoming')).toHaveCSS('filter', 'none');
  await expect(heading.getByText('任务', { exact: true })).toHaveCSS('animation-name', 'none');

  await page.getByRole('button', { name: /^个人备忘 \d+$/ }).click();
  await expect(heading.locator('.animated-title-outgoing')).toHaveText('今天任务');
  await expect(heading.locator('.animated-title-incoming')).toHaveText('个人备忘');
  await paused.evaluate((style) => style.remove());
  await expect(heading).toHaveText('个人备忘');

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.getByRole('button', { name: /^所有任务/ }).click();
  await expect(heading).toHaveText('所有任务');
  await expect(heading.locator('.animated-title-change')).toHaveCount(0);
});
test('shared title words slide between their measured positions when the prefix changes width', async ({
  page,
}) => {
  await page.addStyleTag({
    content: '.animated-title-incoming, .animated-title-outgoing { animation-play-state: paused; }',
  });
  const heading = page.locator('.task-heading h1');
  const initial = await heading.evaluate((element) => {
    const range = document.createRange();
    range.setStart(element.firstChild!, 2);
    range.setEnd(element.firstChild!, 3);
    return range.getBoundingClientRect().left;
  });
  await page.getByRole('button', { name: /^近7天任务/ }).click();
  const shared = heading.locator('.animated-title-shared');
  await expect(shared).toHaveText('任务');
  await expect(shared).toHaveCSS('filter', 'none');
  const movement = await shared.evaluate((element) => {
    const [animation] = element.getAnimations();
    animation.pause();
    const duration = Number(animation.effect!.getTiming().duration);
    const positionAt = (time: number) => {
      animation.currentTime = time;
      return element.getBoundingClientRect().left;
    };
    const start = positionAt(0);
    const end = positionAt(duration);
    const middle = positionAt(duration / 2);
    return { start, middle, end };
  });
  expect(Math.abs(movement.start - initial)).toBeLessThan(1);
  expect(movement.middle).toBeGreaterThan(movement.start);
  expect(movement.end).toBeGreaterThan(movement.middle);

  await page.getByRole('button', { name: /^所有任务/ }).click();
  await expect(heading).toHaveAccessibleName('所有任务');
  const reversedStart = await shared.evaluate((element) => {
    const [animation] = element.getAnimations();
    animation.pause();
    animation.currentTime = 0;
    return element.getBoundingClientRect().left;
  });
  expect(Math.abs(reversedStart - movement.middle)).toBeLessThan(1);
});
test('completed rows start at full size and ease into the center shrink', async ({ page }) => {
  const row = page.locator('#task-today');
  const scales = await row.evaluate(async (element) => {
    element.querySelector('input')!.click();
    const findShrink = () =>
      element
        .getAnimations()
        .find((animation) =>
          (animation.effect as KeyframeEffect).getKeyframes().some((frame) => frame.transform),
        );
    let shrink = findShrink();
    for (let frame = 0; frame < 12 && !shrink; frame++) {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      shrink = findShrink();
    }
    if (!shrink?.effect) throw new Error('Missing task shrink animation');
    shrink.pause();
    const { delay, duration } = shrink.effect.getTiming();
    const scaleAt = (time: number) => {
      shrink.currentTime = time;
      const transform = getComputedStyle(element).transform;
      return transform === 'none' ? 1 : new DOMMatrix(transform).a;
    };
    const start = scaleAt(0);
    const firstFrame = scaleAt(delay + 17);
    const middle = scaleAt(delay + Number(duration) / 2);
    shrink.currentTime = 0;
    shrink.play();
    return { start, firstFrame, middle };
  });
  expect(scales.start).toBeCloseTo(1);
  expect(scales.firstFrame).toBeGreaterThan(0.95);
  expect(scales.middle).toBeCloseTo(0.6);
  await expect(row).toHaveCount(0);
});
test('completion and deletion have independent undo buttons and keyboard undo', async ({
  page,
}) => {
  await page.locator('#task-today .task-checkbox').click();
  await expect(page.locator('.task-list-row')).toHaveCount(3);
  await expect(page.getByText('任务已完成', { exact: true })).toBeVisible();
  const centers = await page
    .locator('[data-slot="toast"]')
    .first()
    .evaluate((el) =>
      ['toast-indicator', 'toast-title', 'toast-action-button'].map((slot) => {
        const r = el.querySelector(`[data-slot="${slot}"]`)!.getBoundingClientRect();
        return r.top + r.height / 2;
      }),
    );
  expect(Math.max(...centers) - Math.min(...centers)).toBeLessThanOrEqual(1);
  await page.screenshot({
    path: join(root, '.test-runtime/ui/task-list-complete-toast.png'),
    animations: 'disabled',
  });
  await page.getByRole('button', { name: '撤回', exact: true }).click();
  await expect(page.locator('.task-list-row')).toHaveCount(4);
  await expect(page.getByRole('button', { name: '已撤回' })).toBeDisabled();
  await page.getByRole('button', { name: '完成任务清单的交互设计更多操作' }).click();
  await page.getByRole('menuitem', { name: '删除', exact: true }).click();
  await expect(page.locator('.task-list-row')).toHaveCount(3);
  await page.locator('.task-heading').click();
  await page.keyboard.press('Control+z');
  await expect(page.locator('.task-list-row')).toHaveCount(4);
});
test('sheet defaults to no date, first date click selects today and persists the draft', async ({
  page,
}) => {
  await page.getByRole('button', { name: '新建任务', exact: true }).click();
  await expect(page.getByRole('heading', { name: '新建任务' })).toBeVisible();
  await expect(page.locator('[data-slot="sheet-dialog"]')).toBeInViewport({ ratio: 1 });
  await expect(page.locator('[data-slot="sheet-content"]')).toHaveAttribute(
    'data-placement',
    'bottom',
  );
  const panel = await page.locator('[data-slot="sheet-dialog"]').boundingBox();
  expect(Math.abs(panel!.y + panel!.height - page.viewportSize()!.height)).toBeLessThanOrEqual(1);
  expect(
    Math.abs(panel!.x + panel!.width / 2 - page.viewportSize()!.width / 2),
  ).toBeLessThanOrEqual(1);
  await expect(
    page.locator('.task-date-picker').getByText('无日期', { exact: true }),
  ).toBeVisible();
  await page.getByRole('textbox', { name: '任务描述', exact: true }).fill('新的任务');
  await page.getByRole('button', { name: '选择任务日期' }).click();
  await expect(page.getByRole('grid')).toBeVisible();
  await expect(page.getByRole('button', { name: '清空日期' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '清空日期' }).click();
  await page
    .locator('[data-slot="sheet-footer"]')
    .getByRole('button', { name: '取消', exact: true })
    .click();
  await page.getByRole('button', { name: '新建任务', exact: true }).click();
  await expect(page.locator('[data-slot="sheet-dialog"]')).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('textbox', { name: '任务描述', exact: true })).toHaveValue(
    '新的任务',
  );
  await page.getByRole('button', { name: '保存任务' }).click();
  await expect(page.locator('.task-list-row')).toHaveCount(5);
});
test('responsive layout, long text and reduced motion retain usable controls', async ({ page }) => {
  const longTitle = '很长的任务描述，保持单行并为日期与操作按钮留出空间。'.repeat(8);
  await page.evaluate((title) => {
    Object.assign((window as any).taskFixture.tasks[0], {
      title,
      tags: ['项目', '很长的标签'.repeat(24)],
      due_time: '14:30',
      notify_enabled: 1,
      reminder_offsets: [0, 5, 60],
      pinned: 1,
    });
    window.dispatchEvent(new Event('task-list-changed'));
  }, longTitle);
  await page.getByRole('button', { name: /所有任务/ }).click();
  const row = page.locator('#task-past');
  await expect(row.locator('.task-text')).toHaveText(longTitle);
  await expect(row.locator('time')).toContainText('14:30');
  await mkdir(join(root, '.test-runtime/ui'), { recursive: true });
  for (const width of [1440, 780]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect(page.locator('.task-content')).toBeVisible();
    const layout = await row.evaluate((element) => {
      const title = element.querySelector('.task-text')!;
      const rects = [title, ...element.querySelectorAll('.task-list-row-labels, time, button')].map(
        (part) => part.getBoundingClientRect(),
      );
      const centers = rects.map((rect) => rect.top + rect.height / 2);
      return {
        centerSpread: Math.max(...centers) - Math.min(...centers),
        titleTruncated: title.scrollWidth > title.clientWidth,
        itemsOverlap: rects.some((rect, index) => index > 0 && rect.left < rects[index - 1].right),
      };
    });
    expect(layout.centerSpread).toBeLessThanOrEqual(1);
    expect(layout.titleTruncated).toBe(true);
    expect(layout.itemsOverlap).toBe(false);
    const addButton = page.getByRole('button', { name: '新建任务', exact: true });
    const addIcon = addButton.locator('svg');
    await expect(addIcon).toHaveCSS('width', '22px');
    await expect(addIcon).toHaveCSS('height', '22px');
    const add = await addButton.boundingBox();
    expect(add!.width).toBe(add!.height);
    expect(width - add!.x - add!.width).toBe(24);
    expect(1000 - add!.y - add!.height).toBe(24);
    expect(
      await page.locator('.content').evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
    await page.screenshot({
      path: join(root, `.test-runtime/ui/task-list-${width}.png`),
      animations: 'disabled',
    });
  }
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.getByRole('button', { name: '新建任务', exact: true }).click();
  await expect(page.locator('[data-slot="sheet-dialog"]')).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('button', { name: '保存任务' })).toBeInViewport();
  await page.screenshot({
    path: join(root, '.test-runtime/ui/task-list-sheet.png'),
    animations: 'disabled',
  });
});

test('official fields save optional time, priority and multiple reminders independently of repeat', async ({
  page,
}) => {
  await page.getByRole('button', { name: '新建任务', exact: true }).click();
  await expect(page.locator('[data-slot="sheet-dialog"]')).toBeInViewport({ ratio: 1 });
  await page.getByRole('textbox', { name: '任务描述', exact: true }).fill('带多个提醒的任务');
  await page.getByRole('button', { name: '选择任务日期' }).click();
  await expect(page.getByRole('grid')).toBeVisible();
  await page.screenshot({
    path: join(root, '.test-runtime/ui/task-list-date-picker.png'),
    animations: 'disabled',
  });
  await page.keyboard.press('Escape');
  const time = page.locator('.task-time-field').getByRole('spinbutton');
  await time.nth(0).press('1');
  await time.nth(0).press('4');
  await time.nth(1).press('3');
  await time.nth(1).press('0');
  await page.locator('.task-priority-picker').getByText('高', { exact: true }).click();
  await expect(page.getByRole('button', { name: '通知时间' })).toBeDisabled();
  await page.getByText('是否通知', { exact: true }).click();
  await page.getByRole('button', { name: '通知时间' }).click();
  await page.getByRole('option', { name: '提前5分钟', exact: true }).click();
  await expect(page.getByRole('option', { name: '提前5分钟', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.getByRole('option', { name: '提前1小时', exact: true }).click();
  await expect(page.getByRole('option', { name: '提前1小时', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.screenshot({
    path: join(root, '.test-runtime/ui/task-list-reminders.png'),
    animations: 'disabled',
  });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('switch', { name: '是否重复' })).not.toBeChecked();
  await page.getByRole('button', { name: '保存任务' }).click();
  const saved = await page.evaluate(() =>
    (window as any).taskFixture.tasks.find((t: any) => t.title === '带多个提醒的任务'),
  );
  expect(saved).toMatchObject({ due_time: '14:30', priority: 1, notify_enabled: 1 });
  expect(saved.reminder_offsets).toEqual([0, 5, 60]);
  expect(saved.due_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
});

test('dropdown supports keyboard submenus and Escape restores trigger focus', async ({ page }) => {
  const trigger = page.getByRole('button', { name: '完成任务清单的交互设计更多操作' });
  await trigger.focus();
  await trigger.press('ArrowDown');
  await page.getByRole('menuitem', { name: '更改优先级' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('menu', { name: '更改优先级', exact: true })).toBeVisible();
  await page.screenshot({
    path: join(root, '.test-runtime/ui/task-list-dropdown.png'),
    animations: 'disabled',
  });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menuitem', { name: '更改优先级' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await expect(page.locator('[data-slot="dropdown-popover"]')).toHaveCount(0);
  await trigger.press('ArrowDown');
  await page.getByRole('menuitem', { name: '更改优先级' }).focus();
  await page.keyboard.press('ArrowRight');
  await page.getByRole('menuitemradio', { name: '低', exact: true }).press('Enter');
  await expect(page.locator('#task-today')).toHaveAttribute('style', /priority-3/);
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
});

test('custom repeat uses number fields and weekday selection, and details expand in place', async ({
  page,
}) => {
  await page.getByRole('button', { name: '新建任务', exact: true }).click();
  await expect(page.locator('[data-slot="sheet-dialog"]')).toBeInViewport({ ratio: 1 });
  await page.getByRole('textbox', { name: '任务描述', exact: true }).fill('自定义重复任务');
  await page.getByRole('button', { name: '选择任务日期' }).click();
  await page.keyboard.press('Escape');
  await page.getByText('是否重复', { exact: true }).click();
  await page.getByRole('button', { name: '重复规则' }).click();
  await page.getByRole('option', { name: '自定义', exact: true }).click();
  const interval = page.locator('[data-slot="number-field"]').filter({ hasText: '每隔' });
  await interval.locator('input').fill('2');
  await interval.locator('input').press('Tab');
  await page.getByRole('button', { name: '周期' }).click();
  await page.getByRole('option', { name: '周', exact: true }).click();
  await page.locator('.task-weekdays').getByText('一', { exact: true }).click();
  await page.locator('.task-weekdays').getByText('五', { exact: true }).click();
  await expect(page.getByRole('switch', { name: '是否通知' })).not.toBeChecked();
  await page.getByRole('button', { name: '备注与更多信息' }).click();
  await page.getByRole('textbox', { name: '任务备注' }).fill('保留说明');
  await page.getByRole('button', { name: '保存任务' }).click();
  const saved = await page.evaluate(() =>
    (window as any).taskFixture.tasks.find((t: any) => t.title === '自定义重复任务'),
  );
  expect(await page.evaluate(() => (window as any).taskFixture.lastSave.repeatRule)).toBe(
    'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR',
  );
  expect(saved.description).toBe('保留说明');
});

test('trash keeps a deleted task restorable and explains retention', async ({ page }) => {
  await page.getByRole('button', { name: '找一个周末，去看看新的展览更多操作' }).click();
  await page.getByRole('menuitem', { name: '删除', exact: true }).click();
  await page.getByRole('button', { name: /回收站/ }).click();
  await expect(page.locator('.task-trash-countdown')).toContainText('剩余 30 天');
  await page.evaluate(async () => {
    await Promise.all(
      document
        .getAnimations()
        .filter((a) => Number(a.effect?.getTiming().duration) < 1000)
        .map((a) => a.finished.catch(() => {})),
    );
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
  await page.screenshot({
    path: join(root, '.test-runtime/ui/task-list-trash.png'),
    animations: 'disabled',
  });
  await page.getByRole('button', { name: '还原 找一个周末，去看看新的展览' }).click();
  await expect(page.locator('.task-list-row')).toHaveCount(0);
});

test('category color picker saves a color without leaving the sheet', async ({ page }) => {
  await page.getByRole('button', { name: '新建分类', exact: true }).click();
  await expect(page.locator('[data-slot="sheet-dialog"]')).toBeInViewport({ ratio: 1 });
  await page.getByRole('textbox', { name: '分类名称', exact: true }).fill('学习安排');
  await page.getByRole('textbox', { name: '分类名称', exact: true }).press('Tab');
  const inputStyle = await page
    .getByRole('textbox', { name: '分类名称', exact: true })
    .evaluate((el) => ({
      shadow: getComputedStyle(el).boxShadow,
      background: getComputedStyle(el).backgroundColor,
    }));
  await expect(page.getByRole('textbox', { name: '分类名称', exact: true })).toHaveClass(
    /input--secondary/,
  );
  expect(inputStyle.background).not.toBe('rgb(255, 255, 255)');
  await page.locator('[data-slot="color-picker-trigger"]').click();
  await page.getByRole('textbox', { name: '颜色值', exact: true }).fill('#dc4545');
  await page.getByRole('textbox', { name: '颜色值', exact: true }).press('Tab');
  await page.screenshot({
    path: join(root, '.test-runtime/ui/task-list-color-picker.png'),
    animations: 'disabled',
  });
  const colorBoxes = await page.evaluate(() =>
    ['color-picker-trigger', 'color-picker-popover', 'color-area'].map((slot) => {
      const r = document.querySelector(`[data-slot="${slot}"]`)!.getBoundingClientRect();
      return { center: r.x + r.width / 2, width: r.width, height: r.height };
    }),
  );
  expect(Math.abs(colorBoxes[0].center - colorBoxes[1].center)).toBeLessThanOrEqual(1);
  expect(Math.abs(colorBoxes[1].center - colorBoxes[2].center)).toBeLessThanOrEqual(1);
  expect(Math.abs(colorBoxes[2].width - colorBoxes[2].height)).toBeLessThanOrEqual(1);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '保存分类', exact: true }).click();
  await expect(page.getByRole('button', { name: '学习安排', exact: true })).toBeVisible();
  expect(
    await page.evaluate(
      () => (window as any).taskFixture.categories.find((c: any) => c.name === '学习安排').color,
    ),
  ).toMatch(/^#dc4545$/i);
});

test('saving one recurring occurrence never stops later occurrences', async ({ page }) => {
  await page.evaluate(() => {
    const f = (window as any).taskFixture;
    f.tasks[1].series_id = 'series-1';
    f.tasks[1].occurrence_at = new Date().toISOString();
    f.series.push({ id: 'series-1', enabled: 1, recurrence: { rrule: 'FREQ=DAILY' } });
    window.dispatchEvent(new Event('task-list-changed'));
  });
  await page.getByRole('button', { name: '完成任务清单的交互设计更多操作' }).click();
  await page.getByRole('menuitem', { name: '编辑详情' }).click();
  await expect(page.locator('[data-slot="sheet-dialog"]')).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('switch', { name: '是否重复' })).toBeDisabled();
  await page.getByRole('textbox', { name: '任务描述', exact: true }).fill('只修改本次描述');
  await page.getByRole('button', { name: '保存任务' }).click();
  expect(await page.evaluate(() => (window as any).taskFixture.series[0].enabled)).toBe(1);
  await page.getByRole('button', { name: '只修改本次描述更多操作' }).click();
  await page.getByRole('menuitem', { name: '编辑详情' }).click();
  await expect(page.locator('[data-slot="sheet-dialog"]')).toBeInViewport({ ratio: 1 });
  await page.getByRole('button', { name: '停止后续重复', exact: true }).click();
  expect(await page.evaluate(() => (window as any).taskFixture.series[0].enabled)).toBe(0);
});
