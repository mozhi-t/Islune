import type {
  Json,
  DatabaseQuery,
  DatabaseReceipt,
  DatabaseStep,
  PluginResponse,
  ResourceQuery,
  ResourceFilter,
  ResourceProvider,
  ResourceCreate,
} from '@islune/plugin-protocol';
import { invokeEmbedded, isEmbedded } from './embedded';
import { PluginApiError } from './error';
import { pluginDataApi } from './plugin-data';

export interface PluginWebHost {
  invoke<T = Json>(entrypoint: string, payload?: Json): Promise<T>;
}

/** Calls a manifest-declared WASM entrypoint through the window-bound host bridge. */
export function invokePlugin<T = Json>(entrypoint: string, payload: Json = {}): Promise<T> {
  const host = (globalThis as typeof globalThis & { IsluneHost?: PluginWebHost }).IsluneHost;
  if (!host && isEmbedded()) return invokeEmbedded<T>('plugin_invoke', { entrypoint, payload });
  if (!host) {
    return Promise.reject(
      new PluginApiError('HOST_UNAVAILABLE', 'Open this page from Islune to use plugin services.'),
    );
  }
  return host.invoke<T>(entrypoint, payload);
}

let sequence = 0;

/** A window can only act as the plugin that owns its binding. */
async function request<T = Json>(operation: string, payload: Json): Promise<T> {
  const requestId = Date.now().toString(36) + '-' + (++sequence).toString(36);
  const response = await invokePlugin<PluginResponse<T>>('host.request', {
    apiVersion: '1.x',
    requestId,
    operation,
    payload,
  });
  if (response.apiVersion !== '1.x' || response.requestId !== requestId)
    throw new PluginApiError('PROTOCOL_ERROR', 'The host returned an invalid response.');
  if (!response.ok)
    throw new PluginApiError(
      response.error?.code ?? 'HOST_ERROR',
      response.error?.message ?? 'Host request failed.',
    );
  return response.data as T;
}

export const web = {
  pluginData: pluginDataApi<true>(request),
  database: {
    procedure: <T = Json>(name: string, payload: Json = {}) =>
      request<T>('database.procedure', { name, payload }),
    select: <T = Json>(query: DatabaseQuery) => request<T[]>('database.select', { ...query }),
    count: async (query: Pick<DatabaseQuery, 'table' | 'where' | 'deletedOnly'>) =>
      (await request<{ count: number }>('database.count', query)).count,
    transaction: (operations: DatabaseStep[]) =>
      request<DatabaseReceipt[]>('database.transaction', { operations }),
    insert: <T = Json>(table: string, values: Record<string, Json>) =>
      request<T>('database.insert', { table, values }),
    update: <T = Json>(
      table: string,
      id: string,
      values: Record<string, Json>,
      expectedVersion?: number,
    ) =>
      request<T>('database.update', {
        table,
        where: { id },
        values,
        ...(expectedVersion === undefined ? {} : { expectedVersion }),
      }),
    delete: (table: string, id: string, expectedVersion?: number) =>
      request('database.delete', {
        table,
        where: { id },
        ...(expectedVersion === undefined ? {} : { expectedVersion }),
      }),
    restore: (table: string, id: string, expectedVersion?: number) =>
      request('database.restore', {
        table,
        where: { id },
        ...(expectedVersion === undefined ? {} : { expectedVersion }),
      }),
  },
  storage: {
    get: <T = Json>(key: string) => request<T | null>('storage.get', { key }),
    set: (key: string, value: Json) => request('storage.set', { key, value }),
    delete: (key: string) => request('storage.delete', { key }),
  },
  settings: {
    get: <T = Json>(key: string) => request<T | null>('settings.get', { key }),
    set: (key: string, value: Json) => request('settings.set', { key, value }),
  },
  resources: {
    discover: (filter: ResourceFilter = {}) =>
      request<ResourceProvider[]>('resources.discover', { ...filter }),
    query: <T = Json>(query: ResourceQuery) =>
      request<T[]>('resources.query', { ...query, action: 'read' }),
    create: <T = Json>(data: ResourceCreate) => request<T>('resources.create', { ...data }),
  },
  events: {
    publish: (topic: string, data: Json) => request('events.publish', { topic, data }),
    subscribe: (topic: string, entrypoint: string) =>
      request('events.subscribe', { topic, entrypoint }),
  },
  scheduler: {
    schedule: (id: string, at: string, entrypoint: string, payload: Json = null) =>
      request('scheduler.schedule', { id, at, entrypoint, payload }),
    cancel: (id: string) => request('scheduler.cancel', { id }),
  },
};

/** Canonical links avoid collisions between packages that use the same page ID. */
export function resourcePage(provider: Pick<ResourceProvider, 'pluginId' | 'pageId'>) {
  return provider.pageId
    ? '/plugin/' + encodeURIComponent(provider.pluginId) + '/' + encodeURIComponent(provider.pageId)
    : '';
}
