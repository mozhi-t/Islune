import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button, Dialog, DialogFooter, SettingRow } from '@islune/ui';
import { call } from '../../services/core';
import { useAppStore } from '../../stores/app';
import { formatStorageSize, storageAnalysisKey } from './StorageAnalysis';
import { settingCopy } from './setting-copy';

interface CleanupReport {
  dryRun: boolean;
  gracePeriodDays: number;
  scannedFiles: number;
  protectedFiles: number;
  recentFiles: number;
  unsafeEntries: number;
  candidateFiles: number;
  candidateBytes: number;
  deletedFiles: number;
  deletedBytes: number;
  retainedSnapshots: number;
  warnings: string[];
}

export function AttachmentCleanup({
  id = 'setting-clean-attachments',
  disabled = false,
  onCleaned,
}: {
  id?: string;
  disabled?: boolean;
  onCleaned?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<CleanupReport | null>(null);
  const [result, setResult] = useState<CleanupReport | null>(null);
  const client = useQueryClient();
  const notify = useAppStore((state) => state.notify);
  async function scan() {
    setBusy(true);
    try {
      setPreview(await call<CleanupReport>('attachment_cleanup', { dryRun: true }));
    } catch (error) {
      notify((error as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }
  async function clean() {
    setBusy(true);
    try {
      const next = await call<CleanupReport>('attachment_cleanup', { dryRun: false });
      setResult(next);
      setPreview(null);
      onCleaned?.();
      void client.invalidateQueries({ queryKey: storageAnalysisKey });
      notify(`已清理 ${next.deletedFiles} 个遗留文件`);
    } catch (error) {
      notify((error as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <SettingRow
        id={id}
        title={settingCopy.attachments.title}
        description={
          <>
            {settingCopy.attachments.description}
            {result && (
              <span role="status">
                <br />
                上次清理 {result.deletedFiles} 个文件，释放 {formatStorageSize(result.deletedBytes)}
                。
              </span>
            )}
          </>
        }
      >
        <Button variant="outline" disabled={disabled} busy={busy} onClick={() => void scan()}>
          扫描遗留文件
        </Button>
      </SettingRow>
      <Dialog
        closeButtonVariant="outline"
        open={preview !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setPreview(null);
        }}
        title="清理遗留附件"
        description="执行前会重新检查附件记录和备份保护，保留仍需要的文件。"
      >
        {preview && (
          <>
            <p>
              可清理 {preview.candidateFiles} 个文件，共 {formatStorageSize(preview.candidateBytes)}
              。
            </p>
            <p className="muted">
              已保留 {preview.protectedFiles} 个有记录或历史保护的文件、{preview.recentFiles} 个仍在{' '}
              {preview.gracePeriodDays} 天保护期内的文件，检查了 {preview.retainedSnapshots}{' '}
              份恢复快照。
            </p>
            {preview.warnings.map((warning) => (
              <p className="muted" key={warning}>
                {warning}
              </p>
            ))}
            <DialogFooter>
              <Button variant="outline" disabled={busy} onClick={() => setPreview(null)}>
                取消
              </Button>
              <Button
                variant="outline"
                outlineTone="danger"
                busy={busy}
                disabled={preview.candidateFiles === 0}
                onClick={() => void clean()}
              >
                确认清理
              </Button>
            </DialogFooter>
          </>
        )}
      </Dialog>
    </>
  );
}
