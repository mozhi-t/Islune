import { invoke, isTauri } from '@tauri-apps/api/core';
import { flushAll } from './autosave';

export type Row = { id: string; [key: string]: unknown };
export interface PluginInfo {
  id: string;
  name: string;
  version: string;
  enabled: boolean | number;
  description?: string;
  procedures?: string[];
  grantedPermissions?: string[];
  manifest?: Record<string, unknown>;
  permissions?: string[];
}
export async function call<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
  if (!isTauri())
    throw new Error('请通过 pnpm dev 启动 Islune 桌面程序。浏览器预览没有本地数据库权限。');
  if (['backup_now', 'backup_export', 'backup_restore', 'markdown_export'].includes(command))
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
  select: (pluginId: string, table: string, options: Record<string, unknown> = {}) =>
    call<Row[]>('database_request', {
      pluginId,
      operation: 'select',
      payload: { table, ...options },
    }),
};
export const settings = {
  get: <T>(key: string) => call<T | null>('setting_get', { key }),
  set: (key: string, value: unknown) => call('setting_set', { key, value }),
};
export function text(row: Row, field: string, fallback = '') {
  return String(row[field] ?? fallback);
}
