import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import {
  assertDenied,
  completeOnboarding,
  invoke,
  invokeResult,
  switchToOtherWindow,
} from './helpers.mjs';
import { focusId, installFocusFixture } from './plugin-fixture.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
describe('native IPC authorization and optimistic writes', () => {
  before(completeOnboarding);

  it('keeps offline packages visible while blocking local installs in the marketplace', async () => {
    const main = await browser.getWindowHandle();
    await installFocusFixture();
    await invoke('plugin_uninstall', { id: focusId, purge: false });
    await invoke('setting_set', { key: 'ui.pluginPreferences', value: { allowThirdParty: false } });
    try {
      await invoke('plugin_market_open');
      await switchToOtherWindow(
        main,
        () => window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label === 'marketplace',
      );
      await $('h1=插件市场').waitForDisplayed();
      const catalog = await invoke('plugin_market_catalog');
      assert.ok(catalog.catalog.some((plugin) => plugin.id === focusId));
      assert.equal(catalog.allowThirdParty, false);
      assertDenied(await invokeResult('setting_set', { key: 'ui.pluginPreferences', value: {} }));
      assertDenied(await invokeResult('plugin_uninstall', { id: focusId, purge: false }));
      assertDenied(
        await invokeResult('plugin_catalog_restore', { id: focusId }),
        'THIRD_PARTY_DISABLED',
      );
      await $('button=本地安装已关闭').waitForDisplayed();
      assert.equal(
        (await invoke('plugin_list')).some((plugin) => plugin.id === focusId),
        false,
      );
      await browser.closeWindow();
    } finally {
      await browser.switchToWindow(main);
    }
  });

  it('rejects third-party identity spoofing and arbitrary table access through main IPC', async () => {
    assertDenied(
      await invokeResult('database_request', {
        pluginId: 'com.untrusted.spoof',
        operation: 'select',
        payload: { table: 'items' },
      }),
      'PERMISSION_DENIED',
    );
    for (const table of ['core_settings', 'notes_documents', 'items; DROP TABLE core_settings']) {
      const result = await invokeResult('database_request', {
        pluginId: 'official.fragments',
        operation: 'select',
        payload: { table },
      });
      assert.equal(result.ok, false, `Structured Core queries must reject ${table}`);
    }
    assertDenied(
      await invokeResult('setting_set', {
        key: 'sync.credentials',
        value: { secretKey: 'must-not-persist' },
      }),
      'PERMISSION_DENIED',
    );
    assert.equal((await invoke('data_integrity')).ok, true);
  });

  it('rejects a stale version without overwriting the current SQLite row', async () => {
    const inserted = await invoke('database_request', {
      pluginId: 'official.fragments',
      operation: 'insert',
      payload: { table: 'items', values: { content: `optimistic-${Date.now()}` } },
    });
    const updated = await invoke('database_request', {
      pluginId: 'official.fragments',
      operation: 'update',
      payload: {
        table: 'items',
        where: { id: inserted.id },
        values: { content: 'current native version' },
        expectedVersion: inserted.version,
      },
    });
    assertDenied(
      await invokeResult('database_request', {
        pluginId: 'official.fragments',
        operation: 'update',
        payload: {
          table: 'items',
          where: { id: inserted.id },
          values: { content: 'stale overwrite' },
          expectedVersion: inserted.version,
        },
      }),
      'VERSION_CONFLICT',
    );
    const selected = await invoke('database_request', {
      pluginId: 'official.fragments',
      operation: 'select',
      payload: { table: 'items', where: { id: inserted.id } },
    });
    assert.equal(selected[0].content, 'current native version');
    assert.equal(selected[0].version, updated.version);
  });

  it('remaps the real global shortcut without blocking native IPC and rejects an invalid replacement', async () => {
    const previous = await invoke('setting_get', { key: 'ui.shortcuts' });
    const accelerator = previous?.capture ?? 'CommandOrControl+Shift+Space';
    const replacement = 'CommandOrControl+Alt+F9';
    try {
      await invoke('shortcut_set', { accelerator: replacement });
      assert.equal((await invoke('setting_get', { key: 'ui.shortcuts' })).capture, replacement);
      await invoke('shortcut_set', { accelerator: replacement });
      assertDenied(
        await invokeResult('shortcut_set', { accelerator: 'Shift+Space' }),
        'INVALID_SHORTCUT',
      );
      assert.equal((await invoke('setting_get', { key: 'ui.shortcuts' })).capture, replacement);
      assert.equal((await invoke('data_integrity')).ok, true);
    } finally {
      await invoke('shortcut_set', { accelerator });
    }
  });

  it('allows the capture service while refusing settings, files and generic database IPC', async () => {
    const main = await browser.getWindowHandle();
    const marker = `capture-${Date.now()}`;
    await invoke('application_capture_open');
    try {
      await switchToOtherWindow(main, () => window.__ISLUNE_CAPTURE__ === true);
      for (const [command, args] of [
        ['setting_get', { key: 'ui.theme' }],
        [
          'file_export',
          { path: join(root, '.test-runtime', 'capture-must-not-write.txt'), content: 'forbidden' },
        ],
        ['plugin_list', {}],
        ['attachment_cleanup', { dryRun: false }],
        [
          'database_request',
          { pluginId: 'official.notes', operation: 'select', payload: { table: 'documents' } },
        ],
        [
          'database_request',
          {
            pluginId: 'official.fragments',
            operation: 'insert',
            payload: { table: 'items', values: { id: 'forged-id', content: marker } },
          },
        ],
      ])
        assertDenied(await invokeResult(command, args));
      assertDenied(
        await invokeResult('capture_create', { target: 'subscriptions', content: marker }),
        'INVALID_CAPTURE',
      );
      const targets = await invoke('capture_targets');
      for (const [target, id] of [
        ['fragments', 'official.fragments'],
        ['tasks', 'official.task-list'],
        ['notes', 'official.notes'],
      ]) {
        assert.ok(targets.some((item) => item.id === id));
        const record = await invoke('capture_create', {
          target: id,
          content: `${marker}-${target}`,
        });
        assert.ok(record.id, `${target} capture must return the persisted record identity`);
      }
    } finally {
      await browser.switchToWindow(main);
    }
    for (const [target, pluginId, table, field] of [
      ['fragments', 'official.fragments', 'items', 'content'],
      ['tasks', 'official.task-list', 'tasks', 'title'],
      ['notes', 'official.notes', 'documents', 'plain_text'],
    ]) {
      const records = await invoke('database_request', {
        pluginId,
        operation: 'select',
        payload: { table, where: { [field]: `${marker}-${target}` } },
      });
      assert.equal(
        records.length,
        1,
        `The main window must read the ${target} record from the same SQLite database`,
      );
    }
  });
});
