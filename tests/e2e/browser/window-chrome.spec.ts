import { expect, test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';

for (const viewport of [
  { width: 1440, height: 950 },
  { width: 780, height: 600 },
]) {
  test(`the shared window frame keeps its caption and rail outside the rounded content at ${viewport.width}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto('/settings');
    await expect(page.getByRole('heading', { name: '设置', exact: true })).toBeVisible();
    const caption = page.getByRole('banner', { name: '窗口标题栏' });
    await expect(caption).toBeVisible();
    const controls = caption.getByRole('group', { name: '窗口控制' });
    for (const name of ['最小化窗口', '最大化窗口', '关闭窗口'])
      await expect(controls.getByRole('button', { name, exact: true })).toBeDisabled();
    // A browser preview cannot invoke native window APIs or make its tab draggable.
    await expect(caption.locator('[data-tauri-drag-region]')).toHaveCount(0);
    const title = (await caption.boundingBox())!;
    const rail = (await page.locator('.sidebar').boundingBox())!;
    const content = page.locator('.main');
    const panel = (await content.boundingBox())!;
    expect(title.y).toBe(0);
    expect(title.width).toBe(viewport.width);
    expect(rail.y).toBe(title.height);
    expect(panel.y).toBe(rail.y);
    expect(panel.x).toBe(rail.width);
    await expect(content).toHaveCSS('border-top-left-radius', '12px');
    await expect(content).toHaveCSS('border-bottom-left-radius', '12px');
    await expect(content).toHaveCSS('border-top-right-radius', '12px');
    await expect(content).toHaveCSS('border-bottom-right-radius', '12px');
    expect(viewport.width - panel.x - panel.width).toBe(8);
    expect(viewport.height - panel.y - panel.height).toBe(8);
    await expect(content).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await page.getByRole('button', { name: '外观', exact: true }).click();
    const material = page.getByRole('switch', { name: '启用 Windows 云母材质', exact: true });
    await expect(material).toBeDisabled();
    await expect(material).not.toBeChecked();
    await expect(page.getByRole('slider', { name: '云母材质着色程度', exact: true })).toHaveCount(
      0,
    );
    await expect(page.locator('.setting-children')).toHaveAttribute('inert', '');
    for (const element of await page.locator('.sidebar a, .sidebar button').all()) {
      expect(
        await element.evaluate((node) => {
          const box = node.getBoundingClientRect();
          return node.contains(
            document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2),
          );
        }),
      ).toBe(true);
    }
    await page.getByRole('button', { name: '侧边栏', exact: true }).click();
    await page.locator('main.content').evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    expect(await caption.boundingBox()).toEqual(title);
    await page.locator('html').evaluate((element) => element.classList.add('reduce-transparency'));
    await expect(page.locator('.app')).toHaveCSS('background-color', 'rgb(243, 243, 243)');
    expect(errors).toEqual([]);
    await mkdir('test-results/window-chrome', { recursive: true });
    await page.screenshot({ path: `test-results/window-chrome/browser-${viewport.width}.png` });
  });
}
