import assert from 'node:assert/strict';
import { realpath } from 'node:fs/promises';
import { relative } from 'node:path';
import { completeOnboarding, invoke, navigate } from './helpers.mjs';

describe('Data management storage analysis', () => {
  it('reports real directory sizes and the encrypted database page breakdown', async () => {
    await completeOnboarding();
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
    const usage = analysis.database.Ok;
    assert.ok(usage, JSON.stringify(analysis.database.Err));
    assert.equal(
      usage.tableBytes + usage.indexBytes + usage.freeBytes + usage.internalBytes,
      usage.pageSize * usage.pageCount,
    );
    assert.ok(usage.plugins.some((plugin) => plugin.id === 'official.notes' && plugin.bytes > 0));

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
