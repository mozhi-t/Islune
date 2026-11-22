import { useEffect, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { AlertDialog, Button } from '@islune/ui';

export type StorageOperation = 'move' | 'reset';

interface ExitWarning {
  kind: StorageOperation;
  step: string;
}

export function StorageExitWarning() {
  const [warning, setWarning] = useState<ExitWarning | null>(null);

  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    const subscription = listen<ExitWarning>('storage-exit-warning', ({ payload }) => {
      if (active) setWarning(payload);
    });
    return () => {
      active = false;
      void subscription.then((unlisten) => unlisten()).catch(console.error);
    };
  }, []);

  const operation = warning?.kind === 'reset' ? '重置' : '迁移';
  return (
    <AlertDialog>
      <AlertDialog.Backdrop isOpen={!!warning}>
        <AlertDialog.Container>
          <AlertDialog.Dialog className="storage-operation-dialog">
            <AlertDialog.Header>
              <AlertDialog.Icon status="warning" />
              <AlertDialog.Heading>正在{operation}数据</AlertDialog.Heading>
            </AlertDialog.Header>
            <AlertDialog.Body>
              <p>
                当前步骤为{warning?.step}
                。强制退出可能导致数据丢失或损坏，且可能无法恢复。请等待程序完成。
              </p>
            </AlertDialog.Body>
            <AlertDialog.Footer>
              <Button autoFocus variant="primary" onClick={() => setWarning(null)}>
                继续等待
              </Button>
            </AlertDialog.Footer>
          </AlertDialog.Dialog>
        </AlertDialog.Container>
      </AlertDialog.Backdrop>
    </AlertDialog>
  );
}
