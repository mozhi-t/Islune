import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { completeOnboarding, invoke, invokeResult } from './helpers.mjs';

describe('Islune Sync Core desktop commands', () => {
  before(async () => {
    await completeOnboarding();
    const info = await invoke('data_info');
    const runtime = await realpath(resolve('.test-runtime'));
    const data = await realpath(info.dataDirectory);
    assert.equal(resolve(data, '..'), runtime);
    assert.match(data.slice(runtime.length + 1), /^native-[^\\/]+$/);
  });

  it('dispatches legacy settings to S3 and keeps unverified sources offline', async () => {
    const original = await invoke('sync_status');
    assert.equal(original.configured, false);
    const { provider, ...legacy } = original.config;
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
        await invoke('backup_restore', { path: remote[0].path });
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
