import assert from 'node:assert/strict';
import { invoke, waitForMain } from './helpers.mjs';

describe('Initial storage configuration', () => {
  it('hands off to the editor and advances only after first sync or explicit local use', async () => {
    await waitForMain({ addSource: true });
    assert.equal(await invoke('setting_get', { key: 'onboarding.step' }), 'add');
    await $('.storage-source-form').waitForDisplayed();
    const endpoint = process.env.ISLUNE_TEST_S3_ENDPOINT;
    const bucket = process.env.ISLUNE_TEST_S3_BUCKET ?? '';
    if (!endpoint || !/^islune-native-[a-f0-9]{32}$/.test(bucket)) {
      await $('button=取消').click();
      await $('.storage-source-form').waitForExist({ reverse: true });
      assert.equal(await $('.setup-verified').isExisting(), false);
      await $('button*=仅创建本地数据库').click();
    } else {
      assert.match(endpoint, /^http:\/\/127\.0\.0\.1:\d{1,5}$/);
      await $('.storage-source-form button[aria-haspopup="listbox"]').click();
      await $('//*[@role="option" and contains(.,"MinIO")]').click();
      const fill = async (field, value) => {
        const input = $(
          '//form[contains(@class,"storage-source-form")]//label[normalize-space(.)="' +
            field +
            '"]/following-sibling::input',
        );
        await input.waitForEnabled();
        await input.setValue(value);
      };
      await fill('存储桶（Bucket）', bucket);
      await fill('Endpoint', endpoint);
      await fill('Access Key', 'islune-test-access');
      await fill('Secret Key', 'islune-test-secret-only');
      await $('button=保存并验证配置').click();
      await $('button=完成').waitForClickable({ timeout: 30000 });
      await $('button=完成').click();
      await $('.setup-verified').waitForDisplayed();
      const status = await invoke('sync_status');
      assert.equal(status.config.storageSourceVerification.state, 'healthy');
      assert.equal(status.config.storageSourceEnabled, true);
      assert.equal(status.config.bucket, bucket);
      await $('button=下一步').click();
    }
    await $('[data-step="plugins"]').waitForDisplayed();
    assert.equal(await invoke('setting_get', { key: 'onboarding.step' }), 'plugins');
  });
});
