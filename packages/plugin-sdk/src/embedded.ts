type Pending = {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  timer: number;
};

const pending = new Map<string, Pending>();
let sequence = 0;

export const isEmbedded = () => typeof window !== 'undefined' && window.parent !== window;

if (isEmbedded()) {
  window.addEventListener('message', (event) => {
    if (event.source !== window.parent || event.data?.type !== 'islune-plugin-response') return;
    const response = pending.get(event.data.id);
    if (!response) return;
    window.clearTimeout(response.timer);
    pending.delete(event.data.id);
    if (event.data.ok) response.resolve(event.data.value);
    else response.reject(event.data.error);
  });
}

export function invokeEmbedded<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
  if (!isEmbedded()) return Promise.reject({ message: '请在Islune主界面中打开插件' });
  return new Promise<T>((resolve, reject) => {
    const id = String(++sequence);
    const timer = window.setTimeout(() => {
      pending.delete(id);
      reject({ message: '插件请求超时，请重试' });
    }, 300_000);
    pending.set(id, { resolve: (value) => resolve(value as T), reject, timer });
    window.parent.postMessage({ type: 'islune-plugin-request', id, command, args }, '*');
  });
}

type PickerOptions = {
  multiple?: boolean;
  defaultPath?: string;
  title?: string;
  filters?: { name: string; extensions: string[] }[];
};

/** UI-only capabilities. The host binds the caller and checks grants on every request. */
export const embedded = {
  available: isEmbedded,
  open: (options: PickerOptions = {}) =>
    invokeEmbedded<string | string[] | null>('dialog_open', options),
  save: (options: PickerOptions = {}) => invokeEmbedded<string | null>('dialog_save', options),
  openUrl: (url: string) => invokeEmbedded<void>('external_open', { url }),
  readText: (path: string) => invokeEmbedded<{ content: string }>('file_import', { path }),
  writeText: (path: string, content: string) =>
    invokeEmbedded<void>('file_export', { path, content }),
  widget: <T = Record<string, unknown>>() => {
    if (!isEmbedded()) return undefined;
    const params = new URLSearchParams(window.location.search);
    const value = params.get('widget');
    if (!value) return undefined;
    const data = JSON.parse(value) as {
      widgetId: string;
      instanceId: string;
      pluginId: string;
      settings: T;
    };
    return { ...data, configuring: params.get('configureWidget') === 'true' };
  },
  ready: () => window.parent.postMessage({ type: 'islune-plugin-ready' }, '*'),
  updateWidget: (settings: Record<string, unknown>) =>
    window.parent.postMessage({ type: 'islune-plugin-widget-settings', settings }, '*'),
};
