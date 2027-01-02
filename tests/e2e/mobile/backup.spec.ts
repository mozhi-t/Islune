import { expect, test } from '@playwright/test';

test('Android recovery uses a local backup ID without exposing the database path', async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => {
    Object.assign(window, {
      isTauri: true,
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
      __TAURI_INTERNALS__: {
        transformCallback: () => 1,
        async invoke(command: string, args: Record<string, unknown> = {}) {
          switch (command) {
            case 'privacy_password_status':
              return { enabled: false, locked: false };
            case 'notification_list':
            case 'catalog_plugin_updates_check':
              return [];
            case 'dashboard_load':
              return {};
            case 'mobile_vault_open':
              return true;
            case 'plugin_list':
              return [];
            case 'plugin_contributions':
              return { pages: [], widgets: [] };
            case 'data_info':
              return { databaseSize: 2097152, attachmentCount: 3, attachmentBytes: 5242880 };
            case 'retained_databases':
              return [
                {
                  id: 'before-move',
                  createdAt: '2026-01-01T00:00:00Z',
                  expiresAt: '2026-01-08T00:00:00Z',
                },
              ];
            case 'backup_list':
              return [
                {
                  id: 'migration',
                  snapshotKind: 'migration',
                  size: 2097152,
                  createdAt: '2026-12-26T12:00:00Z',
                },
                {
                  id: 'restore',
                  snapshotKind: 'restore',
                  size: 3145728,
                  createdAt: '2026-12-26T09:00:00Z',
                },
                {
                  id: 'archive',
                  size: 7340032,
                  createdAt: '2026-12-25T09:10:00Z',
                },
              ].filter((record) => record.id !== document.documentElement.dataset.deletedId);
            case 'backup_delete_snapshot':
              document.documentElement.dataset.deletedSnapshot = JSON.stringify(args);
              document.documentElement.dataset.deletedId = String(args.backupId);
              return;
            case 'backup_restore':
              document.documentElement.dataset.restoreArgs = JSON.stringify(args);
              return;
            case 'plugin:event|listen':
              return 1;
            default:
              return null;
          }
        },
      },
    });
  });
  await page.goto('/');
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('button', { name: /数据管理/ }).click();
  await expect(page.getByRole('heading', { name: '迁移保留的旧数据库' })).toBeVisible();
  const group = page.getByRole('region', { name: '导出与恢复' });
  await expect(group).toBeVisible();
  const row = group.locator('.setting-row').filter({ hasText: '升级前快照 · 仅数据库' });
  await expect(row).toContainText('2.0 MB');
  await expect(group).toContainText('本机备份 · 数据库与附件');
  await expect(group).toContainText('恢复前快照 · 仅数据库');
  const restore = row.getByRole('button', { name: '恢复', exact: true });
  const dock = page.getByRole('navigation', { name: '主导航' });
  const last = group.getByRole('button', { name: '恢复', exact: true }).last();
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await group.evaluate((node) => node.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await expect
      .poll(async () => {
        const button = await last.boundingBox();
        const nav = await dock.boundingBox();
        return (
          button && nav && button.y + button.height <= nav.y && button.x + button.width <= width
        );
      })
      .toBe(true);
  }
  await group.screenshot({
    path: testInfo.outputPath('local-backups.png'),
    animations: 'disabled',
  });
  const remove = group.getByRole('button', { name: /删除升级前快照/ });
  await expect(remove).toHaveCount(1);
  await remove.click();
  await expect(page.getByText(/将永久删除/)).toBeVisible();
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.locator('html')).not.toHaveAttribute('data-deleted-snapshot');
  await restore.click();
  await expect(page.getByText(/附件沿用本机文件/)).toBeVisible();
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.locator('html')).not.toHaveAttribute('data-restore-args');
  await restore.click();
  await page.getByRole('button', { name: '恢复备份', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute(
    'data-restore-args',
    JSON.stringify({ backupId: 'migration' }),
  );
  await expect(page.getByText('备份已恢复')).toBeVisible();
  await remove.click();
  await page.getByRole('button', { name: '删除快照', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute(
    'data-deleted-snapshot',
    JSON.stringify({ backupId: 'migration' }),
  );
  await expect(remove).toHaveCount(0);
  await expect(group.getByRole('button', { name: /删除恢复前快照/ })).toHaveCount(1);
});
