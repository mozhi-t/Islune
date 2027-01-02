import { readFile } from 'node:fs/promises';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { settingsSections } from '../../../apps/desktop/src/services/settings-sections';
import { settingCopy } from '../../../apps/desktop/src/pages/settings/setting-copy';
import { appVersion, expectAboutEntrance } from '../fixtures/about';
import { start } from './workspace-fixture';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const select = (page: Page, id: string) => page.locator('[data-settings-row="' + id + '"]').tap();
const idle = (page: Page) =>
  expect(page.locator('.settings-stage')).toHaveAttribute('data-moving', 'false');
const back = (page: Page) =>
  page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('mobile-shell-back', { cancelable: true }));
  });

test('mobile uses the desktop category list, setting panels and default accent', async ({
  page,
}) => {
  await start(page, 'links');
  await button(page, '设置').tap();
  const nav = page.getByRole('navigation', { name: '设置分类' });
  const items = nav.getByRole('button');
  await expect(items).toHaveText(
    settingsSections.map(([id, title]) => (id === 'shortcuts' ? '快捷手势' : title)),
  );
  expect(await items.evaluateAll((nodes) => nodes.map((node) => node.dataset.settingsRow))).toEqual(
    settingsSections.map(([id]) => id),
  );
  await expect(page.locator('.mobile-dock [aria-current="page"]')).toHaveCSS(
    'color',
    'rgb(8, 106, 216)',
  );
  for (const [id, desktopTitle] of settingsSections) {
    const title = id === 'shortcuts' ? '快捷手势' : desktopTitle;
    await select(page, id);
    const panel = page.getByRole('region', { name: title + '内容', exact: true });
    await expect(page.getByRole('heading', { name: title, exact: true, level: 1 })).toBeVisible();
    await expect(panel.locator('.setting-group-panel').first()).toBeVisible();
    await expect(nav).toBeHidden();
    await page.setViewportSize({ width: 320, height: 568 });
    const clipped = await panel.evaluate((root) => {
      const edge = root.getBoundingClientRect();
      return [
        ...root.querySelectorAll<HTMLElement>(
          '.setting-row,.setting-group-panel,button,[role="combobox"]',
        ),
      ]
        .filter((item) => {
          const box = item.getBoundingClientRect();
          return (
            box.width > 0 &&
            box.height > 0 &&
            (box.left < edge.left - 1 ||
              box.right > edge.right + 1 ||
              item.scrollWidth > item.clientWidth + 2)
          );
        })
        .map((item) => item.id || item.getAttribute('aria-label') || item.innerText.slice(0, 24));
    });
    expect(clipped, title + '的窄屏布局').toEqual([]);
    await page.setViewportSize({ width: 390, height: 844 });
    if (id === 'appearance') {
      await expect(panel.locator('#setting-accent-color')).toContainText('蓝色');
      await expect(panel.locator('.setting-group-title')).toHaveText([
        '界面主题',
        '界面与材质',
        '辅助功能',
      ]);
      await expect(panel.locator('#setting-remove-home')).toHaveCount(0);
      await expect(panel.locator('#setting-startup-preview')).toHaveCount(0);
    }
    if (id === 'about') {
      await expect(panel.locator('.about-version')).toHaveText('版本 v' + appVersion);
      await expect(panel.locator('.about-hero')).toHaveAttribute('data-motion', 'reduced');
      await expect(panel.locator('.about-mark')).toHaveCSS('animation-name', 'none');
      await expect(panel.getByRole('button', { name: '检查更新' })).toHaveCount(0);
    }
    if (id === 'update') {
      await expect(panel.locator('.setting-group-title')).toHaveText(['软件版本', '更新偏好']);
    }
    await button(page, '返回设置').tap();
    await expect(nav).toBeVisible();
  }
});

