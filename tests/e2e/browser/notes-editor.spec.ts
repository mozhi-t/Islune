import { expect, test } from '@playwright/test';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPluginUI } from '../../../packages/plugin-cli/src/ui-build.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
let directory: string;
test.beforeAll(async () => {
  directory = await mkdtemp(join(root, '.test-runtime/notes-editor-'));
  await mkdir(join(directory, 'src'));
  // The fixture's imports are rooted in tests/e2e/fixtures, so resolve its
  // entry through a local import instead of moving the source code itself.
  await writeFile(
    join(directory, 'src/ui.tsx'),
    `import ${JSON.stringify(join(root, 'tests/e2e/fixtures/notes-editor.tsx').replaceAll('\\', '/'))};`,
  );
  await buildPluginUI(directory, { entrypoints: { ui: 'ui/index.html' } });
  await writeFile(
    join(directory, 'ui/index.html'),
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><link rel="stylesheet" href="./plugin-ui.css"></head><body style="margin:0"><div id="root"></div><script type="module" src="./plugin-ui.js"></script></body></html>',
  );
});
test.beforeEach(async ({ page }) => {
  page.on('console', (message) => {
    if (message.type() === 'error') console.log(message.text());
  });
  await page.route('**/__notes_editor__/**', async (route) => {
    const path = resolve(
      directory,
      'ui',
      new URL(route.request().url()).pathname.slice('/__notes_editor__/'.length),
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
  await page.goto('/__notes_editor__/index.html');
  await page.locator('.notes-editor .tiptap').waitFor();
  await page.evaluate(async () => {
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
  });
});

test('note view tabs share one row with directory actions on desktop and in the narrow drawer', async ({
  page,
}) => {
  for (const width of [1440, 540]) {
    await page.setViewportSize({ width, height: 1000 });
    if (width === 540) await page.getByRole('button', { name: '展开笔记侧栏' }).click();
    const tabs = (await page.getByRole('tablist', { name: '笔记导航' }).boundingBox())!;
    const action = (await page
      .getByRole('button', { name: '新建分组', exact: true })
      .boundingBox())!;
    expect(tabs.width).toBeLessThanOrEqual(90);
    expect(tabs.height).toBeLessThanOrEqual(30);
    expect(Math.abs(tabs.y + tabs.height / 2 - action.y - action.height / 2)).toBeLessThanOrEqual(
      1,
    );
    expect(tabs.x + tabs.width).toBeLessThanOrEqual(action.x);
    expect(
      await page
        .locator('.notes-sidebar-navigation')
        .evaluate((element) => element.scrollWidth - element.clientWidth),
    ).toBeLessThanOrEqual(1);
  }
  await page.screenshot({
    path: join(root, '.test-runtime/notes-sidebar-compact-round3.png'),
    animations: 'disabled',
  });
});

test('the note breadcrumb stays centered and exposes the full directory path by dragging', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 920 });
  const breadcrumb = page.getByRole('navigation', { name: '笔记目录路径' });
  const scroller = breadcrumb.getByRole('group', { name: '目录层级' });
  await expect(breadcrumb.getByRole('listitem')).toHaveText([
    '工作记录',
    '界面设计',
    '段落编辑验证',
  ]);
  await expect(breadcrumb.getByText('工作记录')).toHaveCSS('opacity', '1');
  await expect(scroller).toHaveAttribute('data-left-scroll', 'false');
  const midpoint = (box: { x: number; width: number }) => box.x + box.width / 2;
  const toolbar = page.locator('.notes-editor-topbar');
  expect(midpoint((await breadcrumb.boundingBox())!)).toBeCloseTo(
    midpoint((await toolbar.boundingBox())!),
    0,
  );

  await page.goto('/__notes_editor__/index.html?deepPath=1');
  const current = breadcrumb.locator('[aria-current="page"]');
  await expect(current).toHaveText('段落编辑验证');
  await expect(breadcrumb.getByRole('listitem')).toHaveCount(8);
  await expect(scroller).toHaveAttribute('data-left-scroll', 'true');
  await expect(scroller).toHaveAttribute('data-scroll-shadow-size', '34');
  await expect(scroller).toHaveCSS('scrollbar-width', 'none');
  const box = (await scroller.boundingBox())!;
  expect(box.width).toBeLessThanOrEqual(384);
  const initial = await scroller.evaluate((element) => element.scrollLeft);
  await page.mouse.move(box.x + 60, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 160, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  expect(await scroller.evaluate((element) => element.scrollLeft)).toBeLessThan(initial);
  await expect(scroller).toHaveAttribute('data-left-right-scroll', 'true');
  await expect(scroller).toHaveCSS('scrollbar-width', 'none');
  await scroller.press('Home');
  await expect(scroller).toHaveAttribute('data-right-scroll', 'true');
  await expect(breadcrumb.getByText('工作记录')).toBeInViewport();
  await scroller.press('End');
  await expect(scroller).toHaveAttribute('data-left-scroll', 'true');

  await page.setViewportSize({ width: 540, height: 920 });
  await expect(scroller).toHaveAttribute('data-left-scroll', 'true');
  const narrow = (await breadcrumb.boundingBox())!;
  const navigation = (await page.locator('.notes-editor-navigation').boundingBox())!;
  const actions = (await page.locator('.notes-editor-actions').boundingBox())!;
  expect(narrow.x).toBeGreaterThanOrEqual(navigation.x + navigation.width);
  expect(narrow.x + narrow.width).toBeLessThanOrEqual(actions.x);
  const title = page.getByRole('textbox', { name: '笔记标题' });
  await title.fill('重命名后的笔记');
  await expect(current).toHaveText('重命名后的笔记');
  await expect(scroller).toHaveAttribute('data-left-scroll', 'true');
});

test('the note body fades at the edges with more content and leaves the history reader unmasked', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 920 });
  await page.goto('/__notes_editor__/index.html?headingCount=24');
  const pane = page.locator('.notes-main');
  await expect(pane).toHaveAttribute('data-orientation', 'vertical');
  await expect(pane).toHaveAttribute('data-bottom-scroll', 'true');
  await expect(pane).toHaveAttribute('data-top-scroll', 'false');
  await expect(pane).toHaveCSS('mask-image', /linear-gradient/);

  await pane.evaluate((element) => (element.scrollTop = 180));
  await expect(pane).toHaveAttribute('data-top-bottom-scroll', 'true');
  await pane.evaluate((element) => (element.scrollTop = element.scrollHeight));
  await expect(pane).toHaveAttribute('data-top-scroll', 'true');
  await expect(pane).toHaveAttribute('data-bottom-scroll', 'false');

  await pane.evaluate((element) => (element.scrollTop = 0));
  await page.getByRole('button', { name: '查看历史记录' }).click();
  const reader = page.getByRole('region', { name: '笔记历史记录' });
  await expect(reader).toBeVisible();
  await expect(pane).toHaveCSS('mask-image', 'none');
  await reader.getByRole('button', { name: '返回笔记' }).click();
  await expect(reader).toHaveCount(0);
  await expect(pane).toHaveCSS('mask-image', /linear-gradient/);

  await page.getByRole('button', { name: '笔记列表' }).click();
  await expect(page.getByRole('heading', { name: '全部笔记', exact: true })).toBeVisible();
  await expect(pane).toHaveCSS('mask-image', 'none');
});

test('note list fills the main pane and stays usable when the directory becomes a drawer', async ({
  page,
}) => {
  await page.getByRole('button', { name: '笔记列表' }).click();
  await expect(page.getByRole('heading', { name: '全部笔记', exact: true })).toBeVisible();
  const sample = page.getByRole('link', { name: /段落编辑验证/ });
  await expect(sample).toContainText('第一段可以独立设置格式');
  await expect(sample).toContainText('界面设计');
  const content = (await page.locator('.content').boundingBox())!;
  expect(await page.locator('.notes-workspace').boundingBox()).toEqual(content);

  await page.setViewportSize({ width: 540, height: 700 });
  const directory = page.getByRole('complementary', { name: '笔记侧栏' });
  const toggle = page.getByRole('button', { name: '展开笔记侧栏' });
  await expect(directory).toBeHidden();
  const main = page.locator('.notes-main');
  const mainBox = await main.boundingBox();
  await toggle.click();
  await expect(directory).toBeVisible();
  await expect(main).toHaveAttribute('inert', '');
  expect(await main.boundingBox()).toEqual(mainBox);
  await page.keyboard.press('Escape');
  await expect(directory).toBeHidden();
  await expect(toggle).toBeFocused();

  await sample.click();
  await expect(page.getByRole('textbox', { name: '笔记标题' })).toHaveValue('段落编辑验证');
  const addNote = page.getByRole('button', { name: '新建笔记' });
  const addSlot = page.locator('.notes-add-slot');
  await expect(addSlot).toHaveAttribute('inert', '');
  await expect(addSlot).not.toBeInViewport();
  await page.getByRole('button', { name: '笔记列表' }).click();
  await expect(addNote).toBeInViewport();
  await expect(addNote).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(addNote.locator('svg')).toHaveCSS('width', '22px');
});

test('large directories reuse both tab panels and preserve scrolling and outline folds', async ({
  page,
}) => {
  await page.goto('/__notes_editor__/index.html?directoryCount=1000&headingCount=200');
  await page.locator('.tiptap').waitFor();
  const tree = page.locator('.notes-tree');
  await expect(page.getByRole('button', { name: '工作记录', exact: true })).toBeVisible();
  expect(await tree.locator('.notes-tree-row').count()).toBeLessThan(50);
  await tree.evaluate((element) => {
    element.scrollTop = 500 * 28;
  });
  await expect
    .poll(() => tree.locator('.notes-tree-row').first().getAttribute('data-tree-key'))
    .not.toBe('folder:archive');
  await page.evaluate(() =>
    Object.assign(window, {
      sidebarNodes: {
        tree: document.querySelector('.notes-tree'),
        outline: document.querySelector('.notes-outline'),
        treeTop: document.querySelector('.notes-tree')!.scrollTop,
      },
    }),
  );
  await page.getByRole('tab', { name: '大纲', exact: true }).click();
  await page.locator('[data-outline-toggle="heading-5"]').click();
  await expect(page.locator('[data-outline-id="heading-6"]')).toHaveCount(0);
  await page.locator('.notes-outline').evaluate((element) => {
    element.scrollTop = 1500;
  });
  await page.evaluate(() => {
    (window as any).sidebarNodes.outlineTop = document.querySelector('.notes-outline')!.scrollTop;
  });
  await page.getByRole('tab', { name: '目录', exact: true }).click();
  expect(await tree.evaluate((element) => element.scrollTop)).toBe(
    await page.evaluate(() => (window as any).sidebarNodes.treeTop),
  );
  const hiddenUpdates = await page.locator('.notes-outline').evaluate(async (element) => {
    let updates = 0;
    const observer = new MutationObserver((records) => (updates += records.length));
    observer.observe(element, {
      attributes: true,
      subtree: true,
      attributeFilter: ['aria-current'],
    });
    document.querySelector('.notes-main')!.scrollTop = 4000;
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    observer.disconnect();
    return updates;
  });
  expect(hiddenUpdates).toBe(0);
  await page.getByRole('tab', { name: '大纲', exact: true }).click();
  expect(
    await page.evaluate(() => {
      const previous = (window as any).sidebarNodes;
      return (
        previous.tree === document.querySelector('.notes-tree') &&
        previous.outline === document.querySelector('.notes-outline') &&
        previous.outlineTop === previous.outline.scrollTop
      );
    }),
  ).toBe(true);
  await page.locator('.notes-outline').evaluate((element) => {
    element.scrollTop = 0;
  });
  await expect(page.locator('[data-outline-toggle="heading-5"]')).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  await expect(page.locator('[data-outline-id="heading-6"]')).toHaveCount(0);
  const rects = await page.evaluate(async () => {
    const rect = HTMLElement.prototype.getBoundingClientRect;
    let count = 0;
    HTMLElement.prototype.getBoundingClientRect = function () {
      count++;
      return rect.call(this);
    };
    try {
      [...document.querySelectorAll<HTMLElement>('[role="tab"]')]
        .find((tab) => tab.textContent === '目录')!
        .click();
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      return count;
    } finally {
      HTMLElement.prototype.getBoundingClientRect = rect;
    }
  });
  expect(rects).toBeLessThan(300);
});

