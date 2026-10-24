import assert from 'node:assert/strict';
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
    await navigate('/ideas');
    await $('textarea[aria-label="想法内容"]').setValue(marker);
    await $('//button[contains(. ,"收集想法")]').click();
    await $(
      `//article[contains(@class,"idea-card")]//p[normalize-space(.)="${marker}"]`,
    ).waitForDisplayed();
  });
  it('restarts the application and reads the same SQLite record', async () => {
    await browser.reloadSession();
    await completeOnboarding();
    await navigate('/ideas');
    await $(
      `//article[contains(@class,"idea-card")]//p[normalize-space(.)="${marker}"]`,
    ).waitForDisplayed();
  });
  it('disables and re-enables a plugin without losing its data', async () => {
    await navigate('/plugins');
    const toggle = () => $('[role="switch"][aria-label="启用碎片想法"]');
    assert.equal(await toggle().isSelected(), true);
    await toggle().click();
    await $('nav a[href="/ideas"]').waitForExist({ reverse: true });
    assert.equal(await toggle().isSelected(), false);
    await toggle().click();
    await navigate('/ideas');
    await $(
      `//article[contains(@class,"idea-card")]//p[normalize-space(.)="${marker}"]`,
    ).waitForDisplayed();
  });
});
