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
  await expect(island).toHaveAttribute('aria-orientation', 'vertical');
  await expect(island).toHaveCSS('backdrop-filter', 'none');
  await expect(island).toHaveCSS('box-shadow', 'none');
  // Measure its resting position after the finite entry transition, rather than
  // treating an in-flight translateY as a layout regression.
  await island.evaluate(async (element) => {
    await Promise.all(
      element
        .getAnimations()
        .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
        .map((animation) => animation.finished.catch(() => {})),
    );
  });
  const controls = island.getByRole('button');
  const boxes = [];
  for (const control of await controls.all()) {
    if (!(await control.isVisible())) continue;
    const box = (await control.boundingBox())!;
    expect(Math.abs(box.width - box.height)).toBeLessThanOrEqual(1);
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect((await control.innerText()).trim()).toBe('');
    await expect(control).toHaveAccessibleName(/\S/);
    await expect(control.locator('svg').first()).toBeVisible();
    boxes.push(box);
  }
  expect(boxes.length).toBeGreaterThan(0);
  boxes.sort((a, b) => a.y - b.y);
  for (let index = 1; index < boxes.length; index++) {
    expect(Math.abs(boxes[index]!.x - boxes[0]!.x)).toBeLessThanOrEqual(1);
    expect(boxes[index]!.y - boxes[index - 1]!.y - boxes[index - 1]!.height).toBeGreaterThanOrEqual(
      10,
    );
  }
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
  // The vertical fan can be tall. Reserve enough space for its anchor without
  // adding a blank screen of page padding whenever the fan opens.
  expect(content.padding).toBeGreaterThanOrEqual(boxes.at(-1)!.height + 24);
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

