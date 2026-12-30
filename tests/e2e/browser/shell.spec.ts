import { expect, test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { seedPluginCache } from '../fixtures/plugin-cache';

async function visualSnapshot(page: import('@playwright/test').Page, name: string) {
  const directory = new URL('../../../.test-runtime/ui/', import.meta.url);
  await mkdir(directory, { recursive: true });
  await page.screenshot({ path: fileURLToPath(new URL(name, directory)), animations: 'disabled' });
}

test('browser preview makes its storage boundary explicit and offers one personal home', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByText('浏览器正在显示界面预览。')).toBeVisible();
  await expect(page.getByRole('heading', { name: '主页', exact: true })).toBeVisible();
  await expect(page.getByRole('navigation', { name: '主要导航' })).toBeVisible();
  await expect(page.getByRole('button', { name: /工作空间|切换空间|新建空间/ })).toHaveCount(0);
  await expect(page.locator('.digital')).toBeVisible();
  await expect(page.locator('.welcome-banner,.dashboard-footer')).toHaveCount(0);
  await visualSnapshot(page, 'dashboard-light.png');
});

test('sidebar keeps plugin navigation and utilities without the bookmark entry', async ({
  page,
}) => {
  await page.goto('/');
  const sidebar = page.locator('aside.sidebar');
  await expect(sidebar.getByRole('link', { name: '主页' })).toBeVisible();
  await seedPluginCache(page, {
    plugins: [
      {
        id: 'official.notes',
        name: '笔记',
        enabled: true,
        manifest: {
          entrypoints: { surface: 'embedded', ui: 'ui/index.html' },
          contributes: { pages: [{ id: 'notes' }] },
        },
      },
      { id: 'com.example.timer', enabled: true },
    ],
    'plugin-contributions': {
      sidebar: [{ pluginId: 'com.example.timer', id: 'timer', pageId: 'focus', name: '计时器' }],
    },
  });
  await expect(sidebar.getByRole('link', { name: '计时器' })).toHaveAttribute(
    'href',
    '/plugin/com.example.timer/focus',
  );
  await expect(sidebar.getByRole('button', { name: '收藏入口' })).toHaveCount(0);
  await expect(sidebar.getByRole('button', { name: '搜索与命令' })).toBeVisible();
  await expect(sidebar.getByRole('button', { name: '通知中心' })).toBeVisible();
  await sidebar.getByRole('link', { name: '笔记' }).click();
  await expect(page).toHaveURL(/\/notes$/);
  await sidebar.getByRole('link', { name: '设置' }).click();
  await expect(page).toHaveURL(/\/settings/);
});

test('plugin navigation and commands render icons declared by the plugin', async ({ page }) => {
  await page.goto('/');
  await seedPluginCache(page, {
    plugins: [
      {
        id: 'example.sky',
        name: '星图',
        enabled: true,
        manifest: {
          contributes: {
            pages: [
              { id: 'sky', icon: 'telescope' },
              { id: 'weather', icon: 'cloud-sun' },
            ],
            sidebar: [{ pageId: 'sky' }, { pageId: 'weather', name: '天气', icon: 'cloud-sun' }],
          },
        },
      },
    ],
    'plugin-contributions': {
      sidebar: [
        {
          id: 'weather',
          pageId: 'weather',
          pluginId: 'example.sky',
          name: '天气',
          icon: 'CloudMoon',
        },
        { id: 'time', pageId: 'timer', pluginId: 'example.clock', name: '计时', icon: 'timer' },
        {
          id: 'other',
          pageId: 'other',
          pluginId: 'example.other',
          name: '其他',
          icon: '__proto__',
        },
      ],
      commands: [
        {
          id: 'pin',
          pluginId: 'example.sky',
          name: '标记地点',
          icon: 'map-pin',
          entrypoint: 'pin',
        },
      ],
    },
  });
  const sidebar = page.getByRole('navigation', { name: '主要导航' });
  for (const [name, glyph] of [
    ['星图', 'telescope'],
    ['天气', 'cloud-moon'],
    ['计时', 'timer'],
    ['其他', 'layout-grid'],
  ]) {
    await expect(
      sidebar.getByRole('link', { name, exact: true }).locator('svg.lucide-' + glyph),
    ).toBeVisible();
  }
  await page.keyboard.press('Control+Shift+f');
  const palette = page.getByRole('dialog', { name: '搜索与命令' });
  await expect(
    palette.getByRole('button', { name: /标记地点/ }).locator('svg.lucide-map-pin'),
  ).toBeVisible();
  await expect(
    palette.getByRole('button', { name: '天气' }).locator('svg.lucide-cloud-moon'),
  ).toBeVisible();
});