test('switching note list views leaves the directory and its actions intact', async ({ page }) => {
  await page.goto('/__notes_editor__/index.html?directoryCount=1&trashFlow=1');
  await page.getByRole('button', { name: '笔记列表' }).click();
  const sidebar = page.getByRole('complementary', { name: '笔记侧栏' });
  const group = sidebar.getByRole('button', { name: '界面设计', exact: true });
  const active = sidebar.getByRole('button', { name: '段落编辑验证', exact: true });
  const other = sidebar.getByRole('button', { name: '性能验证笔记 0000', exact: true });
  const list = page.locator('.notes-library');
  const otherLink = list.getByRole('link', { name: /性能验证笔记 0000/ });
  const selectView = async (name: string) => {
    await sidebar.getByRole('button', { name: '笔记视图与回收站' }).click();
    await page.getByRole('menuitemcheckbox', { name, exact: true }).click();
    await expect(list.getByRole('heading', { name, exact: true })).toBeVisible();
  };

  for (const view of ['收藏笔记', '最近访问']) {
    await selectView(view);
    await expect(otherLink).toHaveCount(0);
    await expect(group).toHaveAttribute('aria-expanded', 'true');
    await expect(active).toBeVisible();
    await expect(other).toBeVisible();
  }

  await selectView('全部笔记');
  await list.getByRole('button', { name: '笔记操作：性能验证笔记 0000' }).click();
  await page.getByRole('menuitem', { name: '移入回收站' }).click();
  await expect(other).toHaveCount(0);

  await selectView('回收站');
  await expect(otherLink).toBeVisible();
  await expect(group).toHaveAttribute('aria-expanded', 'true');
  await expect(other).toHaveCount(0);
  await expect(active).toBeVisible();
  await sidebar.getByRole('button', { name: '管理笔记：段落编辑验证' }).click();
  await expect(page.getByRole('menuitem', { name: '重命名笔记' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: '恢复笔记' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await active.click();
  await expect(page.locator('.notes-editor .tiptap')).toHaveAttribute('contenteditable', 'true');
});

test('note navigation folds animate visible rows and the sidebar can reverse mid-slide', async ({
  page,
}) => {
  await page.goto('/__notes_editor__/index.html?directoryCount=8&headingCount=18');
  const sidebar = page.locator('.notes-sidebar');
  const close = page.getByRole('button', { name: '收起笔记侧栏' });
  const open = page.getByRole('button', { name: '展开笔记侧栏' });
  await close.click();
  const interrupted = await sidebar.evaluate((element) => {
    const slide = element
      .getAnimations()
      .find(
        (animation) =>
          animation instanceof CSSTransition && animation.transitionProperty === 'transform',
      );
    slide?.pause();
    if (slide) slide.currentTime = 100;
    return element.getBoundingClientRect().left;
  });
  expect(interrupted).toBeGreaterThan(-270);
  expect(interrupted).toBeLessThan(0);
  await open.click();
  await expect
    .poll(() => sidebar.evaluate((element) => element.getBoundingClientRect().left))
    .toBe(0);
  await expect(close).toBeFocused();

  await page.evaluate(() => {
    const animate = Element.prototype.animate;
    const moved: string[] = [];
    Object.assign(window, { noteRowsMoved: moved });
    Element.prototype.animate = function (frames, options) {
      const row = this.getAttribute('data-motion-row');
      if (row) moved.push(row);
      return animate.call(this, frames, options);
    };
  });
  await page.getByRole('button', { name: '折叠分组：界面设计', exact: true }).click();
  await expect(page.getByRole('button', { name: '段落编辑验证', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '展开分组：界面设计', exact: true }).click();
  await expect(page.getByRole('button', { name: '段落编辑验证', exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as any).noteRowsMoved)).toContain('note:sample');

  await page.getByRole('tab', { name: '大纲', exact: true }).click();
  const toggle = page.locator('[data-outline-toggle="heading-5"]');
  await toggle.click();
  await expect(page.locator('[data-outline-id="heading-6"]')).toHaveCount(0);
  await toggle.click();
  await expect(page.locator('[data-outline-id="heading-6"]')).toBeVisible();
  expect(await page.evaluate(() => (window as any).noteRowsMoved)).toContain('heading-6');
});

test('a nested folder can be collapsed and reopened while searching notes', async ({ page }) => {
  const child = page.locator('[data-tree-key="folder:nested"]');
  const disclosure = child.locator('.notes-tree-disclosure');
  const note = page.getByRole('button', { name: '段落编辑验证', exact: true });
  const search = page.getByRole('searchbox', { name: '搜索笔记' });

  await disclosure.click();
  await expect(note).toHaveCount(0);
  await search.fill('段落编辑验证');
  await expect(note).toBeVisible();
  await disclosure.click();
  await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
  await expect(note).toHaveCount(0);
  await disclosure.click();
  await expect(note).toBeVisible();
  await search.clear();
  await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
  await expect(note).toHaveCount(0);
});

test('the selected title starts moving at 40 percent of the scrolled row exits', async ({
  page,
}) => {
  await page.goto('/__notes_editor__/index.html?directoryCount=30');
  await page.getByRole('button', { name: '笔记列表' }).click();
  const row = page.getByRole('link', { name: /性能验证笔记 0024/ });
  await row.scrollIntoViewIfNeeded();
  const motion = await row.evaluate((link: HTMLElement) => {
    function textPosition(element: Element) {
      const range = document.createRange();
      range.selectNodeContents(element);
      const { x, y } = range.getClientRects()[0];
      return { x, y };
    }
    const source = textPosition(link.querySelector('strong')!);
    link.click();
    const title = document.querySelector<HTMLElement>('.notes-open-title')!;
    const reveal = title.getAnimations().find(({ id }) => id === 'notes-open-title')!;
    const groups = [...document.querySelectorAll<HTMLElement>('.notes-open-group')];
    const exits = groups.map((group) => group.getAnimations()[0]);
    const delay = reveal.effect!.getTiming().delay;
    const exitDuration = Number(exits[0].effect!.getTiming().duration);
    const initialPositions = groups.map((group) => group.getBoundingClientRect().top);
    const sampleExit = (time: number) => {
      for (const exit of exits) exit.currentTime = time;
      return groups.map((group, index) => ({
        offset: group.getBoundingClientRect().top - initialPositions[index],
        blur: Number.parseFloat(getComputedStyle(group).filter.slice(5)),
      }));
    };
    const exitStart = sampleExit(0);
    const exitQuarter = sampleExit(exitDuration / 4);
    const exitAtTitleStart = sampleExit(delay);
    const exitMiddle = sampleExit(exitDuration / 2);
    const exitEnd = sampleExit(exitDuration);
    reveal.currentTime = delay / 2;
    const beforeTitleMotion = getComputedStyle(title).opacity;
    reveal.currentTime = delay;
    const start = textPosition(title);
    const exitDuringTitle = sampleExit(delay + 100);
    reveal.currentTime = delay + 100;
    const middle = textPosition(title);
    const duringTitleMotion = Number(getComputedStyle(title).opacity);
    const libraryVisible = !!document.querySelector('.notes-main .notes-library');
    const editorMounted = !!document.querySelector('.notes-main .tiptap');
    const inert = title.closest('.notes-open-backdrop')?.hasAttribute('inert');
    reveal.finish();
    const { x, y } = title.getBoundingClientRect();
    return {
      source,
      start,
      middle,
      exitDuration,
      exitStart,
      exitQuarter,
      exitAtTitleStart,
      exitMiddle,
      exitEnd,
      exitDuringTitle,
      beforeTitleMotion,
      duringTitleMotion,
      libraryVisible,
      editorMounted,
      inert,
      end: { x, y, fontSize: getComputedStyle(title).fontSize },
    };
  });
  expect(motion.libraryVisible).toBe(true);
  expect(motion.editorMounted).toBe(false);
  expect(motion.inert).toBe(true);
  expect(motion.exitDuration).toBe(280);
  expect(motion.exitMiddle[0].offset).toBeLessThan(0);
  expect(motion.exitMiddle[1].offset).toBeGreaterThan(0);
  for (const [index, end] of motion.exitEnd.entries()) {
    expect(motion.exitStart[index].blur).toBe(0);
    expect(Math.abs(motion.exitQuarter[index].offset / end.offset)).toBeLessThan(0.25);
    expect(motion.exitAtTitleStart[index].offset / end.offset).toBeCloseTo(0.4, 2);
    expect(Math.abs(motion.exitDuringTitle[index].offset)).toBeLessThan(Math.abs(end.offset));
    expect(motion.exitQuarter[index].blur).toBeGreaterThan(0);
    expect(motion.exitQuarter[index].blur).toBeLessThan(motion.exitMiddle[index].blur);
    expect(motion.exitMiddle[index].blur).toBeCloseTo(2, 1);
    expect(end.blur).toBe(4);
  }
  expect(motion.beforeTitleMotion).toBe('0');
  expect(motion.duringTitleMotion).toBeGreaterThan(0);
  expect(motion.start.x).toBeCloseTo(motion.source.x, 0);
  expect(motion.start.y).toBeCloseTo(motion.source.y, 0);
  expect(motion.middle.y).toBeLessThan(motion.start.y);
  const editorTitle = page.getByRole('textbox', { name: '笔记标题' });
  await expect(editorTitle).toHaveValue('性能验证笔记 0024');
  const finalBounds = (await editorTitle.boundingBox())!;
  expect(motion.end.x).toBeCloseTo(finalBounds.x, 0);
  expect(motion.end.y).toBeCloseTo(finalBounds.y, 0);
  await expect(editorTitle).toHaveCSS('font-size', motion.end.fontSize);
  await expect(page.locator('.notes-open-backdrop')).toHaveCount(0);
});

test('returning reverses the list transition and restores the scrolled row', async ({ page }) => {
  await page.goto('/__notes_editor__/index.html?directoryCount=30');
  const back = page.getByRole('button', { name: '笔记列表' });
  await back.click();
  const pane = page.locator('.notes-main');
  const note = page.getByRole('link', { name: /性能验证笔记 0024/ });
  await note.scrollIntoViewIfNeeded();
  const scrollTop = await pane.evaluate((element) => element.scrollTop);
  expect(scrollTop).toBeGreaterThan(0);
  await note.click();
  const editorTitle = page.getByRole('textbox', { name: '笔记标题' });
  await expect(editorTitle).toHaveValue('性能验证笔记 0024');
  await editorTitle.fill('返回前重命名的笔记');
  const editorBounds = (await editorTitle.boundingBox())!;

  await page.evaluate(() => {
    const frames = new Promise((resolve) => {
      const observer = new MutationObserver(() => {
        const layer = document.querySelector('.notes-open-backdrop');
        if (!layer) return;
        observer.disconnect();
        const title = layer.querySelector('.notes-open-title')!;
        const groups = [...layer.querySelectorAll('.notes-open-group')];
        const animations = layer.getAnimations({ subtree: true });
        const startTimes = animations.map((animation) => animation.currentTime);
        const startTitle = title.getBoundingClientRect();
        const startRows = groups.map((group) => group.getBoundingClientRect().top);
        for (const animation of animations) animation.currentTime = 70;
        const endRows = groups.map((group) => group.getBoundingClientRect().top);
        const endTitle = title.getBoundingClientRect();
        animations.forEach((animation, index) => {
          animation.currentTime = startTimes[index];
        });
        resolve({
          rates: animations.map((animation) => animation.playbackRate),
          start: { x: startTitle.x, y: startTitle.y, width: startTitle.width },
          end: { y: endTitle.y, width: endTitle.width },
          offsets: endRows.map((top, index) => top - startRows[index]),
        });
      });
      observer.observe(document.querySelector('.notes-workspace')!, { childList: true });
    });
    Object.assign(window, { noteReturnFrames: frames });
  });
  await back.click();
  const motion = await page.evaluate(() => (window as any).noteReturnFrames);
  expect(motion.rates).toEqual([-1, -1, -1, -1]);
  expect(motion.start.x).toBeCloseTo(editorBounds.x, 0);
  expect(motion.start.y).toBeCloseTo(editorBounds.y, 0);
  expect(motion.end.y).toBeGreaterThan(motion.start.y);
  expect(motion.end.width).toBeLessThan(motion.start.width);
  expect(motion.offsets[0]).toBeGreaterThan(0);
  expect(motion.offsets[1]).toBeLessThan(0);
  await expect(page.locator('.notes-open-backdrop')).toHaveCount(0);
  const renamed = page.getByRole('link', { name: /返回前重命名的笔记/ });
  await expect(renamed).toBeFocused();
  expect(await pane.evaluate((element) => element.scrollTop)).toBe(scrollTop);

  await page.getByRole('button', { name: '返回前重命名的笔记', exact: true }).click();
  await expect(editorTitle).toHaveValue('返回前重命名的笔记');
  await back.click();
  await expect(renamed).toBeVisible();
  await expect(page.locator('.notes-open-backdrop')).toHaveCount(0);
});

test('note titles roll changed words, list rows reflow, and editors reveal only from list rows', async ({
  page,
}) => {
  await page.goto('/__notes_editor__/index.html?directoryCount=2&trashFlow=1');
  await page.getByRole('button', { name: '笔记列表' }).click();
  await page.addStyleTag({
    content: '.animated-title-incoming, .animated-title-outgoing { animation-play-state: paused; }',
  });
  const views = page.getByRole('button', { name: '笔记视图与回收站' });
  await views.click();
  await page.getByRole('menuitemcheckbox', { name: '收藏笔记', exact: true }).click();
  const title = page.getByRole('heading', { name: '收藏笔记', exact: true });
  await expect(title.locator('.animated-title-shared')).toHaveText('笔记');
  await expect(title.locator('.animated-title-outgoing')).toHaveText('全部');
  await expect(title.locator('.animated-title-incoming')).toHaveText('收藏');
  await views.click();
  await page.getByRole('menuitemcheckbox', { name: '全部笔记', exact: true }).click();

  await page.evaluate(() => {
    const animate = Element.prototype.animate;
    const calls: { key: string | null; frames: Keyframe[] }[] = [];
    Object.assign(window, { noteMotionCalls: calls });
    Element.prototype.animate = function (frames, options) {
      const key = this.matches('.notes-open-title')
        ? 'reveal'
        : this.getAttribute('data-motion-row');
      if (key && Array.isArray(frames)) calls.push({ key, frames });
      return animate.call(this, frames, options);
    };
  });
  await page.getByRole('button', { name: '笔记操作：段落编辑验证' }).click();
  await page.getByRole('menuitem', { name: '移入回收站' }).click();
  const readCalls = () =>
    page.evaluate(() => (window as any).noteMotionCalls as { key: string; frames: Keyframe[] }[]);
  await expect
    .poll(async () =>
      (await readCalls()).some(
        ({ key, frames }) =>
          key === 'directory-0' && frames[0].transform?.startsWith('translateY('),
      ),
    )
    .toBe(true);

  const note = page.getByRole('link', { name: /性能验证笔记 0001/ });
  // Measure after the reflow has settled so the starting title is visible.
  await note.evaluate(async (link) => {
    await Promise.all(link.parentElement!.getAnimations().map(({ finished }) => finished));
  });
  await note.click();
  await expect(page.getByRole('textbox', { name: '笔记标题' })).toHaveValue('性能验证笔记 0001');
  const reveals = (await readCalls()).filter(({ key }) => key === 'reveal');
  expect(reveals).toHaveLength(1);
  expect(reveals[0].frames[0].transform).toContain(`scale(${14 / 36})`);
  await page.getByRole('button', { name: '性能验证笔记 0000', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '笔记标题' })).toHaveValue('性能验证笔记 0000');
  expect((await readCalls()).filter(({ key }) => key === 'reveal')).toHaveLength(1);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.getByRole('button', { name: '笔记列表' }).click();
  await note.click();
  await expect(page.getByRole('textbox', { name: '笔记标题' })).toHaveValue('性能验证笔记 0001');
  expect((await readCalls()).filter(({ key }) => key === 'reveal')).toHaveLength(1);
});

test('note library menu can rename, favorite and move a note', async ({ page }) => {
  await page.getByRole('button', { name: '笔记列表' }).click();
  await page.getByRole('button', { name: '笔记操作：段落编辑验证' }).click();
  await expect(page.getByRole('menuitem', { name: '导出为 Markdown' })).toBeVisible();
  await page.getByRole('menuitem', { name: '重命名笔记' }).click();
  await page.getByRole('textbox', { name: '笔记名称' }).fill('重命名后的笔记');
  await page.getByRole('button', { name: '保存名称' }).click();

  const more = page.getByRole('button', { name: '笔记操作：重命名后的笔记' });
  await more.click();
  await page.getByRole('menuitem', { name: '收藏笔记', exact: true }).click();
  await more.click();
  await expect(page.getByRole('menuitem', { name: '取消收藏' })).toBeVisible();
  await page.getByRole('menuitem', { name: '移动到分组…' }).click();
  const dialog = page.getByRole('dialog', { name: '移动到分组' });
  await dialog.getByRole('button', { name: /目标分组/ }).click();
  await page.getByRole('option', { name: '归档' }).click();
  await dialog.getByRole('button', { name: '移动', exact: true }).click();
  await expect(page.getByRole('link', { name: /重命名后的笔记/ })).toContainText('归档');
});

test('note library menus support undo, trash actions and deleting a group without deleting notes', async ({
  page,
}) => {
  await page.goto('/__notes_editor__/index.html?trashFlow=1');
  await page.getByRole('button', { name: '笔记列表' }).click();
  const note = page.getByRole('link', { name: /段落编辑验证/ });
  const more = page.getByRole('button', { name: '笔记操作：段落编辑验证' });
  const search = page.getByRole('searchbox', { name: '搜索笔记' });
  await search.fill('找不到的笔记');
  await expect(note).toHaveCount(0);
  await page.getByRole('button', { name: '清空搜索' }).click();
  await expect(note).toBeVisible();

  await more.click();
  const trash = page.getByRole('menuitem', { name: '移入回收站' });
  await expect(trash).toHaveCSS('color', 'rgb(200, 70, 80)');
  await trash.click();
  await expect(note).toHaveCount(0);
  await expect(page.getByText('笔记已移入回收站', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '撤回', exact: true }).click();
  await expect(note).toBeVisible();
  await expect(page.getByRole('button', { name: '已撤回', exact: true })).toBeDisabled();
  await expect(page.getByText('笔记已移入回收站', { exact: true })).toBeVisible();

  const group = page.getByRole('button', { name: '管理分组：界面设计' });
  await group.click();
  await page.getByRole('menuitem', { name: '删除分组' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '删除分组' }).click();
  await expect(group).toHaveCount(0);
  await expect(note).toContainText('工作记录');

  await more.click();
  await trash.click();
  await expect(note).toHaveCount(0);
  await page.getByRole('button', { name: '笔记视图与回收站' }).click();
  await page.getByRole('menuitemcheckbox', { name: '回收站', exact: true }).click();
  await expect(page.getByText(/30 天后自动永久删除/)).toBeVisible();
  await expect(note).toContainText('剩余 30 天');
  await more.click();
  await expect(page.getByRole('menuitem', { name: '恢复笔记' })).toBeVisible();
  await expect(trash).toHaveCount(0);
  await page.getByRole('menuitem', { name: '永久删除' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '永久删除' }).click();
  await expect(note).toHaveCount(0);
});

test('large notes paint navigation before opening the editor and cancel a superseded open', async ({
  page,
}) => {
  await page.goto('/__notes_editor__/index.html?headingCount=1500');
  const body = page.locator('.notes-editor .tiptap');
  await expect(body.locator('[data-block-id="heading-1499"]')).toHaveCount(1);
  const back = page.getByRole('button', { name: '笔记列表' });
  await back.click();
  const note = page.locator('.notes-library-row').first();
  await expect(note).toBeVisible();
  const staged = await note.evaluate((link: HTMLElement) => {
    link.click();
    const inert = !!document.querySelector('.notes-open-backdrop[inert]');
    const editorMounted = !!document.querySelector('.notes-main .tiptap');
    link.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return inert && !editorMounted;
  });
  expect(staged).toBe(true);
  await expect(note).toBeVisible();
  await expect(page.locator('.notes-open-backdrop')).toHaveCount(0);
  await expect(body).toHaveCount(0);

  const firstBatch = await page.evaluate(async () => {
    document.querySelector<HTMLElement>('.notes-library-row')!.click();
    const started = performance.now();
    let skeletons = 0;
    while (performance.now() - started < 5000) {
      await new Promise(requestAnimationFrame);
      skeletons ||= document.querySelectorAll('.notes-body-skeleton > .skeleton').length;
      const editor = document.querySelector('.notes-editor .tiptap');
      if (editor?.querySelector('[data-block-id="heading-0"]'))
        return {
          editable: editor.getAttribute('contenteditable'),
          includesLast: !!editor.querySelector('[data-block-id="heading-1499"]'),
          skeletons,
        };
    }
    return null;
  });
  expect(firstBatch).toEqual({ editable: 'false', includesLast: false, skeletons: 4 });
  const last = body.locator('[data-block-id="heading-1499"]');
  await expect(last).toHaveCount(1);
  await expect(body).toHaveAttribute('contenteditable', 'true');
  await expect(page.locator('.notes-body-skeleton')).toHaveCount(0);
  await expect(body.locator(':scope > [data-block-id^="heading-"]')).toHaveCount(1500);
  await expect(body.locator(':scope > p:not(:last-child)')).toHaveCount(0);
  await expect(page.locator('.note-block-marker')).toHaveCount(0);
  await last.hover();
  await expect(page.locator('button[data-note-block="heading-1499"]')).toBeVisible();
  await expect(page.locator('.note-block-marker')).toHaveCount(1);
  await page.getByRole('textbox', { name: '笔记标题' }).fill('长笔记编辑验证');
  await expect
    .poll(() =>
      page.evaluate(() => {
        const stored = (window as any).noteFixture.documents[0];
        const original = stored.content.blocks.slice(0, 1500);
        return [
          stored.title,
          original.length === 1500 &&
            original.every(
              (block: { id: string }, index: number) => block.id === `heading-${index}`,
            ),
        ];
      }),
    )
    .toEqual(['长笔记编辑验证', true]);
});

test('virtual directory rows support locating, focus retention, rename and keyboard traversal', async ({
  page,
}) => {
  await page.goto('/__notes_editor__/index.html?directoryCount=1000');
  await page.locator('.tiptap').waitFor();
  const tree = page.locator('.notes-tree');
  await page.getByRole('button', { name: '定位当前笔记', exact: true }).click();
  const selected = tree.locator('[data-tree-key="note:sample"]');
  await expect(selected).toBeInViewport();
  await selected.locator('.notes-tree-link').focus();
  await tree.evaluate((element) => {
    element.scrollTop = 0;
  });
  await expect(selected.locator('.notes-tree-link')).toBeFocused();
  await page.keyboard.press('F2');
  const input = page.getByRole('textbox', { name: '重命名笔记', exact: true });
  await expect(input).toBeInViewport();
  await input.fill('虚拟目录中的重命名');
  await input.press('Enter');
  await expect(selected.locator('.notes-tree-link')).toHaveText('虚拟目录中的重命名');
  await selected.locator('.notes-tree-more').focus();
  await page.keyboard.press('Tab');
  await expect(tree.locator('[data-tree-key="__ungrouped"] .notes-tree-disclosure')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(selected.locator('.notes-tree-more')).toBeFocused();
  expect(await tree.locator('.notes-tree-row').count()).toBeLessThan(50);
});

for (const [format, selector] of [
  ['无序列表', 'ul:not([data-type])'],
  ['有序列表', 'ol'],
  ['任务列表', 'ul[data-type="taskList"]'],
  ['引用', 'blockquote'],
  ['代码块', 'pre'],
] as const) {
  test(`${format} keeps the editor instance, exit position and current format highlight`, async ({
    page,
  }) => {
    const editor = page.locator('.tiptap');
    await editor.evaluate((element) => {
      const current = (element as any).editor;
      const probe = {
        editor: current,
        dom: element,
        workspace: element.closest('.notes-workspace'),
        options: 0,
      };
      (window as any).formatProbe = probe;
      const setOptions = current.setOptions.bind(current);
      current.setOptions = (options: unknown) => {
        probe.options++;
        setOptions(options);
      };
    });
    await editor.locator('[data-block-id="first"]').hover();
    await page.locator('button[data-note-block="first"]').click();
    const menu = page.locator('.floating-menu[aria-label="段落格式"]');
    await expect(menu).toBeVisible();
    const position = await menu.evaluate((element) => ({
      x: parseFloat(getComputedStyle(element).left),
      y: parseFloat(getComputedStyle(element).top),
    }));
    await page.evaluate(() => {
      (window as any).formatExitFrames = new Promise((resolve) => {
        document.addEventListener(
          'click',
          () => {
            const frames: { x: number; y: number }[] = [],
              start = performance.now();
            const sample = () => {
              const menu = document.querySelector('.floating-menu[aria-label="段落格式"]');
              if (menu)
                frames.push({
                  x: parseFloat(getComputedStyle(menu).left),
                  y: parseFloat(getComputedStyle(menu).top),
                });
              if (performance.now() - start < 160) requestAnimationFrame(sample);
              else resolve(frames);
            };
            requestAnimationFrame(sample);
          },
          { once: true, capture: true },
        );
      });
    });
    await page.getByRole('menuitemcheckbox', { name: format, exact: true }).click();
    await expect(editor.locator(selector).first()).toBeVisible();
    const frames = await page.evaluate(
      () => (window as any).formatExitFrames as Promise<{ x: number; y: number }[]>,
    );
    for (const frame of frames) {
      expect(frame.x).toBeCloseTo(position.x, 0);
      expect(frame.y).toBeCloseTo(position.y, 0);
    }
    await expect(page.locator('.notes-save-status')).toHaveText('已保存');
    expect(
      await editor.evaluate((element) => {
        const probe = (window as any).formatProbe;
        return (
          element === probe.dom &&
          (element as any).editor === probe.editor &&
          element.closest('.notes-workspace') === probe.workspace
        );
      }),
    ).toBe(true);
    expect(await page.evaluate(() => (window as any).formatProbe.options)).toBe(0);
    await editor.locator(':is(p, pre)[data-block-id]').first().hover();
    await page.locator('.note-block-marker.is-hovered').click();
    await expect(page.getByRole('menuitemcheckbox', { name: format, exact: true })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await expect(page.getByRole('menuitemcheckbox', { name: '正文', exact: true })).toHaveAttribute(
      'aria-checked',
      'false',
    );
    await page.screenshot({
      path: join(root, `.test-runtime/note-format-${format}-round3.png`),
      animations: 'disabled',
    });
  });
}

test('palette closing keeps rounded caps and surface opacity steady', async ({ page }) => {
  const editor = page.locator('.tiptap');
  await editor.locator('p').first().click();
  await expect(editor).toBeFocused();
  await page.keyboard.press('Home');
  await page.keyboard.down('Shift');
  await page.keyboard.press('End');
  await page.keyboard.up('Shift');
  const menu = page.locator('.note-inline-menu');
  await expect(menu).toBeVisible();
  await page.getByRole('button', { name: '文字颜色', exact: true }).click();
  await menu.evaluate(async (element) => {
    await Promise.all(
      element
        .getAnimations({ subtree: true })
        .map((animation) => animation.finished.catch(() => {})),
    );
  });
  await page.screenshot({
    path: join(root, '.test-runtime/note-palette-open-round3.png'),
    animations: 'disabled',
  });
  await menu.evaluate((element) => {
    (window as any).cornerFrames = new Promise((resolve) => {
      document.addEventListener(
        'click',
        () => {
          const frames: {
              height: number;
              cap: number;
              radius: number;
              opacity: number;
              entering: boolean;
            }[] = [],
            start = performance.now();
          const sample = () => {
            const cap = element.querySelector('.note-menu-cap-bottom')!;
            frames.push({
              height: cap.getBoundingClientRect().bottom - element.getBoundingClientRect().top,
              cap: cap.getBoundingClientRect().height,
              radius: parseFloat(getComputedStyle(cap).borderBottomLeftRadius),
              opacity: Number(getComputedStyle(element).opacity),
              entering: element.hasAttribute('data-entering'),
            });
            if (performance.now() - start < 400) requestAnimationFrame(sample);
            else resolve(frames);
          };
          requestAnimationFrame(sample);
        },
        { once: true, capture: true },
      );
    });
  });
  await page.getByRole('button', { name: '文字颜色', exact: true }).click();
  const frames = await page.evaluate(
    () =>
      (window as any).cornerFrames as Promise<
        { height: number; cap: number; radius: number; opacity: number; entering: boolean }[]
      >,
  );
  for (let index = 0; index < frames.length; index++) {
    expect(frames[index].cap).toBeCloseTo(14, 0);
    expect(frames[index].radius).toBe(12);
    expect(frames[index].opacity).toBe(1);
    expect(frames[index].entering).toBe(false);
    if (index) expect(frames[index].height).toBeLessThanOrEqual(frames[index - 1].height + 0.5);
  }
  await writeFile(
    join(root, '.test-runtime/note-palette-close-round3.json'),
    JSON.stringify(frames, null, 2),
  );
  await page.screenshot({
    path: join(root, '.test-runtime/note-palette-closed-round3.png'),
    animations: 'disabled',
  });
});

test('tree controls, paragraph menu sizing and outside dismissal stay aligned', async ({
  page,
}) => {
  const rows = await page.locator('.notes-tree-row').evaluateAll((elements) =>
    elements.map((element) => {
      const link = element.querySelector('.notes-tree-link')!;
      const disclosure = element.querySelector('.notes-tree-disclosure');
      const padding = Number.parseFloat(getComputedStyle(element).paddingInlineStart);
      return {
        depth: Number(element.getAttribute('data-tree-depth')),
        padding,
        labelInset:
          link.querySelector('span')!.getBoundingClientRect().left -
          element.getBoundingClientRect().left -
          padding,
        icons: link.querySelectorAll('svg').length,
        disclosureWidth: disclosure?.getBoundingClientRect().width,
        rowHeight: element.getBoundingClientRect().height,
        linkHeight: link.getBoundingClientRect().height,
      };
    }),
  );
  await page.locator('.tiptap [data-block-id="first"]').hover();
  await page.locator('button[data-note-block="first"]').click();
  const menu = page.locator('.floating-menu[aria-label="段落格式"]');
  await expect(menu).toBeVisible();
  const sizing = await menu.evaluate((element) =>
    [
      element,
      ...element.querySelectorAll(
        '.floating-menu-content, .floating-menu-interior, .note-align, .note-heading-options',
      ),
    ].map((item) => ({ class: item.className, width: item.clientWidth, scroll: item.scrollWidth })),
  );
  await page.screenshot({
    path: join(root, '.test-runtime/notes-menu-layout.png'),
    animations: 'disabled',
  });
  await page.mouse.click(1300, 850);
  await expect(menu).toBeHidden();
  for (const row of rows) {
    expect(row.padding).toBe(4 + row.depth * 18);
    expect(row.labelInset).toBeCloseTo(28, 0);
    expect(row.rowHeight).toBeCloseTo(26, 0);
    expect(row.linkHeight).toBeCloseTo(24, 0);
    if (row.disclosureWidth) {
      expect(row.disclosureWidth).toBeCloseTo(24, 0);
      expect(row.icons).toBe(0);
    } else {
      expect(row.icons).toBe(1);
    }
  }
  for (const box of sizing) expect(box.scroll, box.class).toBeLessThanOrEqual(box.width);
  await page.setViewportSize({ width: 850, height: 620 });
  await page.locator('.tiptap [data-block-id="first"]').hover();
  await page.locator('button[data-note-block="first"]').click();
  await expect(menu).toBeVisible();
  await expect
    .poll(() => menu.evaluate((element) => element.scrollWidth - element.clientWidth))
    .toBe(0);
  await menu.getByRole('menuitem', { name: '段落背景颜色', exact: true }).click();
  await expect
    .poll(() => menu.evaluate((element) => element.scrollWidth - element.clientWidth))
    .toBe(0);
  await page.screenshot({
    path: join(root, '.test-runtime/notes-menu-layout-narrow.png'),
    animations: 'disabled',
  });
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
});

test('paragraph controls align vertically with the first text line across block sizes', async ({
  page,
}) => {
  const editor = page.locator('.tiptap');
  await editor.evaluate((element) => {
    const text = (value: string) => [{ type: 'text', text: value }];
    (element as any).editor.commands.setContent({
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { level: 1, blockId: 'large' },
          content: text('大标题的段落标记'),
        },
        {
          type: 'heading',
          attrs: { level: 4, blockId: 'small' },
          content: text('小标题的段落标记'),
        },
        {
          type: 'paragraph',
          attrs: { blockId: 'wrapped' },
          content: text('换行段落的标记应对齐第一行。'.repeat(20)),
        },
        { type: 'paragraph', attrs: { blockId: 'empty' } },
        {
          type: 'codeBlock',
          attrs: { blockId: 'code' },
          content: text('const firstLine = true;\nconst secondLine = true;'),
        },
      ],
    });
  });
  for (const id of ['large', 'small', 'wrapped', 'empty', 'code']) {
    const block = editor.locator(`[data-block-id="${id}"]`);
    await block.hover();
    const marker = page.locator(`button[data-note-block="${id}"]`);
    await expect(marker).toBeVisible();
    const textCenter = await block.evaluate((element) => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, {
        acceptNode: (node) =>
          node.textContent?.length && !node.parentElement?.closest('.note-block-marker')
            ? NodeFilter.FILTER_ACCEPT
            : NodeFilter.FILTER_REJECT,
      });
      const text = walker.nextNode();
      if (text) {
        const range = document.createRange();
        range.setStart(text, 0);
        range.setEnd(text, 1);
        const rect = range.getBoundingClientRect();
        return rect.top + rect.height / 2;
      }
      return (
        element.getBoundingClientRect().top + parseFloat(getComputedStyle(element).lineHeight) / 2
      );
    });
    const control = (await marker.boundingBox())!;
    expect(control.y + control.height / 2, id).toBeCloseTo(textCenter, 0);
  }
});

test('collapsing a text selection closes its toolbar once without reopening', async ({ page }) => {
  const paragraph = page.locator('.tiptap p').first();
  await paragraph.click({ position: { x: 16, y: 12 } });
  await page.keyboard.press('Home');
  await page.keyboard.down('Shift');
  await page.keyboard.press('End');
  await page.keyboard.up('Shift');
  const toolbar = page.locator('.note-inline-menu[data-state="open"]');
  await expect(toolbar).toBeVisible();
  await toolbar.evaluate(async (element) => {
    await Promise.all(
      element.getAnimations({ subtree: true }).map((animation) => animation.finished),
    );
    const samples: { state: string | null; opacity: number }[] = [];
    (window as any).toolbarSamples = samples;
    const sample = () => {
      const menu = document.querySelector('.note-inline-menu');
      samples.push({
        state: menu?.getAttribute('data-state') ?? null,
        opacity: menu ? Number(getComputedStyle(menu).opacity) : 0,
      });
      if (samples.length < 35) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  await paragraph.click({ position: { x: 35, y: 12 } });
  await expect(toolbar).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as any).toolbarSamples.length)).toBe(35);
  const samples = await page.evaluate(
    () => (window as any).toolbarSamples as { state: string | null; opacity: number }[],
  );
  const firstClosed = samples.findIndex((sample) => sample.state !== 'open');
  expect(firstClosed).toBeGreaterThanOrEqual(0);
  expect(samples.slice(firstClosed).some((sample) => sample.state === 'open')).toBe(false);
  for (let i = firstClosed + 1; i < samples.length; i++) {
    expect(samples[i].opacity).toBeLessThanOrEqual(samples[i - 1].opacity + 0.05);
  }
  await paragraph.click({ position: { x: 16, y: 12 } });
  await page.keyboard.press('Home');
  await page.keyboard.down('Shift');
  await page.keyboard.press('End');
  await page.keyboard.up('Shift');
  await expect(toolbar).toBeVisible();
  await page.mouse.click(30, 30);
  await expect(toolbar).toHaveCount(0);
  await page.waitForTimeout(250);
  await expect(toolbar).toHaveCount(0);
});

test('double clicking the same word can reopen tools after collapsing its selection', async ({
  page,
}) => {
  const paragraph = page.locator('.tiptap p').first();
  const toolbar = page.locator('.note-inline-menu[data-state="open"]');
  for (let attempt = 0; attempt < 3; attempt++) {
    await paragraph.dblclick({ position: { x: 35, y: 12 } });
    await expect(toolbar).toBeVisible();
    expect(await page.evaluate(() => getSelection()?.toString().length)).toBeGreaterThan(0);
    // A separate click must fall outside the native triple-click interval.
    await page.waitForTimeout(550);
    await paragraph.click({ position: { x: 35, y: 12 } });
    await expect.poll(() => page.evaluate(() => getSelection()?.isCollapsed)).toBe(true);
    await expect(toolbar).toHaveCount(0);
    await page.waitForTimeout(550);
  }
});

test('tree, paragraph bookmarks and independent scrolling render', async ({ page }) => {
  await expect(page.locator('.note-block-marker')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '段落格式：¶' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '段落编辑验证', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '全部折叠', exact: true }).click();
  await page.getByRole('button', { name: '定位当前笔记' }).click();
  await expect(page.getByRole('button', { name: '段落编辑验证', exact: true })).toBeVisible();
  await page.locator('.tiptap [data-block-id="first"]').hover();
  await page.getByRole('button', { name: '段落格式：¶' }).first().click();
  await page.getByRole('menuitem', { name: '添加书签', exact: true }).click();
  await expect(
    page
      .getByRole('region', { name: '段落书签' })
      .getByRole('button', { name: '第一段可以独立设置格式' }),
  ).toBeVisible();
  await expect(page.locator('.floating-menu')).toHaveCount(0);
  await page.screenshot({ path: join(root, '.test-runtime/notes-workspace.png'), fullPage: true });
});

