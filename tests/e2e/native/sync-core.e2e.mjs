import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { completeOnboarding, invoke, invokeResult, navigate } from './helpers.mjs';

describe('Islune Sync Core desktop commands', () => {
  before(async () => {
    await completeOnboarding();
    const info = await invoke('data_info');
    const runtime = await realpath(resolve('.test-runtime'));
    const data = await realpath(info.dataDirectory);
    assert.equal(resolve(data, '..'), runtime);
    assert.match(data.slice(runtime.length + 1), /^native-[^\\/]+$/);
  });

  it('exports a grouped root key and accepts it through the native importer', async () => {
    // Keep actual key material inside this disposable WebView, including on failure.
    const result = await browser.execute(async () => {
      const host = window.__TAURI_INTERNALS__;
      const original = await host.invoke('sync_status');
      const text = await host.invoke('recovery_export', { passphrase: null });
      const json = JSON.parse(
        await host.invoke('recovery_export', { passphrase: null, asJson: true }),
      );
      const status = await host.invoke('recovery_import', {
        recoveryKey: text.toLowerCase(),
        passphrase: null,
      });
      return {
        grouped: /^ISLUNE-RK1-[A-Z2-7]{5}(-[A-Z2-7]{5}){17}$/.test(text),
        matches: status.config.vaultId === original.config.vaultId,
        legacy: json.format === 'islune-recovery-v1' && json.vault_id === original.config.vaultId,
        enabled: status.config.cloudKeyBackupEnabled,
        protected: status.keyProtection.passphraseSet,
        backedUp: status.keyProtection.backedUp,
      };
    });
    assert.deepEqual(result, {
      grouped: true,
      matches: true,
      legacy: true,
      enabled: true,
      protected: false,
      backedUp: false,
    });
  });

  it('manages a local passphrase through the backup link and privacy controls', async () => {
    await navigate('/settings');
    await $('button=同步与备份').click();
    const backupSwitch = () => $('#setting-cloud-key-backup input');
    const shortcut = () => $('#setting-cloud-key-backup a');
    await shortcut().waitForDisplayed();
    assert.equal(await backupSwitch().isEnabled(), false);
    await shortcut().click();
    const press = async (label) => {
      const button = $('button=' + label);
      await button.waitForClickable();
      await button.click();
    };
    const fill = async (...values) => {
      const selector = '[role="dialog"] input[type="password"]';
      await browser.waitUntil(async () => (await $$(selector)).length === values.length);
      for (const [index, value] of values.entries()) {
        const fields = await $$(selector);
        await fields[index].waitForEnabled();
        await fields[index].setValue(value);
      }
    };
    const initial = randomUUID();
    const replacement = randomUUID();
    await press('设置口令');
    await fill(initial, initial);
    await press('保存保护口令');
    await press('修改口令');
    assert.equal(await $('button=删除口令').isExisting(), false);
    await fill(initial);
    await press('验证口令');
    await fill(replacement, replacement);
    await press('保存新口令');
    await $('[role="dialog"]').waitForExist({ reverse: true });
    assert.equal((await invokeResult('recovery_unlock', { passphrase: initial })).ok, false);
    await press('修改口令');
    await fill(replacement);
    await press('验证口令');
    await press('删除口令');
    await press('确认删除口令');
    await $('button=设置口令').waitForDisplayed();
    assert.equal((await invoke('sync_status')).keyProtection.passphraseSet, false);
    await press('同步与备份');
    await shortcut().waitForDisplayed();
    assert.equal(await backupSwitch().isEnabled(), false);
  });

  it('routes a system invitation to the running app without connecting automatically', async () => {
    const executable =
      process.env.ISLUNE_E2E_BINARY ??
      resolve('target/debug', process.platform === 'win32' ? 'islune.exe' : 'islune');
    const link = 'islune://sync/clone/v1/EXAMPLE_INVALID';
    const { dataDirectory } = await invoke('data_info');
    await promisify(execFile)(executable, [link], {
      windowsHide: true,
      timeout: 15000,
      env: { ...process.env, ISLUNE_DATA_DIR: dataDirectory },
    });
    const field = $('[role="dialog"] textarea');
    await field.waitForDisplayed();
    assert.equal(await field.getValue(), link);
    assert.equal(await $('[role="dialog"] [role="alert"]').isExisting(), false);
    assert.equal((await browser.getUrl()).includes('EXAMPLE_INVALID'), false);
    await $('button=连接源设备').click();
    await $('[role="dialog"] [role="alert"]').waitForDisplayed();
    assert.equal((await invoke('sync_status')).configured, false);
    await $('button=取消').click();
    await $('[role="dialog"]').waitForExist({ reverse: true });
  });

  it('dispatches legacy settings to S3 and keeps unverified sources offline', async () => {
    const original = await invoke('sync_status');
    assert.equal(original.configured, false);
    const { provider, cloudKeyBackupEnabled, ...legacy } = original.config;
    assert.equal(cloudKeyBackupEnabled, true);
    assert.equal(provider, 's3');
    const config = { ...legacy, endpoint: 'http://127.0.0.1:9000', bucket: 'sync-core-e2e' };
    const unknown = await invokeResult('sync_configure', {
      request: { config: { ...config, provider: 'webdav' } },
    });
    assert.equal(unknown.ok, false);
    assert.equal((await invoke('sync_status')).configured, false);

    const saved = await invoke('sync_configure', { request: { config } });
    try {
      assert.equal(saved.config.provider, 's3');
      assert.equal(saved.config.cloudKeyBackupEnabled, true);
      assert.equal(saved.config.bucket, config.bucket);
      assert.equal(saved.config.storageSourceEnabled, false);
      assert.equal(saved.storageSourceHealth.state, 'unverified');
      assert.equal((await invokeResult('sync_now')).failure.code, 'STORAGE_SOURCE_DISABLED');
      const remote = await invokeResult('backup_list', { remote: true });
      assert.equal(remote.failure.code, 'STORAGE_SOURCE_DISABLED');
      const verification = await invokeResult('storage_verify', {
        jobId: randomUUID(),
        request: { action: 'begin' },
      });
      assert.equal(verification.failure.code, 'CREDENTIALS_REQUIRED');
      const local = await invoke('backup_now');
      assert.equal(local.remoteKey, null);
      assert.ok((await invoke('backup_list')).some((entry) => entry.id === local.id));
    } finally {
      const cleared = await invoke('storage_source_delete');
      assert.equal(cleared.configured, false);
      assert.equal(cleared.config.vaultId, original.config.vaultId);
    }
  });

  // The Native action in scripts/test-sync.ps1 creates an empty loopback
  // bucket with public, disposable credentials for this run only.
  const bucket = process.env.ISLUNE_TEST_S3_BUCKET ?? '';
  if (/^islune-native-[a-f0-9]{32}$/.test(bucket)) {
    it('verifies the primary and syncs, lists and restores an encrypted cloud backup', async () => {
      const endpoint = process.env.ISLUNE_TEST_S3_ENDPOINT;
      assert.match(endpoint, /^http:\/\/127\.0\.0\.1:\d{1,5}$/);
      const initial = await invoke('sync_status');
      assert.equal(initial.configured, false);
      await invoke('sync_configure', {
        request: {
          config: { ...initial.config, provider: 's3', endpoint, bucket, pathStyle: true },
          accessKey: 'islune-test-access',
          secretKey: 'islune-test-secret-only',
        },
      });
      try {
        const result = await invoke('storage_verify', {
          jobId: randomUUID(),
          request: { action: 'begin' },
        });
        assert.equal(result.state, 'synced');
        const ready = await invoke('sync_status');
        assert.equal(ready.storageSourceHealth.state, 'healthy');
        assert.equal(ready.config.storageSourceEnabled, true);
        const passphrase = randomUUID();
        const vaultId = ready.config.vaultId;
        const paused = await invoke('recovery_set_cloud_backup', { vaultId, enabled: false });
        assert.equal(paused.config.cloudKeyBackupEnabled, false);
        const local = await invoke('recovery_set_passphrase', { passphrase });
        assert.equal(local.availableLocally, true);
        assert.equal(local.availableRemotely, false);
        assert.equal((await invoke('sync_status')).keyProtection.backedUp, false);
        assert.equal(
          (await invokeResult('recovery_unlock', { passphrase })).failure.code,
          'RECOVERY_NOT_CONFIGURED',
        );
        const resumed = await invoke('recovery_set_cloud_backup', { vaultId, enabled: true });
        assert.equal(resumed.config.cloudKeyBackupEnabled, true);
        assert.equal(resumed.keyProtection.passphraseSet, true);
        assert.equal(resumed.keyProtection.backedUp, true);
        assert.equal(resumed.config.cloudBackupEnabled, ready.config.cloudBackupEnabled);
        const published = await invoke('storage_verify', {
          jobId: randomUUID(),
          request: { action: 'setPassphrase', passphrase },
        });
        assert.equal(published.state, 'ready');
        const unlocked = await invoke('recovery_unlock', { passphrase });
        assert.equal(unlocked.config.vaultId, ready.config.vaultId);
        assert.equal((await invoke('sync_now')).issues, null);
        const backup = await invoke('backup_now');
        const remote = await invoke('backup_list', { remote: true });
        assert.equal(remote.length, 1);
        assert.equal(remote[0].id, backup.id);
        assert.equal(remote[0].path, 's3:' + backup.remoteKey);
        const verify = (phrase) =>
          invoke('recovery_verify_passphrase', { vaultId, passphrase: phrase });
        const update = (verificationId, change) =>
          invoke('recovery_update_passphrase', { verificationId, change });
        const incorrect = await invokeResult('recovery_verify_passphrase', {
          vaultId,
          passphrase: randomUUID(),
        });
        assert.equal(incorrect.failure.code, 'INVALID_PROTECTION_PASSPHRASE');
        const verified = await verify(passphrase);
        assert.equal(verified.scope, 'cloud');
        const replacement = randomUUID();
        await update(verified.verificationId, { action: 'change', passphrase: replacement });
        const replay = await invokeResult('recovery_update_passphrase', {
          verificationId: verified.verificationId,
          change: { action: 'delete' },
        });
        assert.equal(replay.failure.code, 'PASSPHRASE_VERIFICATION_REQUIRED');
        assert.equal((await invokeResult('recovery_unlock', { passphrase })).ok, false);
        assert.equal(
          (await invoke('recovery_unlock', { passphrase: replacement })).config.vaultId,
          vaultId,
        );
        const confirmation = await verify(replacement);
        await update(confirmation.verificationId, { action: 'delete' });
        const deleted = await invoke('sync_status');
        assert.deepEqual(deleted.keyProtection, { passphraseSet: false, backedUp: false });
        assert.equal(
          (await invokeResult('recovery_unlock', { passphrase: replacement })).failure.code,
          'RECOVERY_NOT_CONFIGURED',
        );
        // Data backups created before the change must remain usable without either passphrase.
        await invoke('backup_restore', { path: remote[0].path });
        assert.equal((await invoke('data_integrity')).ok, true);
      } finally {
        await invoke('storage_source_delete');
      }
    });

    it('pairs through the real private bucket and grants access only to the approved peer', async () => {
      await navigate('/');
      const endpoint = process.env.ISLUNE_TEST_S3_ENDPOINT;
      assert.match(endpoint, /^http:\/\/127\.0\.0\.1:\d{1,5}$/);
      const { config } = await invoke('sync_status');
      const jobId = randomUUID();
      await invoke('sync_configure', {
        request: {
          config: { ...config, provider: 's3', endpoint, bucket, pathStyle: true },
          accessKey: 'islune-test-access',
          secretKey: 'islune-test-secret-only',
        },
      });
      try {
        const verify = (request) => invoke('storage_verify', { jobId, request });
        const result = await verify({ action: 'begin' });
        if (result.state === 'confirmSync') {
          assert.equal(result.changesRoot, false);
          assert.equal(
            (await verify({ action: 'confirmSync', changesRoot: false, vaultId: result.vaultId }))
              .state,
            'synced',
          );
        } else assert.equal(result.state, 'synced');
        await navigate('/settings');
        await $('button=同步与备份').click();
        const start = $('#setting-sync-clone button');
        await start.waitForClickable();
        await start.click();
        await $('button*=我是源设备').waitForClickable();
        await $('button*=我是源设备').click();
        await $('[role="dialog"] .clone-qr svg').waitForDisplayed();
        // Keep the entire invitation and the verification code in the disposable WebView.
        const accepted = await browser.execute(async () => {
          const native = window.__TAURI_INTERNALS__;
          const progress = '__CHANNEL__:' + native.transformCallback(() => {});
          const link = document.querySelector('.clone-link').value;
          const id = crypto.randomUUID();
          const receive = (request, jobId = id) =>
            native.invoke('sync_clone_receive', { jobId, request, progress });
          const start = { action: 'connect', link };
          const { code, state } = await receive(start);
          window.testPeer = { code, receive, start };
          const pending = await receive({ action: 'poll' });
          return (
            link.startsWith('islune://sync/clone/v1/') &&
            state === 'waiting' &&
            pending.state === 'waiting'
          );
        });
        assert.equal(accepted, true);
        await $('.clone-code').waitForDisplayed();
        assert.equal(
          await browser.execute(
            () =>
              document.querySelector('.clone-code').textContent.replace(/\s/g, '') ===
              window.testPeer.code,
          ),
          true,
        );
        await $('button=允许连接').click();
        await $('button=取消分享').waitForEnabled();
        await $('h3*=已授权').waitForDisplayed();
        const binding = await browser.execute(async () => {
          const { receive, start } = window.testPeer;
          const { state } = await receive({ action: 'poll' });
          const second = await receive(start, crypto.randomUUID()).then(
            () => 'accepted',
            (error) => error.code,
          );
          await receive({ action: 'cancel' });
          delete window.testPeer;
          return { state, second };
        });
        assert.deepEqual(binding, { state: 'authorized', second: 'PAIRING_USED' });
        await $('button=取消分享').click();
        await $('[role="dialog"]').waitForExist({ reverse: true });
        assert.equal((await invoke('sync_now')).issues, null);
        assert.equal((await invoke('data_integrity')).ok, true);
      } finally {
        await invoke('storage_source_delete');
      }
    });
  }

  it('routes conflict queries and resolution through the same workspace', async () => {
    const conflicts = await invoke('sync_conflicts');
    assert.equal(conflicts.length, (await invoke('sync_status')).conflicts);
    const stale = await invokeResult('sync_resolve_conflict', {
      id: randomUUID(),
      useRemote: true,
    });
    assert.equal(stale.failure.code, 'CONFLICT_NOT_FOUND');
  });
});
