import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const tools = [
  ['/', '主页'],
  ['/notes', '笔记'],
  ['/calendar', '日程与任务'],
  ['/ideas', '碎片想法'],
  ['/subscriptions', '订阅与开销'],
  ['/whiteboard', '白板'],
] as const;

async function snapshot(page: Page, name: string) {
  const directory = new URL('../../../.test-runtime/ui/', import.meta.url);
  await mkdir(directory, { recursive: true });
  await page.screenshot({ path: fileURLToPath(new URL(name, directory)), animations: 'disabled' });
}

async function tabTo(page: Page, target: Locator) {
  for (let index = 0; index < 24; index++) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  await expect(target).toBeFocused();
}

async function expectIsland(page: Page, title: string) {
  const island = page.getByRole('toolbar', { name: `${title}操作`, exact: true });
  await expect(island).toBeVisible();
  await expect(island).toHaveCSS('position', 'fixed');
  const box = await island.boundingBox();
  const viewport = page.viewportSize()!;
  expect(box).not.toBeNull();
  expect(viewport.width - box!.x - box!.width).toBeGreaterThanOrEqual(12);
  expect(viewport.width - box!.x - box!.width).toBeLessThanOrEqual(40);
  expect(viewport.height - box!.y - box!.height).toBeGreaterThanOrEqual(12);
  expect(viewport.height - box!.y - box!.height).toBeLessThanOrEqual(32);
  const content = await page.locator('main.content').evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      padding: Number.parseFloat(style.paddingBottom),
      scroll: element.scrollWidth,
      width: element.clientWidth,
    };
  });
  expect(content.padding).toBeGreaterThanOrEqual(box!.height + 32);
  expect(content.scroll).toBeLessThanOrEqual(content.width + 1);
  return island;
}

async function expectRailUnclipped(page: Page) {
  const navigation = page.getByRole('navigation', { name: '主要导航' });
  const clip = await navigation.boundingBox();
  const links = navigation.getByRole('link');
  await expect(links).toHaveCount(6);
  // Measure without scrolling: Playwright's click/scrollIntoView could conceal a clipped
  // final icon by scrolling the rail before it performs its normal actionability checks.
  expect(await navigation.evaluate((element) => element.scrollTop)).toBe(0);
  for (const link of await links.all()) {
    const box = await link.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(clip!.x);
    expect(box!.y).toBeGreaterThanOrEqual(clip!.y);
    expect(box!.x + box!.width).toBeLessThanOrEqual(clip!.x + clip!.width + 1);
    expect(box!.y + box!.height).toBeLessThanOrEqual(clip!.y + clip!.height + 1);
  }
  for (const icon of await page.locator('.sidebar').locator('a, button').all()) {
    expect(
      await icon.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return hit !== null && element.contains(hit);
      }),
    ).toBe(true);
  }
}

test('the permanent icon rail opens every tool without a top navigation bar', async ({ page }) => {
  await page.goto('/');
  const rail = page.getByRole('complementary', { name: '应用侧栏' });
  await expect(rail).toBeVisible();
  expect((await rail.innerText()).trim()).toBe('');
  await expect(
    rail.locator('.brand, .brand-name, .sidebar-section-label, .sidebar-footer, input'),
  ).toHaveCount(0);
  await expect(page.locator('.topbar, .tabs, .breadcrumb')).toHaveCount(0);
  const box = await rail.boundingBox();
  expect(box!.width).toBeGreaterThanOrEqual(56);
  expect(box!.width).toBeLessThanOrEqual(72);
  for (const [path, title] of tools) {
    const link = rail.getByRole('link', { name: title, exact: true });
    await expect(link).toHaveAttribute('href', path);
    await expect(link.locator('svg')).toHaveCount(1);
    await link.click();
    await expect(page.getByRole('heading', { name: title, exact: true }).first()).toBeVisible();
    await expect(link).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('header.page-header button')).toHaveCount(0);
    if (path === '/ideas') {
      await expect(
        page.locator('.capture-composer').getByRole('button', { name: '收集想法' }),
      ).toBeVisible();
      await expect(page.getByRole('toolbar', { name: `${title}操作` })).toHaveCount(0);
    } else await expectIsland(page, title);
  }
});

test('floating page actions support keyboard movement while content can scroll behind them', async ({
  page,
}) => {
  await page.goto('/');
  const island = await expectIsland(page, '主页');
  const actions = island.getByRole('button');
  await actions.first().focus();
  await page.keyboard.press('End');
  await expect(actions.last()).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(actions.first()).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(actions.last()).toBeFocused();
  const before = await island.boundingBox();
  await page.locator('main.content').evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  expect(await island.boundingBox()).toEqual(before);
});

