import { useEffect, useRef, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { AlertDialog, Button, Modal, SettingRow, useReducedUiMotion } from '@islune/ui';
import { FolderInput, RotateCcw } from 'lucide-react';
import StorageMaintenance from '../../app/StorageMaintenance';
import type { StorageOperation } from '../../app/StorageExitWarning';
import type { StoragePreview } from '../../app/storage-preview';
import { flushAll } from '../../services/autosave';
import { call } from '../../services/core';

const confirmationDelay = 5_000;
type PreparedOperation = { token: string; preview: boolean };

export function StorageActions({
  currentDirectory,
  disabled,
}: {
  currentDirectory?: string;
  disabled: boolean;
}) {
  const [kind, setKind] = useState<StorageOperation | null>(null);
  const [prepared, setPrepared] = useState<PreparedOperation | null>(null);
  const [preview, setPreview] = useState<StoragePreview | null>(null);
  const token = prepared?.token;
  const [target, setTarget] = useState<string | null>(null);
  const [seconds, setSeconds] = useState(5);
  const [action, setAction] = useState<'pick' | 'start' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const openAttempt = useRef(0);
  const busy = useRef(false);
  const reduceMotion = useReducedUiMotion();

  useEffect(() => {
    if (!token) return;
    const deadline = performance.now() + confirmationDelay;
    setSeconds(5);
    const timer = window.setInterval(() => {
      const remaining = Math.max(0, Math.ceil((deadline - performance.now()) / 1000));
      setSeconds(remaining);
      if (!remaining) window.clearInterval(timer);
    }, 100);
    return () => window.clearInterval(timer);
  }, [token]);

  async function openConfirmation(next: StorageOperation) {
    const revision = ++openAttempt.current;
    setPrepared(null);
    setTarget(null);
    setError(null);
    setSeconds(5);
    setKind(next);
    try {
      const operation = await call<PreparedOperation>('storage_prepare', { kind: next });
      if (revision === openAttempt.current) setPrepared(operation);
    } catch (error) {
      if (revision === openAttempt.current) setError((error as Error).message);
    }
  }

  function dismiss() {
    if (busy.current) return;
    ++openAttempt.current;
    setKind(null);
    setPrepared(null);
  }

  async function chooseDestination() {
    if (!token || busy.current) return;
    busy.current = true;
    setAction('pick');
    setError(null);
    setTarget(null);
    try {
      setTarget(await call<string | null>('storage_choose_destination', { token }));
    } catch (error) {
      setError((error as Error).message);
    } finally {
      busy.current = false;
      setAction(null);
    }
  }

  async function begin() {
    if (!prepared || !kind || seconds || (kind === 'move' && !target) || busy.current) return;
    busy.current = true;
    setAction('start');
    setError(null);
    try {
      if (!prepared.preview) await flushAll();
      const frame = await call<ArrayBuffer>('storage_begin', {
        token: prepared.token,
        reduceMotion,
        preview: prepared.preview,
      });
      if (prepared.preview) {
        setPreview({ kind, frame, reduceMotion, onClose: () => setPreview(null) });
        setKind(null);
        setPrepared(null);
        busy.current = false;
        setAction(null);
      }
    } catch (error) {
      setError((error as Error).message);
      busy.current = false;
      setAction(null);
    }
  }

  const resetting = kind === 'reset';
  const available = isTauri() && !!currentDirectory && !disabled;
  return (
    <>
      <SettingRow
        id="setting-move-data-directory"
        title="更改数据存储目录"
        description="将整个数据目录迁移到其他位置"
      >
        <Button
          variant="outline"
          disabled={!available}
          onClick={() => void openConfirmation('move')}
        >
          <FolderInput size={14} /> 更改目录
        </Button>
      </SettingRow>
      <SettingRow
        id="setting-reset-user-data"
        title="重置用户数据"
        description="清除本机数据并恢复初始设置"
      >
        <Button
          variant="outline"
          outlineTone="danger"
          disabled={!available}
          onClick={() => void openConfirmation('reset')}
        >
          <RotateCcw size={14} /> 重置数据
        </Button>
      </SettingRow>
      <AlertDialog>
        <AlertDialog.Backdrop
          isOpen={!!kind}
          isKeyboardDismissDisabled={!!action}
          onOpenChange={(open) => {
            if (!open) dismiss();
          }}
        >
          <AlertDialog.Container>
            <AlertDialog.Dialog className="storage-operation-dialog">
              <AlertDialog.Header>
                <AlertDialog.Icon status={resetting ? 'danger' : 'warning'} />
                <AlertDialog.Heading>
                  {resetting ? '重置用户数据' : '更改数据存储目录'}
                </AlertDialog.Heading>
              </AlertDialog.Header>
              <AlertDialog.Body className="storage-operation-dialog__body">
                {prepared?.preview && (
                  <p>
                    <strong>动效预演</strong>。将模拟{resetting ? '重置' : '迁移'}
                    、进度和重启流程，保留现有数据与目录。
                  </p>
                )}
                {!prepared?.preview &&
                  (resetting ? (
                    <>
                      <p>
                        此操作会<strong>永久删除</strong>
                        本机数据库、附件、设置、插件和数据目录内的备份，且<strong>无法撤销</strong>
                        。
                      </p>
                      <p>
                        请先将加密备份导出到<strong>当前数据目录之外</strong>
                        。重置后需重新启动软件。
                      </p>
                    </>
                  ) : (
                    <>
                      <p>
                        Islune
                        会迁移整个数据目录，校验新目录后清理旧目录。迁移完成后需重新启动软件。
                      </p>
                      <p>请先将加密备份导出到当前目录和目标目录之外。</p>
                    </>
                  ))}
                {!resetting && (
                  <>
                    <dl className="storage-operation-dialog__paths">
                      <div>
                        <dt>当前目录</dt>
                        <dd>{currentDirectory}</dd>
                      </div>
                      <div>
                        <dt>目标目录</dt>
                        <dd>{target ?? '请选择一个空文件夹'}</dd>
                      </div>
                    </dl>
                    <Button disabled={!token || !!action} onClick={() => void chooseDestination()}>
                      {target ? '更换文件夹' : '选择文件夹'}
                    </Button>
                  </>
                )}
                {error && (
                  <p className="storage-operation-dialog__error" role="alert">
                    {error}
                  </p>
                )}
              </AlertDialog.Body>
              <AlertDialog.Footer>
                <Button autoFocus disabled={!!action} onClick={dismiss}>
                  取消
                </Button>
                <Button
                  variant={resetting ? 'danger' : 'primary'}
                  busy={action === 'start'}
                  disabled={!token || seconds > 0 || !!action || (!resetting && !target)}
                  onClick={() => void begin()}
                >
                  {resetting ? '确认重置' : '确认迁移'}
                  {seconds > 0 && `（${seconds} 秒）`}
                </Button>
              </AlertDialog.Footer>
            </AlertDialog.Dialog>
          </AlertDialog.Container>
        </AlertDialog.Backdrop>
      </AlertDialog>
      {preview && (
        <Modal>
          <Modal.Backdrop
            className="storage-preview-backdrop"
            isOpen
            isDismissable={false}
            isKeyboardDismissDisabled
          >
            <Modal.Container>
              <Modal.Dialog aria-label="数据维护动画预演">
                <StorageMaintenance preview={preview} />
              </Modal.Dialog>
            </Modal.Container>
          </Modal.Backdrop>
        </Modal>
      )}
    </>
  );
}