test('Android settings share desktop titles and explain what each preference does', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 676 });
  await start(page);
  await button(page, '设置').tap();
  const groups = {
    general: {
      language: settingCopy.language,
      'restore-session': settingCopy.startup,
      'retain-plugin-pages': settingCopy.pageCache,
    },
    'home-navigation': { 'remove-home': settingCopy.removeHome },
    plugins: {
      catalog: settingCopy.market,
      'plugin-update-check': settingCopy.autoUpdate,
      'catalog-plugin-updates': settingCopy.catalogUpdates,
    },
    data: {
      integrity: settingCopy.integrity,
      cache: settingCopy.clearCache,
      orphans: settingCopy.attachments,
      'export-backup': settingCopy.exportBackup,
      restore: settingCopy.restoreBackup,
    },
    privacy: { encryption: settingCopy.encryption },
    about: { 'developer-options': settingCopy.developerOptions },
  };
  for (const [section, rows] of Object.entries(groups)) {
    await select(page, section);
    for (const [id, copy] of Object.entries(rows)) {
      const row = page.locator('#setting-' + id);
      await expect(row.locator('strong').first()).toHaveText(copy.title);
      await expect(row.locator('p').first()).toHaveText(copy.description);
      expect(await row.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    }
    if (section === 'general') {
      const cache = page.getByRole('switch', { name: '插件页面缓存', exact: true });
      await expect(cache).toHaveAccessibleDescription(/切换插件.*返回.*继续操作/);
      await expect(page.locator('#setting-retain-plugin-pages')).not.toContainText(
        /前后台|个插件|分钟/,
      );
      await expect(cache).toBeChecked();
      await page.locator('#setting-retain-plugin-pages [data-slot="switch-control"]').tap();
      await expect(cache).not.toBeChecked();
      await expect(page.locator('html')).toHaveAttribute(
        'data-preferences',
        /"retainPluginPages":false/,
      );
      await page.locator('#setting-retain-plugin-pages [data-slot="switch-control"]').tap();
      await expect(cache).toBeChecked();
      await expect(page.locator('html')).toHaveAttribute(
        'data-preferences',
        /"retainPluginPages":true/,
      );
    }
    if (section === 'plugins') {
      await expect(page.locator('.settings-panel')).not.toContainText('Islune Plugin System');
      await expect(page.getByRole('switch', { name: settingCopy.autoUpdate.title })).toBeVisible();
    }
    if (section === 'about') {
      await button(page, '进入开发者选项').tap();
      await expect(page.locator('#setting-developer p')).toHaveText(
        settingCopy.developerMode.description,
      );
      await expect(page.getByRole('region', { name: '开发者选项内容' })).toContainText(
        'Islune Plugin System',
      );
      await button(page, '返回关于').tap();
    }
    await button(page, '返回设置').tap();
  }
});

test('old search terms find the current Android setting title and row', async ({ page }) => {
  await start(page);
  await button(page, '设置').tap();
  for (const [query, label, id] of [
    ['保留插件页面', '插件页面缓存', 'retain-plugin-pages'],
    ['清理 WebView 缓存', '清理缓存', 'cache'],
    ['导出加密备份', '导出完整加密备份', 'export-backup'],
    ['目录插件更新', '手动更新插件', 'catalog-plugin-updates'],
  ]) {
    await page.getByRole('searchbox', { name: '搜索设置' }).fill(query);
    const matches = page.getByRole('navigation', { name: '设置搜索结果' });
    await matches.getByText(label, { exact: true }).tap();
    const row = page.locator('#setting-' + id);
    await expect(row).toHaveAttribute('data-search-hit', '');
    await expect(row.locator('strong').first()).toHaveText(label);
    await button(page, '返回设置').tap();
  }
});

