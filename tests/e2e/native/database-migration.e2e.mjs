import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { completeOnboarding, invoke, invokeResult } from './helpers.mjs';
import { focusFixture, grants } from './plugin-fixture.mjs';

const pluginId = 'org.example.versioned';
const request = (operation, payload) =>
  invoke('database_request', { pluginId, operation, payload });
const install = (path) => ({ path, permissions: grants, allowUnsigned: true });
const one = async (table, id) => (await request('select', { table, where: { id } }))[0];
const snapshots = async () =>
  (await invoke('backup_list', { remote: false })).filter((record) => record.snapshotKind);

describe('database migrations across real package and process boundaries', () => {
  it('rolls back both files and data, retries, upgrades saved copies and survives a restart', async () => {
    await completeOnboarding();
    await invoke('setting_set', { key: 'ui.pluginPreferences', value: { allowThirdParty: true } });
    const guide = await readFile(
      new URL('../../../docs/plugin-development/migrations.md', import.meta.url),
      'utf8',
    );
    const migrationSource = [...guide.matchAll(/```ts\r?\n([\s\S]*?)```/g)].find(([, source]) =>
      source.includes('export function seed_balances()'),
    )?.[1];
    assert.ok(migrationSource, 'The published multi-table migration must be executable');
    const labels = { name: 'labels', columns: [{ name: 'label', type: 'TEXT' }] };
    const old = await focusFixture('1.0.0', {
      id: pluginId,
      extraTables: [labels, { name: 'items', columns: [{ name: 'amount', type: 'TEXT' }] }],
    });
    const current = await focusFixture('3.0.0', {
      id: pluginId,
      migrationSource,
      extraTables: [
        labels,
        {
          name: 'opening_stock',
          columns: [
            { name: 'count', type: 'INTEGER', notNull: true, default: 0 },
            { name: 'label', type: 'TEXT' },
          ],
        },
        {
          name: 'stock',
          columns: [{ name: 'count', type: 'INTEGER', notNull: true, default: 0 }],
          indexes: [{ name: 'by_count', columns: ['count'] }],
        },
      ],
      upgrade: {
        schemaVersion: 3,
        syncFrom: 1,
        migrate: 'seed_balances',
        migrations: [
          {
            to: 2,
            steps: [
              { op: 'renameTable', from: 'items', to: 'stock' },
              { op: 'renameColumn', table: 'stock', from: 'amount', to: 'count' },
            ],
          },
          {
            to: 3,
            steps: [
              {
                op: 'set',
                table: 'stock',
                column: 'count',
                value: { kind: 'column', column: 'count', cast: 'INTEGER' },
              },
              {
                op: 'set',
                table: 'stock',
                column: 'count',
                whenNull: true,
                value: { kind: 'literal', value: 0 },
              },
            ],
          },
        ],
      },
    });
    await invoke('plugin_install', install(old));
    await request('insert', { table: 'labels', values: { id: 'one', label: 'warehouse' } });
    const original = await request('insert', {
      table: 'items',
      values: { id: 'one', amount: '7' },
    });
    await request('insert', { table: 'items', values: { id: 'two', amount: 'invalid' } });
    const failed = await invokeResult('plugin_install', install(current));
    assert.equal(failed.ok, false);
    assert.equal(failed.failure.code, 'INVALID_SCHEMA');
    assert.deepEqual(await one('items', 'one'), original);
    assert.equal((await one('items', 'two')).amount, 'invalid');
    assert.equal(
      (await invoke('plugin_invoke', { id: pluginId, entrypoint: 'render', payload: null })).type,
      'Card',
    );
    await request('update', { table: 'items', where: { id: 'two' }, values: { amount: '19' } });
    const path = join(dirname(old), 'before-upgrade.islune-backup');
    await invoke('backup_export', { path });
    const before = new Set((await snapshots()).map((snapshot) => snapshot.id));
    await invoke('plugin_install', install(current));
    const snapshot = (await snapshots()).find((record) => !before.has(record.id));
    assert.equal(snapshot?.snapshotKind, 'migration');
    const upgraded = await one('stock', 'one');
    const verifyBalances = async () => {
      const entries = await request('select', {
        table: 'opening_stock',
        fields: ['id', 'count', 'label'],
        orderBy: 'id',
      });
      assert.deepEqual(entries, [
        { id: 'one', count: 7, label: 'warehouse' },
        { id: 'two', count: 19, label: null },
      ]);
    };
    await verifyBalances();
    assert.equal(upgraded.count, 7);
    assert.equal(upgraded.version, original.version);
    assert.equal((await one('stock', 'two')).count, 19);
    assert.equal((await request('insert', { table: 'stock', values: { id: 'three' } })).count, 0);
    for (const source of [snapshot.path, path]) {
      await request('update', { table: 'stock', where: { id: 'one' }, values: { count: 38 } });
      await invoke('backup_restore', { path: source });
      assert.deepEqual(await one('stock', 'one'), upgraded);
      assert.equal(await one('stock', 'three'), undefined);
      await verifyBalances();
    }
    const restored = (await snapshots()).filter((record) => record.snapshotKind === 'restore');
    assert.ok(restored.length >= 2);
    assert.equal(
      (await invokeResult('backup_delete_snapshot', { backupId: snapshot.path })).ok,
      false,
    );
    await invoke('backup_delete_snapshot', { backupId: snapshot.id });
    assert.ok(!(await snapshots()).some((record) => record.id === snapshot.id));
    assert.ok((await snapshots()).some((record) => record.id === restored[0].id));
    await browser.reloadSession();
    await completeOnboarding();
    await verifyBalances();
    assert.deepEqual(await one('stock', 'one'), upgraded);
    assert.equal((await invokeResult('plugin_install', install(old))).ok, false);
    assert.deepEqual(await one('stock', 'one'), upgraded);
  });
});
