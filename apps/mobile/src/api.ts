import { invoke } from '@tauri-apps/api/core';
import type { AppearancePreferences } from '@islune/ui/appearance';
import type { PluginManifest } from '@workspace/plugin-protocol';

export class HostError extends Error {
  constructor(
    message: string,
    readonly code = '',
  ) {
    super(message);
  }
}

export async function call<T = void>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (error) {
    if (error && typeof error === 'object' && 'message' in error) {
      throw new HostError(String(error.message), 'code' in error ? String(error.code) : '');
    }
    throw new HostError(String(error));
  }
}

export const getSetting = <T>(key: string) => call<T | null>('setting_get', { key });
export const setSetting = (key: string, value: unknown) => call('setting_set', { key, value });

export function localId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export type InstalledPlugin = PluginManifest & {
  enabled: boolean;
  official?: boolean;
  grantedPermissions: string[];
};

type Contribution<T> = T & { pluginId: string; title?: string };
type Contributes = PluginManifest['contributes'];
export type PluginPage = Contribution<NonNullable<Contributes['pages']>[number]> & {
  key: string;
  title: string;
  isolated: boolean;
};
export type WidgetDefinition = Contribution<NonNullable<Contributes['widgets']>[number]>;
export type Contributions = { pages?: PluginPage[]; widgets?: WidgetDefinition[] };

export const preferenceKey = 'ui.mobilePreferences';
export const navigationKey = 'ui.mobileNavigation';
export const pluginPrefsKey = 'ui.pluginPreferences';
export interface Preferences extends AppearancePreferences {
  reduceMotion?: boolean;
  reduceTransparency?: boolean;
  highContrast?: boolean;
}
export type Notify = (text: string, kind?: 'success' | 'error') => void;
