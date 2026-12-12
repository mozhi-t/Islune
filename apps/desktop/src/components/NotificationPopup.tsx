import { useEffect, useLayoutEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { Button, IconButton, Surface } from '@islune/ui';
import { applyUiAppearance, useThemeScheme, type ThemeMode } from '@islune/ui/appearance';
import { X } from 'lucide-react';
import { call } from '../services/core';

export const notificationPopupLabel = 'notification-popup';

interface PopupItem {
  id: string;
  title: string;
  body: string;
  taskId?: string | null;
}

interface PopupSnapshot {
  items: PopupItem[];
  theme?: ThemeMode;
  accentColor?: string;
}

export default function NotificationPopup() {
  const [snapshot, setSnapshot] = useState<PopupSnapshot>({ items: [] });
  const scheme = useThemeScheme(snapshot.theme);

  useLayoutEffect(() => {
    applyUiAppearance(scheme, snapshot.accentColor);
  }, [scheme, snapshot.accentColor]);

  useEffect(() => {
    let active = true;
    let request = 0;
    const refresh = async () => {
      const current = ++request;
      const latest = await call<PopupSnapshot>('notification_popup_snapshot');
      if (active && current === request) setSnapshot(latest);
    };
    const listener = listen(
      'notification-popup-changed',
      () => void refresh().catch(console.error),
      {
        target: notificationPopupLabel,
      },
    );
    void listener
      .then(async () => {
        if (active) await refresh();
      })
      .catch(console.error);
    return () => {
      active = false;
      void listener.then((unlisten) => unlisten()).catch(console.error);
    };
  }, []);

  function act(id: string, open: boolean) {
    void call('notification_popup_action', { id, open }).catch(console.error);
  }

  return (
    <section className="notification-popup-list" aria-label="Islune 提醒" aria-live="polite">
      {snapshot.items.map(({ id, title, body, taskId }) => (
        <Surface key={id} className="notification-popup-card">
          <h1>{title}</h1>
          <IconButton
            aria-label="关闭提醒"
            className="notification-popup-close"
            variant="ghost"
            onClick={() => act(id, false)}
          >
            <X size={16} aria-hidden="true" />
          </IconButton>
          {body && <p>{body}</p>}
          {taskId && (
            <Button
              variant="ghost"
              className="notification-popup-action"
              onClick={() => act(id, true)}
            >
              查看任务
            </Button>
          )}
        </Surface>
      ))}
    </section>
  );
}
