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
type Page = { id: string; name?: string; icon?: string; path?: string; entrypoint?: string };
type Contributions = {
  pages?: Page[];
  sidebar?: { pageId: string; name?: string; icon?: string }[];
};
export function pluginIcon(plugin?: { manifest?: unknown; contributes?: unknown }) {
  const contributions = ((plugin?.manifest as PluginInfo['manifest'])?.contributes ??
    plugin?.contributes) as Contributions | undefined;
  return icons.get(contributions?.pages?.[0]?.icon ?? '') ?? LayoutGrid;
}
export function embeddedEntry(plugin?: PluginInfo) {
  const entry = plugin?.manifest?.entrypoints as { ui?: string; surface?: string } | undefined;
  return entry?.surface === 'embedded' &&
    typeof entry.ui === 'string' &&
    /^ui\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.html$/.test(entry.ui)
    ? entry.ui
    : undefined;
}
export const pluginPagePath = (pluginId: string, pageId: string) =>
  '/plugin/' + encodeURIComponent(pluginId) + '/' + encodeURIComponent(pageId);
export type Destination = {
  path: string;
  title: string;
  icon: LucideIcon;
  plugin?: string;
  pageId?: string;
  embedded?: boolean;
};
export function destinations(
  plugins: PluginInfo[],
  includeContributedPages = false,
): Destination[] {
  const reserved = new Set(['/settings', '/plugins', '/plugin']);
  const tools: Destination[] = [];
  for (const plugin of plugins) {
    if (!plugin.enabled) continue;
    const contributions = plugin.manifest?.contributes as Contributions | undefined;
    const pages = contributions?.pages ?? [];
    const entry = embeddedEntry(plugin);
    const sidebar = contributions?.sidebar ?? [];
    for (const page of pages) {
      const tab = sidebar.find((item) => item.pageId === page.id);
      if (!page.id || (!includeContributedPages && !tab && !entry)) continue;
      const embedded = !!entry && !page.entrypoint && (!page.path || page.path === entry);
      const shortPath = '/' + page.id;
      const path =
        embedded && /^\/[a-z0-9_-]+$/.test(shortPath) && !reserved.has(shortPath)
          ? shortPath
          : pluginPagePath(plugin.id, page.id);
      reserved.add(path);
      tools.push({
        path,
        title: tab?.name || page.name || plugin.name,
        icon: icons.get(tab?.icon ?? page.icon ?? '') ?? LayoutGrid,
        plugin: plugin.id,
        pageId: page.id,
        embedded,
      });
    }
  }
  return [
    { path: '/', title: '主页', icon: Home },
    ...tools,
    { path: '/settings', title: '设置', icon: Settings },
  ];
}
// Deep links from earlier installations use the fully qualified plugin route.
export function embeddedRedirect(routes: Destination[], pathname: string) {
  if (!pathname.startsWith('/plugin/')) return;
  return routes.find(
    (page) =>
      page.embedded &&
      page.plugin &&
      page.pageId &&
      page.path !== pathname &&
      pluginPagePath(page.plugin, page.pageId) === pathname,
  )?.path;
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