test('note prose uses the HeroUI type scale in editing and locked reading', async ({ page }) => {
  const editor = page.locator('.notes-editor [data-slot="prose"] .tiptap');
  await editor.evaluate((element) => {
    (element as any).editor.commands.setContent({
      type: 'doc',
      content: [
        ...Array.from({ length: 6 }, (_, index) => ({
          type: 'heading',
          attrs: { level: index + 1 },
          content: [{ type: 'text', text: `第 ${index + 1} 级标题` }],
        })),
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: '正文使用稳定的字号和行距，阅读长段落时也能跟住每一行。' },
          ],
        },
        { type: 'codeBlock', content: [{ type: 'text', text: 'const value = 1;' }] },
      ],
    });
  });
  const typography = () =>
    editor.evaluate((element) =>
      [...element.querySelectorAll(':scope > :is(h1, h2, h3, h4, h5, h6, p, pre)')].map((block) => {
        const style = getComputedStyle(block);
        return [style.fontSize, style.lineHeight, style.fontWeight];
      }),
    );
  const editing = await typography();
  expect(editing.slice(0, 6).map(([size, , weight]) => [size, weight])).toEqual(
    [36, 30, 24, 20, 18, 16].map((size) => [`${size}px`, '600']),
  );
  expect(editing[6].slice(0, 2)).toEqual(['16px', '28px']);
  expect(editing[7][0]).toBe('14px');
  await expect(editor.locator('pre > code')).toHaveCSS('padding', '0px');
  await expect(page.getByRole('textbox', { name: '笔记标题' })).toHaveCSS('font-size', '36px');

  await page.getByRole('button', { name: '锁定笔记' }).click();
  await expect(editor).toHaveAttribute('contenteditable', 'false');
  await expect(page.locator('.notes-static-title')).toHaveCSS('font-size', '36px');
  expect(await typography()).toEqual(editing);
});

