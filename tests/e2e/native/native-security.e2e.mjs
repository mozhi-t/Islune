import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import {
  assertDenied,
  completeOnboarding,
  invoke,
  invokeResult,
  switchToOtherWindow,
} from './helpers.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const focusId = 'com.islune.e2efocus';
const grants = ['storage.own', 'notifications.send', 'scheduler.own'];

async function focusFixture() {
  const base = join(root, '.test-runtime');
  await mkdir(base, { recursive: true });
  const directory = await mkdtemp(join(base, 'native-plugin-'));
  await mkdir(join(directory, 'database'));
  await mkdir(join(directory, 'ui'));
  const original = join(root, 'plugins/examples/focus-timer');
  const manifest = JSON.parse(await readFile(join(original, 'manifest.json'), 'utf8'));
  manifest.id = focusId;
  manifest.dbNamespace = 'e2efocus';
  manifest.entrypoints.ui = 'ui/index.html';
  await writeFile(join(directory, 'manifest.json'), JSON.stringify(manifest));
  await copyFile(join(original, 'widgets.json'), join(directory, 'widgets.json'));
  await copyFile(join(original, 'database/schema.json'), join(directory, 'database/schema.json'));
  // Reuse the actual SDK-compiled Focus Timer. Missing WASM is a test failure, never a skipped mock.
  await copyFile(join(original, 'engine.wasm'), join(directory, 'engine.wasm'));
  await writeFile(
    join(directory, 'ui/index.html'),
    '<!doctype html><html><head><meta charset="utf-8"><title>Native isolation fixture</title></head><body><h1>Native isolation fixture</h1></body></html>',
  );
  execFileSync(
    process.execPath,
    [join(root, 'packages/plugin-cli/src/cli.mjs'), 'pack', directory],
    { cwd: root, stdio: 'pipe', timeout: 30000 },
  );
  return join(directory, 'dist', `${focusId}-1.0.0.islune-plugin`);
}

