import { create } from 'zustand';

export interface Tab {
  id: string;
  path: string;
  title: string;
}
interface AppState {
  collapsed: boolean;
  commandOpen: boolean;
  captureOpen: boolean;
  theme: 'light' | 'dark' | 'system';
  tabs: Tab[];
  closedTabs: Tab[];
  toasts: { id: string; message: string; kind: string }[];
  setCollapsed: (v: boolean) => void;
  setCommand: (v: boolean) => void;
  setCapture: (v: boolean) => void;
  setTheme: (v: AppState['theme']) => void;
  setTabs: (v: Tab[]) => void;
  openTab: (path: string, title: string) => void;
  closeTab: (id: string) => void;
  restoreTab: () => Tab | undefined;
  notify: (message: string, kind?: string) => void;
}
export const useAppStore = create<AppState>((set, get) => ({
  collapsed: false,
  commandOpen: false,
  captureOpen: false,
  theme: 'system',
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
  notify: (message, kind = 'success') => {
    const id = crypto.randomUUID();
    set({ toasts: [...get().toasts, { id, message, kind }] });
    setTimeout(() => set({ toasts: get().toasts.filter((t) => t.id !== id) }), 5000);
  },
}));
