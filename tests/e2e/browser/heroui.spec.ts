import { expect, test } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { mkdir } from 'node:fs/promises';

test.beforeEach(async ({ page }) => {
  await page.goto(
    '/@fs/' +
      fileURLToPath(new URL('../fixtures/heroui.html', import.meta.url)).replaceAll('\\', '/'),
  );
  await expect(page.getByRole('heading', { name: 'HeroUI 兼容验证' })).toBeVisible();
});

test('shared radii and surface input variants remain consistent without changing circular actions', async ({
  page,
}) => {
  const search = page.getByRole('searchbox', { name: '独立搜索' });
  const searchGroup = page.locator('[data-slot="search-field-group"]').filter({ has: search });
  await expect(searchGroup).toHaveCSS('border-top-left-radius', '12px');
  await expect(searchGroup).toHaveCSS('box-shadow', /inset/);
  const idleBackground = await searchGroup.evaluate(
    (group) => getComputedStyle(group).backgroundColor,
  );
  await search.click();
  await expect(searchGroup).toHaveCSS('outline-style', 'none');
  await expect(searchGroup).not.toHaveCSS('background-color', idleBackground);
  await search.fill('笔记');
  await page.getByRole('button', { name: '清空搜索' }).click();
  await expect(search).toBeEmpty();
  await expect(page.getByRole('button', { name: '圆形操作' })).toHaveCSS(
    'border-top-left-radius',
    '50%',
  );
  await expect(page.locator('.tabs__list-container')).toHaveCSS('border-radius', '12px');
  const openForm = page.getByRole('button', { name: '打开表单' });
  await expect(openForm).toHaveCSS('border-top-width', '1px');
  await expect(openForm).not.toHaveCSS('box-shadow', 'none');
  await openForm.click();
  const dialog = page.getByRole('dialog', { name: '编辑记录', exact: true });
  await expect(dialog.getByRole('textbox', { name: '名称', exact: true })).toHaveClass(
    /input--secondary/,
  );
  await expect(dialog.getByRole('textbox', { name: '说明', exact: true })).toHaveClass(
    /textarea--secondary/,
  );
  for (const control of [
    dialog,
    dialog.getByRole('textbox', { name: '名称', exact: true }),
    dialog.getByRole('textbox', { name: '说明', exact: true }),
    dialog.getByRole('button', { name: '保存记录' }),
    dialog.getByRole('button', { name: /币种/ }),
  ]) {
    await expect(control).toHaveCSS('border-top-left-radius', '12px');
  }
  await dialog.getByRole('button', { name: /币种/ }).click();
  await expect(page.locator('[data-slot="select-popover"]')).toHaveCSS(
    'border-top-left-radius',
    '12px',
  );
  await mkdir('.test-runtime/ui', { recursive: true });
  await page.screenshot({
    path: '.test-runtime/ui/unified-fields-select.png',
    animations: 'disabled',
  });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('option', { name: '美元', exact: true })).toBeHidden();
  await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('button', { name: '打开菜单' }).click();
  await expect(page.locator('.islune-menu-popover')).toHaveCSS('border-top-left-radius', '12px');
  await page.screenshot({
    path: '.test-runtime/ui/unified-floating-menu.png',
    animations: 'disabled',
  });
});

