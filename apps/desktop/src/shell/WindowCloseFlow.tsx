import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Button, Checkbox, Dialog } from '@islune/ui';
import { flushAll } from '../services/autosave';
import { call } from '../services/core';
import { generalPreferencesKey } from '../services/general-preferences';
import { useAppStore } from '../stores/app';

type CloseAction = 'exit' | 'tray';

export function WindowCloseFlow() {
  const client = useQueryClient();
  const notify = useAppStore((state) => state.notify);
  const [open, setOpen] = useState(false);
  const [remember, setRemember] = useState(false);
  const [closing, setClosing] = useState<CloseAction>();
  const [error, setError] = useState('');
  const pending = useRef(false);

  const close = useCallback(
    async (action: CloseAction, choice?: { remember: boolean }) => {
      if (pending.current) return;
      pending.current = true;
      setClosing(action);
      setError('');
      try {
        if (action === 'exit') await flushAll();
        if (choice) {
          await call('application_resolve_close', { action, remember: choice.remember });
          if (choice.remember) void client.invalidateQueries({ queryKey: generalPreferencesKey });
        } else {
          await call('application_exit');
        }
        setOpen(false);
        setRemember(false);
      } catch (failure) {
        const message = (failure as Error).message;
        if (choice) setError(message);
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
      open={open}
      onOpenChange={(next) => {
        if (next || pending.current) return;
        setOpen(false);
        setRemember(false);
        setError('');
      }}
      title="关闭星序"
      description="隐藏到托盘后，星序会继续接收提醒和执行同步。"
      size="compact"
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
    </Dialog>
  );
}