test('pasted image bytes become a durable attachment at the original editor position', async ({
  page,
}) => {
  const editor = page.locator('.notes-editor .tiptap');
  await editor.evaluate(async (element) => {
    const fixture = window as any;
    let attachment: { name: string; dataUrl: string } | undefined;
    fixture.isTauri = true;
    fixture.__TAURI_INTERNALS__ = {
      invoke: async (command: string, args: any) => {
        if (command === 'service_request' && args.operation === 'attachments.create') {
          if (args.pluginId !== 'official.notes' || args.payload.noteId !== 'sample')
            throw new Error('Unexpected attachment owner');
          await new Promise<void>((resolve) => {
            fixture.completeImagePaste = resolve;
          });
          attachment = args.payload;
          return { id: 'pasted-image' };
        }
        if (command === 'attachment_read' && args.id === 'pasted-image') return attachment;
        throw new Error(`Unexpected command ${command}`);
      },
    };

    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 8;
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob((value) => resolve(value!)));
    const clipboard = new DataTransfer();
    clipboard.items.add(new File([blob], 'screenshot.png', { type: 'image/png' }));
    clipboard.setData('text/html', '<img src="file:///C:/clipboard/screenshot.png">');
    (element as any).editor.commands.setTextSelection(1);
    element.dispatchEvent(
      new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: clipboard }),
    );
  });
  await expect.poll(() => page.evaluate(() => !!(window as any).completeImagePaste)).toBe(true);
  const second = editor.locator('[data-block-id="second"]');
  await second.click();
  await page.keyboard.press('End');
  await page.keyboard.insertText('，粘贴时仍可编辑');
  await page.evaluate(() => (window as any).completeImagePaste());

  const image = editor.locator('figure[data-attachment-id="pasted-image"] img');
  await expect(image).toBeVisible();
  await expect
    .poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth))
    .toBe(8);
  expect((await image.boundingBox())!.y).toBeLessThan((await second.boundingBox())!.y);
  await expect(editor).toContainText('第一段可以独立设置格式');
  await expect(second).toContainText('粘贴时仍可编辑');
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).noteFixture.documents[0].content.blocks.find(
            (block: any) => block.type === 'image',
          )?.attrs,
      ),
    )
    .toMatchObject({ attachmentId: 'pasted-image', src: 'islune://attachment/pasted-image' });

  await page.getByRole('button', { name: '笔记列表' }).click();
  await page.getByRole('button', { name: '段落编辑验证', exact: true }).click();
  await expect(image).toBeVisible();
});

test('Windows clipboard HTML with a local image reference uses the native attachment import', async ({
  page,
}) => {
  const editor = page.locator('.notes-editor .tiptap');
  await editor.evaluate((element) => {
    const fixture = window as any;
    const source = 'file:///D:/Tencent%20Files/clipboard/photo.jpg';
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 12;
    fixture.isTauri = true;
    fixture.__TAURI_INTERNALS__ = {
      invoke: async (command: string, args: any) => {
        if (
          command === 'note_import_clipboard_image' &&
          args.source === source &&
          args.noteId === 'sample'
        )
          return { id: 'clipboard-file-image' };
        if (command === 'attachment_read' && args.id === 'clipboard-file-image')
          return { dataUrl: canvas.toDataURL('image/jpeg') };
        throw new Error(`Unexpected command ${command}`);
      },
    };
    const clipboard = new DataTransfer();
    clipboard.setData('text/html', `<span><img src="${source}"></span>`);
    element.dispatchEvent(
      new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: clipboard }),
    );
  });
  const image = editor.locator('figure[data-attachment-id="clipboard-file-image"] img');
  await expect(image).toBeVisible();
  await expect
    .poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth))
    .toBe(12);
});

test('note images resize from their handles or dimensions and reopen at the saved size', async ({
  page,
}) => {
  const editor = page.locator('.notes-editor .tiptap');
  await editor.evaluate((element) => {
    const canvas = document.createElement('canvas');
    canvas.width = 240;
    canvas.height = 150;
    const fixture = window as any;
    fixture.isTauri = true;
    fixture.__TAURI_INTERNALS__ = {
      invoke: async (command: string) => {
        if (command === 'attachment_read') return { dataUrl: canvas.toDataURL() };
        throw new Error(`Unexpected command ${command}`);
      },
    };
    fixture.imageEditor = (element as any).editor;
    const paragraphs = Array.from({ length: 36 }, (_, index) => ({
      type: 'paragraph',
      content: [{ type: 'text', text: `正文 ${index + 1}` }],
    }));
    fixture.imageEditor.commands.setContent({
      type: 'doc',
      content: [
        ...paragraphs.slice(0, 18),
        {
          type: 'image',
          attrs: { attachmentId: 'resize-fixture', src: 'islune://attachment/resize-fixture' },
        },
        ...paragraphs.slice(18),
      ],
    });
  });
  const photo = editor.locator('figure[data-attachment-id="resize-fixture"]');
  const select = photo.getByRole('button', { name: '调整图片大小' });
  const image = photo.locator('img');
  const positionImage = () =>
    image.evaluate((element) => {
      const pane = element.closest('.notes-main')!;
      pane.scrollTop +=
        element.getBoundingClientRect().top - pane.getBoundingClientRect().top - 220;
    });
  await expect(select).toBeVisible();
  await positionImage();
  await image.click();
  const menu = page.getByRole('dialog', { name: '图片尺寸' });
  await expect(menu).toBeVisible();
  await expect(page.locator('.note-image-size-menu')).toHaveCSS(
    'background-color',
    'rgb(255, 255, 255)',
  );
  const fields = menu.locator('[data-slot="number-field-input"]');
  const reset = menu.getByRole('button', { name: '恢复原始尺寸', exact: true });
  await expect(reset.locator('svg')).toBeVisible();
  await expect(reset).toHaveText('');
  const ratio = menu.getByRole('checkbox', { name: '保持长宽比' });
  await expect(ratio).toBeChecked();
  const resetBox = (await reset.boundingBox())!;
  for (const field of await fields.all()) {
    const fieldBox = (await field.boundingBox())!;
    expect(fieldBox.y + fieldBox.height / 2).toBeCloseTo(resetBox.y + resetBox.height / 2, 0);
    expect(fieldBox.x + fieldBox.width).toBeLessThan(resetBox.x);
  }
  const outline = await photo.locator('.note-image-box').evaluate((box) => {
    const style = getComputedStyle(box, '::after');
    return [style.borderTopWidth, style.borderTopStyle, style.top];
  });
  expect(outline).toEqual(['2px', 'dashed', '-3px']);
  await expect(photo.getByRole('button', { name: /^从.*调整图片$/ })).toHaveCount(8);
  const right = photo.getByRole('button', { name: '从右边调整图片' });
  await expect(right).toHaveCSS('cursor', 'ew-resize');
  const pane = page.locator('.notes-main');
  const scrollPosition = () => pane.evaluate((element) => element.scrollTop);
  const originalTop = await scrollPosition();
  expect(originalTop).toBeGreaterThan(0);
  const rightBox = (await right.boundingBox())!;
  const rightX = rightBox.x + rightBox.width / 2;
  const rightY = rightBox.y + rightBox.height / 2;
  await page.mouse.move(rightX, rightY);
  await page.mouse.down();
  await page.mouse.move(rightX + 80, rightY, { steps: 5 });
  await expect(photo.locator('output')).toHaveText(['320', '200']);
  await page.mouse.up();
  await expect(image).toHaveAttribute('width', '320');
  await expect(image).toHaveAttribute('height', '200');
  expect(await scrollPosition()).toBe(originalTop);

  const height = fields.last();
  await height.fill('175');
  await height.press('Enter');
  await expect(image).toHaveAttribute('width', '280');
  await expect(image).toHaveAttribute('height', '175');
  await reset.click();
  await expect(image).not.toHaveAttribute('width');
  await menu.getByText('保持长宽比', { exact: true }).click();
  await expect(ratio).not.toBeChecked();

  const handle = photo.getByRole('button', { name: '从右下调整图片' });
  const corner = (await handle.boundingBox())!;
  const x = corner.x + corner.width / 2;
  const y = corner.y + corner.height / 2;
  await handle.evaluate((element) => {
    element.addEventListener(
      'gotpointercapture',
      (event) => {
        element.releasePointerCapture((event as PointerEvent).pointerId);
      },
      { once: true },
    );
  });
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 30, y + 10);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.mouse.move(x + 70, y + 40, { steps: 5 });
  await expect(photo.locator('output')).toHaveText(['310', '190']);
  await expect(photo.locator('output').first()).toHaveCSS('white-space', 'nowrap');
  await page.mouse.up();
  await expect(image).toHaveAttribute('width', '310');
  await expect(image).toHaveAttribute('height', '190');
  await expect(image).toHaveCSS('width', '310px');
  await expect(image).toHaveCSS('height', '190px');

  await height.fill('200');
  await height.press('Enter');
  await expect(image).toHaveAttribute('height', '200');
  await expect(image).toHaveCSS('height', '200px');
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as any).noteFixture.documents[0].content.blocks.find(
            (block: any) => block.type === 'image',
          )?.attrs,
      ),
    )
    .toMatchObject({ width: 310, height: 200 });
  await page.getByRole('button', { name: '笔记列表' }).click();
  await page.getByRole('button', { name: '段落编辑验证', exact: true }).click();
  await expect(image).toHaveAttribute('height', '200');
  await expect(photo.getByRole('button', { name: /^从.*调整图片$/ })).toHaveCount(0);

  await positionImage();
  await select.press('Enter');
  await handle.press('Shift+ArrowRight');
  await expect(image).toHaveAttribute('width', '320');
  const left = photo.getByRole('button', { name: '从左边调整图片' });
  const leftBox = (await left.boundingBox())!;
  const before = (await image.boundingBox())!;
  await page.mouse.move(leftBox.x + leftBox.width / 2, leftBox.y + leftBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(leftBox.x + leftBox.width / 2 + 25, leftBox.y + leftBox.height / 2);
  const shrinking = (await image.boundingBox())!;
  expect(shrinking.x + shrinking.width).toBeCloseTo(before.x + before.width, 0);
  expect(shrinking.width).toBeLessThan(before.width);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(image).toHaveAttribute('width', '320');
  await expect(image).toHaveCSS('width', '320px');
  await reset.click();
  await expect(image).not.toHaveAttribute('width');
  await expect(image).toHaveCSS('width', '240px');
  await page.getByRole('button', { name: '锁定笔记', exact: true }).click();
  await expect(menu).toHaveCount(0);
  await expect(select).toHaveCount(0);
});

