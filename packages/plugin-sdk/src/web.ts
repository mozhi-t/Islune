import type { Json } from '@workspace/plugin-protocol';
import { PluginApiError } from './index';

export interface PluginWebHost {
  invoke<T = Json>(entrypoint: string, payload?: Json): Promise<T>;
}

/** Calls a manifest-declared WASM entrypoint through the window-bound host bridge. */
export function invokePlugin<T = Json>(entrypoint: string, payload: Json = {}): Promise<T> {
  const host = (globalThis as typeof globalThis & { IsluneHost?: PluginWebHost }).IsluneHost;
  if (!host) {
    return Promise.reject(
      new PluginApiError('HOST_UNAVAILABLE', 'Open this page from Islune to use plugin services.'),
    );
  }
  return host.invoke<T>(entrypoint, payload);
}
