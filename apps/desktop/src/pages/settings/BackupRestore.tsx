import { toast } from '../../services/feedback';
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { Button, Field, Input, Modal, useReducedUiMotion } from '@islune/ui';
import { KeyRound, LoaderCircle } from 'lucide-react';
import { rootKeyPlaceholder } from '../../components/RootKeyText';
import { MaintenanceProgress } from '../../app/MaintenanceProgress';
import { call } from '../../services/core';

interface Progress {
  step: string;
  percent: number;
}

interface RestoreTask extends Progress {
  path: string;
  phase: 'restoring' | 'key' | 'done';
  invalid?: boolean;
}

export function useBackupRestore() {
  const client = useQueryClient();
  const [task, setTask] = useState<RestoreTask>();
  const running = useRef(false);

  async function run(path: string, recoveryKey?: string) {
    if (running.current) return;
    running.current = true;
    setTask({ path, phase: 'restoring', step: '正在读取备份', percent: 0 });
    let unsubscribe: UnlistenFn | undefined;
    try {
      const progressId = crypto.randomUUID();
      unsubscribe = await listen<Progress & { id: string }>(
        'backup-restore-progress',
        ({ payload }) => {
          if (payload.id !== progressId) return;
          setTask((previous) =>
            previous?.phase === 'restoring' && previous.path === path
              ? { ...previous, step: payload.step, percent: Math.min(payload.percent, 99) }
              : previous,
          );
        },
      );
      await call('backup_restore', { path, progressId, recoveryKey });
      setTask({ path, phase: 'done', step: '恢复完成', percent: 100 });
    } catch (error) {
      const failure = error as Error & { code?: string };
      if (failure.code === 'BACKUP_KEY_REQUIRED' || failure.code === 'BACKUP_KEY_INVALID') {
        setTask({
          path,
          phase: 'key',
          step: '等待输入根秘钥',
          percent: 5,
          invalid: failure.code === 'BACKUP_KEY_INVALID',
        });
      } else {
        setTask(undefined);
        toast.danger(failure.message);
      }
    } finally {
      unsubscribe?.();
      running.current = false;
    }
  }

  const complete = useCallback(() => {
    setTask(undefined);
    void client.invalidateQueries();
    toast.success('恢复完成，原当前数据已保留安全备份');
  }, [client]);

  function dismissKeyPrompt() {
    if (!running.current) setTask(undefined);
  }

  return { task, run, complete, dismissKeyPrompt };
}

export function BackupRestoreDialog({
  task,
  onRetry,
  onComplete,
  onDismissKeyPrompt,
}: {
  task: RestoreTask;
  onRetry: (key: string) => void;
  onComplete: () => void;
  onDismissKeyPrompt: () => void;
}) {
  const [key, setKey] = useState('');
  const [edited, setEdited] = useState(false);
  const [settled, setSettled] = useState<number>();
  const fieldHint = useId();
  const needsKey = task.phase === 'key';
  const invalid = needsKey && task.invalid && !edited;
  const reducedMotion = useReducedUiMotion();

  useEffect(() => {
    if (task.phase === 'done' && settled === 100) onComplete();
  }, [task.phase, settled, onComplete]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = key.trim();
    if (!needsKey || !value) return;
    setEdited(false);
    setKey('');
    onRetry(value);
  }

  return (
    <Modal>
      <Modal.Backdrop
        className="islune-dialog-backdrop"
        isOpen
        isDismissable={false}
        isKeyboardDismissDisabled={!needsKey}
        onOpenChange={(open) => {
          if (!open && needsKey) onDismissKeyPrompt();
        }}
      >
        <Modal.Container className="islune-dialog-container">
          <Modal.Dialog className="backup-restore-dialog" data-backup-restore>
            <Modal.Heading className="backup-restore-dialog__heading">
              {needsKey ? (
                <KeyRound size={20} aria-hidden="true" />
              ) : (
                <LoaderCircle
                  size={20}
                  className={reducedMotion ? undefined : 'spin'}
                  aria-hidden="true"
                />
              )}
              {needsKey ? '请输入根秘钥' : '正在恢复备份'}
            </Modal.Heading>
            {needsKey && (
              <form className="backup-restore-dialog__key" onSubmit={submit}>
                <Field label="根秘钥">
                  <p
                    id={fieldHint}
                    data-invalid={invalid || undefined}
                    role={invalid ? 'alert' : undefined}
                  >
                    {invalid
                      ? '根秘钥与此备份不匹配，请重新输入。'
                      : '当前数据库的根秘钥无法打开此备份。请粘贴加密此备份时使用的根秘钥。'}
                  </p>
                  <div className="backup-restore-dialog__key-row">
                    <Input
                      autoFocus
                      autoComplete="off"
                      spellCheck={false}
                      placeholder={rootKeyPlaceholder}
                      type="password"
                      value={key}
                      aria-invalid={invalid || undefined}
                      aria-describedby={fieldHint}
                      onChange={(event) => {
                        setKey(event.target.value);
                        setEdited(true);
                      }}
                    />
                    <Button type="submit" variant="primary" disabled={!key.trim()}>
                      确认
                    </Button>
                  </div>
                </Field>
              </form>
            )}
            <MaintenanceProgress
              step={task.step}
              value={task.percent}
              visible
              reducedMotion={reducedMotion}
              onSettled={setSettled}
            />
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal>
  );
}