test('note tables size to their content and wrap within the window without narrowing prose', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 920 });
  const editor = page.locator('.notes-editor .tiptap');
  const geometry = () =>
    editor.evaluate((element) => {
      const pane = element.closest('.notes-main')!;
      const table = element.querySelector('table');
      const cells = [...(table?.rows[0].cells ?? [])];
      const longText = cells[1]?.querySelector('p');
      const paneRight = pane.getBoundingClientRect().left + pane.clientWidth;
      return {
        paragraph: element.querySelector(':scope > p')!.getBoundingClientRect().width,
        available: element.clientWidth - parseFloat(getComputedStyle(element).paddingLeft),
        paneOverflow: pane.scrollWidth - pane.clientWidth,
        tableRightInset: table ? paneRight - table.getBoundingClientRect().right : null,
        columns: cells.map((cell) => cell.getBoundingClientRect().width),
        wraps: longText
          ? longText.getBoundingClientRect().height >
            parseFloat(getComputedStyle(longText).lineHeight)
          : false,
      };
    });
  const before = await geometry();
  expect(before.paragraph).toBeGreaterThan(672);
  await editor.evaluate((element) => {
    const table = (values: string[]) => ({
      type: 'table',
      content: [
        {
          type: 'tableRow',
          content: values.map((text) => ({
            type: 'tableCell',
            attrs: { colwidth: [680] },
            content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
          })),
        },
      ],
    });
    const { commands, state } = (element as any).editor;
    commands.insertContentAt(state.doc.content.size, [
      table(['阶段', '说明'.repeat(45) + 'https://example.test/' + 'a'.repeat(120), '状态']),
      table(Array.from({ length: 24 }, (_, index) => `列 ${index + 1}`)),
    ]);
  });
  const checkLayout = async () => {
    const layout = await geometry();
    expect(layout.paragraph).toBeCloseTo(layout.available, 0);
    expect(layout.tableRightInset).toBeGreaterThan(0);
    expect(layout.paneOverflow).toBeLessThanOrEqual(1);
    expect(layout.columns[1]).toBeGreaterThan(layout.columns[0] * 2);
    expect(layout.columns[1]).toBeLessThanOrEqual(22 * 16 + 16);
    expect(layout.wraps).toBe(true);
    return layout;
  };
  const wide = await checkLayout();
  expect(wide.paragraph).toBe(before.paragraph);

  await page.setViewportSize({ width: 540, height: 920 });
  await expect.poll(async () => (await geometry()).available).toBeLessThan(wide.available);
  const narrow = await checkLayout();
  const manyColumns = editor.locator('.tableWrapper').last();
  expect(await manyColumns.evaluate((element) => element.scrollWidth)).toBeGreaterThan(
    narrow.available,
  );
  expect((await manyColumns.boundingBox())!.width).toBeCloseTo(narrow.available, 0);
  await page.getByRole('button', { name: '锁定笔记' }).click();
  await expect(editor).toHaveAttribute('contenteditable', 'false');
  expect(await checkLayout()).toEqual(narrow);
});

test('outline, paragraph bookmarks and history rows align with their content padding', async ({
  page,
}) => {
  await page.locator('.tiptap').evaluate((element) => {
    (element as any).editor.commands.setContent({
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { blockId: 'first', level: 2 },
          content: [{ type: 'text', text: '短标题' }],
        },
        {
          type: 'heading',
          attrs: { blockId: 'child', level: 3 },
          content: [{ type: 'text', text: '子级标题' }],
        },
        {
          type: 'paragraph',
          attrs: { blockId: 'second', bookmarked: true },
          content: [{ type: 'text', text: '段落书签' }],
        },
      ],
    });
  });
  await page.getByRole('tab', { name: '大纲', exact: true }).click();
  await expect(page.locator('.notes-outline-row')).toHaveCount(2);
  for (const row of await page.locator('.notes-outline-row').all()) {
    expect(
      await row.evaluate((element) =>
        Math.abs(
          element.querySelector('.notes-outline-text')!.getBoundingClientRect().left -
            element.getBoundingClientRect().left -
            parseFloat(getComputedStyle(element).paddingLeft),
        ),
      ),
    ).toBeLessThanOrEqual(1);
  }
  const bookmark = page.locator('.notes-bookmark-list button').first();
  await expect(bookmark).toBeVisible();
  expect(
    await bookmark.evaluate(
      (element) =>
        element.querySelector('svg')!.getBoundingClientRect().left -
        element.getBoundingClientRect().left,
    ),
  ).toBeLessThanOrEqual(9);
  await page.screenshot({
    path: join(root, '.test-runtime/notes-outline-layout.png'),
    animations: 'disabled',
  });
  await page.getByRole('button', { name: '查看历史记录', exact: true }).click();
  const reader = page.getByRole('region', { name: '笔记历史记录', exact: true });
  for (const width of [1440, 780]) {
    await page.setViewportSize({ width, height: 1000 });
    const row = reader.locator('.notes-history-session-select').first();
    await expect(row).toBeVisible();
    expect(
      await row.evaluate((element) =>
        Math.abs(
          element.querySelector('strong')!.getBoundingClientRect().left -
            element.getBoundingClientRect().left -
            parseFloat(getComputedStyle(element).paddingLeft),
        ),
      ),
    ).toBeLessThanOrEqual(1);
    const label = reader.locator('.notes-history-filters > label');
    expect(
      await label.evaluate((element) => {
        const text = [...element.childNodes].find(
          (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
        )!;
        const range = document.createRange();
        range.selectNodeContents(text);
        return range.getClientRects().length;
      }),
    ).toBe(1);
    await page.screenshot({
      path: join(root, `.test-runtime/notes-history-layout-${width}.png`),
      animations: 'disabled',
    });
  }
});

test('history reader groups events, marks differences, restores only body and retains a new event', async ({
  page,
}) => {
  await page.getByRole('button', { name: '查看历史记录', exact: true }).click();
  const reader = page.getByRole('region', { name: '笔记历史记录', exact: true });
  await expect(reader).toBeVisible();
  await expect(reader.getByText('2 次保存的综合更改')).toBeVisible();
  await expect(reader.locator('[data-history-inline="delete"]')).toContainText('最初');
  await expect(reader.locator('[data-history-inline="add"]')).toContainText('新增之后');
  await reader
    .getByRole('button', { name: /^展开 .*的详细事件/ })
    .first()
    .click();
  await expect(reader.locator('.notes-history-event')).toHaveCount(2);
  await reader.locator('.notes-history-event').first().click();
  await expect(reader.locator('[data-history-inline="delete"]')).toHaveText(['删除', '前']);
  await reader.getByRole('switch', { name: '显示更改' }).press('Space');
  await expect(reader.locator('[data-history-inline]')).toHaveCount(0);
  await expect(reader.getByRole('document', { name: '历史正文预览' })).toContainText(
    '新增之后的正文',
  );
  await reader.getByRole('button', { name: '还原此历史记录', exact: true }).click();
  await expect(reader.getByRole('button', { name: '已还原', exact: true })).toBeDisabled();
  const stored = await page.evaluate(() => {
    const fixture = (window as any).noteFixture;
    return { document: fixture.documents[0], event: fixture.revisions.at(-1) };
  });
  expect(stored.document.title).toBe('段落编辑验证');
  expect(stored.document.folder_id).toBe('nested');
  expect(stored.event.operation).toBe('restore');
  await page.screenshot({ path: join(root, '.test-runtime/notes-history.png'), fullPage: true });
  await reader.getByRole('button', { name: '返回笔记', exact: true }).click();
  await expect(reader).toHaveCount(0);
  await expect(page.locator('.notes-editor .tiptap')).toContainText('新增之后的正文');
  await expect(page.getByRole('button', { name: '查看历史记录', exact: true })).toBeFocused();
});

