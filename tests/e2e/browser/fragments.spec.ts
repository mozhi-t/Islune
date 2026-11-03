import { expect, test } from '@playwright/test';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPluginUI } from '../../../packages/plugin-cli/src/ui-build.mjs';
const root = fileURLToPath(new URL('../../../', import.meta.url));
let directory: string;
test.beforeAll(async () => {
  test.setTimeout(120000);
  directory = await mkdtemp(join(root, '.test-runtime/fragments-'));
  await mkdir(join(directory, 'src'));
  await writeFile(
    join(directory, 'src/ui.tsx'),
    `import ${JSON.stringify(join(root, 'tests/e2e/fixtures/fragments.tsx').replaceAll('\\', '/'))};`,
  );
  await buildPluginUI(directory, { entrypoints: { ui: 'ui/index.html' } });
  await writeFile(
    join(directory, 'ui/index.html'),
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><link rel="stylesheet" href="./plugin-ui.css"></head><body style="margin:0"><div id="root"></div><script type="module" src="./plugin-ui.js"></script></body></html>',
  );
});
test.beforeEach(async ({ page }) => {
  await page.route('**/__fragments__/**', async (route) => {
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
  await page.goto('/__fragments__/index.html');
  await expect(page.getByRole('textbox', { name: '碎片笔记内容' })).toBeEditable();
});
test('records rich text and nested hashtags, filters by parent, edits in place, and restores deleted notes', async ({
  page,
}) => {
  const composer = page.getByRole('textbox', { name: '碎片笔记内容' });
  await composer.fill('新笔记 #学习/前端/React');
  await page.getByRole('button', { name: '记录笔记', exact: true }).click();
  await expect(page.locator('.fragment-card')).toHaveCount(3);
  await expect(composer).toHaveText('');
  await page.locator('button[title="#学习"]').click();
  await expect(page.locator('.fragment-card')).toHaveCount(2);
  const card = page.locator('.fragment-card').first();
  await card.locator('.fragment-body').dblclick();
  const edit = card.getByRole('textbox', { name: '编辑碎片笔记' });
  await expect(edit).toBeVisible();
  await expect(composer).toBeVisible();
  await edit.fill('修改后的正文 #学习/前端');
  await page.getByRole('button', { name: '保存笔记', exact: true }).click();
  await expect(card.locator('.fragment-body')).toContainText('修改后的正文');
  await card.getByRole('button', { name: '笔记更多操作' }).click();
  await page.getByRole('menuitem', { name: '删除', exact: true }).click();
  await expect(page.locator('.fragment-card')).toHaveCount(1);
  await page.getByRole('button', { name: '回收站', exact: true }).click();
  await expect(page.locator('.fragment-card')).toHaveCount(1);
  await expect(page.locator('.fragment-trash-countdown')).toContainText('剩余 30 天');
  await page.getByRole('button', { name: '笔记更多操作' }).click();
  await page.getByRole('menuitem', { name: '还原', exact: true }).click();
  await expect(page.locator('.fragment-card')).toHaveCount(0);
});

test('shows remaining minutes and the exact expiration time on old trash entries', async ({
  page,
}) => {
  await page.evaluate(() => {
    (window as any).fragmentFixture.rows[0].deleted_at = new Date(
      Date.now() - 30 * 86_400_000 + 30 * 60_000,
    ).toISOString();
  });
  await page.getByRole('button', { name: '回收站', exact: true }).click();
  const countdown = page.locator('.fragment-trash-countdown');
  await expect(countdown).toContainText('剩余 30 分钟');
  await expect(countdown).toHaveAttribute('title', /将于 .* 永久删除/);
  await expect(countdown).toHaveClass(/is-expiring/);
  await expect(page.locator('.fragment-trash-policy')).toContainText('30 天后自动永久删除');
  await page.screenshot({
    path: join(root, '.test-runtime/fragments-trash-countdown.png'),
    animations: 'disabled',
  });
});
test('restores local drafts and preserves conflicted edits', async ({ page }) => {
  const composer = page.getByRole('textbox', { name: '碎片笔记内容' });
  await composer.fill('没有发送的草稿');
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('draft.fragments.new')))
    .toContain('没有发送');
  await page.reload();
  await expect(composer).toContainText('没有发送的草稿');
  const card = page.locator('.fragment-card').first();
  await card.locator('.fragment-body').dblclick();
  await card.getByRole('textbox').fill('我的修改');
  await page.evaluate(() => {
    (window as any).fragmentFixture.rows[0].version++;
  });
  await page.getByRole('button', { name: '保存笔记' }).click();
  await expect(card.getByRole('alert')).toContainText('草稿已保留');
  await expect(card.getByRole('textbox')).toHaveText('我的修改');
  await card.getByRole('button', { name: '另存一条' }).click();
  await expect(page.locator('.fragment-card')).toHaveCount(3);
});
test('uses shared formatting menus and stays within desktop and narrow viewports', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const composer = page.getByRole('textbox', { name: '碎片笔记内容' });
  await composer.fill('带格式的笔记');
  await composer.press('Control+a');
  await page.getByRole('button', { name: '文字格式', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: '粗体', exact: true }).click();
  await expect(composer.locator('strong')).toHaveText('带格式的笔记');
  await composer.press('Control+Enter');
  await expect(page.locator('.fragment-card strong')).toHaveText('带格式的笔记');
  for (const width of [1440, 620]) {
    await page.setViewportSize({ width, height: 980 });
    if (width < 800) {
      await page.getByRole('button', { name: '切换标签栏' }).click();
      await expect(page.getByRole('complementary', { name: '笔记标签' })).toBeVisible();
      await page.getByRole('button', { name: '切换标签栏' }).click();
    }
    expect(
      await page.locator('main').evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
    await page.screenshot({
      path: join(root, `.test-runtime/fragments-${width}.png`),
      animations: 'disabled',
    });
  }
  expect(errors).toEqual([]);
});

