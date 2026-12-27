import { listen } from '@tauri-apps/api/event';
import { isTauri } from '@tauri-apps/api/core';
import { useEffect } from 'react';
import { queryOptions, useQueryClient } from '@tanstack/react-query';
import type { PluginManifest, PluginSettings } from '@islune/plugin-protocol';
import { call, type PluginInfo } from '../../services/core';

export const pluginManagementPath = '/settings?section=plugins';
export const pluginPreferencesKey = 'ui.pluginPreferences';

export interface PluginPreferences {
  allowThirdParty?: boolean;
  autoCheckUpdates?: boolean;
}

export interface InstalledPlugin extends PluginInfo {
  managed?: boolean;
  author?: string;
  grantedPermissions?: string[];
  runtimeError?: { message: string };
  entrypoints?: PluginManifest['entrypoints'];
  contributes?: Partial<PluginManifest['contributes']>;
  settings?: PluginSettings;
}

export interface PluginPackage {
  path: string;
  manifest: PluginManifest;
}

export interface CatalogOffer {
  id: string;
  name: string;
  version: string;
  sha256: string;
}

export interface PluginCatalog {
  allowThirdParty: boolean;
  catalog: InstalledPlugin[];
  thirdParty: PluginPackage[];
}

export type PluginUpdates = Record<string, { version: string; path: string }>;

export function pluginOptionsKey(id: string) {
  return ['plugin-settings-options', id];
}

export function pluginOptionsQuery(id: string) {
  return queryOptions({
    queryKey: pluginOptionsKey(id),
    queryFn: () => call<Record<string, string | number | boolean>>('plugin_settings_get', { id }),
    retry: false,
  });
}

export function matchesPlugin(
  plugin: { name: string; id: string; author?: string; description?: string },
  query: string,
) {
  const text = [plugin.name, plugin.id, plugin.author, plugin.description].join(' ').toLowerCase();
  return query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}

export function usePluginChangeEvents() {
  const client = useQueryClient();
  useEffect(() => {
    if (!isTauri()) return;
    const listeners = [
      listen('plugins-changed', () => {
        for (const key of [
          'plugins',
          'plugin-catalog',
          'plugin-contributions',
          'plugin-updates',
          'plugin-settings-options',
          'records',
          'plugin-widget',
          'search',
          'dashboard',
        ])
          void client.invalidateQueries({ queryKey: [key] });
      }),
      listen('plugin-preferences-changed', () => {
        for (const key of [
          'plugin-preferences',
          'plugin-catalog',
          'plugin-updates',
          'plugin-widget',
          'records',
        ])
          void client.invalidateQueries({ queryKey: [key] });
      }),
      listen('plugin-updates-changed', () => {
        void client.invalidateQueries({ queryKey: ['plugin-updates'] });
      }),
    ];
    return () => {
      for (const listener of listeners)
        void listener.then((unlisten) => unlisten()).catch(() => {});
    };
  }, [client]);
}
