import { useEffect } from 'react';
import { listen } from '@tauri-apps/api/event';
import { isTauri } from '@tauri-apps/api/core';
import { useNavigate } from 'react-router';
import { call, settings } from '../services/core';
import { useAppStore } from '../stores/app';

interface Notice {
  id: string;
  title: string;
  body: string;
  read?: boolean;
  persistentInApp?: boolean;
  resourceRef?: { pluginId: string; resourceId: string };
}
export function NotificationToasts() {
  const navigate = useNavigate();
  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    const show = (n: Notice) => {
      if (!active || n.read || !n.persistentInApp) return;
      const close = () => void call('notification_read', { id: n.id }).catch(() => {});
      const task = n.resourceRef?.pluginId === 'official.task-list';
      useAppStore.getState().notify(`${n.title}：${n.body}`, 'info', {
        id: `notice:${n.id}`,
        duration: 0,
        onClose: close,
        action: task
          ? {
              label: '查看任务',
              onPress: () => {
                navigate(`/task-list?id=${encodeURIComponent(n.resourceRef!.resourceId)}`);
                useAppStore.getState().dismissToast(`notice:${n.id}`);
              },
            }
          : undefined,
      });
    };
    const unlisten = listen<Notice>('notification-presented', (e) => show(e.payload));
    void settings
      .get<{ enabled?: boolean; doNotDisturb?: boolean }>('notifications.preferences')
      .then((p) => {
        if (p?.enabled === false || p?.doNotDisturb) return;
        return call<Notice[]>('notification_list').then((rows) => rows.forEach(show));
      })
      .catch(() => {});
    return () => {
      active = false;
      void unlisten.then((fn) => fn());
    };
  }, [navigate]);
  return null;
}
