import { expect, test, type Locator, type Page } from '@playwright/test';

async function pull(page: Page, link: Locator) {
  const before = page.url();
  const box = (await link.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await expect(link).toHaveAttribute('data-glass-pressed', 'true');
  await page.mouse.move(box.x + box.width / 2 + 72, box.y + box.height / 2 + 16, {
    steps: 8,
  });
  await expect(link).toHaveAttribute('data-dragging', 'true');
  await expect(link).not.toHaveCSS('backdrop-filter', 'none');
  await expect
    .poll(() =>
      link.evaluate((element) => new DOMMatrixReadOnly(getComputedStyle(element).transform).e),
    )
    .toBeGreaterThan(0.5);
  const displacement = await link.evaluate((element) => {
    const matrix = new DOMMatrixReadOnly(getComputedStyle(element).transform);
    return { x: matrix.e, y: matrix.f };
  });
  expect(Math.abs(displacement.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(displacement.y)).toBeLessThanOrEqual(1);
  await page.mouse.up();
  await expect(page).toHaveURL(before);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(link).not.toHaveAttribute('data-glass-pressed');
  await expect
    .poll(() => link.evaluate((element) => (element as HTMLElement).style.transform))
    .toBe('');
}

test('all rail controls share a 1px drag limit and pulling never activates them', async ({
  page,
}) => {
  await page.goto('/');
  const rail = page.getByRole('complementary', { name: '应用侧栏' });
  await expect(rail.getByRole('button', { name: '快速新建', exact: true })).toHaveCount(0);
  const bookmark = rail.getByRole('button', { name: '收藏入口', exact: true });
  await expect(bookmark).toHaveAttribute('data-glass-motion', '');
  const links = rail.getByRole('link');
  await expect(links).toHaveCount(8);
  const buttons = rail.getByRole('button');
  await expect(buttons).toHaveCount(3);
  for (const control of [...(await links.all()), ...(await buttons.all())]) {
    await expect(control).toHaveAttribute('data-liquid-glass', 'button');
    await expect(control).toHaveAttribute('data-glass-motion', '');
    await expect(control.locator(':scope > [data-glass-rim]')).toHaveCount(1);
    await expect(control.locator(':scope > [data-glass-sheen]')).toHaveCount(1);
    await pull(page, control);
  }
  for (const [label, title] of [
    ['收藏入口', '我的收藏'],
    ['搜索与命令', '搜索与命令'],
    ['通知中心', '通知中心'],
  ]) {
    await rail.getByRole('button', { name: label, exact: true }).click();
    const dialog = page.getByRole('dialog', { name: title, exact: true });
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  }
  const notes = rail.getByRole('link', { name: '笔记', exact: true });
  await notes.click();
  await expect(page).toHaveURL(/\/notes$/);
  await expect(notes).toHaveAttribute('aria-current', 'page');
  await expect(notes).toHaveClass(/\bactive\b/);
  const settings = rail.getByRole('link', { name: '设置', exact: true });
  await settings.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/settings$/);
  await expect(settings).toHaveCSS('outline-style', 'solid');
});

test('a dynamically registered plugin page receives the same navigation lens', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '主页', exact: true })).toBeVisible();
  await page.evaluate(async () => {
    const source = performance
      .getEntriesByType('resource')
      .find((entry) => /\/src\/main\.tsx(?:\?|$)/.test(entry.name))!.name;
    const { queryClient } = await import(/* @vite-ignore */ source);
    // Feed the actual contribution consumer without pretending browser preview
    // has native IPC or plugin installation permissions.
    await queryClient.cancelQueries({ queryKey: ['plugin-contributions'] });
    queryClient.setQueryData(['plugin-contributions'], {
      sidebar: [{ id: 'timer', pageId: 'timer', pluginId: 'example.focus', name: '专注计时' }],
      pages: [{ id: 'timer', pluginId: 'example.focus', name: '专注计时' }],
    });
  });
  const plugin = page.locator('.sidebar').getByRole('link', { name: '专注计时', exact: true });
  await expect(plugin).toHaveAttribute('href', '/plugin/example.focus/timer');
  await expect(plugin).toHaveAttribute('data-glass-renderer', 'refractive');
  await pull(page, plugin);
  await plugin.click();
  await expect(page).toHaveURL(/\/plugin\/example\.focus\/timer$/);
  await expect(plugin).toHaveAttribute('aria-current', 'page');
  await expect(plugin.locator(':scope > [data-glass-rim]')).toHaveCount(1);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const box = (await plugin.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 90, box.y + 20);
  await expect(plugin).toHaveCSS('transform', 'none');
  await expect(plugin).toHaveAttribute('data-glass-pressed', 'true');
  await page.mouse.up();
  await expect(plugin).not.toHaveAttribute('data-glass-pressed');
});
