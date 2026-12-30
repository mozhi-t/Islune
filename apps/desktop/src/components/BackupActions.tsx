import { Button, confirmDialog } from '@islune/ui';
import { Trash2 } from 'lucide-react';

export interface BackupEntry {
  id: string;
  snapshotKind?: 'migration' | 'restore' | null;
  createdAt: string;
  size: number;
}

export function snapshotLabel(kind: NonNullable<BackupEntry['snapshotKind']>) {
  return kind === 'migration' ? '升级前快照' : '恢复前快照';
}

export function BackupActions({
  backup,
  disabled,
  restoring,
  onRestore,
  onDeleteSnapshot,
}: {
  backup: BackupEntry;
  disabled: boolean;
  restoring?: boolean;
  onRestore: () => Promise<void>;
  onDeleteSnapshot?: () => Promise<void>;
}) {
  const time = new Date(backup.createdAt).toLocaleString('zh-CN');
  const label = backup.snapshotKind && snapshotLabel(backup.snapshotKind);
  return (
    <>
      {label && onDeleteSnapshot && (
        <Button
          isIconOnly
          aria-label={`删除${label} · ${time}`}
          variant="ghost"
          disabled={disabled}
          onClick={async () => {
            if (
              await confirmDialog({
                title: '删除本机快照？',
                description: `将永久删除 ${time} 的${label}。当前数据和其他备份不受影响。请先确认已有可用的完整备份。`,
                confirmLabel: '删除快照',
                variant: 'danger',
              })
            )
              await onDeleteSnapshot();
          }}
        >
          <Trash2 size={16} />
        </Button>
      )}
      <Button
        variant="outline"
        disabled={disabled}
        busy={restoring}
        onClick={async () => {
          if (
            await confirmDialog({
              title: label ? `恢复${label}？` : '恢复这份备份？',
              description: label
                ? `将先备份当前数据，再恢复 ${time} 的数据库。附件沿用本机文件。`
                : `将先备份当前数据，再恢复 ${time} 的数据库和附件。`,
              confirmLabel: '恢复备份',
            })
          )
            await onRestore();
        }}
      >
        恢复
      </Button>
    </>
  );
}
