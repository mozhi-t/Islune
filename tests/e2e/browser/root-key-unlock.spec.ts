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
