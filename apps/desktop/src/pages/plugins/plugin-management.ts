import { listen } from '@tauri-apps/api/event';
import { isTauri } from '@tauri-apps/api/core';
import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { PluginManifest, PluginSettings } from '@workspace/plugin-protocol';
import { call, type PluginInfo } from '../../services/core';
import notes from '../../../../../tests/fixtures/legacy-official/notes/manifest.json';
import tasks from '../../../../../tests/fixtures/legacy-official/task-list/manifest.json';
import fragments from '../../../../../tests/fixtures/legacy-official/fragments/manifest.json';
import subscriptions from '../../../../../tests/fixtures/legacy-official/subscriptions/manifest.json';
import whiteboard from '../../../../../tests/fixtures/legacy-official/whiteboard/manifest.json';

export const pluginManagementPath = '/settings?section=plugins';
export const pluginPreferencesKey = 'ui.pluginPreferences';
export const legacyPluginPreview =
  import.meta.env.DEV || import.meta.env.VITE_ISLUNE_LEGACY_PLUGIN_PREVIEW === '1';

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
  settings?: PluginSettings;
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

const bundledSettings = import.meta.glob<PluginSettings>(
  '../../../../../tests/fixtures/legacy-official/*/settings.json',
  { eager: true, import: 'default' },
);

export function bundledPluginSettings(id: string): PluginSettings {
  return (
    bundledSettings[
      '../../../../../tests/fixtures/legacy-official/' + id.replace('official.', '') + '/settings.json'
    ] ?? { schemaVersion: 1, groups: [] }
  );
}

export function pluginOptionsKey(id: string) {
  return ['plugin-settings-options', id];
}

export function usePluginOptions(id: string) {
  const defaults = Object.fromEntries(
    bundledPluginSettings(id).groups.flatMap((group) =>
      group.options.flatMap((option) =>
        option.type === 'action' ? [] : [[option.key, option.default]],
      ),
    ),
  );
  const query = useQuery({
    queryKey: pluginOptionsKey(id),
    queryFn: () => call<Record<string, string | number | boolean>>('plugin_settings_get', { id }),
    enabled: isTauri(),
  });
  return { ...defaults, ...query.data };
}

export const bundledPlugins: InstalledPlugin[] = [
  notes,
  tasks,
  fragments,
  subscriptions,
  whiteboard,
].map(({ id, name, author, description, permissions }) => ({
  id,
  name,
  version: '1.0.0',
  author,
  description,
  permissions,
  official: true,
  settings: bundledPluginSettings(id),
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