test('tag branches expand downward and can reverse before their transition ends', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const branch = page.locator('.fragment-tag-children').first();
  const activeAnimations = () =>
    branch.evaluate(
      (el) =>
        el
          .getAnimations()
          .filter((a) => (a as CSSTransition).transitionProperty === 'grid-template-rows').length,
    );
  expect(await activeAnimations()).toBe(0);
  await page.getByRole('button', { name: '收起 学习', exact: true }).click();
  await expect.poll(() => branch.evaluate((el) => el.getBoundingClientRect().height)).toBe(0);
  await expect(branch).toHaveAttribute('inert', '');
  await page.getByRole('button', { name: '展开 学习', exact: true }).click();
  const sample = await branch.evaluate(async (el) => {
    const expansion = el
      .getAnimations()
      .find((a) => (a as CSSTransition).transitionProperty === 'grid-template-rows');
    if (!expansion) throw new Error('The tag expansion transition did not start');
    expansion.pause();
    expansion.currentTime = 54;
    await new Promise(requestAnimationFrame);
    return {
      height: el.getBoundingClientRect().height,
      full: el.querySelector('ul')!.getBoundingClientRect().height,
    };
  });
  expect(sample.height).toBeGreaterThan(0);
  expect(sample.height).toBeLessThan(sample.full);
  await page.screenshot({
    path: join(root, '.test-runtime/fragments-tag-expansion.png'),
    animations: 'allow',
  });
  await page.getByRole('button', { name: '收起 学习', exact: true }).click();
  await page.getByRole('button', { name: '展开 学习', exact: true }).click();
  await expect(branch).toHaveAttribute('data-open', 'true');
  await expect
    .poll(() =>
      branch.evaluate((el) =>
        Math.abs(
          el.getBoundingClientRect().height -
            el.querySelector('ul')!.getBoundingClientRect().height,
        ),
      ),
    )
    .toBeLessThanOrEqual(1);
  await expect(page.locator('button[title="#学习/前端"]')).toBeVisible();
  expect(await branch.evaluate((el) => (el as HTMLElement).inert)).toBe(false);
});

test('tag branches settle immediately for reduced motion and keyboard input', async ({ page }) => {
  const branch = page.locator('.fragment-tag-children').first();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.getByRole('button', { name: '收起 学习', exact: true }).click();
  expect(await branch.evaluate((el) => el.getBoundingClientRect().height)).toBe(0);
  expect(await branch.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);
  await page.getByRole('button', { name: '展开 学习', exact: true }).click();
  expect(await branch.evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThan(0);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.evaluate(() => document.documentElement.classList.add('reduce-motion'));
  await page.getByRole('button', { name: '收起 学习', exact: true }).click();
  expect(await branch.evaluate((el) => el.getBoundingClientRect().height)).toBe(0);
  await page.evaluate(() => document.documentElement.classList.remove('reduce-motion'));
  await page.getByRole('button', { name: '展开 学习', exact: true }).press('Enter');
  await expect(branch).toHaveAttribute('data-instant', 'true');
  expect(await branch.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);
  await expect(page.locator('button[title="#学习/前端"]')).toBeVisible();
});