test('the redesigned light pages have a white canvas and pointer hover never paints a blue focus ring', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  for (const [path, title] of [
    ...tools,
    ['/plugins', '插件管理'],
    ['/settings?section=appearance', '设置'],
  ] as const) {
    await page.goto(path);
    await expect(page.getByRole('heading', { name: title, exact: true }).first()).toBeVisible();
    await expect(page.locator('main.content')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await expect(page.locator('.sidebar')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    expect(
      await page
        .locator('main.content')
        .evaluate((element) => getComputedStyle(element).backgroundImage),
    ).toBe('none');
    const button = page.locator('.page-action-island button:visible').first();
    const target = (await button.count()) ? button : page.locator('.sidebar .rail-button').first();
    await target.hover();
    const style = await target.evaluate((element) => {
      const style = getComputedStyle(element);
      return { outline: style.outlineStyle, shadow: style.boxShadow, border: style.borderColor };
    });
    expect(style.outline).toBe('none');
    // Verify actual pixels rather than rejecting a dark neutral shadow whose
    // uncomposited RGB happens to contain a little blue.
    const bounds = (await target.boundingBox())!;
    const clip = {
      x: Math.floor(bounds.x - 5),
      y: Math.floor(bounds.y - 5),
      width: Math.ceil(bounds.width + 10),
      height: Math.ceil(bounds.height + 10),
    };
    const pixels = await page.screenshot({ clip });
    const blueRingPixels = await page.evaluate(async (base64) => {
      const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext('2d')!;
      context.drawImage(bitmap, 0, 0);
      bitmap.close();
      const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let blue = 0;
      for (let y = 0; y < canvas.height; y++)
        for (let x = 0; x < canvas.width; x++) {
          if (x >= 5 && y >= 5 && x < canvas.width - 5 && y < canvas.height - 5) continue;
          const index = (y * canvas.width + x) * 4;
          if (data[index + 2]! > data[index]! + 15 && data[index + 2]! > data[index + 1]! + 8)
            blue++;
        }
      return blue;
    }, pixels.toString('base64'));
    expect(blueRingPixels).toBeLessThan(3);
    if (path === '/calendar') {
      await page
        .getByRole('toolbar', { name: '日程与任务操作', exact: true })
        .getByRole('button', { name: '新建任务', exact: true })
        .click();
      const dialog = page.getByRole('dialog', { name: '新建任务', exact: true });
      const primary = dialog.getByRole('button', { name: '保存', exact: true });
      await expect(primary).toBeEnabled();
      const textContrast = await primary.evaluate((element) => {
        const style = getComputedStyle(element);
        const rgba = (color: string) => {
          const canvas = document.createElement('canvas');
          canvas.width = canvas.height = 1;
          const context = canvas.getContext('2d')!;
          context.fillStyle = color;
          context.fillRect(0, 0, 1, 1);
          return Array.from(context.getImageData(0, 0, 1, 1).data);
        };
        const background = rgba(style.backgroundColor);
        const foreground = rgba(style.color);
        const luminance = (channels: number[]) => {
          const linear = channels.slice(0, 3).map((channel) => {
            const value = channel / 255;
            return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
          });
          return linear[0]! * 0.2126 + linear[1]! * 0.7152 + linear[2]! * 0.0722;
        };
        // The dialog primary now has a blue fill and white text. Composite its
        // material on the white app canvas instead of comparing text to white.
        const alpha = background[3]! / 255;
        const backdrop = background
          .slice(0, 3)
          .map((channel) => channel * alpha + 255 * (1 - alpha));
        const first = luminance(foreground);
        const second = luminance(backdrop);
        return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
      });
      expect(textContrast).toBeGreaterThanOrEqual(4.5);
      await dialog.getByRole('button', { name: '关闭', exact: true }).click();
    }
  }
});

test('floating page actions support keyboard movement while content can scroll behind them', async ({
  page,
}) => {
  await page.goto('/calendar');
  const island = await expectIsland(page, '日程与任务');
  const actions = island.locator('button:not(:disabled)');
  expect(await actions.count()).toBeGreaterThan(1);
  await actions.first().focus();
  await page.keyboard.press('End');
  await expect(actions.last()).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(actions.first()).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(actions.last()).toBeFocused();
  const before = await island.boundingBox();
  await page.locator('main.content').evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  expect(await island.boundingBox()).toEqual(before);
});

test('a real application toast leaves every circular page action visible and clickable', async ({
  page,
}) => {
  for (const viewport of [
    { width: 1440, height: 1000 },
    { width: 780, height: 600 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto('/calendar');
    const actions = page.getByRole('toolbar', { name: '日程与任务操作', exact: true });
    const create = actions.getByRole('button', { name: '新建任务', exact: true });
    await expect(create).toBeVisible();
    await page.evaluate(async () => {
      const source = performance
        .getEntriesByType('resource')
        .find((entry) => /\/src\/stores\/app\.ts(?:\?|$)/.test(entry.name))!.name;
      const { useAppStore } = await import(/* @vite-ignore */ source);
      useAppStore.getState().notify('操作已完成，可以继续使用圆形按钮。');
    });
    const toast = page.locator('.toast').filter({ hasText: '操作已完成，可以继续使用圆形按钮。' });
    await expect(toast).toBeVisible();
    await expect(toast).toHaveCSS('pointer-events', 'none');
    const notification = (await toast.boundingBox())!;
    for (const circle of await actions.getByRole('button').all()) {
      const box = (await circle.boundingBox())!;
      const overlap =
        Math.max(
          0,
          Math.min(box.x + box.width, notification.x + notification.width) -
            Math.max(box.x, notification.x),
        ) *
        Math.max(
          0,
          Math.min(box.y + box.height, notification.y + notification.height) -
            Math.max(box.y, notification.y),
        );
      expect(overlap).toBe(0);
      expect(
        await circle.evaluate((element) => {
          const box = element.getBoundingClientRect();
          const target = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
          return target !== null && element.contains(target);
        }),
      ).toBe(true);
    }
    await create.click();
    await expect(page.getByRole('dialog', { name: '新建任务', exact: true })).toBeVisible();
    await expect(toast).toBeVisible();
  }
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
  test(`white glass materials and solid accessibility fallbacks remain readable with a ${colorScheme} system theme`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    const island = await expectIsland(page, '主页');
    const edit = island.getByRole('button', { name: '编辑主页', exact: true });
    const material = await edit.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        blur: style.backdropFilter,
        shadow: style.boxShadow,
        background: style.backgroundColor,
      };
    });
    // Chromium uses the SVG lens (including its final light blur); other engines
    // retain the ordinary frosted material. Pixel refraction is tested separately.
    expect(material.blur).toMatch(/(?:url|blur)\(/);
    expect(material.shadow).not.toBe('none');
    await snapshot(page, `shell-glass-${colorScheme}.png`);

    // Browser preview deliberately has no settings IPC. Exercise the shipped CSS fallback
    // classes directly; preference persistence is covered only by native integration tests.
    for (const fallback of ['reduce-transparency', 'high-contrast']) {
      await page.locator('html').evaluate((element, fallback) => {
        element.classList.remove('reduce-transparency', 'high-contrast');
        element.classList.add(fallback);
      }, fallback);
      for (const surface of [page.locator('.sidebar'), edit]) {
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