test('the Android host follows the shared light and dark default colors without resetting a preference', async ({
  page,
}) => {
  const resources = new URL(
    '../../../apps/mobile/src-tauri/gen/android/app/src/main/res/',
    import.meta.url,
  );
  const theme = await readFile(new URL('values/themes.xml', resources), 'utf8');
  expect(theme).toContain('<item name="colorPrimary">@color/islune_accent</item>');
  expect(theme).toContain('<item name="android:colorAccent">@color/islune_accent</item>');
  await start(page);
  await button(page, '设置').tap();
  await select(page, 'appearance');
  const root = page.locator('html');
  const accent = () =>
    root.evaluate((el) =>
      getComputedStyle(el).getPropertyValue('--accent-target').trim().toLowerCase(),
    );
  for (const [scheme, path] of [
    ['light', 'values/colors.xml'],
    ['dark', 'values-night/themes.xml'],
  ] as const) {
    if (scheme === 'dark') await page.locator('.theme-choice').filter({ hasText: '深色' }).tap();
    await expect(root).toHaveAttribute('data-theme', scheme);
    const xml = await readFile(new URL(path, resources), 'utf8');
    const color = xml
      .match(/<color name="islune_accent">(#[a-f0-9]{6})<\/color>/i)?.[1]
      ?.toLowerCase();
    expect(color).toBeTruthy();
    await expect.poll(accent).toBe(color);
  }
  const picker = page.locator('#setting-accent-color .select__trigger');
  await picker.tap();
  await page.getByRole('option', { name: '绿色' }).tap();
  await expect(root).toHaveAttribute('data-preferences', /"accentColor":"green"/);
  await page.locator('.theme-choice').filter({ hasText: '浅色' }).tap();
  await back(page);
  await select(page, 'appearance');
  await expect(picker).toContainText('绿色');
  await expect(root).toHaveAttribute('data-colored-accent', '');
  await expect(root).toHaveAttribute('data-preferences', /"accentColor":"green"/);
  await picker.tap();
  await page.getByRole('option', { name: '蓝色' }).tap();
  await expect.poll(accent).toBe('#086ad8');
  await expect(root).not.toHaveAttribute('data-colored-accent');
});

test('narrow settings fit the viewport and About stacks its mark over the name', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await start(page, 'cache');
  await button(page, '设置').tap();
  for (const id of [
    'appearance',
    'general',
    'plugins',
    'update',
    'shortcuts',
    'home-navigation',
    'about',
  ]) {
    await select(page, id);
    const layer = page.locator('.settings-detail');
    await expect(layer).toBeVisible();
    if (id === 'plugins') {
      const manage = button(page, '管理离线读物');
      await expect(manage).toBeVisible();
      expect(
        await manage.evaluate((el) => {
          const r = document.createRange();
          r.selectNodeContents(el);
          return r.getBoundingClientRect().height;
        }),
      ).toBeLessThan(30);
    }
    if (id === 'appearance') {
      const caption = layer.locator('.theme-choice-caption .label').last();
      await expect(caption).toContainText('跟随系统');
      expect(await caption.evaluate((el) => el.clientHeight)).toBeLessThan(27);
    }
    expect(await layer.evaluate((el) => el.scrollWidth - el.clientWidth), id).toBeLessThanOrEqual(
      1,
    );
    if (id === 'about') break;
    await back(page);
  }
  for (const [width, height] of [
    [320, 640],
    [390, 844],
    [844, 390],
    [740, 320],
    [568, 255],
    [360, 650],
  ]) {
    await page.setViewportSize({ width, height });
    const hero = page.locator('.about-hero');
    const mark = await hero.locator('.about-mark').boundingBox();
    const text = await hero.locator('.about-name').boundingBox();
    expect(mark).not.toBeNull();
    expect(text).not.toBeNull();
    expect(mark!.y + mark!.height).toBeLessThan(text!.y);
    expect(mark!.x + mark!.width / 2).toBeCloseTo(text!.x + text!.width / 2, 0);
    const version = await hero.locator('.about-version').boundingBox();
    const dock = await page.locator('.mobile-dock').boundingBox();
    expect(Math.max(text!.y + text!.height, version!.y + version!.height)).toBeLessThan(dock!.y);
    expect(await hero.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  }
  await button(page, '进入开发者选项').tap();
  await expect(page.locator('#setting-runtime')).toContainText('Android');
  await back(page);
  await expect(button(page, '进入开发者选项')).toBeInViewport();
  await back(page);
  await expect(button(page, '关于')).toBeInViewport();
});

test('setting descriptions use the space left by switches and action buttons', async ({ page }) => {
  await start(page);
  await button(page, '设置').tap();
  for (const [section, id] of [
    ['home-navigation', 'remove-home'],
    ['data', 'reset-user-data'],
  ]) {
    await select(page, section);
    const row = page.locator('#setting-' + id);
    for (const width of [320, 360, 390, 430]) {
      await page.setViewportSize({ width, height: 700 });
      const result = await row.evaluate((row) => {
        const p = row.querySelector('p')!;
        const range = document.createRange();
        range.selectNodeContents(p);
        const lines = [...range.getClientRects()];
        const text = p.getBoundingClientRect();
        const control = row.children[1].getBoundingClientRect();
        return {
          gap: control.left - text.right,
          unused: lines.length > 1 ? text.right - lines[0].right : 0,
          overflow: row.scrollWidth - row.clientWidth,
        };
      });
      expect(result.gap).toBeGreaterThanOrEqual(8);
      expect(result.gap).toBeLessThanOrEqual(14);
      expect(result.unused).toBeLessThan(28);
      expect(result.overflow).toBeLessThanOrEqual(1);
    }
    await back(page);
  }
});

test('about uses the cached developer avatar and keeps both labeled links on the right', async ({
  page,
}) => {
  await start(page);
  await button(page, '设置').tap();
  await select(page, 'about');
  const developer = page.locator('.about-developer');
  await expect(page.locator('html')).toHaveAttribute('data-avatar-refresh', 'true');
  const image = developer.locator('.about-avatar img');
  await expect(image).toBeVisible();
  await expect(image).toHaveJSProperty('naturalWidth', 1);
  for (const width of [320, 390, 720]) {
    await page.setViewportSize({ width, height: 680 });
    const name = (await developer.locator('strong').boundingBox())!;
    for (const label of ['GitHub', '作者网站']) {
      const link = button(page, label);
      await expect(link).toHaveText('');
      const box = (await link.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.x).toBeGreaterThan(name.x + name.width);
      expect(box.y + box.height / 2).toBeCloseTo(name.y + name.height / 2, 0);
    }
  }
  await button(page, 'GitHub').tap();
  await expect(page.locator('html')).toHaveAttribute(
    'data-external-url',
    'https://github.com/mozhi-t',
  );
  await button(page, '作者网站').tap();
  await expect(page.locator('html')).toHaveAttribute(
    'data-external-url',
    'http://blog.mozhix.top/',
  );
});

test('mobile settings search routes to the split sections including nested developer options', async ({
  page,
}) => {
  await start(page);
  await button(page, '设置').tap();
  for (const [query, title, anchor] of [
    ['左滑', '快捷手势', 'gesture-left'],
    ['外接键盘 · 搜索与命令', '快捷手势', 'shortcut-search'],
    ['移除主页', '首页与导航', 'remove-home'],
    ['自动检查插件更新', '插件管理', 'plugin-update-check'],
    ['更新检查源', '软件更新', 'update-source'],
    ['主题色', '外观', 'accent-color'],
    ['开发者模式', '开发者选项', 'developer'],
    ['预览开屏动画', '开发者选项', 'startup-preview'],
    ['插件系统', '开发者选项', 'plugin-system'],
  ]) {
    await page.getByRole('searchbox', { name: '搜索设置' }).fill(query);
    const matches = page.getByRole('navigation', { name: '设置搜索结果' });
    await matches.getByRole('button').filter({ hasText: title }).first().tap();
    await expect(page.getByRole('heading', { name: title, level: 1, exact: true })).toBeVisible();
    await expect(page.locator('#setting-' + anchor)).toHaveAttribute('data-search-hit', '');
    await expect(page.locator('#setting-' + anchor)).toBeInViewport();
    await back(page);
    if (title === '开发者选项') await back(page);
  }
});

// Sample the paused timeline, so a slow test machine can't hide a jump in the easing curve.
async function expectGradualTravel(element: Locator) {
  const steps = await element.evaluate((node) => {
    const animation = node.getAnimations()[0]!;
    const time = animation.currentTime;
    const duration = Number(animation.effect!.getComputedTiming().duration);
    const x = Array.from({ length: 11 }, (_, i) => {
      // Stay just short of the end so the route's finish handler doesn't unmount the old page.
      animation.currentTime = duration * Math.min(i / 10, 0.999);
      return node.getBoundingClientRect().x;
    });
    animation.currentTime = time;
    return x.slice(1).map((value, i) => (value - x[i]!) / (x[10]! - x[0]!));
  });
  expect(Math.min(...steps)).toBeGreaterThanOrEqual(0);
  // A tenth of the duration should never cover a third of the distance.
  expect(Math.max(...steps)).toBeLessThan(0.3);
}

test.describe('Android settings navigation motion', () => {
  test.use({ reducedMotion: 'no-preference' });

  test('About moves the mark up and the unclipped two-line name down on each visit', async ({
    page,
  }) => {
    await start(page);
    await button(page, '设置').tap();
    for (const [width, height] of [
      [390, 844],
      [740, 320],
    ]) {
      await page.setViewportSize({ width, height });
      await select(page, 'about');
      await idle(page);
      await expectAboutEntrance(page, 'vertical');
      await expect(page.locator('.about-name-window')).toHaveCSS('overflow-y', 'visible');
      const brand = page.locator('.about-lockup');
      const logo = await brand.locator('.about-mark').boundingBox();
      const name = await brand.locator('.about-name').boundingBox();
      expect(logo!.y + logo!.height).toBeLessThan(name!.y);
      await back(page);
      await idle(page);
      await expect(brand).toHaveCount(0);
    }
  });

  test('opening and returning slide the entire page with a shared edge, including a reversal', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 505 });
    await start(page);
    await button(page, '设置').tap();
    await page.locator('.mobile-route[data-active=true]').evaluate(async (el) => {
      await Promise.allSettled(el.getAnimations().map((a) => a.finished));
    });
    const list = page.locator('.settings-directory');
    await list.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    const before = await list.evaluate((el) => el.scrollTop);
    expect(before).toBeGreaterThan(50);
    await page.evaluate(() => {
      // Sample the actual WAAPI animation by timeline position, independent of the machine's FPS.
      const original = Element.prototype.animate;
      Element.prototype.animate = function (frames, opts) {
        const animation = original.call(this, frames, opts);
        if (this.classList.contains('settings-track')) animation.pause();
        return animation;
      };
    });
    await select(page, 'about');
    const track = page.locator('.settings-track');
    await expect(track).toHaveAttribute('data-depth', '1');
    const seek = async (progress: number) =>
      track.evaluate((el, progress) => {
        const a = el.getAnimations()[0]!;
        a.currentTime = Number(a.effect!.getComputedTiming().duration) * progress;
        const x = (selector: string) => el.querySelector(selector)!.getBoundingClientRect().left;
        const directory = el.querySelector('.settings-directory')!.getBoundingClientRect();
        return {
          list: directory.left,
          edge: directory.right,
          detail: x('.settings-detail'),
          title: x('.settings-heading'),
          content: x('.settings-panel'),
        };
      }, progress);
    const initial = await seek(0);
    const mid = await seek(0.25);
    await expectGradualTravel(track);
    expect(initial.list).toBeCloseTo(0, 0);
    expect(mid.list).toBeLessThan(-10);
    expect(mid.list).toBeGreaterThan(-350);
    expect(mid.detail).toBeCloseTo(mid.edge, 1);
    expect(mid.title - initial.title).toBeCloseTo(mid.list, 1);
    expect(mid.content - initial.content).toBeCloseTo(mid.list, 1);
    await expect(list).toHaveAttribute('inert', '');
    await back(page);
    await expect(track).toHaveAttribute('data-depth', '0');
    const reverse = await seek(0);
    expect(reverse.list).toBeCloseTo(mid.list, 0);
    const halfwayBack = await seek(0.25);
    expect(halfwayBack.list).toBeGreaterThan(reverse.list);
    expect(halfwayBack.detail).toBeCloseTo(halfwayBack.edge, 1);
    await track.evaluate((el) => el.getAnimations()[0]!.finish());
    await idle(page);
    await expect(page.locator('.settings-detail')).toHaveCount(0);
    expect(await list.evaluate((el) => el.scrollTop)).toBe(before);
    await select(page, 'about');
    await track.evaluate((el) => el.getAnimations()[0]!.finish());
    await idle(page);
    await expect(track).toHaveCSS('transform', 'none');
    await expect(page.locator('.settings-detail')).toHaveCSS('grid-column-start', '1');
    await button(page, '返回设置').tap();
    const backward = await seek(0.25);
    expect(backward.list).toBeLessThan(0);
    expect(backward.detail).toBeGreaterThan(0);
    await track.evaluate((el) => el.getAnimations()[0]!.finish());
    await idle(page);
    expect(await list.evaluate((el) => el.scrollTop)).toBe(before);
  });

  test('one dock indicator moves continuously through tabs and can reverse mid-flight', async ({
    page,
  }) => {
    await start(page);
    const pill = page.locator('.mobile-dock-indicator');
    await pill.evaluate((node) =>
      node.addEventListener('transitionrun', () => {
        node.getAnimations().forEach((a) => a.pause());
      }),
    );
    const x = async () => (await pill.boundingBox())!.x;
    const home = await x();
    const dest = (await button(page, '设置').boundingBox())!.x;
    const sample = async (progress: number) => {
      await expect
        .poll(() => pill.evaluate((el) => el.getAnimations()[0]?.playState))
        .toBe('paused');
      await pill.evaluate((el, t) => {
        const a = el.getAnimations()[0]!;
        a.currentTime = Number(a.effect!.getComputedTiming().duration) * t;
      }, progress);
      return x();
    };
    await button(page, '设置').tap();
    const first = await sample(0.45);
    await expectGradualTravel(pill);
    expect(first).toBeGreaterThan(home + 5);
    expect(first).toBeLessThan(dest - 5);
    await button(page, '主页').tap();
    const returned = await sample(0);
    expect(returned).toBeCloseTo(first, 0);
    await pill.evaluate((el) => el.getAnimations()[0]!.finish());
    await expect.poll(x).toBeCloseTo(home, 0);
    await button(page, '应用').tap();
    await sample(0.5);
    await pill.evaluate((el) => el.getAnimations()[0]!.finish());
    const current = page.locator('.mobile-dock [aria-current=page]');
    const center = (box: { x: number; width: number }) => box.x + box.width / 2;
    // The pressed button scales about its center before it returns to full width.
    expect(center((await pill.boundingBox())!)).toBeCloseTo(
      center((await current.boundingBox())!),
      0,
    );
    await expect.poll(async () => (await current.boundingBox())!.x).toBeCloseTo(await x(), 0);
    await expect(pill).toHaveCount(1);
  });

  test('the app motion preference cancels both slides without changing navigation', async ({
    page,
  }) => {
    await start(page);
    await button(page, '设置').tap();
    await select(page, 'appearance');
    await idle(page);
    await page.locator('#setting-reduce-motion [data-slot=switch-control]').tap();
    await expect(page.locator('.mobile-dock')).toHaveAttribute('data-reduced', 'true');
    await back(page);
    await select(page, 'about');
    await idle(page);
    expect(
      await page.locator('.settings-track').evaluate((node) => node.getAnimations().length),
    ).toBe(0);
    await expect(page.locator('.about-hero')).toHaveAttribute('data-motion', 'reduced');
    await expect(page.locator('.about-name')).toHaveCSS('animation-name', 'none');
    await expect(page.locator('.about-version')).toHaveCSS('opacity', '1');
    await button(page, '主页').tap();
    await expect(page.locator('.mobile-dock-indicator')).toHaveCSS('transition-duration', '0s');
    await expect(button(page, '主页')).toHaveAttribute('aria-current', 'page');
  });
});