test('switch, checkbox, slider and tabs preserve native callbacks and keyboard operation', async ({
  page,
}) => {
  const toggle = page.getByRole('switch', { name: '提醒开关' });
  await toggle.focus();
  await toggle.press('Space');
  await expect(toggle).toBeChecked();
  await toggle.press('Space');
  await expect(toggle).not.toBeChecked();
  await page.getByRole('checkbox', { name: '同意条款' }).press('Space');
  await expect(page.getByRole('checkbox', { name: '同意条款' })).toBeChecked();
  const slider = page.getByRole('slider', { name: '强度' });
  await slider.focus();
  await slider.press('ArrowRight');
  await expect(slider).toHaveValue('4.5');
  await expect(page.getByLabel('提交强度')).toHaveText('4.5');
  await slider.press('End');
  await expect(slider).toHaveValue('10');
  await page.getByRole('tab', { name: '目录' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: '大纲' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByLabel('当前视图')).toHaveText('outline');
  await expect(page.locator('canvas, [data-liquid-glass], [data-glass-rim]')).toHaveCount(0);
});

test('modal forms validate, submit real FormData and restore trigger focus', async ({ page }) => {
  const trigger = page.getByRole('button', { name: '打开表单' });
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: '编辑记录', exact: true });
  await expect(dialog.getByRole('textbox', { name: '名称', exact: true })).toBeFocused();
  await dialog.getByRole('button', { name: '保存记录' }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('textbox', { name: '名称', exact: true }).fill('测试记录');
  await dialog.getByRole('button', { name: /币种/ }).click();
  await expect(page.getByRole('option', { name: '欧元' })).toBeDisabled();
  await page.getByRole('option', { name: '美元' }).click();
  await dialog.getByRole('button', { name: '保存记录' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('status', { name: '', exact: true })).toHaveText('测试记录 / USD');
  await expect(trigger).toBeFocused();
});

test('modal width and height animate and reverse from their current size', async ({ page }) => {
  await page.getByRole('button', { name: '打开表单' }).click();
  const dialog = page.getByRole('dialog', { name: '编辑记录', exact: true });
  const sizes = await dialog.evaluate(async (element: HTMLElement) => {
    const measure = () => ({ width: element.offsetWidth, height: element.offsetHeight });
    const nextFrame = () => new Promise(requestAnimationFrame);
    async function resizeAnimation(previous?: Animation) {
      for (let frame = 0; frame < 12; frame++) {
        const animation = element.getAnimations().find((item) => item !== previous);
        if (animation) return animation;
        await nextFrame();
      }
      throw new Error('Expected a dialog size animation');
    }
    await nextFrame();
    await nextFrame();
    const initial = measure();
    const detail = document.createElement('p');
    detail.style.height = '80px';
    element.querySelector('.dialog-body')!.append(detail);
    element.style.maxWidth = '420px';

    const shrink = await resizeAnimation();
    shrink.pause();
    shrink.currentTime = 100;
    const halfway = measure();

    detail.remove();
    element.style.maxWidth = '';
    const reverse = await resizeAnimation(shrink);
    reverse.pause();
    reverse.currentTime = 0;
    const restart = measure();
    reverse.finish();
    await reverse.finished;
    const settled = measure();
    return { initial, halfway, restart, settled };
  });
  expect(sizes.halfway.width).toBeLessThan(sizes.initial.width);
  expect(sizes.halfway.width).toBeGreaterThan(420);
  expect(sizes.halfway.height).toBeGreaterThan(sizes.initial.height);
  expect(sizes.halfway.height).toBeLessThan(sizes.initial.height + 80);
  expect(sizes.restart).toEqual(sizes.halfway);
  expect(sizes.settled).toEqual(sizes.initial);
});

test('Escape closes the topmost layer and confirmation initially focuses cancel', async ({
  page,
}) => {
  await page.getByRole('button', { name: '打开表单' }).click();
  const parent = page.getByRole('dialog', { name: '编辑记录', exact: true });
  await parent.getByRole('button', { name: '打开嵌套弹窗' }).click();
  await expect(page.getByRole('dialog', { name: '嵌套弹窗', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: '嵌套弹窗', exact: true })).toHaveCount(0);
  await expect(parent).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(parent).toBeHidden();
  await page.getByRole('button', { name: '请求确认' }).click();
  const confirm = page.getByRole('dialog', { name: '确认修改？', exact: true });
  await expect(confirm.getByRole('button', { name: '取消', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('status', { name: '', exact: true })).toHaveText('已取消');
});

test('menus support keyboard actions, dismissal and focus restoration; toasts use HeroUI', async ({
  page,
}) => {
  const trigger = page.getByRole('button', { name: '打开菜单' });
  await trigger.click();
  const menu = page.getByRole('menu', { name: '操作菜单' });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: '不可用操作' })).toBeDisabled();
  await menu.getByRole('menuitem', { name: '执行操作' }).press('Enter');
  await expect(menu).toBeHidden();
  await expect(page.getByRole('status', { name: '', exact: true })).toHaveText('菜单已执行');
  await expect(trigger).toBeFocused();
  await trigger.click();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await page.getByRole('button', { name: '显示消息' }).click();
  await expect(page.getByText('操作成功', { exact: true })).toBeVisible();
  await expect(page.locator('[data-slot="toast"]')).toBeVisible();
});

test('compact dialogs keep footer actions visible under reduced motion', async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 480 });
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
  await page.getByRole('button', { name: '打开表单' }).click();
  const dialog = page.getByRole('dialog', { name: '编辑记录', exact: true });
  await expect(dialog.getByRole('button', { name: '保存记录' })).toBeInViewport();
  await expect(dialog).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  expect(await dialog.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
  await dialog.evaluate((element: HTMLElement) => {
    element.style.maxWidth = '360px';
  });
  await expect(dialog).toHaveCSS('width', '360px');
  expect(await dialog.evaluate((element) => element.getAnimations().length)).toBe(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});
