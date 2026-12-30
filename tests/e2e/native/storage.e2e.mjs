import assert from 'node:assert/strict';
import { realpath } from 'node:fs/promises';
import { relative } from 'node:path';
import { completeOnboarding, invoke, navigate } from './helpers.mjs';
import { focusFixture, focusId, grants, installFocusFixture } from './plugin-fixture.mjs';

describe('Data management storage analysis', () => {
  it('reports real directory sizes and the encrypted database page breakdown', async () => {
    await completeOnboarding();
    await installFocusFixture();
    const path = await focusFixture('2.0.0', {
      extraTables: [{ name: 'labels', columns: [{ name: 'title', type: 'TEXT' }] }],
      upgrade: { schemaVersion: 2, migrations: [{ to: 2, steps: [] }] },
    });
    await invoke('plugin_install', { path, permissions: grants, allowUnsigned: true });
    const snapshot = (await invoke('backup_list', { remote: false })).find(
      (item) => item.snapshotKind === 'migration',
    );
    assert.ok(snapshot && snapshot.size > 0);
    const info = await invoke('data_info');
    const analysis = await invoke('data_storage_analysis');
    assert.equal(
      analysis.categories.reduce((sum, category) => sum + category.bytes, 0),
      analysis.totalBytes,
    );
    assert.ok(analysis.totalBytes > 0);
    const files = analysis.categories.find((category) => category.id === 'database');
    const databasePath = relative(
      await realpath(info.dataDirectory),
      await realpath(info.databasePath),
    );
    assert.ok(files.entries.some((entry) => entry.path === databasePath));
    const snapshotPath = relative(
      await realpath(info.dataDirectory),
      await realpath(snapshot.path),
    );
    const backups = analysis.categories.find((category) => category.id === 'backups');
    assert.equal(
      backups.entries.find((entry) => entry.path === snapshotPath)?.bytes,
      snapshot.size,
    );
    assert.ok(!files.entries.some((entry) => entry.path === snapshotPath));
    const usage = analysis.database.Ok;
    assert.ok(usage, JSON.stringify(analysis.database.Err));
    assert.equal(
      usage.tableBytes + usage.indexBytes + usage.freeBytes + usage.internalBytes,
      usage.pageSize * usage.pageCount,
    );
    assert.ok(usage.plugins.some((plugin) => plugin.id === focusId && plugin.bytes > 0));
    await invoke('backup_delete_snapshot', { backupId: snapshot.id });
    const refreshed = await invoke('data_storage_analysis');
    assert.ok(
      !refreshed.categories.some((category) =>
        category.entries.some((entry) => entry.path === snapshotPath),
      ),
    );

    await navigate('/settings');
    await $('button=数据管理').click();
    await browser.waitUntil(
      async () => (await $$('#setting-database-usage [role="meter"]')).length === 4,
    );
    await browser.waitUntil(
      async () => (await $('#setting-data-directory p').getText()) === info.dataDirectory,
    );
  });
});
