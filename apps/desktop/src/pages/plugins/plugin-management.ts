import { listen } from '@tauri-apps/api/event';
import { isTauri } from '@tauri-apps/api/core';
import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { PluginManifest } from '@workspace/plugin-protocol';
import type { PluginInfo } from '../../services/core';
import notes from '../../../../../plugins/official/notes/manifest.json';
import tasks from '../../../../../plugins/official/task-list/manifest.json';
import fragments from '../../../../../plugins/official/fragments/manifest.json';
import subscriptions from '../../../../../plugins/official/subscriptions/manifest.json';
import whiteboard from '../../../../../plugins/official/whiteboard/manifest.json';

export const pluginManagementPath = '/settings?section=plugins';
export const pluginPreferencesKey = 'ui.pluginPreferences';

export interface PluginPreferences {
  allowThirdParty?: boolean;
  autoCheckUpdates?: boolean;
}

export interface InstalledPlugin extends PluginInfo {
  official?: boolean;
  author?: string;
  grantedPermissions?: string[];
  runtimeError?: { message: string };
  entrypoints?: PluginManifest['entrypoints'];
  contributes?: Partial<PluginManifest['contributes']>;
  settingsOptions?: PluginManifest['settingsOptions'];
}

export interface PluginPackage {
  path: string;
  manifest: PluginManifest;
}

export interface PluginCatalog {
  allowThirdParty: boolean;
  official: InstalledPlugin[];
  thirdParty: PluginPackage[];
}

export type PluginUpdates = Record<string, { version: string; path: string }>;

export const bundledPlugins: InstalledPlugin[] = [
  notes,
  tasks,
  fragments,
  subscriptions,
  whiteboard,
].map(({ id, name, version, author, description, permissions }) => ({
  id,
  name,
  version,
  author,
  description,
  permissions,
  official: true,
  enabled: true,
}));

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
        for (const key of ['plugin-preferences', 'plugin-catalog', 'plugin-updates'])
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
