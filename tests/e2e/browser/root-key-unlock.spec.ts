import { expect, test } from '@playwright/test';

test('root key unlock accepts pasted text, protected JSON and the existing file picker', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 600, height: 660 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => {
    Object.assign(window, {
      __ISLUNE_VAULT_LOCKED__: true,
      __TAURI_INTERNALS__: {
        metadata: {
          currentWindow: { label: 'vault-locked' },
          currentWebview: { label: 'vault-locked' },
        },
        async invoke(
          command: string,
          args: {
            rootKey: string | null;
            fromFile: boolean;
            passphrase: string | null;
            remote: unknown;
          },
        ) {
          if (command === 'vault_status') {
            return { phase: 'locked', code: 'VAULT_NEW', message: '请创建或恢复数据库' };
          }
          if (command === 'vault_recover') {
            const valid = args.fromFile
              ? args.rootKey === null && args.passphrase === null
              : args.rootKey === 'ISLUNE-RK1-' + Array(18).fill('XXXXX').join('-')
                ? args.passphrase === null
                : args.rootKey?.startsWith('{') && args.passphrase === 'legacy sample';
            if (args.remote !== null || !valid) throw { message: '参数不匹配' };
            throw {
              message: args.fromFile
                ? '测试文件已读取'
                : args.passphrase
                  ? '测试口令已读取'
                  : '测试根秘钥已读取',
            };
          }
          return null;
        },
      },
    });
  });
  await page.goto('/');
  for (let step = 0; step < 4; step++) await page.getByRole('button', { name: '下一步' }).click();
  await page.getByRole('button', { name: /从原设备快速配置/ }).click();
  const quick = page.getByRole('dialog', { name: '快速配置同步' });
  await expect(quick.getByRole('button', { name: '扫描二维码' })).toBeVisible();
  await expect(quick.getByRole('button', { name: '连接源设备' })).toBeDisabled();
  await quick.screenshot({ path: testInfo.outputPath('fresh-join.png'), animations: 'disabled' });
  await quick.getByRole('button', { name: '取消' }).click();
  await expect(quick).toHaveCount(0);
  await page.getByRole('button', { name: '使用根秘钥或备份恢复数据库' }).click();
  const key = page.getByRole('textbox', { name: '根秘钥' });
  const submit = page.getByRole('button', { name: '恢复并解锁' });
  await expect(submit).toBeDisabled();
  await expect(key).toHaveAttribute('placeholder', /^ISLUNE-RK1-/);
  await expect(submit).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: testInfo.outputPath('unlock.png'), animations: 'disabled' });
  await key.fill('  ISLUNE-RK1-' + Array(18).fill('XXXXX').join('-') + '  ');
  await submit.click();
  await expect(page.getByRole('alert')).toHaveText('测试根秘钥已读取');
  await expect(key).toHaveValue('');
  await key.fill('{"protected":true,"key":"[REDACTED]"}');
  const phrase = page.getByLabel('保护口令', { exact: true }).locator('input');
  await phrase.fill('legacy sample');
  await submit.click();
  await expect(page.getByRole('alert')).toHaveText('测试口令已读取');
  await expect(phrase).toHaveCount(0);
  await page.getByRole('button', { name: /粘贴根秘钥|恢复方式/ }).click();
  await page.getByRole('option', { name: '根秘钥文件' }).click();
  await expect(key).toHaveCount(0);
  await submit.click();
  await expect(page.getByRole('alert')).toHaveText('测试文件已读取');
});

test('sync clone receives a cold start invitation only on a fresh workspace', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 420, height: 480 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const invite = 'islune://sync/clone/v1/FRESH_EXAMPLE';
  await page.addInitScript((link) => {
    let available = true;
    const requests: string[] = [];
    Object.assign(window, {
      __ISLUNE_VAULT_LOCKED__: true,
      isTauri: true,
      requests,
      __TAURI_INTERNALS__: {
        metadata: {
          currentWindow: { label: 'vault-locked' },
          currentWebview: { label: 'vault-locked' },
        },
        transformCallback: () => 1,
        async invoke(
          command: string,
          args: {
            request: { link?: string; action: string };
            progress: { onmessage: (stage: string) => void };
          },
        ) {
          if (command === 'vault_status')
            return {
              phase: 'locked',
              code: 'VAULT_NEW',
              message: '请创建或恢复数据库',
              hasCloneLink: available,
            };
          if (command === 'sync_clone_link') {
            available = false;
            return link;
          }
          if (command !== 'sync_clone_receive') return null;
          const { action } = args.request;
          requests.push(action);
          if (action === 'connect' && args.request.link === link)
            return {
              state: 'waiting',
              code: '12440987',
              expiresAt: Math.floor(Date.now() / 1000) + 600,
            };
          if (action === 'poll') return { state: 'authorized' };
          if (action === 'apply') {
            args.progress.onmessage('initialize');
            return { state: 'restarting' };
          }
          throw { message: '意外请求' };
        },
      },
    });
  }, invite);
  await page.goto('/');
  const dialog = page.getByRole('dialog', { name: '快速配置同步' });
  await expect(dialog.getByRole('textbox')).toHaveValue(invite);
  expect(await page.evaluate(() => Reflect.get(window, 'requests'))).toEqual([]);
  await expect(dialog.getByRole('button', { name: '连接源设备' })).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath('compact.png'), animations: 'disabled' });
  await dialog.getByRole('button', { name: '连接源设备' }).click();
  await expect(dialog).toContainText('1244 0987');
  await expect(dialog).toContainText('正在重启');
  expect(await page.evaluate(() => Reflect.get(window, 'requests'))).toEqual([
    'connect',
    'poll',
    'apply',
  ]);
});
