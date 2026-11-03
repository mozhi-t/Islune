import { expect, test } from '@playwright/test';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPluginUI } from '../../../packages/plugin-cli/src/ui-build.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
let directory: string;
test.beforeAll(async () => {
  directory = await mkdtemp(join(root, '.test-runtime/note-outline-'));
  await mkdir(join(directory, 'src'));
  await writeFile(
    join(directory, 'src/ui.tsx'),
    `import ${JSON.stringify(join(root, 'tests/e2e/fixtures/note-outline.tsx').replaceAll('\\', '/'))};`,
  );
  await buildPluginUI(directory, { entrypoints: { ui: 'ui/index.html' } });
  await writeFile(
    join(directory, 'ui/index.html'),
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><link rel="stylesheet" href="./plugin-ui.css"></head><body style="margin:0"><div id="root"></div><script type="module" src="./plugin-ui.js"></script></body></html>',
  );
});

test.beforeEach(async ({ page }) => {
  await page.route('**/__note_outline__/**', async (route) => {
    const path = resolve(
      directory,
      'ui',
      new URL(route.request().url()).pathname.slice('/__note_outline__/'.length),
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
  await page.goto('/__note_outline__/index.html');
  await page.locator('[data-outline-id="heading-0"]').waitFor();
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
});

test('thousands of headings keep a bounded DOM and logarithmic scroll measurements', async ({
  page,
}) => {
  const rows = page.locator('.notes-outline-row');
  expect(await rows.count()).toBeLessThan(50);
  const guides = page.locator('.notes-outline-guide');
  const guideStyles = await guides.evaluateAll((elements) =>
    elements.map((element) => element.getAttribute('style')),
  );
  expect(guideStyles.length).toBeGreaterThan(0);
  await page.locator('[data-outline-id="heading-3"]').hover();
  await page.locator('[data-outline-id="heading-4"]').hover();
  expect(
    await guides.evaluateAll((elements) =>
      elements.map((element) => element.getAttribute('style')),
    ),
  ).toEqual(guideStyles);
  await expect(page.locator('.notes-outline-items > svg')).toHaveCount(0);
  await expect(page.locator('.notes-outline-dot')).toHaveCount(0);

  const metrics = await page.evaluate(async () => {
    const workspace = document.querySelector('.notes-workspace')!;
    const scroller = document.querySelector<HTMLElement>('.notes-main')!;
    const query = workspace.querySelector.bind(workspace);
    const rect = HTMLElement.prototype.getBoundingClientRect;
    let queries = 0;
    let measurements = 0;
    workspace.querySelector = ((...args: Parameters<typeof query>) => {
      queries++;
      return query(...args);
    }) as typeof workspace.querySelector;
    HTMLElement.prototype.getBoundingClientRect = function () {
      measurements++;
      return rect.call(this);
    };
    try {
      scroller.scrollTop = scroller.scrollHeight * 0.85;
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      return { queries, measurements };
    } finally {
      workspace.querySelector = query;
      HTMLElement.prototype.getBoundingClientRect = rect;
    }
  });
  expect(metrics.queries).toBe(0);
  expect(metrics.measurements).toBeLessThan(50);

  const outline = page.locator('.notes-outline');
  await outline.evaluate((element) => {
    element.scrollTop = 2400 * 33;
  });
  const target = page.locator('[data-outline-id="heading-2402"]');
  await target.hover();
  await expect(
    page.locator('[data-outline-entry="heading-2402"] .notes-outline-guide'),
  ).toHaveCount(2);
  expect(await rows.count()).toBeLessThan(50);
  await target.click();
  await expect(target).toHaveAttribute('aria-current', 'location');
  expect(await target.evaluate((element) => getComputedStyle(element).transform)).toBe('none');
  await page.getByRole('button', { name: '大纲之前', exact: true }).hover();
  await expect(
    page.locator('[data-outline-entry="heading-2402"] .notes-outline-guide'),
  ).toHaveCount(2);
  await page.screenshot({ path: join(root, '.test-runtime/outline-long-article.png') });
});

test('virtual rows retain focus and let Tab, arrows, Home and End traverse the complete outline', async ({
  page,
}) => {
  const first = page.locator('[data-outline-id="heading-0"]');
  await first.focus();
  await page.keyboard.press('End');
  const last = page.locator('[data-outline-id="heading-2999"]');
  await expect(last).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(page.locator('[data-outline-id="heading-2998"]')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(last).toBeFocused();
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => !!document.activeElement?.closest('.notes-outline'))).toBe(
    false,
  );
  await page.keyboard.press('Shift+Tab');
  await expect(last).toBeFocused();
  await page.keyboard.press('Home');
  await expect(first).toBeFocused();
  await page.locator('.notes-outline').evaluate((element) => {
    element.scrollTop = 1000 * 33;
  });
  await expect(page.locator('[data-outline-id="heading-1001"]')).toBeAttached();
  await expect(first).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('[data-outline-id="heading-1"]')).toBeFocused();
  await expect(page.locator('[data-outline-id="heading-1"]')).toBeInViewport();
  await page.keyboard.press('ArrowUp');
  await expect(first).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByRole('button', { name: '大纲之前', exact: true })).toBeFocused();
});

