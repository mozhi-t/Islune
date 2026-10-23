import assert from 'node:assert/strict';

async function completeOnboarding() {
  await browser.waitUntil(
    async () => (await $('h1').isDisplayed()) || (await $('[role="dialog"]').isDisplayed()),
    { timeout: 30000 },
  );
  const completed = await browser.executeAsync((done) =>
    window.__TAURI_INTERNALS__
      .invoke('setting_get', { key: 'onboarding.completed' })
      .then(done, (error) => done({ error: String(error) })),
  );
  assert.equal(
    typeof completed === 'object' && !!completed?.error,
    false,
    'The real native settings request must succeed',
  );
  if (!completed) {
    await $('//div[@role="dialog"]//*[contains(text(),"欢迎来到")]').waitForDisplayed();
    await $('//div[@role="dialog"]//button[normalize-space(.)="继续"]').click();
    await $('//div[@role="dialog"]//button[normalize-space(.)="继续"]').click();
    await $('//div[@role="dialog"]//button[normalize-space(.)="进入主页"]').click();
    await $('[role="dialog"]').waitForDisplayed({ reverse: true });
  }
}
async function navigate(path) {
  const link = await $(`nav a[href="${path}"]`);
  await link.waitForClickable();
  await link.click();
}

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
    const card = '//article[contains(@class,"plugin-card")][.//h2[contains(. ,"碎片想法")]]';
    await $(`${card}//button[contains(. ,"停用")]`).click();
    await $('nav a[href="/ideas"]').waitForExist({ reverse: true });
    await $(`${card}//button[contains(. ,"启用")]`).click();
    await navigate('/ideas');
    await $(
      `//article[contains(@class,"idea-card")]//p[normalize-space(.)="${marker}"]`,
    ).waitForDisplayed();
  });
});
