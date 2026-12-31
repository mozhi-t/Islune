import { create } from 'zustand';
import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { call } from '../services/core';
import type { ThemeScheme } from '@islune/ui/appearance';

export interface Tab {
  id: string;
  path: string;
  title: string;
}
export interface ToastOptions {
  duration?: number;
  description?: string;
  temporary?: boolean;
  priority?: number;
  pluginId?: string;
  delay?: number;
  action?: { label: string; onPress: () => void; disabled?: boolean };
  onClose?: () => void;
}
export interface AppToast extends ToastOptions {
  id: string;
  message: string;
  kind: string;
}
interface AppState {
  tour: 'first' | 'preview' | null;
  collapsed: boolean;
  commandOpen: boolean;
  captureOpen: boolean;
  theme: ThemeScheme;
  tabs: Tab[];
  closedTabs: Tab[];
  toasts: AppToast[];
  notificationsMuted: boolean;
  setCollapsed: (v: boolean) => void;
  setCommand: (v: boolean) => void;
  setCapture: (v: boolean) => void;
  setTheme: (v: AppState['theme']) => void;
  setTabs: (v: Tab[]) => void;
  openTab: (path: string, title: string) => void;
  closeTab: (id: string) => void;
  restoreTab: () => Tab | undefined;
  notify: (message: string, kind?: string, options?: ToastOptions & { id?: string }) => string;
  showToast: (toast: AppToast) => void;
  updateToast: (id: string, patch: Partial<AppToast>) => void;
  dismissToast: (id: string) => void;
}
const pending = new Set<string>();
export const useAppStore = create<AppState>((set, get) => ({
  tour: null,
  collapsed: false,
  commandOpen: false,
  captureOpen: false,
  theme: 'light',
  tabs: [{ id: '/', path: '/', title: '主页' }],
  closedTabs: [],
  toasts: [],
  notificationsMuted: true,
  setCollapsed: (collapsed) => set({ collapsed }),
  setCommand: (commandOpen) => set({ commandOpen }),
  setCapture: (captureOpen) => set({ captureOpen }),
  setTheme: (theme) => set({ theme }),
  setTabs: (tabs) => set({ tabs }),
  openTab: (path, title) => {
    if (!get().tabs.some((t) => t.path === path))
      set({ tabs: [...get().tabs, { id: path, path, title }] });
  },
  closeTab: (id) => {
    const tab = get().tabs.find((t) => t.id === id);
    set({
      tabs: get().tabs.filter((t) => t.id !== id),
      closedTabs: tab ? [...get().closedTabs.slice(-19), tab] : get().closedTabs,
    });
  },
  restoreTab: () => {
    const tab = get().closedTabs.at(-1);
    if (tab)
      set({
        tabs: [...get().tabs.filter((t) => t.id !== tab.id), tab],
        closedTabs: get().closedTabs.slice(0, -1),
      });
    return tab;
  },
  notify: (message, kind = 'success', options = {}) => {
    const id = options.id ?? crypto.randomUUID();
    const entry = { id, message, kind, duration: 5000, ...options };
    if (!isTauri() || getCurrentWindow().label !== 'main') {
      get().showToast(entry);
      return id;
    }
    const { description = '', temporary = true, priority, pluginId, delay } = options;
    pending.add(id);
    void call<boolean>('notification_send', {
      pluginId,
      message: { title: message, body: description, temporary, priority, kind, delay },
    })
      .then((foreground) => {
        if (!pending.delete(id)) return;
        if (foreground !== false) get().showToast(entry);
        else options.onClose?.();
      })
      .catch((error: Error) => {
        if (!pending.delete(id)) return;
        options.onClose?.();
        console.error('通知投递失败', error);
        if (document.hasFocus() && !document.querySelector('.privacy-lock-screen'))
          get().showToast({
            id,
            message: '通知投递失败',
            description: error.message,
            kind: 'error',
          });
      });
    return id;
  },
  showToast: (entry) =>
    set(({ toasts }) => ({ toasts: [...toasts.filter((t) => t.id !== entry.id), entry] })),
  updateToast: (id, patch) =>
    set({ toasts: get().toasts.map((t) => (t.id === id ? { ...t, ...patch } : t)) }),
  dismissToast: (id) => {
    pending.delete(id);
    const entry = get().toasts.find((t) => t.id === id);
    set({ toasts: get().toasts.filter((t) => t.id !== id) });
    entry?.onClose?.();
  },
}));
