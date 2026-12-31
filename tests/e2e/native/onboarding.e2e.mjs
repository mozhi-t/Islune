import assert from 'node:assert/strict';
import {
  assertDenied,
  enterOnboardingTour,
  invoke,
  invokeResult,
  switchToOtherWindow,
  waitForMain,
} from './helpers.mjs';

describe('First launch setup', () => {
  it('persists setup across windows, starts the tour once and leaves later launches alone', async () => {
    await waitForMain();
    const setting = (key) => invoke('setting_get', { key });
    assert.equal(await setting('onboarding.completed'), false);
    assert.equal(await setting('onboarding.step'), 'plugins');
    assert.equal((await setting('ui.preferences')).theme, 'system');
    assert.equal((await setting('general.preferences')).closeMode, 'ask');
    assert.equal((await invoke('sync_status')).configured, false);
    const initial = await invoke('data_info');
    assert.equal(initial.pluginCount, 0);
    await $('button=上一步').click();
    await $('h1=把数据存在哪里？').waitForDisplayed();
    assert.equal(await setting('onboarding.step'), 'storage');
    await $('button=上一步').click();
    await $('h1=关闭窗口时').waitForDisplayed();
    await $('button=上一步').click();
    await $('h1=选择外观').waitForDisplayed();
    await $('//*[@role="tab" and normalize-space(.)="深色"]').click();
    await $('.setup-next').click();
    await $('//*[@role="tab" and normalize-space(.)="直接退出"]').click();
    await $('.setup-next').click();
    await $('h1=把数据存在哪里？').waitForDisplayed();
    assert.equal((await setting('ui.preferences')).theme, 'dark');
    assert.equal((await setting('general.preferences')).closeMode, 'exit');
    await browser.reloadSession();
    await waitForMain();
    await $('button*=仅创建本地数据库').waitForClickable();
    assert.equal(await $('html').getAttribute('data-theme'), 'dark');
    await $('button*=仅创建本地数据库').click();
    assert.equal((await invoke('data_info')).databasePath, initial.databasePath);
    // Opt in to a live catalog download only in this isolated, empty test vault.
    const install = process.env.ISLUNE_TEST_ONBOARDING_INSTALL === '1';
    await $('[data-step="plugins"]').waitForDisplayed({ timeout: 30000 });
    await $('.setup-next').waitForClickable({ timeout: 30000 });
    assert.doesNotMatch(await $('.setup-options').getText(), /数据格式不正确/);
    if (await $('.setup-retry').isExisting()) {
      assert.equal(await $('h1').getText(), '安装官方插件');
      assert.equal(await $('.setup-next').getText(), '稍后安装');
    }
    if (install) {
      const options = await $$('.setup-list .islune-checkbox');
      assert.ok(options.length > 0, await $('.setup-options').getText());
      await options[0].click();
      await $('button=下一步').click();
      await $('button=进入 Islune').waitForClickable({ timeout: 60000 });
      assert.equal((await invoke('plugin_list')).length, 1);
    }
    assert.equal(await enterOnboardingTour(), true);
    const board = await invoke('dashboard_load');
    const hit = async (selector) => {
      const target = $(selector);
      await target.waitForClickable();
      // The coach remains clickable throughout its transition to the next anchor.
      await target.waitForStable();
      await target.click();
    };
    await hit('button=下一步');
    await hit('button[aria-label="编辑主页"]');
    await $('h2=认识编辑工具').waitForDisplayed();
    // The coach follows the toolbar's spring even when its button is clickable.
    await $('[data-action-phase="open"] [data-tour="add-widget"]').waitForDisplayed();
    await hit('button=下一步');
    await $('h2=添加一个小组件').waitForDisplayed();
    await hit('[data-tour="add-widget"]');
    await $('h3=选择组件来源').waitForDisplayed();
    await $('.tour-panel-frame').waitForDisplayed();
    // A live plugin may be the default tab when the optional installation ran.
    if (install) await hit('//*[@role="tab" and normalize-space(.)="系统组件"]');
    // Click the visible card. Its full-size button is transparent until keyboard focus.
    await hit('.widget-gallery .example:has(.example-card[data-id="clock"])');
    const widget = '[data-tour="practice-widget"]';
    await $('h2=试试右键菜单').waitForDisplayed();
    await $(widget).click({ button: 'right' });
    await hit('[data-tour="replace-widget"]');
    await hit('.widget-gallery .example:has(.example-card[data-id="compact-clock"])');
    await $('h2=移除这个小组件').waitForDisplayed();
    assert.equal(await $(widget).getAttribute('data-id'), 'compact-clock');
    await $(widget).click({ button: 'right' });
    await hit('[data-tour="remove-widget"]');
    await $('h2=收起编辑工具').waitForDisplayed();
    await hit('button[aria-label="收起主页操作"]');
    await hit('button=下一步');
    await hit('[data-tour="search"]');
    await $('h3=试着搜索').waitForDisplayed();
    await $('.command-header input').setValue('设置');
    await $('h3=查看搜索结果').waitForDisplayed();
    await hit('.command-palette .dialog-close');
    await hit('[data-tour="notifications"]');
    await $('h3=按状态筛选通知').waitForDisplayed();
    await hit('.notice-tabs [role="tab"][aria-label="未读"]');
    await $('h3=查看未读通知').waitForDisplayed();
    await hit('.tour-hint-controls button:last-child');
    await $('h3=返回主窗口').waitForDisplayed();
    await hit('.notification-center .dialog-close');
    await $('h2=打开设置').waitForDisplayed();
    assert.equal(await $('.settings-page').isExisting(), false);
    await hit('.sidebar-bottom a[href="/settings"]');
    await $('h2=快速找到设置项').waitForDisplayed();
    await $('.settings-search-bar input').setValue('备份');
    await hit('.settings-search-show-all');
    await $('h2=查看搜索结果').waitForDisplayed();
    await hit('//button[.//strong[normalize-space(.)="恢复备份"]]');
    await $('h2=找到了').waitForDisplayed();
    await $('#setting-restore-backup').waitForDisplayed();
    for (const [section, row] of [
      ['plugins', 'plugin-market'],
      ['sync', 'sync-clone'],
      ['privacy', 'export-recovery-key'],
      ['shortcuts', 'shortcut-search'],
    ]) {
      await hit('button=下一步');
      const tab = '[data-tour-section="' + section + '"]';
      await $(tab).waitForDisplayed();
      assert.notEqual(await $(tab).getAttribute('aria-current'), 'page');
      await hit(tab);
      await $('#setting-' + row).waitForDisplayed();
      assert.equal(await $(tab).getAttribute('aria-current'), 'page');
      if (section === 'plugins') {
        const main = await browser.getWindowHandle();
        await hit('#setting-plugin-market button');
        await switchToOtherWindow(
          main,
          () => window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label === 'marketplace',
        );
        try {
          await $('h2=选择插件来源').waitForDisplayed();
          await hit('button=下一步');
          await $('h2=获取官方插件').waitForDisplayed();
          await hit('button=下一步');
          await $('h2=快速找到插件').waitForDisplayed();
          await hit('button=完成');
          await $('.tour-overlay').waitForExist({ reverse: true });
          await browser.closeWindow();
        } finally {
          await browser.switchToWindow(main);
        }
        await $('h2=添加更多工具').waitForDisplayed();
      }
    }
    await hit('button=下一步');
    await $('h2=回到主页').waitForDisplayed();
    await hit('[data-nav-key="/"]');
    await $('h2=现在可以开始了').waitForDisplayed();
    assert.equal(await $('.tour-frame').isExisting(), false);
    await browser.waitUntil(() =>
      browser.execute(() => {
        const box = document.querySelector('.tour-panel').getBoundingClientRect();
        return (
          Math.abs(box.left + box.right - innerWidth) < 2 &&
          Math.abs(box.top + box.bottom - innerHeight) < 2
        );
      }),
    );
    await hit('button=完成');
    await $('.tour-panel').waitForExist({ reverse: true });
    assert.deepEqual(await invoke('dashboard_load'), board);
    assert.equal(await setting('onboarding.completed'), true);
    assert.equal(await setting('onboarding.step'), 'complete');
    assertDenied(
      await invokeResult('setting_set', { key: 'onboarding.completed', value: false }),
      'PERMISSION_DENIED',
    );
    assertDenied(await invokeResult('onboarding_catalog'), 'PERMISSION_DENIED');
    assertDenied(
      await invokeResult('onboarding_install_plugin', {
        id: 'official.notes',
        sha256: '',
        password: null,
      }),
      'PERMISSION_DENIED',
    );
    await browser.reloadSession();
    await waitForMain();
    await $('.app').waitForDisplayed();
    assert.equal((await invoke('data_info')).databasePath, initial.databasePath);
    assert.deepEqual(await invoke('dashboard_load'), board);
    assert.equal((await invoke('data_info')).pluginCount, install ? 1 : 0);
    assert.equal((await setting('general.preferences')).closeMode, 'exit');
    assert.equal(await $('.setup-shell, .tour-panel').isExisting(), false);
    assert.equal(await setting('onboarding.completed'), true);
  });
});