test('bookmarks and notifications remain reachable by keyboard from the icon rail', async ({
  page,
}) => {
  await page.goto('/');
  const rail = page.getByRole('complementary', { name: '应用侧栏' });
  await rail.getByRole('link', { name: '主页', exact: true }).focus();
  const bookmarks = rail.getByRole('button', { name: '收藏入口', exact: true });
  await tabTo(page, bookmarks);
  await page.keyboard.press('Enter');
  const collection = page.getByRole('dialog', { name: '我的收藏', exact: true });
  await expect(collection).toBeVisible();
  const current = collection.getByRole('button', { name: '收藏当前页面', exact: true });
  await expect(current).toBeEnabled();
  await current.focus();
  await page.keyboard.press('Enter');
  const editor = page.getByRole('dialog', { name: '收藏当前页面', exact: true });
  await expect(editor).toBeVisible();
  await expect(editor.getByRole('textbox', { name: '收藏名称' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(editor).toBeHidden();
  await expect(collection).toBeVisible();
  await expect(current).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(collection).toBeHidden();
  await expect(bookmarks).toBeFocused();
  const notifications = rail.getByRole('button', { name: '通知中心', exact: true });
  await tabTo(page, notifications);
  await page.keyboard.press('Enter');
  const panel = page.getByRole('dialog', { name: '通知中心', exact: true });
  await expect(panel).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(notifications).toBeFocused();
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`glass materials and solid accessibility fallbacks remain readable in ${colorScheme} mode`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
    const island = await expectIsland(page, '主页');
    const material = await island.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        blur: style.backdropFilter,
        shadow: style.boxShadow,
        background: style.backgroundColor,
      };
    });
    expect(material.blur).toContain('blur(');
    expect(material.shadow).not.toBe('none');
    await snapshot(page, `shell-glass-${colorScheme}.png`);

    // Browser preview deliberately has no settings IPC. Exercise the shipped CSS fallback
    // classes directly; preference persistence is covered only by native integration tests.
    for (const fallback of ['reduce-transparency', 'high-contrast']) {
      await page.locator('html').evaluate((element, fallback) => {
        element.classList.remove('reduce-transparency', 'high-contrast');
        element.classList.add(fallback);
      }, fallback);
      for (const surface of [page.locator('.sidebar'), island]) {
        await expect(surface).toHaveCSS('backdrop-filter', 'none');
        const backgroundAlpha = await surface.evaluate((element) => {
          const canvas = document.createElement('canvas');
          canvas.width = canvas.height = 1;
          const context = canvas.getContext('2d')!;
          context.fillStyle = getComputedStyle(element).backgroundColor;
          context.fillRect(0, 0, 1, 1);
          return context.getImageData(0, 0, 1, 1).data[3];
        });
        expect(backgroundAlpha).toBe(255);
      }
      await expect(page.getByRole('heading', { name: '主页', exact: true })).toBeVisible();
      await snapshot(page, `shell-${fallback}-${colorScheme}.png`);
    }
  });
}

test('the compact desktop layout keeps rail and action islands inside a 780 by 600 window', async ({
  page,
}) => {
  await page.setViewportSize({ width: 780, height: 600 });
  for (const [path, title] of [...tools, ['/plugins', '插件管理']] as const) {
    await page.goto(path);
    await expect(page.getByRole('heading', { name: title, exact: true }).first()).toBeVisible();
    const island = path === '/ideas' ? null : await expectIsland(page, title);
    const rail = page.locator('.sidebar');
    await expectRailUnclipped(page);
    const box = await rail.boundingBox();
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height).toBeLessThanOrEqual(601);
    if (island) expect((await island.boundingBox())!.x).toBeGreaterThan(box!.x + box!.width);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
    for (const icon of await rail.locator('a, button').all()) {
      const bounds = await icon.boundingBox();
      expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(600);
    }
  }
  await page.goto('/');
  await expectIsland(page, '主页');
  await expectRailUnclipped(page);
  const whiteboard = await page
    .locator('.sidebar')
    .getByRole('link', { name: '白板', exact: true })
    .boundingBox();
  await page.mouse.click(
    whiteboard!.x + whiteboard!.width / 2,
    whiteboard!.y + whiteboard!.height / 2,
  );
  await expect(page.getByRole('heading', { name: '白板', exact: true })).toBeVisible();
  await page.locator('.sidebar').getByRole('link', { name: '主页', exact: true }).click();
  await expectIsland(page, '主页');
  await snapshot(page, 'shell-compact-780.png');
});
