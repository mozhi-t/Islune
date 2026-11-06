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
    content: '.task-title-incoming, .task-title-outgoing { animation-play-state: paused; }',
  });
  const heading = page.locator('.task-heading h1');
  await page.getByRole('button', { name: /^今天任务/ }).click();
  await expect(heading).toHaveAccessibleName('今天任务');
  await expect(heading.locator('.task-title-outgoing')).toHaveText('所有');
  await expect(heading.locator('.task-title-incoming')).toHaveText('今天');
  await expect(heading.locator('.task-title-outgoing')).toHaveCSS('filter', 'none');
  await expect(heading.locator('.task-title-incoming')).toHaveCSS('filter', 'none');
  await expect(heading.getByText('任务', { exact: true })).toHaveCSS('animation-name', 'none');

  await page.getByRole('button', { name: /^个人备忘 \d+$/ }).click();
  await expect(heading.locator('.task-title-outgoing')).toHaveText('今天任务');
  await expect(heading.locator('.task-title-incoming')).toHaveText('个人备忘');
  await paused.evaluate((style) => style.remove());
  await expect(heading).toHaveText('个人备忘');

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.getByRole('button', { name: /^所有任务/ }).click();
  await expect(heading).toHaveText('所有任务');
  await expect(heading.locator('.task-title-change')).toHaveCount(0);
});
test('shared title words slide between their measured positions when the prefix changes width', async ({
  page,
}) => {
  await page.addStyleTag({
    content: '.task-title-incoming, .task-title-outgoing { animation-play-state: paused; }',
  });
  const heading = page.locator('.task-heading h1');
  const initial = await heading.evaluate((element) => {
    const range = document.createRange();
    range.setStart(element.firstChild!, 2);
    range.setEnd(element.firstChild!, 3);
    return range.getBoundingClientRect().left;
  });
  await page.getByRole('button', { name: /^近7天任务/ }).click();
  const shared = heading.locator('.task-title-shared');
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
