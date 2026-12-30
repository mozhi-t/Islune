import { expect, test } from '@playwright/test';
import { readFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { buildPluginUI } from '../../../packages/plugin-cli/src/ui-build.mjs';

const example = new URL('../../../plugins/examples/ui-components/', import.meta.url);
const csp =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";
test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  await buildPluginUI(
    fileURLToPath(example),
    JSON.parse(await readFile(new URL('manifest.json', example), 'utf8')),
  );
});

test('bundled plugin uses shared controls, custom UI and dialogs under the native CSP', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    Object.defineProperty(window, 'IsluneHost', {
      value: Object.freeze({
        invoke: async (entrypoint: string, payload: unknown) => {
          (window as unknown as { pluginCall: unknown }).pluginCall = { entrypoint, payload };
          return { message: '插件设置已保存' };
        },
      }),
    });
  });
  await page.route('**/__plugin_ui__/*', async (route) => {
    const file = new URL(route.request().url()).pathname.split('/').at(-1)!;
    const types: Record<string, string> = {
      'index.html': 'text/html',
      'plugin-ui.js': 'text/javascript',
      'plugin-ui.css': 'text/css',
    };
    if (!Object.hasOwn(types, file)) return route.abort();
    await route.fulfill({
      body: await readFile(new URL(`ui/${file}`, example)),
      contentType: types[file],
      headers: { 'Content-Security-Policy': csp },
    });
  });
  await page.goto('/__plugin_ui__/index.html');
  await expect(page.getByRole('heading', { name: '共享 UI 示例' })).toBeVisible();
  await expect(page.locator('html')).toHaveCSS(
    'font-family',
    /^"HarmonyOS Sans", "HarmonyOS Sans SC"/,
  );
  expect(
    await page.evaluate(async () => {
      const latin = await document.fonts.load('400 14px "HarmonyOS Sans"', 'Islune');
      const chinese = await document.fonts.load('400 14px "HarmonyOS Sans SC"', '中文');
      return [latin[0]?.status, chinese[0]?.status];
    }),
  ).toEqual(['loaded', 'loaded']);
  await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  const toggle = page.getByRole('switch', { name: '启用提醒' });
  await expect(toggle).toBeChecked();
  await toggle.press('Space');
  await expect(toggle).not.toBeChecked();
  const slider = page.getByRole('slider');
  await slider.focus();
  await slider.press('ArrowRight');
  await expect(slider).toHaveValue('51');
  await page.getByRole('textbox', { name: '自定义编辑器' }).fill('插件自己的界面');
  await page.getByRole('button', { name: '保存到插件' }).click();
  await expect(page.getByRole('status')).toHaveText('插件设置已保存');
  expect(
    await page.evaluate(() => (window as unknown as { pluginCall: unknown }).pluginCall),
  ).toEqual({ entrypoint: 'save', payload: { name: '我的插件', enabled: false, value: 51 } });
  const button = page.getByRole('button', { name: '打开弹窗' });
  await expect(button).toHaveAttribute('data-slot', 'button');
  await button.click();
  const dialog = page.getByRole('dialog', { name: '插件共享组件' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: '知道了' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(button).toBeFocused();
  await page.getByRole('button', { name: '打开悬浮菜单' }).click();
  const floating = page.getByRole('menu', { name: '插件示例菜单' });
  await expect(floating).toBeVisible();
  await floating.getByRole('menuitem', { name: '执行自定义操作' }).click();
  await expect(page.getByRole('status')).toHaveText('已执行插件自定义操作');
  await expect(floating).toHaveCount(0);
  await expect(page.getByRole('button', { name: '打开悬浮菜单' })).toBeFocused();
  await page.getByRole('button', { name: '恢复默认值' }).click();
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect(slider).toHaveValue('51');
  await page.getByRole('button', { name: '恢复默认值' }).click();
  await page.getByRole('button', { name: '确认', exact: true }).click();
  await expect(slider).toHaveValue('50');
  const circle = page.getByRole('button', { name: '圆形组件说明', exact: true });
  await expect(circle).toHaveClass(/icon-button/);
  await expect(circle).toHaveCSS('border-radius', '50%');
  const bounds = (await circle.boundingBox())!;
  expect(bounds.width).toBe(56);
  expect(bounds.height).toBe(56);
  const restingMaterial = await circle.evaluate(
    (element) => getComputedStyle(element).backgroundColor,
  );
  // The confirmation backdrop may still intercept the pointer during its exit.
  await circle.hover({ position: { x: 28, y: 28 } });
  await page.mouse.down();
  await expect(circle).toHaveAttribute('data-pressed', 'true');
  await expect(circle).toHaveCSS('background-color', restingMaterial);
  await page.mouse.up();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(circle).toBeFocused();
  await mkdir('test-results/plugin-ui', { recursive: true });
  await page.screenshot({ path: 'test-results/plugin-ui/standalone.png' });
  await page.setViewportSize({ width: 640, height: 600 });
  await page.getByText('更多共享组件', { exact: true }).click();
  await expect(page.getByRole('heading', { name: '通用呈现组件' })).toBeVisible();
  await page.getByRole('switch', { name: '共享设置行' }).press('Space');
  await expect(toggle).toBeChecked();
  await page.getByRole('button', { name: '查看方式', exact: false }).click();
  await page.getByRole('option', { name: '表格', exact: true }).click();
  await expect(page.getByRole('table')).toContainText('主程序共享样式');
  await page.getByRole('button', { name: '列表视图', exact: true }).click();
  await expect(page.getByRole('list', { name: '共享列表示例' })).toBeVisible();
  await page.getByRole('button', { name: '查看错误状态' }).click();
  await expect(page.getByText('这是可重试的错误状态示例')).toBeVisible();
  await page.getByRole('button', { name: '重试', exact: true }).click();
  await expect(page.getByText('这是可重试的错误状态示例')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});

test('declarative menus resolve plugin-local anchors and dispatch custom actions', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '主页', exact: true })).toBeVisible();
  await page.evaluate(async () => {
    const resources = performance.getEntriesByType('resource').map((entry) => entry.name);
    const source = (pattern: RegExp) => resources.find((url) => pattern.test(url))!;
    const react = await import(/* @vite-ignore */ source(/\/react\.js(?:\?|$)/));
    const dom = await import(/* @vite-ignore */ source(/\/react-dom_client\.js(?:\?|$)/));
    const { createElement } = react.default ?? react;
    const { createRoot } = dom.default ?? dom;
    const { DeclarativeNode } = await import(
      /* @vite-ignore */ source(/\/components\/DeclarativePlugin\.tsx(?:\?|$)/)
    );
    const probe = window as unknown as { menuActions: unknown[] };
    probe.menuActions = [];
    for (const [index, left] of [100, 600].entries()) {
      const host = document.createElement('div');
      host.className = 'plugin-ui-host';
      host.style.cssText = `position:fixed;left:${left}px;top:300px;width:200px;z-index:20`;
      document.body.append(host);
      createRoot(host).render(
        createElement(DeclarativeNode, {
          node: {
            type: 'Layout',
            children: [
              {
                type: 'Button',
                id: 'same-anchor',
                props: { text: `插件锚点${index}` },
                action: { entrypoint: 'open' },
              },
              ...(index
                ? [
                    {
                      type: 'FloatingMenu',
                      props: {
                        open: true,
                        anchorId: 'same-anchor',
                        label: '声明式操作菜单',
                        placement: 'bottom-start',
                      },
                      action: { entrypoint: 'close' },
                      children: [
                        {
                          type: 'FloatingMenuItem',
                          props: { text: '执行插件操作' },
                          action: { entrypoint: 'run' },
                        },
                        { type: 'FloatingMenuSeparator' },
                        { type: 'FloatingMenuItem', props: { text: '不可用操作', disabled: true } },
                      ],
                    },
                  ]
                : []),
            ],
          },
          onAction: (action: unknown, event: unknown) => probe.menuActions.push({ action, event }),
        }),
      );
    }
  });
  const menu = page.getByRole('menu', { name: '声明式操作菜单' });
  await expect(menu).toBeVisible();
  const anchor = await page.getByRole('button', { name: '插件锚点1' }).boundingBox();
  const rect = await page.locator('.islune-menu-popover').boundingBox();
  expect(Math.abs(rect!.x - anchor!.x)).toBeLessThan(3);
  await expect(menu.getByRole('menuitem', { name: '不可用操作' })).toBeDisabled();
  await menu.getByRole('menuitem', { name: '执行插件操作' }).click();
  await expect(menu).toHaveCount(0);
  expect(
    await page.evaluate(() => (window as unknown as { menuActions: unknown[] }).menuActions),
  ).toEqual([
    { action: { entrypoint: 'run' }, event: undefined },
    { action: { entrypoint: 'close' }, event: { open: false } },
  ]);
});

