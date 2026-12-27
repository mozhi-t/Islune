import { useEffect, useLayoutEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { Button, Surface } from '@islune/ui';
import { applyUiAppearance, useThemeScheme, type ThemeMode } from '@islune/ui/appearance';
import { X } from 'lucide-react';
import { call } from '../services/core';
import appIcon from '../../src-tauri/icons/64x64.png';
import appConfig from '../../src-tauri/tauri.conf.json';

export const notificationPopupLabel = 'notification-popup';

interface PopupItem {
  id: string;
  title: string;
  body: string;
  resource?: { pluginId: string; resourceId: string } | null;
}

interface PopupSnapshot {
  items: PopupItem[];
  theme?: ThemeMode;
  accentColor?: string;
  reduceMotion?: boolean;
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
    <section
      className="notification-popup-list"
      data-reduced-motion={snapshot.reduceMotion}
      aria-label="Islune 提醒"
      aria-live="polite"
    >
      {snapshot.items.map(({ id, title, body, resource }) => (
        <Surface key={id} className="notification-popup-card">
          <div className="notification-popup-brand">
            <img src={appIcon} alt="" width={24} height={24} />
            {appConfig.productName}
          </div>
          <h1>{title}</h1>
          <Button
            isIconOnly
            aria-label="关闭提醒"
            className="notification-popup-close"
            variant="ghost"
            onClick={() => act(id, false)}
          >
            <X size={16} aria-hidden="true" />
          </Button>
          {body && <p>{body}</p>}
          {resource && (
            <Button
              variant="ghost"
              className="notification-popup-action"
              onClick={() => act(id, true)}
            >
              查看详情
            </Button>
          )}
        </Surface>
      ))}
    </section>
  );
}
