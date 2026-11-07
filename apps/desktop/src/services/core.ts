import { invoke, isTauri } from '@tauri-apps/api/core';
import { flushAll } from './autosave';

export type Row = { id: string; [key: string]: unknown };
export type PluginId =
  | 'official.notes'
  | 'official.task-list'
  | 'official.fragments'
  | 'official.subscriptions'
  | 'official.whiteboard';
export interface PluginInfo {
  id: string;
  name: string;
  version: string;
  enabled: boolean | number;
  description?: string;
  manifest?: Record<string, unknown>;
  permissions?: string[];
}
export async function call<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
  if (!isTauri())
    throw new Error('请通过 pnpm dev 启动 Islune 桌面程序。浏览器预览没有本地数据库权限。');
  if (['backup_now', 'backup_export', 'backup_restore', 'note_export'].includes(command))
    await flushAll();
  try {
    return await invoke<T>(command, args);
  } catch (error) {
    throw Object.assign(
      new Error(
        typeof error === 'string'
          ? error
          : (error as { message?: string })?.message || '操作失败，请重试',
      ),
      { code: (error as { code?: string })?.code },
    );
  }
}
export const db = {
  changeNoteTrash: (id: string, operation: 'delete' | 'restore' | 'purge', version?: number) =>
    call<Row>('database_request', {
      pluginId: 'official.notes',
      operation,
      payload: { table: 'documents', where: { id, ...(version === undefined ? {} : { version }) } },
    }),
  noteHistory: (payload: {
    documentId: string;
    from?: string;
    to?: string;
    cursor?: { time: string; id: string; version: number } | null;
    limit?: number;
  }) =>
    call<import('../pages/notes/note-history').HistoryPage>('database_request', {
      pluginId: 'official.notes',
      operation: 'notes.history',
      payload,
    }),
  noteHistoryDetail: (documentId: string, revisionId: string) =>
    call<Row>('database_request', {
      pluginId: 'official.notes',
      operation: 'notes.historyDetail',
      payload: { documentId, revisionId },
    }),
  restoreNoteHistory: (documentId: string, revisionId: string, expectedVersion: number) =>
    call<Row>('database_request', {
      pluginId: 'official.notes',
      operation: 'notes.restoreHistory',
      payload: { documentId, revisionId, expectedVersion },
    }),
  reorderNotes: (move: {
    kind: 'folder' | 'note';
    id: string;
    parentId: string | null;
    before?: { kind: 'folder' | 'note'; id: string } | null;
  }) =>
    call('database_request', {
      pluginId: 'official.notes',
      operation: 'notes.reorder',
      payload: move,
    }),
  select: (pluginId: string, table: string, options: Record<string, unknown> = {}) =>
    call<Row[]>('database_request', {
      pluginId,
      operation: 'select',
      payload: { table, ...options },
    }),
  insert: (pluginId: string, table: string, values: Record<string, unknown>) =>
    call<Row>('database_request', { pluginId, operation: 'insert', payload: { table, values } }),
  update: (
    pluginId: string,
    table: string,
    id: string,
    values: Record<string, unknown>,
    expectedVersion?: number,
  ) =>
    call<Row>('database_request', {
      pluginId,
      operation: 'update',
      payload: {
        table,
        where: { id },
        values,
        ...(expectedVersion === undefined ? {} : { expectedVersion }),
      },
    }),
  remove: (pluginId: string, table: string, id: string) =>
    call<Row>('database_request', {
      pluginId,
      operation: 'delete',
      payload: { table, where: { id } },
    }),
};
export const settings = {
  get: <T>(key: string) => call<T | null>('setting_get', { key }),
  set: (key: string, value: unknown) => call('setting_set', { key, value }),
};
export function text(row: Row, field: string, fallback = '') {
  return String(row[field] ?? fallback);
}
export function number(row: Row, field: string, fallback = 0) {
  return Number(row[field] ?? fallback);
}
export function jsonArray(row: Row, field: string): string[] {
  const value = row[field];
  return Array.isArray(value) ? value.map(String) : [];
}
