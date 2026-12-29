import { expect, test } from '@playwright/test';

test('the host owns plugin folder notices, sync approval and per-device downloads', async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => {
    const callbacks = new Map<number, (value: unknown) => void>();
    const events = new Map<number, string>();
    let folder = {
      id: 'org.example.drive',
      name: '示例网盘',
      sync: 'local',
      notice: false,
      remote: false,
      remoteCount: 240,
      remoteBytes: 2_630_000_000,
      downloadAll: null as boolean | null,
      token: 'initial',
    };
    function publish(change: Partial<typeof folder>) {
      folder = { ...folder, ...change };
      for (const [id, event] of events) {
        if (event === 'plugin-data-changed') callbacks.get(id)?.({ id, event, payload: null });
      }
    }
    Object.assign(window, {
      isTauri: true,
      publish,
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
        transformCallback(callback: (value: unknown) => void) {
          const id = callbacks.size + 1;
          callbacks.set(id, callback);
          return id;
        },
        async invoke(command: string, args: Record<string, unknown> = {}) {
          switch (command) {
            case 'plugin:event|listen':
              events.set(Number(args.handler), String(args.event));
              return args.handler;
            case 'plugin:event|unlisten':
              events.delete(Number(args.eventId));
              return;
            case 'setting_get':
              if (args.key === 'ui.preferences') return { theme: 'system' };
              if (args.key === 'ui.pluginPreferences') return { allowThirdParty: true };
              return args.key === 'onboarding.completed' ? true : null;
            case 'privacy_password_status':
              return {
                enabled: false,
                locked: false,
                retrySeconds: 0,
                attemptsRemaining: null,
                idleMinutes: null,
                verifyPluginInstall: false,
                requireOnStartup: false,
              };
            case 'plugin_list':
              return [
                {
                  id: folder.id,
                  name: folder.name,
                  enabled: true,
                  version: '1.0.0',
                  permissions: ['storage.own'],
                  grantedPermissions: ['storage.own'],
                },
              ];
            case 'plugin_data_folders':
              document.documentElement.dataset.folder = folder.token;
              return folder.token === 'initial' ? [] : [{ ...folder }];
            case 'plugin_data_decide':
              if (args.id !== folder.id || args.token !== folder.token)
                throw new Error('invalid folder');
              document.documentElement.dataset.decision = String(args.decision);
              if (args.decision === 'acknowledge') publish({ notice: false });
              else if (args.decision === 'downloadAll' || args.decision === 'onDemand')
                publish({ downloadAll: args.decision === 'downloadAll' });
              else
                publish({
                  sync:
                    args.decision === 'approve'
                      ? 'enabled'
                      : args.decision === 'deny'
                        ? 'denied'
                        : 'paused',
                });
              return;
            case 'notification_send':
              return true;
            case 'plugin_updates':
              return {};
            case 'plugin_catalog_browse':
              return [];
            default:
              return null;
          }
        },
      },
    });
  });
  const update = (change: Record<string, unknown>) =>
    page.evaluate((values) => {
      (window as unknown as { publish: (data: typeof values) => void }).publish(values);
    }, change);
  await page.goto('/settings?section=plugins');
  await expect(page.getByText('示例网盘', { exact: true })).toBeVisible();
  const permissions = page.getByRole('button', { name: '示例网盘 · 权限' });
  const sheet = page.getByRole('dialog', { name: /权限管理/ });
  async function openPermissions() {
    await permissions.click();
    await expect(sheet).toBeInViewport({ ratio: 1 });
  }
  await openPermissions();
  await expect(sheet.getByText('同步本机文件')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('before.png'), animations: 'disabled' });
  await sheet.getByRole('button', { name: '关闭面板' }).click();
  await expect(sheet).toBeHidden();
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await update({ notice: true, token: 'new' });
  await expect(page.locator('html')).toHaveAttribute('data-folder', 'new');
  await expect(page.locator('html')).not.toHaveAttribute('data-decision', 'acknowledge');
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'hidden');
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page.getByText(/「示例网盘」已创建专属数据文件夹/)).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-decision', 'acknowledge');
  await openPermissions();
  await expect(sheet.getByText('同步本机文件')).toHaveCount(0);
  await sheet.getByRole('button', { name: '关闭面板' }).click();
  await expect(sheet).toBeHidden();
  await update({ sync: 'pending', token: 'request' });
  const approval = page.getByRole('dialog', { name: '允许同步此文件夹？' });
  await expect(approval).toBeVisible();
  await expect(approval.getByText('org.example.drive')).toBeVisible();
  await expect(approval.getByRole('button', { name: '不同意' })).toBeFocused();
  await page.screenshot({ path: testInfo.outputPath('approval.png'), animations: 'disabled' });
  await page.keyboard.press('Escape');
  await expect(page.locator('html')).toHaveAttribute('data-decision', 'deny');
  await expect(approval).toBeHidden();
  await update({ sync: 'pending', token: 'again' });
  await approval.getByRole('button', { name: '允许同步' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-decision', 'approve');
  await expect(approval).toBeHidden();
  await expect(page.getByText(/「示例网盘」已创建专属数据文件夹/)).toBeHidden({ timeout: 12000 });
  await page.setViewportSize({ width: 780, height: 600 });
  await update({ sync: 'local', remote: true, token: 'received' });
  const choose = page.getByRole('dialog', { name: '在本机下载全部文件？' });
  await expect(choose).toBeInViewport({ ratio: 1 });
  await expect(choose).toHaveAccessibleDescription(
    '插件「示例网盘」的云端文件夹有 240 个文件，共 2.63 GB。仅创建文件夹时，由插件按需下载。',
  );
  await expect(choose).not.toContainText('org.example.drive');
  await page.screenshot({ path: testInfo.outputPath('download.png'), animations: 'disabled' });
  await choose.screenshot({
    path: testInfo.outputPath('download-dialog.png'),
    animations: 'disabled',
  });
  await choose.getByRole('button', { name: '仅创建文件夹' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-decision', 'onDemand');
  await expect(choose).toBeHidden();
  await update({ token: 'receive-all', downloadAll: null });
  await choose.getByRole('button', { name: '下载全部文件' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-decision', 'downloadAll');
  await expect(choose).toBeHidden();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openPermissions();
  await expect(page.getByText('同步本机文件', { exact: true })).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: testInfo.outputPath('permissions.png'), animations: 'disabled' });
  const local = sheet.getByRole('switch', { name: '同步本机文件' });
  const full = sheet.getByRole('switch', { name: '自动下载全部文件' });
  await expect(full).toBeChecked();
  await full.press('Space');
  await expect(full).not.toBeChecked();
  await expect(page.locator('html')).toHaveAttribute('data-decision', 'onDemand');
  await expect(local).not.toBeChecked();
  await local.press('Space');
  await page.getByRole('button', { name: '不同意' }).click();
  await expect(local).not.toBeChecked();
  await local.press('Space');
  await page.getByRole('button', { name: '允许同步' }).click();
  await expect(local).toBeChecked();
  await local.press('Space');
  await expect(page.locator('html')).toHaveAttribute('data-decision', 'pause');
  await expect(local).not.toBeChecked();
  await sheet.getByRole('button', { name: '关闭面板' }).click();
  await expect(sheet).toBeHidden();
  await page.setViewportSize({ width: 360, height: 640 });
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
  await update({
    token: 'narrow',
    name: 'LongPluginName'.repeat(6),
    sync: 'local',
    remote: true,
    downloadAll: null,
  });
  await expect(choose).toBeInViewport({ ratio: 1 });
  await expect(choose.getByRole('button', { name: '仅创建文件夹' })).toBeInViewport({ ratio: 1 });
  await expect(choose.getByRole('button', { name: '下载全部文件' })).toBeInViewport({ ratio: 1 });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(choose).toContainText(
    '插件「LongPluginName…」的云端文件夹有 240 个文件，共 2.63 GB',
  );
  await expect(choose).not.toContainText('org.example.drive');
  expect(
    await choose
      .getByText(/LongPluginName/)
      .evaluate((node) => node.scrollWidth <= node.clientWidth),
  ).toBe(true);
  await choose.screenshot({ path: testInfo.outputPath('long-name.png'), animations: 'disabled' });
  const nameWithEmoji = '云'.repeat(13) + '👩‍💻';
  await update({ token: 'long-emoji', name: nameWithEmoji + '备份' });
  await expect(choose).toContainText(`插件「${nameWithEmoji}…」的云端文件夹`);
  await update({ token: 'id-only', name: 'org.example.drive' });
  await expect(choose).toContainText('该插件的云端文件夹有 240 个文件，共 2.63 GB');
  await expect(choose).not.toContainText('org.example.drive');
  await update({ token: 'narrow-display', name: '  示例网盘  ' });
  await expect(choose).toContainText('插件「示例网盘」的云端文件夹');
  await page.screenshot({ path: testInfo.outputPath('narrow.png'), animations: 'disabled' });
  await choose.screenshot({
    path: testInfo.outputPath('narrow-dialog.png'),
    animations: 'disabled',
  });
  await choose.getByRole('button', { name: '仅创建文件夹' }).click();
  await expect(choose).toBeHidden();
});
