import { Button, Checkbox, Dialog, DialogFooter } from '@islune/ui';
import { useLayoutEffect, useState } from 'react';

export function UninstallPluginDialog({
  name,
  busy,
  onClose,
  onConfirm,
}: {
  name?: string;
  busy: boolean;
  onClose: () => void;
  onConfirm: (purge: boolean) => void;
}) {
  const [purge, setPurge] = useState(false);
  // A cancelled request must never opt a later uninstall into data removal.
  useLayoutEffect(() => setPurge(false), [name]);

  return (
    <Dialog
      closeButtonVariant="outline"
      open={name !== undefined}
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
      title={`卸载${name ?? '插件'}`}
      description={
        purge
          ? '卸载将清除插件设置、业务数据和本机专属文件夹。云端文件和已有备份会保留。'
          : '保留数据和设置，重新安装后可继续使用。'
      }
    >
      <Checkbox
        className="plugin-permission"
        aria-label="保留插件数据和设置"
        checked={!purge}
        disabled={busy}
        onChange={(event) => setPurge(!event.target.checked)}
      >
        保留插件数据和设置
      </Checkbox>
      <DialogFooter>
        <Button variant="outline" disabled={busy} onClick={onClose}>
          取消
        </Button>
        <Button variant="outline" outlineTone="danger" busy={busy} onClick={() => onConfirm(purge)}>
          {purge ? '卸载并清除数据' : '确认卸载'}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