test('history supports custom time ranges, read-only locked previews and narrow windows', async ({
  page,
}) => {
  await page.getByRole('button', { name: '锁定笔记', exact: true }).click();
  await expect(page.getByRole('button', { name: '解锁笔记', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '查看历史记录', exact: true }).click();
  const reader = page.getByRole('region', { name: '笔记历史记录', exact: true });
  await expect(reader.getByRole('button', { name: '还原此历史记录', exact: true })).toBeDisabled();
  await expect(reader.getByRole('document', { name: '历史正文预览' })).toHaveAttribute(
    'contenteditable',
    'false',
  );
  await reader.getByRole('button', { name: /历史时间范围/ }).click();
  await page.getByRole('option', { name: '自定义时间', exact: true }).click();
  await reader.getByLabel('历史开始时间').fill('2020-01-02T00:00');
  await reader.getByLabel('历史结束时间').fill('2020-01-01T00:00');
  await reader.getByRole('button', { name: '应用时间范围' }).click();
  await expect(reader.getByRole('alert')).toContainText('开始时间不能晚于结束时间');
  await reader.getByLabel('历史结束时间').fill('2020-01-03T00:00');
  await reader.getByRole('button', { name: '应用时间范围' }).click();
  await expect(reader.getByText('这段时间没有更改记录')).toBeVisible();
  await reader.getByRole('button', { name: /历史时间范围/ }).click();
  await page.getByRole('option', { name: '全部时间', exact: true }).click();
  await expect(reader.getByRole('document', { name: '历史正文预览' })).toBeVisible();
  await page.setViewportSize({ width: 580, height: 850 });
  await page.screenshot({
    path: join(root, '.test-runtime/notes-history-narrow.png'),
    fullPage: true,
  });
  expect(await reader.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.keyboard.press('Escape');
  await expect(reader).toHaveCount(0);
});

test('history completes an activity interval across pages before computing its aggregate', async ({
  page,
}) => {
  await page.evaluate(() => {
    const fixture = (window as any).noteFixture;
    fixture.revisions.splice(0);
    const content = (value: string) => ({
      format: 'islune.note',
      blocks: [
        {
          id: 'first',
          revision: 1,
          type: 'paragraph',
          attrs: {},
          inlines: [{ text: value }],
          children: [],
        },
      ],
    });
    for (let i = 0; i < 211; i++)
      fixture.revisions.push({
        id: `paged-${i}`,
        document_id: 'sample',
        content: content(`修改前 ${i}`),
        result_content: content(`修改后 ${i}`),
        created_at: new Date(Date.now() - i * 1000).toISOString(),
        document_version: 211 - i,
        operation: 'edit',
        summary: { modified: 1 },
      });
  });
  await page.getByRole('button', { name: '查看历史记录', exact: true }).click();
  const reader = page.getByRole('region', { name: '笔记历史记录', exact: true });
  await expect(reader.getByText('211 次保存的综合更改')).toBeVisible();
  await expect(reader.getByRole('button', { name: '加载更多历史记录' })).toHaveCount(0);
  await expect(reader.getByRole('button', { name: '还原此历史记录', exact: true })).toBeEnabled();
  await expect(reader.locator('[data-history-inline="delete"]')).toHaveText(['前', '21']);
});

test('history expansion is interruptible and follows reduced-motion preferences', async ({
  page,
}) => {
  await page.getByRole('button', { name: '查看历史记录', exact: true }).click();
  const reader = page.getByRole('region', { name: '笔记历史记录', exact: true });
  await expect(reader.getByText('2 次保存的综合更改')).toBeVisible();
  await page.evaluate(() => {
    const frames: number[] = [];
    (window as any).historyExpansionFrames = frames;
    const trigger = document.querySelector('.notes-history-session-row > .button')!;
    trigger.addEventListener(
      'click',
      () => {
        function sample() {
          frames.push(
            document.querySelector('.notes-history-session-children')?.getBoundingClientRect()
              .height ?? 0,
          );
          if (frames.length < 24) requestAnimationFrame(sample);
        }
        requestAnimationFrame(sample);
      },
      { once: true, capture: true },
    );
  });
  const toggle = reader.getByRole('button', { name: /^展开 .*的详细事件/ }).first();
  await toggle.click();
  await expect
    .poll(() => page.evaluate(() => (window as any).historyExpansionFrames.length))
    .toBe(24);
  const frames = await page.evaluate(() => (window as any).historyExpansionFrames as number[]);
  expect(frames.some((h) => h > 0 && h < frames.at(-1)! - 2)).toBe(true);
  await reader
    .getByRole('button', { name: /^收起 .*的详细事件/ })
    .first()
    .click();
  await reader
    .getByRole('button', { name: /^展开 .*的详细事件/ })
    .first()
    .click();
  await expect(reader.locator('.notes-history-event')).toHaveCount(2);
  await page.evaluate(() => document.documentElement.classList.add('reduce-motion'));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await reader
    .getByRole('button', { name: /^收起 .*的详细事件/ })
    .first()
    .click();
  await expect(reader.locator('.notes-history-session-children')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(reader).toHaveCount(0);
});

test('history preserves rich block schemas during list conversion, table deletion and code edits', async ({
  page,
}) => {
  await page.evaluate(() => {
    const fixture = (window as any).noteFixture;
    const node = (id: string, type: string, text = '', children: any[] = [], attrs = {}) => ({
      id,
      revision: 1,
      type,
      attrs,
      inlines: text ? [{ text, marks: [] }] : [],
      children,
    });
    const item = (id: string, text: string) =>
      node(id, 'listItem', '', [node(`${id}-text`, 'paragraph', text)]);
    const row = (id: string, text: string) =>
      node(id, 'tableRow', '', [
        node(`${id}-cell`, 'tableCell', '', [node(`${id}-text`, 'paragraph', text)], {
          colspan: 1,
          rowspan: 1,
          colwidth: null,
        }),
      ]);
    const before = {
      format: 'islune.note',
      blocks: [
        node('list', 'bulletList', '', [item('li-a', '保留列表项'), item('li-b', '删除列表项')]),
        node('table', 'table', '', [row('row-a', '保留单元格'), row('row-b', '删除单元格')]),
        node('code', 'codeBlock', '旧代码', [], { language: null }),
        node('heading', 'paragraph', '类型转换保留文字'),
      ],
    };
    const after = {
      format: 'islune.note',
      blocks: [
        node('list', 'orderedList', '', [item('li-a', '保留列表项')], { start: 1 }),
        node('table', 'table', '', [row('row-a', '保留单元格')]),
        node('code', 'codeBlock', '新代码', [], { language: null }),
        node('heading', 'heading', '类型转换保留文字', [], { level: 2 }),
      ],
    };
    fixture.revisions.splice(0, fixture.revisions.length, {
      id: 'rich-history',
      document_id: 'sample',
      content: before,
      result_content: after,
      created_at: new Date().toISOString(),
      operation: 'edit',
      document_version: 2,
      summary: { modified: 3, deleted: 6 },
    });
  });
  await page.getByRole('button', { name: '查看历史记录', exact: true }).click();
  const reader = page.getByRole('region', { name: '笔记历史记录', exact: true });
  const body = reader.getByRole('document', { name: '历史正文预览' });
  await expect(body.locator('ol > li')).toHaveCount(2);
  await expect(body.locator('tr')).toHaveCount(2);
  await expect(body.locator('pre')).toHaveCount(2);
  await expect(body.locator('h2')).toHaveText('类型转换保留文字');
  await expect(body).toContainText('删除单元格');
  await reader.getByRole('switch', { name: '显示更改' }).press('Space');
  await expect(body.locator('ol > li')).toHaveCount(1);
  await expect(body.locator('tr')).toHaveCount(1);
  await expect(body.locator('pre')).toHaveText('新代码');
  await expect(body).not.toContainText('删除单元格');
});

test('only the hovered paragraph shows its Lucide marker and locked notes have none', async ({
  page,
}) => {
  const first = page.locator('.tiptap [data-block-id="first"]');
  const second = page.locator('.tiptap [data-block-id="second"]');
  const firstMarker = page.locator('button[data-note-block="first"]');
  const secondMarker = page.locator('button[data-note-block="second"]');
  await expect(firstMarker).toBeHidden();
  await expect(secondMarker).toBeHidden();
  await first.hover();
  await expect(firstMarker).toBeVisible();
  await expect(firstMarker.locator('svg.lucide-pilcrow')).toHaveCount(1);
  await expect(firstMarker).toHaveText('');
  await expect(secondMarker).toBeHidden();
  // Cross the actual nine-pixel gutter before reaching the control.
  const block = (await first.boundingBox())!;
  const marker = (await firstMarker.boundingBox())!;
  await page.mouse.move(block.x - 4, marker.y + marker.height / 2);
  await expect(firstMarker).toBeVisible();
  await firstMarker.hover();
  await expect(firstMarker).toBeVisible();
  await second.hover();
  await expect(firstMarker).toBeHidden();
  await expect(secondMarker).toBeVisible();
  await page.getByRole('button', { name: '锁定笔记', exact: true }).click();
  await first.hover();
  await expect(page.locator('.note-block-marker')).toHaveCount(0);
  await page.getByRole('button', { name: '解锁笔记', exact: true }).click();
  await expect(firstMarker).toBeHidden();
  await first.hover();
  await expect(firstMarker).toBeVisible();
  await page.screenshot({ path: join(root, '.test-runtime/note-hover-marker.png') });
});

for (const [label, tag, style] of [
  ['有序列表', 'ol', 'decimal'],
  ['无序列表', 'ul', 'disc'],
] as const) {
  test(`${label} shows native markers and keeps nested paragraph controls in one column`, async ({
    page,
  }) => {
    // Plugin fixtures omit Tailwind; include the desktop's list reset so this
    // catches missing markers instead of relying on browser default styles.
    await page.addStyleTag({ content: '@layer base { ol, ul { list-style: none; } }' });
    const editor = page.locator('.notes-editor .tiptap');
    const first = editor.locator('[data-block-id="first"]');
    const reference = page.locator('button[data-note-block="second"]');
    await editor.locator('[data-block-id="second"]').hover();
    const column = (await reference.boundingBox())!.x;
    await first.hover();
    await page.locator('button[data-note-block="first"]').click();
    await page.getByRole('menuitemcheckbox', { name: label, exact: true }).click();
    const list = editor.locator(tag).first();
    await expect(list).toHaveCSS('list-style-type', style);
    await expect(page.locator('.floating-menu[aria-label="段落格式"]')).toHaveCount(0);
    await list.locator('p').first().click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('第二项');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await page.keyboard.type('嵌套项目');
    await expect(list.locator('li')).toHaveCount(3);
    await expect(list.locator(tag)).toHaveCSS('list-style-type', tag === 'ul' ? 'square' : style);
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await page.keyboard.type('第三级项目');
    await expect(list.locator('li')).toHaveCount(4);
    await expect(list.locator(`${tag} ${tag}`)).toHaveCSS(
      'list-style-type',
      tag === 'ul' ? 'note-triangle' : style,
    );
    const nested = list.locator(`${tag} p`).first();
    await nested.hover();
    const control = page.locator('.note-block-marker');
    await expect(control).toBeVisible();
    expect((await control.boundingBox())!.x).toBeCloseTo(column, 1);
    // The full gutter remains traversable even across several list levels.
    const paragraph = (await nested.boundingBox())!;
    const button = (await control.boundingBox())!;
    await page.mouse.move(button.x + button.width + 4, paragraph.y + button.height / 2);
    await expect(control).toBeVisible();
    await control.click();
    await expect(page.getByRole('menu', { name: '段落格式', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 850, height: 900 });
    await nested.hover();
    const resizedColumn = (await control.boundingBox())!.x;
    await editor.locator('[data-block-id="second"]').hover();
    expect(resizedColumn).toBeCloseTo((await reference.boundingBox())!.x, 1);
    await nested.hover();
    await page.screenshot({ path: join(root, `.test-runtime/notes-${style}-list.png`) });
    await page.getByRole('button', { name: '锁定笔记', exact: true }).click();
    await expect(list).toHaveCSS('list-style-type', style);
    await expect(editor.locator('.note-block-marker')).toHaveCount(0);
  });
}

for (const label of ['引用', '任务列表', '插入表格', '代码块']) {
  test(`${label} keeps its paragraph control aligned with ordinary text`, async ({ page }) => {
    const first = page.locator('.tiptap [data-block-id="first"]');
    await page.locator('.tiptap [data-block-id="second"]').hover();
    const column = (await page.locator('button[data-note-block="second"]').boundingBox())!.x;
    await first.hover();
    await page.locator('button[data-note-block="first"]').click();
    await page.getByRole('menuitemcheckbox', { name: label, exact: true }).click();
    const block = page
      .locator('.tiptap :is(p[data-block-id], pre[data-block-id], .tableWrapper)')
      .first();
    await block.hover();
    const control = page.locator('.note-block-marker.is-hovered');
    await expect(control).toBeVisible();
    expect((await control.boundingBox())!.x).toBeCloseTo(column, 1);
  });
}

test('dividers occupy a paragraph row with a centered marker and stable locked spacing', async ({
  page,
}) => {
  const editor = page.locator('.notes-editor .tiptap');
  const before = editor.locator('[data-block-id="first"]');
  const after = editor.locator('[data-block-id="second"]');
  await after.hover();
  await page.locator('button[data-note-block="second"]').click();
  await page.getByRole('menuitemcheckbox', { name: '分隔线', exact: true }).click();
  await expect(page.locator('.floating-menu[aria-label="段落格式"]')).toHaveCount(0);
  const rule = editor.locator('hr');
  await expect(rule).toHaveCount(1);
  for (const width of [1440, 850]) {
    await page.setViewportSize({ width, height: 1000 });
    await rule.hover();
    const marker = page.getByRole('button', { name: '段落格式：—', exact: true });
    await expect(marker).toBeVisible();
    const line = (await rule.boundingBox())!;
    const button = (await marker.boundingBox())!;
    const previous = (await before.boundingBox())!;
    const next = (await after.boundingBox())!;
    expect(line.height).toBeGreaterThanOrEqual(30);
    expect(line.x).toBeCloseTo(previous.x, 1);
    expect(line.width).toBeCloseTo(previous.width, 1);
    expect(button.y + button.height / 2).toBeCloseTo(line.y + line.height / 2, 1);
    expect(line.y + line.height / 2 - previous.y - previous.height).toBeGreaterThanOrEqual(16);
    expect(next.y - line.y - line.height / 2).toBeGreaterThanOrEqual(16);
    await marker.click();
    await expect(page.getByRole('menu', { name: '段落格式', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
  }
  await rule.hover();
  await page.screenshot({ path: join(root, '.test-runtime/notes-divider-spacing.png') });
  const editableRect = (await rule.boundingBox())!;
  await page.getByRole('button', { name: '锁定笔记', exact: true }).click();
  await expect(editor.locator('.note-block-marker')).toHaveCount(0);
  expect((await rule.boundingBox())!.y).toBeCloseTo(editableRect.y, 1);
});

test('task checkboxes align with the first text line across wrapping and nested tasks', async ({
  page,
}) => {
  const editor = page.locator('.notes-editor .tiptap');
  await editor.locator('[data-block-id="first"]').hover();
  await page.locator('button[data-note-block="first"]').click();
  await page.getByRole('menuitemcheckbox', { name: '任务列表', exact: true }).click();
  await expect(page.locator('.floating-menu[aria-label="段落格式"]')).toHaveCount(0);
  const tasks = editor.locator('ul[data-type="taskList"] > li');
  const task = tasks.first();
  const paragraph = task.locator(':scope > div > p').first();
  await paragraph.click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
  await page.keyboard.insertText('1'.repeat(160));
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await page.keyboard.insertText('子任务保持首行对齐');
  await expect(tasks).toHaveCount(2);
  for (const width of [1440, 850]) {
    await page.setViewportSize({ width, height: 1000 });
    const rows = await tasks.evaluateAll((items) =>
      items.map((item) => {
        const checkbox = item.querySelector(':scope > label > input')!.getBoundingClientRect();
        const paragraph = item.querySelector(':scope > div > p')!;
        const text = Array.from(paragraph.childNodes).find(
          (child) => child.nodeType === Node.TEXT_NODE && child.textContent!.length > 0,
        )!;
        const range = document.createRange();
        range.setStart(text, 0);
        range.setEnd(text, 1);
        const firstCharacter = range.getBoundingClientRect();
        return {
          offset: Math.abs(
            checkbox.y + checkbox.height / 2 - firstCharacter.y - firstCharacter.height / 2,
          ),
          right: item.getBoundingClientRect().right,
          height: paragraph.getBoundingClientRect().height,
          lineHeight: parseFloat(getComputedStyle(paragraph).lineHeight),
        };
      }),
    );
    const bounds = (await editor.boundingBox())!;
    for (const row of rows) {
      expect(row.offset).toBeLessThan(2);
      expect(row.right).toBeLessThanOrEqual(bounds.x + bounds.width + 1);
    }
    expect(rows[0].height).toBeGreaterThan(rows[0].lineHeight * 1.5);
  }
  const checkbox = task.locator(':scope > label > input');
  await checkbox.check();
  await expect(checkbox).toBeChecked();
  await paragraph.hover();
  await page.screenshot({ path: join(root, '.test-runtime/notes-task-alignment.png') });
});

test('an opened paragraph menu pins its marker and closing rechecks the stationary pointer', async ({
  page,
}) => {
  const first = page.locator('.tiptap [data-block-id="first"]');
  const second = page.locator('.tiptap [data-block-id="second"]');
  const firstMarker = page.locator('button[data-note-block="first"]');
  const secondMarker = page.locator('button[data-note-block="second"]');
  const menu = page.getByRole('menu', { name: '段落格式', exact: true });
  await first.hover();
  await firstMarker.click();
  await menu.getByRole('menuitem', { name: '添加书签', exact: true }).hover();
  await expect(firstMarker).toBeVisible();
  await expect(firstMarker).toHaveAttribute('aria-expanded', 'true');
  await second.hover();
  await expect(firstMarker).toBeVisible();
  await expect(secondMarker).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(firstMarker).toBeHidden();
  await expect(secondMarker).toBeVisible();
  await expect(secondMarker).toHaveAttribute('aria-expanded', 'false');

  await first.hover();
  await firstMarker.click();
  await menu.getByRole('menuitem', { name: '段落文字颜色', exact: true }).hover();
  await first.hover();
  await page.keyboard.press('Escape');
  await expect(firstMarker).toBeVisible();
  await expect(secondMarker).toBeHidden();

  await firstMarker.click();
  await page.locator('.notes-sidebar-title').hover();
  await expect(firstMarker).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(firstMarker).toBeHidden();
  await expect(secondMarker).toBeHidden();

  await first.hover();
  await firstMarker.click();
  await menu.getByRole('menuitem', { name: '添加书签', exact: true }).click();
  await expect(menu).toBeHidden();
  await expect(firstMarker).toBeHidden();
});
for (const [label, mark, tag, otherLabel, otherTag] of [
  ['上标', 'superscript', 'sup', '下标', 'sub'],
  ['下标', 'subscript', 'sub', '上标', 'sup'],
] as const) {
  test(`${mark} toggles, excludes its counterpart and survives save, reopen, history and Markdown`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const editor = page.locator('.notes-editor .tiptap');
    const first = editor.locator('p').first();
    await first.click({ position: { x: 16, y: 12 } });
    await expect(editor).toBeFocused();
    await page.keyboard.press('Home');
    await page.keyboard.down('Shift');
    await page.keyboard.press('End');
    await page.keyboard.up('Shift');
    await expect(page.locator('.note-inline-menu .floating-menu-interior')).toHaveCSS(
      'filter',
      'none',
    );
    const button = page.getByRole('button', { name: label, exact: true });
    await button.click();
    await expect(first.locator(tag)).toHaveText('第一段可以独立设置格式');
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await expect(first.locator(tag)).toHaveCSS('font-size', '12px');
    await button.click();
    await expect(first.locator(tag)).toHaveCount(0);
    await page.getByRole('button', { name: otherLabel, exact: true }).click();
    await expect(first.locator(otherTag)).toHaveCount(1);
    await button.click();
    await expect(first.locator(otherTag)).toHaveCount(0);
    await page.getByRole('button', { name: '加粗', exact: true }).click();
    await expect(first.locator(`${tag} strong, strong ${tag}`)).toHaveCount(1);
    await page.getByRole('button', { name: '清除格式', exact: true }).click();
    await expect(first.locator('sup, sub, strong')).toHaveCount(0);
    await button.click();
    await page.keyboard.press('Escape');
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as any).noteFixture.documents[0].content.blocks[0].inlines[0].marks,
        ),
      )
      .toContainEqual({ type: mark });
    await page.getByRole('button', { name: '笔记列表' }).click();
    await page.getByRole('button', { name: '新建笔记', exact: true }).click();
    await expect(page.getByRole('textbox', { name: '笔记标题' })).toHaveValue('未命名笔记');
    await page.getByRole('button', { name: '段落编辑验证', exact: true }).click();
    await expect(first.locator(tag)).toHaveText('第一段可以独立设置格式');
    await page.evaluate(() => {
      const fixture = (window as any).noteFixture;
      fixture.revisions.at(-1).result_content = structuredClone(fixture.documents[0].content);
    });
    await page.getByRole('button', { name: '查看历史记录', exact: true }).click();
    const reader = page.getByRole('region', { name: '笔记历史记录', exact: true });
    await reader.getByRole('switch', { name: '显示更改' }).press('Space');
    await expect(reader.locator(`.tiptap ${tag}`)).toHaveText('第一段可以独立设置格式');
    await reader.getByRole('button', { name: '返回笔记', exact: true }).click();
    await page.evaluate(() => {
      (window as any).isTauri = true;
      (window as any).__TAURI_INTERNALS__ = {
        invoke: async (command: string, payload: unknown) => {
          if (command === 'plugin:dialog|save') return 'C:\\fixture\\note.md';
          if (command === 'note_export') (window as any).noteExport = payload;
        },
      };
    });
    await page.getByRole('button', { name: '管理笔记：段落编辑验证', exact: true }).click();
    await page.getByRole('menuitem', { name: '导出为 Markdown', exact: true }).click();
    await expect
      .poll(() => page.evaluate(() => (window as any).noteExport?.content))
      .toContain(`<${tag}>第一段可以独立设置格式</${tag}>`);
    await first.click();
    await expect(editor).toBeFocused();
    await page.keyboard.press('Home');
    await page.keyboard.down('Shift');
    await page.keyboard.press('End');
    await page.keyboard.up('Shift');
    await expect(page.locator('.note-inline-menu .floating-menu-interior')).toHaveCSS(
      'filter',
      'none',
    );
    await expect(page.locator('.note-inline-menu .floating-menu-interior')).toHaveCSS(
      'opacity',
      '1',
    );
    await page.screenshot({
      path: join(root, `.test-runtime/notes-${mark}.png`),
      fullPage: true,
    });
    await editor.evaluate((element) => {
      (element as any).editor.commands.setContent((window as any).noteExport.content, {
        contentType: 'markdown',
      });
    });
    await expect(editor.locator(`p ${tag}`)).toHaveText('第一段可以独立设置格式');
  });
}

test('selection toolbar formats text, block menu converts headings, and lock removes editability', async ({
  page,
}) => {
  const editor = page.locator('.tiptap');
  await editor.locator('p').first().click();
  await expect(editor).toBeFocused();
  await page.keyboard.press('Home');
  await page.keyboard.down('Shift');
  await page.keyboard.press('End');
  await page.keyboard.up('Shift');
  await expect(page.getByRole('toolbar', { name: '文字格式' })).toBeVisible();
  await page.getByRole('button', { name: '加粗', exact: true }).click();
  await expect(editor.locator('p').first().locator('strong')).toHaveText('第一段可以独立设置格式');
  await page.keyboard.press('Escape');
  await page.locator('.tiptap [data-block-id="first"]').hover();
  await page.getByRole('button', { name: '段落格式：¶' }).first().click();
  await page.getByRole('menuitemcheckbox', { name: 'H2 二级标题' }).click();
  await expect(editor.locator('h2')).toContainText('第一段可以独立设置格式');
  await editor.locator('h2').hover();
  await expect(page.locator('button[data-note-block="first"] svg.lucide-heading-2')).toHaveCount(1);
  await page.getByRole('button', { name: '锁定笔记', exact: true }).click();
  await expect(editor).toHaveAttribute('contenteditable', 'false');
  await expect(page.getByRole('heading', { name: '段落编辑验证' })).toBeVisible();
  await editor.locator('h2').click();
  await page.keyboard.type('不能写入');
  await expect(editor).not.toContainText('不能写入');
  await expect(page.getByRole('toolbar', { name: '文字格式' })).toHaveCount(0);
  await page.getByRole('button', { name: '解锁笔记', exact: true }).click();
  await expect(editor).toHaveAttribute('contenteditable', 'true');
  await editor.locator('p').last().click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('解锁后新段落');
  const blocks = editor.locator(':is(p, h2)[data-block-id]');
  await expect(blocks).toHaveCount(3);
  expect(
    await blocks.evaluateAll(
      (elements) =>
        new Set(elements.map((element) => (element as HTMLElement).dataset.blockId)).size,
    ),
  ).toBe(3);
});

test('text tools wait for pointer release and keyboard selection completion', async ({ page }) => {
  const paragraph = page.locator('.tiptap p').first();
  const rect = (await paragraph.boundingBox())!;
  await page.mouse.move(rect.x + 2, rect.y + 12);
  await page.mouse.down();
  await page.mouse.move(rect.x + 110, rect.y + 12, { steps: 6 });
  await page.waitForTimeout(100);
  await expect(page.getByRole('toolbar', { name: '文字格式' })).toHaveCount(0);
  expect(await page.evaluate(() => getSelection()?.toString().length)).toBeGreaterThan(0);
  await page.mouse.move(rect.x + 150, rect.y + 12, { steps: 4 });
  await page.mouse.up();
  await expect(page.getByRole('toolbar', { name: '文字格式' })).toBeVisible();
  await paragraph.click();
  await page.keyboard.press('Home');
  await page.keyboard.down('Shift');
  await page.keyboard.press('End');
  await page.waitForTimeout(100);
  await expect(page.getByRole('toolbar', { name: '文字格式' })).toHaveCount(0);
  await page.keyboard.up('Shift');
  await expect(page.getByRole('toolbar', { name: '文字格式' })).toBeVisible();
});

for (const [direction, width] of [
  ['forward', 1440],
  ['backward', 850],
] as const) {
  test(`text toolbar follows the actual ${direction} selection on wrapped list lines`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width, height: 700 });
    const editor = page.locator('.notes-editor .tiptap');
    const paragraph = editor.locator('[data-block-id="first"]');
    await editor.locator('[data-block-id="second"]').click();
    await page.keyboard.press('End');
    for (let index = 0; index < 8; index++) {
      await page.keyboard.press('Enter');
      await page.keyboard.insertText('用于验证滚动的段落');
    }
    await paragraph.click();
    await page.keyboard.press('Home');
    await page.keyboard.down('Shift');
    await page.keyboard.press('End');
    await page.keyboard.up('Shift');
    await page.keyboard.insertText('0123456789'.repeat(60));
    await paragraph.hover();
    await page.locator('button[data-note-block="first"]').click();
    await page.getByRole('menuitemcheckbox', { name: '有序列表', exact: true }).click();
    await expect(page.locator('.floating-menu[aria-label="段落格式"]')).toHaveCount(0);
    const points = await paragraph.evaluate((element) => {
      const text = Array.from(element.childNodes).find((node) => node.nodeType === Node.TEXT_NODE)!;
      const range = document.createRange();
      const lines = new Map<number, number[]>();
      for (let i = 0; i < text.textContent!.length; i++) {
        range.setStart(text, i);
        range.setEnd(text, i + 1);
        const y = range.getBoundingClientRect().top;
        const indices = lines.get(y) ?? [];
        indices.push(i);
        lines.set(y, indices);
      }
      const rows = [...lines.values()];
      const line = rows[2];
      const start = line[Math.floor(line.length / 2)];
      range.setStart(text, start);
      range.setEnd(text, start + 12);
      const rect = range.getBoundingClientRect();
      return {
        left: rect.left,
        right: rect.right,
        y: rect.top + rect.height / 2,
        multiStart: start,
        multiEnd: rows[3][Math.floor(rows[3].length / 2)],
      };
    });
    await page.mouse.move(direction === 'forward' ? points.left : points.right, points.y);
    await page.mouse.down();
    await page.mouse.move(direction === 'forward' ? points.right : points.left, points.y, {
      steps: 8,
    });
    await page.mouse.up();
    const toolbar = page.locator('.note-inline-menu');
    const expectNearSelection = async () => {
      await expect(toolbar).toBeVisible();
      await expect
        .poll(async () => {
          const selected = await page.evaluate(() => {
            const selection = getSelection()!;
            const range = selection.getRangeAt(0);
            const rects = [...range.getClientRects()].filter((rect) => rect.width > 0);
            const reversed =
              selection.focusNode === range.startContainer &&
              selection.focusOffset === range.startOffset;
            const rect = reversed ? rects[0] : rects.at(-1)!;
            return { center: rect.left + rect.width / 2, top: rect.top };
          });
          const menu = (await toolbar.boundingBox())!;
          // Wider toolbars shift inward near the viewport edge instead of clipping controls.
          const center = Math.max(
            menu.width / 2 + 10,
            Math.min(selected.center, page.viewportSize()!.width - menu.width / 2 - 10),
          );
          return Math.max(
            Math.abs(menu.x + menu.width / 2 - center),
            Math.abs(menu.y + menu.height + 8 - selected.top),
          );
        })
        .toBeLessThan(2);
    };
    await expectNearSelection();
    const firstPosition = (await toolbar.boundingBox())!;
    await page.getByRole('button', { name: '加粗', exact: true }).click();
    const formattedPosition = (await toolbar.boundingBox())!;
    expect(formattedPosition.x).toBeCloseTo(firstPosition.x, 1);
    expect(formattedPosition.y).toBeCloseTo(firstPosition.y, 1);
    await page.getByRole('button', { name: '加粗', exact: true }).click();
    await paragraph.evaluate(
      (element, { direction, from, to }) => {
        const text = Array.from(element.childNodes).find(
          (node) => node.nodeType === Node.TEXT_NODE,
        )!;
        getSelection()!.setBaseAndExtent(
          text,
          direction === 'forward' ? from : to,
          text,
          direction === 'forward' ? to : from,
        );
      },
      { direction, from: points.multiStart, to: points.multiEnd },
    );
    await expectNearSelection();
    await page.screenshot({
      path: join(root, `.test-runtime/notes-selection-${direction}-multiline.png`),
    });
    // A fresh selection gets a fresh position; actions in that menu keep it fixed.
    await paragraph.evaluate((element) => {
      const text = Array.from(element.childNodes).find((node) => node.nodeType === Node.TEXT_NODE)!;
      getSelection()!.setBaseAndExtent(text, 15, text, 27);
    });
    await expectNearSelection();
    let fixed = (await toolbar.boundingBox())!;
    const expectFixed = async () => {
      await expect(toolbar).toBeVisible();
      const bounds = (await toolbar.boundingBox())!;
      expect(bounds.x).toBeCloseTo(fixed.x, 1);
      expect(bounds.y).toBeCloseTo(fixed.y, 1);
    };
    const scrollWithMenu = async (amount: number) => {
      const beforeScroll = (await editor.boundingBox())!;
      const menuBeforeScroll = (await toolbar.boundingBox())!;
      await page.locator('.notes-main').evaluate((element, amount) => {
        element.scrollTop += amount;
      }, amount);
      const afterScroll = (await editor.boundingBox())!;
      const delta = afterScroll.y - beforeScroll.y;
      expect(Math.abs(delta)).toBeGreaterThan(10);
      await expect
        .poll(async () => (await toolbar.boundingBox())!.y)
        .toBeCloseTo(menuBeforeScroll.y + delta, 1);
      fixed = (await toolbar.boundingBox())!;
    };
    await scrollWithMenu(60);
    await page.screenshot({ path: join(root, `.test-runtime/notes-selection-${direction}.png`) });
    const selectedText = await page.evaluate(() => getSelection()!.toString());
    expect(selectedText).toHaveLength(12);
    await page.getByRole('button', { name: '加粗', exact: true }).click();
    await expect(paragraph.locator('strong')).toHaveText(selectedText);
    await expectFixed();
    for (const label of ['斜体', '下划线', '删除线', '行内代码', '清除格式']) {
      await page.getByRole('button', { name: label, exact: true }).click();
      await expectFixed();
    }
    await page.getByRole('button', { name: '文字颜色', exact: true }).click();
    await expect(toolbar.locator('.note-colors')).toBeVisible();
    await expectFixed();
    await scrollWithMenu(-30);
    await page.getByRole('button', { name: '设置颜色 #086ad8', exact: true }).click();
    await expectFixed();
  });
}