test('document edits and switches refresh cached nodes, windows and static guides', async ({
  page,
}) => {
  await page.locator('.notes-outline').evaluate((element) => {
    element.scrollTop = 2400 * 33;
  });
  await expect(page.locator('[data-outline-id="heading-2402"]')).toBeAttached();
  await page.evaluate(() => (window as any).outlineFixture.show('short', 3));
  await expect(page.locator('.notes-outline-row')).toHaveCount(3);
  expect(await page.locator('.notes-outline').evaluate((element) => element.scrollTop)).toBe(0);
  await expect(page.locator('.notes-outline-guide')).toHaveCount(2);
  await page.locator('[data-outline-id="heading-2"]').click();
  await expect(page.locator('[data-outline-id="heading-2"]')).toHaveAttribute(
    'aria-current',
    'location',
  );
  await page.evaluate(() => (window as any).outlineFixture.show('short', 2000));
  await expect(page.locator('[data-outline-id="heading-3"]')).toBeAttached();
  expect(await page.locator('.notes-outline-row').count()).toBeLessThan(50);
  await page.locator('[data-outline-id="heading-3"]').click();
  await expect(page.locator('[data-outline-id="heading-3"]')).toHaveAttribute(
    'aria-current',
    'location',
  );
  await page.locator('.notes-editor .tiptap').evaluate((element) => {
    const paragraph = document.createElement('p');
    paragraph.style.height = '300px';
    paragraph.textContent = '图片加载或段落变高后，重新读取标题的位置';
    element.prepend(paragraph);
  });
  await page.locator('[data-outline-id="heading-3"]').click();
  expect(
    await page.locator('.notes-main').evaluate((element) => element.scrollTop),
  ).toBeGreaterThan(500);
  await page.evaluate(() => (window as any).outlineFixture.show('empty', 0));
  await expect(page.locator('.notes-outline-row')).toHaveCount(0);
  await expect(page.locator('.notes-outline-guide')).toHaveCount(0);
  await expect(page.locator('.notes-sidebar-empty')).toContainText('为段落设置标题');
});

test('outline chevrons fold subtrees independently from title navigation', async ({ page }) => {
  const rootToggle = page.locator('[data-outline-toggle="heading-0"]');
  await expect(rootToggle).toHaveAttribute('aria-expanded', 'true');
  const initialScroll = await page.locator('.notes-main').evaluate((element) => element.scrollTop);
  await rootToggle.click();
  await expect(page.locator('.notes-outline-row')).toHaveCount(1);
  await expect(rootToggle).toHaveAttribute('aria-expanded', 'false');
  expect(await page.locator('.notes-main').evaluate((element) => element.scrollTop)).toBe(
    initialScroll,
  );
  await rootToggle.click();
  await expect(page.locator('[data-outline-id="heading-6"]')).toBeAttached();
  const toggle = page.locator('[data-outline-toggle="heading-5"]');
  const title = page.locator('[data-outline-id="heading-5"]');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('[data-outline-id="heading-6"]')).toHaveCount(0);
  await expect(page.locator('[data-outline-id="heading-10"]')).toBeAttached();
  await title.click();
  await expect(title).toHaveAttribute('aria-current', 'location');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await title.focus();
  await page.keyboard.press('ArrowRight');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('[data-outline-id="heading-6"]')).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(title).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('.notes-outline-row')).toHaveCount(1);
  await page.keyboard.press('ArrowRight');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await page.evaluate(() => (window as any).outlineFixture.show('other', 3));
  await expect(page.locator('.notes-outline-row')).toHaveCount(3);
  await expect(page.locator('[data-outline-toggle="heading-0"]')).toHaveAttribute(
    'aria-expanded',
    'true',
  );
});
