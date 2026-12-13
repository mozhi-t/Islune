import { expect, test } from '@playwright/test';

interface RestoreFixture {
  step(step: string, percent: number): void;
  reject(code: string): void;
  finish(): void;
}

test('restoring a backup blocks the window and accepts a corrected recovery key', async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => {
    const callbacks = new Map<number, (value: unknown) => void>();
    const events = new Map<number, string>();
    let operation: {
      id: string;
      resolve(value: unknown): void;
      reject(error: unknown): void;
    };
    const fixture: RestoreFixture = {
      step(step, percent) {
        for (const [id, event] of events) {
          if (event === 'backup-restore-progress') {
            callbacks.get(id)?.({ event, id, payload: { id: operation.id, step, percent } });
          }
        }
      },
      reject(code) {
        operation.reject({ code, message: '备份密钥不正确' });
      },
      finish() {
        operation.resolve({ id: 'safety-copy' });
      },
    };
    Object.assign(window, {
      isTauri: true,
      restoreFixture: fixture,
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
        transformCallback(callback: (value: unknown) => void) {
          const id = callbacks.size + 1;
          callbacks.set(id, callback);
          return id;
        },
        async invoke(
          command: string,
          args: {
            event?: string;
            handler?: number;
            eventId?: number;
            key?: string;
            progressId?: string;
            recoveryKey?: string;
          },
        ) {
          switch (command) {
            case 'plugin:event|listen':
              events.set(args.handler!, args.event!);
              return args.handler;
            case 'plugin:event|unlisten':
              events.delete(args.eventId!);
              return;
            case 'plugin:dialog|open':
              return 'C:/Islune/saved.islune-backup';
            case 'setting_get':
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
              return [];
            case 'data_info':
              return { dataDirectory: 'C:/Islune/data' };
            case 'backup_restore':
              document.documentElement.dataset.restorePending = args.recoveryKey ?? 'initial';
              return new Promise((resolve, reject) => {
                operation = { id: args.progressId!, resolve, reject };
              });
            default:
              return null;
          }
        },
      },
    });
  });
  const fixture = (action: keyof RestoreFixture, step?: string, percent?: number) =>
    page.evaluate(
      ({ action, step, percent }) => {
        const current = (window as unknown as { restoreFixture: RestoreFixture }).restoreFixture;
        if (action === 'step') current.step(step!, percent!);
        else if (action === 'reject') current.reject(step!);
        else current.finish();
      },
      { action, step, percent },
    );

  await page.goto('/settings?section=data');
  const chooseBackup = page.getByRole('button', { name: '选择备份' });
  const confirmation = page.getByRole('alertdialog', { name: '恢复备份？' });
  await chooseBackup.click();
  await expect(confirmation.getByRole('button', { name: '取消' })).toBeFocused();
  await expect(confirmation).toHaveClass(/\bstorage-operation-dialog\b/);
  await expect(confirmation).toHaveAccessibleDescription(/Islune 会先为当前数据创建一份安全备份/);
  await page.screenshot({ path: testInfo.outputPath('confirm.png'), animations: 'disabled' });
  await confirmation.getByRole('button', { name: '取消' }).click();
  await expect(confirmation).toBeHidden();
  await expect(page.locator('html')).not.toHaveAttribute('data-restore-pending');

  const viewport = page.viewportSize()!;
  await page.setViewportSize({ width: 780, height: 600 });
  await chooseBackup.click();
  await expect(confirmation).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: testInfo.outputPath('confirm-small.png'), animations: 'disabled' });
  await page.keyboard.press('Escape');
  await expect(confirmation).toBeHidden();
  await expect(page.locator('html')).not.toHaveAttribute('data-restore-pending');
  await page.setViewportSize(viewport);

  await chooseBackup.click();
  await confirmation.getByRole('button', { name: '恢复备份', exact: true }).click();
  await expect(confirmation).toBeHidden();
  const dialog = page.getByRole('dialog', { name: '正在恢复备份' });
  await expect(dialog).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-restore-pending', 'initial');
  await expect(dialog.getByRole('button')).toHaveCount(0);
  await expect(dialog.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  const coverage = await page.locator('.modal__backdrop').last().boundingBox();
  expect(coverage?.width).toBe(page.viewportSize()!.width);
  expect(coverage?.height).toBe(page.viewportSize()!.height);
  await page.screenshot({ path: testInfo.outputPath('restoring.png') });

  await fixture('reject', 'BACKUP_KEY_REQUIRED');
  const keyDialog = page.getByRole('dialog', { name: '请输入备份恢复密钥' });
  const keyField = keyDialog
    .getByLabel('备份恢复密钥', { exact: true })
    .and(keyDialog.locator('input'));
  await expect(keyField).toBeFocused();
  await keyField.fill('wrong');
  await keyDialog.getByRole('button', { name: '确认' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-restore-pending', 'wrong');
  await fixture('reject', 'BACKUP_KEY_INVALID');
  await expect(keyField).toHaveAttribute('aria-invalid', 'true');
  await expect(keyDialog.getByRole('alert')).toHaveText('备份密钥不正确，请重新输入。');
  await page.screenshot({ path: testInfo.outputPath('invalid-key.png') });

  await keyField.fill('correct');
  await expect(keyField).not.toHaveAttribute('aria-invalid', 'true');
  await keyField.press('Enter');
  await expect(page.locator('html')).toHaveAttribute('data-restore-pending', 'correct');

  const percent = dialog.locator('.storage-maintenance__percent');
  const fill = dialog.locator('.progress-bar__fill');
  const tensGlyphs = percent.locator('.storage-digit').first().locator('.storage-digit-glyph');
  await fixture('step', '正在校验备份', 37);
  await expect(fill).toHaveCSS('transform', 'matrix(0.37, 0, 0, 1, 0, 0)');
  await expect(percent).not.toHaveAttribute('data-roll', '');
  await percent.evaluate((element) => {
    element.addEventListener('animationstart', (event) => {
      const glyph = event.target as HTMLElement;
      if (
        event.animationName === 'storage-digit-settle' &&
        glyph.parentElement === element.querySelector('.storage-digit')
      ) {
        element.dataset.tensRolls = (element.dataset.tensRolls ?? '') + glyph.textContent;
      }
    });
  });
  await fixture('step', '正在校验备份', 42);
  await expect(tensGlyphs).toHaveText(['3', '4']);
  await fixture('step', '正在校验备份', 46);
  await fixture('step', '正在校验备份', 49);
  await expect(fill).toHaveCSS('transform', 'matrix(0.49, 0, 0, 1, 0, 0)');
  await expect(percent).not.toHaveAttribute('data-roll', '');
  await expect(tensGlyphs).toHaveText(['4']);
  await expect(percent).toHaveAttribute('data-tens-rolls', '4');

  await fixture('step', '正在恢复附件', 85);
  await expect(dialog.getByRole('progressbar', { name: '正在恢复附件' })).toHaveAttribute(
    'aria-valuenow',
    '85',
  );
  await expect(percent).toHaveAttribute('data-roll', '');
  await fixture('finish');
  await expect(dialog).toBeHidden();
  await expect(page.getByText('恢复完成，原当前数据已保留安全备份')).toBeVisible();
});