test('quick reselection positions the menu at the new range before locking it', async ({
  page,
}) => {
  const paragraph = page.locator('.notes-editor .tiptap p').first();
  await paragraph.click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
  await page.keyboard.insertText('0123456789'.repeat(60));
  const toolbar = page.locator('.note-inline-menu[data-state="open"]');
  for (const start of [5, 80, 10, 90, 15, 75]) {
    const selection = await paragraph.evaluate((element, start) => {
      const text = Array.from(element.childNodes).find((node) => node.nodeType === Node.TEXT_NODE)!;
      const range = document.createRange();
      range.setStart(text, start);
      range.setEnd(text, start + 12);
      const rect = range.getBoundingClientRect();
      return { x: rect.x, y: rect.y, right: rect.right, height: rect.height };
    }, start);
    if (start > 70) {
      await paragraph.evaluate((element, start) => {
        const text = Array.from(element.childNodes).find(
          (node) => node.nodeType === Node.TEXT_NODE,
        )!;
        getSelection()!.setBaseAndExtent(text, start, text, start + 12);
      }, start);
    } else {
      await page.mouse.move(selection.x, selection.y + selection.height / 2);
      await page.mouse.down();
      await page.mouse.move(selection.right, selection.y + selection.height / 2);
      await page.mouse.up();
    }
    await expect(toolbar).toBeVisible();
    await expect
      .poll(async () => {
        const menu = (await toolbar.boundingBox())!;
        return Math.abs(menu.x + menu.width / 2 - (selection.x + selection.right) / 2);
      })
      .toBeLessThan(2);
    await toolbar.evaluate(async (element) => {
      await new Promise(requestAnimationFrame);
      await Promise.all(
        element
          .getAnimations({ subtree: true })
          .map((animation) => animation.finished.catch(() => {})),
      );
    });
    const initial = (await toolbar.boundingBox())!;
    await page.getByRole('button', { name: '斜体', exact: true }).click();
    const after = (await toolbar.boundingBox())!;
    expect(after.x).toBeCloseTo(initial.x, 1);
    expect(after.y).toBeCloseTo(initial.y, 1);
    await page.getByRole('button', { name: '斜体', exact: true }).click();
  }
  await page.screenshot({
    path: join(root, '.test-runtime/notes-selection-quick-reselection.png'),
  });
});

for (const [label, alignment, lastLine] of [
  ['两端对齐', 'justify', 'auto'],
  ['分散对齐', 'distribute', 'justify'],
] as const) {
  test(`${label} lays out the last line correctly and survives save, reopen and history`, async ({
    page,
  }) => {
    const editor = page.locator('.notes-editor .tiptap');
    const first = editor.locator('[data-block-id="first"]');
    const openMenu = async () => {
      await first.hover();
      await page.locator('button[data-note-block="first"]').click();
    };
    await openMenu();
    await page.getByRole('menuitemcheckbox', { name: label, exact: true }).click();
    await expect(first).toHaveCSS('text-align', 'justify');
    await expect(first).toHaveCSS('text-align-last', lastLine);
    await expect(editor.locator('[data-block-id="second"]')).toHaveCSS('text-align', 'start');
    const fillsLine = await first.evaluate((element) => {
      const text = [...element.childNodes].find((node) => node.nodeType === Node.TEXT_NODE)!;
      const range = document.createRange();
      range.selectNodeContents(text);
      return Math.abs(range.getBoundingClientRect().width - element.clientWidth) < 2;
    });
    expect(fillsLine).toBe(alignment === 'distribute');
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as any).noteFixture.documents[0].content.blocks[0].attrs.textAlign,
        ),
      )
      .toBe(alignment);
    await page.getByRole('button', { name: '笔记列表' }).click();
    await page.getByRole('button', { name: '新建笔记', exact: true }).click();
    await expect(page.getByRole('textbox', { name: '笔记标题' })).toHaveValue('未命名笔记');
    await page.getByRole('button', { name: '段落编辑验证', exact: true }).click();
    await expect(first).toHaveCSS('text-align-last', lastLine);
    await openMenu();
    await expect(page.getByRole('menuitemcheckbox', { name: label, exact: true })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await page.keyboard.press('Escape');
    await editor.evaluate((element) => {
      const current = (element as any).editor;
      current.commands.setContent(current.getHTML());
    });
    await expect(first).toHaveCSS('text-align-last', lastLine);
    await page.evaluate(() => {
      const fixture = (window as any).noteFixture;
      fixture.revisions.at(-1).result_content = structuredClone(fixture.documents[0].content);
    });
    await page.getByRole('button', { name: '查看历史记录', exact: true }).click();
    const reader = page.getByRole('region', { name: '笔记历史记录', exact: true });
    await reader.getByRole('switch', { name: '显示更改' }).press('Space');
    await expect(reader.locator('.tiptap [data-block-id="first"]')).toHaveCSS(
      'text-align-last',
      lastLine,
    );
    await reader.getByRole('button', { name: '返回笔记', exact: true }).click();
    await openMenu();
    await page.getByRole('menuitemcheckbox', { name: '左对齐', exact: true }).click();
    await expect(first).toHaveCSS('text-align', 'left');
    await expect(first).toHaveCSS('text-align-last', 'auto');
  });
}

test('alignment is first and the editor more trigger toggles its own menu', async ({ page }) => {
  await page.locator('.tiptap [data-block-id="first"]').hover();
  await page.getByRole('button', { name: '段落格式：¶' }).first().click();
  const menu = page.getByRole('menu', { name: '段落格式', exact: true });
  expect(await menu.evaluate((element) => element.firstElementChild?.className)).toBe('note-align');
  await menu.getByRole('menuitemcheckbox', { name: '居中对齐', exact: true }).click();
  await expect(page.locator('.tiptap p').first()).toHaveCSS('text-align', 'center');
  const more = page.getByRole('button', { name: '笔记更多操作', exact: true });
  for (let index = 0; index < 4; index++) {
    await more.click();
    await expect(more).toHaveAttribute('aria-expanded', index % 2 ? 'false' : 'true');
    if (index % 2)
      await expect(page.getByRole('menu', { name: '笔记更多操作', exact: true })).toBeHidden();
    else
      await expect(
        page.getByRole('menu', { name: '笔记更多操作', exact: true }).getByRole('menuitem'),
      ).toHaveCount(6);
  }
});

test('editor toolbar follows document scrolling and closes when focus leaves the editor', async ({
  page,
}) => {
  const editor = page.locator('.tiptap');
  await editor.locator('p').first().click();
  await expect(editor).toBeFocused();
  await page.keyboard.press('Home');
  await page.keyboard.down('Shift');
  await page.keyboard.press('End');
  await page.keyboard.up('Shift');
  const toolbar = page.locator('.note-inline-menu[data-state="open"]');
  await expect(toolbar).toBeVisible();
  await toolbar.evaluate(async (element) => {
    await Promise.all(
      element
        .getAnimations({ subtree: true })
        .map((animation) => animation.finished.catch(() => {})),
    );
  });
  const before = (await toolbar.boundingBox())!;
  await page.evaluate(() => {
    document.body.style.paddingBottom = '1000px';
    window.scrollTo(0, 20);
  });
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(20);
  await expect(toolbar).toBeVisible();
  await expect.poll(async () => (await toolbar.boundingBox())!.y).toBeCloseTo(before.y - 20, 0);
  await page.getByRole('textbox', { name: '笔记标题', exact: true }).focus();
  await expect(toolbar).toHaveCount(0);
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await editor.locator('[data-block-id="first"]').hover();
  await page.locator('button[data-note-block="first"]').click();
  const blockMenu = page.getByRole('menu', { name: '段落格式', exact: true });
  await expect(blockMenu).toBeVisible();
  await page.getByRole('textbox', { name: '笔记标题', exact: true }).focus();
  await expect(blockMenu).toBeHidden();
});

