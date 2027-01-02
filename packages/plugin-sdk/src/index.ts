import type {
  DatabaseQuery,
  DatabaseReceipt,
  DatabaseStep,
  Json,
  PluginRequest,
  PluginResponse,
  ResourceCreate,
  ResourceQuery,
  ResourceFilter,
  ResourceProvider,
  ResourceRef,
  UiNode,
} from '@islune/plugin-protocol';
export type {
  DatabaseMigration,
  MigrationExpression,
  MigrationStep,
  PluginDatabaseSchema,
  DatabaseQuery,
  DatabaseReceipt,
  DatabaseStep,
  ExchangeRateTable,
  Json,
  PluginManifest,
  PluginSettingOption,
  ResourceCreate,
  ResourceQuery,
  ResourceFilter,
  ResourceProvider,
  ResourceRef,
  SearchProviderHit,
  SearchProviderRequest,
  UiComponent,
  UiNode,
} from '@islune/plugin-protocol';

import { PluginApiError } from './error';
import { pluginDataApi } from './plugin-data';
export type {
  PluginDataStatus,
  PluginDataEntry,
  PluginDataPage,
  PluginDataChunk,
  PluginDataWrite,
} from './plugin-data';

export { PluginApiError };
export { getPluginDevice, type PluginDevice } from './device';
export { invokePlugin, web, resourcePage, type PluginWebHost } from './web';

export type HostTransport = (request: string) => string;

import { wasmTransport } from './transport';
export { input, output } from './transport';
export function createPluginContext(transport: HostTransport = wasmTransport) {
  let sequence = 0;
  const request = <T extends Json = Json>(operation: string, payload: Json): T => {
    const requestId = `${Date.now().toString(36)}-${(++sequence).toString(36)}`;
    const envelope: PluginRequest = { apiVersion: '1.x', requestId, operation, payload };
    const encoded = JSON.stringify(envelope);
    if (encoded.length > 128 * 1024)
      throw new PluginApiError('REQUEST_TOO_LARGE', 'Split this request into smaller batches.');
    const response = JSON.parse(transport(encoded)) as PluginResponse<T>;
    if (response.apiVersion !== '1.x' || response.requestId !== requestId)
      throw new PluginApiError('PROTOCOL_ERROR', 'The host returned an invalid response.');
    if (!response.ok)
      throw new PluginApiError(
        response.error?.code ?? 'HOST_ERROR',
        response.error?.message ?? 'Host request failed.',
      );
    return response.data as T;
  };
  return {
    pluginData: pluginDataApi<false>(request),
    database: {
      procedure: <T extends Json = Json>(name: string, payload: Json = {}) =>
        request<T>('database.procedure', { name, payload }),
      transaction: (operations: DatabaseStep[]) =>
        request<DatabaseReceipt[]>('database.transaction', { operations }),
      count: (query: Pick<DatabaseQuery, 'table' | 'where' | 'deletedOnly'>) =>
        request<{ count: number }>('database.count', query).count,
      restore: (table: string, id: string, expectedVersion?: number) =>
        request('database.restore', {
          table,
          where: { id },
          ...(expectedVersion === undefined ? {} : { expectedVersion }),
        }),
      select: <T extends Json = Json>(query: DatabaseQuery) =>
        request<T[]>('database.select', query as unknown as Json),
      insert: <T extends Json = Json>(table: string, values: Record<string, Json>) =>
        request<T>('database.insert', { table, values }),
      update: <T extends Json = Json>(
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
    },
    resources: {
      discover: (filter: ResourceFilter = {}) =>
        request<ResourceProvider[]>('resources.discover', { ...filter }),
      query: <T extends Json = Json>(query: ResourceQuery) =>
        request<T[]>('resources.query', { ...query, action: 'read' } as unknown as Json),
      get: <T extends Json = Json>(ref: ResourceRef) =>
        request<T[]>('resources.query', {
          provider: ref.pluginId,
          resource: ref.resourceType,
          action: 'read',
          where: { id: ref.resourceId },
          limit: 1,
        })[0] ?? null,
      create: <T extends Json = Json>(create: ResourceCreate) =>
        request<T>('resources.create', create as unknown as Json),
    },
    widgets: { register: (id: string) => request('widgets.register', { id }) },
    commands: { register: (id: string) => request('commands.register', { id }) },
    notifications: {
      send: (
        title: string,
        body: string,
        options?: {
          resourceRef?: { pluginId: string; resourceType: string; resourceId: string };
          /** True skips local history. Defaults to false for scheduled reminders. */
          temporary?: boolean;
          priority?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
          persistentInApp?: boolean;
        },
      ) => request('notifications.send', { title, body, ...options }),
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
    storage: {
      get: <T extends Json = Json>(key: string) => request<T | null>('storage.get', { key }),
      set: (key: string, value: Json) => request('storage.set', { key, value }),
      delete: (key: string) => request('storage.delete', { key }),
    },
    settings: {
      get: <T extends Json = Json>(key: string) => request<T | null>('settings.get', { key }),
      set: (key: string, value: Json) => request('settings.set', { key, value }),
    },
  };
}
export type PluginContext = ReturnType<typeof createPluginContext>;

export function definePlugin(exports: Record<string, () => void>): Record<string, () => void> {
  return exports;
}

export {
  procedure,
  upgradeRecord,
  type MigrationEvent,
  type UpgradeContext,
  type UpgradeRecord,
  transactionContext,
  type Change,
  type DataRow,
  type LocalWrite,
  type TransactionContext,
} from './transaction';

export { embedded, invokeEmbedded, isEmbedded, createSurfaceClient, surface } from './embedded';
export { PLUGIN_SYSTEM } from '@islune/plugin-protocol/system';
