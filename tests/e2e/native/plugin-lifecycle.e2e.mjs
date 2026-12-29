import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import {
  assertDenied,
  completeOnboarding,
  invoke,
  invokeResult,
  switchToOtherWindow,
} from './helpers.mjs';
import { focusFixture, focusId, grants } from './plugin-fixture.mjs';

async function pluginData(operation, payload = {}) {
  return invoke('plugin_invoke', {
    id: focusId,
    entrypoint: 'host.request',
    payload: {
      apiVersion: '1.x',
      requestId: 'native-data',
      operation: 'pluginData.' + operation,
      payload,
    },
  });
}

async function pluginFolderUsage() {
  const { categories } = await invoke('data_storage_analysis');
  return categories
    .find((category) => category.id === 'plugins')
    ?.entries.find((entry) => entry.path === join('plugin-data', focusId));
}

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
      const folder = await browser.execute(() =>
        window.IsluneHost.invoke('host.request', {
          apiVersion: '1.x',
          requestId: 'create',
          pluginId: 'org.example.another',
          operation: 'pluginData.ensure',
          payload: {},
        }),
      );
      assert.equal(folder.data.created, true);
      assert.equal((await invokeResult('plugin_data_folders')).ok, false);
      assert.equal(
        (
          await invokeResult('plugin_data_decide', {
            id: 'org.example.another',
            token: 'spoofed',
            decision: 'approve',
          })
        ).ok,
        false,
      );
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

  it('requires a main-window decision and keeps binary data in the bound folder', async () => {
    assert.equal((await pluginData('ensure')).data.created, false);
    assert.equal((await pluginData('write', { path: 'photos/a', base64: 'AP8=' })).ok, true);
    assert.equal((await pluginData('read', { path: 'photos/a' })).data.base64, 'AP8=');
    assert.equal((await pluginData('read', { path: '../other/photos/a' })).ok, false);
    const usage = await pluginFolderUsage();
    assert.equal(usage.fileCount, 1);
    assert.equal(usage.bytes, 2);
    assert.equal((await pluginData('requestSync')).data.sync, 'pending');
    const allow = await $('button=允许同步');
    await allow.waitForDisplayed();
    assert.equal((await pluginData('status')).data.sync, 'pending');
    await allow.click();
    await browser.waitUntil(async () => (await pluginData('status')).data.sync === 'enabled');
  });

  it('restores a real backup without overwriting files or reusing upload consent', async () => {
    const path = join(dirname(packagePath), 'plugin-data.islune-backup');
    const before = { path: 'photos/before' };
    const after = { path: 'photos/after' };
    assert.equal((await pluginData('write', { ...before, base64: 'AQ==' })).ok, true);
    await invoke('backup_export', { path });
    assert.equal((await pluginData('remove', before)).ok, true);
    assert.equal((await pluginData('write', { ...after, base64: 'Ag==' })).ok, true);
    await invoke('backup_restore', { path });
    assert.equal((await pluginData('status')).data.sync, 'local');
    assert.equal((await pluginData('read', before)).ok, false);
    assert.equal((await pluginData('read', after)).data.base64, 'Ag==');
    assert.equal((await pluginData('ensure')).data.created, false);
    assert.equal((await pluginData('requestSync')).data.sync, 'pending');
    const deny = await $('button=不同意');
    await deny.waitForDisplayed();
    await deny.click();
    await browser.waitUntil(async () => (await pluginData('status')).data.sync === 'denied');
    assert.equal((await pluginData('requestSync')).data.sync, 'denied');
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
    assert.equal((await pluginData('list')).ok, false);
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
    assert.equal((await pluginData('read', { path: 'photos/a' })).data.base64, 'AP8=');
    assert.equal((await invoke('data_integrity')).ok, true);
  });

  it('retires the old WebView after disable, update and uninstall, then restores offline', async () => {
    const main = await browser.getWindowHandle();
    async function openPlugin() {
      await invoke('plugin_open_page', { id: focusId });
      await switchToOtherWindow(main, () => document.title === 'Native isolation fixture');
      const handle = await browser.getWindowHandle();
      const result = await browser.execute(() => window.IsluneHost.invoke('render'));
      assert.equal(result.type, 'Card');
      await browser.switchToWindow(main);
      return handle;
    }
    const closed = async (handle) =>
      browser.waitUntil(async () => !(await browser.getWindowHandles()).includes(handle));
    const first = await openPlugin();
    await invoke('plugin_enable', { id: focusId, enabled: false });
    await closed(first);
    await invoke('plugin_enable', { id: focusId, enabled: true });
    const second = await openPlugin();
    await invoke('plugin_install', {
      path: await focusFixture('1.1.0'),
      permissions: grants,
      allowUnsigned: true,
    });
    await closed(second);
    const third = await openPlugin();
    await invoke('plugin_uninstall', { id: focusId, purge: true });
    await closed(third);
    await invoke('plugin_market_open');
    await switchToOtherWindow(
      main,
      () => window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label === 'marketplace',
    );
    const cached = (await invoke('plugin_market_catalog')).catalog.find(
      (plugin) => plugin.id === focusId,
    );
    assert.equal(cached.installed, false);
    assert.equal(cached.version, '1.1.0');
    await invoke('plugin_catalog_restore', { id: focusId });
    await browser.closeWindow();
    await browser.switchToWindow(main);
    const result = await invoke('plugin_invoke', {
      id: focusId,
      entrypoint: 'render',
      payload: null,
    });
    assert.equal(result.children[0].props.text, '25:00');
    assert.equal((await pluginData('status')).data.exists, false);
    assert.equal(await pluginFolderUsage(), undefined);
  });
});