describe('native IPC authorization and optimistic writes', () => {
  before(completeOnboarding);

  it('opens a restricted marketplace window and changes the bundled plugin installation', async () => {
    const main = await browser.getWindowHandle();
    await invoke('plugin_uninstall', { id: 'official.whiteboard', purge: false });
    try {
      await invoke('plugin_market_open');
      await switchToOtherWindow(
        main,
        () => window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label === 'marketplace',
      );
      await $('h1=插件市场').waitForDisplayed();
      const catalog = await invoke('plugin_market_catalog');
      assert.ok(catalog.official.some((plugin) => plugin.id === 'official.whiteboard'));
      assert.equal(catalog.allowThirdParty, false);
      assertDenied(await invokeResult('setting_set', { key: 'ui.pluginPreferences', value: {} }));
      assertDenied(await invokeResult('plugin_uninstall', { id: 'official.notes', purge: false }));
      await invoke('plugin_install_official', { id: 'official.whiteboard' });
      assert.ok(
        (await invoke('plugin_list')).some(
          (plugin) => plugin.id === 'official.whiteboard' && plugin.enabled,
        ),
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

describe('real installable WASM and isolated plugin WebView', () => {
  let packagePath;
  before(async () => {
    await completeOnboarding();
    await invoke('setting_set', { key: 'ui.pluginPreferences', value: { allowThirdParty: true } });
    packagePath = await focusFixture();
  });

  it('requires unsigned-package consent and executes the installed SDK-built WASM', async () => {
    assertDenied(
      await invokeResult('plugin_install', {
        path: packagePath,
        permissions: grants,
        allowUnsigned: false,
      }),
      'UNSIGNED_PLUGIN',
    );
    assert.equal(
      (await invoke('plugin_list')).some((plugin) => plugin.id === focusId),
      false,
    );
    await invoke('plugin_install', { path: packagePath, permissions: grants, allowUnsigned: true });
    const { widgets } = await invoke('plugin_contributions');
    assert.ok(
      widgets.some(
        (w) => w.pluginId === focusId && w.id === 'focus-timer' && w.preview?.value === '25:00',
      ),
    );
    const view = await invoke('plugin_invoke', {
      id: focusId,
      entrypoint: 'render',
      payload: null,
    });
    assert.equal(view.type, 'Card');
    const started = await invoke('plugin_invoke', {
      id: focusId,
      entrypoint: 'start',
      payload: { minutes: 1 },
    });
    assert.equal(started.running, true);
    assert.equal(
      started.warning,
      null,
      'A fully authorized timer must actually schedule its Core job',
    );
    await invoke('plugin_invoke', { id: focusId, entrypoint: 'pause', payload: null });
    await invoke('plugin_invoke', {
      id: focusId,
      entrypoint: 'render_settings',
      payload: { save: true, values: { minutes: 29 } },
    });
  });

  it('binds the independent plugin page to its bridge and rejects native Core commands', async () => {
    const main = await browser.getWindowHandle();
    await invoke('plugin_open_page', { id: focusId });
    try {
      await switchToOtherWindow(main, () => document.title === 'Native isolation fixture');
      assert.equal(await $('h1').getText(), 'Native isolation fixture');
      const view = await browser.execute(async () => {
        try {
          return { ok: true, value: await window.IsluneHost.invoke('render') };
        } catch (error) {
          return { ok: false, failure: String(error) };
        }
      });
      assert.equal(view.ok, true, JSON.stringify(view));
      assert.equal(view.value.type, 'Card');
      for (const [command, args] of [
        ['setting_get', { key: 'onboarding.completed' }],
        ['plugin_list', {}],
        [
          'database_request',
          { pluginId: 'official.notes', operation: 'select', payload: { table: 'documents' } },
        ],
        ['capture_create', { target: 'fragments', content: 'forged plugin capture' }],
        ['attachment_cleanup', { dryRun: false }],
      ])
        assertDenied(await invokeResult(command, args));
      const unauthenticated = await browser.execute(async () => {
        const response = await fetch('/__host', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: 'forged-token', entrypoint: 'render', payload: {} }),
        });
        return { status: response.status, body: await response.json() };
      });
      assert.equal(unauthenticated.status, 403);
      assert.equal(unauthenticated.body.code, 'UNAUTHENTICATED');
      const undeclared = await browser.execute(async () => {
        try {
          await window.IsluneHost.invoke('undeclared_admin_entrypoint');
          return { ok: true };
        } catch (error) {
          return { ok: false, message: error.message };
        }
      });
      assert.equal(undeclared.ok, false);
    } finally {
      await browser.switchToWindow(main);
    }
  });

  it('enforces permission revocation and disabling on subsequent runtime calls', async () => {
    assertDenied(
      await invokeResult('plugin_permissions', {
        id: focusId,
        permissions: [...grants, 'resources.read'],
      }),
      'PERMISSION_DENIED',
    );
    await invoke('plugin_permissions', { id: focusId, permissions: [] });
    assert.equal(
      (await invokeResult('plugin_invoke', { id: focusId, entrypoint: 'render', payload: null }))
        .ok,
      false,
    );
    await invoke('plugin_permissions', { id: focusId, permissions: grants });
    assert.equal(
      (await invoke('plugin_invoke', { id: focusId, entrypoint: 'render', payload: null })).type,
      'Card',
    );
    await invoke('plugin_enable', { id: focusId, enabled: false });
    assertDenied(
      await invokeResult('plugin_invoke', { id: focusId, entrypoint: 'render', payload: null }),
      'PLUGIN_DISABLED',
    );
    await invoke('plugin_enable', { id: focusId, enabled: true });
  });

  it('retains plugin settings across process restart, uninstall and reinstall', async () => {
    await browser.reloadSession();
    await completeOnboarding();
    const restored = await invoke('plugin_invoke', {
      id: focusId,
      entrypoint: 'render',
      payload: null,
    });
    assert.equal(restored.children[0].props.text, '29:00');
    await invoke('plugin_uninstall', { id: focusId, purge: false });
    assert.equal(
      (await invoke('plugin_list')).some((plugin) => plugin.id === focusId),
      false,
    );
    await invoke('plugin_install', { path: packagePath, permissions: grants, allowUnsigned: true });
    const reinstalled = await invoke('plugin_invoke', {
      id: focusId,
      entrypoint: 'render',
      payload: null,
    });
    assert.equal(reinstalled.children[0].props.text, '29:00');
    assert.equal((await invoke('data_integrity')).ok, true);
  });
});
