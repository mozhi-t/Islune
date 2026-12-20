import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { isTauri } from '@tauri-apps/api/core';
import {
  BookOpen,
  ListTodo,
  Lightbulb,
  CreditCard,
  Presentation,
  Home,
  Settings,
  LayoutGrid,
  type LucideIcon,
} from 'lucide-react';
import { call, type PluginInfo } from '../services/core';
const icons = new Map<string, LucideIcon>([
  ['book-open', BookOpen],
  ['list-todo', ListTodo],
  ['lightbulb', Lightbulb],
  ['credit-card', CreditCard],
  ['presentation', Presentation],
]);
export function pluginIcon(plugin?: PluginInfo) {
  const contributions = plugin?.manifest?.contributes as
    { pages?: { icon?: string }[] } | undefined;
  return icons.get(contributions?.pages?.[0]?.icon ?? '') ?? LayoutGrid;
}
export type Destination = { path: string; title: string; icon: LucideIcon; plugin?: string };
export function destinations(
  plugins: PluginInfo[],
  includeContributedPages = false,
): Destination[] {
  const tools = plugins.flatMap((plugin) => {
    if (!plugin.id.startsWith('official.')) {
      if (!includeContributedPages || !plugin.enabled) return [];
      const contributions = plugin.manifest?.contributes as
        { pages?: { id?: string }[] } | undefined;
      const page = contributions?.pages?.[0]?.id;
      if (!page) return [];
      return [
        {
          path: '/plugin/' + encodeURIComponent(plugin.id) + '/' + encodeURIComponent(page),
          title: plugin.name,
          icon: pluginIcon(plugin),
          plugin: plugin.id,
        },
      ];
    }
    const path = '/' + plugin.id.slice('official.'.length);
    if (!/^\/[a-z0-9_-]+$/.test(path) || ['/settings', '/plugins', '/plugin'].includes(path))
      return [];
    return [{ path, title: plugin.name, icon: pluginIcon(plugin), plugin: plugin.id }];
  });
  return [
    { path: '/', title: '主页', icon: Home },
    ...tools,
    { path: '/settings', title: '设置', icon: Settings },
  ];
}
export function useNavigation(includeContributedPages = false) {
  const { data } = useQuery({
    queryKey: ['plugins'],
    queryFn: () => call<PluginInfo[]>('plugin_list'),
    enabled: isTauri(),
    staleTime: 30000,
  });
  return useMemo(
    () => destinations(data ?? [], includeContributedPages),
    [data, includeContributedPages],
  );
}

export function resourceTarget(
  routes: Destination[],
  ref: { pluginId: string; resourceId: string },
) {
  const page = routes.find((p) => p.plugin === ref.pluginId);
  if (!page || !ref.resourceId) return;
  return {
    title: page.title,
    url: page.path + '?id=' + encodeURIComponent(ref.resourceId),
    state: { pluginPayload: { resourceId: ref.resourceId } },
  };
}
