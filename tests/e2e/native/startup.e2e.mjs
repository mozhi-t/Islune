import assert from 'node:assert/strict';
import { initializeVaultIfNeeded, invoke } from './helpers.mjs';

describe('Desktop startup', () => {
  it('reopens the real vault and hands the startup window over to the workspace', async () => {
    await initializeVaultIfNeeded();
    const initial = await invoke('data_info');
    assert.match(initial.databasePath, /[\\/]\.test-runtime[\\/]native-[^\\/]+[\\/]/);
    await invoke('setting_set', { key: 'onboarding.completed', value: true });

    await browser.reloadSession();
    await initializeVaultIfNeeded();
    assert.equal(
      await browser.execute(
        () =>
          window.__ISLUNE_STARTUP__ === true &&
          sessionStorage.getItem('islune.startup.complete') === 'true',
      ),
      true,
    );
    assert.equal((await invoke('data_info')).databasePath, initial.databasePath);
    await $('.app').waitForDisplayed();
    assert.equal(await $('.startup-splash').isExisting(), false);
    assert.equal((await browser.getWindowHandles()).length, 1);
  });
});
