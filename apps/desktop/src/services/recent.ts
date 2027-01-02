import { useQuery } from '@tanstack/react-query';
import type { SearchResult } from '@islune/plugin-protocol';
import { call, type PluginInfo } from './core';

type Source = Pick<PluginInfo, 'id' | 'enabled' | 'procedures' | 'grantedPermissions'>;

export function useRecentContent(providers: Source[] | undefined, enabled: boolean) {
  const sources = (providers ?? [])
    .filter(
      (plugin) =>
        plugin.enabled &&
        plugin.procedures?.includes('recent') &&
        plugin.grantedPermissions?.includes('storage.own'),
    )
    .map((plugin) => plugin.id);
  return useQuery({
    queryKey: ['recent-command', sources],
    enabled: enabled && sources.length > 0,
    queryFn: async () => {
      const groups = await Promise.all(
        sources.map(async (id) => {
          const rows = await call<SearchResult[]>('plugin_procedure', {
            id,
            name: 'recent',
            payload: {},
            readOnly: true,
          }).catch(() => []);
          if (!Array.isArray(rows)) return [];
          return rows
            .slice(0, 8)
            .filter((row) => typeof row?.id === 'string' && typeof row.title === 'string')
            .map((row) => ({ ...row, pluginId: id }));
        }),
      );
      return groups.flat().slice(0, 8);
    },
  });
}
