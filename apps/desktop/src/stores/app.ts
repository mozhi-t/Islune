import { create } from 'zustand';
import type { ThemeScheme } from '@islune/ui/appearance';

export interface Tab {
  id: string;
  path: string;
  title: string;
}
export interface ToastOptions {
  duration?: number;
  action?: { label: string; onPress: () => void; disabled?: boolean };
  onClose?: () => void;
}
export interface AppToast extends ToastOptions {
  id: string;
  message: string;
  kind: string;
}
interface AppState {
  collapsed: boolean;
  commandOpen: boolean;
  captureOpen: boolean;
  theme: ThemeScheme;
  tabs: Tab[];
  closedTabs: Tab[];
  toasts: AppToast[];
  setCollapsed: (v: boolean) => void;
  setCommand: (v: boolean) => void;
  setCapture: (v: boolean) => void;
  setTheme: (v: AppState['theme']) => void;
  setTabs: (v: Tab[]) => void;
  openTab: (path: string, title: string) => void;
  closeTab: (id: string) => void;
  restoreTab: () => Tab | undefined;
  notify: (message: string, kind?: string, options?: ToastOptions & { id?: string }) => string;
  updateToast: (id: string, patch: Partial<AppToast>) => void;
  dismissToast: (id: string) => void;
}
export const useAppStore = create<AppState>((set, get) => ({
  collapsed: false,
  commandOpen: false,
  captureOpen: false,
  theme: 'light',
  tabs: [{ id: '/', path: '/', title: '主页' }],
  closedTabs: [],
  toasts: [],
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
    if (!get().toasts.some((t) => t.id === id))
      set({ toasts: [...get().toasts, { id, message, kind, duration: 5000, ...options }] });
    return id;
  },
  updateToast: (id, patch) =>
    set({ toasts: get().toasts.map((t) => (t.id === id ? { ...t, ...patch } : t)) }),
  dismissToast: (id) => {
    const entry = get().toasts.find((t) => t.id === id);
    set({ toasts: get().toasts.filter((t) => t.id !== id) });
    entry?.onClose?.();
  },
}));