test('command palette and quick capture work from the keyboard', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '主页', exact: true })).toBeVisible();
  await page.keyboard.press('Control+Shift+f');
  const palette = page.getByRole('dialog', { name: '搜索与命令' });
  await expect(palette).toBeVisible();
  const title = palette.getByRole('heading', { name: '搜索与命令', exact: true });
  await expect(title).toBeInViewport();
  expect((await title.boundingBox())!.height).toBeGreaterThan(16);
  const firstResult = palette.getByRole('button', { name: '快速新建', exact: true });
  await expect(palette.getByRole('searchbox')).toBeFocused();
  await expect(firstResult).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  const rows = await palette
    .getByRole('region', { name: '导航' })
    .getByRole('button')
    .evaluateAll((elements) =>
      elements.map((element) => ({
        height: element.getBoundingClientRect().height,
        iconOffset:
          element.querySelector('svg')!.getBoundingClientRect().left -
          element.getBoundingClientRect().left,
        overflow: element.scrollWidth - element.clientWidth,
      })),
    );
  expect(rows.length).toBeGreaterThan(0);
  for (const row of rows) {
    expect(row.height).toBeGreaterThanOrEqual(36);
    expect(row.height).toBeLessThan(48);
    expect(row.iconOffset).toBeLessThanOrEqual(14);
    expect(row.overflow).toBeLessThanOrEqual(0);
  }
  await visualSnapshot(page, 'command-palette-layout.png');
  await page.keyboard.press('ArrowDown');
  await expect(firstResult).toBeFocused();
  await expect(firstResult).toHaveCSS('outline-style', 'solid');
  await page.keyboard.press('End');
  await expect(palette.getByRole('button', { name: '设置', exact: true })).toBeFocused();
  await page.keyboard.press('Home');
  await expect(firstResult).toBeFocused();
  const search = palette.getByRole('searchbox');
  await search.fill('  插件管理  ');
  await search.press('Enter');
  await expect(page.getByRole('heading', { name: '插件管理', exact: true })).toBeVisible();
  await page.keyboard.press('Control+Shift+Space');
  const capture = page.getByRole('dialog', { name: '捕捉这一刻' });
  await expect(capture).toBeVisible();
  await expect(capture.getByRole('button', { name: '保存' })).toBeDisabled();
  await capture.getByPlaceholder('此刻，你在想什么？').fill('A preview-only draft');
  await expect(capture.getByRole('button', { name: '没有可用的收集插件' })).toBeVisible();
  await expect(capture.getByRole('button', { name: '保存' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(capture).toBeHidden();
});

test('plugin management uses the settings route and opens a searchable marketplace', async ({
  page,
}) => {
  await page.goto('/plugins');
  await expect(page).toHaveURL(/\/settings\?section=plugins$/);
  await expect(page.getByRole('link', { name: '插件管理' })).toHaveCount(0);
  const opened = page.waitForEvent('popup');
  await page.getByRole('button', { name: '浏览', exact: true }).click();
  const market = await opened;
  await expect(market.getByRole('heading', { name: '插件市场' })).toBeVisible();
  await seedPluginCache(market, {
    plugins: [{ id: 'org.example.canvas', name: '白板', enabled: true, managed: false }],
    'plugin-catalog': {
      allowThirdParty: false,
      thirdParty: [],
      catalog: [
        { id: 'org.example.canvas', name: '白板', managed: false, version: '1.0.0' },
        { id: 'org.example.queue', name: '任务清单', managed: true, version: '1.0.0' },
      ],
    },
  });
  await market.getByRole('searchbox', { name: '搜索插件' }).fill('白板');
  await expect(market.getByRole('tabpanel').getByText('白板', { exact: true })).toBeVisible();
  await expect(market.getByRole('tabpanel').getByText('任务清单', { exact: true })).toHaveCount(0);
  await expect(market.locator('.plugin-origin-badge')).toHaveText('本地');
  await market.getByRole('tab', { name: '本地插件包' }).click();
  await expect(market.getByText('本地插件包安装已关闭')).toBeVisible();
});

test('installed plugins use the inline controls, right sheets and a compact action menu', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/settings?section=plugins');
  await seedPluginCache(page, {
    plugins: [
      {
        id: 'test.example',
        name: '示例',
        version: '1.0.0',
        enabled: true,
        permissions: ['storage.own'],
        settings: {
          schemaVersion: 1,
          groups: [
            {
              id: 'preferences',
              title: '偏好设置',
              options: [{ key: 'saveHistory', type: 'boolean', label: '记录历史', default: true }],
            },
          ],
        },
      },
    ],
  });
  const installed = page.getByRole('region', { name: '已安装插件' });
  const settings = installed.getByRole('button', { name: '示例 · 设置', exact: true });
  await expect(settings).toBeVisible();
  await expect(installed.getByRole('button', { name: '示例 · 卸载', exact: true })).toBeDisabled();
  await settings.click();
  const options = page.getByRole('dialog', { name: '示例插件设置' });
  await expect(options.getByRole('switch', { name: '记录历史' })).toBeVisible();
  const closePanel = options.getByRole('button', { name: '关闭面板' });
  await expect(closePanel).toHaveClass(/button--outline/);
  await expect(closePanel).toHaveCSS('border-top-width', '1px');
  await expect(options.getByRole('button', { name: '保存', exact: true })).toHaveAttribute(
    'data-outline-tone',
    'accent',
  );
  await expect
    .poll(async () => {
      const pane = (await options.boundingBox())!;
      return pane.x + pane.width;
    })
    .toBeCloseTo(page.viewportSize()!.width, 0);
  await closePanel.press('Enter');
  await expect(options).toBeHidden();

  await page.setViewportSize({ width: 780, height: 600 });
  await expect(settings).toBeHidden();
  await installed.getByRole('button', { name: '示例 · 更多选项', exact: true }).click();
  await page.getByRole('menuitem', { name: '权限' }).click();
  const permissions = page.getByRole('dialog', { name: '示例插件-权限管理' });
  const storage = permissions.getByRole('checkbox', { name: '保存自身数据' });
  const ownData = '访问插件自己的记录、设置和专属数据文件夹。同步文件需另行确认';
  await expect(storage).toBeChecked();
  await expect(storage).toHaveAccessibleDescription(ownData);
  const square = permissions.locator('[data-slot="checkbox-control"]');
  await expect(square).toHaveCSS('border-radius', '3px');
  expect(
    await square.evaluate((element) => getComputedStyle(element, '::before').borderRadius),
  ).toBe('3px');
  await expect(permissions.getByText('保存自身数据')).toHaveCSS('font-size', '15px');
  await expect(permissions.getByText(ownData)).toHaveCSS('font-size', '14px');
  await expect
    .poll(async () => {
      const pane = (await permissions.boundingBox())!;
      return pane.x + pane.width;
    })
    .toBeCloseTo(780, 0);
  await permissions.evaluate((element) => {
    element.setAttribute('data-permissions-under-test', 'true');
    const initialLeft = element.getBoundingClientRect().left;
    let slidOut = false;
    let keptSelection = true;
    const sample = () => {
      if (!element.isConnected) {
        Reflect.set(window, 'permissionsKeptSelection', slidOut && keptSelection);
        return;
      }
      if (element.getBoundingClientRect().left > initialLeft + 1) {
        slidOut = true;
        const checkbox = element.querySelector<HTMLInputElement>('input[type="checkbox"]');
        keptSelection &&= checkbox?.checked === true;
      }
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  await permissions.getByRole('button', { name: '关闭面板' }).press('Enter');
  await expect(page.locator('[data-permissions-under-test]')).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => Reflect.get(window, 'permissionsKeptSelection')))
    .toBe(true);
});

test('desktop renders official settings in the same sheet using the app font', async ({ page }) => {
  await page.clock.install();
  await page.addInitScript(() => {
    let callback = 0;
    Object.assign(window, {
      isTauri: true,
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
        transformCallback: () => ++callback,
        invoke: async (command: string, args = {}) => {
          if (command === 'plugin:event|listen') return Reflect.get(args, 'handler');
          if (command === 'privacy_password_status') return { enabled: false, locked: false };
          if (command === 'plugin_list' || command === 'notification_list') return [];
          if (command === 'plugin_contributions') return {};
          if (command === 'plugin_settings_get') {
            const panel = document.querySelector('.plugin-settings-sheet');
            const bounds = panel?.getBoundingClientRect();
            if (Reflect.get(window, 'readSettingsImmediately')) {
              const animationPlayed = new Promise<boolean>((resolve) => {
                function sample() {
                  const overlay = panel?.querySelector('.plugin-settings-loading');
                  if (!overlay) {
                    resolve(false);
                    return;
                  }
                  const pieces = [...overlay.querySelectorAll('.islune-star path')];
                  if (
                    pieces.length === 4 &&
                    pieces.every(
                      (piece) =>
                        piece.getAnimations()[0]?.playState === 'running' &&
                        Number(getComputedStyle(piece).opacity) > 0.15,
                    )
                  ) {
                    resolve(true);
                    return;
                  }
                  requestAnimationFrame(sample);
                }
                requestAnimationFrame(sample);
              });
              Reflect.set(window, 'quickSettingsAnimationPlayed', animationPlayed);
              return { saveHistory: true };
            }
            Object.assign(window, {
              settingsReadInPanel:
                Boolean(panel?.querySelector('.plugin-settings-loading')) &&
                Boolean(bounds && bounds.left < window.innerWidth && bounds.right > 0),
            });
            return new Promise((resolve, reject) =>
              Object.assign(window, { finishPluginSettings: resolve, failPluginSettings: reject }),
            );
          }
          if (command === 'plugin_settings_save') {
            const changes = Reflect.get(args, 'changes');
            Object.assign(window, { savedPluginSettings: changes });
            return changes;
          }
          if (command === 'plugin_procedure' && Reflect.get(args, 'name') === 'snapshots') {
            return {
              items: [
                { id: 'sample', title: '历史笔记', cells: [2, { date: '2026-12-06T00:00:00Z' }] },
              ],
              columns: ['笔记', '快照数', '最近快照'],
              action: '删除所选快照',
              hasMore: false,
            };
          }
          if (command === 'setting_get') {
            return (
              Reflect.get(args, 'key') === 'onboarding.completed' || { autoCheckUpdates: false }
            );
          }
          return null;
        },
      },
    });
  });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/settings?section=plugins');
  await seedPluginCache(page, {
    plugins: [
      {
        id: 'official.notes',
        name: '笔记',
        version: '1.0.0',
        managed: true,
        enabled: true,
        manifest: {
          entrypoints: { surface: 'embedded', ui: 'ui/index.html' },
          contributes: { pages: [{ id: 'notes' }] },
        },
        settings: {
          schemaVersion: 1,
          groups: [
            {
              id: 'preferences',
              title: '偏好设置',
              options: [
                { key: 'saveHistory', type: 'boolean', label: '记录历史', default: true },
                {
                  key: 'manageSnapshots',
                  type: 'action',
                  label: '管理历史快照',
                  action: 'collection.snapshots',
                },
              ],
            },
          ],
        },
      },
    ],
  });
  const settings = page.getByRole('button', { name: '笔记 · 设置', exact: true });
  await settings.click();
  const sheet = page.getByRole('dialog', { name: '笔记插件设置' });
  const history = sheet.getByRole('switch', { name: '记录历史' });
  const loading = sheet.getByRole('status', { name: '正在加载设置' });
  await expect(sheet).toBeVisible();
  await expect(loading).toBeVisible();
  await expect(loading.locator('.islune-star')).toHaveCSS('width', '64px');
  await expect(loading.locator('.islune-star path')).toHaveCount(4);
  await page.waitForFunction(
    () => typeof Reflect.get(window, 'finishPluginSettings') === 'function',
  );
  expect(await page.evaluate(() => Reflect.get(window, 'settingsReadInPanel'))).toBe(true);
  await page.clock.runFor(650);
  await expect(loading).toBeVisible();
  await expect(history).toHaveCount(0);
  await expect
    .poll(async () => {
      const { x, y, width, height } = (await sheet.boundingBox())!;
      const viewport = page.viewportSize()!;
      return Math.max(
        Math.abs(viewport.width - x - width),
        Math.abs(viewport.height - y - height),
        y,
      );
    })
    .toBeLessThan(2);
  // Wait for the final pixel of the slide before comparing exact positions.
  await expect(sheet).toBeInViewport({ ratio: 1 });
  const panelBefore = await sheet.boundingBox();
  const body = sheet.locator('.islune-sheet-body');
  const footer = sheet.locator('.islune-sheet-footer');
  const bodyBefore = await body.boundingBox();
  const footerBefore = await footer.boundingBox();
  const title = sheet.getByRole('heading', { name: '笔记插件设置' });
  const titleBefore = await title.boundingBox();
  await sheet.evaluate((element) => element.setAttribute('data-loading-panel', 'true'));
  await page.evaluate(() => Reflect.get(window, 'finishPluginSettings')({ saveHistory: true }));
  await expect(history).toBeChecked();
  await expect(loading).toBeHidden();
  await expect(sheet).toHaveAttribute('data-loading-panel', 'true');
  expect(await sheet.boundingBox()).toEqual(panelBefore);
  expect(await body.boundingBox()).toEqual(bodyBefore);
  expect(await footer.boundingBox()).toEqual(footerBefore);
  expect(await title.boundingBox()).toEqual(titleBefore);
  await expect(sheet.locator('iframe')).toHaveCount(0);
  await expect(sheet.getByText('记录历史')).toHaveCSS(
    'font-family',
    await page.locator('body').evaluate((body) => getComputedStyle(body).fontFamily),
  );
  await history.press('Space');
  await sheet.getByRole('button', { name: '保存', exact: true }).click();
  await expect(sheet.getByText('已保存')).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, 'savedPluginSettings'))).toEqual({
    saveHistory: false,
  });

  await sheet.getByRole('button', { name: '管理', exact: true }).click();
  const management = page.getByRole('dialog', { name: '管理历史快照' });
  await expect(management.getByRole('checkbox', { name: '选择历史笔记' })).toBeVisible();
  await expect(management).toHaveAttribute('data-loading-panel', 'true');
  await management.getByRole('button', { name: '返回设置' }).click();
  await expect(history).not.toBeChecked();
  await sheet.evaluate((element) => {
    const initialLeft = element.getBoundingClientRect().left;
    Reflect.set(window, 'settingsSheetSlidOut', false);
    // The fake clock can deliver its next frame after the sheet has unmounted.
    // Sample the same physical displacement on the exit mutation as well.
    const displaced = () => {
      if (!element.isConnected) return true;
      if (element.getBoundingClientRect().left <= initialLeft + 1) return false;
      Reflect.set(window, 'settingsSheetSlidOut', true);
      return true;
    };
    const observer = new MutationObserver(() => {
      if (displaced()) observer.disconnect();
    });
    observer.observe(element.parentElement!, { attributes: true });
    const sample = () => {
      if (displaced()) observer.disconnect();
      else requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  await sheet.getByRole('button', { name: '关闭面板' }).click();
  await expect(page.locator('.plugin-settings-sheet')).toHaveCount(0);
  expect(await page.evaluate(() => Reflect.get(window, 'settingsSheetSlidOut'))).toBe(true);
  await expect(settings).toBeEnabled();

  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      const panel = document.querySelector('.plugin-settings-sheet .islune-sheet-dialog');
      if (!panel?.querySelector('.plugin-settings-fields [role="switch"]')) return;
      Reflect.set(
        window,
        'settingsAppearedInPlace',
        Math.abs(panel.getBoundingClientRect().right - window.innerWidth) < 2,
      );
      observer.disconnect();
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
  await settings.click();
  await expect(history).not.toBeChecked();
  await expect(history).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, 'settingsAppearedInPlace'))).toBe(true);
  await sheet.getByRole('button', { name: '关闭面板' }).click();
  await expect(page.locator('.plugin-settings-sheet')).toHaveCount(0);

  const reopenWithoutCachedSettings = async (readImmediately: boolean) => {
    await page.evaluate(async (readImmediately) => {
      Reflect.set(window, 'readSettingsImmediately', readImmediately);
      Reflect.deleteProperty(window, 'failPluginSettings');
      const source = Array.from(document.scripts).find((script) =>
        script.src.includes('/src/main.tsx'),
      )!.src;
      const { queryClient } = await import(/* @vite-ignore */ source);
      queryClient.removeQueries({ queryKey: ['plugin-settings-options', 'official.notes'] });
    }, readImmediately);
    await settings.click();
  };

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await reopenWithoutCachedSettings(true);
  await page.waitForFunction(() => Reflect.has(window, 'quickSettingsAnimationPlayed'));
  expect(await page.evaluate(() => Reflect.get(window, 'quickSettingsAnimationPlayed'))).toBe(true);
  await expect(history).toBeVisible();
  await expect(loading).toHaveCount(0);
  await sheet.getByRole('button', { name: '关闭面板' }).click();
  await expect(sheet).toBeHidden();

  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await reopenWithoutCachedSettings(false);
  await expect(loading).toBeVisible();
  await page.waitForFunction(() => typeof Reflect.get(window, 'failPluginSettings') === 'function');
  await page.evaluate(() => Reflect.get(window, 'failPluginSettings')(new Error('read failed')));
  await expect(sheet).toBeHidden();
  await expect(
    page.getByRole('alertdialog', { name: '无法打开笔记的设置，请重试。' }),
  ).toBeVisible();
});