test('the mobile shortcut recorder saves, resolves conflicts and resets without a platform hotkey', async ({
  page,
}) => {
  await start(page);
  await button(page, '设置').tap();
  await select(page, 'shortcuts');
  await button(page, '配置外接键盘').tap();
  const trigger = page.locator('#setting-shortcut-search .shortcut-button');
  await expect(trigger).toContainText('Shift + F');
  await trigger.tap();
  await page.keyboard.press('Control+Alt+s');
  await expect(page.locator('#shortcut-status-search')).toContainText('已用于「打开设置」');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.keyboard.press('Control+k');
  await expect(trigger).toHaveText('Ctrl / ⌘ + K');
  await expect(page.locator('html')).toHaveAttribute(
    'data-preferences',
    /"ui.mobileShortcuts":\{"search":"CommandOrControl\+K"/,
  );
  await page.keyboard.press('Control+k');
  const query = page.getByRole('searchbox', { name: '搜索内容与命令' });
  await expect(query).toBeVisible();
  await query.fill('阅读');
  await page.keyboard.press('Control+Alt+s');
  await expect(query).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.keyboard.press('Control+Alt+s');
  await select(page, 'shortcuts');
  await button(page, '配置外接键盘').tap();
  await expect(trigger).toHaveText('Ctrl / ⌘ + K');
  await button(page, '重置搜索与命令快捷键').tap();
  await expect(trigger).toContainText('Shift + F');
  await page.keyboard.press('Control+w');
  await expect(button(page, '通用')).toBeVisible();
  await page.keyboard.press('Control+Shift+t');
  await button(page, '配置外接键盘').tap();
  await expect(trigger).toBeVisible();
  await page.keyboard.press('Control+Alt+a');
  await expect(button(page, '编辑主页')).toBeVisible();
  await page.keyboard.press('Control+Alt+d');
  await expect(page.getByRole('dialog', { name: '通知中心' })).toBeVisible();
});

test('navigation visibility and order apply to the dock without breaking search or plugin routes', async ({
  page,
}) => {
  await start(page, 'links');
  const root = page.locator('html');
  await button(page, '设置').tap();
  await select(page, 'home-navigation');
  await button(page, '上移关联笔记').tap();
  await expect(page.locator('#setting-order .setting-row strong')).toHaveText(['关联笔记', '阅读']);
  await expect(root).toHaveAttribute(
    'data-preferences',
    /"ui.mobileOrder":\["org.example.linked\/reader","org.example.test\/reader"\]/,
  );
  await page
    .locator('#setting-navigation .setting-row')
    .filter({ hasText: '显示阅读' })
    .locator('[data-slot=switch-control]')
    .tap();
  await expect(root).toHaveAttribute(
    'data-preferences',
    /"hiddenNavigation":\["org.example.test\/reader"\]/,
  );
  await button(page, '应用').tap();
  const app = button(page, '应用，关联笔记');
  await expect(app).toHaveAttribute('aria-current', 'page');
  await app.tap();
  const menu = page.getByRole('dialog', { name: '切换应用' });
  await expect(menu).toBeVisible();
  await expect(menu).not.toContainText('阅读');
  await page.keyboard.press('Escape');
  await button(page, '主页').tap();
  await button(page, '全局搜索').tap();
  await page.getByRole('dialog').getByRole('button', { name: '阅读', exact: true }).tap();
  await expect(root).toHaveAttribute('data-routes', /org.example.test/);
  await expect(button(page, '应用，阅读')).toHaveAttribute('aria-current', 'page');
  await button(page, '设置').tap();
  await select(page, 'home-navigation');
  await page
    .locator('#setting-navigation .setting-row')
    .filter({ hasText: '显示关联笔记' })
    .locator('[data-slot=switch-control]')
    .tap();
  await button(page, '应用').tap();
  await expect(page.getByText(/所有应用入口均已隐藏/)).toBeVisible();
  await button(page, '首页与导航').tap();
  await expect(page.locator('#setting-navigation')).toBeVisible();
});
