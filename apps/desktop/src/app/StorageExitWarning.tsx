import { useEffect, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { AlertDialog, Button } from '@islune/ui';

export type StorageOperation = 'move' | 'reset' | 'encryptDatabase' | 'decryptDatabase';

export function isDatabaseConversion(kind?: StorageOperation) {
  return kind === 'encryptDatabase' || kind === 'decryptDatabase';
}

export interface ExitWarning {
  kind: StorageOperation;
  step: string;
}

export function StorageExitWarning({
  preview,
}: { preview?: { warning: ExitWarning | null; onDismiss: () => void } } = {}) {
  const [warning, setWarning] = useState<ExitWarning | null>(null);
  const simulated = !!preview;

  useEffect(() => {
    if (simulated || !isTauri()) return;
    let active = true;
    const subscription = listen<ExitWarning>('storage-exit-warning', ({ payload }) => {
      if (active) setWarning(payload);
    });
    return () => {
      active = false;
      void subscription.then((unlisten) => unlisten()).catch(console.error);
    };
  }, [simulated]);

  const current = preview ? preview.warning : warning;
  const kind = current?.kind;
  const operation =
    kind === 'encryptDatabase'
      ? '加密数据库'
      : kind === 'decryptDatabase'
        ? '解密数据库'
        : kind === 'reset'
          ? '重置数据'
          : '迁移数据';
  return (
    <AlertDialog>
      <AlertDialog.Backdrop isOpen={!!current}>
        <AlertDialog.Container>
          <AlertDialog.Dialog className="storage-operation-dialog">
            <AlertDialog.Header>
              <AlertDialog.Icon status="warning" />
              <AlertDialog.Heading>
                正在{operation}
                {simulated && '（预演）'}
              </AlertDialog.Heading>
            </AlertDialog.Header>
            <AlertDialog.Body>
              <p>
                当前步骤为{current?.step}
                {simulated
                  ? '。请等待预演完成。'
                  : '。强制退出可能导致数据丢失或损坏，且可能无法恢复。请等待程序完成。'}
              </p>
            </AlertDialog.Body>
            <AlertDialog.Footer>
              <Button
                autoFocus
                variant="primary"
                onClick={preview?.onDismiss ?? (() => setWarning(null))}
              >
                继续等待
              </Button>
            </AlertDialog.Footer>
          </AlertDialog.Dialog>
        </AlertDialog.Container>
      </AlertDialog.Backdrop>
    </AlertDialog>
  );
}
