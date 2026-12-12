import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Button, Checkbox, Dialog } from '@islune/ui';
import { flushAll } from '../services/autosave';
import { call } from '../services/core';
import { generalPreferencesKey } from '../services/general-preferences';
import { useAppStore } from '../stores/app';
import { UpdateProgress, useSoftwareUpdate } from './SoftwareUpdate';

type CloseAction = 'exit' | 'tray';

export function WindowCloseFlow() {
  const client = useQueryClient();
  const notify = useAppStore((state) => state.notify);
  const [open, setOpen] = useState(false);
  const [remember, setRemember] = useState(false);
  const [closing, setClosing] = useState<CloseAction>();
  const [error, setError] = useState('');
  const [canSkipUpdate, setCanSkipUpdate] = useState(false);
  const pending = useRef(false);
  const { status: updateStatus } = useSoftwareUpdate();
  const exitProgress =
    closing === 'exit' && updateStatus?.preferences.installOnExit ? updateStatus.progress : null;

  const close = useCallback(
    async (action: CloseAction, choice?: { remember: boolean }, skipUpdate = false) => {
      if (pending.current) return;
      pending.current = true;
      setClosing(action);
      setError('');
      setCanSkipUpdate(false);
      try {
        if (action === 'exit') await flushAll();
        if (choice) {
          await call('application_resolve_close', {
            action,
            remember: choice.remember,
            skipUpdate,
          });
          if (choice.remember) void client.invalidateQueries({ queryKey: generalPreferencesKey });
        } else {
          await call('application_exit', { skipUpdate });
        }
        setOpen(false);
        setRemember(false);
      } catch (failure) {
        const { message, code } = failure as Error & { code?: string };
        if (code === 'DESKTOP_UPDATE_EXIT') {
          setError(message);
          setCanSkipUpdate(true);
          setOpen(true);
        } else if (choice) setError(message);
        else notify(`未退出：${message}`, 'error');
      } finally {
        pending.current = false;
        setClosing(undefined);
      }
    },
    [client, notify],
  );

  useEffect(() => {
    if (!isTauri()) return;
    let live = true;
    const prompt = listen('request-close-choice', () => {
      if (live && !pending.current) setOpen(true);
    });
    const exit = listen('request-exit', () => {
      if (live) void close('exit');
    });
    return () => {
      live = false;
      void prompt.then((unlisten) => unlisten());
      void exit.then((unlisten) => unlisten());
    };
  }, [close]);

  return (
    <Dialog
      open={open || exitProgress !== null}
      onOpenChange={(next) => {
        if (next || pending.current) return;
        setOpen(false);
        setRemember(false);
        setError('');
        setCanSkipUpdate(false);
      }}
      title="关闭 Islune"
      size="compact"
      dismissable={!closing}
    >
      <div className="window-close-actions">
        <Button
          autoFocus
          disabled={!!closing}
          busy={closing === 'tray'}
          onClick={() => void close('tray', { remember })}
        >
          隐藏到托盘
        </Button>
        <Button
          variant="primary"
          disabled={!!closing}
          busy={closing === 'exit'}
          onClick={() => void close('exit', { remember })}
        >
          直接退出
        </Button>
      </div>
      {exitProgress !== null && <UpdateProgress value={exitProgress} />}
      <Checkbox
        className="window-close-remember"
        checked={remember}
        disabled={!!closing}
        onChange={(event) => setRemember(event.target.checked)}
      >
        记住此次选择
      </Checkbox>
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      {canSkipUpdate && (
        <Button onClick={() => void close('exit', undefined, true)}>跳过更新并退出</Button>
      )}
    </Dialog>
  );
}
