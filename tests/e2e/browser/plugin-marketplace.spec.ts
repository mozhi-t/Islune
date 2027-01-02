import { expect, test, type Page } from '@playwright/test';

async function market(page: Page, offline = false) {
  await page.addInitScript((cached) => {
    const offer = {
      id: 'official.demo',
      name: '示例插件',
      version: '1.0.2',
      sha256: 'a'.repeat(64),
    };
    const local = {
      ...offer,
      id: 'org.example.local',
      name: '本地示例',
      managed: false,
      installed: false,
    };
    const catalog = cached ? [local, { ...offer, managed: true, installed: false }] : [];
    const calls: unknown[] = [];
    Object.assign(window, {
      isTauri: true,
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
      __TAURI_INTERNALS__: {
        metadata: {
          currentWindow: { label: 'marketplace' },
          currentWebview: { label: 'marketplace' },
        },
        transformCallback: () => 1,
        async invoke(command: string, args: Record<string, unknown> = {}) {
          if (command.startsWith('plugin_catalog_')) {
            calls.push({ command, args });
            sessionStorage.setItem('marketCalls', JSON.stringify(calls));
          }
          switch (command) {
            case 'plugin:event|listen':
              return 1;
            case 'privacy_password_status':
              return { enabled: false, locked: false };
            case 'plugin_list':
              return [];
            case 'plugin_market_catalog':
              return { allowThirdParty: false, catalog, thirdParty: [] };
            case 'plugin_catalog_browse':
              return [offer];
            case 'plugin_catalog_inspect':
              return {
                manifest: { ...offer, permissions: ['storage.own', 'files.select'] },
                previousPermissions: cached ? [] : undefined,
                signature: 'verified:demo',
                files: 4,
                expandedBytes: 100,
                sha256: offer.sha256,
              };
            case 'setting_get':
              return args.key === 'onboarding.completed' ? true : null;
            default:
              return null;
          }
        },
      },
    });
  }, offline);
  await page.goto('/?window=marketplace');
  return () => page.evaluate(() => JSON.parse(sessionStorage.getItem('marketCalls') ?? '[]'));
}

test('an empty market fetches only on demand and asks before a signed installation', async ({
  page,
}) => {
  const calls = await market(page);
  await expect(page.getByText(/已有 .islune-plugin/)).toBeVisible();
  expect(await calls()).toEqual([]);
  await page.getByRole('button', { name: '获取官方目录' }).click();
  await page.getByRole('button', { name: '查看并安装' }).click();
  await expect(page.getByText(/签名验证通过/)).toBeVisible();
  expect(await calls()).toHaveLength(2);
  await expect(page.getByRole('checkbox', { name: '保存自身数据' })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: '选择文件' })).toBeChecked();
  await page.getByRole('button', { name: '确认安装' }).click();
  await expect
    .poll(async () => (await calls()).at(-1))
    .toMatchObject({
      command: 'plugin_catalog_install',
      args: { permissions: ['storage.own', 'files.select'], sha256: 'a'.repeat(64) },
    });
});
test('local and official offline packages remain visible with local installs disabled', async ({
  page,
}) => {
  const calls = await market(page, true);
  await expect(page.getByText('本地示例')).toBeVisible();
  await expect(page.getByRole('button', { name: '本地安装已关闭' })).toBeDisabled();
  await page.getByRole('button', { name: '离线重装' }).click();
  await expect
    .poll(calls)
    .toEqual([{ command: 'plugin_catalog_restore', args: { id: 'official.demo' } }]);
});

test('a cached plugin can be downloaded again without regranting revoked permissions', async ({
  page,
}) => {
  const calls = await market(page, true);
  await page.getByRole('button', { name: '获取官方目录' }).click();
  await page.getByRole('button', { name: '重新下载' }).click();
  await expect(page.getByRole('checkbox', { name: '保存自身数据' })).not.toBeChecked();
  await expect(page.getByRole('checkbox', { name: '选择文件' })).not.toBeChecked();
  await expect(page.getByText(/签名验证通过/)).toBeVisible();
  await page.getByRole('button', { name: '确认安装' }).click();
  await expect
    .poll(async () => (await calls()).at(-1))
    .toEqual({
      command: 'plugin_catalog_install',
      args: { permissions: [], sha256: 'a'.repeat(64) },
    });
});
