import type { Json } from '@islune/plugin-protocol';

export type PluginDataStatus = {
  exists: boolean;
  created: boolean;
  /** Permission to publish local changes on this device. */
  sync: 'local' | 'pending' | 'enabled' | 'denied' | 'paused';
  remote: boolean;
  downloadAll: boolean | null;
};

export type PluginDataEntry = { path: string; directory: boolean; size: number };
export type PluginDataPage = { entries: PluginDataEntry[]; nextOffset: number | null };
export type PluginDataChunk = { base64: string; size: number; eof: boolean };
export type PluginDataWrite = { writeId: string | null; size: number };

type Page = { offset?: number; limit?: number };
type Result<T, Async extends boolean> = Async extends true ? Promise<T> : T;

/** One protocol for synchronous WASM calls and the async window bridge. */
export function pluginDataApi<Async extends boolean>(
  request: <T extends Json>(operation: string, payload: Json) => Result<T, Async>,
) {
  return {
    ensure: () => request<PluginDataStatus>('pluginData.ensure', {}),
    status: () => request<PluginDataStatus>('pluginData.status', {}),
    /** Returns pending while the main window asks for consent. Check status() later. */
    requestSync: () => request<PluginDataStatus>('pluginData.requestSync', {}),
    disableSync: () => request<PluginDataStatus>('pluginData.disableSync', {}),
    mkdir: (path: string) => request<null>('pluginData.mkdir', { path }),
    list: (path = '', page: Page = {}) =>
      request<PluginDataPage>('pluginData.list', { path, ...page }),
    listRemote: (path = '', page: Page = {}) =>
      request<PluginDataPage>('pluginData.listRemote', { path, ...page }),
    /** Queue one file for the next sync, including in on-demand mode. */
    requestDownload: (path: string) => request<null>('pluginData.requestDownload', { path }),
    /** Read up to 64 KiB at a byte offset. */
    read: (path: string, options: { offset?: number; length?: number } = {}) =>
      request<PluginDataChunk>('pluginData.read', { path, ...options }),
    /** Send up to 64 KiB per call. Continue using writeId and omit more on the last chunk. */
    write: (path: string, base64: string, options: { writeId?: string; more?: boolean } = {}) =>
      request<PluginDataWrite>('pluginData.write', { path, base64, ...options }),
    cancelWrite: (writeId: string) => request<null>('pluginData.cancelWrite', { writeId }),
    /** Free an unchanged local copy in on-demand mode, keeping the cloud file. */
    evict: (path: string) => request<null>('pluginData.evict', { path }),
    /** Removes a file or an empty directory, never a directory tree. */
    remove: (path: string) => request<null>('pluginData.remove', { path }),
  };
}
