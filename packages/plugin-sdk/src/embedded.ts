import type { ExchangeRateTable } from '@islune/plugin-protocol';

type Pending = {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  timer: number;
};

const pending = new Map<string, Pending>();
const saveHandlers = new Set<() => void | Promise<void>>();
let sequence = 0;

export const isEmbedded = () => typeof window !== 'undefined' && window.parent !== window;

if (isEmbedded()) {
  window.addEventListener('message', (event) => {
    if (event.source !== window.parent) return;
    const { type, id } = event.data ?? {};
    if (type === 'islune-plugin-flush' && typeof id === 'string') {
      void Promise.allSettled(Array.from(saveHandlers, async (save) => save())).then((results) => {
        const failed = results.some((result) => result.status === 'rejected');
        window.parent.postMessage({ type: 'islune-plugin-flushed', id, failed }, '*');
      });
      return;
    }
    if (type !== 'islune-plugin-response') return;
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
  /** Register a saver before ready(). Reject to stop closing or backing up unsaved changes. */
  onFlush(save: () => void | Promise<void>) {
    saveHandlers.add(save);
    return () => {
      saveHandlers.delete(save);
    };
  },
  ready: () => window.parent.postMessage({ type: 'islune-plugin-ready', supportsFlush: true }, '*'),
  updateWidget: (settings: Record<string, unknown>) =>
    window.parent.postMessage({ type: 'islune-plugin-widget-settings', settings }, '*'),
};

type Request = { operation: string; payload: unknown };
type ExportFile = { path: string } & (
  { content: string; base64?: never } | { base64: string; content?: never }
);
type Notification = {
  id: string;
  title: string;
  kind?: string;
  action?: string;
  duration?: number;
  temporary?: boolean;
  description?: string;
  priority?: number;
};

/** Typed UI capabilities. Identity is supplied by the surface binding, never the package. */
export function createSurfaceClient(
  send: typeof invokeEmbedded = invokeEmbedded,
  beforeExport?: () => Promise<void>,
) {
  return {
    database: <T = unknown>({ operation, payload }: Request) =>
      send<T>('database_request', { operation, payload }),
    service: <T = unknown>({ operation, payload }: Request) =>
      send<T>('service_request', { operation, payload }),
    exchangeRates: {
      /** Read the desktop host's shared USD reference rates. Requires storage.own. */
      latest: () =>
        send<ExchangeRateTable>('service_request', {
          operation: 'exchangeRates.latest',
          payload: {},
        }),
    },
    preferences: {
      get: <T = unknown>(args: { key: string }) => send<T>('setting_get', args),
      set: (args: { key: string; value: unknown }) => send<void>('setting_set', args),
    },
    settings: {
      get: <T = Record<string, unknown>>() => send<T>('plugin_settings_get', {}),
      save: <T = Record<string, unknown>>({ changes }: { changes: unknown }) =>
        send<T>('plugin_settings_save', { changes }),
    },
    files: {
      open: (options: PickerOptions = {}) => send<string | string[] | null>('dialog_open', options),
      save: (options: PickerOptions = {}) => send<string | null>('dialog_save', options),
      read: <T = { content: string }>(args: { path: string }) => send<T>('file_import', args),
      write: (args: ExportFile) => send<void>('file_export', args),
      importMarkdown: <T = unknown>(args: { path: string }) => send<T>('markdown_import', args),
      exportMarkdown: async (args: { path: string; content: string; attachmentIds: string[] }) => {
        await beforeExport?.();
        return send<void>('markdown_export', args);
      },
    },
    links: { open: (args: { url: string }) => send<void>('external_open', args) },
    attachments: {
      importFile: <T = { id: string }>(args: { path: string; resourceId?: string }) =>
        send<T>('attachment_import', args),
      read: <T = { dataUrl: string }>(args: { id: string }) => send<T>('attachment_read', args),
      pasteImage: <T = { id: string }>(args: { source: unknown; resourceId: string }) =>
        send<T>('attachment_import_clipboard_image', args),
    },
    notifications: {
      send: (args: Notification) => send<void>('notification_send', args),
      update: (args: { id: string; action: string; disabled?: boolean }) =>
        send<void>('notification_update', args),
    },
  };
}

export const surface = createSurfaceClient();
