import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { completeOnboarding, navigate } from './helpers.mjs';

describe('real desktop persistence and plugin lifecycle', () => {
  const marker = `Native persistence ${Date.now()}`;
  it('completes onboarding and writes an idea through the real desktop UI', async () => {
    await completeOnboarding();
    assert.equal(
      await $('.app-notice').isExisting(),
      false,
      'Native app must not show the browser-preview boundary',
    );
    await navigate('/fragments');
    await $('[contenteditable="true"][aria-label="碎片笔记内容"]').setValue(marker);
    await $('button[aria-label="记录笔记"]').click();
    await $(
      `//article[contains(@class,"fragment-card")]//p[normalize-space(.)="${marker}"]`,
    ).waitForDisplayed();
    const layout = await browser.execute(() => {
      const workspace = document.querySelector('.fragments-workspace');
      const composer = document.querySelector('.fragment-composer');
      const card = document.querySelector('.fragment-card');
      return {
        width: innerWidth,
        display: getComputedStyle(workspace).display,
        composerRadius: getComputedStyle(composer).borderRadius,
        cardRadius: getComputedStyle(card).borderRadius,
        composerHeight: composer.getBoundingClientRect().height,
        cardLeft: card.getBoundingClientRect().left,
        composerLeft: composer.getBoundingClientRect().left,
      };
    });
    assert.equal(layout.display, layout.width > 800 ? 'grid' : 'block');
    assert.equal(layout.composerRadius, '12px');
    assert.equal(layout.cardRadius, '12px');
    assert.ok(layout.composerHeight < 350, 'The empty composer must not fill the whole window');
    assert.ok(Math.abs(layout.cardLeft - layout.composerLeft) <= 1);
    await browser.saveScreenshot(
      fileURLToPath(
        new URL('../../../.test-runtime/fragments-native-desktop.png', import.meta.url),
      ),
    );
  });
  it('restarts the application and reads the same SQLite record', async () => {
    await browser.reloadSession();
    await completeOnboarding();
    await navigate('/fragments');
    await $(
      `//article[contains(@class,"fragment-card")]//p[normalize-space(.)="${marker}"]`,
    ).waitForDisplayed();
  });
  it('disables and re-enables a plugin without losing its data', async () => {
    await navigate('/plugins');
    const toggle = () => $('[role="switch"][aria-label="启用碎片笔记"]');
    assert.equal(await toggle().isSelected(), true);
    await $('label:has(input[aria-label="启用碎片笔记"])').click();
    await $('nav a[href="/fragments"]').waitForExist({ reverse: true });
    assert.equal(await toggle().isSelected(), false);
    await $('label:has(input[aria-label="启用碎片笔记"])').click();
    await navigate('/fragments');
    await $(
      `//article[contains(@class,"fragment-card")]//p[normalize-space(.)="${marker}"]`,
    ).waitForDisplayed();
  });
  it('shows a fresh 30-day retention countdown in the real recycle bin', async () => {
    const card = await $(
      `//article[contains(@class,"fragment-card")][.//p[normalize-space(.)="${marker}"]]`,
    );
    await card.$('button[aria-label="笔记更多操作"]').click();
    await $('//*[@role="menuitem" and normalize-space(.)="删除"]').click();
    await $('//aside[@aria-label="笔记标签"]//button[normalize-space(.)="回收站"]').click();
    const countdown = await $('.fragment-trash-countdown');
    await countdown.waitForDisplayed();
    assert.match(await countdown.getText(), /剩余 30 天/);
    assert.match(await countdown.getAttribute('title'), /将于 .* 永久删除/);
    await browser.saveScreenshot(
      fileURLToPath(new URL('../../../.test-runtime/fragments-native-trash.png', import.meta.url)),
    );
  });
});