test('dashboard editing offers undo and restores its local preview state', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '编辑主页', exact: true }).click();
  await expect(page.getByRole('button', { name: '保存布局', exact: true })).toHaveCount(0);
  for (const name of ['撤销', '重做']) {
    const button = page.getByRole('button', { name, exact: true });
    await expect(button).toBeDisabled();
    await expect(button).toHaveClass(/icon-button/);
    await expect(button).toHaveCSS('opacity', '1');
    await expect(button).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await expect(button).toHaveCSS('backdrop-filter', 'none');
  }
  await expect(page.locator('[data-action-island]')).toHaveAttribute('data-action-phase', 'open');
  await expect(page.locator('.widget-empty').filter({ hasText: '正在读取' })).toHaveCount(0);
  await visualSnapshot(page, 'dashboard-actions-opaque.png');
  const before = await page.locator('.widget').count();
  await page.locator('.widget').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: '删除小组件', exact: true }).click();
  await expect(page.locator('.widget')).toHaveCount(before - 1);
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(page.locator('.widget')).toHaveCount(before);
  await page.getByRole('button', { name: '重做', exact: true }).click();
  await expect(page.locator('.widget')).toHaveCount(before - 1);
});

test('the white redesign remains readable with a dark system theme and reduced motion', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await page.goto('/plugins');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('main.content')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(page.getByRole('heading', { name: '插件管理', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '浏览', exact: true })).toBeVisible();
  await expect(page.locator('body')).not.toHaveCSS('overflow-x', 'scroll');
  await visualSnapshot(page, 'plugins-dark.png');
});
