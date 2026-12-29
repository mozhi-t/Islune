import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import {
  assertDenied,
  completeOnboarding,
  invoke,
  invokeResult,
  navigate,
  switchToOtherWindow,
} from './helpers.mjs';
import { focusId, installFocusFixture } from './plugin-fixture.mjs';

const password = '042731';
const input = () => $('input[data-input-otp]');
const lock = () => $('button[aria-label="锁定软件"]');
const screen = () => $('.privacy-lock-screen');
const countdown = () => $('[role="timer"].privacy-lock-screen__countdown');

describe('desktop privacy password', () => {
  before(async () => {
    await completeOnboarding();
    await mkdir('test-results/native', { recursive: true });
  });

  it('sets the password with masked digits and uses it to unlock a blank workspace', async () => {
    await navigate('/settings');
    await $('button=隐私与数据安全').click();
    await $('button=设置隐私密码').click();
    await input().waitForExist();
    await browser.keys(['0', '4']);
    const slots = await browser.execute(() =>
      Array.from(document.querySelectorAll('.privacy-password-entry .input-otp__slot'))
        .slice(0, 2)
        .map((slot) => ({
          mask: getComputedStyle(slot, '::before').content,
          glyph: slot.querySelector('.input-otp__slot-value')?.textContent,
          display: getComputedStyle(slot.querySelector('.input-otp__slot-value')).display,
        })),
    );
    assert.equal(slots[0].mask, '"*"');
    assert.equal(slots[0].display, 'none');
    assert.equal(slots[1].glyph, '4');
    assert.notEqual(slots[1].display, 'none');
    await browser.execute(async () => {
      const glyph = document.querySelectorAll('.privacy-password-entry .input-otp__slot-value')[1];
      await Promise.all(glyph.getAnimations().map((animation) => animation.finished));
    });
    await browser.saveScreenshot('test-results/native/privacy-password-setup.png');
    const setupSlot = $('.privacy-password-entry .input-otp__slot:last-child');
    assert.match((await setupSlot.getCSSProperty('box-shadow')).value, /4px\s*10px/);
    await browser.execute(() => {
      const entry = document.querySelector('.privacy-password-entry');
      const observer = new MutationObserver(() => {
        const check = entry.querySelector('.privacy-password-check');
        if (!check?.querySelector('.lucide-circle-check')) return;
        document.documentElement.dataset.privacyCheckAnimation =
          getComputedStyle(check).animationName;
        observer.disconnect();
      });
      observer.observe(entry, { childList: true, subtree: true });
    });
    await browser.keys(['2', '7', '3', '1']);
    const toast = $('[data-slot="toast-title"]');
    await browser.waitUntil(async () => (await toast.getText()) === '隐私密码设置成功，请牢记密码');
    assert.match(
      await browser.execute(() => document.documentElement.dataset.privacyCheckAnimation),
      /^privacy-password-(check|fade)$/,
    );
    assert.equal(await $('[data-slot="toast-description"]').isExisting(), false);
    assert.equal(
      await browser.execute(() => {
        const title = document.querySelector('[data-slot="toast-title"]');
        const text = document.createRange();
        text.selectNodeContents(title);
        return new Set(Array.from(text.getClientRects(), (rect) => rect.y)).size;
      }),
      1,
    );
    await browser.saveScreenshot('test-results/native/privacy-password-setup-toast.png');
    assert.ok((await $('.privacy-idle-select').getSize('width')) <= 160);
    await lock().click();
    await screen().waitForDisplayed();
    await input().waitForExist();
    assert.equal(await $('.app').isExisting(), false);
    const group = $('.privacy-password-cards');
    const slot = $('.privacy-password-entry .input-otp__slot:last-child');
    assert.equal((await group.getCSSProperty('border-top-width')).value, '0px');
    assert.equal((await group.getCSSProperty('box-shadow')).value, 'none');
    assert.match((await slot.getCSSProperty('box-shadow')).value, /4px\s*10px/);
    assert.equal(
      await screen()
        .getCSSProperty('background-color')
        .then((color) => color.parsed.hex),
      '#ffffff',
    );
    assertDenied(await invokeResult('plugin_list'), 'PRIVACY_PASSWORD_LOCKED');
    await browser.saveScreenshot('test-results/native/privacy-password-locked.png');
    await browser.keys([...password]);
    await lock().waitForDisplayed();
  });

  it('requires the correct password when installing a plugin from the marketplace', async () => {
    await installFocusFixture();
    const toggle = $('#setting-privacy-plugin-install label');
    await toggle.click();
    await browser.waitUntil(
      async () => (await invoke('privacy_password_status')).verifyPluginInstall,
    );
    await invoke('plugin_uninstall', { id: focusId, purge: false });
    const main = await browser.getWindowHandle();
    await invoke('plugin_market_open');
    await switchToOtherWindow(
      main,
      () => window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label === 'marketplace',
    );
    assertDenied(
      await invokeResult('plugin_catalog_restore', { id: focusId }),
      'PRIVACY_PASSWORD_REQUIRED',
    );
    const install = await $(
      '//li[.//*[normalize-space(.)="专注计时器"]]//button[normalize-space(.)="离线重装"]',
    );
    await install.waitForClickable();
    await install.click();
    await input().waitForExist();
    const pluginSlot = $('.privacy-password-entry .input-otp__slot:last-child');
    assert.match((await pluginSlot.getCSSProperty('box-shadow')).value, /4px\s*10px/);
    await browser.keys([...'111111']);
    await $('.privacy-password-feedback=隐私密码错误，请重试。').waitForDisplayed();
    await browser.waitUntil(async () => (await input().getValue()) === '');
    await browser.keys([...password]);
    await browser.waitUntil(async () =>
      (await invoke('plugin_list')).some((plugin) => plugin.id === focusId),
    );
    await input().waitForExist({ reverse: true });
    await browser.closeWindow();
    await browser.switchToWindow(main);
  });

  it('locks the running workspace after one minute without input', async () => {
    await $('#setting-privacy-idle-lock button').click();
    await $('//*[@role="option" and normalize-space(.)="1 分钟"]').click();
    await browser.waitUntil(
      async () => (await invoke('privacy_password_status')).idleMinutes === 1,
    );
    await browser.waitUntil(async () => (await invoke('privacy_password_status')).locked, {
      timeout: 75000,
    });
    await screen().waitForDisplayed();
    await browser.keys([...password]);
    await lock().waitForDisplayed();
    await invoke('privacy_password_configure', {
      protection: { idleMinutes: null, verifyPluginInstall: true, requireOnStartup: false },
    });
  });

  it('restarts an unfinished penalty after closing and reopening the desktop process', async () => {
    await lock().click();
    await input().waitForExist();
    for (let attempt = 1; attempt <= 8; attempt++) {
      const { status, accepted } = await invoke('privacy_password_unlock', { password: '111111' });
      assert.equal(accepted, false);
      assert.equal(status.retrySeconds, 0);
      assert.equal(status.attemptsRemaining, attempt >= 4 ? 9 - attempt : null);
    }
    await browser.keys([...'111111']);
    await countdown().waitForDisplayed();
    assert.equal(await input().isExisting(), false);
    await browser.waitUntil(
      async () => (await invoke('privacy_password_status')).retrySeconds <= 26,
    );

    await browser.reloadSession();
    await countdown().waitForDisplayed();
    assert.match(await countdown().getText(), /等待 (29|30) 秒/);
    assert.equal(await input().isExisting(), false);
    assert.equal((await invoke('privacy_password_unlock', { password })).accepted, false);
    await browser.saveScreenshot('test-results/native/privacy-password-countdown.png');
    await input().waitForExist({ timeout: 35000 });
    await browser.keys([...password]);
    await lock().waitForDisplayed();
  });

  it('runs a five-second penalty when the developer preview is enabled', async () => {
    await navigate('/settings');
    await $('button=关于').click();
    await $('button[aria-label="进入开发者选项"]').click();
    await $('#setting-developer-mode input').waitForEnabled();
    assert.equal(await $('#setting-preview-transitions input').isEnabled(), false);
    await $('#setting-developer-mode label').click();
    await $('#setting-preview-transitions input').waitForEnabled();
    await $('#setting-preview-transitions label').click();
    await browser.waitUntil(
      async () =>
        (await invoke('setting_get', { key: 'ui.developer.previewTransitions' })) === true,
    );
    await lock().click();
    await input().waitForExist();
    for (let attempt = 1; attempt <= 8; attempt++) {
      const { status, penaltySeconds } = await invoke('privacy_password_unlock', {
        password: '111111',
      });
      assert.equal(status.retrySeconds, 0);
      assert.equal(penaltySeconds, 5);
    }
    await browser.keys([...'111111']);
    await countdown().waitForDisplayed();
    assert.match(await countdown().getText(), /等待 [45] 秒$/);
    assert.equal((await countdown().getCSSProperty('font-size')).value, '24px');
    assert.equal(
      await $('#privacy-restart-note').getText(),
      '倒计时期间退出软件，重新打开后将从头计时',
    );
    assert.equal(await input().isExisting(), false);
    await browser.saveScreenshot('test-results/native/privacy-password-preview-countdown.png');
    await input().waitForExist({ timeout: 6500 });
    await browser.keys([...password]);
    await lock().waitForDisplayed();
  });

  it('saves a custom idle timeout and checks the password on the next launch', async () => {
    await $('button=隐私与数据安全').click();
    await $('#setting-privacy-startup-lock label').click();
    await browser.waitUntil(async () => (await invoke('privacy_password_status')).requireOnStartup);
    const idle = $('#setting-privacy-idle-lock button');
    await idle.click();
    await $('//*[@role="option" and normalize-space(.)="自定义…"]').click();
    const minutes = $('[role="dialog"] input[data-slot="number-field-input"]');
    await minutes.setValue('90');
    await browser.saveScreenshot('test-results/native/privacy-password-custom-idle.png');
    await $('button=保存').click();
    await browser.waitUntil(async () => (await idle.getText()) === '90 分钟');
    const current = await invoke('privacy_password_status');
    assert.equal(current.idleMinutes, 90);
    assert.equal(current.requireOnStartup, true);
    assert.equal(current.locked, false);

    await browser.reloadSession();
    await input().waitForExist();
    await $('.startup-splash').waitForExist({ reverse: true });
    assert.equal(await $('.app').isExisting(), false);
    assertDenied(await invokeResult('plugin_list'), 'PRIVACY_PASSWORD_LOCKED');
    const restarted = await invoke('privacy_password_status');
    assert.equal(restarted.idleMinutes, 90);
    assert.equal(restarted.requireOnStartup, true);
    await browser.keys([...password]);
    await lock().waitForDisplayed();

    await navigate('/settings');
  });

  it('requires password verification to turn protection off', async () => {
    await $('button=隐私与数据安全').click();
    const disable = $('button[aria-label="关闭隐私密码"]');
    await browser.waitUntil(async () => (await disable.getText()) === '关闭');
    await disable.click();
    await input().waitForExist();
    const disableSlot = $('.privacy-password-entry .input-otp__slot:last-child');
    assert.match((await disableSlot.getCSSProperty('box-shadow')).value, /4px\s*10px/);
    await browser.keys([...'111111']);
    await $('.privacy-password-feedback=隐私密码错误，请重试。').waitForDisplayed();
    assert.equal((await invoke('privacy_password_status')).enabled, true);
    await browser.waitUntil(async () => (await input().getValue()) === '');
    await browser.keys([...password]);
    await $('button=设置隐私密码').waitForDisplayed();
    await lock().waitForExist({ reverse: true });
    const status = await invoke('privacy_password_status');
    assert.equal(status.enabled, false);
    assert.equal(status.verifyPluginInstall, false);
    assert.equal(status.requireOnStartup, false);
    assert.equal(status.idleMinutes, null);
    assert.equal(await $('#setting-privacy-idle-lock button').isEnabled(), false);
  });
});
