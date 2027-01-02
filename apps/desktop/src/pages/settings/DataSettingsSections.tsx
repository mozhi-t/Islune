import { Button, SettingGroup, SettingRow } from '@islune/ui';
import { Download, Upload } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { call } from '../../services/core';
import { useAppStore } from '../../stores/app';
import { settingCopy } from './setting-copy';
import { AttachmentCleanup } from './AttachmentCleanup';
import { developerAvatarQueryKey } from './AboutSettings';
import { storageAnalysisKey } from './StorageAnalysis';

type Maintenance = 'integrity' | 'cache';

export function MaintenanceSettings({
  mobile,
  pending,
  setPending,
  integrity,
  setIntegrity,
  refresh,
}: {
  mobile?: boolean;
  pending: string | null;
  setPending: (value: Maintenance | null) => void;
  integrity?: { ok: boolean } | null;
  setIntegrity: (value: { ok: boolean }) => void;
  refresh?: () => void;
}) {
  const client = useQueryClient();
  const notify = useAppStore((state) => state.notify);
  async function run(action: Maintenance) {
    if (pending) return;
    setPending(action);
    try {
      if (action === 'integrity') {
        setIntegrity(await call('data_integrity'));
      } else {
        await call('cache_clear');
        client.removeQueries({ queryKey: developerAvatarQueryKey });
        void client.invalidateQueries({ queryKey: storageAnalysisKey });
        refresh?.();
        notify('缓存已清理');
      }
    } catch (error) {
      notify((error as Error).message, 'error');
    } finally {
      setPending(null);
    }
  }
  return (
    <SettingGroup title="维护与清理">
      <SettingRow
        id="setting-integrity"
        title={settingCopy.integrity.title}
        description={
          integrity
            ? integrity.ok
              ? '检查通过，数据完整'
              : '检查发现问题，请保留备份并检查日志'
            : settingCopy.integrity.description
        }
      >
        <Button
          variant="outline"
          busy={pending === 'integrity'}
          disabled={!!pending}
          onClick={() => void run('integrity')}
        >
          立即检查
        </Button>
      </SettingRow>
      <SettingRow id={mobile ? 'setting-cache' : 'setting-clear-cache'} {...settingCopy.clearCache}>
        <Button
          variant="outline"
          busy={pending === 'cache'}
          disabled={!!pending}
          onClick={() => void run('cache')}
        >
          清理缓存
        </Button>
      </SettingRow>
      <AttachmentCleanup
        id={mobile ? 'setting-orphans' : undefined}
        disabled={!!pending}
        onCleaned={refresh}
      />
    </SettingGroup>
  );
}

export function BackupTransferRows({
  mobile,
  disabled,
  exporting,
  restoring,
  onExport,
  chooseBackup,
}: {
  mobile?: boolean;
  disabled: boolean;
  exporting: boolean;
  restoring: boolean;
  onExport: () => void;
  chooseBackup: () => void;
}) {
  return (
    <>
      <SettingRow id="setting-export-backup" {...settingCopy.exportBackup}>
        <Button variant="outline" busy={exporting} disabled={disabled} onClick={onExport}>
          {!exporting && <Download size={15} aria-hidden="true" />}
          导出
        </Button>
      </SettingRow>
      <SettingRow
        id={mobile ? 'setting-restore' : 'setting-restore-backup'}
        {...settingCopy.restoreBackup}
      >
        <Button variant="outline" busy={restoring} disabled={disabled} onClick={chooseBackup}>
          {!restoring && <Upload size={15} aria-hidden="true" />}
          选择备份
        </Button>
      </SettingRow>
    </>
  );
}
