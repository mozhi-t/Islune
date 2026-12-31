import assert from 'node:assert/strict';
import { recordNativeBaseline } from './performance.mjs';

// Exercise the ordinary IPC bridge. No test command, capability, SQL connection or mock is added.
export async function invokeResult(command, args = {}) {
  return browser.execute(
    async (command, args) => {
      const native = window.__TAURI_INTERNALS__;
      if (!native?.invoke) {
        return {
          ok: false,
          failure: { code: 'IPC_UNAVAILABLE', message: 'Native IPC is unavailable' },
        };
      }
      try {
        const value = await native.invoke(command, args);
        return { ok: true, value: value ?? null };
      } catch (error) {
        return {
          ok: false,
          failure: { code: error?.code ?? null, message: error?.message ?? String(error) },
        };
      }
    },
    command,
    args,
  );
}

export async function invoke(command, args = {}) {
  const result = await invokeResult(command, args);
  assert.equal(result.ok, true, `${command} failed: ${JSON.stringify(result.failure)}`);
  return result.value;
}

export function assertDenied(result, expectedCode) {
  assert.equal(result.ok, false, `An unauthorized request succeeded: ${JSON.stringify(result)}`);
  if (expectedCode) assert.equal(result.failure.code, expectedCode);
  else
    assert.match(
      result.failure.message,
      /not allowed|denied|permission|forbidden|IPC is unavailable|权限|不允许/i,
    );
}

export async function initializeVaultIfNeeded({ addSource = false } = {}) {
  await browser.waitUntil(
    async () => {
      for (const handle of await browser.getWindowHandles()) {
        try {
          await browser.switchToWindow(handle);
          const ready = await browser.execute(() => {
            if (!window.__TAURI_INTERNALS__?.invoke) return false;
            if (window.__ISLUNE_VAULT_LOCKED__ === true) return true;
            return (
              window.__TAURI_INTERNALS__.metadata?.currentWindow?.label === 'main' &&
              (window.__ISLUNE_STARTUP__ !== true ||
                sessionStorage.getItem('islune.startup.complete') === 'true')
            );
          });
          if (ready) return true;
        } catch (error) {
          if (!/no such window|target window already closed/i.test(error.message)) throw error;
        }
      }
      return false;
    },
    {
      timeout: 30000,
      timeoutMsg: 'Startup did not open the workspace or the database recovery screen',
    },
  );
  if (!(await browser.execute(() => window.__ISLUNE_VAULT_LOCKED__ === true))) return;
  await browser.waitUntil(async () => (await browser.getWindowHandles()).length === 1, {
    timeoutMsg: 'Only the locked window should exist',
  });
  await browser.waitUntil(async () => (await invoke('vault_status')).phase === 'locked');
  assert.equal((await invoke('vault_status')).code, 'VAULT_NEW');
  for (const command of [
    'sync_clone_share',
    'database_request',
    'backup_now',
    'plugin_list',
    'onboarding_catalog',
    'onboarding_install_plugin',
    'file_import',
    'plugin:dialog|open',
    'plugin:webview|create_webview_window',
  ]) {
    assertDenied(await invokeResult(command));
  }
  for (const heading of ['h1*=你好', 'h1=选择语言', 'h1=选择外观', 'h1=关闭窗口时']) {
    await $(heading).waitForDisplayed();
    await $('.setup-next').waitForClickable();
    await $('.setup-next').click();
  }
  await $('button*=从原设备快速配置').click();
  await $('[role="dialog"] textarea').waitForDisplayed();
  assert.equal(await $$('.clone-instructions li').length, 4);
  await $('button=取消').click();
  await $('[role="dialog"]').waitForExist({ reverse: true });
  await $(addSource ? 'button=添加存储源' : 'button*=仅创建本地数据库').click();
  await browser.waitUntil(
    async () => {
      for (const handle of await browser.getWindowHandles()) {
        try {
          await browser.switchToWindow(handle);
          if (
            await browser.execute(
              () => window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label === 'main',
            )
          )
            return true;
        } catch (error) {
          if (!/no such window|target window already closed/i.test(error.message)) throw error;
        }
      }
      return false;
    },
    { timeout: 30000, timeoutMsg: 'Vault initialization did not open the main window' },
  );
}

export async function waitForMain(options) {
  await browser.setTimeout({ script: 60000 });
  await initializeVaultIfNeeded(options);
  const information = await invoke('data_info');
  assert.match(
    information.databasePath,
    /[\\/]\.test-runtime[\\/]native-[^\\/]+[\\/]/,
    'Native E2E must use its isolated debug data directory',
  );
  await $('h1').waitForDisplayed({ timeout: 30000 });
  await recordNativeBaseline();
}

export async function enterOnboardingTour() {
  await waitForMain();
  const completed = await invoke('setting_get', { key: 'onboarding.completed' });
  if (completed !== false) return false;
  if ((await invoke('setting_get', { key: 'onboarding.step' })) === 'plugins') {
    await $('[data-step="plugins"]').waitForDisplayed({ timeout: 30000 });
    await $('.setup-next').waitForClickable({ timeout: 45000 });
    await $('.setup-next').click();
  }
  await $('button=进入 Islune').waitForClickable();
  await $('button=进入 Islune').click();
  await $('.startup-splash').waitForDisplayed();
  await $('.tour-panel').waitForDisplayed({ timeout: 30000 });
  return true;
}

export async function completeOnboarding() {
  if (!(await enterOnboardingTour())) return;
  await $('button=跳过').click();
  await $('.tour-panel').waitForExist({ reverse: true });
  await $('.app').waitForDisplayed();
}

export async function navigate(path) {
  const link = await $(`.sidebar a.nav-item[href="${path}"]`);
  await link.waitForClickable();
  await link.click();
}

export async function switchToOtherWindow(mainHandle, predicate) {
  let selected;
  await browser.waitUntil(
    async () => {
      for (const handle of await browser.getWindowHandles()) {
        if (handle === mainHandle) continue;
        await browser.switchToWindow(handle);
        if (await browser.execute(predicate)) {
          selected = handle;
          return true;
        }
      }
      await browser.switchToWindow(mainHandle);
      return false;
    },
    { timeout: 20000, timeoutMsg: 'The native secondary WebView did not appear' },
  );
  return selected;
}