test('declarative shared controls preserve numeric and boolean action payloads', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '主页', exact: true })).toBeVisible();
  await page.evaluate(async () => {
    const resources = performance.getEntriesByType('resource');
    const source = (pattern: RegExp) => resources.find((entry) => pattern.test(entry.name))!.name;
    const react = await import(/* @vite-ignore */ source(/\/react\.js(?:\?|$)/));
    const dom = await import(/* @vite-ignore */ source(/\/react-dom_client\.js(?:\?|$)/));
    const { createElement } = react.default ?? react;
    const { createRoot } = dom.default ?? dom;
    const { DeclarativeNode } = await import(
      /* @vite-ignore */ source(/\/components\/DeclarativePlugin\.tsx(?:\?|$)/)
    );
    const fixture = document.createElement('div');
    fixture.id = 'plugin-ui-fixture';
    fixture.style.cssText =
      'position:fixed;left:90px;top:80px;width:500px;padding:24px;background:white;z-index:10';
    document.body.append(fixture);
    const probe = window as unknown as { pluginActions: unknown[] };
    probe.pluginActions = [];
    createRoot(fixture).render(
      createElement(DeclarativeNode, {
        node: {
          type: 'Surface',
          children: [
            {
              type: 'Card',
              props: { title: '共享卡片' },
              children: [
                {
                  type: 'Layout',
                  props: { direction: 'row', gap: 12 },
                  children: [
                    {
                      type: 'List',
                      children: [
                        { type: 'Text', props: { text: '共享列表第一项' } },
                        { type: 'Text', props: { text: '共享列表第二项' } },
                      ],
                    },
                  ],
                },
              ],
            },
            {
              type: 'Switch',
              id: 'enabled',
              props: { label: '插件提醒', checked: true },
              action: { entrypoint: 'save' },
            },
            {
              type: 'Slider',
              id: 'level',
              props: { label: '插件强度', min: -10, max: 10, value: 0, step: 0.5 },
              action: { entrypoint: 'save' },
            },
            {
              type: 'ActionGroup',
              children: [
                {
                  type: 'ActionButton',
                  props: { text: '插件操作' },
                  action: { entrypoint: 'save' },
                },
              ],
            },
            {
              type: 'IconButton',
              props: { label: '插件圆形操作' },
              action: { entrypoint: 'circle' },
              children: [{ type: 'Icon', props: { name: 'check' } }],
            },
            {
              type: 'Dialog',
              props: { open: true, title: '声明式弹窗' },
              action: { entrypoint: 'close' },
              children: [
                {
                  type: 'DialogFooter',
                  children: [
                    { type: 'Button', props: { text: '底部动作' }, action: { entrypoint: 'save' } },
                  ],
                },
              ],
            },
          ],
        },
        onAction: (action: unknown, event: unknown) => probe.pluginActions.push({ action, event }),
      }),
    );
  });
  const dialog = page.getByRole('dialog', { name: '声明式弹窗' });
  await expect(dialog.getByRole('button', { name: '底部动作' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  const fixture = page.locator('#plugin-ui-fixture');
  await expect(fixture.getByRole('heading', { name: '共享卡片' })).toBeVisible();
  await expect(fixture.getByRole('listitem')).toHaveCount(2);
  await expect(fixture.locator('.plugin-ui-layout').first()).toHaveCSS('flex-direction', 'row');
  await fixture.getByRole('switch', { name: '插件提醒' }).press('Space');
  const slider = fixture.getByRole('slider', { name: '插件强度' });
  await slider.focus();
  await slider.press('ArrowRight');
  await expect(slider).toHaveValue('0.5');
  await fixture.getByRole('button', { name: '插件操作' }).click();
  const circle = fixture.getByRole('button', { name: '插件圆形操作' });
  await expect(circle).toHaveClass(/icon-button/);
  await expect(circle).toHaveCSS('border-radius', '50%');
  await circle.click();
  const actions = await page.evaluate(
    () => (window as unknown as { pluginActions: unknown[] }).pluginActions,
  );
  expect(actions).toContainEqual({ action: { entrypoint: 'close' }, event: { open: false } });
  expect(actions).toContainEqual({ action: { entrypoint: 'circle' }, event: undefined });
  expect(actions).toContainEqual({
    action: { entrypoint: 'save' },
    event: { checked: false, value: false, fieldId: 'enabled' },
  });
  expect(actions).toContainEqual({
    action: { entrypoint: 'save' },
    event: { value: 0.5, fieldId: 'level' },
  });
});
