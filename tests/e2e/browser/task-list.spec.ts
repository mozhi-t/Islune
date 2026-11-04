import { expect, test } from '@playwright/test';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPluginUI } from '../../../packages/plugin-cli/src/ui-build.mjs';
const root = fileURLToPath(new URL('../../../', import.meta.url));
let directory: string;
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
  await page.evaluate(() => {
    (window as any).taskFixture.tasks[0].title =
      '很长的任务描述，应该自然换行且不挤掉操作按钮。'.repeat(8);
    window.dispatchEvent(new Event('task-list-changed'));
  });
  await page.getByRole('button', { name: /所有任务/ }).click();
  await mkdir(join(root, '.test-runtime/ui'), { recursive: true });
  for (const width of [1440, 780]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect(page.locator('.task-content')).toBeVisible();
    const add = await page.getByRole('button', { name: '新建任务', exact: true }).boundingBox();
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