test('color panels animate without repeatedly resizing the toolbar', async ({ page }) => {
  const editor = page.locator('.tiptap');
  await editor.locator('p').first().click();
  await expect(editor).toBeFocused();
  await page.keyboard.press('Home');
  await page.keyboard.down('Shift');
  await page.keyboard.press('End');
  await page.keyboard.up('Shift');
  const toolbar = page.locator('.note-inline-menu');
  await expect(toolbar).toBeVisible();
  await toolbar.evaluate(async (element) => {
    await Promise.all(
      element
        .getAnimations({ subtree: true })
        .map((animation) => animation.finished.catch(() => {})),
    );
  });
  const session = await page.context().newCDPSession(page);
  await session.send('Performance.enable');
  await session.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const profiles = [];
  for (const name of ['文字颜色', '文字背景色']) {
    const before = await session.send('Performance.getMetrics');
    await toolbar.evaluate((element) => {
      const frames: { time: number; height: number }[] = [];
      (window as any).paletteMotionFrames = new Promise((resolve) => {
        document.addEventListener(
          'click',
          () => {
            const start = performance.now();
            const sample = (time: number) => {
              frames.push({ time, height: element.getBoundingClientRect().height });
              if (performance.now() - start < 420) requestAnimationFrame(sample);
              else resolve(frames);
            };
            requestAnimationFrame(sample);
          },
          { once: true, capture: true },
        );
      });
    });
    await page.getByRole('button', { name, exact: true }).click();
    const frames = await page.evaluate(
      () => (window as any).paletteMotionFrames as Promise<{ time: number; height: number }[]>,
    );
    const after = await session.send('Performance.getMetrics');
    const metrics = Object.fromEntries(
      after.metrics.map(({ name, value }) => [
        name,
        value - (before.metrics.find((metric) => metric.name === name)?.value ?? 0),
      ]),
    );
    const heightChanges = frames
      .slice(1)
      .filter((frame, index) => Math.abs(frame.height - frames[index].height) > 0.1).length;
    profiles.push({ name, heightChanges, metrics, frames });
    await page.getByRole('button', { name, exact: true }).click();
    await page.waitForTimeout(300);
  }
  await session.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  await writeFile(
    join(
      root,
      `.test-runtime/palette-profile-${process.env.ISLUNE_PALETTE_PROFILE ?? 'current'}.json`,
    ),
    JSON.stringify(profiles, null, 2),
  );
  for (const profile of profiles)
    expect(profile.heightChanges, profile.name).toBeLessThanOrEqual(1);
  await page.getByRole('button', { name: '文字颜色', exact: true }).click();
  await page.getByRole('button', { name: '文字背景色', exact: true }).click();
  await page.getByRole('button', { name: '文字颜色', exact: true }).click();
  await expect(page.getByRole('button', { name: '设置颜色 #202124', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '文字颜色', exact: true }).click();
  await expect(toolbar.locator('.note-inline-palette')).toBeHidden();
  await page.getByRole('button', { name: '加粗', exact: true }).focus();
  await page.keyboard.press('End');
  await expect(page.getByRole('button', { name: '清除格式', exact: true })).toBeFocused();
});

for (const width of [1440, 540]) {
  test(`color disclosure keeps the toolbar width at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await page
      .locator('.tiptap p')
      .first()
      .click({ position: { x: 16, y: 12 } });
    await expect(page.locator('.notes-editor .tiptap')).toBeFocused();
    await page.keyboard.press('Home');
    await page.keyboard.down('Shift');
    await page.keyboard.press('End');
    await page.keyboard.up('Shift');
    const toolbar = page.locator('.note-inline-menu');
    await expect(toolbar).toBeVisible();
    await toolbar.evaluate(async (element) => {
      await Promise.all(
        element
          .getAnimations({ subtree: true })
          .map((animation) => animation.finished.catch(() => {})),
      );
    });
    const original = (await toolbar.boundingBox())!;
    await page.evaluate(() => {
      (window as any).paletteFrames = new Promise((resolve) => {
        document.addEventListener(
          'click',
          () => {
            const start = performance.now(),
              frames: { width: number; height: number; x: number; y: number }[] = [];
            const sample = () => {
              const rect = document.querySelector('.note-inline-menu')!.getBoundingClientRect();
              frames.push({ width: rect.width, height: rect.height, x: rect.x, y: rect.y });
              if (performance.now() - start < 420) requestAnimationFrame(sample);
              else resolve(frames);
            };
            requestAnimationFrame(sample);
          },
          { once: true, capture: true },
        );
      });
    });
    await page.getByRole('button', { name: '文字颜色', exact: true }).click();
    await expect(
      toolbar.getByLabel('文字颜色', { exact: true }).filter({ has: page.locator('button') }),
    ).toBeVisible();
    const frames = (await page.evaluate(() => (window as any).paletteFrames)) as {
      width: number;
      height: number;
      x: number;
      y: number;
    }[];
    expect(Math.max(...frames.map((frame) => frame.width))).toBeLessThanOrEqual(original.width + 1);
    expect(Math.max(...frames.map((frame) => frame.height))).toBeGreaterThan(original.height);
    for (const frame of frames) {
      expect(frame.x).toBeCloseTo(original.x, 1);
      expect(frame.y).toBeCloseTo(original.y, 1);
    }
    await page.getByRole('button', { name: '设置颜色 #086ad8', exact: true }).click();
    await page.getByRole('button', { name: '文字背景色', exact: true }).click();
    await page.getByRole('button', { name: '设置颜色 #fff3c4', exact: true }).click();
    expect((await toolbar.boundingBox())!.width).toBeCloseTo(original.width, 0);
    const bounds = (await toolbar.boundingBox())!;
    expect(bounds.x).toBeCloseTo(original.x, 1);
    expect(bounds.y).toBeCloseTo(original.y, 1);
    const panel = (await toolbar.locator('.note-colors').boundingBox())!;
    expect(panel.x).toBeGreaterThanOrEqual(bounds.x);
    expect(panel.x + panel.width).toBeLessThanOrEqual(bounds.x + bounds.width + 1);
    await page.screenshot({ path: join(root, `.test-runtime/note-color-panel-${width}.png`) });
  });
}

test('paragraph colors, tables and reduced motion keep the same editor and menu semantics', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.locator('.tiptap [data-block-id="first"]').hover();
  await page.getByRole('button', { name: '段落格式：¶' }).first().click();
  const menu = page.getByRole('menu', { name: '段落格式', exact: true });
  await expect(menu).toBeVisible();
  await page.getByRole('menuitem', { name: '段落背景颜色', exact: true }).click();
  await page.getByRole('button', { name: '设置颜色 #fff3c4', exact: true }).click();
  await expect(page.locator('.tiptap p').first()).toHaveCSS(
    'background-color',
    'rgb(255, 243, 196)',
  );
  await page.keyboard.press('Escape');
  await page.locator('.tiptap [data-block-id="first"]').hover();
  await page.getByRole('button', { name: '段落格式：¶' }).first().click();
  await page.getByRole('menuitemcheckbox', { name: '插入表格', exact: true }).click();
  await expect(page.locator('.tiptap table')).toHaveCount(1);
  await expect(page.locator('.tiptap table tr')).toHaveCount(3);
  await page.locator('.tiptap table').hover({ position: { x: 1, y: 1 } });
  await expect(page.getByRole('button', { name: '段落格式：表格', exact: true })).toBeVisible();
  await expect(
    page.getByRole('button', { name: '段落格式：表格', exact: true }).locator('svg.lucide-table'),
  ).toHaveCount(1);
  const viewport = page.viewportSize()!;
  await page.getByRole('button', { name: '段落格式：表格', exact: true }).click();
  await expect
    .poll(async () => {
      const rect = await page
        .locator('.floating-menu[aria-label="段落格式"][data-state="open"]')
        .boundingBox();
      return !!rect && rect.x >= 0 && rect.y >= 0 && rect.y + rect.height <= viewport.height + 1;
    })
    .toBe(true);
  await page.screenshot({ path: join(root, '.test-runtime/notes-block-menu.png'), fullPage: true });
});

test('group names toggle, root indentation matches, creation and double-click rename stay inline', async ({
  page,
}) => {
  await expect(page.getByRole('combobox', { name: '笔记分类' })).toHaveCount(0);
  const group = page.getByRole('button', { name: '工作记录', exact: true });
  const ungrouped = page.getByRole('button', { name: '未分组', exact: true });
  expect(
    await group.evaluate(
      (element) => getComputedStyle(element.closest('.notes-tree-row')!).paddingLeft,
    ),
  ).toBe(
    await ungrouped.evaluate(
      (element) => getComputedStyle(element.closest('.notes-tree-row')!).paddingLeft,
    ),
  );
  await group.click();
  await expect(page.getByRole('button', { name: '段落编辑验证', exact: true })).toBeHidden();
  await group.click();
  await expect(page.getByRole('button', { name: '段落编辑验证', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '新建分组', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const rename = page.getByRole('textbox', { name: '重命名分组', exact: true });
  await rename.fill('新建子组');
  await rename.press('Enter');
  await expect(page.getByRole('button', { name: '新建子组', exact: true })).toBeVisible();
  expect(
    await page.evaluate(() => {
      const fixture = (window as any).noteFixture;
      return fixture.folders.find((row: any) => row.name === '新建子组').parent_id;
    }),
  ).toBe('root');
  await page.getByRole('button', { name: '新建子组', exact: true }).dblclick();
  await rename.fill('取消改名');
  await rename.press('Escape');
  await expect(page.getByRole('button', { name: '新建子组', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '新建子组', exact: true }).dblclick();
  await rename.fill('原地改名');
  await rename.press('Enter');
  await expect(page.getByRole('button', { name: '原地改名', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '段落编辑验证', exact: true }).dblclick();
  const note = page.getByRole('textbox', { name: '重命名笔记', exact: true });
  await note.fill('笔记改名');
  await note.press('Enter');
  await expect(page.getByRole('textbox', { name: '笔记标题', exact: true })).toHaveValue(
    '笔记改名',
  );
});

test('rapid menu toggles keep every item and the text layer unclipped', async ({ page }) => {
  const button = page.getByRole('button', { name: '管理分组：工作记录', exact: true });
  for (let index = 0; index < 5; index++) {
    await button.click();
    if (index % 2 === 0)
      await expect(page.getByRole('menuitem', { name: '新建子分组', exact: true })).toBeVisible();
  }
  await expect(
    page.getByRole('menu', { name: '笔记与分组管理' }).getByRole('menuitem'),
  ).toHaveCount(4);
  await expect(page.locator('.floating-menu-interior')).toHaveCSS('clip-path', 'none');
  await expect(page.locator('.floating-menu-interior')).toHaveCSS('filter', 'none');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '管理笔记：段落编辑验证', exact: true }).click();
  for (const name of ['重命名笔记', '收藏笔记', '导出为 Markdown', '移动到分组…', '移入回收站'])
    await expect(page.getByRole('menuitem', { name, exact: true })).toBeVisible();
  await page.getByRole('menuitem', { name: '收藏笔记', exact: true }).click();
  await page.getByRole('button', { name: '管理笔记：段落编辑验证', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: '取消收藏', exact: true })).toBeVisible();
});

test('Chinese italics, strike and color selection are visible; code marker escapes scrolling clip', async ({
  page,
}) => {
  const editor = page.locator('.tiptap');
  await editor.locator('p').first().click();
  await expect(editor).toBeFocused();
  await page.keyboard.press('Home');
  await page.keyboard.down('Shift');
  await page.keyboard.press('End');
  await page.keyboard.up('Shift');
  await page.getByRole('button', { name: '斜体', exact: true }).click();
  await page.getByRole('button', { name: '删除线', exact: true }).click();
  await expect(editor.locator('em')).toHaveCSS('font-style', 'italic');
  await expect(editor.locator('s')).toHaveCSS('text-decoration-line', 'line-through');
  await expect(editor).toHaveCSS('font-synthesis', 'style');
  await page.getByRole('button', { name: '文字颜色', exact: true }).click();
  const blue = page.getByRole('button', { name: '设置颜色 #086ad8', exact: true });
  await blue.click();
  await expect(blue).toHaveAttribute('aria-pressed', 'true');
  await expect(blue).toHaveCSS('outline-width', '2px');
  await page.getByRole('button', { name: '文字背景色', exact: true }).click();
  const yellow = page.getByRole('button', { name: '设置颜色 #fff3c4', exact: true });
  await yellow.click();
  await expect(yellow).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    (window as any).isTauri = true;
    (window as any).__TAURI_INTERNALS__ = {
      invoke: async (command: string, payload: unknown) => {
        if (command === 'plugin:dialog|save') return 'C:\\fixture\\note.md';
        if (command === 'note_export') (window as any).noteExport = payload;
      },
    };
  });
  await page.getByRole('button', { name: '管理笔记：段落编辑验证', exact: true }).click();
  await page.getByRole('menuitem', { name: '导出为 Markdown', exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => (window as any).noteExport?.content))
    .toContain('第一段可以独立设置格式');
  expect(await page.evaluate(() => (window as any).noteExport.content)).toContain('~~');
  await page.locator('.tiptap [data-block-id="first"]').hover();
  await page.getByRole('button', { name: '段落格式：¶' }).first().click();
  await page.getByRole('menuitemcheckbox', { name: '代码块', exact: true }).click();
  const marker = page.getByRole('button', { name: '段落格式：</>', exact: true });
  await editor.locator('pre').hover();
  await expect(marker).toBeVisible();
  await expect(marker.locator('svg.lucide-code-xml')).toHaveCount(1);
  const markerRect = await marker.boundingBox();
  const pre = await editor.locator('pre').boundingBox();
  expect(markerRect!.x + markerRect!.width).toBeLessThanOrEqual(pre!.x);
  await expect(editor.locator('pre button')).toHaveCount(0);
  await marker.click();
  await expect(page.getByRole('menu', { name: '段落格式' })).toBeVisible();
  await page.keyboard.press('Escape');
  const title = page.getByRole('textbox', { name: '笔记标题' });
  await title.focus();
  await expect(title).toHaveCSS('outline-style', 'none');
  expect(
    await page
      .locator('.notes-title-field')
      .evaluate((element) => getComputedStyle(element, '::after').transformOrigin.split(' ')[0]),
  ).toBe('0px');
});

test('long press lifts only one row and animated indicators move between hierarchy levels', async ({
  page,
}) => {
  const source = page.getByRole('button', { name: '段落编辑验证', exact: true });
  const box = (await source.boundingBox())!;
  const start = { x: box.x + Math.min(55, box.width / 2), y: box.y + box.height / 2 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.waitForTimeout(370);
  await expect(page.locator('.notes-drag-overlay')).toBeVisible();
  const target = (await page.getByRole('button', { name: '未分组', exact: true }).boundingBox())!;
  await page.mouse.move(start.x, target.y + target.height / 2, { steps: 8 });
  await expect(page.locator('.notes-drop-indicator')).toHaveAttribute('data-drop-parent', '');
  await expect(page.locator('.notes-drop-indicator')).toHaveAttribute('data-drop-depth', '1');
  const rootGroup = (await page
    .getByRole('button', { name: '工作记录', exact: true })
    .boundingBox())!;
  await page.mouse.move(start.x + 18, rootGroup.y + rootGroup.height / 2, { steps: 8 });
  await expect(page.locator('.notes-drop-indicator')).toHaveAttribute('data-drop-parent', 'root');
  await page.mouse.up();
  await expect(page.locator('.notes-drag-overlay')).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => (window as any).noteFixture.documents[0].folder_id))
    .toBe('root');
});

test('dragging a group carries its subtree and auto-opens the destination', async ({ page }) => {
  const source = page.getByRole('button', { name: '界面设计', exact: true });
  const box = (await source.boundingBox())!;
  const start = { x: box.x + 45, y: box.y + box.height / 2 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.waitForTimeout(370);
  await expect(page.locator('.notes-drag-overlay strong')).toHaveText('界面设计');
  const target = page.getByRole('button', { name: '归档', exact: true });
  const rect = (await target.boundingBox())!;
  await page.mouse.move(start.x + 18, rect.y + rect.height / 2, { steps: 8 });
  await expect(page.locator('.notes-drop-indicator')).toHaveAttribute(
    'data-drop-parent',
    'archive',
  );
  await expect(target).toHaveAttribute('aria-expanded', 'true');
  await page.mouse.up();
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as any).noteFixture.folders.find((row: any) => row.id === 'nested').parent_id,
      ),
    )
    .toBe('archive');
  expect(await page.evaluate(() => (window as any).noteFixture.documents[0].folder_id)).toBe(
    'nested',
  );
  await page.getByRole('button', { name: '界面设计', exact: true }).click();
  await expect(page.getByRole('button', { name: '段落编辑验证', exact: true })).toBeVisible();
});
